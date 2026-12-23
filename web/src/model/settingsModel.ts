import {
  validateGithubSafety,
  type GithubConfigLike,
  type GithubSafetyIssue
} from '../../../src/schemas/githubSafety'
import { DEFAULT_TARGET_SUBTASKS, type TargetSubtasks } from '../../../src/schemas/subtaskSizing'

export interface RawGithubConfigObject {
  enabled?: boolean
  repo?: string | null
  remote?: string
  baseBranch?: string | null
  pollIntervalSeconds?: number
  triggers?: {
    label?: string | null
    slashCommand?: string | null
  }
  allowedActors?: string[]
  requireAllowlistedAuthor?: boolean
  pollerHosts?: string[]
  maxIntakesPerHour?: number
  maxConcurrentIssueTasks?: number
  branchPrefix?: string
  createDraftPr?: boolean
  workbenchBaseUrl?: string | null
  preset?: string | null
}

export const DEFAULT_GITHUB_CONFIG: GithubConfigLike = {
  enabled: false,
  repo: null,
  remote: 'origin',
  baseBranch: null,
  pollIntervalSeconds: 60,
  triggers: {
    label: 'smartflows:plan',
    slashCommand: '/smartflows plan'
  },
  allowedActors: [],
  requireAllowlistedAuthor: true,
  pollerHosts: [],
  maxIntakesPerHour: 4,
  maxConcurrentIssueTasks: 1,
  branchPrefix: 'smartflows/',
  createDraftPr: true,
  workbenchBaseUrl: null,
  preset: null
}

export type ReviewPassDraft = NonNullable<
  NonNullable<RawConfigObject['planning']>['masterReviewPasses']
>[number]

export interface ImplementationDraft {
  enabled: boolean
  builder: {
    agent: string
    perWave: Record<string, string>
    perSubtask: Record<string, string>
    autoRepairRounds: number
  }
  checks: string[]
  worktreeSetupCmd: string | null
  setup: {
    timeoutMinutes: number
    cacheKeyFiles: string[]
    cachePaths: string[]
    lockfileCmd: string | null
  }
  codeReviewPasses: ReviewPassDraft[]
  integrationReviewPasses: ReviewPassDraft[]
  sandbox: {
    backend: string
    image: string | null
    maxConcurrent: number
    cpus: number
    memoryMb: number
    checkTimeoutMinutes: number
    setupAllowedHosts: string[]
    hookAllowedHosts: string[]
    allowUnsafeLocal: boolean
  }
  integration: {
    branchPrefix: string
    hotFiles: string[]
    reviewWaves: 'every' | 'final'
  }
}
export type ImplementationSlot = keyof ImplementationDraft

/** Slots that are objects with their own defaults, so they can be edited per field. */
type ImplementationObjectSlot = 'builder' | 'setup' | 'sandbox' | 'integration'

/** On disk, a supplied object slot may omit fields. */
export type RawImplementationObject = {
  [K in ImplementationSlot]?: K extends ImplementationObjectSlot
    ? Partial<ImplementationDraft[K]>
    : ImplementationDraft[K]
}

/** Mirrors the Zod defaults in `src/schemas/config.ts`; a test keeps them equal. */
export const DEFAULT_IMPLEMENTATION_CONFIG: ImplementationDraft = {
  enabled: false,
  builder: { agent: 'claude-opus', perWave: {}, perSubtask: {}, autoRepairRounds: 2 },
  checks: [],
  worktreeSetupCmd: null,
  setup: {
    timeoutMinutes: 15,
    cacheKeyFiles: ['package.json', 'pnpm-lock.yaml'],
    cachePaths: ['node_modules'],
    lockfileCmd: null
  },
  codeReviewPasses: [],
  integrationReviewPasses: [],
  sandbox: {
    backend: 'auto',
    image: null,
    maxConcurrent: 2,
    cpus: 4,
    memoryMb: 8192,
    checkTimeoutMinutes: 20,
    setupAllowedHosts: ['registry.npmjs.org'],
    hookAllowedHosts: [],
    allowUnsafeLocal: false
  },
  integration: {
    branchPrefix: 'smartflows/',
    hotFiles: [
      'package.json',
      '**/package.json',
      'pnpm-lock.yaml',
      'package-lock.json',
      'yarn.lock'
    ],
    reviewWaves: 'every'
  }
}

