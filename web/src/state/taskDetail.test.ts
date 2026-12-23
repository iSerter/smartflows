import { describe, expect, it, vi } from 'vitest'
import type { FullTaskDetail } from '../api'
import { TaskDetailController, type TaskDetailSnapshot } from './taskDetail'

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function fakeDetail(slug: string): FullTaskDetail {
  return {
    projectId: 'p1',
    config: {},
    manifest: { slug },
    state: {
      slug,
      badge: 'NEW',
      currentBriefSha256: `sha-${slug}`,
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
      canSplit: false
    },
    documents: {
      briefMarkdown: `# ${slug}`,
      masterPlanMarkdown: null,
      decisionSummaryMarkdown: null,
      findingsLedgerMarkdown: null,
      conflictCandidateMarkdown: null,
      proposals: [],
      proposalReviews: [],
      masterReviews: [],
      masterHistory: [],
      splitTasks: []
    },
    records: {
      findingsLedger: null,
      decisions: null,
      notes: null,
      clarifications: null,
      context: null,
      taskGraph: null
    }
  }
}

describe('TaskDetailController race protection', () => {
  it('aborts superseded request on slug change and discards out-of-order response A resolving after B', async () => {
    const reqA = deferred<FullTaskDetail>()
    const reqB = deferred<FullTaskDetail>()
    const signals: AbortSignal[] = []

    const fetcher = vi.fn((slug: string, _pid: string, signal: AbortSignal) => {
      signals.push(signal)
      return slug === 'slug-a' ? reqA.promise : reqB.promise
    })

    let latest: TaskDetailSnapshot | null = null
    const ctrl = new TaskDetailController((s) => {
      latest = s
    }, fetcher)

    const pA = ctrl.load('p1', 'slug-a')
    expect(signals[0]!.aborted).toBe(false)

    // Switch to slug-b before slug-a resolves
    const pB = ctrl.load('p1', 'slug-b')
    expect(signals[0]!.aborted).toBe(true)
    expect(signals[1]!.aborted).toBe(false)

    // B resolves first
    reqB.resolve(fakeDetail('slug-b'))
    await pB
    expect(latest!.detail?.manifest.slug).toBe('slug-b')

    // A resolves late (even if fetcher ignored signal) -> MUST be discarded!
    reqA.resolve(fakeDetail('slug-a'))
    await pA
    expect(latest!.detail?.manifest.slug).toBe('slug-b')
  })
})
