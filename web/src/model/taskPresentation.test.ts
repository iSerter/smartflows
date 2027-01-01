import { describe, expect, it } from 'vitest'
import type {
  ImplementationStateWire,
  PauseReasonWire,
  TaskLifecycleBadge
} from '../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../api'
import {
  PAUSE_REASON_PRESENTATION,
  TASK_BADGE_PRESENTATION,
  countActiveAgentRuns,
  deriveLifecycleStages,
  deriveNextAction,
  needsAttention,
  originPill
} from './taskPresentation'

function makeState(overrides: Partial<EvaluatedTaskStateDto> = {}): EvaluatedTaskStateDto {
  return {
    slug: '01-test',
    badge: 'NEW',
    currentBriefSha256: 'abc',
    briefChangedSinceManifest: false,
    staleArtifactIds: [],
    hasStaleArtifacts: false,
    activeProposalCount: 0,
    inactiveProposalCount: 0,
    proposalReviewCount: 0,
    unansweredClarificationsCount: 0,
    inFlightRuns: [],
    conflict: null,
    masterPlanState: {
      exists: false,
      diskSha256: null,
      manifestSha256: null,
      humanEditedOnDisk: false,
      lastVerifiedSha256: null,
      diffSinceLastVerified: '',
      headingsCheck: null,
      findingsLedgerCheck: null,
      passStatuses: [],
      allPassesVerifiedOnLatestAgentRevision: false
    },
    activeRequiredFindings: [],
    canApproveDirectly: false,
    requiresStaleBriefAckForApprove: false,
    canSplit: false,
    ...overrides
  }
}

function makeImplementation(
  overrides: Partial<ImplementationStateWire> = {}
): ImplementationStateWire {
  return {
    started: true,
    running: false,
    readyToMerge: false,
    currentWave: 0,
    waves: [],
    subtasks: [],
    readySubtaskIds: [],
    landedSubtaskIds: [],
    pause: null,
    openEscalations: [],
    warnings: [],
    ...overrides
  }
}

const stageIds = (state: EvaluatedTaskStateDto) => deriveLifecycleStages(state).map((s) => s.id)

