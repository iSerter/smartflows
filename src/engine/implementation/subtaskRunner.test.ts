import { describe, expect, it } from 'vitest'
import { SandboxUnavailableError } from '../../sandbox/drivers/unavailable'
import { writeImplementationRecord } from './records'
import { buildCommitMessage } from './subtaskRunner'
import { installLandingFixture, sh, taskDir } from './testing/landingFixture'
import { NEW, NEWER, fixes, gateFailure, pass, paused, setupRunner } from './testing/runnerFixture'

installLandingFixture()

describe('createSubtaskRunner gates', () => {
  it('runs every gate in order and lands the reviewed tree', async () => {
    const t = await setupRunner({ steps: [NEW] })
    const outcome = await t.run({ passes: [pass('p1'), pass('p2')] })
    expect(outcome).toMatchObject({ status: 'landed', record: { buildId: 'build-01' } })
    expect(t.log).toEqual(['build:initial', 'hooks', 'checks', 'review:p1', 'review:p2'])
    expect(sh(['show', `${t.tip()}:src/new.ts`])).toBe('one')
    expect(t.message()).toMatch(/^feat: Subtask T01\n\nDid it\n\nSmartFlows-Subtask: T01/)
    expect(t.setup.discardPrivateCache).toHaveBeenCalledOnce()
    expect(t.reviewed[0]).not.toHaveProperty('firstPassTreeSha')
    expect(t.reviewed[1]!.firstPassTreeSha).toBe(t.reviewed[0]!.treeSha)
  })

  it('calls no reviewer while checks are red, and shares one repair budget', async () => {
    const t = await setupRunner({
      steps: [
        { files: { 'src/new.ts': 'one\n', 'other.txt': 'x' } },
        { files: { 'other.txt': null } },
        NEWER
      ],
      checks: [gateFailure({ fingerprint: 'a' }), gateFailure({ fingerprint: 'b' })]
    })
    expect(await t.run()).toMatchObject({
      ...paused('checks-failed', /All 2 repair round/),
      reason: { evidencePaths: ['T01/check-02.json', 'T01/build-03.json'] }
    })
    expect(t.log).toEqual([
      'build:initial', 'build:scope-repair', 'hooks', 'checks', 'build:check-repair', 'hooks', 'checks'
    ])
    expect(t.requests[1]!.feedback).toContain('other.txt')
  })

  it('stops when a repair ends with the same failure', async () => {
    const same = gateFailure({ fingerprint: 'a' })
    const t = await setupRunner({ steps: [NEW, NEWER], checks: [same, same], autoRepairRounds: 5 })
    expect(await t.run()).toMatchObject(paused('checks-failed', /same failure/))
    expect(t.requests).toHaveLength(2)
  })

  it.each(['resource-limit', 'hook-blocked'] as const)(
    'spends no repair round on a %s that a builder cannot fix',
    async (reason) => {
      const t = await setupRunner({ steps: [NEW], hooks: [gateFailure({ reason, repairable: false })] })
      expect(await t.run()).toMatchObject(paused(reason))
      expect(t.log).toEqual(['build:initial', 'hooks'])
    }
  )

  it('audits a reformatted tree again and checks, reviews and lands exactly that tree', async () => {
    const t = await setupRunner({ steps: [NEW], hooks: [{ 'src/new.ts': 'formatted\n' }] })
    expect(await t.run()).toMatchObject({ status: 'landed', record: { buildId: 'build-02' } })
    expect(t.log).toEqual(['build:initial', 'hooks', 'checks', 'review:p1'])
    const [, adopted] = t.records().build
    expect(adopted).toMatchObject({ cause: 'hook-reformat', agentId: 'claude-opus', passId: 'p1' })
    expect(t.records().check[0]!.treeSha).toBe(adopted!.treeSha)
    expect(sh(['show', `${t.tip()}:src/new.ts`])).toBe('formatted')
    expect(t.message()).toContain('hooked')
  })

  it('sends a hook that leaves the owned paths back to the builder', async () => {
    const t = await setupRunner({ steps: [NEW, NEWER], hooks: [{ 'other.txt': 'x' }], autoRepairRounds: 1 })
    // The scripted builder keeps the stray file, so the second round fails the same way.
    expect(await t.run()).toMatchObject(paused('scope-violation', /other\.txt/))
    expect(t.log).toEqual(['build:initial', 'hooks', 'build:scope-repair'])
  })

  it('adopts a refreshed lockfile before the audit', async () => {
    const t = await setupRunner({ steps: [NEW], lockfile: [{ 'src/lock': 'x' }] })
    expect(await t.run()).toMatchObject({ status: 'landed' })
    expect(t.records().build.map((b) => b.cause)).toEqual(['initial', 'lockfile-refresh'])
  })

  it('pauses at once for a protected path, and continues without a build once acknowledged', async () => {
    const t = await setupRunner({ steps: [{ files: { 'AGENTS.md': 'x' } }] })
    const item = { ...t.item, ownedPaths: ['src/**', 'AGENTS.md'] }
    expect(await t.run({ item })).toMatchObject(paused('protected-path', /AGENTS\.md/))
    expect(t.log).toEqual(['build:initial'])
    await writeImplementationRecord(taskDir, 'decision', {
      kind: 'ack-protected-paths', by: 'h', subtaskId: 'T01', paths: ['AGENTS.md']
    })
    expect(await t.run({ item })).toMatchObject({ status: 'landed' })
    expect(t.log).toEqual(['hooks', 'checks', 'review:p1'])
  })

  it('lands a no-op only with a reason', async () => {
    const t = await setupRunner({ steps: [{}, { report: { noChangeReason: 'Already done.' } }] })
    expect(await t.run()).toMatchObject({ status: 'landed', record: { patchId: null } })
    expect(t.log).toEqual(['build:initial', 'build:resume', 'hooks', 'checks', 'review:p1'])
  })

  it('reports an unavailable sandbox as a pause, and lets other errors through', async () => {
    const unavailable = () => {
      throw new SandboxUnavailableError('No sandbox.', 'Start Docker.')
    }
    const broken = () => {
      throw new Error('boom')
    }
    const t = await setupRunner({ steps: [{ before: unavailable }, { before: broken }] })
    expect(await t.run()).toMatchObject(paused('sandbox-unavailable'))
    await expect(t.run()).rejects.toThrow('boom')
  })
})

