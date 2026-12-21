import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  probeAntigravityUsage,
  verifyOpenCodeModelSubscription,
  whichBinary,
  type CliProviderId,
  type DetectionResult
} from '@iserter/cli-agents'
import { GhCliTransport } from '../github/ghTransport'
import { resolveRepoCoords } from '../github/repoCoords'
import type { GhAuthStatus } from '../github/types'
import {
  RawSmartFlowsConfigSchema,
  type EffectiveSmartFlowsConfig,
  type RawSmartFlowsConfig
} from '../schemas/config'
import {
  validateGithubSafety,
  type GithubSafetyIssue
} from '../schemas/githubSafety'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { collectAuthAlerts } from './alerts'
import { checkCodexAuthFilePerms, probeHeadless, type HeadlessProbeResult } from './headless'
import { isAgentCallable } from './pairing'
import { pruneOrphanedSnapshots } from './snapshots'
import { validateIndex } from './taskWorktrees'
import { computeRepoId, writeJsonAtomic } from './utils'

export const CONFIG_FILENAME = 'smartflows.json'

export class ConfigValidationError extends Error {
  readonly issues: GithubSafetyIssue[]

  constructor(issues: GithubSafetyIssue[]) {
    super(
      `Invalid configuration: ${issues.map((i) => `${i.path}: ${i.message}`).join('; ')}`
    )
    this.name = 'ConfigValidationError'
    this.issues = issues
  }
}

export function loadProjectConfig(repoRoot: string): {
  configPath: string
  existsOnDisk: boolean
  raw: RawSmartFlowsConfig
  effective: EffectiveSmartFlowsConfig
  githubRawEnabled: boolean
  githubSafetyIssues: GithubSafetyIssue[]
} {
  const configPath = path.join(repoRoot, CONFIG_FILENAME)
  if (!fs.existsSync(configPath)) {
    const raw: RawSmartFlowsConfig = { version: 1, preset: 'plan-standard' }
    return {
      configPath,
      existsOnDisk: false,
      raw,
      effective: resolveEffectiveConfig(raw),
      githubRawEnabled: false,
      githubSafetyIssues: []
    }
  }

  const parsedJson = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
  const raw = RawSmartFlowsConfigSchema.parse(parsedJson)
  const effective = resolveEffectiveConfig(raw)
  const githubRawEnabled = effective.github.enabled
  const safety = validateGithubSafety(effective.github)
  if (githubRawEnabled && !safety.ok) {
    effective.github = { ...effective.github, enabled: false }
  }
  return {
    configPath,
    existsOnDisk: true,
    raw,
    effective,
    githubRawEnabled,
    githubSafetyIssues: safety.ok ? [] : safety.issues
  }
}

export function saveProjectConfig(
  repoRoot: string,
  rawInput: unknown
): { configPath: string; effective: EffectiveSmartFlowsConfig } {
  const raw = RawSmartFlowsConfigSchema.parse(rawInput)
  const effective = resolveEffectiveConfig(raw)
  const safety = validateGithubSafety(effective.github)
  if (!safety.ok) {
    throw new ConfigValidationError(safety.issues)
  }
  const configPath = path.join(repoRoot, CONFIG_FILENAME)
  writeJsonAtomic(configPath, raw)
  return { configPath, effective }
}

export function ensureDefaultConfigOnDisk(repoRoot: string): EffectiveSmartFlowsConfig {
  const loaded = loadProjectConfig(repoRoot)
  if (!loaded.existsOnDisk) {
    const saved = saveProjectConfig(repoRoot, {
      $schema: './schemas/smartflows.schema.json',
      version: 1,
      preset: 'plan-standard'
    })
    return saved.effective
  }
  return loaded.effective
}

export interface AgentDoctorEntry {
  agentId: string
  provider: CliProviderId
  model: string
  family: string
  callable: boolean
  installed: boolean
  version?: string
  authStatus: DetectionResult['authStatus']
  authMethod?: DetectionResult['authMethod']
  subscriptionTier?: string
  loginExpiresAt?: string
  subscriptionCompliant: boolean
  detail: string
  fallbackAgentId?: string
}

export interface GithubDoctorSection {
  enabled: boolean
  effectiveSafe: boolean
  installed: boolean
  auth: GhAuthStatus
  repo: string | null
  pollerHostMatch: boolean
}

export interface DoctorReport {
  checkedAt: string
  repoRoot: string
  configExists: boolean
  preset: string
  overallHealthy: boolean
  providers: Record<CliProviderId, DetectionResult>
  antigravityUsage?: Record<string, unknown> | string | null
  agents: AgentDoctorEntry[]
  tools: {
    git: string | null
    ffmpeg: string | null
    ffprobe: string | null
    gh: string | null
  }
  github: GithubDoctorSection
  headless: HeadlessProbeResult
  alerts: DoctorAlert[]
  prunedOrphanSnapshots: string[]
  warnings: string[]
}

