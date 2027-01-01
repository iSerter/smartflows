import {
  PRESET_NAMES,
  RawSmartFlowsConfigSchema,
  type EffectiveSmartFlowsConfig,
  type PresetName,
  type RawSmartFlowsConfig
} from './config'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveWorkflow
} from './presets'
import type { WorkflowCatalogEntryWire, WorkflowSummaryWire } from './wireTypes'
import { defaultWorkflowName, type WorkflowChoice } from './workflowLayers'

const PRESET_DESCRIPTIONS: Record<PresetName, string> = {
  'plan-standard': 'Balanced two-agent planning with one sufficiency pass.',
  'plan-deep': 'Thorough three-agent high-effort planning with all-peers reviews and security pass.',
  'full-factory': 'Deep planning plus implementation factory with code, security and integration reviews.',
  'quick-build': 'Fast planning without Clarify plus implementation factory with final-wave integration review.'
}

export function summarizeEffectiveConfig(config: EffectiveSmartFlowsConfig): WorkflowSummaryWire {
  return {
    clarify: config.planning.clarify.enabled,
    planners: [...config.planning.proposals.agents],
    reviewsPerProposal: config.planning.crossReview.reviewsPerProposal,
    masterReviewPasses: config.planning.masterReviewPasses.map((p) => p.id),
    codeReviewPasses: config.implementation.enabled
      ? config.implementation.codeReviewPasses.map((p) => p.id)
      : [],
    integrationReviewPasses: config.implementation.enabled
      ? config.implementation.integrationReviewPasses.map((p) => p.id)
      : [],
    builds: config.implementation.enabled
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const key of keys) {
    const v = obj[key]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`)
  }
  return `{${parts.join(',')}}`
}

/**
 * True when explicitly naming `workflowName` (which happens to be the project's default)
 * yields a different effective config than following the project (because the project has
 * top-level process overrides that named workflows ignore).
 */
export function namedDefaultDiffersFromProject(
  raw: RawSmartFlowsConfig,
  workflowName: string
): boolean {
  if (workflowName !== defaultWorkflowName(raw)) return false
  try {
    const named = resolveWorkflow(raw, workflowName).config
    const following = resolveWorkflow(raw, null).config
    return stableStringify(named) !== stableStringify(following)
  } catch {
    return false
  }
}

function buildEntry(params: {
  raw: RawSmartFlowsConfig
  choice: WorkflowChoice
  name: string
  kind: WorkflowCatalogEntryWire['kind']
  description?: string
  fallbackBasePreset: string
  isDefault: boolean
}): WorkflowCatalogEntryWire {
  const { raw, choice, name, kind, description, fallbackBasePreset, isDefault } = params
  try {
    const resolved = resolveWorkflow(raw, choice)
    return {
      choice,
      name: resolved.name,
      kind,
      ...(description !== undefined ? { description } : {}),
      basePreset: resolved.basePreset,
      isDefault,
      available: true,
      summary: summarizeEffectiveConfig(resolved.config),
      ...(choice !== null && namedDefaultDiffersFromProject(raw, choice)
        ? { differsFromProject: true }
        : {})
    }
  } catch (err) {
    const reason =
      err instanceof WorkflowUnavailableError
        ? err.reason
        : err instanceof UnknownWorkflowError
          ? err.message
          : err instanceof Error
            ? err.message
            : String(err)
    return {
      choice,
      name,
      kind,
      ...(description !== undefined ? { description } : {}),
      basePreset: fallbackBasePreset,
      isDefault,
      available: false,
      unavailableReason: reason
    }
  }
}

/**
 * Builds the workflow catalog for the New Task form, Settings, and the CLI.
 * Order: "follow the project" (`choice: null`), then project workflows, then built-in presets.
 * Never throws because of a broken named workflow or unavailable preset.
 */
export function describeWorkflows(rawInput?: unknown): WorkflowCatalogEntryWire[] {
  const raw: RawSmartFlowsConfig = RawSmartFlowsConfigSchema.parse(rawInput ?? { version: 1 })
  const defaultName = defaultWorkflowName(raw)
  const defaultWf =
    raw.workflows && Object.hasOwn(raw.workflows, defaultName)
      ? raw.workflows[defaultName]
      : undefined
  const defaultDescription =
    defaultWf?.description ??
    (Object.hasOwn(BUILTIN_PRESETS, defaultName)
      ? PRESET_DESCRIPTIONS[defaultName as PresetName]
      : undefined)
  const defaultBasePreset =
    defaultWf?.extends ??
    (Object.hasOwn(BUILTIN_PRESETS, defaultName)
      ? defaultName
      : (raw.preset ?? 'plan-standard'))

  const entries: WorkflowCatalogEntryWire[] = []

  // 1. Follow the project
  entries.push(
    buildEntry({
      raw,
      choice: null,
      name: defaultName,
      kind: 'project-default',
      description: defaultDescription,
      fallbackBasePreset: defaultBasePreset,
      isDefault: true
    })
  )

  // 2. Project workflows
  if (raw.workflows) {
    for (const wfName of Object.keys(raw.workflows)) {
      if (!Object.hasOwn(raw.workflows, wfName)) continue
      const wf = raw.workflows[wfName]!
      entries.push(
        buildEntry({
          raw,
          choice: wfName,
          name: wfName,
          kind: 'workflow',
          description: wf.description,
          fallbackBasePreset: wf.extends,
          isDefault: wfName === defaultName
        })
      )
    }
  }

  // 3. Built-in presets
  for (const presetName of PRESET_NAMES) {
    entries.push(
      buildEntry({
        raw,
        choice: presetName,
        name: presetName,
        kind: 'preset',
        description: PRESET_DESCRIPTIONS[presetName],
        fallbackBasePreset: presetName,
        isDefault: presetName === defaultName
      })
    )
  }

  return entries
}
