import type { EvaluatedTaskStateDto } from '../api'

export type ChecklistFixTarget =
  | { kind: 'conflict' }
  | { kind: 'edit-master' }
  | { kind: 'findings' }
  | { kind: 'revise-master' }
  | { kind: 'ack-stale-brief' }

export interface ApprovalChecklistItem {
  id: string
  label: string
  passed: boolean
  detail: string
  fixLabel?: string
  fixTarget?: ChecklistFixTarget
}

export interface ApprovalChecklistSummary {
  conflictClear: boolean
  headingsOk: boolean
  findingsLedgerOk: boolean
  passesOk: boolean
  staleAckNeeded: boolean
  canApprove: boolean
  items: ApprovalChecklistItem[]
}

export function buildApprovalChecklist(
  state: EvaluatedTaskStateDto,
  staleBriefAcknowledged: boolean
): ApprovalChecklistSummary {
  const items: ApprovalChecklistItem[] = []

  // 1. Conflict check
  const conflictClear = !state.conflict
  items.push({
    id: 'conflict',
    label: 'No active edit conflict',
    passed: conflictClear,
    detail: conflictClear
      ? 'Master plan has no unresolved CAS conflict.'
      : `Unresolved CAS conflict on ${state.conflict?.target ?? '02-master-plan.md'}. Resolve before approving.`,
    ...(!conflictClear
      ? { fixLabel: 'Resolve conflict', fixTarget: { kind: 'conflict' as const } }
      : {})
  })

  // 2. Required headings check
  const headingsCheck = state.masterPlanState.headingsCheck
  const headingsOk = Boolean(state.masterPlanState.exists && headingsCheck?.ok)
  const missingHeadings = headingsCheck?.missingHeadings ?? []
  items.push({
    id: 'headings',
    label: 'All 7 required plan headings present',
    passed: headingsOk,
    detail: !state.masterPlanState.exists
      ? 'Master plan has not been synthesized yet.'
      : headingsOk
        ? 'Every required section heading is present.'
        : `Missing heading(s): ${missingHeadings.join(', ')}.`,
    ...(!headingsOk
      ? {
          fixLabel: state.masterPlanState.exists ? 'Edit master plan' : 'Synthesize master',
          fixTarget: state.masterPlanState.exists
            ? ({ kind: 'edit-master' } as const)
            : ({ kind: 'revise-master' } as const)
        }
      : {})
  })

  // 3. Findings ledger check
  const findingsLedgerCheck = state.masterPlanState.findingsLedgerCheck
  const findingsLedgerOk = Boolean(state.masterPlanState.exists && findingsLedgerCheck?.ok)
  const violationCount = findingsLedgerCheck?.violations?.length ?? 0
  const openCount = Math.max(
    0,
    (findingsLedgerCheck?.totalRequired ?? 0) - (findingsLedgerCheck?.resolvedCount ?? 0)
  )
  items.push({
    id: 'findings-ledger',
    label: '100% findings ledger verified',
    passed: findingsLedgerOk,
    detail: findingsLedgerOk
      ? `${findingsLedgerCheck?.resolvedCount ?? 0}/${findingsLedgerCheck?.totalRequired ?? 0} required findings accounted for with 0 violations.`
      : openCount > 0
        ? `${openCount} required finding(s) still open (${violationCount} findings ledger violation(s)).`
        : `${violationCount || 1} findings ledger verification violation(s) must be resolved.`,
    ...(!findingsLedgerOk
      ? { fixLabel: 'Inspect findings', fixTarget: { kind: 'findings' as const } }
      : {})
  })

  // 4. Review passes check (per pass)
  const passes = state.masterPlanState.passStatuses
  const passesOk =
    state.masterPlanState.allPassesVerifiedOnLatestAgentRevision ||
    state.masterPlanState.humanEditedOnDisk

  if (passes.length === 0) {
    items.push({
      id: 'passes',
      label: 'Review passes verified',
      passed: state.masterPlanState.exists,
      detail: state.masterPlanState.exists
        ? 'No additional master review passes configured.'
        : 'Synthesize a master plan first.'
    })
  } else {
    for (const p of passes) {
      const passPassed = p.verified || state.masterPlanState.humanEditedOnDisk
      items.push({
        id: `pass:${p.passId}`,
        label: `Pass "${p.passId}" (${p.rubric})`,
        passed: passPassed,
        detail: p.verified
          ? `Verified via ${p.verifiedVia === 'exact_sha' ? 'exact SHA match' : 'pass provenance'}.`
          : state.masterPlanState.humanEditedOnDisk
            ? 'Direct human edit on top of master plan (approve against diff).'
            : 'Pass has not approved the latest master revision yet.',
        ...(!passPassed
          ? { fixLabel: 'Run review passes', fixTarget: { kind: 'revise-master' as const } }
          : {})
      })
    }
  }

  // 5. Stale brief check
  const staleAckNeeded = state.requiresStaleBriefAckForApprove
  if (staleAckNeeded) {
    items.push({
      id: 'stale-brief',
      label: 'Task brief staleness acknowledged',
      passed: staleBriefAcknowledged,
      detail: staleBriefAcknowledged
        ? `Acknowledged changes to 00-task-brief.md affecting ${state.staleArtifactIds.join(', ')}.`
        : `00-task-brief.md changed after ${state.staleArtifactIds.join(', ')}. Acknowledge below or re-synthesize.`,
      ...(!staleBriefAcknowledged
        ? { fixLabel: 'Acknowledge stale brief', fixTarget: { kind: 'ack-stale-brief' as const } }
        : {})
    })
  }

  const canApprove =
    Boolean(state.canApproveDirectly) && (!staleAckNeeded || staleBriefAcknowledged)

  return {
    conflictClear,
    headingsOk,
    findingsLedgerOk,
    passesOk,
    staleAckNeeded,
    canApprove,
    items
  }
}