export interface RawConfigObject {
  $schema?: string
  version?: 1
  tasksDir?: string
  preset?: string
  agents?: Record<string, any>
  fallbacks?: Record<string, string[]>
  planning?: {
    clarify?: { enabled: boolean; agent: string }
    proposals?: { agents: string[]; blind?: boolean }
    crossReview?: {
      reviewsPerProposal: number | 'all-peers'
      policy?: 'different-family' | 'all-peers'
      rubric?: string
    }
    synthesis?: {
      agent: string
      decomposerAgent: string
      allowAutoApproveForSplit?: boolean
      maxAutoRevisionsPerInvocation?: number
      targetSubtasks?: TargetSubtasks
    }
    masterReviewPasses?: Array<{
      id: string
      rubric: string
      reviewers: 'different-family' | 'all-peers' | string[]
      count?: number
      defaultReviseRounds: number
    }>
  }
  concurrency?: Record<string, number>
  git?: {
    autoCommit?: boolean
    ignoreIntermediateArtifacts?: boolean
  }
  safety?: {
    stepTimeoutMinutes?: number
    batchPauseAfterMinutes?: number
    confirmBatchAboveRuns?: number
    includeWorkingTreeInSnapshots?: boolean
  }
  server?: {
    host?: string
    port?: number
    allowedHosts?: string[]
  }
  github?: RawGithubConfigObject
  implementation?: RawImplementationObject
  [k: string]: unknown
}

export interface JsonValidationResult {
  ok: boolean
  value?: RawConfigObject
  error?: string
  lineNumber?: number
}

/**
 * Validates raw JSON text and extracts a 1-based line number when JSON.parse fails.
 */
export function validateRawJson(text: string): JsonValidationResult {
  try {
    const parsed = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        error: 'Configuration must be a JSON object.',
        lineNumber: 1
      }
    }
    return { ok: true, value: parsed as RawConfigObject }
  } catch (err: any) {
    const msg = String(err?.message ?? err)
    let lineNumber: number | undefined
    const lineMatch = /line\s+(\d+)/i.exec(msg)
    if (lineMatch) {
      lineNumber = Number(lineMatch[1])
    } else {
      const posMatch = /position\s+(\d+)/i.exec(msg)
      if (posMatch) {
        const pos = Number(posMatch[1])
        lineNumber = text.slice(0, pos).split('\n').length
      }
    }
    return { ok: false, error: msg, lineNumber }
  }
}

/**
 * Changes ONLY `preset` on the raw config without freezing inherited defaults.
 */
export function updateRawPreset(raw: RawConfigObject, preset: string): RawConfigObject {
  return {
    ...structuredClone(raw),
    version: 1,
    preset
  }
}

/**
 * Removes an overridden top-level slot (or nested planning slot) so it falls back to the preset.
 */
export function resetRawSlot(
  raw: RawConfigObject,
  slot:
    | 'agents'
    | 'fallbacks'
    | 'concurrency'
    | 'git'
    | 'safety'
    | 'github'
    | 'planning.clarify'
    | 'planning.proposals'
    | 'planning.crossReview'
    | 'planning.synthesis'
    | 'planning.masterReviewPasses'
    | 'implementation'
    | `implementation.${ImplementationSlot}`
): RawConfigObject {
  const next = structuredClone(raw)
  if (slot.startsWith('planning.')) {
    const key = slot.slice('planning.'.length) as keyof NonNullable<RawConfigObject['planning']>
    if (next.planning) {
      delete next.planning[key]
      if (Object.keys(next.planning).length === 0) {
        delete next.planning
      }
    }
  } else if (slot.startsWith('implementation.')) {
    if (next.implementation) {
      delete next.implementation[slot.slice('implementation.'.length) as ImplementationSlot]
      if (Object.keys(next.implementation).length === 0) {
        delete next.implementation
      }
    }
  } else {
    delete next[slot]
  }
  return next
}

/**
 * Computes effective view from raw + preset template for display/placeholders,
 * mirroring server `resolveEffectiveConfig` slot override semantics.
 */
