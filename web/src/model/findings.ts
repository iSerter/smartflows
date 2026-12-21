import type { SemanticTone } from './taskPresentation'

export type FindingResolutionFilter =
  | 'all'
  | 'open'
  | 'adopted'
  | 'rejected'
  | 'superseded_by_human_note'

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
}

export interface FindingsSummary {
  total: number
  openCount: number
  adoptedCount: number
  rejectedCount: number
  supersededCount: number
  resolvedPercent: number
}

export function resolutionToTone(resolution: string): SemanticTone {
  switch (resolution) {
    case 'adopted':
    case 'fixed':
      return 'success'
    case 'superseded_by_human_note':
      return 'human'
    case 'rejected':
    case 'rejected_false_positive':
      return 'neutral'
    default:
      return 'attention'
  }
}

export function buildCombinedFindings(params: {
  activeRequiredFindings: Array<{
    id: string
    sourceId: string
    kind: string
    severity?: string
    title: string
  }>
  ledgerEntries: Array<{
    findingId: string
    sourceId: string
    kind: string
    title: string
    resolution: string
    targetHeading?: string
    summaryOfChange?: string
    rationale?: string
    noteId?: string
  }>
}): CombinedFindingItem[] {
  const { activeRequiredFindings, ledgerEntries } = params
  const ledgerById = new Map(ledgerEntries.map((e) => [e.findingId, e]))
  const requiredIds = new Set(activeRequiredFindings.map((rf) => rf.id))

  const fromRequired: CombinedFindingItem[] = activeRequiredFindings.map((rf) => {
    const entry = ledgerById.get(rf.id) ?? null
    const resolution = entry?.resolution ?? 'open'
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
      noteId: entry?.noteId
    }
  })

  const carried: CombinedFindingItem[] = ledgerEntries
    .filter((e) => !requiredIds.has(e.findingId))
    .map((e) => ({
      id: e.findingId,
      sourceId: e.sourceId,
      kind: e.kind,
      severity: 'CARRIED',
      title: e.title,
      resolution: e.resolution,
      resolutionTone: resolutionToTone(e.resolution),
      targetHeading: e.targetHeading,
      summary: e.summaryOfChange || e.rationale,
      noteId: e.noteId
    }))

  return [...fromRequired, ...carried]
}

export function filterFindings(
  items: CombinedFindingItem[],
  filterRes: FindingResolutionFilter,
  searchQuery: string
): CombinedFindingItem[] {
  const needle = searchQuery.trim().toLowerCase()
  return items.filter((item) => {
    if (filterRes !== 'all' && item.resolution !== filterRes) return false
    if (needle) {
      const hay = `${item.id} ${item.sourceId} ${item.title} ${item.targetHeading ?? ''} ${item.summary ?? ''}`.toLowerCase()
      if (!hay.includes(needle)) return false
    }
    return true
  })
}

export function summarizeFindings(items: CombinedFindingItem[]): FindingsSummary {
  let openCount = 0
  let adoptedCount = 0
  let rejectedCount = 0
  let supersededCount = 0

  for (const item of items) {
    if (item.resolution === 'open') openCount++
    else if (item.resolution === 'adopted' || item.resolution === 'fixed') adoptedCount++
    else if (item.resolution === 'superseded_by_human_note') supersededCount++
    else rejectedCount++
  }

  const total = items.length
  const resolved = total - openCount
  const resolvedPercent = total === 0 ? 100 : Math.round((resolved / total) * 100)

  return {
    total,
    openCount,
    adoptedCount,
    rejectedCount,
    supersededCount,
    resolvedPercent
  }
}
