import { describe, expect, it } from 'vitest'
import type { WorkflowCatalogEntryWire, WorkflowSummaryWire } from '../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../api'
import {
  FOLLOW_PROJECT_VALUE,
  buildCreateTaskRequest,
  buildStartPlanPayload,
  buildWorkflowSelectOptions,
  canChangeTaskWorkflow,
  decodeWorkflowChoice,
  defaultSelectedWorkflowValue,
  encodeWorkflowChoice,
  findWorkflowEntry,
  formatWorkflowSummary,
  showsDiffersFromProjectHint,
  workflowAvailability
} from './workflowModel'

function makeSummary(patch: Partial<WorkflowSummaryWire> = {}): WorkflowSummaryWire {
  return {
    clarify: true,
    planners: ['claude-opus', 'agy-gemini'],
    reviewsPerProposal: 1,
    masterReviewPasses: ['sufficiency'],
    codeReviewPasses: [],
    integrationReviewPasses: [],
    builds: false,
    ...patch
  }
}

function makeCatalog(): WorkflowCatalogEntryWire[] {
  return [
    {
      choice: 'plan-deep',
      name: 'plan-deep',
      kind: 'preset',
      description: 'Deep planning',
      basePreset: 'plan-deep',
      isDefault: false,
      available: false,
      unavailableReason: "Unknown agent 'codex'"
    },
    {
      choice: 'feature',
      name: 'feature',
      kind: 'workflow',
      description: 'New features',
      basePreset: 'full-factory',
      isDefault: true,
      available: true,
      summary: makeSummary({ clarify: true, builds: true, codeReviewPasses: ['code'] })
    },
    {
      choice: null,
      name: 'feature',
      kind: 'project-default',
      description: 'New features',
      basePreset: 'full-factory',
      isDefault: true,
      available: true,
      summary: makeSummary({ clarify: false, builds: true, codeReviewPasses: ['code'] })
    },
    {
      choice: 'plan-standard',
      name: 'plan-standard',
      kind: 'preset',
      description: 'Standard planning',
      basePreset: 'plan-standard',
      isDefault: false,
      available: true,
      summary: makeSummary()
    },
    {
      choice: 'bugfix',
      name: 'bugfix',
      kind: 'workflow',
      description: 'Quick fixes',
      basePreset: 'quick-build',
      isDefault: false,
      available: false,
      unavailableReason: "Agent 'fast-bot' is not configured"
    }
  ]
}

