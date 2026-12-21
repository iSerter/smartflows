import fs from 'node:fs'
import path from 'node:path'
import {
  CliAgentRegistry,
  probeAntigravityUsage,
  verifyOpenCodeModelSubscription,
  whichBinary,
  type CliProviderId,
  type DetectionResult
} from '@iserter/cli-agents'
import {
  RawSmartFlowsConfigSchema,
  type EffectiveSmartFlowsConfig,
  type RawSmartFlowsConfig
} from '../schemas/config'
import { getPresetTemplate, resolveEffectiveConfig } from '../schemas/presets'
import { isAgentCallable } from './pairing'
import { pruneOrphanedSnapshots } from './snapshots'
import { writeJsonAtomic } from './utils'

export const CONFIG_FILENAME = 'smartflows.json'

export function loadProjectConfig(repoRoot: string): {
  configPath: string
  existsOnDisk: boolean
  raw: RawSmartFlowsConfig
  effective: EffectiveSmartFlowsConfig
} {
  const configPath = path.join(repoRoot, CONFIG_FILENAME)
  if (!fs.existsSync(configPath)) {
    const raw: RawSmartFlowsConfig = { version: 1, preset: 'plan-standard' }
    return {
      configPath,
      existsOnDisk: false,
      raw,
      effective: resolveEffectiveConfig(raw)
    }
  }

  const parsedJson = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
  const raw = RawSmartFlowsConfigSchema.parse(parsedJson)
  const effective = resolveEffectiveConfig(raw)
  return {
    configPath,
    existsOnDisk: true,
    raw,
    effective
  }
}

export function saveProjectConfig(
  repoRoot: string,
  rawInput: unknown
): { configPath: string; effective: EffectiveSmartFlowsConfig } {
  const raw = RawSmartFlowsConfigSchema.parse(rawInput)
  const effective = resolveEffectiveConfig(raw)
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
  }
  prunedOrphanSnapshots: string[]
  warnings: string[]
}

/**
 * Runs `smartflows doctor` (§2.1 item 3, §3.2 item 2, §6.2):
 * - Zero-token subscription auth checks across all configured agents/providers;
 * - Live `agy usage --json` quota readout when Antigravity is signed in;
 * - `ffmpeg` / `ffprobe` / `git` binary checks;
 * - Orphaned external worktree/snapshot pruning.
 */
export async function runDoctor(params: {
  repoRoot: string
  registry?: CliAgentRegistry
  workRootDir?: string
  includeUsageProbe?: boolean
}): Promise<DoctorReport> {
  const registry = params.registry ?? new CliAgentRegistry()
  const loaded = loadProjectConfig(params.repoRoot)
  const config = loaded.effective

  const [providers, gitBin, ffmpegBin, ffprobeBin] = await Promise.all([
    registry.detectAll({ force: true }),
    whichBinary('git'),
    whichBinary('ffmpeg'),
    whichBinary('ffprobe')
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
  const warnings: string[] = []

  if (!ffmpegBin || !ffprobeBin) {
    warnings.push(
      'ffmpeg/ffprobe not found on PATH; deterministic video frame extraction will be skipped for video briefs.'
    )
  }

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

    // Check login expiry within 7 days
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
      ffprobe: ffprobeBin
    },
    prunedOrphanSnapshots: pruned.removedDirs,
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
