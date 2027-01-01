import {
  validateGithubSafety,
  type GithubConfigLike,
  type GithubSafetyIssue
} from '../../../src/schemas/githubSafety'
import { DEFAULT_TARGET_SUBTASKS, type TargetSubtasks } from '../../../src/schemas/subtaskSizing'
import {
  flattenWorkflow,
  type WorkflowChoice
} from '../../../src/schemas/workflowLayers'
// `workflowSettings.ts` imports only types from this file, so there is no runtime cycle.
import {
  getWorkflowDefinition,
  getWorkflowSlotSource,
  type WorkflowSlotKey
} from './workflowSettings'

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
  workflow?: string | null
  workflowLabels?: Record<string, string>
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
  preset: null,
  workflow: null,
  workflowLabels: {}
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
  finalChecks: string[]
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
  }
  integration: {
    branchPrefix: string
    hotFiles: string[]
    reviewWaves: 'every' | 'final' | 'multi-and-final'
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
  finalChecks: [],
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
    backend: 'local',
    image: null,
    maxConcurrent: 2,
    cpus: 4,
    memoryMb: 8192,
    checkTimeoutMinutes: 20,
    setupAllowedHosts: ['registry.npmjs.org'],
    hookAllowedHosts: []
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
  defaultWorkflow?: string
  workflows?: Record<string, any>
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

/** The user's edits of `smartflows.json`, next to what the file holds. Texts are compared, never objects. */
export interface ConfigDraft {
  text: string
  /** The last valid config in `text`. */
  raw: RawConfigObject
  /** The file content that the edits started from. */
  base: string
  /** The file content that was looked at last. Null until the file was read. */
  seen: string | null
  /** Another content of the file, which the user has not decided about yet. */
  changedOnDisk: string | null
}

/** Until the file was read, this is a placeholder that must never be saved over it. */
export const UNREAD_CONFIG: ConfigDraft = {
  text: '',
  raw: { version: 1, preset: 'plan-standard' },
  base: '',
  seen: null,
  changedOnDisk: null
}

export const formatRawConfig = (raw: RawConfigObject): string => JSON.stringify(raw, null, 2)

export const hasUnsavedConfig = (draft: ConfigDraft): boolean => draft.text !== draft.base

function takeOver(draft: ConfigDraft, text: string): ConfigDraft {
  return { ...draft, text, raw: JSON.parse(text), base: text, changedOnDisk: null }
}

/** Adopts a changed file, unless that would throw away unsaved edits. */
export function seeConfigOnDisk(draft: ConfigDraft, raw: RawConfigObject): ConfigDraft {
  const disk = formatRawConfig(raw)
  if (disk === draft.seen) return draft
  const next = { ...draft, seen: disk }
  // The user's own save, or a change that was taken back.
  if (disk === draft.base) return { ...next, changedOnDisk: null }
  if (draft.seen === null || !hasUnsavedConfig(draft) || disk === draft.text) {
    return takeOver(next, disk)
  }
  return { ...next, changedOnDisk: disk }
}

/** An invalid text keeps the last valid config for the other tabs. */
export function editConfigText(draft: ConfigDraft, text: string): ConfigDraft {
  const parsed = validateRawJson(text)
  return { ...draft, text, raw: parsed.value ?? draft.raw }
}

/** The user's answer to a change on disk. Saving a kept draft overwrites that change. */
export function resolveConfigOnDisk(draft: ConfigDraft, answer: 'reload' | 'keep'): ConfigDraft {
  if (draft.changedOnDisk === null) return draft
  return answer === 'reload'
    ? takeOver(draft, draft.changedOnDisk)
    : { ...draft, base: draft.changedOnDisk, changedOnDisk: null }
}

/** What was saved is the new base. Edits made while it was being saved stay. */
export function configWasSaved(
  draft: ConfigDraft,
  sentText: string,
  saved: RawConfigObject
): ConfigDraft {
  const text = formatRawConfig(saved)
  return draft.text === sentText
    ? takeOver(draft, text)
    : { ...draft, base: text, changedOnDisk: null }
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
 * mirroring server `resolveWorkflow` / `resolveEffectiveConfig` slot override semantics.
 */
export function computePreviewEffective(
  raw: RawConfigObject,
  presets: Record<string, any>,
  choice: WorkflowChoice = null
): any {
  // The raw JSON tab accepts any JSON, and names are used as object keys below.
  const named = { ...raw }
  if (typeof named.defaultWorkflow !== 'string') delete named.defaultWorkflow
  if (typeof named.preset !== 'string') delete named.preset
  const flat = flattenWorkflow(named, choice, presets) as RawConfigObject
  const presetName =
    typeof flat.preset === 'string' && Object.hasOwn(presets, flat.preset)
      ? flat.preset
      : 'plan-standard'
  const preset = structuredClone(presets[presetName] ?? {})

  const agents = flat.agents
    ? Object.fromEntries(
        Object.entries(structuredClone(flat.agents)).map(([id, cfg]: [string, any]) => [
          id,
          { effort: 'medium', requireSubscriptionAuth: true, ...cfg }
        ])
      )
    : preset.agents ?? {}

  // The raw JSON tab accepts any JSON, so the slot may be null or hold null while it is edited.
  const rawPasses: unknown = flat.planning?.masterReviewPasses
  const masterReviewPasses: any[] = Array.isArray(rawPasses)
    ? structuredClone(rawPasses).filter((p) => p !== null && typeof p === 'object')
    : preset.planning?.masterReviewPasses ?? []

  const sumReviseRounds = masterReviewPasses.reduce(
    (acc: number, p: { defaultReviseRounds?: number }) => acc + (p.defaultReviseRounds ?? 0),
    0
  )

  const synthesisBase =
    flat.planning?.synthesis !== undefined
      ? {
          allowAutoApproveForSplit: false,
          targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS },
          ...structuredClone(flat.planning.synthesis)
        }
      : preset.planning?.synthesis

  const synthesis = synthesisBase
    ? {
        ...synthesisBase,
        maxAutoRevisionsPerInvocation:
          synthesisBase.maxAutoRevisionsPerInvocation ?? Math.max(1, sumReviseRounds)
      }
    : undefined

  return {
    ...preset,
    ...(flat.$schema ? { $schema: flat.$schema } : {}),
    version: 1,
    preset: presetName,
    tasksDir: flat.tasksDir ?? preset.tasksDir,
    agents,
    fallbacks: flat.fallbacks ? structuredClone(flat.fallbacks) : preset.fallbacks ?? {},
    planning: {
      clarify:
        flat.planning?.clarify !== undefined
          ? structuredClone(flat.planning.clarify)
          : preset.planning?.clarify,
      proposals:
        flat.planning?.proposals !== undefined
          ? { blind: true, ...structuredClone(flat.planning.proposals) }
          : preset.planning?.proposals,
      crossReview:
        flat.planning?.crossReview !== undefined
          ? {
              policy: 'different-family',
              rubric: 'builtin:cross-review',
              ...structuredClone(flat.planning.crossReview)
            }
          : preset.planning?.crossReview,
      synthesis,
      masterReviewPasses
    },
    concurrency: { ...(preset.concurrency ?? {}), ...(flat.concurrency ?? {}) },
    git: { ...(preset.git ?? {}), ...(flat.git ?? {}) },
    safety: { ...(preset.safety ?? {}), ...(flat.safety ?? {}) },
    server: { ...(preset.server ?? {}), ...(flat.server ?? {}) },
    github: getGithubDraft(flat, preset.github),
    implementation: getImplementationDraft(flat, preset.implementation)
  }
}

/**
 * Computes the project-level effective preview without laying a named `defaultWorkflow`'s
 * own slot overrides on top. Project tabs edit the project's own slots against the base
 * preset (`defaultWorkflow`'s `extends` when a named default is active), so workflow
 * overrides never mask or overwrite project settings.
 */
export function computeProjectPreviewEffective(
  raw: RawConfigObject,
  presets: Record<string, any>
): any {
  if (typeof raw.defaultWorkflow !== 'string' || !raw.defaultWorkflow) {
    return computePreviewEffective(raw, presets, null)
  }
  const wf =
    raw.workflows &&
    typeof raw.workflows === 'object' &&
    Object.hasOwn(raw.workflows, raw.defaultWorkflow)
      ? raw.workflows[raw.defaultWorkflow]
      : undefined
  const basePreset =
    wf &&
    typeof wf === 'object' &&
    typeof wf.extends === 'string' &&
    Object.hasOwn(presets, wf.extends)
      ? wf.extends
      : Object.hasOwn(presets, raw.defaultWorkflow)
        ? raw.defaultWorkflow
        : (raw.preset ?? 'plan-standard')
  const { defaultWorkflow: _ignoredDefault, workflows: _ignoredWorkflows, ...withoutDefault } = raw
  return computePreviewEffective({ ...withoutDefault, preset: basePreset }, presets, null)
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
    workflow: 'workflow' in override ? override.workflow ?? null : base.workflow,
    workflowLabels:
      override.workflowLabels !== undefined
        ? structuredClone(override.workflowLabels)
        : structuredClone(base.workflowLabels),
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

export function validateGithubDraft(
  draft: GithubConfigLike,
  validWorkflowNames: readonly string[]
): GithubSafetyIssue[] {
  const res = validateGithubSafety(draft, validWorkflowNames)
  return res.ok ? [] : res.issues
}

function collectAgentReferences(agentId: string, config: any, prefix: string): string[] {
  const p = (path: string) => (prefix ? `${prefix}${path}` : path)
  const refs: string[] = []
  const planning = config?.planning
  if (planning?.clarify?.enabled && planning.clarify.agent === agentId) {
    refs.push(p('planning.clarify.agent'))
  }
  if (Array.isArray(planning?.proposals?.agents) && planning.proposals.agents.includes(agentId)) {
    refs.push(p('planning.proposals.agents'))
  }
  if (planning?.synthesis?.agent === agentId) {
    refs.push(p('planning.synthesis.agent'))
  }
  if (planning?.synthesis?.decomposerAgent === agentId) {
    refs.push(p('planning.synthesis.decomposerAgent'))
  }
  for (const pass of planning?.masterReviewPasses ?? []) {
    if (Array.isArray(pass.reviewers) && pass.reviewers.includes(agentId)) {
      refs.push(p(`planning.masterReviewPasses[${pass.id}].reviewers`))
    }
  }
  const impl = config?.implementation
  if (impl?.enabled) {
    if (impl.builder?.agent === agentId) refs.push(p('implementation.builder.agent'))
    for (const key of ['perWave', 'perSubtask'] as const) {
      for (const [target, id] of Object.entries(impl.builder?.[key] ?? {})) {
        if (id === agentId) refs.push(p(`implementation.builder.${key}[${target}]`))
      }
    }
    for (const slot of ['codeReviewPasses', 'integrationReviewPasses'] as const) {
      for (const pass of impl[slot] ?? []) {
        if (Array.isArray(pass.reviewers) && pass.reviewers.includes(agentId)) {
          refs.push(p(`implementation.${slot}[${pass.id}].reviewers`))
        }
      }
    }
  }
  const fallbacks: Record<string, string[]> = config?.fallbacks ?? {}
  for (const [owner, chain] of Object.entries(fallbacks)) {
    if (owner !== agentId && Array.isArray(chain) && chain.includes(agentId)) {
      refs.push(p(`fallbacks.${owner}`))
    }
  }
  return refs
}

const REFERENCE_SLOTS: readonly WorkflowSlotKey[] = [
  'fallbacks',
  'planning.clarify',
  'planning.proposals',
  'planning.synthesis',
  'planning.masterReviewPasses',
  'implementation.builder',
  'implementation.codeReviewPasses',
  'implementation.integrationReviewPasses'
]

function isSetOnProject(raw: RawConfigObject, slot: WorkflowSlotKey): boolean {
  const [group, key] = slot.split('.') as [string, string | undefined]
  const value: any = raw[group]
  return (key === undefined ? value : value?.[key]) !== undefined
}

/**
 * Rewrites a path of the effective config to the place in the file where its slot is set.
 * `following` is the project's own check, which applies the project's process slots too.
 */
function placeReference(
  ref: string,
  raw: RawConfigObject,
  workflowName: string,
  following: boolean
): string {
  const slot = REFERENCE_SLOTS.find(
    (key) => ref === key || ref.startsWith(`${key}.`) || ref.startsWith(`${key}[`)
  )
  if (!slot) return ref
  const source = getWorkflowSlotSource(raw, workflowName, slot)
  const onProject =
    source === 'project' || (following && source !== 'workflow' && isSetOnProject(raw, slot))
  return onProject ? ref : `workflows.${workflowName}.${ref}`
}

/**
 * Mirrors server `validateAgentReferences` plus fallback references so the UI can block
 * agent removal and tell the user every place referencing that agent.
 *
 * With `raw` and `presets` (project scope), it checks the same configs as the server and
 * ignores `effectiveConfig`, whose preview leaves out the default workflow. Without them
 * (workflow scope), it checks `effectiveConfig`.
 */
export function findAgentReferences(
  agentId: string,
  effectiveConfig: any,
  raw?: RawConfigObject,
  presets?: Record<string, any>
): string[] {
  if (!raw || !presets) return collectAgentReferences(agentId, effectiveConfig, '')

  const defaultName =
    typeof raw.defaultWorkflow === 'string'
      ? raw.defaultWorkflow
      : typeof raw.preset === 'string'
        ? raw.preset
        : 'plan-standard'
  const defaultDef = getWorkflowDefinition(raw, defaultName)

  const refs =
    defaultDef?.agents !== undefined
      ? // The default workflow brings its own agents, so only the project's chains remain.
        collectAgentReferences(agentId, { fallbacks: raw.fallbacks }, '')
      : collectAgentReferences(agentId, computePreviewEffective(raw, presets, null), '').map(
          (ref) => (defaultDef ? placeReference(ref, raw, defaultName, true) : ref)
        )

  const workflows = raw.workflows
  if (workflows && typeof workflows === 'object' && !Array.isArray(workflows)) {
    for (const name of Object.keys(workflows)) {
      const wf = getWorkflowDefinition(raw, name)
      // A workflow that defines its own agents does not depend on the project's.
      if (!wf || wf.agents !== undefined) continue
      const effective = computePreviewEffective(raw, presets, name)
      refs.push(
        ...collectAgentReferences(agentId, effective, '').map((ref) =>
          placeReference(ref, raw, name, false)
        )
      )
    }
  }
  return [...new Set(refs)]
}

export interface AgentOption {
  id: string
  defined: boolean
  label: string
}

/** The defined agents, then the used IDs that no agent defines, so that those stay visible. */
export function listAgentOptions(
  definedIds: readonly string[],
  usedIds: readonly unknown[]
): AgentOption[] {
  const unknown = new Set(
    usedIds.filter(
      (id): id is string => typeof id === 'string' && id !== '' && !definedIds.includes(id)
    )
  )
  return [
    ...definedIds.map((id) => ({ id, defined: true, label: id })),
    ...[...unknown].map((id) => ({ id, defined: false, label: `${id} (not defined)` }))
  ]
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
