import { describe, expect, it } from 'vitest'
import type { EvaluatedTaskStateDto } from '../api'
import { buildApprovalChecklist } from './approvalChecklist'

function baseState(overrides: Partial<EvaluatedTaskStateDto> = {}): EvaluatedTaskStateDto {
  return {
    slug: '01-t',
    badge: 'MASTER_NEEDS_REVISION',
    currentBriefSha256: 'abc',
    briefChangedSinceManifest: false,
    staleArtifactIds: [],
    hasStaleArtifacts: false,
    activeProposalCount: 2,
    inactiveProposalCount: 0,
    proposalReviewCount: 2,
    unansweredClarificationsCount: 0,
    inFlightRuns: [],
    conflict: null,
    masterPlanState: {
      exists: true,
      diskSha256: 'sha1',
      manifestSha256: 'sha1',
      humanEditedOnDisk: false,
      lastVerifiedSha256: null,
      diffSinceLastVerified: '',
      headingsCheck: { ok: false, missingHeadings: ['Verification Strategy'], parsedHeadings: [] },
      findingsLedgerCheck: { ok: false, totalRequired: 4, resolvedCount: 2, violations: ['F1 missing'] },
      passStatuses: [
        { passId: 'sufficiency', rubric: 'builtin:plan-sufficiency', verified: false, verifiedVia: 'unverified' }
      ],
      allPassesVerifiedOnLatestAgentRevision: false
    },
    activeRequiredFindings: [],
    canApproveDirectly: false,
    requiresStaleBriefAckForApprove: false,
    canSplit: false,
    ...overrides
  }
}

describe('buildApprovalChecklist', () => {
  it('explains every unmet condition with a reason and fix target', () => {
    const res = buildApprovalChecklist(
      baseState({
        conflict: {
          target: '02-master-plan.md',
          expectedSha256: 'a',
          humanSha256: 'b',
          candidatePath: 'c.md',
          detectedAt: 'now'
        },
        requiresStaleBriefAckForApprove: true,
        staleArtifactIds: ['P01']
      }),
      false
    )
    expect(res.canApprove).toBe(false)
    expect(res.conflictClear).toBe(false)
    expect(res.headingsOk).toBe(false)
    expect(res.findingsLedgerOk).toBe(false)
    expect(res.passesOk).toBe(false)
    expect(res.staleAckNeeded).toBe(true)

    for (const item of res.items.filter((i) => !i.passed)) {
      expect(item.detail.length).toBeGreaterThan(5)
      expect(item.fixTarget).toBeDefined()
    }
  })

  it('allows approval when all checks pass and stale brief is acknowledged', () => {
    const res = buildApprovalChecklist(
      baseState({
        badge: 'MASTER_VERIFIED',
        canApproveDirectly: true,
        requiresStaleBriefAckForApprove: true,
        staleArtifactIds: ['P01'],
        masterPlanState: {
          exists: true,
          diskSha256: 'sha1',
          manifestSha256: 'sha1',
          humanEditedOnDisk: false,
          lastVerifiedSha256: 'sha1',
          diffSinceLastVerified: '',
          headingsCheck: { ok: true, missingHeadings: [], parsedHeadings: [] },
          findingsLedgerCheck: { ok: true, totalRequired: 4, resolvedCount: 4, violations: [] },
          passStatuses: [
            { passId: 'sufficiency', rubric: 'builtin:plan-sufficiency', verified: true, verifiedVia: 'exact_sha' }
          ],
          allPassesVerifiedOnLatestAgentRevision: true
        }
      }),
      true
    )
    expect(res.canApprove).toBe(true)
    expect(res.items.every((i) => i.passed)).toBe(true)
  })
})