describe('createSubtaskRunner reviews', () => {
  it('revises for the rejecting pass and never repeats an approved one', async () => {
    const t = await setupRunner({
      steps: [NEW, { ...NEWER, report: { findingsLedgerEntries: [fixes('F-build-01')] } }],
      verdicts: ['approve', 'MAJOR', 'approve']
    })
    expect(await t.run({ passes: [pass('p1'), pass('p2')] })).toMatchObject({ status: 'landed' })
    expect(t.log).toEqual([
      'build:initial', 'hooks', 'checks', 'review:p1', 'review:p2',
      'build:review-revision', 'hooks', 'checks', 'review:p2'
    ])
    expect(t.requests[1]).toMatchObject({ passId: 'p2', openFindings: [{ id: 'F-build-01' }] })
  })

  it('pauses when the revision rounds of a pass are used', async () => {
    const t = await setupRunner({ steps: [NEW], verdicts: ['BLOCKER'] })
    expect(await t.run({ passes: [pass('p1', 0)] })).toMatchObject({
      ...paused('review-blocked', /All 0 revision/),
      reason: { evidencePaths: ['T01/review-01.json', 'T01/build-01.json'] }
    })
  })

  it('gives one findings ledger retry, paid by the pass', async () => {
    const steps = [NEW, NEWER, { report: { findingsLedgerEntries: [fixes('F-build-01')] } }]
    const t = await setupRunner({ steps, verdicts: ['MAJOR', 'approve'] })
    expect(await t.run({ passes: [pass('p1', 2)] })).toMatchObject({ status: 'landed' })
    expect(t.log.filter((l) => l.startsWith('build'))).toEqual([
      'build:initial', 'build:review-revision', 'build:findings-ledger-retry'
    ])
    expect(t.requests[2]!.feedback).toContain('F-build-01')
  })

  it('pauses when no round is left for a findings ledger retry', async () => {
    const t = await setupRunner({ steps: [NEW, NEWER], verdicts: ['MAJOR'] })
    expect(await t.run()).toMatchObject(paused('review-blocked', /F-build-01/))
    expect(t.log.at(-1)).toBe('build:review-revision')
  })

  it.each(['agent-unavailable', 'approval-changed', 'resource-limit'] as const)(
    'passes on %s from a reviewer without a revision',
    async (reason) => {
      const t = await setupRunner({ steps: [NEW], verdicts: [gateFailure({ reason, repairable: false })] })
      expect(await t.run()).toMatchObject(paused(reason))
      expect(t.requests).toHaveLength(1)
    }
  )
})

describe('buildCommitMessage', () => {
  it('wraps the summary and keeps the subject on one line', () => {
    const message = buildCommitMessage({ kind: 'subtask', title: 'Add\nthings' }, 'word '.repeat(40))
    const [subject, blank, ...body] = message.split('\n')
    expect([subject, blank]).toEqual(['feat: Add things', ''])
    expect(Math.max(...body.map((l) => l.length))).toBeLessThanOrEqual(72)
  })
})