export function computePreviewEffective(
  raw: RawConfigObject,
  presets: Record<string, any>
): any {
  const presetName = raw.preset ?? 'plan-standard'
  const preset = structuredClone(presets[presetName] ?? presets['plan-standard'] ?? {})
  return {
    ...preset,
    version: 1,
    preset: presetName,
    tasksDir: raw.tasksDir ?? preset.tasksDir,
    agents: raw.agents ? structuredClone(raw.agents) : preset.agents ?? {},
    fallbacks: raw.fallbacks ? structuredClone(raw.fallbacks) : preset.fallbacks ?? {},
    planning: {
      clarify: raw.planning?.clarify ?? preset.planning?.clarify,
      proposals: raw.planning?.proposals ?? preset.planning?.proposals,
      crossReview: raw.planning?.crossReview ?? preset.planning?.crossReview,
      // The server fills this field from the schema default, never from the preset.
      synthesis: raw.planning?.synthesis
        ? { targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }, ...raw.planning.synthesis }
        : preset.planning?.synthesis,
      masterReviewPasses:
        raw.planning?.masterReviewPasses ?? preset.planning?.masterReviewPasses ?? []
    },
    concurrency: { ...(preset.concurrency ?? {}), ...(raw.concurrency ?? {}) },
    git: { ...(preset.git ?? {}), ...(raw.git ?? {}) },
    safety: { ...(preset.safety ?? {}), ...(raw.safety ?? {}) },
    server: { ...(preset.server ?? {}), ...(raw.server ?? {}) },
    github: getGithubDraft(raw, preset.github),
    implementation: getImplementationDraft(raw, preset.implementation)
  }
}

/**
 * Applies typed text to one bound of the soft subtask target. Returns null when the text is
 * not an integer >= 1. When the bounds cross, the other bound moves to match.
 */
export function editTargetSubtasks(
  current: TargetSubtasks,
  bound: keyof TargetSubtasks,
  text: string
): TargetSubtasks | null {
  const trimmed = text.trim()
  const value = Number(trimmed)
  if (!/^\d+$/.test(trimmed) || value < 1 || !Number.isSafeInteger(value)) return null
  return bound === 'min'
    ? { min: value, max: Math.max(value, current.max) }
    : { min: Math.min(value, current.min), max: value }
}

/**
 * Effective implementation settings. A slot present in the raw config replaces the
 * preset slot as a whole, and its missing fields take schema defaults, not preset values.
 */
export function getImplementationDraft(
  raw: RawConfigObject,
  presetImplementation?: Partial<ImplementationDraft>
): ImplementationDraft {
  const defaults = DEFAULT_IMPLEMENTATION_CONFIG
  const own = raw.implementation ?? {}
  return structuredClone({
    ...defaults,
    ...(presetImplementation ?? {}),
    ...Object.fromEntries(Object.entries(own).filter(([, v]) => v !== undefined)),
    ...(own.builder ? { builder: { ...defaults.builder, ...own.builder } } : {}),
    ...(own.setup ? { setup: { ...defaults.setup, ...own.setup } } : {}),
    ...(own.sandbox ? { sandbox: { ...defaults.sandbox, ...own.sandbox } } : {}),
    ...(own.integration ? { integration: { ...defaults.integration, ...own.integration } } : {})
  } as ImplementationDraft)
}

export function isImplementationSlotOverridden(
  raw: RawConfigObject,
  slot: ImplementationSlot
): boolean {
  return raw.implementation?.[slot] !== undefined
}

/** Replaces one whole slot and leaves every other slot inherited. */
export function setImplementationSlot<K extends ImplementationSlot>(
  raw: RawConfigObject,
  slot: K,
  value: ImplementationDraft[K]
): RawConfigObject {
  const next = structuredClone(raw)
  next.implementation = { ...next.implementation, [slot]: structuredClone(value) }
  return next
}

/**
 * Changes one field of an object slot. The whole effective slot is written, because
 * a partial slot would silently reset its other fields to schema defaults.
 */
export function setImplementationField<
  K extends ImplementationObjectSlot,
  F extends keyof ImplementationDraft[K]
>(
  raw: RawConfigObject,
  slot: K,
  field: F,
  value: ImplementationDraft[K][F],
  presetImplementation?: Partial<ImplementationDraft>
): RawConfigObject {
  const current = getImplementationDraft(raw, presetImplementation)[slot]
  return setImplementationSlot(raw, slot, { ...current, [field]: value })
}

