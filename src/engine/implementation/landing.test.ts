import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { snapshotPrimaryState } from '../../github/testing/gitFixtures'
import { writeJsonAtomic } from '../utils'
import type { GateFailure } from './contracts'
import { recoverLandings, type LandingStep } from './landing'
import { loadImplementationRecords, writeStopRequest } from './records'
import {
  BRANCH,
  GRAPH,
  installLandingFixture,
  passingGates,
  repo,
  sh,
  startRun,
  taskDir
} from './testing/landingFixture'

installLandingFixture()

const landings = () => loadImplementationRecords(taskDir).landing
const subjects = () => sh(['log', '--format=%s', `main..${BRANCH}`]).split('\n').filter(Boolean)

describe('landing on an unmoved tip', () => {
  it('uses the verified tree, needs no gate or remote, and leaves the checkout alone', async () => {
    const run = await startRun()
    const req = await run.build('T01', { 'src/b.ts': 'b\n' })
    const before = snapshotPrimaryState(repo)
    const gates = passingGates()
    const res = await run.lander().land(req(gates, 'feat: b\n\nSmartFlows-Subtask: T99'))
    expect(res).toMatchObject({
      ok: true,
      record: { id: 'landing-01', scopeId: 'T01', rebased: false, parentSha: run.ctx.baseSha }
    })
    expect(gates.recheck).not.toHaveBeenCalled()
    expect(sh(['show', `${BRANCH}:src/b.ts`])).toBe('b')
    const body = sh(['log', '-1', '--format=%B', BRANCH])
    expect(body).toContain('SmartFlows-Subtask: T01')
    expect(body).not.toContain('T99')
    expect(snapshotPrimaryState(repo)).toEqual(before)

    // Asking again returns the same landing.
    expect(await run.lander().land(req(gates))).toMatchObject({ ok: true, record: { id: 'landing-01' } })
    expect(subjects()).toEqual(['feat: b'])
  })

  it('lands a build without changes as an empty commit', async () => {
    const run = await startRun()
    const req = await run.build('T01', {})
    expect(await run.lander().land(req(passingGates()))).toMatchObject({
      ok: true, record: { patchId: null }
    })
    expect(subjects()).toHaveLength(1)
  })

  it('stops for a changed approval, a changed graph and a stop request', async () => {
    const run = await startRun()
    const req = (await run.build('T01', { 'src/b.ts': 'b\n' }))(passingGates())
    const plan = path.join(taskDir, '02-master-plan.md')
    fs.appendFileSync(plan, 'edit\n')
    expect(await run.lander().land(req)).toMatchObject({ ok: false, reason: 'approval-changed' })
    fs.writeFileSync(plan, '# Plan\n')
    writeJsonAtomic(path.join(taskDir, 'data/03-task-graph.json'), { ...GRAPH, generatedAt: 'later' })
    expect(await run.lander().land(req)).toMatchObject({ ok: false, reason: 'approval-changed' })
    writeStopRequest(taskDir)
    expect(await run.lander().land(req)).toMatchObject({ ok: false, reason: 'stopped' })
    expect(run.tip()).toBe(run.ctx.baseSha)
  })

  it('pauses instead of creating an unsigned commit', async () => {
    const run = await startRun()
    const req = await run.build('T01', { 'src/b.ts': 'b\n' })
    sh(['config', 'commit.gpgSign', 'true'])
    sh(['config', 'gpg.program', '/usr/bin/false'])
    expect(await run.lander().land(req(passingGates()))).toMatchObject({
      ok: false, reason: 'hook-blocked', repairable: false
    })
    expect(run.tip()).toBe(run.ctx.baseSha)
    expect(landings()).toEqual([])
  })
})

