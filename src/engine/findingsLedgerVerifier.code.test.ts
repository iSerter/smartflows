import { describe, expect, it } from 'vitest'
import type { FindingsLedgerEntry } from '../schemas/artifacts'
import type { CodeFinding, CodeReviewRecord } from '../schemas/implementation'
import { parseMarkdownHeadings } from './headings'
import {
  computeActiveCodeFindings,
  verifyFindingsLedger,
  type ActiveRequiredFinding
} from './findingsLedgerVerifier'

const SHA = 'a'.repeat(40)
const LABEL = 'data/04-implementation/T01/findings-ledger-01.json'
const codeTarget = {
  treePaths: new Set(['src/a.ts', 'src/a.test.ts']),
  deletedPaths: new Set(['src/old.ts'])
}

function finding(id: string, extra: Partial<CodeFinding> = {}): CodeFinding {
  return {
    id,
    category: 'correctness',
    severity: 'MAJOR',
    title: `Title ${id}`,
    evidence: 'Evidence',
    suggestedFix: 'Fix',
    anchor: { kind: 'code_location', file: 'src/a.ts', startLine: 3 },
    ...extra
  }
}

function review(
  id: string,
  findings: CodeFinding[],
  kind: CodeReviewRecord['kind'] = 'code'
): CodeReviewRecord {
  return {
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    id,
    scopeId: kind === 'code' ? 'T01' : 'W1',
    kind,
    runId: 'run-01',
    passId: 'P1',
    rubric: 'builtin:code-review',
    reviewerAgentId: 'codex',
    family: 'openai',
    configuredModel: 'model',
    authorAgentIds: ['claude'],
    sameFamilyWarning: false,
    treeSha: SHA,
    codeTreeSha: SHA,
    reviewerVerdict: false,
    approved: false,
    summary: 'Summary',
    findings,
    unresolvedAnchorFindingIds: [],
    nonBlockingNotes: []
  }
}

function entry(resolution: FindingsLedgerEntry['resolution'], extra: Partial<FindingsLedgerEntry> = {}): FindingsLedgerEntry {
  return {
    findingId: 'F1',
    sourceId: 'review-01',
    kind: 'code_finding',
    title: 'Title F1',
    resolution,
    ...extra
  }
}

const required: ActiveRequiredFinding[] = computeActiveCodeFindings({
  reviews: [review('review-01', [finding('F1')])]
}).required

function verifyCode(entries: FindingsLedgerEntry[], requiredFindings = required) {
  return verifyFindingsLedger({
    entries,
    requiredFindings,
    parsedMasterHeadings: [],
    targetKind: 'code',
    codeTarget,
    findingsLedgerLabel: LABEL
  })
}
const rules = (result: ReturnType<typeof verifyFindingsLedger>) => result.violations.map((v) => v.rule)

describe('verifyFindingsLedger resolutions by target', () => {
  // Each entry satisfies its own field rules, so only the target decides the verdict.
  const valid: Array<[FindingsLedgerEntry, 'plan' | 'code']> = [
    [entry('adopted', { targetHeading: '## Design', summaryOfChange: 'x'.repeat(20) }), 'plan'],
    [entry('rejected', { rationale: 'x'.repeat(40) }), 'plan'],
    [entry('superseded_by_human_note', { noteId: 'NOTE-01', rationale: 'x'.repeat(20) }), 'plan'],
    [entry('fixed', { citedFile: 'src/a.ts' }), 'code'],
    [entry('rejected_false_positive', { rationale: 'x'.repeat(40) }), 'code'],
    [entry('plan_invalidated', { rationale: 'x'.repeat(20) }), 'code']
  ]
  const cases = valid.flatMap(([e, home]) =>
    (['plan', 'code'] as const).map((target) => [e.resolution, target, e, target === home] as const)
  )

  it.each(cases)('%s in a %s findings ledger', (_resolution, targetKind, e, ok) => {
    const result = verifyFindingsLedger({
      entries: [e],
      requiredFindings: required,
      parsedMasterHeadings: parseMarkdownHeadings('## Design'),
      notes: {
        version: 1,
        notes: [
          { id: 'NOTE-01', createdAt: 'now', author: 'human', text: 'n', scope: 'global', targetIds: [] }
        ]
      },
      targetKind,
      codeTarget
    })
    expect(result.ok).toBe(ok)
    expect(rules(result)).toEqual(ok ? [] : ['invalid_code_resolution'])
    expect(result.resolvedCount).toBe(ok ? 1 : 0)
  })
})

