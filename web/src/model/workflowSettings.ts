import {
  defaultWorkflowName,
  type WorkflowLayerDefinition
} from '../../../src/schemas/workflowLayers'
import type { TaskSummaryItem } from '../api'
import type { ImplementationSlot, RawConfigObject } from './settingsModel'

export const WORKFLOW_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

export const FALLBACK_PRESET_NAMES = [
  'plan-standard',
  'plan-deep',
  'full-factory',
  'quick-build'
] as const

const RESERVED_NAMES = new Set<string>(['constructor', 'prototype'])

export type WorkflowSlotSource = 'workflow' | 'project' | 'preset'

export type WorkflowSlotKey =
  | 'agents'
  | 'fallbacks'
  | 'planning.clarify'
  | 'planning.proposals'
  | 'planning.crossReview'
  | 'planning.synthesis'
  | 'planning.masterReviewPasses'
  | 'implementation.enabled'
  | 'implementation.builder'
  | 'implementation.checks'
  | 'implementation.finalChecks'
  | 'implementation.codeReviewPasses'
  | 'implementation.integrationReviewPasses'
  | 'implementation.integration'

const PROJECT_FACT_WORKFLOW_SLOTS = new Set<WorkflowSlotKey>([
  'agents',
  'fallbacks',
  'implementation.builder',
  'implementation.checks',
  'implementation.finalChecks'
])

export const WORKFLOW_ALLOWED_IMPLEMENTATION_SLOTS: readonly ImplementationSlot[] = [
  'enabled',
  'builder',
  'checks',
  'finalChecks',
  'codeReviewPasses',
  'integrationReviewPasses',
  'integration'
]

