import { describe, expect, it } from 'vitest'
import { buildCombinedFindings, filterFindings, summarizeFindings } from './findings'

describe('findings model', () => {
  const combined = buildCombinedFindings({
    activeRequiredFindings: [
      { id: 'S01-R01-F01', sourceId: 'S01-R01', kind: 'finding', severity: 'BLOCKER', title: 'Fix CAS race' },
      { id: 'S01-R01-A01', sourceId: 'S01-R01', kind: 'must_adopt', title: 'Add drift banner' },
      { id: 'S02-R01-F02', sourceId: 'S02-R01', kind: 'finding', severity: 'MAJOR', title: 'Strict token hash' }
    ],
    ledgerEntries: [
      {
        findingId: 'S01-R01-F01',
        sourceId: 'S01-R01',
        kind: 'finding',
        title: 'Fix CAS race',
        resolution: 'adopted',
        targetHeading: 'Proposed Architecture',
        summaryOfChange: 'Captured base SHA at edit start'
      },
      {
        findingId: 'S01-R01-A01',
        sourceId: 'S01-R01',
        kind: 'must_adopt',
        title: 'Add drift banner',
        resolution: 'superseded_by_human_note',
        noteId: 'NOTE-01',
        rationale: 'Deferred by note'
      },
      {
        findingId: 'OLD-F01',
        sourceId: 'S00-R01',
        kind: 'finding',
        title: 'Carried item',
        resolution: 'rejected',
        rationale: 'Out of scope'
      }
    ]
  })

  it('merges required and carried findings with resolution tones', () => {
    expect(combined).toHaveLength(4)
    expect(combined.find((i) => i.id === 'S02-R01-F02')?.resolution).toBe('open')
    expect(combined.find((i) => i.id === 'OLD-F01')?.severity).toBe('CARRIED')
  })

  it('filters by resolution and search text', () => {
    expect(filterFindings(combined, 'open', '')).toHaveLength(1)
    expect(filterFindings(combined, 'all', 'Proposed Architecture')).toHaveLength(1)
    expect(filterFindings(combined, 'superseded_by_human_note', '')).toHaveLength(1)
  })

  it('computes summary counts and percentage', () => {
    const sum = summarizeFindings(combined)
    expect(sum.total).toBe(4)
    expect(sum.openCount).toBe(1)
    expect(sum.adoptedCount).toBe(1)
    expect(sum.supersededCount).toBe(1)
    expect(sum.rejectedCount).toBe(1)
    expect(sum.resolvedPercent).toBe(75)
  })
})
