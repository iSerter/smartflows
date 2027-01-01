import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ZodError } from 'zod'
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
import { allowedHosts, createCredentialBridge } from '../sandbox/authBridge'
import { createDefaultSandboxRegistry } from '../sandbox/createRegistry'
import { runProcess } from '../sandbox/process'
import type { SandboxRegistry } from '../sandbox/registry'
import { selectSandbox } from '../sandbox/select'
import type { CredentialBridge, SandboxDriverId, SandboxReadiness } from '../sandbox/types'
import type { TaskGraphArtifact } from '../schemas/artifacts'
import type { CheckRecord } from '../schemas/implementation'
import { coveredWaves, longestChain, shouldReviewWave } from '../schemas/waves'
import {
  RawSmartFlowsConfigSchema,
  type AgentConfig,
  type EffectiveSmartFlowsConfig,
  type RawSmartFlowsConfig,
  type ReviewPassConfig,
  type SandboxBackend
} from '../schemas/config'
import {
  validateGithubSafety,
  type GithubSafetyIssue
} from '../schemas/githubSafety'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveEffectiveConfig,
  resolveWorkflow
} from '../schemas/presets'
import { workflowNames } from '../schemas/workflowLayers'
import type { DoctorAlert } from '../schemas/wireTypes'
import { toIssues } from '../schemas/zodIssues'
import { collectAuthAlerts, requiredAgentIds, type WorkflowAlertInput } from './alerts'
import { checkCodexAuthFilePerms, probeHeadless, type HeadlessProbeResult } from './headless'
import { checkGitVersion, type GitVersionCheck } from './implementation/gitPlumbing'
import { combineCheckCommands, requiredCheckCommands } from './implementation/checks'
import { computeFinalGateConfigHash, computeGateConfigHash } from './implementation/hashing'
import { findMissingAgent } from './implementation/preflight'
import { recordRelPath, type ImplementationRecords } from './implementation/records'
import { assignReviewers, authorRules, collectLandedAuthors } from './implementation/reviewerAssignment'
import { listDependencyCaches } from './implementation/setup'
import {
  AgentUnavailableError,
  assignCrossReviewers,
  isAgentCallable,
  NoReviewerAvailableError,
  resolveCallableAgentId,
  selectMasterPassReviewers,
  type ProposalForCrossReview
} from './pairing'
import { pruneOrphanedSnapshots } from './snapshots'
import { validateIndex } from './taskWorktrees'
import { computeRepoId, getSmartFlowsHomeDir, writeJsonAtomic } from './utils'

export const CONFIG_FILENAME = 'smartflows.json'

export class ConfigValidationError extends Error {
  readonly issues: GithubSafetyIssue[]

  constructor(issues: GithubSafetyIssue[]) {
    super(
      `Invalid configuration: ${issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ')}`
    )
    this.name = 'ConfigValidationError'
    this.issues = issues
  }
}

/** Zod prints its issues as JSON, which is unreadable in a terminal. */
function withReadableIssues<T>(parse: () => T): T {
  try {
    return parse()
  } catch (err) {
    throw err instanceof ZodError ? new ConfigValidationError(toIssues(err)) : err
  }
}

export function loadProjectConfig(repoRoot: string): {
  configPath: string
  existsOnDisk: boolean
  raw: RawSmartFlowsConfig
  effective: EffectiveSmartFlowsConfig
  githubRawEnabled: boolean
  githubSafetyIssues: GithubSafetyIssue[]
  /** Deprecated sandbox names in the file, for a hint in Doctor. */
  legacySandboxNames: string[]
} {
  const configPath = path.join(repoRoot, CONFIG_FILENAME)
  if (!fs.existsSync(configPath)) {
    const raw: RawSmartFlowsConfig = { version: 1, preset: 'plan-standard' }
    return {
      configPath,
      existsOnDisk: false,
      raw,
      effective: withReadableIssues(() => resolveEffectiveConfig(raw)),
      githubRawEnabled: false,
      githubSafetyIssues: [],
      legacySandboxNames: []
    }
  }

  const parsedJson = JSON.parse(fs.readFileSync(configPath, 'utf-8'))
  const raw = withReadableIssues(() => RawSmartFlowsConfigSchema.parse(parsedJson))
  const effective = withReadableIssues(() => resolveEffectiveConfig(raw))
  const validNames = workflowNames(raw, BUILTIN_PRESETS)
  const githubRawEnabled = effective.github.enabled
  const safety = validateGithubSafety(effective.github, validNames)
  if (githubRawEnabled && !safety.ok) {
    effective.github = { ...effective.github, enabled: false }
  }
  return {
    configPath,
    existsOnDisk: true,
    raw,
    effective,
    githubRawEnabled,
    githubSafetyIssues: safety.ok ? [] : safety.issues,
    legacySandboxNames: findLegacySandboxNames(parsedJson)
  }
}

/** Reads the file as written, because parsing already replaces these names. */
function findLegacySandboxNames(parsedJson: any): string[] {
  const sandbox = parsedJson?.implementation?.sandbox
  return [
    ...(sandbox?.backend === 'unsafe-local' ? ['`backend: "unsafe-local"`'] : []),
    ...(sandbox?.allowUnsafeLocal !== undefined ? ['`allowUnsafeLocal`'] : [])
  ]
}

/** The default workflow, if it is one of the project's own and not a preset. */
function customDefaultWorkflow(raw: RawSmartFlowsConfig): string | undefined {
  const name = raw.defaultWorkflow
  return name && raw.workflows && Object.hasOwn(raw.workflows, name) ? name : undefined
}

