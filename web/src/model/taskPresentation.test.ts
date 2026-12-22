import { describe, expect, it } from 'vitest'
import type { TaskLifecycleBadge } from '../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../api'
import {
  TASK_BADGE_PRESENTATION,
  deriveLifecycleStages,
  deriveNextAction,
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
    activeSuggestionCount: 0,
    inactiveSuggestionCount: 0,
    suggestionReviewCount: 0,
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
      ledgerCheck: null,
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

  it('handles master/no-master, APPROVED canSplit, and stale-brief chip overlay', () => {
    const noMaster = deriveNextAction(makeState({ badge: 'WORKBENCH_READY', activeSuggestionCount: 2 }))
    expect(noMaster.action).toBe('synthesize-master')

    const verifiedWithStale = deriveNextAction(
      makeState({
        badge: 'MASTER_VERIFIED',
        staleArtifactIds: ['S01'],
        requiresStaleBriefAckForApprove: true
      })
    )
    expect(verifiedWithStale.action).toBe('approve-and-split')
    expect(verifiedWithStale.secondaryChips.some((c) => c.id === 'stale-brief')).toBe(true)

    const approvedCanSplit = deriveNextAction(makeState({ badge: 'APPROVED', canSplit: true }))
    expect(approvedCanSplit.action).toBe('split-into-tasks')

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
})
