/**
 * Pure, zero-import workflow layering module shared between Node and browser.
 * MUST NOT import any `node:*` modules, Zod, or any other module.
 */

export type WorkflowChoice = string | null

export interface WorkflowLayerIntegration {
  branchPrefix?: string
  hotFiles?: string[]
  reviewWaves?: 'every' | 'final' | 'multi-and-final'
}

export interface WorkflowLayerImplementation {
  enabled?: boolean
  builder?: object
  checks?: string[]
  finalChecks?: string[]
  worktreeSetupCmd?: string | null
  setup?: object
  codeReviewPasses?: unknown[]
  integrationReviewPasses?: unknown[]
  sandbox?: object
  integration?: WorkflowLayerIntegration
}

export interface WorkflowLayerPlanning {
  clarify?: unknown
  proposals?: unknown
  crossReview?: unknown
  synthesis?: unknown
  masterReviewPasses?: unknown[]
}

export interface WorkflowLayerDefinition {
  extends: string
  description?: string
  agents?: Record<string, unknown>
  fallbacks?: Record<string, string[]>
  planning?: WorkflowLayerPlanning
  implementation?: {
    enabled?: boolean
    builder?: object
    checks?: string[]
    finalChecks?: string[]
    codeReviewPasses?: unknown[]
    integrationReviewPasses?: unknown[]
    integration?: {
      reviewWaves: 'every' | 'final' | 'multi-and-final'
    }
  }
}

export interface WorkflowLayerRawInput {
  $schema?: string
  version?: 1
  tasksDir?: string
  preset?: string
  defaultWorkflow?: string
  workflows?: Record<string, WorkflowLayerDefinition>
  agents?: Record<string, unknown>
  fallbacks?: Record<string, string[]>
  planning?: WorkflowLayerPlanning
  implementation?: WorkflowLayerImplementation
  concurrency?: object
  git?: object
  safety?: object
  server?: object
  github?: object
  [k: string]: unknown
}

export interface PlainRawConfig {
  $schema?: string
  version: 1
  tasksDir?: string
  preset: string
  agents?: Record<string, unknown>
  fallbacks?: Record<string, string[]>
  planning?: WorkflowLayerPlanning
  implementation?: WorkflowLayerImplementation
  concurrency?: object
  git?: object
  safety?: object
  server?: object
  github?: object
}

const PLANNING_SLOTS = [
  'clarify',
  'proposals',
  'crossReview',
  'synthesis',
  'masterReviewPasses'
] as const

function ownGet<T>(obj: Record<string, T> | undefined | null, key: string): T | undefined {
  if (!obj || typeof obj !== 'object') return undefined
  return Object.hasOwn(obj, key) ? obj[key] : undefined
}

export function defaultWorkflowName(raw: WorkflowLayerRawInput | undefined | null): string {
  return raw?.defaultWorkflow ?? raw?.preset ?? 'plan-standard'
}

export function workflowNames(
  raw: WorkflowLayerRawInput | undefined | null,
  presets: Record<string, unknown> | readonly string[]
): string[] {
  const presetList = Array.isArray(presets) ? [...presets] : Object.keys(presets)
  const customList = raw?.workflows && typeof raw.workflows === 'object'
    ? Object.keys(raw.workflows)
    : []
  const seen = new Set<string>()
  const out: string[] = []
  for (const name of [...customList, ...presetList]) {
    if (!seen.has(name)) {
      seen.add(name)
      out.push(name)
    }
  }
  return out
}

export function choiceFromLegacyPreset(
  raw: WorkflowLayerRawInput | undefined | null,
  preset: string | null | undefined
): WorkflowChoice {
  if (!preset) return null
  return preset === defaultWorkflowName(raw) ? null : preset
}

/**
 * Reduces a project config (possibly containing `workflows` and `defaultWorkflow`)
 * plus a task's workflow choice into a plain raw config with no `workflows` or
 * `defaultWorkflow` keys, ready for `resolveEffectiveConfig` or `computePreviewEffective`.
 */
