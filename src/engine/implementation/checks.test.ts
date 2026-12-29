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
import type { TaskGraphArtifact } from '../../schemas/artifacts'
import type { ImplementationConfig } from '../../schemas/config'
import type { BuildRecord, CheckRecord } from '../../schemas/implementation'
import { resolveEffectiveConfig } from '../../schemas/presets'
import {
  combineCheckCommands,
  createCheckRunner,
  findReusableCheck,
  requiredCheckCommands,
  resolveCheckTarget,
  runBaselineChecks,
  type CreateCheckRunnerOptions
} from './checks'
import type { PhaseSessionOpener, RunContext } from './contracts'
import { HardenedGit } from './gitPlumbing'
import { computeFinalGateConfigHash, computeGateConfigHash } from './hashing'
import { createEmptyRecords, loadImplementationRecords } from './records'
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
  fs.mkdirSync(path.join(repo, 'src'))
  fs.writeFileSync(path.join(repo, 'src/x.test.ts'), 't\n')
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
    expect(files).toEqual(['.gitignore', 'a.ts', 'node_modules', 'src'])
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

const failingTest = { exitCode: 1, output: ' FAIL  src/x.test.ts > adds\nAssertionError: nope\n' }

describe('check runner inputs', () => {
  it('records the given hash, the final mark and one fingerprint per failed command', async () => {
    script((command) => (command === 'ok' ? undefined : { exitCode: 1, output: command }))
    const res = await runner().run({
      ...input(['ok', 'a', 'b']),
      configHash: 'c'.repeat(64),
      final: true
    })
    if (res.ok) throw new Error('expected a failure')
    const [record] = records()
    expect(record).toMatchObject({ configHash: 'c'.repeat(64), final: true })
    expect(Object.keys(res.fingerprints!)).toEqual(['a', 'b'])
    expect(res.fingerprints!.a).not.toBe(res.fingerprints!.b)
    expect(record!.results.map((r) => r.failureFingerprint)).toEqual([
      undefined,
      res.fingerprints!.a,
      res.fingerprints!.b
    ])
    expect(record!.failureFingerprint).toBe(res.fingerprint)
  })

  const passed = (command: string) => ({
    command,
    status: 'passed' as const,
    exitCode: 0,
    durationMs: 1,
    outputTail: ''
  })

  it('copies reused results in the required order and runs only what is missing', async () => {
    const reuse = [{ scopeId: 'T01', checkId: 'check-07', results: [passed('test')] }]
    const res = await runner().run({ ...input(['test', 'slow']), reuse })
    expect(commands).toEqual(['slow'])
    expect(res).toMatchObject({
      ok: true,
      record: {
        results: [{ command: 'test' }, { command: 'slow' }],
        reused: [{ scopeId: 'T01', checkId: 'check-07', commands: ['test'] }]
      }
    })
  })

  it('opens no session when everything is reused', async () => {
    const reuse = [{ scopeId: 'T01', checkId: 'check-07', results: [passed('test')] }]
    expect(await runner().run({ ...input(['test']), reuse })).toMatchObject({ ok: true })
    expect(driver.specs).toEqual([])
  })
})

describe('flaky repeat', () => {
  const flakyOnce = () => {
    let n = 0
    script((command) => (command === 'test' && n++ === 0 ? failingTest : undefined))
  }
  const run = (over: object = {}) =>
    runner().run({ ...input(['lint', 'test']), changedPaths: ['a.ts'], ...over })

  it.each(['subtask', 'wave'] as const)('repeats only the failed command of a %s check', async (kind) => {
    flakyOnce()
    expect(await run({ kind })).toMatchObject({
      ok: true,
      record: {
        passed: true,
        failureFingerprint: null,
        results: [{ command: 'lint' }, { command: 'test', status: 'passed' }],
        flaky: [{ command: 'test', files: ['src/x.test.ts'], firstResult: { status: 'failed' } }]
      }
    })
    expect(commands).toEqual(['lint', 'test', 'test'])
    expect(driver.specs).toHaveLength(2)
    expect(driver.specs[1]!.treePath).not.toBe(driver.specs[0]!.treePath)
  })

  it('keeps the first result when the repeat fails too', async () => {
    let n = 0
    script((command) =>
      command === 'test' ? { ...failingTest, output: `${failingTest.output}run ${'ab'[n++]}\n` } : undefined
    )
    const res = await run()
    expect(res).toMatchObject({ ok: false, repairMessage: expect.stringContaining('run a') })
    expect(commands).toEqual(['lint', 'test', 'test'])
    expect(records()[0]!.flaky).toBeUndefined()
    expect(records()[0]!.results[1]!.outputTail).toContain('run a')
  })

  it.each([
    ['the scope touched the test file', { changedPaths: ['src/x.test.ts'] }],
    ['the changed paths are unknown', { changedPaths: undefined }],
    ['the check is manual', { kind: 'manual' }],
    ['the check is a baseline', { kind: 'baseline' }]
  ])('does not repeat when %s', async (_name, over) => {
    flakyOnce()
    expect(await run(over)).toMatchObject({ ok: false })
    expect(commands).toEqual(['lint', 'test'])
  })

  it('does not repeat when no file of the tree is named', async () => {
    script(() => ({ exitCode: 1, output: ' FAIL  src/gone.test.ts > x\n' }))
    await run()
    expect(commands).toEqual(['lint', 'test'])
  })

  it('does not repeat when one failed command names no test file', async () => {
    script((command) => (command === 'test' ? failingTest : { exitCode: 1, output: 'lint error\n' }))
    await run()
    expect(commands).toEqual(['lint', 'test'])
  })

  it('does not repeat without time for the first duration plus 30 seconds', async () => {
    flakyOnce()
    const short = runner({ sandbox: { checkTimeoutMinutes: 0.4 } })
    const res = await short.run({ ...input(['lint', 'test']), changedPaths: [] })
    expect(res).toMatchObject({ ok: false })
    expect(commands).toEqual(['lint', 'test'])
  })
})

