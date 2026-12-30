import { describe, expect, it } from 'vitest'
import type { CodeFindingsLedgerEntry } from '../../schemas/implementation'
import { listMinorFindings, listOpenCodeFindings } from './codeReview'
import { writeImplementationRecord } from './records'
import { finding, installReviewFixture, says, setup, taskDir } from './testing/reviewFixture'

installReviewFixture()

const entry = (findingId: string, over: Partial<CodeFindingsLedgerEntry> = {}): CodeFindingsLedgerEntry => ({
  findingId,
  sourceId: 'review-01',
  kind: 'code_finding',
  title: 'Wrong result',
  resolution: 'fixed',
  summaryOfChange: 'Returns one now.',
  citedFile: 'src/a.ts',
  ...over
})
const REBUTTAL = 'The caller already checks this value, see src/a.ts line 2.'

describe('the open findings list', () => {
  it('lists a finding once when one reviewer fills several slots', () => {
    const review = (id: string) => ({
      id,
      scopeId: 'W0',
      createdAt: '2026-01-01T00:00:00.000Z',
      codeTreeSha: 'tree',
      findings: [{ ...finding(), id: 'F-1', severity: 'MINOR' as const }]
    })
    const records = {
      review: [review('review-01'), review('review-02')],
      'findings-ledger': [],
      landing: [],
      build: []
    } as unknown as Parameters<typeof listMinorFindings>[0]
    expect(listMinorFindings(records)).toMatchObject([{ id: 'F-1', sourceId: 'review-01' }])
  })
})

describe('the code findings ledger', () => {
  async function rejected() {
    const t = await setup({ reviewers: { gemini: says([finding()]) } })
    const out = await t.review(t.baseTreeSha)
    return { ...t, id: out.records[0]!.findings[0]!.id }
  }
  const open = (t: { records: () => Parameters<typeof listOpenCodeFindings>[0] }) =>
    listOpenCodeFindings(t.records(), 'T01').map((f) => f.id)

  it('binds verified entries to the tree and settles their findings', async () => {
    const t = await rejected()
    expect(open(t)).toEqual([t.id])
    const treeSha = await t.tree({ 'src/a.ts': 'fixed\n', 'src/old.ts': null })
    const out = await t.verify(treeSha, [
      entry(t.id, { sourceId: 'forged', title: 'forged', citedFile: 'src/old.ts' }),
      entry('invented')
    ])
    expect(out).toMatchObject({
      ok: true, recordPath: 'T01/findings-ledger-01.json', escalation: null,
      record: { treeSha, buildId: 'build-01', entries: [{ sourceId: 'review-01', title: 'Wrong result' }] }
    })
    expect(out.ok && out.record.entries).toHaveLength(1)
    expect(open(t)).toEqual([])

    t.reviewers.gemini = says()
    await t.review(treeSha)
    expect(t.seen.at(-1)!.context['findings-ledger.json']).toContain('It returns two.')
  })

  it('returns violations for a retry and writes nothing', async () => {
    const t = await rejected()
    const rules = async (...entries: CodeFindingsLedgerEntry[]) => {
      const out = await t.verify(t.baseTreeSha, entries)
      expect(out).toMatchObject({ ok: false, reason: 'review-blocked', repairable: true })
      return out.ok ? [] : out.violations.map((v) => v.rule)
    }
    expect(await rules()).toEqual(['missing_entry'])
    for (const resolution of ['adopted', 'rejected', 'superseded_by_human_note'] as const) {
      expect(await rules(entry(t.id, { resolution, rationale: REBUTTAL }))).toEqual([
        'invalid_code_resolution'
      ])
    }
    expect(await rules(entry(t.id, { citedFile: 'src/nope.ts' }))).toEqual(['invalid_citation'])
    expect(await rules(entry(t.id, { resolution: 'rejected_false_positive', rationale: 'no' }))).toEqual([
      'rationale_too_short'
    ])
    expect(await rules(entry(t.id), entry(t.id))).toEqual(['duplicate_entry'])
    expect(t.records()['findings-ledger']).toEqual([])
  })

  it('carries answers forward until a review reopens them', async () => {
    const t = await rejected()
    expect((await t.verify(t.baseTreeSha, [entry(t.id)])).ok).toBe(true)
    const carried = await t.verify(t.baseTreeSha, [])
    expect(carried.ok && carried.record.entries.map((e) => e.findingId)).toEqual([t.id])

    // Even a reviewer that approves cannot leave a reopened MAJOR behind.
    t.reviewers.gemini = says([finding({ severity: 'MINOR', reopensFindingId: t.id })], { approved: true })
    const out = await t.review(t.baseTreeSha)
    expect(out).toMatchObject({ ok: false, reason: 'review-blocked', openFindings: [{ id: t.id }] })
    expect(await t.verify(t.baseTreeSha, [])).toMatchObject({
      ok: false, violations: [{ rule: 'missing_entry', findingId: t.id }]
    })
    const again = entry(t.id, { resolution: 'rejected_false_positive', rationale: REBUTTAL })
    expect((await t.verify(t.baseTreeSha, [again])).ok).toBe(true)
    expect((await t.verify(t.baseTreeSha, [])).ok).toBe(true)
  })

  it('reports an invalidated plan, and needs another answer once that is dismissed', async () => {
    const t = await rejected()
    const invalid = entry(t.id, { resolution: 'plan_invalidated', rationale: 'The planned API does not exist.' })
    const out = await t.verify(t.baseTreeSha, [invalid])
    expect(out).toMatchObject({ ok: true, escalation: { findingIds: [t.id] } })
    expect(open(t)).toEqual([t.id])

    await writeImplementationRecord(taskDir, 'escalation', {
      scopeId: 'T01', findingIds: [t.id], evidence: 'x', affectedHeadings: [], proposedPlanDelta: 'x',
      masterSha256: t.ctx.masterSha256, source: { kind: 'findings-ledger', recordPath: 'T01/findings-ledger-01.json' }
    })
    await writeImplementationRecord(taskDir, 'decision', {
      kind: 'dismiss-escalation', by: 'me', escalationId: 'E01',
      rationale: 'The API was added last week.', reopenedFindingIds: [t.id]
    })
    expect(await t.verify(t.baseTreeSha, [invalid])).toMatchObject({
      ok: false, violations: [{ rule: 'invalid_code_resolution' }]
    })
    expect(await t.verify(t.baseTreeSha, [entry(t.id)])).toMatchObject({ ok: true, escalation: null })
    expect((await t.verify(t.baseTreeSha, [])).ok).toBe(true)
  })
})
