import type { FullTaskDetail } from '../api'

export type DocGroupId = 'core' | 'plans' | 'archived' | 'reviews' | 'history' | 'conflict' | 'subtasks'

export interface DocCatalogItem {
  key: string
  group: DocGroupId
  shortLabel: string
  label: string
  subtitle?: string
  content: string
  editableKind?: 'brief' | 'master'
  proposalId?: string
  proposalStatus?: 'active' | 'inactive'
  agentId?: string
  family?: string
  blindnessViolated?: boolean
  targetId?: string
  approved?: boolean
  revision?: number
  isDag?: boolean
}

export interface QuickComparePreset {
  id: string
  label: string
  leftKey: string
  rightKey: string
  preferredMode: 'compare' | 'diff'
}

export interface DocCatalog {
  items: DocCatalogItem[]
  byKey: Map<string, DocCatalogItem>
  coreTabs: DocCatalogItem[]
  activePlans: DocCatalogItem[]
  archivedPlans: DocCatalogItem[]
  reviewsByTarget: Array<{ target: string; items: DocCatalogItem[] }>
  historyItems: DocCatalogItem[]
  conflictItem: DocCatalogItem | null
  subtaskItems: DocCatalogItem[]
  defaultPrimaryKey: string
  defaultSecondaryKey: string
  quickCompares: QuickComparePreset[]
}

/** Document key of a subtask's spec file, or null when it was not rendered. */
export function findSubtaskSpecKey(subtaskPaths: string[], subtaskId: string): string | null {
  const match = subtaskPaths.find((p) => p.startsWith(`subtasks/${subtaskId}-`))
  return match ? `subtask:${match}` : null
}

