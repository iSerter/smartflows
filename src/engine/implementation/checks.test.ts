import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createFakeSandboxDriver,
  fakeShellResult,
  type FakeExecOutcome,
  type FakeSandboxDriver
} from '../../sandbox/drivers/fake'
import type { SandboxSpec } from '../../sandbox/types'
import type { BuildRecord } from '../../schemas/implementation'
import {
  combineCheckCommands,
  createCheckRunner,
  resolveCheckTarget,
  runBaselineChecks,
  type CreateCheckRunnerOptions
} from './checks'
import type { PhaseSessionOpener, RunContext } from './contracts'
import { HardenedGit } from './gitPlumbing'
import { loadImplementationRecords } from './records'
import { DependencySetupError } from './setup'

let root: string
let tmp: string
let repo: string
let taskDir: string
let git: HardenedGit
let tree: string
let driver: FakeSandboxDriver
let commands: string[]
let unsandboxed = false
let sessions = 0
const signal = new AbortController().signal
const ctx = {
  slug: 'demo',
  runId: 'run-01',
  graphSha256: 'a'.repeat(64),
  configHash: 'b'.repeat(64)
} as RunContext

const sh = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

const openSession: PhaseSessionOpener = async (request) => {
  const session = await driver.open({
    ...request,
    runId: 'run-01',
    sessionId: `s${++sessions}`,
    resources: { cpus: 1, memoryMb: 512, pids: 100 },
    image: null
  })
  return unsandboxed ? { ...session, unsandboxed } : session
}

type Reply = { exitCode?: number; output?: string } & Pick<FakeExecOutcome, 'status'>

function script(reply: (command: string, spec: SandboxSpec) => Reply | void): void {
  driver.setScript((spec, _cmd, { request }) => {
    if (request?.op !== 'shell') throw new Error('unexpected request')
    commands.push(request.command)
    expect(request).toMatchObject({ proxyUrl: null, repository: { baseTreeSha: tree } })
    const { status, exitCode, output } = reply(request.command, spec) ?? {}
    return {
      status,
      frames: [
        ...(output ? [{ t: 'output' as const, stream: 'stdout' as const, data: output }] : []),
        fakeShellResult(exitCode)
      ]
    }
  })
}

const runner = (over: Partial<CreateCheckRunnerOptions> = {}) =>
  createCheckRunner({
    taskDir,
    git,
    sandbox: { checkTimeoutMinutes: 2 },
    openSession,
    workRootDir: path.join(tmp, 'work'),
    ...over
  })

const input = (list: string[], abort = signal) => ({
  ctx,
  scopeId: 'T01',
  kind: 'subtask' as const,
  buildId: 'build-01',
  treeSha: tree,
  codeTreeSha: tree,
  commands: list,
  signal: abort
})
const records = () => loadImplementationRecords(taskDir).check

// Trees never change, so one repository serves every test.
beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-checks-')))
  repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  sh('init', '-q', '-b', 'main')
  fs.writeFileSync(path.join(repo, '.gitignore'), 'dist/\n')
  fs.writeFileSync(path.join(repo, 'a.ts'), 'a\n')
  sh('add', '-A')
  sh('-c', 'user.name=T', '-c', 'user.email=t@localhost', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base')
  // Built output that is ignored, so it exists in the directory but in no tree.
  fs.mkdirSync(path.join(repo, 'dist'))
  fs.writeFileSync(path.join(repo, 'dist/out.js'), 'stale')
  tree = sh('rev-parse', 'HEAD^{tree}')
  git = await HardenedGit.open(repo)
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(root, 'test-'))
  taskDir = path.join(tmp, 'subtask')
  fs.mkdirSync(taskDir)
  driver = createFakeSandboxDriver({ imageDigest: 'sha256:img' })
  commands = []
  unsandboxed = false
  script(() => {})
})