export function flattenWorkflow(
  rawInput: WorkflowLayerRawInput | undefined | null,
  choice: WorkflowChoice,
  presets: Record<string, any>
): PlainRawConfig {
  const raw: WorkflowLayerRawInput = rawInput ?? { version: 1 }
  const following = choice === null
  const targetName = following ? defaultWorkflowName(raw) : choice

  const wf = ownGet(raw.workflows, targetName)
  let basePreset: string
  if (wf) {
    basePreset = wf.extends
  } else if (ownGet(presets, targetName) !== undefined) {
    basePreset = targetName
  } else if (raw.preset && ownGet(presets, raw.preset) !== undefined) {
    basePreset = raw.preset
  } else {
    basePreset = 'plan-standard'
  }

  const out: PlainRawConfig = {
    version: 1,
    preset: basePreset
  }

  if (raw.$schema !== undefined) out.$schema = raw.$schema
  if (raw.tasksDir !== undefined) out.tasksDir = raw.tasksDir
  if (raw.concurrency !== undefined) out.concurrency = structuredClone(raw.concurrency)
  if (raw.git !== undefined) out.git = structuredClone(raw.git)
  if (raw.safety !== undefined) out.safety = structuredClone(raw.safety)
  if (raw.server !== undefined) out.server = structuredClone(raw.server)
  if (raw.github !== undefined) out.github = structuredClone(raw.github)

  // Project facts that a workflow may override as a whole
  if (wf?.agents !== undefined) {
    out.agents = structuredClone(wf.agents)
  } else if (raw.agents !== undefined) {
    out.agents = structuredClone(raw.agents)
  }

  if (wf?.fallbacks !== undefined) {
    out.fallbacks = structuredClone(wf.fallbacks)
  } else if (raw.fallbacks !== undefined) {
    out.fallbacks = structuredClone(raw.fallbacks)
  }

  // Planning: all five slots are process slots (ignored from project when naming a workflow)
  const nextPlanning: WorkflowLayerPlanning = {}
  let hasPlanning = false
  for (const slot of PLANNING_SLOTS) {
    const wfVal = wf?.planning ? wf.planning[slot] : undefined
    const projVal = following && raw.planning ? raw.planning[slot] : undefined
    const chosen = wfVal !== undefined ? wfVal : projVal
    if (chosen !== undefined) {
      ;(nextPlanning as Record<string, unknown>)[slot] = structuredClone(chosen)
      hasPlanning = true
    }
  }
  if (hasPlanning) {
    out.planning = nextPlanning
  }

  // Implementation: mix of project-only facts, overridable facts, process slots, and integration
  const rawImpl = raw.implementation
  const wfImpl = wf?.implementation
  const nextImpl: WorkflowLayerImplementation = {}
  let hasImpl = false

  // Project-only facts
  if (rawImpl?.worktreeSetupCmd !== undefined) {
    nextImpl.worktreeSetupCmd = rawImpl.worktreeSetupCmd
    hasImpl = true
  }
  if (rawImpl?.setup !== undefined) {
    nextImpl.setup = structuredClone(rawImpl.setup)
    hasImpl = true
  }
  if (rawImpl?.sandbox !== undefined) {
    nextImpl.sandbox = structuredClone(rawImpl.sandbox)
    hasImpl = true
  }

  // Facts that a workflow may override
  const builder = wfImpl?.builder !== undefined ? wfImpl.builder : rawImpl?.builder
  if (builder !== undefined) {
    nextImpl.builder = structuredClone(builder)
    hasImpl = true
  }
  const checks = wfImpl?.checks !== undefined ? wfImpl.checks : rawImpl?.checks
  if (checks !== undefined) {
    nextImpl.checks = structuredClone(checks)
    hasImpl = true
  }
  const finalChecks =
    wfImpl?.finalChecks !== undefined ? wfImpl.finalChecks : rawImpl?.finalChecks
  if (finalChecks !== undefined) {
    nextImpl.finalChecks = structuredClone(finalChecks)
    hasImpl = true
  }

  // Process slots (ignored from project when naming a workflow)
  const enabled =
    wfImpl?.enabled !== undefined
      ? wfImpl.enabled
      : following
        ? rawImpl?.enabled
        : undefined
  if (enabled !== undefined) {
    nextImpl.enabled = enabled
    hasImpl = true
  }

  const codeReviewPasses =
    wfImpl?.codeReviewPasses !== undefined
      ? wfImpl.codeReviewPasses
      : following
        ? rawImpl?.codeReviewPasses
        : undefined
  if (codeReviewPasses !== undefined) {
    nextImpl.codeReviewPasses = structuredClone(codeReviewPasses)
    hasImpl = true
  }

  const integrationReviewPasses =
    wfImpl?.integrationReviewPasses !== undefined
      ? wfImpl.integrationReviewPasses
      : following
        ? rawImpl?.integrationReviewPasses
        : undefined
  if (integrationReviewPasses !== undefined) {
    nextImpl.integrationReviewPasses = structuredClone(integrationReviewPasses)
    hasImpl = true
  }

  // Integration: branchPrefix and hotFiles are facts; reviewWaves is a process slot
  const rawInt = rawImpl?.integration
  const wfInt = wfImpl?.integration
  if (following) {
    if (rawInt !== undefined) {
      const merged: WorkflowLayerIntegration = structuredClone(rawInt)
      if (wfInt?.reviewWaves !== undefined) {
        merged.reviewWaves = wfInt.reviewWaves
      }
      nextImpl.integration = merged
      hasImpl = true
    } else if (wfInt !== undefined) {
      const baseInt = ownGet(presets, basePreset)?.implementation?.integration
      const merged: WorkflowLayerIntegration = baseInt ? structuredClone(baseInt) : {}
      merged.reviewWaves = wfInt.reviewWaves
      nextImpl.integration = merged
      hasImpl = true
    }
  } else if (rawInt !== undefined || wfInt !== undefined) {
    const baseInt = ownGet(presets, basePreset)?.implementation?.integration
    const merged: WorkflowLayerIntegration = baseInt ? structuredClone(baseInt) : {}
    if (rawInt) {
      if (rawInt.branchPrefix !== undefined) merged.branchPrefix = rawInt.branchPrefix
      if (rawInt.hotFiles !== undefined) merged.hotFiles = structuredClone(rawInt.hotFiles)
    }
    if (wfInt?.reviewWaves !== undefined) {
      merged.reviewWaves = wfInt.reviewWaves
    }
    nextImpl.integration = merged
    hasImpl = true
  }

  if (hasImpl) {
    out.implementation = nextImpl
  }

  return out
}
