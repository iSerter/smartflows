import type {
  TaskWorkflowWire,
  WorkflowCatalogEntryWire,
  WorkflowSummaryWire
} from '../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../api'

export const FOLLOW_PROJECT_VALUE = ''

export function encodeWorkflowChoice(choice: string | null): string {
  return choice ?? FOLLOW_PROJECT_VALUE
}

export function decodeWorkflowChoice(value: string): string | null {
  return value === FOLLOW_PROJECT_VALUE ? null : value
}

export type WorkflowOptionGroup = 'default' | 'workflows' | 'presets'

export interface WorkflowSelectOption {
  value: string
  choice: string | null
  label: string
  group: WorkflowOptionGroup
  disabled: boolean
  unavailableReason?: string
  entry: WorkflowCatalogEntryWire
}

function formatOptionLabel(entry: WorkflowCatalogEntryWire): string {
  const base =
    entry.kind === 'project-default' ? `Project default (${entry.name})` : entry.name
  if (entry.available) return base
  const reason = entry.unavailableReason?.trim()
  return reason ? `${base} — unavailable: ${reason}` : `${base} — unavailable`
}

/**
 * Orders catalog entries for the Workflow select:
 * 1. "Project default (name)" (`choice: null`)
 * 2. Project workflows (`kind: 'workflow'`)
 * 3. Built-in presets (`kind: 'preset'`)
 */
export function buildWorkflowSelectOptions(
  catalog: readonly WorkflowCatalogEntryWire[]
): WorkflowSelectOption[] {
  const defaults: WorkflowCatalogEntryWire[] = []
  const projectWorkflows: WorkflowCatalogEntryWire[] = []
  const presets: WorkflowCatalogEntryWire[] = []

  for (const entry of catalog) {
    if (entry.kind === 'project-default') defaults.push(entry)
    else if (entry.kind === 'workflow') projectWorkflows.push(entry)
    else presets.push(entry)
  }

  const toOption = (
    entry: WorkflowCatalogEntryWire,
    group: WorkflowOptionGroup
  ): WorkflowSelectOption => ({
    value: encodeWorkflowChoice(entry.choice),
    choice: entry.choice,
    label: formatOptionLabel(entry),
    group,
    disabled: !entry.available,
    ...(entry.unavailableReason ? { unavailableReason: entry.unavailableReason } : {}),
    entry
  })

  return [
    ...defaults.map((e) => toOption(e, 'default')),
    ...projectWorkflows.map((e) => toOption(e, 'workflows')),
    ...presets.map((e) => toOption(e, 'presets'))
  ]
}

/** Always preselects "Project default (name)" (`choice: null`). */
export function defaultSelectedWorkflowValue(): string {
  return FOLLOW_PROJECT_VALUE
}

export function findWorkflowEntry(
  catalog: readonly WorkflowCatalogEntryWire[],
  selectedValue: string
): WorkflowCatalogEntryWire | null {
  const choice = decodeWorkflowChoice(selectedValue)
  return catalog.find((entry) => entry.choice === choice) ?? null
}

export type WorkflowAvailability =
  | { available: true }
  | { available: false; reason: string }

/** Whether the selected workflow can be used to create a task or to start planning. */
export function workflowAvailability(
  catalog: readonly WorkflowCatalogEntryWire[],
  selectedValue: string
): WorkflowAvailability {
  const entry = findWorkflowEntry(catalog, selectedValue)
  if (entry) {
    return entry.available
      ? { available: true }
      : { available: false, reason: entry.unavailableReason ?? 'Cannot resolve this workflow.' }
  }
  const choice = decodeWorkflowChoice(selectedValue)
  // "Project default" stays usable while the catalog is empty or still loading.
  if (choice === null) return { available: true }
  return {
    available: false,
    reason: `Workflow "${choice}" is no longer defined in smartflows.json.`
  }
}

/** Only the server can tell, because it compares the full configs. */
export function showsDiffersFromProjectHint(entry: WorkflowCatalogEntryWire | null): boolean {
  return entry?.differsFromProject === true
}

export interface CreateTaskRequestValues {
  projectId: string
  slug: string
  workflow: string | null
  briefContent: string
}

export function buildCreateTaskRequest(params: {
  projectId: string
  slug: string
  selectedValue: string
  briefContent: string
}): CreateTaskRequestValues {
  return {
    projectId: params.projectId,
    slug: params.slug.trim(),
    workflow: decodeWorkflowChoice(params.selectedValue),
    briefContent: params.briefContent
  }
}

/**
 * The New Task form starts planning with an empty payload, identical to the task page.
 */
export function buildStartPlanPayload(): undefined {
  return undefined
}

export interface FormattedWorkflowSummary {
  clarify: string
  planners: string
  reviewsPerProposal: string
  masterReviewPasses: string
  builds: string
  codeReviewPasses: string | null
  integrationReviewPasses: string | null
}

export function formatWorkflowSummary(summary: WorkflowSummaryWire): FormattedWorkflowSummary {
  return {
    clarify: summary.clarify ? 'On' : 'Off',
    planners: summary.planners.length > 0 ? summary.planners.join(', ') : 'None',
    reviewsPerProposal:
      summary.reviewsPerProposal === 'all-peers'
        ? 'All peers'
        : `${summary.reviewsPerProposal} per proposal`,
    masterReviewPasses:
      summary.masterReviewPasses.length > 0 ? summary.masterReviewPasses.join(', ') : 'None',
    builds: summary.builds ? 'Enabled' : 'Off (planning only)',
    codeReviewPasses: summary.builds
      ? summary.codeReviewPasses.length > 0
        ? summary.codeReviewPasses.join(', ')
        : 'None'
      : null,
    integrationReviewPasses: summary.builds
      ? summary.integrationReviewPasses.length > 0
        ? summary.integrationReviewPasses.join(', ')
        : 'None'
      : null
  }
}

export function taskWorkflowDisplayName(
  workflow: TaskWorkflowWire | undefined,
  fallbackPreset?: string
): string {
  return workflow?.name ?? fallbackPreset ?? 'plan-standard'
}

export function canChangeTaskWorkflow(
  state: EvaluatedTaskStateDto
): { allowed: boolean; reason?: string } {
  if (state.badge === 'COMPLETED' || state.badge === 'CANCELLED') {
    return { allowed: false, reason: 'Reopen the task before changing its workflow.' }
  }
  if (
    state.inFlightRuns.length > 0 ||
    state.badge === 'RUNNING' ||
    state.badge === 'IMPLEMENTING'
  ) {
    return {
      allowed: false,
      reason: 'Wait for active runs to finish before changing the workflow.'
    }
  }
  if (state.implementation?.started || state.workflowIssue?.canChange === false) {
    return {
      allowed: false,
      reason: 'Workflow cannot be changed after implementation has started.'
    }
  }
  return { allowed: true }
}