describe('check runner', () => {
  it('runs each command once, in order, without network on a clean copy plus dependencies', async () => {
    const list = combineCheckCommands(['lint', 'test'], ['test', ' ', 'test -u'])
    expect(list).toEqual(['lint', 'test', 'test -u'])
    let files: string[] = []
    script((_c, spec) => void (files = fs.readdirSync(spec.treePath).sort()))
    const res = await runner({
      provisionDependencies: async ({ dir, treeSha }) => {
        expect(treeSha).toBe(tree)
        expect(driver.live.size).toBe(0)
        fs.mkdirSync(path.join(dir, 'node_modules'))
      }
    }).run(input([...list, 'lint']))

    expect(commands).toEqual(list)
    expect(files).toEqual(['.gitignore', 'a.ts', 'node_modules'])
    expect(driver.specs).toHaveLength(1)
    expect(driver.specs[0]).toMatchObject({ phase: 'checks', network: { kind: 'none' }, timeoutMs: 180_000 })
    expect(driver.live.size).toBe(0)
    expect(fs.existsSync(driver.specs[0]!.treePath)).toBe(false)
    expect(res).toMatchObject({
      ok: true,
      recordPath: 'T01/check-01.json',
      record: {
        kind: 'subtask',
        runId: 'run-01',
        buildId: 'build-01',
        treeSha: tree,
        graphSha256: ctx.graphSha256,
        configHash: ctx.configHash,
        imageDigest: 'sha256:img',
        passed: true,
        failureFingerprint: null
      }
    })
    expect(records()[0]!.unsandboxed).toBeUndefined()
  })

  it('fails when a check needs a file that only exists as ignored output', async () => {
    script((_c, spec) => ({ exitCode: fs.existsSync(path.join(spec.treePath, 'dist/out.js')) ? 0 : 1 }))
    expect(await runner().run(input(['use dist']))).toMatchObject({ ok: false, repairable: true })
  })

  it('reports every failure, redacts output and keeps one fingerprint per failure', async () => {
    let attempt = 0
    script((command, spec) => {
      if (command === 'ok') return
      if (command === 'types') return { exitCode: 2, output: 'TS2322' }
      attempt += 1
      const value = attempt < 3 ? 'expected 1' : 'expected 9'
      return { exitCode: 1, output: `${spec.treePath}/a.ts ${value} (${attempt}2ms)\nAPI_TOKEN=hunter2-${attempt}\n` }
    })
    const fail = async () => {
      const res = await runner().run(input(['test', 'ok', 'types']))
      if (res.ok) throw new Error('expected a failure')
      return res
    }
    const [first, second, third] = [await fail(), await fail(), await fail()]
    expect(commands.slice(0, 3)).toEqual(['test', 'ok', 'types'])
    expect(first).toMatchObject({
      reason: 'checks-failed',
      repairable: true,
      evidencePaths: ['T01/check-01.json']
    })
    expect(first.repairMessage).toContain('expected 1')
    expect(first.repairMessage).toContain('TS2322')
    expect(JSON.stringify([first, records()])).not.toContain('hunter2')
    expect(second.fingerprint).toBe(first.fingerprint)
    expect(records().map((r) => r.failureFingerprint)).toEqual([first, second, third].map((f) => f.fingerprint))
    expect(third.fingerprint).not.toBe(first.fingerprint)
  })

  it('gives the same failure the same fingerprint in a new directory', async () => {
    let n = 0
    script((_c, spec) => ({ exitCode: 1, output: `${spec.treePath}/a.ts broke after ${++n}.5s (pid ${n})` }))
    const prints = []
    for (let i = 0; i < 2; i++) {
      const res = await runner().run(input(['test']))
      prints.push(res.ok ? null : res.fingerprint)
    }
    expect(prints[0]).toMatch(/^[0-9a-f]{64}$/)
    expect(prints[1]).toBe(prints[0])
  })

  it.each([
    ['timed-out', 'timed-out'],
    ['resource-killed', 'resource-killed']
  ] as const)('stops at a %s command as a resource limit', async (status, recorded) => {
    script((command) => (command === 'slow' ? { status } : undefined))
    const res = await runner().run(input(['first', 'slow', 'never']))
    expect(res).toMatchObject({ ok: false, reason: 'resource-limit', repairable: false })
    expect(res).not.toHaveProperty('repairMessage')
    expect(commands).toEqual(['first', 'slow'])
    expect(records()[0]).toMatchObject({
      passed: false,
      results: [{ status: 'passed' }, { status: recorded, exitCode: null }]
    })
    expect(driver.live.size).toBe(0)
  })

  it('keeps a cancelled run out of the records', async () => {
    const stop = new AbortController()
    script(() => void stop.abort())
    const res = await runner().run(input(['test', 'never'], stop.signal))
    expect(res).toMatchObject({ ok: false, reason: 'resource-limit', repairable: false })
    expect(commands).toEqual(['test'])
    expect(records()).toEqual([])
    await expect(runner().run(input(['test'], stop.signal))).rejects.toThrow()
  })

  it('lets sandbox failures through without a record', async () => {
    const down: PhaseSessionOpener = async () => {
      throw new Error('no docker')
    }
    await expect(runner({ openSession: down }).run(input(['test']))).rejects.toThrow('no docker')
    driver.setScript(() => ({ exitCode: 1 }))
    await expect(runner().run(input(['test']))).rejects.toThrow('The sandbox failed')
    expect(records()).toEqual([])
    expect(driver.live.size).toBe(0)
  })

  it('records a failed dependency setup as the failing command', async () => {
    const provisionDependencies = async () => {
      throw new DependencySetupError(
        {
          ok: false,
          reason: 'checks-failed',
          message: 'setup',
          evidencePaths: [],
          repairable: true,
          repairMessage: 'fix it',
          fingerprint: 'f'
        },
        { command: 'install', status: 'failed', exitCode: 1, durationMs: 1, outputTail: '' },
        { imageDigest: 'sha256:img', unsandboxed: false }
      )
    }
    expect(await runner({ provisionDependencies }).run(input(['test']))).toMatchObject({
      ok: false,
      repairMessage: 'fix it',
      evidencePaths: ['T01/check-01.json']
    })
    expect(records()[0]).toMatchObject({ passed: false, results: [{ command: 'install' }], failureFingerprint: 'f' })
    expect(driver.specs).toEqual([])
  })

  it('passes without a sandbox when there is nothing to run, and marks unsandboxed runs', async () => {
    expect(await runner().run(input([]))).toMatchObject({ ok: true, record: { results: [], passed: true } })
    expect(driver.specs).toEqual([])
    unsandboxed = true
    expect(await runner().run(input(['test']))).toMatchObject({ ok: true, record: { unsandboxed: true } })
  })

  it('turns a failing base into baseline-red', async () => {
    script(() => ({ exitCode: 1 }))
    const baseline = { ctx, treeSha: tree, codeTreeSha: tree, commands: ['test'], signal }
    const red = await runBaselineChecks(runner(), baseline)
    expect(red).toMatchObject({ ok: false, reason: 'baseline-red', repairable: false })
    expect(red).not.toHaveProperty('repairMessage')
    expect(records()[0]).toMatchObject({ kind: 'baseline', scopeId: 'baseline' })
    script(() => ({ status: 'timed-out' }))
    expect(await runBaselineChecks(runner(), baseline)).toMatchObject({ reason: 'resource-limit' })
  })
})