describe('findReusableCheck', () => {
  const base = resolveEffectiveConfig({ version: 1 }).implementation
  const config: ImplementationConfig = { ...base, checks: ['lint', 'test'], finalChecks: ['slow'] }
  const gate = computeGateConfigHash(config)
  const finalHash = computeFinalGateConfigHash(config)
  const graph = { subtasks: [{ id: 'T01', wave: 0 }] } as TaskGraphArtifact
  const code = 'd'.repeat(40)
  const result = (command: string, status: 'passed' | 'failed' = 'passed') => ({
    command,
    status,
    exitCode: status === 'passed' ? 0 : 1,
    durationMs: 1,
    outputTail: ''
  })
  const record = (over: Partial<CheckRecord> = {}): CheckRecord => ({
    version: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    id: 'check-01',
    scopeId: 'T01',
    kind: 'subtask',
    runId: 'run-01',
    treeSha: code,
    codeTreeSha: code,
    graphSha256: ctx.graphSha256,
    configHash: gate,
    imageDigest: 'sha256:img',
    audit: null,
    results: [result('lint'), result('test'), result('verify')],
    passed: true,
    failureFingerprint: null,
    ...over
  })
  const find = (
    list: CheckRecord[],
    over: Partial<Parameters<typeof findReusableCheck>[0]> = {}
  ) =>
    findReusableCheck({
      records: { ...createEmptyRecords(), check: list },
      config,
      graph,
      wave: 0,
      ctx: { runId: 'run-01', graphSha256: ctx.graphSha256, unsandboxed: false },
      codeTreeSha: code,
      imageDigest: 'sha256:img',
      ...over
    })
  const local = { runId: 'run-01', graphSha256: ctx.graphSha256, unsandboxed: true }

  it('takes the checks of a subtask, without its own verify commands', () => {
    expect(find([record()])).toMatchObject([
      { scopeId: 'T01', checkId: 'check-01', results: [{ command: 'lint' }, { command: 'test' }] }
    ])
    expect(find([record({ unsandboxed: true })], { ctx: local })).toHaveLength(1)
  })

  it.each<[string, Partial<CheckRecord>, object?]>([
    ['another code tree', { codeTreeSha: 'e'.repeat(40) }],
    ['another task graph', { graphSha256: 'e'.repeat(64) }],
    ['another configuration', { configHash: 'e'.repeat(64) }],
    ['another environment', { unsandboxed: true }],
    ['another image', { imageDigest: 'sha256:other' }],
    ['an unknown image', { imageDigest: null }, { imageDigest: null }],
    ['another local run', { unsandboxed: true, runId: 'run-02' }, { ctx: local }],
    ['a failed record', { passed: false, results: [result('lint'), result('test', 'failed')] }],
    ['a missing command', { results: [result('lint')] }],
    ['another order', { results: [result('test'), result('lint')] }],
    ['a scope outside the wave', { scopeId: 'T09' }]
  ])('does not reuse from %s', (_name, over, params) => {
    expect(find([record(over)], params as never)).toEqual([])
  })

  it('does not reuse when a later record of the scope cannot be read, or failed', () => {
    const corrupt = { path: 'T01/check-02.json', kind: 'check' as const, scopeId: 'T01', number: 2, error: 'x' }
    expect(find([], { records: { ...createEmptyRecords(), check: [record()], corrupt: [corrupt] } })).toEqual([])
    expect(find([record(), record({ id: 'check-02', passed: false, results: [] })])).toEqual([])
  })

  it('never takes finalChecks from a record with the normal hash', () => {
    const all = [result('lint'), result('test'), result('slow')]
    const normal = record({ scopeId: 'W0', results: all })
    expect(find([normal]).flatMap((s) => s.results.map((r) => r.command))).toEqual(['lint', 'test'])
    const earlier = record({ scopeId: 'W0', results: all, configHash: finalHash, final: true })
    expect(find([earlier]).flatMap((s) => s.results.map((r) => r.command))).toEqual(['lint', 'test', 'slow'])
    // A wave that is not the last one has no final checks.
    const two = { subtasks: [{ id: 'T01', wave: 0 }, { id: 'T02', wave: 1 }] } as TaskGraphArtifact
    expect(find([earlier], { graph: two })).toEqual([])
  })

  it('lets a last wave with one subtask run only finalChecks, under the final hash', async () => {
    const source = record()
    const res = await runner().run({
      ...input(requiredCheckCommands(config, true)),
      scopeId: 'W0',
      kind: 'wave',
      configHash: finalHash,
      final: true,
      reuse: find([source])
    })
    expect(commands).toEqual(['slow'])
    expect(res).toMatchObject({
      ok: true,
      record: { configHash: finalHash, final: true, results: [{}, {}, {}] }
    })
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
