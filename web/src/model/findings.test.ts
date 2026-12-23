import { describe, expect, it } from 'vitest'
import {
  buildCodeFindings,
  buildCombinedFindings,
  filterFindings,
  findingBucket,
  summarizeFindings,
  toCodeAnchor
} from './findings'

describe('findings model', () => {
  const combined = buildCombinedFindings({
    activeRequiredFindings: [
      { id: 'P01-R01-F01', sourceId: 'P01-R01', kind: 'finding', severity: 'BLOCKER', title: 'Fix CAS race' },
      { id: 'P01-R01-A01', sourceId: 'P01-R01', kind: 'must_adopt', title: 'Add drift banner' },
      { id: 'P02-R01-F02', sourceId: 'P02-R01', kind: 'finding', severity: 'MAJOR', title: 'Strict token hash' }
    ],
    findingsLedgerEntries: [
      {
        findingId: 'P01-R01-F01',
        sourceId: 'P01-R01',
        kind: 'finding',
        title: 'Fix CAS race',
        resolution: 'adopted',
        targetHeading: 'Proposed Architecture',
        summaryOfChange: 'Captured base SHA at edit start'
      },
      {
        findingId: 'P01-R01-A01',
        sourceId: 'P01-R01',
        kind: 'must_adopt',
        title: 'Add drift banner',
        resolution: 'superseded_by_human_note',
        noteId: 'NOTE-01',
        rationale: 'Deferred by note'
      },
      {
        findingId: 'OLD-F01',
        sourceId: 'P00-R01',
        kind: 'finding',
        title: 'Carried item',
        resolution: 'rejected',
        rationale: 'Out of scope'
      }
    ]
  })

  it('merges required and carried findings with resolution tones', () => {
    expect(combined).toHaveLength(4)
    expect(combined.find((i) => i.id === 'P02-R01-F02')?.resolution).toBe('open')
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

  it('buckets code resolutions explicitly and counts unknown values as open', () => {
    const items = buildCombinedFindings({
      activeRequiredFindings: [],
      findingsLedgerEntries: ['fixed', 'rejected_false_positive', 'plan_invalidated', 'something_new'].map(
        (resolution, i) => ({
          findingId: `F${i}`,
          sourceId: 'review-01',
          kind: 'code_finding',
          title: `Finding ${i}`,
          resolution
        })
      )
    })
    expect(items.map((i) => findingBucket(i.resolution))).toEqual([
      'adopted',
      'rejected',
      'plan_invalidated',
      'open'
    ])
    expect(summarizeFindings(items)).toMatchObject({
      openCount: 1,
      adoptedCount: 1,
      rejectedCount: 1,
      planInvalidatedCount: 1,
      supersededCount: 0,
      resolvedPercent: 75
    })
    expect(filterFindings(items, 'plan_invalidated', '').map((i) => i.id)).toEqual(['F2'])
    expect(filterFindings(items, 'rejected', '').map((i) => i.id)).toEqual(['F1'])
    expect(filterFindings(items, 'open', '').map((i) => i.id)).toEqual(['F3'])
    expect(items[2]!.resolutionTone).toBe('danger')
  })

  it('carries file:line anchors and falls back to the cited file', () => {
    const [anchored, cited] = buildCombinedFindings({
      activeRequiredFindings: [
        {
          id: 'F1',
          sourceId: 'review-01',
          kind: 'code_finding',
          title: 'Race',
          anchor: { kind: 'code_location', file: 'src/a.ts', startLine: 12, endLine: 20 }
        }
      ],
      findingsLedgerEntries: [
        {
          findingId: 'F2',
          sourceId: 'review-01',
          kind: 'code_finding',
          title: 'Leak',
          resolution: 'fixed',
          citedFile: 'src/b.ts'
        }
      ]
    })
    expect(anchored!.codeAnchor?.label).toBe('src/a.ts:12-20')
    expect(cited!.codeAnchor?.label).toBe('src/b.ts')
    expect(filterFindings([anchored!, cited!], 'all', 'src/a.ts:12')).toHaveLength(1)
    expect(toCodeAnchor({ file: 'x.ts', startLine: 3 })?.label).toBe('x.ts:3')
    expect(toCodeAnchor({ kind: 'plan_section' })).toBeUndefined()
  })
})

describe('buildCodeFindings', () => {
  it('puts open findings first, and never shows a reopened one as answered', () => {
    const answered = {
      sourceId: 'review-01', kind: 'code', title: 'Old', resolution: 'fixed', scopeId: 'T01',
      anchor: { file: 'src/a.ts', startLine: 4 }
    }
    const items = buildCodeFindings({
      openFindings: [
        {
          id: 'T01-F2', sourceId: 'review-02', scopeId: 'T01', severity: 'MAJOR', title: 'Again',
          evidence: 'Still broken.', suggestedFix: 'Fix it.', anchor: { file: 'src/gone.ts' }
        }
      ],
      findingsLedgerEntries: [
        { ...answered, findingId: 'T01-F1' },
        { ...answered, findingId: 'T01-F2' }
      ],
      unresolvedAnchorFindingIds: ['T01-F2']
    })
    expect(items).toMatchObject([
      { id: 'T01-F2', resolution: 'open', anchorUnresolved: true, codeAnchor: { label: 'src/gone.ts' } },
      { id: 'T01-F1', resolution: 'fixed', scopeId: 'T01', codeAnchor: { label: 'src/a.ts:4' } }
    ])
    expect(items[0]!.summary).toContain('Suggested fix: Fix it.')
    expect(filterFindings(items, 'open', 't01')).toHaveLength(1)
  })
})
