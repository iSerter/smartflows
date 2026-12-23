import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadManifest, withTaskLock } from '../locks'
import { sha256File } from '../utils'
import {
  clearStopRequest,
  ensureImplementationIndex,
  IMPLEMENTATION_INDEX_PATH,
  loadImplementationRecords,
  readStopRequest,
  redactAndBound,
  writeImplementationRecord,
  writeImplementationRecordUnsafe,
  writeImplementationRecordWithId,
  writeStopRequest,
  type RecordDraft
} from './records'

const GIT = 'a'.repeat(40)
const SHA = 'b'.repeat(64)

const run: RecordDraft<'run'> = {
  mode: 'local',
  baseSha: GIT,
  startTipSha: GIT,
  branch: 'smartflows/x',
  backend: 'fake',
  imageDigest: null,
  graphSha256: SHA,
  masterSha256: SHA,
  configHash: SHA
}
const check = (scopeId = 'T01'): RecordDraft<'check'> => ({
  scopeId,
  kind: 'subtask',
  treeSha: GIT,
  codeTreeSha: GIT,
  graphSha256: SHA,
  configHash: SHA,
  imageDigest: null,
  results: [],
  passed: true,
  failureFingerprint: null
})
const ledger: RecordDraft<'findings-ledger'> = {
  scopeId: 'T01',
  buildId: 'build-01',
  treeSha: GIT,
  codeTreeSha: GIT,
  entries: []
}

