import type { ImplementationDetailDto } from '../api'
import type { SemanticTone } from './taskPresentation'

export type FindingResolutionFilter =
  | 'all'
  | 'open'
  | 'adopted'
  | 'rejected'
  | 'superseded_by_human_note'
  | 'plan_invalidated'

export type FindingBucket = Exclude<FindingResolutionFilter, 'all'>

export interface FindingAnchorInput {
  kind?: string
  file?: string
  startLine?: number
  endLine?: number
}

export interface CodeAnchor {
  file: string
  startLine?: number
  endLine?: number
  /** `file`, `file:12` or `file:12-20`. */
  label: string
}

export interface CombinedFindingItem {
  id: string
  sourceId: string
  kind: string
  severity: string
  title: string
  resolution: string
  resolutionTone: SemanticTone
  targetHeading?: string
  summary?: string
  noteId?: string
  codeAnchor?: CodeAnchor
  /** Subtask or wave that a code finding belongs to. */
  scopeId?: string
  /** The reviewer named a file or line that the code does not have. */
  anchorUnresolved?: boolean
}

export interface FindingsSummary {
  total: number
  openCount: number
  adoptedCount: number
  rejectedCount: number
  supersededCount: number
  planInvalidatedCount: number
  resolvedPercent: number
}

export function resolutionToTone(resolution: string): SemanticTone {
  switch (findingBucket(resolution)) {
    case 'adopted':
      return 'success'
    case 'superseded_by_human_note':
      return 'human'
    case 'rejected':
      return 'neutral'
    case 'plan_invalidated':
      return 'danger'
    case 'open':
      return 'attention'
  }
}

/** Unknown resolutions count as open, so a new value can never hide a finding. */
export function findingBucket(resolution: string): FindingBucket {
  switch (resolution) {
    case 'adopted':
    case 'fixed':
      return 'adopted'
    case 'rejected':
    case 'rejected_false_positive':
      return 'rejected'
    case 'superseded_by_human_note':
      return 'superseded_by_human_note'
    case 'plan_invalidated':
      return 'plan_invalidated'
    default:
      return 'open'
  }
}

export function toCodeAnchor(anchor: FindingAnchorInput | null | undefined): CodeAnchor | undefined {
  if (!anchor?.file) return undefined
  const { file, startLine, endLine } = anchor
  const range = endLine && startLine && endLine > startLine ? `${startLine}-${endLine}` : startLine
  return {
    file,
    ...(startLine ? { startLine } : {}),
    ...(endLine ? { endLine } : {}),
    label: range ? `${file}:${range}` : file
  }
}

export function buildCombinedFindings(params: {
  activeRequiredFindings: Array<{
    id: string
    sourceId: string
    kind: string
    severity?: string
    title: string
    anchor?: FindingAnchorInput
  }>
  findingsLedgerEntries: Array<{
    findingId: string
    sourceId: string
    kind: string
    title: string
    severity?: string
    resolution: string
    targetHeading?: string
    summaryOfChange?: string
    rationale?: string
    noteId?: string
    anchor?: FindingAnchorInput
    citedFile?: string
    citedTest?: string
  }>
}): CombinedFindingItem[] {
  const { activeRequiredFindings, findingsLedgerEntries } = params
  const entryAnchor = (e?: (typeof findingsLedgerEntries)[number] | null): CodeAnchor | undefined =>
    toCodeAnchor(e?.anchor) ?? toCodeAnchor({ file: e?.citedFile || e?.citedTest })
  const ledgerById = new Map(findingsLedgerEntries.map((e) => [e.findingId, e]))
  const requiredIds = new Set(activeRequiredFindings.map((rf) => rf.id))

  const fromRequired: CombinedFindingItem[] = activeRequiredFindings.map((rf) => {
    const entry = ledgerById.get(rf.id) ?? null
    const resolution = entry?.resolution ?? 'open'
    const codeAnchor = toCodeAnchor(rf.anchor) ?? entryAnchor(entry)
    return {
      id: rf.id,
      sourceId: rf.sourceId,
      kind: rf.kind,
      severity: rf.severity ?? 'MUST_ADOPT',
      title: rf.title,
      resolution,
      resolutionTone: resolutionToTone(resolution),
      targetHeading: entry?.targetHeading,
      summary: entry?.summaryOfChange || entry?.rationale,
      noteId: entry?.noteId,
      ...(codeAnchor ? { codeAnchor } : {})
    }
  })

  const carried: CombinedFindingItem[] = findingsLedgerEntries
    .filter((e) => !requiredIds.has(e.findingId))
    .map((e) => {
      const codeAnchor = entryAnchor(e)
      return {
        id: e.findingId,
        sourceId: e.sourceId,
        kind: e.kind,
        severity: e.severity ?? 'CARRIED',
        title: e.title,
        resolution: e.resolution,
        resolutionTone: resolutionToTone(e.resolution),
        targetHeading: e.targetHeading,
        summary: e.summaryOfChange || e.rationale,
        noteId: e.noteId,
        ...(codeAnchor ? { codeAnchor } : {})
      }
    })

  return [...fromRequired, ...carried]
}

