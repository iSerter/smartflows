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

function stringArrayEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false
  }
  return true
}

export function workflowSummariesEqual(
  a: WorkflowSummaryWire | undefined,
  b: WorkflowSummaryWire | undefined
): boolean {
  if (!a || !b) return a === b
  return (
    a.clarify === b.clarify &&
    a.reviewsPerProposal === b.reviewsPerProposal &&
    a.builds === b.builds &&
    stringArrayEqual(a.planners, b.planners) &&
    stringArrayEqual(a.masterReviewPasses, b.masterReviewPasses) &&
    stringArrayEqual(a.codeReviewPasses, b.codeReviewPasses) &&
    stringArrayEqual(a.integrationReviewPasses, b.integrationReviewPasses)
  )
}

/**
 * True when the user explicitly selected a named workflow that also happens to be the
 * project default, and the resolved summary differs from following the project (because
 * naming a workflow ignores top-level project process overrides).
 */
export function namedDefaultDiffersFromProject(
  catalog: readonly WorkflowCatalogEntryWire[],
  entry: WorkflowCatalogEntryWire | null
): boolean {
  if (!entry || entry.choice === null || !entry.isDefault || !entry.available) {
    return false
  }
  const projectDefault = catalog.find((e) => e.kind === 'project-default')
  if (!projectDefault || !projectDefault.available) return false
  return !workflowSummariesEqual(entry.summary, projectDefault.summary)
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
