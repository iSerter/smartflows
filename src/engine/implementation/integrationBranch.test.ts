import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { getProcessStartTime } from '@iserter/cli-agents'
import { describe, expect, it } from 'vitest'
import { HardenedGit } from './gitPlumbing'
import {
  IntegrationWorktree,
  LandingLockTimeoutError,
  resolveIntegrationTarget,
  withLandingLock,
  withWaveBoundary
} from './integrationBranch'
import { createEmptyRecords } from './records'
import {
  BRANCH,
  SLUG,
  addTaskWorktree,
  installLandingFixture,
  passingGates,
  repo,
  sh,
  startRun,
  taskDir,
  tmp
} from './testing/landingFixture'

installLandingFixture()

const resolveFresh = async (worktree: { branch: string; worktreeDir: string } | null = null) =>
  resolveIntegrationTarget({
    git: await HardenedGit.open(repo),
    slug: SLUG,
    branchPrefix: 'smartflows/',
    records: createEmptyRecords(),
    worktree
  })

describe('resolveIntegrationTarget', () => {
  it('records the committed HEAD as base once, and keeps it when HEAD moves', async () => {
    const base = sh(['rev-parse', 'HEAD'])
    expect(await resolveFresh()).toMatchObject({
      ok: true, target: { mode: 'local', branch: BRANCH, baseSha: base, tipSha: null }
    })
    const run = await startRun()
    sh(['commit', '-q', '--allow-empty', '-m', 'user work'])
    expect(await run.resolve()).toMatchObject({ ok: true, target: { baseSha: base, tipSha: base } })
  })

  it('uses the indexed branch of a GitHub task', async () => {
    const worktreeDir = addTaskWorktree()
    expect(await resolveFresh({ branch: BRANCH, worktreeDir })).toMatchObject({
      ok: true, target: { mode: 'github', worktreeDir, tipSha: sh(['rev-parse', 'HEAD']) }
    })
  })

  it('stops for an unknown branch, a foreign checkout and rewritten history', async () => {
    sh(['branch', BRANCH])
    expect(await resolveFresh()).toMatchObject({ ok: false, reason: 'branch-diverged' })
    sh(['branch', '-D', BRANCH])

    const run = await startRun()
    const other = path.join(tmp, 'other')
    sh(['worktree', 'add', '-q', other, BRANCH])
    expect(await run.resolve()).toMatchObject({ ok: false, message: expect.stringContaining(other) })
    sh(['worktree', 'remove', other])

    await run.lander().land((await run.build('T01', { 'src/b.ts': 'b\n' }))(passingGates()))
    expect(await run.resolve()).toMatchObject({ ok: true })
    sh(['update-ref', `refs/heads/${BRANCH}`, run.ctx.baseSha])
    expect(await run.resolve()).toMatchObject({
      ok: false, message: expect.stringContaining('rewritten')
    })
    // Stopping never repairs the branch by itself.
    expect(run.tip()).toBe(run.ctx.baseSha)
  })

  it('refuses a repository without commits', async () => {
    const empty = path.join(tmp, 'empty')
    execFileSync('git', ['init', '-q', empty])
    const git = await HardenedGit.open(empty)
    await expect(
      resolveIntegrationTarget({
        git, slug: SLUG, branchPrefix: 'smartflows/', records: createEmptyRecords(), worktree: null
      })
    ).rejects.toThrow('no commits')
  })

  it('refuses a directory that is not a worktree of the repository', async () => {
    const foreign = path.join(tmp, 'foreign')
    fs.mkdirSync(foreign)
    fs.writeFileSync(path.join(foreign, '.git'), `gitdir: ${path.join(repo, '.git')}\n`)
    const git = await HardenedGit.open(repo)
    await expect(IntegrationWorktree.open(git, foreign, 'tasks')).rejects.toThrow('not a worktree')
  })
})

describe('withLandingLock', () => {
  const opts = () => ({ taskDir, slug: SLUG, pollMs: 5 })
  const lockPath = () => path.join(taskDir, '.smartflows', 'landing.lock')
  const writeLock = (pid: number, processStartTime: string) => {
    fs.mkdirSync(path.dirname(lockPath()), { recursive: true })
    fs.writeFileSync(
      lockPath(),
      JSON.stringify({ pid, processStartTime, nonce: 'other', acquiredAt: 'now' })
    )
  }

  it('runs one holder at a time and releases after an error', async () => {
    let active = 0
    let most = 0
    const work = (fail: boolean) =>
      withLandingLock(opts(), async (token) => {
        most = Math.max(most, ++active)
        await new Promise((r) => setTimeout(r, 5))
        expect(token.isHeld()).toBe(true)
        active--
        if (fail) throw new Error('x')
      })
    const results = await Promise.allSettled([0, 1, 2, 3, 4, 5].map((n) => work(n % 2 === 0)))
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3)
    expect(most).toBe(1)
    expect(fs.readdirSync(path.dirname(lockPath()))).toEqual([])
  })

  it('takes over from a dead owner but waits for a live one', async () => {
    writeLock(2 ** 30, 'long ago')
    expect(await withLandingLock(opts(), async () => 'ok')).toBe('ok')

    const child = spawn('sleep', ['30'])
    try {
      writeLock(child.pid!, getProcessStartTime(child.pid!) ?? '')
      await expect(
        withLandingLock({ ...opts(), timeoutMs: 40 }, async () => 'no')
      ).rejects.toThrow(LandingLockTimeoutError)
      const signal = AbortSignal.timeout(40)
      await expect(withLandingLock({ ...opts(), signal }, async () => 'no')).rejects.toThrow()
      expect(JSON.parse(fs.readFileSync(lockPath(), 'utf-8')).nonce).toBe('other')
    } finally {
      child.kill()
    }
  })

  it('keeps the lock until the milestone callback finished', async () => {
    const order: string[] = []
    const boundary = withWaveBoundary(
      opts(),
      async () => void order.push('gate'),
      async (_result, token) => {
        await new Promise((r) => setTimeout(r, 20))
        order.push(`milestone ${token.isHeld()}`)
      }
    )
    await new Promise((r) => setTimeout(r, 5))
    await Promise.all([boundary, withLandingLock(opts(), async () => void order.push('landing'))])
    expect(order).toEqual(['gate', 'milestone true', 'landing'])
  })
})