/** The agents that a slot of the file names. */
function slotAgentIds(slot: any): string[] {
  if (Array.isArray(slot)) {
    return slot.flatMap((pass) => (Array.isArray(pass.reviewers) ? pass.reviewers : []))
  }
  return [
    ...(slot.enabled === false ? [] : [slot.agent]),
    slot.decomposerAgent,
    ...(slot.agents ?? []),
    ...Object.values(slot.perWave ?? {}),
    ...Object.values(slot.perSubtask ?? {})
  ].filter((id): id is string => typeof id === 'string')
}

/**
 * Turns the path of a broken setting in a resolved config into a path that exists in the
 * file. `followsProject` is false for a workflow chosen by name, which ignores the
 * project's process slots.
 */
function savedIssuePath(
  raw: RawSmartFlowsConfig,
  errorPath: string,
  workflowName: string | undefined,
  followsProject: boolean
): string {
  // Pass IDs in brackets may contain dots.
  const [section, key] = errorPath.split('[')[0]!.split('.') as ['planning' | 'implementation', string]
  const defines = (layer: { planning?: object; implementation?: object } | undefined) => {
    const slots = layer?.[section]
    return Boolean(slots && Object.hasOwn(slots, key))
  }
  const workflow = workflowName === undefined ? undefined : raw.workflows![workflowName]!

  if (defines(workflow)) return `workflows.${workflowName}.${errorPath}`

  const inherited = followsProject || (section === 'implementation' && key === 'builder')
  if (inherited && defines(raw)) {
    if (workflow?.agents) {
      const agents = raw.agents ?? BUILTIN_PRESETS[workflow.extends].agents
      const slot = (raw[section] as Record<string, unknown>)[key]
      if (slotAgentIds(slot).every((id) => Object.hasOwn(agents, id))) {
        return `workflows.${workflowName}.agents`
      }
    }
    return errorPath
  }

  // A preset slot: the agents map lacks the agent that it needs.
  return workflow?.agents ? `workflows.${workflowName}.agents` : 'agents'
}

