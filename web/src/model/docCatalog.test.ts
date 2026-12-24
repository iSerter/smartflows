import { describe, expect, it } from 'vitest'
import type { FullTaskDetail } from '../api'
import { buildDocCatalog, findSubtaskSpecKey } from './docCatalog'

function makeDetail(): FullTaskDetail {
  return {
    projectId: 'p1',
    config: {},
    manifest: {
      slug: '02-demo',
      masterPlan: { revision: 2 },
      conflict: { candidatePath: '.smartflows/staging/cand.md' }
    },
    state: {
      slug: '02-demo',
      badge: 'CONFLICT',
      currentBriefSha256: 'b1',
      briefChangedSinceManifest: false,
      staleArtifactIds: [],
      hasStaleArtifacts: false,
      activeProposalCount: 2,
      inactiveProposalCount: 1,
      proposalReviewCount: 1,
      unansweredClarificationsCount: 0,
      inFlightRuns: [],
      conflict: {
        target: '02-master-plan.md',
        expectedSha256: 'e',
        humanSha256: 'h',
        candidatePath: '.smartflows/staging/cand.md',
        detectedAt: 'now'
      },
      masterPlanState: {
        exists: true,
        diskSha256: 'sha2',
        manifestSha256: 'sha2',
        humanEditedOnDisk: true,
        lastVerifiedSha256: 'sha1',
        diffSinceLastVerified: '',
        headingsCheck: null,
        findingsLedgerCheck: null,
        passStatuses: [],
        allPassesVerifiedOnLatestAgentRevision: false
      },
      activeRequiredFindings: [],
      canApproveDirectly: false,
      requiresStaleBriefAckForApprove: false,
      canSplit: false
    },
    documents: {
      briefMarkdown: '# Brief',
      masterPlanMarkdown: '# Master v2',
      decisionSummaryMarkdown: '# Summary',
      findingsLedgerMarkdown: '# Findings Ledger',
      conflictCandidateMarkdown: '# Candidate',
      proposals: [
        { id: 'P01', path: '01-p01.md', agentId: 'claude-opus', family: 'anthropic', status: 'active', markdown: 's1' },
        { id: 'P02', path: '01-p02.md', agentId: 'agy-gemini', family: 'google', status: 'active', markdown: 's2', blindnessViolated: true },
        { id: 'P03', path: '01-p03.md', agentId: 'codex', family: 'openai', status: 'inactive', markdown: 's3' }
      ],
      proposalReviews: [
        { id: 'P01-R01', targetProposalId: 'P01', reviewerAgentId: 'agy-gemini', family: 'google', rubric: 'builtin:cross-review', markdown: 'r1', data: null }
      ],
      masterReviews: [
        { id: 'M-R01', passId: 'sufficiency', rubric: 'builtin:plan-sufficiency', reviewerAgentId: 'agy-gemini', family: 'google', approved: true, markdown: 'mr1', data: null }
      ],
      masterHistory: [
        { revision: 1, sha256: 'sha1', author: 'agent', agentId: 'claude-opus', markdown: '# Master v1' },
        { revision: 2, sha256: 'sha2', author: 'human', markdown: '# Master v2' }
      ],
      subtasks: [{ path: 'subtasks/T01-shared.md', markdown: '# T01' }]
    },
    activity: { token: 'a1', operations: [] },
    records: {
      findingsLedger: null,
      decisions: null,
      notes: null,
      clarifications: null,
      context: null,
      taskGraph: { subtasks: [{ id: 'T01', wave: 0 }] }
    }
  }
}

describe('buildDocCatalog', () => {
  it('organizes core tabs, active/archived plans, master history, candidate, and quick-compare presets', () => {
    const cat = buildDocCatalog(makeDetail())
    expect(cat.coreTabs.map((t) => t.key)).toEqual(['master', 'summary', 'brief', 'dag'])
    expect(cat.activePlans.map((p) => p.key)).toEqual(['prop:P01', 'prop:P02'])
    expect(cat.archivedPlans.map((p) => p.key)).toEqual(['prop:P03'])
    expect(cat.historyItems.map((h) => h.key)).toEqual(['master@v1', 'master@v2'])
    expect(cat.conflictItem?.key).toBe('candidate')
    expect(cat.defaultPrimaryKey).toBe('master')
    expect(cat.defaultSecondaryKey).toBe('summary')

    const presetIds = cat.quickCompares.map((q) => q.id)
    expect(presetIds).toContain('master-vs-candidate')
    expect(presetIds).toContain('p01-vs-p02')
    expect(presetIds).toContain('master-vs-summary')
    expect(presetIds).toContain('current-vs-verified')
    expect(presetIds).toContain('latest-vs-prev')
  })

  it('calls the task view a Wave Board once the task can be built', () => {
    const detail = makeDetail()
    const label = () => buildDocCatalog(detail).byKey.get('dag')!.label
    expect(label()).toBe('Subtask DAG')
    detail.state.implementation = {} as NonNullable<typeof detail.state.implementation>
    expect(label()).toBe('Wave Board')
  })
})

describe('findSubtaskSpecKey', () => {
  const paths = ['subtasks/T01-api-routes.md', 'subtasks/T02-api.md', 'subtasks/T100-api.md']

  it('matches the exact ID, whatever the slugs look like', () => {
    expect(findSubtaskSpecKey(paths, 'T02')).toBe('subtask:subtasks/T02-api.md')
    expect(findSubtaskSpecKey(paths, 'T01')).toBe('subtask:subtasks/T01-api-routes.md')
    expect(findSubtaskSpecKey(paths, 'T100')).toBe('subtask:subtasks/T100-api.md')
  })

  it('returns null for a subtask without a file', () => {
    expect(findSubtaskSpecKey(paths, 'T10')).toBeNull()
    expect(findSubtaskSpecKey([], 'T01')).toBeNull()
  })
})
