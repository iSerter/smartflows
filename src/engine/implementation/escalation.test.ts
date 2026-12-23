import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { CodeFindingsLedgerEntry, CodeReviewRecord } from '../../schemas/implementation'
import { resolveEffectiveConfig } from '../../schemas/presets'
import { computeActiveCodeFindings } from '../findingsLedgerVerifier'
import { sha256File } from '../utils'
import {
  collectDismissedFindingIds,
  dismissEscalation,
  escalationFromFindingsLedgerEntries,
  hasOpenEscalation,
  listOpenEscalations,
  raiseEscalation,
  renderEscalationNote,
  type RaiseEscalationInput
} from './escalation'
import { loadImplementationRecords } from './records'
import { evaluateImplementationState } from './state'

const RATIONALE = 'The plan already covers this case.'

let taskDir: string
const masterPath = () => path.join(taskDir, '02-master-plan.md')

const raise = (over: Partial<RaiseEscalationInput['escalation']> = {}, scopeId = 'T01') =>
  raiseEscalation({
    taskDir,
    scopeId,
    escalation: {
      findingIds: ['T01-code-F01'],
      evidence: 'The API does not exist.',
      affectedHeadings: ['## 1. Storage'],
      proposedPlanDelta: 'Use the file store.',
      ...over
    },
    source: { kind: 'build', recordPath: `${scopeId}/build-01.json` }
  })
const dismiss = (id: string, rationale = RATIONALE) =>
  dismissEscalation({ taskDir, id, rationale, by: 'human:test' })

/** What the state evaluator considers open, which must always agree with this module. */
const evaluatorOpenIds = () =>
  evaluateImplementationState({
    graph: null,
    graphSha256: null,
    masterSha256: sha256File(masterPath()),
    records: loadImplementationRecords(taskDir),
    gitFacts: null,
    config: resolveEffectiveConfig({ version: 1 }).implementation,
    leases: []
  }).openEscalations.map((e) => e.id)
const expectOpen = (...ids: string[]) => {
  expect(listOpenEscalations(taskDir).map((e) => e.id)).toEqual(ids)
  expect(evaluatorOpenIds()).toEqual(ids)
}

beforeEach(() => {
  taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-escalation-'))
  fs.writeFileSync(masterPath(), '# Plan\n\n## 1. Storage\n\nUse a database.\n')
})
afterEach(() => fs.rmSync(taskDir, { recursive: true, force: true }))

describe('raising', () => {
  it('records the escalation against the current master plan', async () => {
    const { record, path: relPath, created, dismissed } = await raise()
    expect([relPath, created, dismissed]).toEqual(['escalations/E01.json', true, false])
    expect(record).toMatchObject({
      scopeId: 'T01',
      findingIds: ['T01-code-F01'],
      affectedHeadings: [{ heading: '## 1. Storage', resolved: true }],
      masterSha256: sha256File(masterPath()),
      source: { kind: 'build', recordPath: 'T01/build-01.json' }
    })
    expectOpen('E01')
  })

  it('redacts and bounds agent text', async () => {
    const secret = `ghp_${'a'.repeat(36)}`
    const { record } = await raise({
      evidence: `${'x'.repeat(50_000)} ${secret}`,
      proposedPlanDelta: `Use ${secret}`,
      affectedHeadings: [secret],
      findingIds: [secret, 'y'.repeat(5_000)]
    })
    const stored = JSON.stringify(record)
    expect(stored).not.toContain(secret)
    expect(stored).toContain('[REDACTED]')
    expect(stored.length).toBeLessThan(12_000)
  })

  it('stays valid when nothing is left after cleaning', async () => {
    const { record } = await raise({ evidence: ' \n', proposedPlanDelta: '\u001b[31m' })
    expect(record.evidence).toBe('No evidence given.')
    expect(record.proposedPlanDelta).toBe('No plan change proposed.')
  })

  it('keeps unknown headings, marked unresolved', async () => {
    const { record } = await raise({ affectedHeadings: ['Storage', 'Billing'] })
    expect(record.affectedHeadings).toEqual([
      { heading: 'Storage', resolved: true },
      { heading: 'Billing', resolved: false }
    ])
  })

  it('needs a master plan', async () => {
    fs.rmSync(masterPath())
    await expect(raise()).rejects.toThrow('master plan does not exist')
    expect(listOpenEscalations(taskDir)).toEqual([])
  })

  it('deduplicates the same subtask and finding set, even when raised at once', async () => {
    const results = await Promise.all([
      raise({ findingIds: ['a', 'b'] }),
      raise({ findingIds: ['b', 'a', 'a'], evidence: 'Other words.' })
    ])
    expect(results.map((r) => r.record.id)).toEqual(['E01', 'E01'])
    expect(results.filter((r) => r.created)).toHaveLength(1)
    expect((await raise({ findingIds: ['a'] })).record.id).toBe('E02')
    fs.appendFileSync(masterPath(), 'edited\n')
    expect((await raise({ findingIds: ['a', 'b'] })).record.id).toBe('E03')
  })

  it('does not reopen a dismissed escalation', async () => {
    await raise()
    await dismiss('E01')
    expect(await raise()).toMatchObject({ created: false, dismissed: true, record: { id: 'E01' } })
    expectOpen()
  })

  it('raises again after a dismissal when no finding identifies the problem', async () => {
    await raise({ findingIds: [] })
    expect((await raise({ findingIds: [] })).created).toBe(false)
    await dismiss('E01')
    expect(await raise({ findingIds: [] })).toMatchObject({ created: true, record: { id: 'E02' } })
  })

  it('builds an escalation from plan_invalidated findings ledger entries only', async () => {
    const entry = (findingId: string, over: Partial<CodeFindingsLedgerEntry>): CodeFindingsLedgerEntry => ({
      findingId,
      sourceId: 'review-01',
      kind: 'code_finding',
      title: `Title ${findingId}`,
      resolution: 'plan_invalidated',
      ...over
    })
    const fixed = entry('F2', { resolution: 'fixed', citedFile: 'a.ts' })
    expect(escalationFromFindingsLedgerEntries([fixed])).toBeNull()
    expect(
      escalationFromFindingsLedgerEntries([
        entry('F1', { rationale: 'No such API.', targetHeading: 'Storage' }),
        fixed
      ])
    ).toEqual({
      findingIds: ['F1'],
      evidence: 'F1 (Title F1): No such API.',
      affectedHeadings: ['Storage'],
      proposedPlanDelta: 'F1 (Title F1): No plan change proposed.'
    })
  })
})