export function buildDocCatalog(detail: FullTaskDetail): DocCatalog {
  const items: DocCatalogItem[] = []
  const coreTabs: DocCatalogItem[] = []

  // Core tabs: Master Plan, Summary, Brief, Subtask DAG (when present)
  if (detail.documents.masterPlanMarkdown !== null) {
    const rev = detail.manifest.masterPlan?.revision ?? 1
    const masterItem: DocCatalogItem = {
      key: 'master',
      group: 'core',
      shortLabel: `Master Plan`,
      label: `Master Plan (v${rev})`,
      subtitle: `02-master-plan.md`,
      content: detail.documents.masterPlanMarkdown,
      editableKind: 'master',
      revision: rev
    }
    items.push(masterItem)
    coreTabs.push(masterItem)
  }

  if (detail.documents.decisionSummaryMarkdown) {
    const summaryItem: DocCatalogItem = {
      key: 'summary',
      group: 'core',
      shortLabel: 'Summary',
      label: 'Decision Summary',
      subtitle: '02-decision-summary.md',
      content: detail.documents.decisionSummaryMarkdown
    }
    items.push(summaryItem)
    coreTabs.push(summaryItem)
  }

  const briefItem: DocCatalogItem = {
    key: 'brief',
    group: 'core',
    shortLabel: 'Brief',
    label: 'Task Brief',
    subtitle: '00-task-brief.md',
    content: detail.documents.briefMarkdown,
    editableKind: 'brief'
  }
  items.push(briefItem)
  coreTabs.push(briefItem)

  if (detail.records.taskGraph) {
    const dagItem: DocCatalogItem = {
      key: 'dag',
      group: 'core',
      shortLabel: detail.state.implementation ? 'Wave Board' : 'Subtask DAG',
      label: detail.state.implementation ? 'Wave Board' : 'Subtask DAG',
      subtitle: `${detail.records.taskGraph.subtasks?.length ?? 0} subtasks`,
      content: '',
      isDag: true
    }
    items.push(dagItem)
    coreTabs.push(dagItem)
  }

  if (detail.documents.findingsLedgerMarkdown) {
    items.push({
      key: 'findings-ledger',
      group: 'core',
      shortLabel: 'Findings Ledger',
      label: 'Findings Ledger',
      subtitle: '02-findings-ledger.md',
      content: detail.documents.findingsLedgerMarkdown
    })
  }

  // Plans (active & archived subgroups)
  const activePlans: DocCatalogItem[] = []
  const archivedPlans: DocCatalogItem[] = []
  for (const s of detail.documents.proposals) {
    const isArchived = s.status === 'inactive'
    const item: DocCatalogItem = {
      key: `prop:${s.id}`,
      group: isArchived ? 'archived' : 'plans',
      shortLabel: s.id,
      label: `${s.id} · ${s.agentId}`,
      subtitle: s.path,
      content: s.markdown,
      proposalId: s.id,
      proposalStatus: s.status,
      agentId: s.agentId,
      family: s.family,
      blindnessViolated: Boolean(s.blindnessViolated)
    }
    items.push(item)
    if (isArchived) archivedPlans.push(item)
    else activePlans.push(item)
  }

  // Reviews grouped by target
  const reviewMap = new Map<string, DocCatalogItem[]>()
  const pushReview = (target: string, item: DocCatalogItem) => {
    items.push(item)
    const list = reviewMap.get(target) ?? []
    list.push(item)
    reviewMap.set(target, list)
  }

  for (const mr of detail.documents.masterReviews) {
    pushReview('Master Plan', {
      key: `mrev:${mr.id}`,
      group: 'reviews',
      shortLabel: mr.id,
      label: `${mr.id} · ${mr.passId ?? mr.rubric}`,
      subtitle: `${mr.reviewerAgentId} · ${mr.approved ? 'Approved' : 'Changes requested'}`,
      content: mr.markdown,
      agentId: mr.reviewerAgentId,
      family: mr.family,
      targetId: 'master',
      approved: mr.approved
    })
  }

  for (const sr of detail.documents.proposalReviews) {
    pushReview(sr.targetProposalId, {
      key: `prev:${sr.id}`,
      group: 'reviews',
      shortLabel: sr.id,
      label: `${sr.id} · Review of ${sr.targetProposalId}`,
      subtitle: `${sr.reviewerAgentId} · ${sr.rubric}`,
      content: sr.markdown,
      agentId: sr.reviewerAgentId,
      family: sr.family,
      targetId: sr.targetProposalId
    })
  }

  const reviewsByTarget = [...reviewMap.entries()].map(([target, list]) => ({
    target,
    items: list
  }))

  // Master History (`master@vN`)
  const historyItems: DocCatalogItem[] = []
  for (const h of detail.documents.masterHistory) {
    const item: DocCatalogItem = {
      key: `master@v${h.revision}`,
      group: 'history',
      shortLabel: `v${h.revision}`,
      label: `Master v${h.revision} (${h.author})`,
      subtitle: h.agentId ?? h.author,
      content: h.markdown,
      revision: h.revision
    }
    items.push(item)
    historyItems.push(item)
  }

  // Conflict candidate
  let conflictItem: DocCatalogItem | null = null
  if (detail.documents.conflictCandidateMarkdown) {
    conflictItem = {
      key: 'candidate',
      group: 'conflict',
      shortLabel: 'Candidate',
      label: 'Conflict Candidate',
      subtitle: detail.manifest.conflict?.candidatePath ?? 'Staged candidate',
      content: detail.documents.conflictCandidateMarkdown
    }
    items.push(conflictItem)
  }

  // Subtask specs
  const subtaskItems: DocCatalogItem[] = []
  for (const st of detail.documents.subtasks) {
    const base = st.path.split('/').pop() ?? st.path
    const item: DocCatalogItem = {
      key: `subtask:${st.path}`,
      group: 'subtasks',
      shortLabel: base.replace(/\.md$/i, ''),
      label: base,
      subtitle: st.path,
      content: st.markdown
    }
    items.push(item)
    subtaskItems.push(item)
  }

  const byKey = new Map(items.map((i) => [i.key, i]))

  // Default primary and secondary selections
  const defaultPrimaryKey =
    (byKey.has('master') && 'master') ||
    activePlans[0]?.key ||
    'brief'

  const defaultSecondaryKey =
    (byKey.has('summary') && 'summary') ||
    activePlans[1]?.key ||
    (defaultPrimaryKey !== 'brief' ? 'brief' : items[1]?.key ?? defaultPrimaryKey)

  // Quick-compare presets
  const quickCompares: QuickComparePreset[] = []

  if (conflictItem && byKey.has('master')) {
    quickCompares.push({
      id: 'master-vs-candidate',
      label: 'Master vs Candidate',
      leftKey: 'master',
      rightKey: 'candidate',
      preferredMode: 'diff'
    })
  }

  if (activePlans.length >= 2) {
    quickCompares.push({
      id: 'p01-vs-p02',
      label: `${activePlans[0]!.shortLabel} vs ${activePlans[1]!.shortLabel}`,
      leftKey: activePlans[0]!.key,
      rightKey: activePlans[1]!.key,
      preferredMode: 'compare'
    })
  }

  if (byKey.has('master') && byKey.has('summary')) {
    quickCompares.push({
      id: 'master-vs-summary',
      label: 'Master vs Summary',
      leftKey: 'master',
      rightKey: 'summary',
      preferredMode: 'compare'
    })
  }

  const lastVerifiedSha = detail.state.masterPlanState.lastVerifiedSha256
  if (lastVerifiedSha && byKey.has('master')) {
    const verifiedHist = detail.documents.masterHistory.find(
      (h) => h.sha256 === lastVerifiedSha
    )
    if (verifiedHist && detail.state.masterPlanState.diskSha256 !== lastVerifiedSha) {
      const histKey = `master@v${verifiedHist.revision}`
      if (byKey.has(histKey)) {
        quickCompares.push({
          id: 'current-vs-verified',
          label: 'Current vs Last verified',
          leftKey: histKey,
          rightKey: 'master',
          preferredMode: 'diff'
        })
      }
    }
  }

  if (historyItems.length >= 2) {
    const latest = historyItems[historyItems.length - 1]!
    const prev = historyItems[historyItems.length - 2]!
    quickCompares.push({
      id: 'latest-vs-prev',
      label: `v${latest.revision} vs v${prev.revision}`,
      leftKey: prev.key,
      rightKey: latest.key,
      preferredMode: 'diff'
    })
  }

  return {
    items,
    byKey,
    coreTabs,
    activePlans,
    archivedPlans,
    reviewsByTarget,
    historyItems,
    conflictItem,
    subtaskItems,
    defaultPrimaryKey,
    defaultSecondaryKey,
    quickCompares
  }
}