function buildAgentEntries(
  config: EffectiveSmartFlowsConfig,
  providers: Record<CliProviderId, DetectionResult>,
  warnings: string[]
): AgentDoctorEntry[] {
  const agents: AgentDoctorEntry[] = []
  for (const [agentId, agentCfg] of Object.entries(config.agents)) {
    const det = providers[agentCfg.provider]
    const callCheck = isAgentCallable(agentCfg, providers)

    let subscriptionCompliant = true
    if (agentCfg.requireSubscriptionAuth !== false && det?.installed) {
      if (agentCfg.provider === 'opencode') {
        subscriptionCompliant = verifyOpenCodeModelSubscription(det, agentCfg.model).allowed
      } else if (det.authMethod === 'api-key') {
        subscriptionCompliant = false
      }
    }

    if (det?.loginExpiresAt) {
      const expiresMs = Date.parse(det.loginExpiresAt)
      if (Number.isFinite(expiresMs) && expiresMs - Date.now() < 7 * 24 * 3600 * 1000) {
        warnings.push(
          `Agent '${agentId}' (${agentCfg.provider}) subscription login expires soon (${det.loginExpiresAt}).`
        )
      }
    }

    let fallbackAgentId: string | undefined
    if (!callCheck.ok) {
      const chain = config.fallbacks[agentId] ?? []
      fallbackAgentId = chain.find(
        (fb) => config.agents[fb] && isAgentCallable(config.agents[fb]!, providers).ok
      )
      if (!subscriptionCompliant) {
        warnings.push(`Agent '${agentId}': ${callCheck.reason ?? 'Subscription policy violation'}`)
      }
    }

    agents.push({
      agentId,
      provider: agentCfg.provider,
      model: agentCfg.model,
      family: agentCfg.family,
      callable: callCheck.ok,
      installed: Boolean(det?.installed),
      version: det?.version,
      authStatus: det?.authStatus ?? 'unknown',
      authMethod: det?.authMethod,
      subscriptionTier: det?.subscriptionTier,
      loginExpiresAt: det?.loginExpiresAt,
      subscriptionCompliant,
      detail: callCheck.ok
        ? (det?.authDetail ?? 'Ready (subscription verified)')
        : (callCheck.reason ?? 'Unavailable'),
      ...(fallbackAgentId ? { fallbackAgentId } : {})
    })
  }
  return agents
}

async function probeGithubDoctorSection(params: {
  repoRoot: string
  loaded: ReturnType<typeof loadProjectConfig>
  ghBin: string | null
  hostname: string
  ghAuthProbe?: () => Promise<GhAuthStatus>
}): Promise<GithubDoctorSection> {
  const { loaded, ghBin, hostname } = params
  const config = loaded.effective
  const installed = Boolean(ghBin)

  let auth: GhAuthStatus
  if (params.ghAuthProbe) {
    auth = await params.ghAuthProbe()
  } else if (installed) {
    auth = await new GhCliTransport({ ghBinary: ghBin! }).authStatus()
  } else {
    auth = { installed: false, ok: false, detail: 'gh binary not found on PATH' }
  }

  let repo: string | null = config.github.repo
  if (!repo) {
    try {
      repo = resolveRepoCoords({ repoRoot: params.repoRoot, config }).fullName
    } catch {
      repo = null
    }
  }

  const pollerHosts = config.github.pollerHosts
  const pollerHostMatch =
    pollerHosts.length === 0 ||
    pollerHosts.some((h) => h.trim().toLowerCase() === hostname.trim().toLowerCase())

  return {
    enabled: loaded.githubRawEnabled,
    effectiveSafe: loaded.githubSafetyIssues.length === 0,
    installed,
    auth,
    repo,
    pollerHostMatch
  }
}

/**
 * Lightweight alert collector used by `GET /api/alerts`: runs non-forced detection
 * and performs NO snapshot pruning.
 */