export function getGithubDraft(
  raw: RawConfigObject,
  presetGithub?: Partial<GithubConfigLike>
): GithubConfigLike {
  const base: GithubConfigLike = {
    ...DEFAULT_GITHUB_CONFIG,
    ...(presetGithub ?? {}),
    triggers: {
      ...DEFAULT_GITHUB_CONFIG.triggers,
      ...(presetGithub?.triggers ?? {})
    }
  }
  const override = raw.github
  if (!override) return structuredClone(base)
  return {
    ...base,
    ...override,
    triggers: {
      label:
        override.triggers && 'label' in override.triggers
          ? override.triggers.label ?? null
          : base.triggers.label,
      slashCommand:
        override.triggers && 'slashCommand' in override.triggers
          ? override.triggers.slashCommand ?? null
          : base.triggers.slashCommand
    }
  }
}

export function setGithubField(
  raw: RawConfigObject,
  fieldPath: string,
  value: unknown
): RawConfigObject {
  const next = structuredClone(raw)
  const gh: Record<string, any> = next.github ? { ...next.github } : {}
  if (fieldPath.startsWith('triggers.')) {
    const key = fieldPath.slice('triggers.'.length)
    gh.triggers = { ...(gh.triggers ?? {}), [key]: value }
  } else {
    gh[fieldPath] = value
  }
  next.github = gh as RawGithubConfigObject
  return next
}

export function validateGithubDraft(draft: GithubConfigLike): GithubSafetyIssue[] {
  const res = validateGithubSafety(draft)
  return res.ok ? [] : res.issues
}

/**
 * Mirrors server `validateAgentReferences` plus fallback references so the UI can block
 * agent removal and tell the user every slot referencing that agent.
 */
export function findAgentReferences(agentId: string, effectiveConfig: any): string[] {
  const refs: string[] = []
  const planning = effectiveConfig?.planning
  if (planning?.clarify?.enabled && planning.clarify.agent === agentId) {
    refs.push('planning.clarify.agent')
  }
  if (Array.isArray(planning?.proposals?.agents) && planning.proposals.agents.includes(agentId)) {
    refs.push('planning.proposals.agents')
  }
  if (planning?.synthesis?.agent === agentId) {
    refs.push('planning.synthesis.agent')
  }
  if (planning?.synthesis?.decomposerAgent === agentId) {
    refs.push('planning.synthesis.decomposerAgent')
  }
  for (const pass of planning?.masterReviewPasses ?? []) {
    if (Array.isArray(pass.reviewers) && pass.reviewers.includes(agentId)) {
      refs.push(`planning.masterReviewPasses[${pass.id}].reviewers`)
    }
  }
  const impl = effectiveConfig?.implementation
  if (impl?.enabled) {
    if (impl.builder?.agent === agentId) refs.push('implementation.builder.agent')
    for (const key of ['perWave', 'perSubtask'] as const) {
      for (const [target, id] of Object.entries(impl.builder?.[key] ?? {})) {
        if (id === agentId) refs.push(`implementation.builder.${key}[${target}]`)
      }
    }
    for (const slot of ['codeReviewPasses', 'integrationReviewPasses'] as const) {
      for (const pass of impl[slot] ?? []) {
        if (Array.isArray(pass.reviewers) && pass.reviewers.includes(agentId)) {
          refs.push(`implementation.${slot}[${pass.id}].reviewers`)
        }
      }
    }
  }
  const fallbacks: Record<string, string[]> = effectiveConfig?.fallbacks ?? {}
  for (const [owner, chain] of Object.entries(fallbacks)) {
    if (owner !== agentId && Array.isArray(chain) && chain.includes(agentId)) {
      refs.push(`fallbacks.${owner}`)
    }
  }
  return refs
}

export function reorderArray<T>(list: T[], fromIdx: number, toIdx: number): T[] {
  if (fromIdx < 0 || toIdx < 0 || fromIdx >= list.length || toIdx >= list.length) {
    return list
  }
  const copy = [...list]
  const [item] = copy.splice(fromIdx, 1)
  copy.splice(toIdx, 0, item!)
  return copy
}