describe('verifyFindingsLedger code rules', () => {
  it.each([
    ['existing file', { citedFile: 'src/a.ts' }, []],
    ['existing test', { citedTest: 'src/a.test.ts' }, []],
    ['leading ./', { citedFile: './src/a.ts' }, []],
    ['deleted file', { citedFile: 'src/old.ts' }, []],
    ['no citation', {}, ['invalid_code_resolution']],
    ['blank citation', { citedFile: '  ' }, ['invalid_code_resolution']],
    ['unknown file', { citedFile: 'src/nope.ts' }, ['invalid_citation']],
    ['one bad citation of two', { citedFile: 'src/a.ts', citedTest: 'x.test.ts' }, ['invalid_citation']],
    ['absolute path', { citedFile: '/src/a.ts' }, ['invalid_citation']],
    ['absolute path behind ./', { citedFile: './/src/a.ts' }, []],
    ['drive path', { citedFile: 'C:\\src\\a.ts' }, ['invalid_citation']],
    ['parent segment', { citedFile: 'src/../src/a.ts' }, ['invalid_citation']]
  ])('fixed with %s', (_name, extra, expected) => {
    expect(rules(verifyCode([entry('fixed', extra)]))).toEqual(expected)
  })

  it.each([
    ['rejected_false_positive', 39, false],
    ['rejected_false_positive', 40, true],
    ['plan_invalidated', 19, false],
    ['plan_invalidated', 20, true]
  ] as const)('%s with a %i character rationale', (resolution, length, ok) => {
    const result = verifyCode([entry(resolution, { rationale: ` ${'x'.repeat(length)} ` })])
    expect(rules(result)).toEqual(ok ? [] : ['rationale_too_short'])
  })

  it('fails closed without a code target, even for an empty findings ledger', () => {
    const base = { parsedMasterHeadings: [], targetKind: 'code' as const }
    const empty = verifyFindingsLedger({ ...base, entries: [], requiredFindings: [] })
    expect(empty.ok).toBe(false)
    expect(rules(empty)).toEqual(['missing_code_target'])
    expect(
      verifyFindingsLedger({
        ...base,
        entries: [entry('fixed', { citedFile: 'src/a.ts' })],
        requiredFindings: required
      }).ok
    ).toBe(false)
  })

  it('reports missing and duplicate entries under the given label', () => {
    const missing = verifyCode([])
    expect(rules(missing)).toEqual(['missing_entry'])
    expect(missing.violations[0]!.message).toContain(`missing from ${LABEL}.`)

    const fixed = entry('fixed', { citedFile: 'src/a.ts' })
    const duplicate = verifyCode([fixed, fixed])
    expect(rules(duplicate)).toEqual(['duplicate_entry'])
    expect(duplicate.violations[0]!.message).toContain(LABEL)
    expect(verifyCode([entry('adopted')]).violations[0]!.message).toContain(LABEL)
  })

  it('defaults the label to 02-findings-ledger.json', () => {
    const result = verifyFindingsLedger({ entries: [], requiredFindings: required, parsedMasterHeadings: [] })
    expect(result.violations[0]!.message).toBe(
      'Required code_finding \'F1\' (review-01: "Title F1") is missing from 02-findings-ledger.json.'
    )
  })

  it('also validates entries that no finding requires', () => {
    expect(rules(verifyCode([entry('adopted')], []))).toEqual(['invalid_code_resolution'])
  })
})

describe('computeActiveCodeFindings', () => {
  it('collects only BLOCKER and MAJOR findings and labels them by review kind', () => {
    const { required: active } = computeActiveCodeFindings({
      reviews: [
        review('review-01', [
          finding('F1', { severity: 'BLOCKER' }),
          finding('F2', { severity: 'MODERATE' }),
          finding('F3', { severity: 'MINOR' })
        ]),
        review('review-02', [finding('F4')], 'integration')
      ]
    })
    expect(active.map((f) => [f.id, f.sourceId, f.kind, f.severity])).toEqual([
      ['F1', 'review-01', 'code_finding', 'BLOCKER'],
      ['F4', 'review-02', 'integration_finding', 'MAJOR']
    ])
    expect(active[0]!.detail).toContain('src/a.ts:3')
  })

  it('honours reopensFindingId', () => {
    const result = computeActiveCodeFindings({
      reviews: [
        review('review-01', [finding('F1')]),
        review('review-02', [finding('F2', { reopensFindingId: 'F1' })])
      ]
    })
    expect(result.reopenedFindingIds).toEqual(new Map([['F1', 'review-02']]))
    expect(result.required.find((f) => f.id === 'F1')?.reopenedByReviewId).toBe('review-02')
  })

  it('reopens a dismissed escalation, which then needs a normal resolution', () => {
    const result = computeActiveCodeFindings({
      reviews: [review('review-01', [finding('F1')])],
      dismissedFindingIds: ['F1']
    })
    expect(result.reopenedFindingIds.has('F1')).toBe(true)

    const escalated = entry('plan_invalidated', { rationale: 'x'.repeat(40) })
    expect(rules(verifyCode([escalated], result.required))).toEqual(['invalid_code_resolution'])
    expect(verifyCode([entry('fixed', { citedFile: 'src/a.ts' })], result.required).ok).toBe(true)
  })
})