describe('taskPresentation & deriveNextAction', () => {
  it('maps every TaskLifecycleBadge to a human label, tone, and stage', () => {
    const badges: TaskLifecycleBadge[] = [
      'NEW',
      'RUNNING',
      'NEEDS_CLARIFICATION',
      'CONFLICT',
      'WORKBENCH_READY',
      'MASTER_NEEDS_REVISION',
      'MASTER_VERIFIED',
      'HUMAN_EDITED_DIFF_READY',
      'APPROVED',
      'SPLIT_COMPLETE',
      'IMPLEMENTING',
      'IMPLEMENTATION_PAUSED',
      'PLAN_INVALIDATED',
      'READY_TO_MERGE',
      'COMPLETED',
      'CANCELLED'
    ]
    for (const b of badges) {
      const p = TASK_BADGE_PRESENTATION[b]
      expect(p.label.length).toBeGreaterThan(0)
      expect(p.label).not.toBe(b)
      expect(p.stage).toBeTruthy()
    }
    expect(TASK_BADGE_PRESENTATION.COMPLETED.needsHumanAttention).toBe(false)
    expect(TASK_BADGE_PRESENTATION.CANCELLED.needsHumanAttention).toBe(false)
  })

  it('silences attention gates when COMPLETED or CANCELLED and offers reopen-task', () => {
    const completed = deriveNextAction(
      makeState({
        badge: 'COMPLETED',
        resolution: {
          status: 'COMPLETED',
          resolvedBy: 'human:iserter',
          resolvedAt: 'now',
          note: 'Implemented directly'
        },
        unansweredClarificationsCount: 2
      })
    )
    expect(completed.action).toBe('reopen-task')
    expect(completed.tone).toBe('success')
    expect(completed.reason).toContain('Implemented directly')

    const cancelled = deriveNextAction(
      makeState({
        badge: 'CANCELLED',
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'cand.md',
          detectedAt: 'now'
        }
      })
    )
    expect(cancelled.action).toBe('reopen-task')
    expect(cancelled.tone).toBe('neutral')

    expect(deriveLifecycleStages(makeState({ badge: 'COMPLETED' })).every((s) => s.status === 'done')).toBe(
      true
    )
    expect(
      deriveLifecycleStages(makeState({ badge: 'CANCELLED' })).some((s) => s.status === 'attention')
    ).toBe(false)
  })

  it('enforces gate precedence: CONFLICT > NEEDS_CLARIFICATION > RUNNING > badge', () => {
    const conflictBeatsAll = deriveNextAction(
      makeState({
        badge: 'CONFLICT',
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'cand.md',
          detectedAt: 'now'
        },
        unansweredClarificationsCount: 3,
        inFlightRuns: [{ runId: 'r1' }]
      })
    )
    expect(conflictBeatsAll.action).toBe('resolve-conflict')
    expect(conflictBeatsAll.tone).toBe('danger')
    expect(conflictBeatsAll.secondaryChips.map((c) => c.id)).toContain('clarify-pending')

    const clarifyBeatsRunning = deriveNextAction(
      makeState({
        badge: 'NEEDS_CLARIFICATION',
        unansweredClarificationsCount: 2,
        inFlightRuns: [{ runId: 'r1' }]
      })
    )
    expect(clarifyBeatsRunning.action).toBe('answer-clarify')
    expect(clarifyBeatsRunning.ctaLabel).toContain('2')

    const runningBeatsWorkbench = deriveNextAction(
      makeState({
        badge: 'WORKBENCH_READY',
        inFlightRuns: [{ runId: 'r1' }]
      })
    )
    expect(runningBeatsWorkbench.action).toBe('watch-live')
  })

  it('offers to watch a conflict merge instead of resolving the conflict twice', () => {
    const state = makeState({
      badge: 'RUNNING',
      conflict: {
        target: '02-master-plan.md',
        expectedSha256: 'a',
        humanSha256: 'b',
        candidatePath: 'c.md',
        detectedAt: '2026-01-01T00:00:00.000Z'
      }
    })
    const during = (action: string) =>
      deriveNextAction(state, undefined, {
        token: 't',
        operations: [{ id: 'op-1', action, startedAt: '2026-01-01T00:00:00.000Z' }]
      }).action
    expect(during('resolve-conflict')).toBe('watch-live')
    expect(during('review')).toBe('resolve-conflict')
  })

  it('offers to watch a master run that was started from the CLI', () => {
    const conflict = {
      target: '02-master-plan.md',
      expectedSha256: 'a',
      humanSha256: 'b',
      candidatePath: 'c.md',
      detectedAt: '2026-01-01T00:00:00.000Z'
    }
    const during = (command: string) =>
      deriveNextAction(makeState({ badge: 'RUNNING', conflict, inFlightRuns: [{ runId: 'r1', command }] })).action
    expect(during('master')).toBe('watch-live')
    expect(during('review')).toBe('resolve-conflict')
  })

  it('handles master/no-master, APPROVED canSplit, and stale-brief chip overlay', () => {
    const noMaster = deriveNextAction(makeState({ badge: 'WORKBENCH_READY', activeProposalCount: 2 }))
    expect(noMaster.action).toBe('synthesize-master')

    const verifiedWithStale = deriveNextAction(
      makeState({
        badge: 'MASTER_VERIFIED',
        staleArtifactIds: ['P01'],
        requiresStaleBriefAckForApprove: true
      })
    )
    expect(verifiedWithStale.action).toBe('approve-and-split')
    expect(verifiedWithStale.secondaryChips.some((c) => c.id === 'stale-brief')).toBe(true)

    const approvedCanSplit = deriveNextAction(makeState({ badge: 'APPROVED', canSplit: true }))
    expect(approvedCanSplit.action).toBe('split-into-subtasks')

    const stages = deriveLifecycleStages(makeState({ badge: 'SPLIT_COMPLETE' }))
    expect(stages.every((s) => s.status === 'done')).toBe(true)
  })

  it('derives originPill only for github origin tasks', () => {
    expect(originPill({})).toBeNull()
    expect(originPill({ origin: undefined })).toBeNull()
    expect(
      originPill({
        origin: {
          kind: 'github',
          issueNumber: 42,
          issueUrl: 'https://github.com/acme/app/issues/42',
          branch: 'smartflows/gh-42-test'
        }
      })
    ).toEqual({
      label: 'Issue #42',
      href: 'https://github.com/acme/app/issues/42'
    })
    expect(
      originPill({
        origin: {
          kind: 'github',
          issueNumber: 42,
          issueUrl: 'https://github.com/acme/app/issues/42',
          prUrl: 'https://github.com/acme/app/pull/101',
          branch: 'smartflows/gh-42-test'
        }
      })
    ).toEqual({
      label: 'Issue #42',
      href: 'https://github.com/acme/app/issues/42',
      prHref: 'https://github.com/acme/app/pull/101'
    })
  })

  it('keeps exactly five stages for planning-only tasks on every planning badge', () => {
    const planning = (Object.keys(TASK_BADGE_PRESENTATION) as TaskLifecycleBadge[]).filter(
      (b) => TASK_BADGE_PRESENTATION[b].stage !== 'implement'
    )
    expect(planning).toHaveLength(12)
    for (const badge of planning) {
      const expected = ['brief', 'clarify', 'plans', 'master', 'approved']
      expect(stageIds(makeState({ badge }))).toEqual(expected)
      expect(stageIds(makeState({ badge, canImplement: false }))).toEqual(expected)
    }
  })

  it('adds the implement stage when enabled or when records exist', () => {
    const implementStage = (state: EvaluatedTaskStateDto) =>
      deriveLifecycleStages(state).find((s) => s.id === 'implement')

    expect(implementStage(makeState({ canImplement: true }))?.status).toBe('upcoming')
    const split = makeState({ badge: 'SPLIT_COMPLETE', canImplement: true })
    expect(implementStage(split)?.status).toBe('current')
    expect(deriveLifecycleStages(split).slice(0, 5).every((s) => s.status === 'done')).toBe(true)
    expect(deriveLifecycleStages(split)[4]!.caption).toBe('Split complete')
    expect(
      implementStage(
        makeState({
          badge: 'SPLIT_COMPLETE',
          canImplement: false,
          implementation: makeImplementation()
        })
      )?.status
    ).toBe('upcoming')

    const expected = {
      IMPLEMENTING: 'current',
      IMPLEMENTATION_PAUSED: 'attention',
      PLAN_INVALIDATED: 'attention',
      READY_TO_MERGE: 'current'
    } as const
    for (const [badge, status] of Object.entries(expected)) {
      const stages = deriveLifecycleStages(makeState({ badge: badge as TaskLifecycleBadge }))
      expect(stages.at(-1)).toMatchObject({ id: 'implement', status })
      expect(stages.slice(0, 5).every((s) => s.status === 'done')).toBe(true)
    }
  })

  it('offers a build after the split only when implementation is enabled', () => {
    expect(deriveNextAction(makeState({ badge: 'SPLIT_COMPLETE' })).action).toBe('view-subtask-dag')
    expect(
      deriveNextAction(makeState({ badge: 'SPLIT_COMPLETE', canImplement: true })).action
    ).toBe('start-implementation')
    expect(
      deriveNextAction(
        makeState({
          badge: 'SPLIT_COMPLETE',
          canImplement: true,
          implementation: makeImplementation()
        })
      ).action
    ).toBe('resume-implementation')
  })

  it('lets a live implement lease beat the generic running branch only', () => {
    const inFlightRuns = [{ runId: 'r1', command: 'implement' }]
    for (const badge of ['IMPLEMENTING', 'RUNNING'] as const) {
      const next = deriveNextAction(makeState({ badge, inFlightRuns }))
      expect(next.action).toBe('watch-live')
      expect(next.title).toBe('Building the subtasks')
    }
    expect(
      deriveNextAction(
        makeState({ badge: 'RUNNING', inFlightRuns: [{ runId: 'r1', command: 'propose' }] })
      ).title
    ).toContain('1 agent run')
    expect(
      deriveNextAction(
        makeState({ badge: 'IMPLEMENTING', inFlightRuns, unansweredClarificationsCount: 1 })
      ).action
    ).toBe('answer-clarify')
    expect(
      deriveNextAction(
        makeState({
          badge: 'IMPLEMENTING',
          inFlightRuns,
          conflict: {
            target: '02-master-plan.md',
            expectedSha256: 'a',
            humanSha256: 'b',
            candidatePath: 'cand.md',
            detectedAt: 'now'
          }
        })
      ).action
    ).toBe('resolve-conflict')
  })

  it('gives every pause reason its own title and one action', () => {
    const reasons = Object.keys(PAUSE_REASON_PRESENTATION) as PauseReasonWire[]
    expect(reasons).toHaveLength(17)
    const titles = reasons.map((reason) => {
      const next = deriveNextAction(
        makeState({
          badge: 'IMPLEMENTATION_PAUSED',
          canImplement: true,
          implementation: makeImplementation({
            pause: { reason, message: 'Engine detail', evidencePaths: [] }
          })
        })
      )
      expect(next.action).toBe(PAUSE_REASON_PRESENTATION[reason].action)
      expect(next.reason).toContain('Engine detail. ')
      expect(PAUSE_REASON_PRESENTATION[reason].label).not.toBe(reason)
      return next.title
    })
    expect(new Set(titles).size).toBe(17)
    expect(deriveNextAction(makeState({ badge: 'IMPLEMENTATION_PAUSED' })).action).toBe(
      'resolve-implementation'
    )
  })

  it('does not offer to resume while implementation is switched off', () => {
    const next = deriveNextAction(
      makeState({
        badge: 'IMPLEMENTATION_PAUSED',
        canImplement: false,
        implementation: makeImplementation({
          pause: { reason: 'stopped', message: 'Stopped.', evidencePaths: [] }
        })
      })
    )
    expect(next.action).toBe('resolve-implementation')
    expect(next.reason).toContain('switched off')
  })

  it('leads escalations to a plan revision and finished builds to merge instructions', () => {
    const invalidated = deriveNextAction(makeState({ badge: 'PLAN_INVALIDATED' }))
    expect(invalidated.action).toBe('revise-master')
    expect(invalidated.ctaLabel).toBe('Revise Master Plan')
    const ready = deriveNextAction(
      makeState({
        badge: 'READY_TO_MERGE',
        implementation: makeImplementation({ readyToMerge: true, branch: 'smartflows/01-test' })
      })
    )
    expect(ready.action).toBe('view-merge-instructions')
    expect(ready.reason).toContain('smartflows/01-test')
  })

  it('handles workflowIssue in deriveNextAction across closed, live, plan lease, conflict, and started implementation', () => {
    const issue = (canChange: boolean) => ({
      name: 'feature',
      reason: "Unknown workflow 'feature'.",
      validNames: ['plan-standard', 'plan-deep'],
      canChange
    })

    // Closed tasks silence the workflow issue and offer reopen-task
    expect(
      deriveNextAction(makeState({ badge: 'COMPLETED', workflowIssue: issue(true) })).action
    ).toBe('reopen-task')
    expect(
      deriveNextAction(makeState({ badge: 'CANCELLED', workflowIssue: issue(false) })).action
    ).toBe('reopen-task')

    // Open task without a live run offers change-workflow when canChange is true
    const changeable = deriveNextAction(
      makeState({ badge: 'NEW', workflowIssue: issue(true) })
    )
    expect(changeable.action).toBe('change-workflow')
    expect(changeable.tone).toBe('danger')
    expect(changeable.reason).toContain('feature')

    // Started implementation (canChange: false) offers restore-workflow
    const started = deriveNextAction(
      makeState({
        badge: 'IMPLEMENTATION_PAUSED',
        workflowIssue: issue(false),
        implementation: makeImplementation({ started: true })
      })
    )
    expect(started.action).toBe('restore-workflow')
    expect(started.tone).toBe('danger')

    // Without a live run, workflowIssue precedes CONFLICT
    const withConflict = deriveNextAction(
      makeState({
        badge: 'CONFLICT',
        workflowIssue: issue(true),
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'cand.md',
          detectedAt: 'now'
        }
      })
    )
    expect(withConflict.action).toBe('change-workflow')

    // Live runs silence the workflowIssue branch (including RUNNING, IMPLEMENTING, and only a plan lease)
    expect(
      deriveNextAction(
        makeState({
          badge: 'RUNNING',
          workflowIssue: issue(true),
          inFlightRuns: [{ runId: 'r1', command: 'propose' }]
        })
      ).action
    ).toBe('watch-live')

    expect(
      deriveNextAction(
        makeState({
          badge: 'IMPLEMENTING',
          workflowIssue: issue(false)
        })
      ).action
    ).toBe('watch-live')

    const onlyPlanLease = deriveNextAction(
      makeState({
        badge: 'WORKBENCH_READY',
        workflowIssue: issue(true),
        inFlightRuns: [{ runId: 'p1', command: 'plan' }]
      })
    )
    expect(onlyPlanLease.action).toBe('watch-live')
    expect(onlyPlanLease.title).toBe('Planning in progress')
  })

  it('derives needsAttention for badges, workflow issues, closed tasks, and live runs', () => {
    const issue = {
      name: 'feature',
      reason: "Unknown workflow 'feature'.",
      validNames: ['plan-standard'],
      canChange: true
    }

    expect(needsAttention(makeState({ badge: 'NEW' }))).toBe(false)
    expect(needsAttention(makeState({ badge: 'WORKBENCH_READY' }))).toBe(true)
    expect(needsAttention(makeState({ badge: 'CONFLICT' }))).toBe(true)
    expect(needsAttention(makeState({ badge: 'COMPLETED' }))).toBe(false)
    expect(needsAttention(makeState({ badge: 'CANCELLED' }))).toBe(false)

    // Workflow issue puts otherwise-quiet open tasks under attention
    expect(needsAttention(makeState({ badge: 'NEW', workflowIssue: issue }))).toBe(true)
    expect(needsAttention(makeState({ badge: 'APPROVED', workflowIssue: issue }))).toBe(true)
    expect(needsAttention(makeState({ badge: 'SPLIT_COMPLETE', workflowIssue: issue }))).toBe(true)

    // Closed tasks are never listed for a workflow issue
    expect(needsAttention(makeState({ badge: 'COMPLETED', workflowIssue: issue }))).toBe(false)
    expect(needsAttention(makeState({ badge: 'CANCELLED', workflowIssue: issue }))).toBe(false)

    // A task with a live run (including only a plan lease) is not listed because of the issue
    expect(needsAttention(makeState({ badge: 'RUNNING', workflowIssue: issue }))).toBe(false)
    expect(needsAttention(makeState({ badge: 'IMPLEMENTING', workflowIssue: issue }))).toBe(false)
    expect(
      needsAttention(
        makeState({
          badge: 'NEW',
          workflowIssue: issue,
          inFlightRuns: [{ runId: 'p1', command: 'plan' }]
        })
      )
    ).toBe(false)
    expect(
      needsAttention(
        makeState({
          badge: 'NEW',
          workflowIssue: issue,
          inFlightRuns: [{ runId: 'r1', command: 'propose' }]
        })
      )
    ).toBe(false)
  })

  it('does not count the plan lease as an agent run in next-action counts', () => {
    expect(countActiveAgentRuns([])).toBe(0)
    expect(countActiveAgentRuns([{ runId: 'p1', command: 'plan' }])).toBe(0)
    expect(
      countActiveAgentRuns([
        { runId: 'p1', command: 'plan' },
        { runId: 'r1', command: 'propose' }
      ])
    ).toBe(1)
    expect(
      countActiveAgentRuns([
        { runId: 'p1', command: 'plan' },
        { runId: 'r1', command: 'propose' },
        { runId: 'r2', command: 'propose' }
      ])
    ).toBe(2)

    const withPlanAndOneAgent = deriveNextAction(
      makeState({
        badge: 'RUNNING',
        inFlightRuns: [
          { runId: 'p1', command: 'plan' },
          { runId: 'r1', command: 'propose' }
        ]
      })
    )
    expect(withPlanAndOneAgent.action).toBe('watch-live')
    expect(withPlanAndOneAgent.title).toBe('1 agent run in progress')

    const withOnlyPlanLease = deriveNextAction(
      makeState({
        badge: 'RUNNING',
        inFlightRuns: [{ runId: 'p1', command: 'plan' }]
      })
    )
    expect(withOnlyPlanLease.action).toBe('watch-live')
    expect(withOnlyPlanLease.title).toBe('Planning in progress')

    // Conflict secondary chip ignores the plan lease
    const conflictWithOnlyPlan = deriveNextAction(
      makeState({
        badge: 'CONFLICT',
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'cand.md',
          detectedAt: 'now'
        },
        inFlightRuns: [{ runId: 'p1', command: 'plan' }]
      })
    )
    expect(conflictWithOnlyPlan.secondaryChips.some((c) => c.id === 'in-flight')).toBe(false)

    const conflictWithPlanAndAgent = deriveNextAction(
      makeState({
        badge: 'CONFLICT',
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'cand.md',
          detectedAt: 'now'
        },
        inFlightRuns: [
          { runId: 'p1', command: 'plan' },
          { runId: 'r1', command: 'propose' }
        ]
      })
    )
    expect(conflictWithPlanAndAgent.secondaryChips.find((c) => c.id === 'in-flight')?.label).toBe(
      '1 run(s) active'
    )
  })
})