describe('workflowModel', () => {
  it('orders entries: project default first, then project workflows, then built-in presets', () => {
    const options = buildWorkflowSelectOptions(makeCatalog())
    expect(options.map((o) => [o.group, o.choice, o.label])).toEqual([
      ['default', null, 'Project default (feature)'],
      ['workflows', 'feature', 'feature'],
      ['workflows', 'bugfix', "bugfix — unavailable: Agent 'fast-bot' is not configured"],
      ['presets', 'plan-deep', "plan-deep — unavailable: Unknown agent 'codex'"],
      ['presets', 'plan-standard', 'plan-standard']
    ])
  })

  it('preselects Project default (choice: null)', () => {
    const initial = defaultSelectedWorkflowValue()
    expect(initial).toBe(FOLLOW_PROJECT_VALUE)
    expect(decodeWorkflowChoice(initial)).toBeNull()
    expect(encodeWorkflowChoice(null)).toBe(FOLLOW_PROJECT_VALUE)
    expect(encodeWorkflowChoice('feature')).toBe('feature')
    expect(decodeWorkflowChoice('feature')).toBe('feature')
  })

  it('marks unavailable entries as disabled with their reason', () => {
    const options = buildWorkflowSelectOptions(makeCatalog())
    const bugfix = options.find((o) => o.choice === 'bugfix')!
    const deep = options.find((o) => o.choice === 'plan-deep')!
    const feature = options.find((o) => o.choice === 'feature')!

    expect(bugfix.disabled).toBe(true)
    expect(bugfix.unavailableReason).toBe("Agent 'fast-bot' is not configured")
    expect(deep.disabled).toBe(true)
    expect(deep.unavailableReason).toBe("Unknown agent 'codex'")
    expect(feature.disabled).toBe(false)
    expect(feature.unavailableReason).toBeUndefined()
  })

  it('shows the difference hint from the server flag alone, not from the summaries', () => {
    const summary = makeSummary()
    const catalog = makeCatalog().map((e) => ({ ...e, summary }))
    const flagged = catalog.map((e) =>
      e.choice === 'feature' ? { ...e, differsFromProject: true } : e
    )

    expect(showsDiffersFromProjectHint(findWorkflowEntry(flagged, 'feature'))).toBe(true)
    expect(showsDiffersFromProjectHint(findWorkflowEntry(flagged, FOLLOW_PROJECT_VALUE))).toBe(
      false
    )
  })

  it('shows no difference hint without the flag, even if the summaries differ', () => {
    // In this catalog, "feature" and "Project default" have different summaries.
    expect(showsDiffersFromProjectHint(findWorkflowEntry(makeCatalog(), 'feature'))).toBe(false)
    expect(showsDiffersFromProjectHint(null)).toBe(false)
  })

  it('takes availability and its reason from the catalog entry', () => {
    expect(workflowAvailability(makeCatalog(), 'feature')).toEqual({ available: true })
    expect(workflowAvailability(makeCatalog(), 'bugfix')).toEqual({
      available: false,
      reason: "Agent 'fast-bot' is not configured"
    })
  })

  it('treats a named workflow that left the catalog as unavailable', () => {
    const vanished = {
      available: false,
      reason: 'Workflow "gone" is no longer defined in smartflows.json.'
    }
    expect(workflowAvailability(makeCatalog(), 'gone')).toEqual(vanished)
    expect(workflowAvailability([], 'gone')).toEqual(vanished)
  })

  it('keeps Project default available while the catalog is empty', () => {
    expect(workflowAvailability([], FOLLOW_PROJECT_VALUE)).toEqual({ available: true })
  })

  it('builds create-task requests with workflow (name or null) and an empty plan start payload', () => {
    expect(
      buildCreateTaskRequest({
        projectId: 'proj-1',
        slug: ' 03-sync ',
        selectedValue: FOLLOW_PROJECT_VALUE,
        briefContent: '# Brief'
      })
    ).toEqual({
      projectId: 'proj-1',
      slug: '03-sync',
      workflow: null,
      briefContent: '# Brief'
    })

    expect(
      buildCreateTaskRequest({
        projectId: 'proj-1',
        slug: '04-deep',
        selectedValue: 'plan-deep',
        briefContent: '# Brief'
      })
    ).toEqual({
      projectId: 'proj-1',
      slug: '04-deep',
      workflow: 'plan-deep',
      briefContent: '# Brief'
    })

    // Form and task page start planning with the exact same empty payload
    expect(buildStartPlanPayload()).toBeUndefined()
  })

  it('formats workflow summaries for read-only display', () => {
    const formatted = formatWorkflowSummary(
      makeSummary({
        clarify: false,
        planners: ['claude-opus', 'agy-gemini', 'codex'],
        reviewsPerProposal: 'all-peers',
        masterReviewPasses: ['sufficiency', 'security'],
        builds: true,
        codeReviewPasses: ['code', 'security'],
        integrationReviewPasses: ['integration']
      })
    )
    expect(formatted).toEqual({
      clarify: 'Off',
      planners: 'claude-opus, agy-gemini, codex',
      reviewsPerProposal: 'All peers',
      masterReviewPasses: 'sufficiency, security',
      builds: 'Enabled',
      codeReviewPasses: 'code, security',
      integrationReviewPasses: 'integration'
    })
  })

  it('gates changing a task workflow by closed state, live runs, and started implementation', () => {
    const baseState = {
      slug: '01-t',
      badge: 'NEW',
      inFlightRuns: []
    } as unknown as EvaluatedTaskStateDto

    expect(canChangeTaskWorkflow(baseState)).toEqual({ allowed: true })
    expect(canChangeTaskWorkflow({ ...baseState, badge: 'COMPLETED' }).allowed).toBe(false)
    expect(canChangeTaskWorkflow({ ...baseState, badge: 'CANCELLED' }).allowed).toBe(false)
    expect(canChangeTaskWorkflow({ ...baseState, badge: 'RUNNING' }).allowed).toBe(false)
    expect(canChangeTaskWorkflow({ ...baseState, badge: 'IMPLEMENTING' }).allowed).toBe(false)
    expect(
      canChangeTaskWorkflow({ ...baseState, inFlightRuns: [{ runId: 'p1', command: 'plan' }] })
        .allowed
    ).toBe(false)
    expect(
      canChangeTaskWorkflow({
        ...baseState,
        implementation: { started: true } as EvaluatedTaskStateDto['implementation']
      }).allowed
    ).toBe(false)
    expect(
      canChangeTaskWorkflow({
        ...baseState,
        workflowIssue: { name: 'x', reason: 'missing', validNames: [], canChange: false }
      }).allowed
    ).toBe(false)
  })
})