export function saveProjectConfig(
  repoRoot: string,
  rawInput: unknown
): { configPath: string; effective: EffectiveSmartFlowsConfig } {
  const raw = withReadableIssues(() => RawSmartFlowsConfigSchema.parse(rawInput))
  let effective: EffectiveSmartFlowsConfig
  try {
    effective = withReadableIssues(() => resolveEffectiveConfig(raw))
  } catch (err) {
    if (err instanceof UnknownWorkflowError) {
      throw new ConfigValidationError([{ path: 'defaultWorkflow', message: err.message }])
    }
    if (err instanceof WorkflowUnavailableError) {
      const name = customDefaultWorkflow(raw)
      const issuePath = err.path
        ? savedIssuePath(raw, err.path, name, true)
        : name
          ? `workflows.${name}`
          : ''
      throw new ConfigValidationError([{ path: issuePath, message: err.reason }])
    }
    throw err
  }

  const issues: GithubSafetyIssue[] = []
  if (raw.workflows) {
    for (const wfName of Object.keys(raw.workflows)) {
      if (!Object.hasOwn(raw.workflows, wfName)) continue
      try {
        resolveWorkflow(raw, wfName)
      } catch (err) {
        if (err instanceof WorkflowUnavailableError) {
          const issuePath = err.path
            ? savedIssuePath(raw, err.path, wfName, false)
            : `workflows.${wfName}`
          const namesWorkflow =
            issuePath === `workflows.${wfName}` || issuePath.startsWith(`workflows.${wfName}.`)
          issues.push({
            path: issuePath,
            message: namesWorkflow ? err.reason : `Workflow '${wfName}': ${err.reason}`
          })
        } else if (err instanceof ZodError) {
          for (const iss of toIssues(err)) {
            issues.push({
              path: iss.path ? `workflows.${wfName}.${iss.path}` : `workflows.${wfName}`,
              message: iss.message
            })
          }
        } else {
          issues.push({
            path: `workflows.${wfName}`,
            message: err instanceof Error ? err.message : String(err)
          })
        }
      }
    }
  }

  const validNames = workflowNames(raw, BUILTIN_PRESETS)
  const safety = validateGithubSafety(effective.github, validNames)
  if (!safety.ok) {
    issues.push(...safety.issues)
  }
  if (issues.length > 0) {
    throw new ConfigValidationError(issues)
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

export interface SandboxBackendDoctorEntry extends SandboxReadiness {
  driverId: SandboxDriverId
  /** `skipped` and `timed-out` mean that nothing is known, not that the backend is broken. */
  status: 'ready' | 'unavailable' | 'timed-out' | 'skipped'
  image: 'present' | 'missing' | 'unknown'
}

export interface BuilderLoginDoctorEntry {
  provider: CliProviderId
  /** Only for OpenCode, whose login belongs to the provider in the model name. */
  model?: string
  agentIds: string[]
  available: boolean
  /** The login exists, but its use in a sandbox was never confirmed on a real host. */
  unverified?: boolean
  detail?: string
  remediation?: string
}

/** What can be learned without changing anything. */
export interface SandboxReadinessSection {
  /** `implementation.enabled`. */
  enabled: boolean
  configuredBackend: SandboxBackend
  /** Backend a run would use now, as far as the probes could tell. */
  selected: SandboxDriverId | null
  /** Why nothing was selected, and the fix. */
  detail?: string
  remediation?: string
  /** Backends considered for the selection, in order of preference. */
  tried: SandboxDriverId[]
  backends: SandboxBackendDoctorEntry[]
  git: GitVersionCheck
  /** Logins copied into a sandbox. Empty for local builds and while implementation is disabled. */
  logins: BuilderLoginDoctorEntry[]
  /** Local builds only: why the project has no builder or reviewer available. */
  agentProblem?: string
  /** Local builds only: the same for each named workflow. Absent when there is none. */
  workflowAgentProblems?: { workflow: string; detail: string }[]
}

/** A config that enables implementation. A `null` workflow is the project's own config. */
export interface BuildingConfig {
  workflow: string | null
  config: EffectiveSmartFlowsConfig
}

export interface SandboxDoctorSection extends SandboxReadinessSection {
  /** Bytes for all repositories, or null when they could not be measured. */
  disk: {
    dependencyCacheBytes: number | null
    /** Includes planning snapshots, which share the directory. */
    buildTreeBytes: number | null
  }
  /** Names of removed resources whose owner was dead. */
  reaped: string[]
  teardownFailures: { driverId: SandboxDriverId | null; message: string }[]
  /** Owner files that could not be parsed, and are never reaped. */
  unreadableOwnerRecords: string[]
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
  /** Absent in reports of older versions. */
  sandbox?: SandboxDoctorSection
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

const PROBE_TIMEOUT_MS = 10_000
/** The Tart probe clones and boots a VM. */
const TART_PROBE_TIMEOUT_MS = 60_000
const REAP_TIMEOUT_MS = 60_000
const DISK_TIMEOUT_MS = 10_000

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** Stops waiting, not the work itself. */
async function withDeadline<T>(work: Promise<T>, ms: number, onTimeout: () => T): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  try {
    return await Promise.race([
      work,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), ms)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Test seams shared by `runDoctor` and `collectAlertsForProject`. */
export interface SandboxProbeOptions {
  /** Pass the long-lived registry of a server, whose Tart driver remembers a good probe. */
  sandboxRegistry?: SandboxRegistry
  credentialBridge?: CredentialBridge
  gitVersionProbe?: () => Promise<GitVersionCheck>
  sandboxProbeTimeoutMs?: number
  platform?: NodeJS.Platform
}

async function probeBackend(
  registry: SandboxRegistry,
  driverId: SandboxDriverId,
  opts: { skipTart: string | null; timeoutMs?: number }
): Promise<SandboxBackendDoctorEntry> {
  const unknown = (status: 'skipped' | 'timed-out', detail: string): SandboxBackendDoctorEntry => ({
    driverId,
    status,
    image: 'unknown',
    available: false,
    detail
  })
  if (driverId === 'tart' && opts.skipTart) return unknown('skipped', opts.skipTart)
  const timeoutMs =
    opts.timeoutMs ?? (driverId === 'tart' ? TART_PROBE_TIMEOUT_MS : PROBE_TIMEOUT_MS)
  return withDeadline(
    registry.probe(driverId).then((readiness): SandboxBackendDoctorEntry => ({
      ...readiness,
      driverId,
      status: readiness.available ? 'ready' : 'unavailable',
      image: readiness.imageDigest
        ? 'present'
        : /\bimage '[^']*' is missing/.test(readiness.detail ?? '')
          ? 'missing'
          : 'unknown'
    })),
    timeoutMs,
    // A Tart probe goes on and removes its VM. If this process ends first, the owner
    // record lets the next doctor remove it.
    () => unknown('timed-out', `The probe did not finish within ${timeoutMs / 1000} s.`)
  )
}

function evaluateNamedWorkflows(
  raw: RawSmartFlowsConfig,
  providers: Record<CliProviderId, DetectionResult>
): {
  workflowWarnings: WorkflowAlertInput[]
  buildingConfigs: BuildingConfig[]
} {
  const workflowWarnings: WorkflowAlertInput[] = []
  const buildingConfigs: BuildingConfig[] = []
  if (!raw.workflows) return { workflowWarnings, buildingConfigs }

  for (const wfName of Object.keys(raw.workflows)) {
    if (!Object.hasOwn(raw.workflows, wfName)) continue
    try {
      const resolved = resolveWorkflow(raw, wfName)
      const wfConfig = resolved.config
      if (wfConfig.implementation.enabled) {
        buildingConfigs.push({ workflow: wfName, config: wfConfig })
      }
      const uncallableAgents: Array<{ agentId: string; reason: string }> = []
      for (const agentId of requiredAgentIds(wfConfig)) {
        const agentCfg = wfConfig.agents[agentId]
        if (!agentCfg) continue
        const check = isAgentCallable(agentCfg, providers)
        if (!check.ok) {
          uncallableAgents.push({ agentId, reason: check.reason ?? 'Unavailable' })
        }
      }
      if (uncallableAgents.length > 0) {
        workflowWarnings.push({ name: wfName, uncallableAgents })
      }
    } catch (err) {
      const brokenReason =
        err instanceof WorkflowUnavailableError
          ? err.reason
          : err instanceof Error
            ? err.message
            : String(err)
      workflowWarnings.push({ name: wfName, brokenReason })
    }
  }
  return { workflowWarnings, buildingConfigs }
}

async function probeBuilderLogins(
  configs: EffectiveSmartFlowsConfig[],
  bridge: CredentialBridge
): Promise<BuilderLoginDoctorEntry[]> {
  const groups = new Map<string, { provider: CliProviderId; model: string; agentIds: string[] }>()
  for (const config of configs) {
    for (const [agentId, { provider, model }] of Object.entries(config.agents)) {
      const key = provider === 'opencode' ? `${provider} ${model}` : provider
      const group = groups.get(key)
      if (group) {
        if (!group.agentIds.includes(agentId)) group.agentIds.push(agentId)
      } else {
        groups.set(key, { provider, model, agentIds: [agentId] })
      }
    }
  }
  const stepTimeoutMs = Math.round(
    (configs[0]?.safety.stepTimeoutMinutes ?? 20) * 60_000
  )
  return Promise.all(
    [...groups.values()].map(async ({ provider, model, agentIds }) => {
      const login = await bridge.stage({
        provider,
        model,
        stepTimeoutMs
      })
      return {
        provider,
        ...(provider === 'opencode' ? { model } : {}),
        agentIds,
        // Named one by one, so that the staged payload can never slip into a report.
        ...(login.available
          ? { available: true, ...(login.unverified ? { unverified: true } : {}) }
          : { available: false, detail: login.detail, remediation: login.remediation })
      }
    })
  )
}

async function collectSandboxReadiness(
  config: EffectiveSmartFlowsConfig,
  registry: SandboxRegistry,
  opts: SandboxProbeOptions & {
    readOnly: boolean
    providers: Record<CliProviderId, DetectionResult>
    buildingConfigs?: BuildingConfig[]
    /** Set when the project's default is one of its own workflows. */
    defaultWorkflow?: string
  }
): Promise<SandboxReadinessSection> {
  const { sandbox } = config.implementation
  const effectiveBuildingConfigs =
    opts.buildingConfigs ?? (config.implementation.enabled ? [{ workflow: null, config }] : [])
  const enabled = effectiveBuildingConfigs.length > 0
  const local = sandbox.backend === 'local'
  const skipTart = local
    ? 'Not checked, because this project builds without a sandbox.'
    : opts.readOnly
    ? 'Not checked here, because the check boots a VM. Run `smartflows doctor`.'
    : enabled
      ? null
      : 'Not checked while implementation is disabled, because the check boots a VM.'
  const [backends, git, logins] = await Promise.all([
    Promise.all(
      registry.driverIds.map((id) =>
        probeBackend(registry, id, {
          skipTart,
          timeoutMs: opts.sandboxProbeTimeoutMs
        })
      )
    ),
    (opts.gitVersionProbe ?? checkGitVersion)(),
    enabled && !local
      ? probeBuilderLogins(
          effectiveBuildingConfigs.map((b) => b.config),
          opts.credentialBridge ?? createCredentialBridge()
        )
      : []
  ])

  const tried: SandboxDriverId[] = []
  const selection = await selectSandbox({
    config: sandbox,
    platform: opts.platform ?? process.platform,
    // Reuses the results above, so no backend is probed twice.
    probe: async (id) => {
      tried.push(id)
      return (
        backends.find((b) => b.driverId === id) ?? {
          available: false,
          detail: `The '${id}' backend is not registered.`
        }
      )
    }
  })
  let agentProblem: string | null = null
  const workflowAgentProblems: { workflow: string; detail: string }[] = []
  if (enabled && local) {
    // The project's own config is first, so its problem is known for the comparison.
    for (const { workflow, config: bc } of effectiveBuildingConfigs) {
      const { builder } = bc.implementation
      const problem = findMissingAgent(
        bc,
        [builder.agent, ...Object.values(builder.perWave), ...Object.values(builder.perSubtask)],
        opts.providers,
        opts.providers
      )
      if (!problem) continue
      if (workflow === null) agentProblem = problem
      else if (workflow !== opts.defaultWorkflow || problem !== agentProblem) {
        workflowAgentProblems.push({ workflow, detail: problem })
      }
    }
    if (agentProblem && opts.defaultWorkflow) {
      agentProblem = `Default workflow '${opts.defaultWorkflow}': ${agentProblem}`
    }
  }
  return {
    enabled,
    ...(agentProblem ? { agentProblem } : {}),
    ...(workflowAgentProblems.length > 0 ? { workflowAgentProblems } : {}),
    configuredBackend: sandbox.backend,
    selected: selection.ok ? selection.driverId : null,
    ...(selection.ok ? {} : { detail: selection.detail, remediation: selection.remediation }),
    tried,
    backends,
    git,
    logins
  }
}

async function reapSandboxes(
  registry: SandboxRegistry
): Promise<Pick<SandboxDoctorSection, 'reaped' | 'teardownFailures' | 'unreadableOwnerRecords'>> {
  const failed = (message: string) => ({
    reaped: [],
    teardownFailures: [{ driverId: null, message }],
    unreadableOwnerRecords: []
  })
  return withDeadline(
    registry.reapOrphans().then(
      (report) => ({
        reaped: report.reaped,
        teardownFailures: report.failures.map((f) => ({
          driverId: f.driverId,
          message: f.error.message
        })),
        unreadableOwnerRecords: report.unreadable
      }),
      (err: unknown) => failed(`Leftover sandboxes could not be listed: ${errorText(err)}`)
    ),
    REAP_TIMEOUT_MS,
    () => failed(`Removing leftover sandboxes takes longer than ${REAP_TIMEOUT_MS / 1000} s.`)
  )
}

async function measureSandboxDisk(params: {
  homeDir?: string
  workRootDir?: string
}): Promise<SandboxDoctorSection['disk']> {
  const homeDir = params.homeDir ?? getSmartFlowsHomeDir()
  let dependencyCacheBytes: number | null = null
  try {
    dependencyCacheBytes = listDependencyCaches(
      path.join(homeDir, 'cache', 'dependencies')
    ).reduce((sum, entry) => sum + entry.sizeBytes, 0)
  } catch {
    /* reported as unknown */
  }

  const workDir = params.workRootDir ?? path.join(homeDir, 'work')
  let buildTreeBytes: number | null = fs.existsSync(workDir) ? null : 0
  if (buildTreeBytes === null) {
    try {
      // A tree with installed dependencies is too large to walk on the event loop. `du`
      // fails when a running build deletes a file, but still prints the total.
      const { status, stdout } = await runProcess(['du', '-sk', workDir], {
        timeoutMs: DISK_TIMEOUT_MS
      })
      const total = /^(\d+)\s/.exec(stdout)?.[1]
      if (status === 'exited' && total) buildTreeBytes = Number(total) * 1024
    } catch {
      /* reported as unknown */
    }
  }
  return { dependencyCacheBytes, buildTreeBytes }
}

/**
 * Lightweight alert collector used by `GET /api/alerts`: runs non-forced detection
 * and performs NO snapshot pruning. It never reaps sandboxes and never boots a VM.
 */
export async function collectAlertsForProject(params: SandboxProbeOptions & {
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

  const wfEval = evaluateNamedWorkflows(loaded.raw, providers)
  const buildingConfigs: BuildingConfig[] = [
    ...(config.implementation.enabled ? [{ workflow: null, config }] : []),
    ...wfEval.buildingConfigs
  ]

  const sandbox =
    buildingConfigs.length > 0
      ? await collectSandboxReadiness(
          config,
          params.sandboxRegistry ??
            createDefaultSandboxRegistry({
              config: config.implementation.sandbox,
              homeDir: params.homeDir
            }),
          {
            ...params,
            providers,
            readOnly: true,
            buildingConfigs,
            defaultWorkflow: customDefaultWorkflow(loaded.raw)
          }
        )
      : undefined

  return collectAuthAlerts({
    config,
    agents,
    sandbox,
    buildingConfigs,
    workflowWarnings: wfEval.workflowWarnings,
    ghAuth,
    ghInstalled: Boolean(ghBin),
    headless,
    hostname,
    now: params.now,
    codexAuthPerms: checkCodexAuthFilePerms(),
    githubRawEnabled: loaded.githubRawEnabled,
    githubSafetyIssues: loaded.githubSafetyIssues,
    validWorkflowNames: workflowNames(loaded.raw, BUILTIN_PRESETS),
    legacySandboxNames: loaded.legacySandboxNames
  })
}

/**
 * Runs `smartflows doctor` (§2.1 item 3, §3.2 item 2, §6.2, M4A §3.8):
 * - Zero-token subscription auth checks across all configured agents/providers;
 * - Live `agy usage --json` quota readout when Antigravity is signed in;
 * - `ffmpeg` / `ffprobe` / `git` / `gh` binary checks;
 * - GitHub CLI + headless/systemd readiness probes + structured `alerts[]`;
 * - Orphaned external worktree/snapshot pruning (including indexed task worktrees);
 * - Sandbox readiness, and removal of sandboxes whose owner is dead.
 */
export async function runDoctor(params: SandboxProbeOptions & {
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

  const wfEval = evaluateNamedWorkflows(loaded.raw, providers)
  const buildingConfigs: BuildingConfig[] = [
    ...(config.implementation.enabled ? [{ workflow: null, config }] : []),
    ...wfEval.buildingConfigs
  ]

  const sandboxRegistry =
    params.sandboxRegistry ??
    createDefaultSandboxRegistry({
      config: config.implementation.sandbox,
      homeDir: params.homeDir
    })
  const [readiness, reapReport, disk] = await Promise.all([
    collectSandboxReadiness(config, sandboxRegistry, {
      ...params,
      providers,
      readOnly: false,
      buildingConfigs,
      defaultWorkflow: customDefaultWorkflow(loaded.raw)
    }),
    reapSandboxes(sandboxRegistry),
    measureSandboxDisk(params)
  ])
  const sandbox: SandboxDoctorSection = { ...readiness, disk, ...reapReport }
  warnings.push(...sandbox.teardownFailures.map((f) => f.message))

  const alerts = collectAuthAlerts({
    config,
    agents,
    sandbox,
    buildingConfigs,
    workflowWarnings: wfEval.workflowWarnings,
    ghAuth: github.auth,
    ghInstalled: github.installed,
    headless,
    hostname,
    codexAuthPerms: checkCodexAuthFilePerms(),
    githubRawEnabled: loaded.githubRawEnabled,
    githubSafetyIssues: loaded.githubSafetyIssues,
    validWorkflowNames: workflowNames(loaded.raw, BUILTIN_PRESETS),
    legacySandboxNames: loaded.legacySandboxNames
  })

  for (const a of alerts) {
    if (!warnings.includes(a.title)) {
      warnings.push(a.title)
    }
  }

  // Healthy if every required agent is either callable or has a callable fallback. Sandbox
  // problems only raise alerts.
  const overallHealthy = [...requiredAgentIds(config)].every((id) => {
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
    sandbox,
    alerts,
    prunedOrphanSnapshots: removedDirs,
    warnings
  }
}

export interface BatchCostPreview {
  action: 'plan' | 'propose' | 'review' | 'master' | 'split' | 'implement' | 'check'
  /** For `implement` this is the worst case, as are `byAgent` and `byProvider`. */
  totalPlannedRuns: number
  /** Only for `implement`: every step passes the first time. */
  minRuns?: number
  /** Only for `implement`: every repair and revision round is used. */
  maxRuns?: number
  requiresConfirmation: boolean
  confirmThreshold: number
  byAgent: Record<string, number>
  byProvider: Partial<Record<CliProviderId, number>>
  notes: string[]
  /** The remaining fields are only for `implement`. */
  builders?: BuilderPreview[]
  /** Subtask IDs, the first dependency first. */
  longestChain?: string[]
  /** Measured time of one check run, never an estimate of the build. */
  checkDuration?: { checksMs: number; finalChecksMs?: number; recordPath: string }
  place?: BuildPlace
  cleanupFindingCount?: number
}

export interface BuilderPreview {
  scopeId: string
  wave: number
  agentId: string
  model: string
  effort?: string
  source: 'default' | 'wave' | 'subtask' | 'override'
  /** The configured agent, when another one builds in its place. */
  fallbackFor?: string
}

export interface BuildPlace {
  backend: string
  branch: string
  /** The folder that holds the copies the builders work in. */
  workDir: string
}

/** Providers that a sandbox can never run in a phase, whatever this machine has installed. */
function sandboxDetections(
  phase: 'build' | 'review',
  backend: SandboxBackend
): Partial<Record<CliProviderId, DetectionResult>> {
  if (backend === 'local') return {}
  const missing: DetectionResult = { installed: true, authStatus: 'missing' }
  return {
    ...(allowedHosts('antigravity', '').length === 0 ? { antigravity: missing } : {}),
    // Same rule as `CANNOT_REVIEW` in `sandboxedProvider.ts`.
    ...(phase === 'review' ? { codex: missing } : {})
  }
}

interface ImplementPreviewInput {
  config: EffectiveSmartFlowsConfig
  graph?: Pick<TaskGraphArtifact, 'subtasks'>
  landedSubtaskIds?: string[]
  wave?: number
  subtaskId?: string
  builder?: string
  /** Backend that overrides the configured one. */
  sandbox?: SandboxBackend
  /** Landed authors and measured check times. The caller loads them. */
  records?: Pick<ImplementationRecords, 'build' | 'landing' | 'check'>
  place?: BuildPlace
  /** Set for a clean-up: the open findings that it would answer. */
  cleanupFindingCount?: number
}

/** The newest baseline that ran exactly these commands under the current settings. */
function measureChecks(
  params: ImplementPreviewInput
): BatchCostPreview['checkDuration'] {
  const impl = params.config.implementation
  const local = (params.sandbox ?? impl.sandbox.backend) === 'local'
  const newest = (final: boolean): { ms: number; record: CheckRecord } | null => {
    const commands = combineCheckCommands(final ? impl.finalChecks : impl.checks)
    if (commands.length === 0) return null
    const configHash = final ? computeFinalGateConfigHash(impl) : computeGateConfigHash(impl)
    const record = params.records?.check.findLast(
      (c) =>
        c.scopeId === 'baseline' &&
        (c.final ?? false) === final &&
        c.configHash === configHash &&
        (c.unsandboxed === true) === local &&
        // A run that stopped early did not time every command.
        commands.every((command) => c.results.some((r) => r.command === command))
    )
    return record ? { ms: record.results.reduce((sum, r) => sum + r.durationMs, 0), record } : null
  }
  const normal = newest(false)
  if (!normal) return undefined
  const final = newest(true)
  return {
    checksMs: normal.ms,
    ...(final ? { finalChecksMs: final.ms } : {}),
    recordPath: recordRelPath('check', normal.record)
  }
}

/** Counts runs in the order of the pipeline: subtasks, then the gate of each finished wave. */
function previewImplement(
  params: ImplementPreviewInput,
  addRun: (agentId: string, count: number) => void,
  notes: string[]
): { minRuns: number; maxRuns: number; builders: BuilderPreview[] } {
  const { config, graph, wave, subtaskId } = params
  const impl = config.implementation
  const backend = params.sandbox ?? impl.sandbox.backend
  const place = backend === 'local' ? 'on this machine' : 'in a sandbox'
  if (!graph) {
    throw new Error('An implement preview needs the task graph. Run `smartflows split` first.')
  }
  const selectedSubtask = graph.subtasks.find((t) => t.id === subtaskId)
  if (subtaskId !== undefined && !selectedSubtask) throw new Error(`Unknown subtask '${subtaskId}'`)
  if (wave !== undefined && !graph.subtasks.some((t) => t.wave === wave)) {
    throw new Error(`The task graph has no wave ${wave}`)
  }

  const cleanup = params.cleanupFindingCount !== undefined
  const landed = new Set(params.landedSubtaskIds)
  const remaining = graph.subtasks.filter(
    (t) =>
      !cleanup &&
      !landed.has(t.id) &&
      (wave === undefined || t.wave === wave) &&
      (subtaskId === undefined || t.id === subtaskId)
  )
  const remainingIds = new Set(remaining.map((t) => t.id))
  let minRuns = 0
  let maxRuns = 0
  const count = (agentId: string, min: number, max: number): void => {
    minRuns += min
    maxRuns += max
    if (max > 0) addRun(agentId, max)
  }
  const note = (text: string): void => {
    if (!notes.includes(text)) notes.push(text)
  }

  /** Same precedence as the builder invoker, whose scope for wave fixes is `W<N>`. */
  const builderFor = (scopeId: string, scopeWave: number): string => {
    const requestedAgentId =
      params.builder ??
      impl.builder.perSubtask[scopeId] ??
      impl.builder.perWave[String(scopeWave)] ??
      impl.builder.agent
    try {
      return resolveCallableAgentId({
        requestedAgentId,
        config,
        detections: sandboxDetections('build', backend)
      }).agentId
    } catch (err) {
      if (!(err instanceof AgentUnavailableError)) throw err
      note(`Builder '${requestedAgentId}' cannot run ${place} and has no fallback.`)
      return requestedAgentId
    }
  }

  const reviewersFor = (pass: ReviewPassConfig, authors: string[], subject: string): string[] => {
    try {
      return assignReviewers({
        config,
        detections: sandboxDetections('review', backend),
        pass,
        rules: authorRules(config, params.records ?? { build: [] }, authors),
        authorAgentIds: authors,
        standing: [],
        subject
      }).map((a) => a.agentId)
    } catch (err) {
      if (!(err instanceof NoReviewerAvailableError)) throw err
      note(`No configured agent can review pass '${pass.id}' ${place}, so a run would pause there.`)
      return []
    }
  }

  const reviseRounds = (passes: ReviewPassConfig[]): number =>
    passes.reduce((sum, p) => sum + p.defaultReviseRounds, 0)

  for (const subtask of remaining) {
    const builder = builderFor(subtask.id, subtask.wave)
    count(builder, 1, 1 + impl.builder.autoRepairRounds + reviseRounds(impl.codeReviewPasses))
    // A sibling that lands first can force a rebase, which repeats the last pass.
    const rebase = graph.subtasks.some((t) => t.wave === subtask.wave && t.id !== subtask.id) ? 1 : 0
    for (const [i, pass] of impl.codeReviewPasses.entries()) {
      const last = i === impl.codeReviewPasses.length - 1
      const rounds = 1 + pass.defaultReviseRounds + (last ? rebase : 0)
      for (const reviewer of reviewersFor(pass, [builder], 'code')) count(reviewer, 1, rounds)
    }
  }

  const waves = [...new Set(graph.subtasks.map((t) => t.wave))].sort((a, b) => a - b)
  const lastSelectedWave = selectedSubtask?.wave ?? wave ?? Infinity
  for (const w of waves) {
    const subtasks = graph.subtasks.filter((t) => t.wave === w)
    if (!subtasks.every((t) => landed.has(t.id) || remainingIds.has(t.id))) continue
    // A clean-up is an integration fix of the last wave, reviewed by every pass.
    const cleansUp = cleanup && w === waves.at(-1)
    const finishesNow = cleansUp || subtasks.some((t) => remainingIds.has(t.id))
    // A later landing proves that this gate has passed. Otherwise it may still be open.
    const mayBeOpen =
      w <= lastSelectedWave && !graph.subtasks.some((t) => t.wave > w && landed.has(t.id))
    if (!finishesNow && !mayBeOpen) continue
    const passes = shouldReviewWave(impl, graph, w) ? impl.integrationReviewPasses : []

    const fixer = builderFor(`W${w}`, w)
    // The review also covers the waves before this one that had none.
    const covered = new Set(coveredWaves(impl, graph, w))
    const nodes = graph.subtasks.filter((t) => covered.has(t.wave))
    const records = params.records ?? { build: [], landing: [] }
    const real = nodes
      .filter((t) => landed.has(t.id))
      .map((t) => ({ t, authors: collectLandedAuthors(records, [t.id]) }))
    const known = new Set(real.filter((r) => r.authors.length > 0).map((r) => r.t.id))
    const authors = [
      ...new Set([
        ...nodes.filter((t) => !known.has(t.id)).map((t) => builderFor(t.id, t.wave)),
        ...real.flatMap((r) => r.authors),
        ...(cleansUp ? [fixer] : []),
        ...collectLandedAuthors(records, [...covered].map((n) => `W${n}`))
      ])
    ]
    for (const pass of passes) {
      for (const reviewer of reviewersFor(pass, authors, `W${w}`)) {
        count(reviewer, finishesNow ? 1 : 0, 1 + pass.defaultReviseRounds)
      }
    }
    if (cleansUp) count(fixer, 1, 1 + impl.builder.autoRepairRounds)
    // Red wave checks need a fix as well, paid from the wave's repair rounds.
    const revisions = reviseRounds(passes)
    if (revisions > 0 || requiredCheckCommands(impl, w === waves.at(-1)).length > 0) {
      count(fixer, 0, revisions + impl.builder.autoRepairRounds)
    }
  }

  notes.push(
    `${cleanup ? `A clean-up of ${params.cleanupFindingCount} open finding(s)` : `${remaining.length} subtask(s) to build`}. Between ${minRuns} and ${maxRuns} runs, depending on repairs and revisions.`,
    'Repeats after a quota or login failure are not counted.'
  )

  const builders = remaining.map((t): BuilderPreview => {
    const perSubtask = impl.builder.perSubtask[t.id]
    const perWave = impl.builder.perWave[String(t.wave)]
    const requested = params.builder ?? perSubtask ?? perWave ?? impl.builder.agent
    const agentId = builderFor(t.id, t.wave)
    const agent = config.agents[agentId]!
    return {
      scopeId: t.id,
      wave: t.wave,
      agentId,
      model: agent.model,
      ...(agent.effort ? { effort: agent.effort } : {}),
      source: params.builder ? 'override' : perSubtask ? 'subtask' : perWave ? 'wave' : 'default',
      ...(agentId === requested ? {} : { fallbackFor: requested })
    }
  })
  if (cleanup) {
    const wave = waves.at(-1)!
    const perSubtask = impl.builder.perSubtask[`W${wave}`]
    const perWave = impl.builder.perWave[String(wave)]
    const requested = params.builder ?? perSubtask ?? perWave ?? impl.builder.agent
    const agentId = builderFor(`W${wave}`, wave)
    const agent = config.agents[agentId]!
    builders.push({
      scopeId: `W${wave}`,
      wave,
      agentId,
      model: agent.model,
      ...(agent.effort ? { effort: agent.effort } : {}),
      source: params.builder ? 'override' : perSubtask ? 'subtask' : perWave ? 'wave' : 'default',
      ...(agentId === requested ? {} : { fallbackFor: requested })
    })
  }
  return { minRuns, maxRuns, builders }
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
  skipClarify?: boolean
  detections?: Partial<Record<CliProviderId, DetectionResult>>
  /** The remaining fields apply to `implement`, which cannot do without the graph. */
  graph?: Pick<TaskGraphArtifact, 'subtasks'>
  landedSubtaskIds?: string[]
  wave?: number
  subtaskId?: string
  /** Agent ID that overrides every configured builder. */
  builder?: string
  /** Backend that overrides the configured one. */
  sandbox?: SandboxBackend
  records?: ImplementPreviewInput['records']
  place?: BuildPlace
  cleanupFindingCount?: number
}): BatchCostPreview {
  const { config } = params
  const detections = params.detections ?? {}
  const byAgent: Record<string, number> = {}
  const byProvider: Partial<Record<CliProviderId, number>> = {}
  const notes: string[] = []
  let range: { minRuns: number; maxRuns: number } | null = null
  let details: Partial<BatchCostPreview> = {}

  const addRun = (agentId: string, count = 1): void => {
    byAgent[agentId] = (byAgent[agentId] ?? 0) + count
    const prov = config.agents[agentId]?.provider
    if (prov) {
      byProvider[prov] = (byProvider[prov] ?? 0) + count
    }
  }

  const note = (text: string): void => {
    if (!notes.includes(text)) notes.push(text)
  }

  const resolveAgent = (
    requestedAgentId: string
  ): { agentId: string; agent: AgentConfig } | null => {
    try {
      return resolveCallableAgentId({ requestedAgentId, config, detections })
    } catch (err) {
      if (err instanceof AgentUnavailableError) {
        note(err.message)
        return null
      }
      throw err
    }
  }

  const countProposalsAndCrossReviews = (
    requestedPlanners: string[],
    reviewsPerProposal: number | 'all-peers'
  ): void => {
    const proposals: ProposalForCrossReview[] = []
    for (let i = 0; i < requestedPlanners.length; i++) {
      const resolved = resolveAgent(requestedPlanners[i]!)
      if (!resolved) continue
      addRun(resolved.agentId, 1)
      proposals.push({
        id: `P${String(i + 1).padStart(2, '0')}`,
        agentId: resolved.agentId,
        family: resolved.agent.family,
        configuredModel: resolved.agent.model
      })
    }

    if (reviewsPerProposal === 0 || proposals.length === 0) return

    const assignments = assignCrossReviewers({
      proposals,
      reviewsPerProposal,
      policy: config.planning.crossReview.policy,
      config,
      detections
    })
    for (const asgn of assignments) {
      addRun(asgn.reviewerAgentId, 1)
    }
    for (const proposal of proposals) {
      if (!assignments.some((a) => a.targetProposalId === proposal.id)) {
        note(`No callable peer reviewer available for proposal by '${proposal.agentId}'.`)
      }
    }
  }

  if (params.action === 'plan') {
    if (config.planning.clarify.enabled && !params.skipClarify) {
      const clarify = resolveAgent(config.planning.clarify.agent)
      if (clarify) addRun(clarify.agentId, 1)
    }
    const planners = params.agents ?? config.planning.proposals.agents
    const reviewsPerProposal =
      params.reviewsPerPlan ?? config.planning.crossReview.reviewsPerProposal
    countProposalsAndCrossReviews(planners, reviewsPerProposal)
  } else if (params.action === 'propose') {
    const planners = params.agents ?? config.planning.proposals.agents
    const reviewsPerProposal = params.autoReview
      ? config.planning.crossReview.reviewsPerProposal
      : 0
    countProposalsAndCrossReviews(planners, reviewsPerProposal)
  } else if (params.action === 'review') {
    const reviewers = params.agents ?? [config.planning.proposals.agents[0]!]
    for (const r of reviewers) {
      const resolved = resolveAgent(r)
      if (resolved) addRun(resolved.agentId, 1)
    }
  } else if (params.action === 'master') {
    const synthRequested = params.agents?.[0] ?? config.planning.synthesis.agent
    const synthResolved = resolveAgent(synthRequested)
    // Step A + Step B = 2 turns (omitted when skipInitialSynthesis is true)
    if (synthResolved && !params.skipInitialSynthesis) {
      addRun(synthResolved.agentId, 2)
    }
    const synthId = synthResolved?.agentId ?? synthRequested
    const synthFamily = synthResolved?.agent.family ?? config.agents[synthRequested]!.family
    for (const pass of config.planning.masterReviewPasses) {
      try {
        const reviewerIds = selectMasterPassReviewers({
          pass,
          synthesizerAgentId: synthId,
          synthesizerFamily: synthFamily,
          config,
          detections
        })
        for (const reviewerId of reviewerIds) {
          addRun(reviewerId, 1)
        }
      } catch (err) {
        if (err instanceof NoReviewerAvailableError || err instanceof AgentUnavailableError) {
          note(err.message)
        } else {
          throw err
        }
      }
    }
    notes.push(
      `Up to ${config.planning.synthesis.maxAutoRevisionsPerInvocation ?? 0} auto-revision(s) may run if review passes request changes.`
    )
  } else if (params.action === 'split') {
    const decomp = params.agents?.[0] ?? config.planning.synthesis.decomposerAgent
    addRun(decomp, 1)
    const { min, max } = config.planning.synthesis.targetSubtasks
    notes.push(`Soft target: ${min}–${max} subtasks. A split may exceed it with a justification.`)
  } else if (!config.implementation.enabled) {
    notes.push('Implementation is disabled. Set `implementation.enabled` to true in smartflows.json.')
    if (params.action === 'implement') range = { minRuns: 0, maxRuns: 0 }
  } else if (params.action === 'implement') {
    const { builders, ...runs } = previewImplement(params, addRun, notes)
    range = runs
    const checkDuration = measureChecks(params)
    details = {
      builders,
      // `previewImplement` has already refused a missing graph.
      longestChain: longestChain(params.graph!.subtasks),
      ...(checkDuration ? { checkDuration } : {}),
      ...(params.place ? { place: params.place } : {}),
      ...(params.cleanupFindingCount === undefined
        ? {}
        : { cleanupFindingCount: params.cleanupFindingCount })
    }
  } else {
    notes.push('Checks use no AI runs.')
  }

  const totalPlannedRuns = Object.values(byAgent).reduce((a, b) => a + b, 0)
  const confirmThreshold = config.safety.confirmBatchAboveRuns

  return {
    action: params.action,
    totalPlannedRuns,
    ...(range ?? {}),
    requiresConfirmation: totalPlannedRuns > confirmThreshold,
    confirmThreshold,
    byAgent,
    byProvider,
    notes,
    ...details
  }
}
