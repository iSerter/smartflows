import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import { loadLiveRuns } from '../locks'
import { SLUG as slug, installLandingFixture, put, repo, sh, tmp } from './testing/landingFixture'
import { hashPrimaryCheckout, node, setupEngine, threeWaves } from './testing/fixtures'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
const CHILD = fileURLToPath(new URL('./testing/crashChild.ts', import.meta.url))

function runAndDie(homeDir: string, killAt: string): void {
  const child = spawnSync(
    process.execPath,
    ['--import', TSX, CHILD, repo, homeDir, slug, killAt],
    { encoding: 'utf-8', timeout: 60_000 }
  )
  expect({ signal: child.signal, stdout: child.stdout, stderr: child.stderr }).toEqual({
    signal: 'SIGKILL', stdout: '', stderr: ''
  })
}

const landingCommits = (): string[] =>
  sh(['log', '--format=%(trailers:key=SmartFlows-Subtask,valueonly,separator=%x2C)', 'smartflows/demo'])
    .split('\n')
    .filter(Boolean)

describe('killed without cleanup', () => {
  // The number of builds a resumed run may still need.
  const LOCAL: Array<[string, number]> = [
    ['record:run', 1],
    ['build', 1],
    ['checkpoint', 1],
    ['record:build', 0],
    ['record:check', 0],
    ['record:review', 0],
    ['commit', 0],
    ['ref', 0],
    ['record:landing', 0],
    ['record:gate', 0]
  ]
  const GITHUB: typeof LOCAL = [['commit', 0], ['ref', 0], ['record:landing', 0]]

  const recover = async (killAt: string, builds: number, worktree: boolean) => {
    const t = await setupEngine({ subtasks: [node('T01', 0)], worktree })
    put('src/a.ts', 'my unfinished edit\n')
    const before = hashPrimaryCheckout()
    runAndDie(t.homeDir, killAt)
    expect(hashPrimaryCheckout()).toBe(before)

    const { state } = await t.engine.getTaskStatus(slug)
    expect(loadLiveRuns(t.taskDir)).toEqual([])
    expect(state.implementation).toMatchObject({ running: false })
    await t.engine.reapSandboxes()
    const owners = path.join(t.homeDir, 'sandbox', 'owners')
    expect(fs.existsSync(owners) ? fs.readdirSync(owners) : []).toEqual([])

    expect(await t.engine.runImplement({ slug, resume: true })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).toHaveLength(builds)
    expect(landingCommits()).toEqual(['T01'])
    expect(t.records().landing).toHaveLength(1)
    expect(sh(['show', 'smartflows/demo:src/T01.ts'])).toBe('T01')
    if (worktree) {
      expect(fs.readFileSync(path.join(t.root, 'src/T01.ts'), 'utf-8')).toBe('T01\n')
      expect(sh(['status', '--porcelain', '--', ':!tasks'], t.root)).toBe('')
    }
    expect(hashPrimaryCheckout()).toBe(before)
  }

  it.each(LOCAL)('at %s, a local task resumes with %i build(s)', (killAt, builds) =>
    recover(killAt, builds, false)
  )
  it.each(GITHUB)('at %s, a GitHub task resumes with %i build(s)', (killAt, builds) =>
    recover(killAt, builds, true)
  )
})

describe('records and branch', () => {
  it('rebuilds a missing or broken index', async () => {
    const t = await setupEngine({ subtasks: threeWaves().slice(0, 3) })
    await t.engine.runImplement({ slug, wave: 0 })
    const index = path.join(t.taskDir, 'data/04-implementation/index.json')
    fs.writeFileSync(index, '{ broken')
    expect((await t.engine.getTaskStatus(slug)).state.implementation!.landedSubtaskIds).toEqual(['T01'])
    await t.engine.runImplement({ slug, subtaskId: 'T02' })
    fs.rmSync(index)
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).toEqual(['T01', 'T02', 'T03'])
    const { records } = JSON.parse(fs.readFileSync(index, 'utf-8'))
    expect(records.filter((r: { kind: string }) => r.kind === 'landing')).toHaveLength(3)
  })

  it('runs only the final gate again after a human commit', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)], implementation: { checks: ['lint'] } })
    await t.engine.runImplement({ slug })
    const clone = path.join(tmp, 'clone')
    sh(['clone', '-q', '-b', 'smartflows/demo', repo, clone])
    put('src/human.ts', 'human\n', clone)
    sh(['add', '-A'], clone)
    sh(['-c', 'user.name=H', '-c', 'user.email=h@localhost', 'commit', '-qm', 'by hand'], clone)
    sh(['push', '-q', 'origin', 'smartflows/demo'], clone)
    expect((await t.engine.getTaskStatus(slug)).state.badge).not.toBe('READY_TO_MERGE')

    t.log.length = 0
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.log).toEqual(['checks:lint', 'review:W0'])
  })
})