describe('implementation record store', () => {
  let taskDir: string
  const abs = (rel: string) => path.join(taskDir, 'data/04-implementation', rel)

  beforeEach(() => {
    taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-records-'))
    fs.mkdirSync(path.join(taskDir, 'data'))
    fs.writeFileSync(
      path.join(taskDir, 'data/manifest.json'),
      JSON.stringify({
        slug: 'x',
        createdAt: 'now',
        updatedAt: 'now',
        preset: 'full-factory',
        brief: { path: '00-task-brief.md', sha256: SHA }
      })
    )
  })
  afterEach(() => fs.rmSync(taskDir, { recursive: true, force: true }))

  it('uses the planned layout and keeps only a pointer in the manifest', async () => {
    const paths = [
      await writeImplementationRecord(taskDir, 'run', run),
      await writeImplementationRecord(taskDir, 'run-end', {
        runId: 'run-01',
        outcome: 'cancelled',
        tipSha: null
      }),
      await writeImplementationRecord(taskDir, 'check', check()),
      await writeImplementationRecord(taskDir, 'check', check('baseline')),
      await writeImplementationRecord(taskDir, 'escalation', {
        scopeId: 'T01',
        evidence: 'e',
        proposedPlanDelta: 'd',
        masterSha256: SHA,
        source: { kind: 'build', recordPath: 'T01/build-01.json' }
      }),
      await writeImplementationRecord(taskDir, 'decision', {
        kind: 'ack-protected-paths',
        by: 'human',
        subtaskId: 'T01',
        paths: ['CLAUDE.md']
      })
    ].map((w) => w.path)
    expect(paths).toEqual([
      'runs/run-01.json',
      'runs/run-01-end.json',
      'T01/check-01.json',
      'baseline/check-01.json',
      'escalations/E01.json',
      'decisions/D01.json'
    ])

    const index = await ensureImplementationIndex(taskDir)
    expect(index.records.map((r) => r.path).sort()).toEqual([...paths].sort())
    for (const r of index.records) expect(r.sha256).toBe(sha256File(abs(r.path)))
    expect(loadManifest(taskDir).implementation).toEqual({
      indexPath: IMPLEMENTATION_INDEX_PATH,
      sha256: sha256File(path.join(taskDir, IMPLEMENTATION_INDEX_PATH))
    })
    expect(fs.readdirSync(abs('T01'))).toEqual(['check-01.json'])
    expect(loadImplementationRecords(taskDir).corrupt).toEqual([])
  })

  it('allocates distinct numbers to concurrent writers', async () => {
    const written = await Promise.all(
      Array.from({ length: 12 }, () => writeImplementationRecord(taskDir, 'check', check()))
    )
    expect(new Set(written.map((w) => w.record.id)).size).toBe(12)
    expect(loadImplementationRecords(taskDir).check.map((c) => c.id)).toEqual(
      Array.from({ length: 12 }, (_, i) => `check-${String(i + 1).padStart(2, '0')}`)
    )
  })

  it('never overwrites a record', async () => {
    const end: RecordDraft<'run-end'> = { runId: 'run-01', outcome: 'cancelled', tipSha: null }
    await writeImplementationRecord(taskDir, 'run-end', end)
    const before = sha256File(abs('runs/run-01-end.json'))
    await expect(
      writeImplementationRecord(taskDir, 'run-end', { ...end, outcome: 'ready-to-merge' })
    ).rejects.toThrow(/write-once/)
    expect(sha256File(abs('runs/run-01-end.json'))).toBe(before)
    expect(fs.readdirSync(abs('runs'))).toEqual(['run-01-end.json'])
  })

  it('gives the ID to the draft callback and supports a held lock', async () => {
    const written = await writeImplementationRecordWithId(taskDir, 'findings-ledger', 'T01', (id) => {
      expect(fs.existsSync(path.join(taskDir, '.smartflows/task.lock'))).toBe(true)
      expect(id).toBe('findings-ledger-01')
      return ledger
    })
    expect(written.path).toBe('T01/findings-ledger-01.json')
    const second = await withTaskLock(taskDir, () =>
      writeImplementationRecordUnsafe(taskDir, 'findings-ledger', ledger)
    )
    expect(second.record.id).toBe('findings-ledger-02')
    await expect(
      writeImplementationRecordWithId(taskDir, 'findings-ledger', 'T02', () => ledger)
    ).rejects.toThrow(/different scope/)
  })

  it('rejects invalid drafts and unsafe scopes without leaving files', async () => {
    for (const scope of ['../x', 'runs', 'Decisions', '']) {
      await expect(writeImplementationRecord(taskDir, 'check', check(scope))).rejects.toThrow()
    }
    await expect(
      writeImplementationRecord(taskDir, 'check', { ...check(), treeSha: 'nope' })
    ).rejects.toThrow()
    expect(loadImplementationRecords(taskDir).check).toEqual([])
    expect(fs.existsSync(abs('runs'))).toBe(false)
  })

  it('rebuilds a missing or stale index from the records', async () => {
    await writeImplementationRecord(taskDir, 'check', check())
    const indexAbs = path.join(taskDir, IMPLEMENTATION_INDEX_PATH)
    const good = fs.readFileSync(indexAbs, 'utf-8')
    for (const damage of [
      () => fs.rmSync(indexAbs),
      () => fs.writeFileSync(indexAbs, '{"version":1,"records":[]}'),
      () => fs.writeFileSync(indexAbs, 'garbage')
    ]) {
      damage()
      await ensureImplementationIndex(taskDir)
      expect(fs.readFileSync(indexAbs, 'utf-8')).toBe(good)
    }
  })

  it('reports corrupt records, ignores other files and does not reuse numbers', async () => {
    await writeImplementationRecord(taskDir, 'check', check())
    fs.writeFileSync(abs('T01/check-02.json'), '{ half')
    fs.copyFileSync(abs('T01/check-01.json'), abs('T01/check-03.json'))
    fs.writeFileSync(abs('T01/review-01.md'), '# review')
    fs.writeFileSync(abs('T01/notes.json'), '{}')
    fs.mkdirSync(abs('T02'))
    fs.copyFileSync(abs('T01/check-01.json'), abs('T02/check-01.json'))

    const records = loadImplementationRecords(taskDir)
    expect(records.check.map((c) => c.id)).toEqual(['check-01'])
    expect(records.corrupt.map((c) => [c.path, c.kind, c.number])).toEqual([
      ['T01/notes.json', null, null],
      ['T01/check-02.json', 'check', 2],
      ['T01/check-03.json', 'check', 3],
      ['T02/check-01.json', 'check', 1]
    ])
    const next = await writeImplementationRecord(taskDir, 'check', check())
    expect(next.record.id).toBe('check-04')
  })

  it('stores a stop request in the ignored runtime directory', () => {
    expect(readStopRequest(taskDir)).toBeNull()
    writeStopRequest(taskDir, 'cli')
    expect(readStopRequest(taskDir)?.by).toBe('cli')
    fs.writeFileSync(path.join(taskDir, '.smartflows/implement-stop.json'), 'broken')
    expect(readStopRequest(taskDir)).not.toBeNull()
    clearStopRequest(taskDir)
    clearStopRequest(taskDir)
    expect(readStopRequest(taskDir)).toBeNull()
  })
})