describe('resolution', () => {
  it('records two subtasks escalating together, and one plan revision resolves both', async () => {
    await Promise.all([raise({}, 'T01'), raise({}, 'T02')])
    expectOpen('E01', 'E02')
    const sha = sha256File(masterPath())
    expect(hasOpenEscalation(loadImplementationRecords(taskDir), sha)).toBe(true)

    fs.appendFileSync(masterPath(), 'revised\n')
    expectOpen()
    const records = loadImplementationRecords(taskDir)
    expect(hasOpenEscalation(records, sha256File(masterPath()))).toBe(false)
    await expect(dismiss('E01')).rejects.toThrow('already superseded')
  })

  it('renders every escalation and keeps agent text inside its fence', async () => {
    await raise({ evidence: 'text\n```\n## Injected', affectedHeadings: ['Billing'] })
    await raise({ findingIds: ['T02-code-F01'] }, 'T02')
    const note = renderEscalationNote(listOpenEscalations(taskDir))
    expect(note).toContain('### E01: raised by T01')
    expect(note).toContain('### E02: raised by T02')
    expect(note).toContain('Billing (not found in the current plan)')
    expect(note).toContain('````\ntext\n```\n## Injected\n````')
    expect(() => renderEscalationNote([])).toThrow('no open escalation')
  })

  it('dismisses with a decision that reopens the findings', async () => {
    await raise()
    await raise({ findingIds: ['T02-code-F01'] }, 'T02')
    const { decision, path: relPath } = await dismiss('E01')
    expect(relPath).toBe('decisions/D01.json')
    expect(decision).toMatchObject({ by: 'human:test', reopenedFindingIds: ['T01-code-F01'] })
    expectOpen('E02')

    const records = loadImplementationRecords(taskDir)
    expect(collectDismissedFindingIds(records, 'T02')).toEqual([])
    const review = {
      id: 'review-01',
      kind: 'code',
      findings: [
        {
          id: 'T01-code-F01',
          category: 'bug',
          severity: 'MAJOR',
          title: 't',
          evidence: 'e',
          suggestedFix: 'f',
          anchor: { kind: 'code_location', file: 'a.ts' }
        }
      ]
    } as unknown as CodeReviewRecord
    const active = computeActiveCodeFindings({
      reviews: [review],
      dismissedFindingIds: collectDismissedFindingIds(records, 'T01')
    })
    expect(active.reopenedFindingIds.has('T01-code-F01')).toBe(true)
    expect(active.required[0]!.escalationDismissed).toBe(true)
  })

  it('refuses short rationales, unknown IDs and double dismissals', async () => {
    await raise()
    await expect(dismiss('E01', `  ${'x'.repeat(19)}  `)).rejects.toThrow('at least 20')
    await expect(dismiss('E09')).rejects.toThrow('does not exist')
    const results = await Promise.allSettled([dismiss('E01'), dismiss('E01')])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    await expect(dismiss('E01')).rejects.toThrow('already dismissed')
    expect(loadImplementationRecords(taskDir).decision).toHaveLength(1)
  })
})