describe('resolveCheckTarget', () => {
  it('uses the tip for landed scopes and the current checkpoint otherwise', async () => {
    const checkpointRef = HardenedGit.checkpointRef('demo', 'T01', 'build-01')
    await git.createCheckpoint({ ref: checkpointRef, treeSha: tree, baseCommitSha: sh('rev-parse', 'HEAD') })
    const build = { id: 'build-01', scopeId: 'T01', status: 'completed', treeSha: tree, codeTreeSha: tree, checkpointRef } as BuildRecord
    const later = { ...build, id: 'build-02', status: 'failed' } as BuildRecord
    const tip = 'c'.repeat(40)
    const resolve = (scopeId: string, landed: boolean, tipSha: string | null = tip) =>
      resolveCheckTarget({
        git,
        scopeId,
        landed,
        records: { build: [build, later] },
        gitFacts: { branch: 'smartflows/demo', tipTreeSha: tipSha, tipCodeTreeSha: tipSha }
      })
    expect(await resolve('T01', true)).toMatchObject({ source: 'integration-tip', treeSha: tip, build: null })
    expect(await resolve('T01', false)).toMatchObject({ source: 'checkpoint', treeSha: tree, build: { id: 'build-01' } })
    expect(await resolve('T02', false)).toMatchObject({ ok: false })
    expect(await resolve('W0', true, null)).toMatchObject({ ok: false })
    await git.deleteCheckpoint(checkpointRef)
    expect(await resolve('T01', false)).toMatchObject({ ok: false })
  })
})