describe('redactAndBound', () => {
  const s = 'Zq9'.repeat(12)
  it.each([
    ['Anthropic key', `key sk-ant-api03-${s} end`],
    ['OpenAI key', `key sk-${s} end`],
    ['GitHub token', `key ghp_${s} end`],
    ['GitHub server token', `key ghs_${s} end`],
    ['GitHub PAT', `key github_pat_11${s} end`],
    ['JWT', `key eyJhbGciOi.${s}.${s} end`],
    ['bearer', `sent bearer ${s} end`],
    ['authorization header', `Authorization: Basic ${s}`],
    ['JSON authorization', `{"authorization": "token ${s}"}`],
    ['URL password', `https://user:${s}@example.com/x`],
    ['URL password with @', `https://user:p@${s}@example.com/x`],
    ['env line with spaces', `DB_PASSWORD=one two ${s}`],
    ['export', `export NPM_TOKEN=${s}`],
    ['inline assignment', `run my_api_key="a ${s}" now`],
    ['JSON secret', `{"clientSecret": "${s}"}`],
    ['AWS secret', `aws_secret_access_key = ${s}`],
    ['coloured key', `\u001b[32msk-ant-${s}\u001b[0m`],
    ['split by colour', `ghp_\u001b[1m${s}`],
    ['private key', `-----BEGIN RSA PRIVATE KEY-----\n${s}\n-----END RSA PRIVATE KEY-----`]
  ])('removes %s', (_name, input) => {
    const out = redactAndBound(input)
    expect(out).toContain('[REDACTED]')
    expect(out).not.toContain(s)
  })

  it('removes AWS key IDs and keeps the surrounding text', () => {
    expect(redactAndBound('id AKIAIOSFODNN7EXAMPLE used')).toBe('id [REDACTED] used')
    expect(redactAndBound(`https://me:${s}@host/p`)).toBe('https://me:[REDACTED]@host/p')
  })

  it('leaves ordinary build output alone', () => {
    const log = [
      "src/a.ts(3,5): error TS2322: Type 'string' is not assignable to type 'number'.",
      'Unexpected token: }',
      'const token = next()',
      'expect(token==other)',
      'git@github.com:a/b.git https://example.com:8080/x',
      'task-sk-learn risk-based-assessment-of-things'
    ].join('\n')
    expect(redactAndBound(log)).toBe(log)
  })

  it('keeps the tail on a character boundary within the limit', () => {
    for (let max = 0; max < 60; max++) {
      const out = redactAndBound('é😀x'.repeat(50), max)
      expect(Buffer.byteLength(out)).toBeLessThanOrEqual(max)
      expect(out).not.toContain('\ufffd')
    }
    expect(redactAndBound(`${'a'.repeat(500)}THE END`, 100)).toMatch(/truncated\]\na+THE END$/)
  })

  it('redacts before cutting, so a halved token cannot survive', () => {
    expect(redactAndBound(`ghp_${'A'.repeat(100)}`, 50)).toBe('[REDACTED]')
  })

  it('stays fast on hostile output', () => {
    const started = Date.now()
    for (const unit of ['TOKEN', '-eyJ', 'a', '://a:', 'bearer ', 'TOKEN="']) {
      redactAndBound(unit.repeat(Math.floor(500_000 / unit.length)))
    }
    expect(Date.now() - started).toBeLessThan(5000)
  })
})