/** Findings of the code reviews, open ones first. Their IDs already name the scope. */
export function buildCodeFindings(
  detail: Pick<
    ImplementationDetailDto,
    'openFindings' | 'findingsLedgerEntries' | 'unresolvedAnchorFindingIds'
  >
): CombinedFindingItem[] {
  const unresolved = new Set(detail.unresolvedAnchorFindingIds)
  const open: CombinedFindingItem[] = detail.openFindings.map((f) => {
    const codeAnchor = toCodeAnchor(f.anchor)
    return {
      id: f.id,
      sourceId: f.sourceId,
      kind: 'code',
      severity: f.severity,
      title: f.title,
      resolution: 'open',
      resolutionTone: resolutionToTone('open'),
      summary: [f.evidence, f.suggestedFix && `Suggested fix: ${f.suggestedFix}`].filter(Boolean).join('\n\n'),
      ...(codeAnchor ? { codeAnchor } : {})
    }
  })
  const openIds = new Set(open.map((f) => f.id))
  const answered = buildCombinedFindings({
    activeRequiredFindings: [],
    findingsLedgerEntries: detail.findingsLedgerEntries.filter((e) => !openIds.has(e.findingId))
  })
  const scopes = new Map([
    ...detail.findingsLedgerEntries.map((e) => [e.findingId, e.scopeId] as const),
    ...detail.openFindings.map((f) => [f.id, f.scopeId] as const)
  ])
  return [...open, ...answered].map((item) => ({
    ...item,
    ...(scopes.get(item.id) ? { scopeId: scopes.get(item.id) } : {}),
    ...(unresolved.has(item.id) ? { anchorUnresolved: true } : {})
  }))
}

export function filterFindings(
  items: CombinedFindingItem[],
  filterRes: FindingResolutionFilter,
  searchQuery: string
): CombinedFindingItem[] {
  const needle = searchQuery.trim().toLowerCase()
  return items.filter((item) => {
    if (filterRes !== 'all' && findingBucket(item.resolution) !== filterRes) return false
    if (needle) {
      const hay = `${item.id} ${item.scopeId ?? ''} ${item.sourceId} ${item.title} ${item.targetHeading ?? ''} ${item.codeAnchor?.label ?? ''} ${item.summary ?? ''}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
}

export function summarizeFindings(items: CombinedFindingItem[]): FindingsSummary {
  const counts: Record<FindingBucket, number> = {
    open: 0,
    adopted: 0,
    rejected: 0,
    superseded_by_human_note: 0,
    plan_invalidated: 0
  }
  for (const item of items) counts[findingBucket(item.resolution)]++

  const total = items.length
  const resolved = total - counts.open
  const resolvedPercent = total === 0 ? 100 : Math.round((resolved / total) * 100)

  return {
    total,
    openCount: counts.open,
    adoptedCount: counts.adopted,
    rejectedCount: counts.rejected,
    supersededCount: counts.superseded_by_human_note,
    planInvalidatedCount: counts.plan_invalidated,
    resolvedPercent
  }
}