export async function collectAlertsForProject(params: {
  repoRoot: string
  registry?: CliAgentRegistry
  homeDir?: string
  forceDetect?: boolean
  hostname?: string
  now?: number
  ghAuthProbe?: () => Promise<GhAuthStatus>
  headlessProbe?: () => Promise<HeadlessProbeResult>
}): Promise<DoctorAlert[]> {
  const registry = params.registry ?? new CliAgentRegistry()
  const loaded = loadProjectConfig(params.repoRoot)
  const config = loaded.effective
  const hostname = params.hostname ?? os.hostname()

  const [providers, ghBin, headless] = await Promise.all([
    registry.detectAll({ force: params.forceDetect ?? false }),
    whichBinary('gh'),
    params.headlessProbe ? params.headlessProbe() : probeHeadless()
  ])

  const warnings: string[] = []
  const agents = buildAgentEntries(config, providers, warnings)

  // Only invoke `gh auth status` when GitHub automation is enabled (keeps disabled path zero-`gh`)
  let ghAuth: GhAuthStatus | null = null
  if (loaded.githubRawEnabled) {
    if (params.ghAuthProbe) {
      ghAuth = await params.ghAuthProbe()
    } else if (ghBin) {
      ghAuth = await new GhCliTransport({ ghBinary: ghBin }).authStatus()
    } else {
      ghAuth = { installed: false, ok: false, detail: 'gh binary not found on PATH' }
    }
  }

  return collectAuthAlerts({
    config,
    agents,
    ghAuth,
    ghInstalled: Boolean(ghBin),
    headless,
    hostname,
    now: params.now,
    codexAuthPerms: checkCodexAuthFilePerms(),
    githubRawEnabled: loaded.githubRawEnabled,
    githubSafetyIssues: loaded.githubSafetyIssues
  })
}

/**
 * Runs `smartflows doctor` (§2.1 item 3, §3.2 item 2, §6.2, M4A §3.8):
 * - Zero-token subscription auth checks across all configured agents/providers;
 * - Live `agy usage --json` quota readout when Antigravity is signed in;
 * - `ffmpeg` / `ffprobe` / `git` / `gh` binary checks;
 * - GitHub CLI + headless/systemd readiness probes + structured `alerts[]`;
 * - Orphaned external worktree/snapshot pruning (including indexed task worktrees).
 */
export async function runDoctor(params: {
  repoRoot: string
  registry?: CliAgentRegistry
  workRootDir?: string
  homeDir?: string
  includeUsageProbe?: boolean
  hostname?: string
  ghAuthProbe?: () => Promise<GhAuthStatus>
  headlessProbe?: () => Promise<HeadlessProbeResult>
}): Promise<DoctorReport> {
  const registry = params.registry ?? new CliAgentRegistry()
  const loaded = loadProjectConfig(params.repoRoot)
  const config = loaded.effective
  const hostname = params.hostname ?? os.hostname()

  const [providers, gitBin, ffmpegBin, ffprobeBin, ghBin, headless] = await Promise.all([
    registry.detectAll({ force: true }),
    whichBinary('git'),
    whichBinary('ffmpeg'),
    whichBinary('ffprobe'),
    whichBinary('gh'),
    params.headlessProbe ? params.headlessProbe() : probeHeadless()
  ])

  let antigravityUsage: Record<string, unknown> | string | null = null
  if (
    params.includeUsageProbe !== false &&
    providers.antigravity?.installed &&
    providers.antigravity.binaryPath &&
    providers.antigravity.authStatus === 'ok'
  ) {
    antigravityUsage = await probeAntigravityUsage(providers.antigravity.binaryPath)
  }

  const pruned = pruneOrphanedSnapshots(params.repoRoot, params.workRootDir)
  const removedDirs = [...pruned.removedDirs]

  // Also prune orphaned snapshots under any valid indexed task worktrees (cheap skip when absent)
  const parentRepoId = computeRepoId(params.repoRoot)
  const wtValidated = validateIndex({ homeDir: params.homeDir, parentRepoId })
  for (const entry of wtValidated.valid) {
    const wtPruned = pruneOrphanedSnapshots(entry.worktreeDir, params.workRootDir)
    removedDirs.push(...wtPruned.removedDirs)
  }

  const warnings: string[] = []

  if (!ffmpegBin || !ffprobeBin) {
    warnings.push(
      'ffmpeg/ffprobe not found on PATH; deterministic video frame extraction will be skipped for video briefs.'
    )
  }

  const agents = buildAgentEntries(config, providers, warnings)
  const github = await probeGithubDoctorSection({
    repoRoot: params.repoRoot,
    loaded,
    ghBin,
    hostname,
    ghAuthProbe: params.ghAuthProbe
  })

  const alerts = collectAuthAlerts({
    config,
    agents,
    ghAuth: github.auth,
    ghInstalled: github.installed,
    headless,
    hostname,
    codexAuthPerms: checkCodexAuthFilePerms(),
    githubRawEnabled: loaded.githubRawEnabled,
    githubSafetyIssues: loaded.githubSafetyIssues
  })

  for (const a of alerts) {
    if (!warnings.includes(a.title)) {
      warnings.push(a.title)
    }
  }

  // Healthy if every default planner & synthesizer is either callable or has a callable fallback
  const requiredRoleIds = new Set([
    ...config.planning.suggestions.agents,
    config.planning.synthesis.agent,
    ...(config.planning.clarify.enabled ? [config.planning.clarify.agent] : [])
  ])
  const overallHealthy = [...requiredRoleIds].every((id) => {
    const entry = agents.find((a) => a.agentId === id)
    return Boolean(entry && (entry.callable || entry.fallbackAgentId))
  })

  return {
    checkedAt: new Date().toISOString(),
    repoRoot: params.repoRoot,
    configExists: loaded.existsOnDisk,
    preset: config.preset,
    overallHealthy,
    providers,
    antigravityUsage,
    agents,
    tools: {
      git: gitBin,
      ffmpeg: ffmpegBin,
      ffprobe: ffprobeBin,
      gh: ghBin
    },
    github,
    headless,
    alerts,
    prunedOrphanSnapshots: removedDirs,
    warnings
  }
}