function ownGet<T>(obj: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  return Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function getPresetNames(presets?: Record<string, unknown> | readonly string[]): string[] {
  if (!presets) return [...FALLBACK_PRESET_NAMES]
  if (Array.isArray(presets)) {
    return presets.length > 0 ? [...presets] : [...FALLBACK_PRESET_NAMES]
  }
  const keys = Object.keys(presets)
  return keys.length > 0 ? keys : [...FALLBACK_PRESET_NAMES]
}

export function isBuiltinPreset(
  name: string,
  presets?: Record<string, unknown> | readonly string[]
): boolean {
  return getPresetNames(presets).includes(name)
}

export function getProjectWorkflowNames(raw: RawConfigObject): string[] {
  if (!raw.workflows || typeof raw.workflows !== 'object' || Array.isArray(raw.workflows)) {
    return []
  }
  return Object.keys(raw.workflows)
}

export function getWorkflowDefinition(
  raw: RawConfigObject,
  name: string
): WorkflowLayerDefinition | undefined {
  const wf = ownGet(raw.workflows as Record<string, unknown> | undefined, name)
  if (!wf || typeof wf !== 'object' || Array.isArray(wf)) return undefined
  return wf as WorkflowLayerDefinition
}

/**
 * The entry that the Workflows tab shows: the user's pick, the first project workflow, the
 * default, `raw.preset` or the first preset, whichever is the first that exists.
 */
export function resolveSelectedWorkflow(
  selected: string | null,
  raw: RawConfigObject,
  presets?: Record<string, unknown> | readonly string[]
): string {
  const projectNames = getProjectWorkflowNames(raw)
  const exists = (name: unknown): name is string =>
    typeof name === 'string' && (projectNames.includes(name) || isBuiltinPreset(name, presets))
  const candidates = [selected, projectNames[0], raw.defaultWorkflow, raw.preset]
  return candidates.find(exists) ?? getPresetNames(presets)[0]!
}

/**
 * Validates a workflow name against the schema pattern, reserved names, built-in presets,
 * and existing project workflow names. Returns an error message or null when valid.
 */
export function validateWorkflowName(
  name: string,
  raw: RawConfigObject,
  presets?: Record<string, unknown> | readonly string[],
  opts?: { allowExisting?: string }
): string | null {
  const trimmed = name.trim()
  if (!trimmed) return 'Workflow name is required.'
  if (trimmed !== name) return 'Workflow name cannot have leading or trailing spaces.'
  if (!WORKFLOW_NAME_RE.test(name)) {
    return 'Use 1–40 lowercase letters, digits, or hyphens, starting with a letter or digit.'
  }
  if (RESERVED_NAMES.has(name)) {
    return `Workflow name "${name}" is reserved.`
  }
  if (isBuiltinPreset(name, presets)) {
    return `Workflow name "${name}" conflicts with a built-in preset.`
  }
  if (
    name !== opts?.allowExisting &&
    raw.workflows &&
    typeof raw.workflows === 'object' &&
    Object.hasOwn(raw.workflows, name)
  ) {
    return `A workflow named "${name}" already exists.`
  }
  return null
}

/**
 * Sets the project's default workflow.
 * - Built-in preset: writes `preset` and removes `defaultWorkflow`.
 * - Named project workflow: writes `defaultWorkflow`.
 */
export function setDefaultWorkflow(
  raw: RawConfigObject,
  name: string,
  presets?: Record<string, unknown> | readonly string[]
): RawConfigObject {
  const next = structuredClone(raw)
  next.version = 1
  if (isBuiltinPreset(name, presets)) {
    next.preset = name
    delete next.defaultWorkflow
  } else {
    next.defaultWorkflow = name
  }
  return next
}

export type WorkflowOpResult =
  | { ok: true; raw: RawConfigObject }
  | { ok: false; error: string }

/**
 * Adds a new named workflow extending a built-in preset.
 */
export function addWorkflow(
  raw: RawConfigObject,
  name: string,
  basePreset: string,
  presets?: Record<string, unknown> | readonly string[],
  description?: string
): WorkflowOpResult {
  const err = validateWorkflowName(name, raw, presets)
  if (err) return { ok: false, error: err }
  if (!isBuiltinPreset(basePreset, presets)) {
    return { ok: false, error: `Unknown base preset "${basePreset}".` }
  }
  const next = structuredClone(raw)
  next.workflows = { ...(next.workflows ?? {}) }
  const def: WorkflowLayerDefinition = { extends: basePreset }
  if (description?.trim()) {
    def.description = description.trim()
  }
  next.workflows[name] = def
  return { ok: true, raw: next }
}

/**
 * Duplicates either a built-in preset or an existing project workflow under a new name.
 */
export function duplicateWorkflow(
  raw: RawConfigObject,
  sourceName: string,
  newName: string,
  presets?: Record<string, unknown> | readonly string[]
): WorkflowOpResult {
  const err = validateWorkflowName(newName, raw, presets)
  if (err) return { ok: false, error: err }

  const existing = getWorkflowDefinition(raw, sourceName)
  let copy: WorkflowLayerDefinition
  if (existing) {
    copy = structuredClone(existing)
  } else if (isBuiltinPreset(sourceName, presets)) {
    copy = { extends: sourceName }
  } else {
    return { ok: false, error: `Source workflow "${sourceName}" does not exist.` }
  }

  const next = structuredClone(raw)
  next.workflows = { ...(next.workflows ?? {}) }
  next.workflows[newName] = copy
  return { ok: true, raw: next }
}

/**
 * Lists every config reference that points to `name`:
 * `defaultWorkflow`, `github.workflow`, and `github.workflowLabels.<label>`.
 */
export function findWorkflowReferences(raw: RawConfigObject, name: string): string[] {
  const refs: string[] = []
  if (raw.defaultWorkflow === name) {
    refs.push('defaultWorkflow')
  }
  if (raw.github?.workflow === name) {
    refs.push('github.workflow')
  }
  const labels = raw.github?.workflowLabels
  if (labels && typeof labels === 'object') {
    for (const label of Object.keys(labels)) {
      if (Object.hasOwn(labels, label) && labels[label] === name) {
        refs.push(`github.workflowLabels.${label}`)
      }
    }
  }
  return refs
}

/**
 * Renames a project workflow and updates `defaultWorkflow`, `github.workflow`,
 * and `github.workflowLabels` together.
 */
export function renameWorkflow(
  raw: RawConfigObject,
  oldName: string,
  newName: string,
  presets?: Record<string, unknown> | readonly string[]
): WorkflowOpResult {
  if (!raw.workflows || typeof raw.workflows !== 'object' || !Object.hasOwn(raw.workflows, oldName)) {
    return { ok: false, error: `Workflow "${oldName}" does not exist.` }
  }
  if (oldName === newName) {
    return { ok: true, raw: structuredClone(raw) }
  }
  const err = validateWorkflowName(newName, raw, presets)
  if (err) return { ok: false, error: err }

  const next = structuredClone(raw)
  const rebuilt: Record<string, any> = {}
  for (const key of Object.keys(next.workflows!)) {
    if (!Object.hasOwn(next.workflows!, key)) continue
    if (key === oldName) {
      rebuilt[newName] = next.workflows![oldName]
    } else {
      rebuilt[key] = next.workflows![key]
    }
  }
  next.workflows = rebuilt

  if (next.defaultWorkflow === oldName) {
    next.defaultWorkflow = newName
  }
  if (next.github?.workflow === oldName) {
    next.github = { ...next.github, workflow: newName }
  }
  if (next.github?.workflowLabels && typeof next.github.workflowLabels === 'object') {
    let changed = false
    const updatedLabels: Record<string, string> = {}
    for (const label of Object.keys(next.github.workflowLabels)) {
      if (!Object.hasOwn(next.github.workflowLabels, label)) continue
      const target = next.github.workflowLabels[label]!
      if (target === oldName) {
        updatedLabels[label] = newName
        changed = true
      } else {
        updatedLabels[label] = target
      }
    }
    if (changed) {
      next.github = { ...next.github, workflowLabels: updatedLabels }
    }
  }

  return { ok: true, raw: next }
}

export type RemoveWorkflowResult =
  | { ok: true; raw: RawConfigObject }
  | { ok: false; error: string; references: string[] }

/**
 * Removes a project workflow unless `defaultWorkflow`, `github.workflow`,
 * or `github.workflowLabels` still refers to it.
 */
export function removeWorkflow(raw: RawConfigObject, name: string): RemoveWorkflowResult {
  if (!raw.workflows || typeof raw.workflows !== 'object' || !Object.hasOwn(raw.workflows, name)) {
    return { ok: false, error: `Workflow "${name}" does not exist.`, references: [] }
  }
  const references = findWorkflowReferences(raw, name)
  if (references.length > 0) {
    return {
      ok: false,
      error: `Cannot remove "${name}" while it is referenced by: ${references.join(', ')}.`,
      references
    }
  }
  const next = structuredClone(raw)
  delete next.workflows![name]
  if (Object.keys(next.workflows!).length === 0) {
    delete next.workflows
  }
  return { ok: true, raw: next }
}

/**
 * Updates metadata (`extends` or `description`) on a named workflow.
 */
export function updateWorkflowMeta(
  raw: RawConfigObject,
  name: string,
  patch: { extends?: string; description?: string | undefined }
): RawConfigObject {
  const wf = getWorkflowDefinition(raw, name)
  if (!wf) return raw
  const next = structuredClone(raw)
  const target = next.workflows![name] as WorkflowLayerDefinition
  if (patch.extends !== undefined) {
    target.extends = patch.extends
  }
  if ('description' in patch) {
    if (patch.description && patch.description.trim().length > 0) {
      target.description = patch.description
    } else {
      delete target.description
    }
  }
  return next
}

function hasSlot(obj: Record<string, any> | undefined | null, slot: WorkflowSlotKey): boolean {
  if (!obj || typeof obj !== 'object') return false
  if (slot.startsWith('planning.')) {
    const key = slot.slice('planning.'.length)
    return obj.planning && typeof obj.planning === 'object' && obj.planning[key] !== undefined
  }
  if (slot.startsWith('implementation.')) {
    const key = slot.slice('implementation.'.length)
    return (
      obj.implementation &&
      typeof obj.implementation === 'object' &&
      obj.implementation[key] !== undefined
    )
  }
  return obj[slot] !== undefined
}

/**
 * Reports where a named workflow gets a given slot from:
 * - `'workflow'` if defined directly on the workflow
 * - `'project'` if it is a project fact (`agents`, `fallbacks`, `implementation.builder`,
 *   `implementation.checks`, `implementation.finalChecks`) and defined on the project root
 * - `'preset'` otherwise (named workflows ignore project process overrides)
 */
export function getWorkflowSlotSource(
  raw: RawConfigObject,
  workflowName: string,
  slot: WorkflowSlotKey
): WorkflowSlotSource {
  const wf = getWorkflowDefinition(raw, workflowName)
  if (hasSlot(wf as Record<string, any> | undefined, slot)) {
    return 'workflow'
  }
  if (PROJECT_FACT_WORKFLOW_SLOTS.has(slot) && hasSlot(raw, slot)) {
    return 'project'
  }
  return 'preset'
}

/**
 * Removes a slot from a named workflow so it falls back to the project or base preset.
 */
export function resetWorkflowSlot(
  raw: RawConfigObject,
  workflowName: string,
  slot: WorkflowSlotKey
): RawConfigObject {
  const wf = getWorkflowDefinition(raw, workflowName)
  if (!wf) return raw
  const next = structuredClone(raw)
  const target = next.workflows![workflowName] as Record<string, any>
  if (slot.startsWith('planning.')) {
    const key = slot.slice('planning.'.length)
    if (target.planning && typeof target.planning === 'object') {
      delete target.planning[key]
      if (Object.keys(target.planning).length === 0) {
        delete target.planning
      }
    }
  } else if (slot.startsWith('implementation.')) {
    const key = slot.slice('implementation.'.length)
    if (target.implementation && typeof target.implementation === 'object') {
      delete target.implementation[key]
      if (Object.keys(target.implementation).length === 0) {
        delete target.implementation
      }
    }
  } else {
    delete target[slot]
  }
  return next
}

/**
 * Returns the default workflow's name if the project's default is a named workflow
 * that overrides `slot`, or null otherwise.
 */
export function getDefaultWorkflowOverrideForSlot(
  raw: RawConfigObject,
  slot: WorkflowSlotKey
): string | null {
  const defName = raw.defaultWorkflow
  if (!defName) return null
  const wf = getWorkflowDefinition(raw, defName)
  if (!wf) return null
  return hasSlot(wf as Record<string, any>, slot) ? defName : null
}

/**
 * Projects a workflow definition into a `RawConfigObject` shape for reuse with
 * `AgentsTab`, `PlanningTab`, `PassesTab`, and `ImplementationTab` (in workflow scope).
 */
export function workflowToEditorRaw(wf: WorkflowLayerDefinition): RawConfigObject {
  const out: RawConfigObject = {
    version: 1,
    preset: wf.extends
  }
  if (wf.agents !== undefined) out.agents = structuredClone(wf.agents)
  if (wf.fallbacks !== undefined) out.fallbacks = structuredClone(wf.fallbacks)
  if (wf.planning !== undefined) out.planning = structuredClone(wf.planning) as RawConfigObject['planning']
  if (wf.implementation !== undefined) {
    out.implementation = structuredClone(wf.implementation) as RawConfigObject['implementation']
  }
  return out
}

/**
 * Applies edits made in a workflow-scoped editor back onto `raw.workflows[workflowName]`,
 * keeping only workflow-allowed keys and preserving any unknown keys on `raw` or the workflow.
 */
export function applyWorkflowEditorRaw(
  raw: RawConfigObject,
  workflowName: string,
  editorRaw: RawConfigObject
): RawConfigObject {
  const wf = getWorkflowDefinition(raw, workflowName)
  if (!wf) return raw
  const next = structuredClone(raw)
  const target = next.workflows![workflowName] as Record<string, any>

  if (editorRaw.agents !== undefined) {
    target.agents = structuredClone(editorRaw.agents)
  } else {
    delete target.agents
  }

  if (editorRaw.fallbacks !== undefined) {
    target.fallbacks = structuredClone(editorRaw.fallbacks)
  } else {
    delete target.fallbacks
  }

  if (editorRaw.planning !== undefined && Object.keys(editorRaw.planning).length > 0) {
    target.planning = structuredClone(editorRaw.planning)
  } else {
    delete target.planning
  }

  const existingImpl =
    target.implementation &&
    typeof target.implementation === 'object' &&
    !Array.isArray(target.implementation)
      ? (structuredClone(target.implementation) as Record<string, any>)
      : {}
  const editorImpl = editorRaw.implementation

  for (const slot of WORKFLOW_ALLOWED_IMPLEMENTATION_SLOTS) {
    const val = editorImpl?.[slot]
    if (val === undefined) {
      delete existingImpl[slot]
      continue
    }
    if (slot === 'integration') {
      const existingInt =
        existingImpl.integration &&
        typeof existingImpl.integration === 'object' &&
        !Array.isArray(existingImpl.integration)
          ? (structuredClone(existingImpl.integration) as Record<string, any>)
          : {}
      if (val && typeof val === 'object' && 'reviewWaves' in val && val.reviewWaves !== undefined) {
        existingInt.reviewWaves = val.reviewWaves
      } else {
        delete existingInt.reviewWaves
      }
      if (Object.keys(existingInt).length > 0) {
        existingImpl.integration = existingInt
      } else {
        delete existingImpl.integration
      }
    } else {
      existingImpl[slot] = structuredClone(val)
    }
  }

  if (Object.keys(existingImpl).length > 0) {
    target.implementation = existingImpl
  } else {
    delete target.implementation
  }

  return next
}

/**
 * Sets `github.workflow` and removes any legacy `github.preset` so the two can never disagree.
 */
export function setGithubWorkflow(raw: RawConfigObject, workflow: string | null): RawConfigObject {
  const next = structuredClone(raw)
  const gh: Record<string, any> = next.github ? { ...next.github } : {}
  gh.workflow = workflow
  delete gh.preset
  next.github = gh
  return next
}

/**
 * Sets or adds a `github.workflowLabels` entry.
 */
export function setGithubWorkflowLabel(
  raw: RawConfigObject,
  label: string,
  workflow: string
): RawConfigObject {
  const next = structuredClone(raw)
  const gh = next.github ? { ...next.github } : {}
  const labels = gh.workflowLabels ? { ...gh.workflowLabels } : {}
  labels[label] = workflow
  gh.workflowLabels = labels
  next.github = gh
  return next
}

/**
 * Removes a `github.workflowLabels` entry.
 */
export function removeGithubWorkflowLabel(raw: RawConfigObject, label: string): RawConfigObject {
  const next = structuredClone(raw)
  if (!next.github?.workflowLabels || !Object.hasOwn(next.github.workflowLabels, label)) {
    return next
  }
  const labels = { ...next.github.workflowLabels }
  delete labels[label]
  next.github = { ...next.github, workflowLabels: labels }
  return next
}

function isOpenTask(task: TaskSummaryItem): boolean {
  const badge = task.state?.badge
  if (badge === 'COMPLETED' || badge === 'CANCELLED') return false
  const status = task.state?.resolution?.status
  if (status === 'COMPLETED' || status === 'CANCELLED') return false
  return true
}

/**
 * Open tasks that explicitly name `workflowName`.
 */
export function findOpenTasksUsingWorkflow(
  tasks: readonly TaskSummaryItem[],
  workflowName: string
): TaskSummaryItem[] {
  return tasks.filter((t) => {
    if (!isOpenTask(t)) return false
    const choice = t.workflow ? t.workflow.choice : (t.manifest?.workflow ?? null)
    return choice === workflowName
  })
}

/**
 * Open tasks that follow the project default (no explicit workflow stored).
 */
export function findOpenTasksFollowingProject(
  tasks: readonly TaskSummaryItem[]
): TaskSummaryItem[] {
  return tasks.filter((t) => {
    if (!isOpenTask(t)) return false
    const choice = t.workflow ? t.workflow.choice : (t.manifest?.workflow ?? null)
    return choice === null
  })
}

/**
 * Returns true if the draft's default workflow differs from the saved config's default workflow.
 */
export function hasDefaultWorkflowChanged(
  savedRaw: RawConfigObject | undefined | null,
  draftRaw: RawConfigObject | undefined | null
): boolean {
  if (!savedRaw || !draftRaw) return false
  return defaultWorkflowName(savedRaw) !== defaultWorkflowName(draftRaw)
}