describe('landing on a moved tip', () => {
  const pkg = (over: Record<string, number>) =>
    `${JSON.stringify({ a: 1, b: 1, c: 1, d: 1, e: 1, ...over }, null, 2)}\n`

  it('merges a hot file, runs the gates again and carries an unchanged review', async () => {
    const run = await startRun()
    const first = await run.build('T01', { 'package.json': pkg({ a: 2 }) })
    const second = await run.build('T02', { 'src/c.ts': 'c\n' })
    const third = await run.build('T02', { 'package.json': pkg({ e: 2 }) })
    await run.lander().land(first(passingGates()))

    const gates = passingGates()
    expect(await run.lander().land(second(gates))).toMatchObject({
      ok: true, record: { rebased: true, reviewCarriedOver: true }
    })
    expect(gates.recheck).toHaveBeenCalledWith(expect.objectContaining({ setupChanged: true }))
    expect(gates.rereview).not.toHaveBeenCalled()

    expect(await run.lander().land(third(passingGates()))).toMatchObject({ ok: true })
    expect(JSON.parse(sh(['show', `${BRANCH}:package.json`]))).toMatchObject({ a: 2, e: 2 })
  })

  it('reviews again when a gate changed the patch, and stops when a gate fails', async () => {
    const run = await startRun()
    const first = await run.build('T01', { 'src/b.ts': 'b\n' })
    const second = await run.build('T02', { 'src/c.ts': 'c\n' })
    const reformatted = await run.build('T02', { 'src/b.ts': 'b\n', 'src/c.ts': 'C\n' })
    await run.lander().land(first(passingGates()))

    const failure: GateFailure = {
      ok: false, reason: 'checks-failed', message: 'red', evidencePaths: [], repairable: true
    }
    const gates = passingGates()
    gates.recheck.mockResolvedValueOnce(failure)
    expect(await run.lander().land(second(gates))).toEqual(failure)
    expect(landings()).toHaveLength(1)

    const { treeSha } = reformatted(gates).candidate
    gates.recheck.mockResolvedValueOnce({ ok: true, treeSha })
    expect(await run.lander().land(second(gates))).toMatchObject({
      ok: true, record: { treeSha, reviewCarriedOver: false }
    })
    expect(gates.rereview).toHaveBeenCalledTimes(1)
  })

  it('reports a conflict and never resolves it', async () => {
    const run = await startRun()
    const first = await run.build('T01', { 'src/a.ts': 'one\n' })
    const second = await run.build('T02', { 'src/a.ts': 'two\n' })
    await run.lander().land(first(passingGates()))
    const tip = run.tip()
    expect(await run.lander().land(second(passingGates()))).toMatchObject({
      ok: false, reason: 'rebase-conflict', message: expect.stringContaining('src/a.ts')
    })
    expect(run.tip()).toBe(tip)
  })

  it('retries when the tip gains a commit, and stops when history is rewritten', async () => {
    const run = await startRun()
    const req = await run.build('T01', { 'src/b.ts': 'b\n' })
    const tree = sh(['rev-parse', 'main^{tree}'])
    const extra = sh(['commit-tree', tree, '-p', 'main', '-m', 'docs'])
    const orphan = sh(['commit-tree', tree, '-m', 'rewritten'])
    const move = (sha: string) => {
      let done = false
      return (step: LandingStep) => {
        if (step !== 'commit-created' || done) return
        done = true
        sh(['update-ref', `refs/heads/${BRANCH}`, sha])
      }
    }
    expect(await run.lander(move(orphan)).land(req(passingGates()))).toMatchObject({
      ok: false, reason: 'branch-diverged'
    })
    sh(['update-ref', `refs/heads/${BRANCH}`, run.ctx.baseSha])
    const gates = passingGates()
    expect(await run.lander(move(extra)).land(req(gates))).toMatchObject({
      ok: true, record: { rebased: true, parentSha: extra }
    })
    // The commit added no code, so nothing had to run again.
    expect(gates.recheck).not.toHaveBeenCalled()
    expect(subjects()).toEqual(['feat: T01', 'docs'])
  })
})

describe('landing an integration fix without changes', () => {
  async function noOpFix(run: Awaited<ReturnType<typeof startRun>>) {
    const req = (await run.build('T02', {}))(passingGates(), 'fix: nothing')
    return { ...req, item: { ...req.item, kind: 'integration-fix' as const, subtaskSpecSha256: null as never } }
  }

  it('records the tip without a commit, and a retry finds that record', async () => {
    const run = await startRun()
    const req = await noOpFix(run)
    const first = await run.lander().land(req)
    expect(first).toMatchObject({
      ok: true,
      record: { noOp: true, patchId: null, commitSha: run.ctx.baseSha, parentSha: run.ctx.baseSha }
    })
    expect(run.tip()).toBe(run.ctx.baseSha)
    expect(await run.lander().land(req)).toEqual(first)
    expect(landings()).toHaveLength(1)
  })

  it('does not hide a real commit at the same tip that needs recovery', async () => {
    const run = await startRun()
    const real = await run.build('T01', { 'src/b.ts': 'b\n' })
    const crash = (step: LandingStep): void => {
      if (step === 'branch-updated') throw new Error('crash')
    }
    await expect(run.lander(crash).land(real(passingGates()))).rejects.toThrow('crash')
    expect(await run.lander().land(await noOpFix(run))).toMatchObject({ record: { noOp: true } })
    const { recovered } = await recoverLandings({ ...run.landerOptions, slug: run.ctx.slug, graph: GRAPH })
    expect(recovered).toMatchObject([{ scopeId: 'T01', recovered: true, commitSha: run.tip() }])
  })
})