export interface BatchCostPreview {
  action: 'plan' | 'suggest' | 'review' | 'master' | 'split'
  totalPlannedRuns: number
  requiresConfirmation: boolean
  confirmThreshold: number
  byAgent: Record<string, number>
  byProvider: Partial<Record<CliProviderId, number>>
  notes: string[]
}

/**
 * Computes Pre-Batch Cost & Quota Preview (§6.2 item 2).
 */
export function previewBatchCost(params: {
  action: BatchCostPreview['action']
  config: EffectiveSmartFlowsConfig
  agents?: string[]
  reviewsPerPlan?: number | 'all-peers'
  autoReview?: boolean
  skipInitialSynthesis?: boolean
}): BatchCostPreview {
  const { config } = params
  const byAgent: Record<string, number> = {}
  const byProvider: Partial<Record<CliProviderId, number>> = {}
  const notes: string[] = []

  const addRun = (agentId: string, count = 1): void => {
    byAgent[agentId] = (byAgent[agentId] ?? 0) + count
    const prov = config.agents[agentId]?.provider
    if (prov) {
      byProvider[prov] = (byProvider[prov] ?? 0) + count
    }
  }

  if (params.action === 'plan') {
    if (config.planning.clarify.enabled) {
      addRun(config.planning.clarify.agent, 1)
    }
    const planners = params.agents ?? config.planning.suggestions.agents
    for (const p of planners) addRun(p, 1)

    const revSpec = params.reviewsPerPlan ?? config.planning.crossReview.reviewsPerSuggestion
    const revPerPlan =
      revSpec === 'all-peers' ? Math.max(1, planners.length - 1) : revSpec
    for (let i = 0; i < planners.length; i++) {
      for (let r = 0; r < revPerPlan; r++) {
        const peer = planners[(i + r + 1) % planners.length] ?? planners[0]!
        addRun(peer, 1)
      }
    }
  } else if (params.action === 'suggest') {
    const planners = params.agents ?? config.planning.suggestions.agents
    for (const p of planners) addRun(p, 1)
    if (params.autoReview) {
      const revSpec = config.planning.crossReview.reviewsPerSuggestion
      const revPerPlan = revSpec === 'all-peers' ? Math.max(1, planners.length - 1) : revSpec
      for (const p of planners) addRun(p, revPerPlan)
    }
  } else if (params.action === 'review') {
    const reviewers = params.agents ?? [config.planning.suggestions.agents[0]!]
    for (const r of reviewers) addRun(r, 1)
  } else if (params.action === 'master') {
    const synth = params.agents?.[0] ?? config.planning.synthesis.agent
    // Step A + Step B = 2 turns (omitted when skipInitialSynthesis is true)
    if (!params.skipInitialSynthesis) {
      addRun(synth, 2)
    }
    for (const pass of config.planning.masterReviewPasses) {
      const count = Array.isArray(pass.reviewers) ? pass.reviewers.length : (pass.count ?? 1)
      const peer =
        Object.keys(config.agents).find(
          (id) => config.agents[id]?.family !== config.agents[synth]?.family
        ) ?? synth
      addRun(peer, count)
    }
    notes.push(
      `Up to ${config.planning.synthesis.maxAutoRevisionsPerInvocation ?? 0} auto-revision(s) may run if review passes request changes.`
    )
  } else if (params.action === 'split') {
    const decomp = params.agents?.[0] ?? config.planning.synthesis.decomposerAgent
    addRun(decomp, 1)
  }

  const totalPlannedRuns = Object.values(byAgent).reduce((a, b) => a + b, 0)
  const confirmThreshold = config.safety.confirmBatchAboveRuns

  return {
    action: params.action,
    totalPlannedRuns,
    requiresConfirmation: totalPlannedRuns > confirmThreshold,
    confirmThreshold,
    byAgent,
    byProvider,
    notes
  }
}
