import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { recoverLandings, type LandingStep } from './landing'
import { loadImplementationRecords } from './records'
import {
  BRANCH,
  GRAPH,
  SLUG,
  addTaskWorktree,
  installLandingFixture,
  passingGates,
  put,
  repo,
  sh,
  startRun,
  taskDir,
  tmp
} from './testing/landingFixture'

installLandingFixture()

const landings = () => loadImplementationRecords(taskDir).landing
const subjects = () => sh(['log', '--format=%s', `main..${BRANCH}`]).split('\n').filter(Boolean)

describe('crash recovery', () => {
  const crashAt = (at: LandingStep) => (step: LandingStep) => {
    if (step === at) throw new Error(`crash at ${at}`)
  }

  for (const step of ['commit-created', 'branch-updated'] as const) {
    it(`lands exactly once after a crash at ${step}`, async () => {
      const run = await startRun()
      const req = (await run.build('T01', { 'src/b.ts': 'b\n' }))(passingGates())
      await expect(run.lander(crashAt(step)).land(req)).rejects.toThrow('crash')
      expect(landings()).toEqual([])

      const recover = () => recoverLandings({ ...run.landerOptions, slug: SLUG, graph: GRAPH })
      const moved = step === 'branch-updated'
      expect((await recover()).recovered).toHaveLength(moved ? 1 : 0)
      expect((await recover()).recovered).toEqual([])
      expect(await run.lander().land(req)).toMatchObject({ ok: true, record: { recovered: moved } })
      expect(subjects()).toEqual(['feat: T01'])
      expect(landings()).toHaveLength(1)
    })
  }

  it('does not count a landing of an earlier spec or an unknown build', async () => {
    const run = await startRun()
    const req = (await run.build('T01', { 'src/b.ts': 'b\n' }))(passingGates())
    await expect(run.lander(crashAt('branch-updated')).land(req)).rejects.toThrow('crash')
    const [t1, t2] = GRAPH.subtasks
    const graph = { ...GRAPH, subtasks: [{ ...t1!, title: 'Changed' }, t2!] }
    const changed = await recoverLandings({ ...run.landerOptions, slug: SLUG, graph })
    expect(changed).toMatchObject({ recovered: [], warnings: [expect.stringContaining('T01')] })

    fs.rmSync(path.join(taskDir, 'data/04-implementation'), { recursive: true })
    const unknown = await recoverLandings({ ...run.landerOptions, slug: SLUG, graph: GRAPH })
    expect(unknown).toMatchObject({ recovered: [], warnings: [expect.stringContaining('no record')] })
  })
})

describe('GitHub worktree', () => {
  it('fast-forwards files and index without hooks, keeping task artifacts', async () => {
    const dir = addTaskWorktree()
    const sentinel = path.join(tmp, 'hook-ran')
    for (const hook of ['post-checkout', 'post-merge', 'reference-transaction', 'post-index-change']) {
      put(`.git/hooks/${hook}`, `#!/bin/sh\ntouch '${sentinel}'\n`)
      fs.chmodSync(path.join(repo, '.git/hooks', hook), 0o755)
    }
    const run = await startRun(dir)
    put('tasks/demo/note.md', 'local\n', dir)
    const req = await run.build('T01', { 'src/a.ts': 'new\n', 'src/b.ts': 'b\n' })
    expect(await run.lander().land(req(passingGates()))).toMatchObject({ ok: true })
    expect(fs.existsSync(sentinel)).toBe(false)
    expect(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf-8')).toBe('new\n')
    expect(sh(['status', '--porcelain'], dir)).toBe('?? tasks/')
  })

  it('refuses a dirty worktree and one with a merge in progress', async () => {
    const dir = addTaskWorktree()
    const run = await startRun(dir)
    const req = (await run.build('T01', { 'src/b.ts': 'b\n' }))(passingGates())
    put('src/a.ts', 'edited\n', dir)
    const land = () => run.lander().land(req)
    const dirty = { ok: false, reason: 'branch-diverged', message: expect.stringContaining('src/a.ts') }
    expect(await land()).toMatchObject(dirty)
    sh(['add', '-A'], dir)
    expect(await land()).toMatchObject(dirty)
    sh(['reset', '-q', '--hard'], dir)
    put(`.git/worktrees/${path.basename(dir)}/MERGE_HEAD`, `${run.ctx.baseSha}\n`)
    expect(await land()).toMatchObject({ message: expect.stringContaining('merge is in progress') })
    expect(run.tip()).toBe(run.ctx.baseSha)
  })

  it('finishes a fast-forward that a crash interrupted', async () => {
    const dir = addTaskWorktree()
    const run = await startRun(dir)
    const req = (await run.build('T01', { 'src/a.ts': 'new\n' }))(passingGates())
    const crash = run.lander((s) => {
      if (s === 'branch-updated') throw new Error('crash')
    })
    await expect(crash.land(req)).rejects.toThrow('crash')
    expect(sh(['status', '--porcelain'], dir)).not.toBe('')
    const res = await recoverLandings({ ...run.landerOptions, slug: SLUG, graph: GRAPH })
    expect(res).toMatchObject({ recovered: [{ scopeId: 'T01' }], warnings: [] })
    expect(sh(['status', '--porcelain'], dir)).toBe('')
    expect(fs.readFileSync(path.join(dir, 'src/a.ts'), 'utf-8')).toBe('new\n')
  })
})
