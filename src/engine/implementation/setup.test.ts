import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createFakeSandboxDriver,
  createGate,
  fakeShellResult,
  type FakeSandboxDriver
} from '../../sandbox/drivers/fake'
import type { GuestFrame } from '../../sandbox/protocol'
import type { SandboxSpec } from '../../sandbox/types'
import type { PhaseSessionOpener } from './contracts'
import { HardenedGit, type TreeEntry } from './gitPlumbing'
import {
  createDependencySetup,
  DependencySetupError,
  evictDependencyCaches,
  listDependencyCaches,
  normalizeFailureOutput,
  type CreateDependencySetupOptions
} from './setup'

let root: string
let tmp: string
let repo: string
let cacheRootDir: string
let workRootDir: string
let git: HardenedGit
let base: string
let driver: FakeSandboxDriver
let sessions = 0
const signal = new AbortController().signal

const sh = (...args: string[]) =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function put(dir: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
  fs.writeFileSync(path.join(dir, rel), content)
}

/** The base tree with some files replaced. */
async function treeWith(files: Record<string, string>): Promise<string> {
  const edits: Array<[string, TreeEntry]> = []
  for (const [rel, input] of Object.entries(files)) {
    const sha = (await git.text(['hash-object', '-w', '--stdin'], { input })).trim()
    edits.push([rel, { mode: '100644', type: 'blob', sha }])
  }
  return git.editTree(base ?? git.emptyTreeSha, () => edits)
}

const openSession: PhaseSessionOpener = (request) =>
  driver.open({
    ...request,
    runId: 'run-01',
    sessionId: `s${++sessions}`,
    resources: { cpus: 1, memoryMb: 512, pids: 100 },
    image: null
  })

const output = (data: string): GuestFrame => ({ t: 'output', stream: 'stdout', data })
const commands: string[] = []

/** Installs one package that names the lockfile it was made from. */
const install = (spec: SandboxSpec): void => {
  put(spec.treePath, 'node_modules/dep/index.js', fs.readFileSync(path.join(spec.treePath, 'lock'), 'utf-8'))
  put(spec.treePath, 'elsewhere.txt', 'not cached')
}

function script(run: (spec: SandboxSpec, command: string) => GuestFrame[] | void | Promise<void>): void {
  driver.setScript(async (spec, _cmd, { request }) => {
    if (request?.op !== 'shell') throw new Error('unexpected request')
    commands.push(request.command)
    return { frames: (await run(spec, request.command)) ?? [fakeShellResult()] }
  })
}

function setupFor(
  over: Partial<CreateDependencySetupOptions> = {},
  setup: Partial<CreateDependencySetupOptions['config']['setup']> = {}
) {
  return createDependencySetup({
    git,
    config: {
      worktreeSetupCmd: 'install',
      setup: {
        timeoutMinutes: 5,
        cacheKeyFiles: ['package.json', 'lock'],
        cachePaths: ['node_modules'],
        lockfileCmd: 'relock',
        ...setup
      },
      sandbox: { setupAllowedHosts: ['registry.example'] } as never
    },
    environment: { driverId: 'fake', imageDigest: 'sha256:a', architecture: 'arm64' },
    openSession,
    trustedTreeShas: () => [base],
    scope: { slug: 'demo', scopeId: 'T01' },
    cacheRootDir,
    workRootDir,
    ...over
  })
}

/** Stands for a materialized tree. Provisioning only looks at what is in the way. */
const target = () => fs.mkdtempSync(path.join(tmp, 'target-'))
const dep = (dir: string) => path.join(dir, 'node_modules/dep/index.js')
const read = (p: string) => fs.readFileSync(p, 'utf-8')

// Trees never change, so one repository serves every test.
beforeAll(async () => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-setup-')))
  repo = path.join(root, 'repo')
  fs.mkdirSync(repo)
  sh('init', '-q', '-b', 'main')
  git = await HardenedGit.open(repo)
  base = await treeWith({ '.gitignore': 'node_modules/\n', 'package.json': '{}', lock: 'v1', 'src/a.ts': 'a' })
})

afterAll(() => fs.rmSync(root, { recursive: true, force: true }))

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(root, 'test-'))
  cacheRootDir = path.join(tmp, 'cache')
  workRootDir = path.join(tmp, 'work')
  driver = createFakeSandboxDriver()
  commands.length = 0
  script(install)
})

describe('dependency cache', () => {
  it('installs once in a credential-free setup session and hands out separate copies', async () => {
    const setup = setupFor()
    const [a, b] = [target(), target()]
    await setup.provision({ dir: a, treeSha: base, signal })
    expect(driver.specs).toHaveLength(1)
    expect(driver.specs[0]).toMatchObject({
      phase: 'setup',
      treeAccess: 'read-write',
      network: { kind: 'allowlist', hosts: ['registry.example'] },
      timeoutMs: 6 * 60_000
    })
    expect(driver.specs[0]!.treePath).not.toBe(a)
    expect(driver.live.size).toBe(0)
    expect(fs.existsSync(driver.specs[0]!.treePath)).toBe(false)
    expect(fs.existsSync(path.join(a, 'elsewhere.txt'))).toBe(false)

    fs.writeFileSync(dep(a), 'poisoned')
    await setup.provision({ dir: b, treeSha: base, signal })
    expect(read(dep(b))).toBe('v1')
    expect(driver.specs).toHaveLength(1)
  })

  it('fills the shared cache from the trusted tree, never from the built one', async () => {
    const built = await treeWith({ 'src/a.ts': 'builder change' })
    let seen = ''
    script((spec) => {
      seen = read(path.join(spec.treePath, 'src/a.ts'))
      install(spec)
    })
    await setupFor().provision({ dir: target(), treeSha: built, signal })
    expect(seen).toBe('a')
    expect(listDependencyCaches(cacheRootDir).map((e) => e.scope)).toEqual(['shared'])
  })

  it('keeps changed key files in a cache private to the subtask', async () => {
    const built = await treeWith({ lock: 'v2' })
    const mine = setupFor()
    const dir = target()
    await mine.provision({ dir, treeSha: built, signal })
    expect(read(dep(dir))).toBe('v2')
    expect(listDependencyCaches(cacheRootDir).map((e) => e.scope)).toEqual(['private'])

    const other = setupFor({ scope: { slug: 'demo', scopeId: 'T02' } })
    await other.provision({ dir: target(), treeSha: built, signal })
    expect(commands).toHaveLength(2)

    mine.discardPrivateCache()
    expect(listDependencyCaches(cacheRootDir)).toHaveLength(1)
  })

  it('keys the cache by image and architecture', async () => {
    const environments = [
      { driverId: 'fake', imageDigest: 'sha256:a', architecture: 'arm64' },
      { driverId: 'fake', imageDigest: 'sha256:b', architecture: 'arm64' },
      { driverId: 'fake', imageDigest: 'sha256:a', architecture: 'x64' }
    ] as const
    await Promise.all(
      environments.map((environment) =>
        setupFor({ environment }).provision({ dir: target(), treeSha: base, signal })
      )
    )
    expect(commands).toHaveLength(3)
  })

  it('shares one running install, and a waiter takes over when the first is aborted', async () => {
    const gate = createGate()
    const started = createGate()
    script(async (spec) => {
      started.release()
      await gate.wait
      install(spec)
    })
    const stop = new AbortController()
    const [a, b] = [target(), target()]
    const first = setupFor().provision({ dir: a, treeSha: base, signal: stop.signal })
    const firstFailed = expect(first).rejects.toThrow('stop')
    await started.wait
    const second = setupFor().provision({ dir: b, treeSha: base, signal })
    await new Promise((r) => setTimeout(r, 100))
    expect(commands).toHaveLength(1)
    stop.abort(new Error('stop'))
    gate.release()
    await firstFailed
    await second
    expect(read(dep(b))).toBe('v1')
    expect(commands).toHaveLength(2)
  })

  it('accepts links inside the tree and rejects those that leave it', async () => {
    const link = (to: string) =>
      script((spec) => {
        install(spec)
        fs.symlinkSync(to, path.join(spec.treePath, 'node_modules/link'))
      })
    link('../src')
    const dir = target()
    await setupFor().provision({ dir, treeSha: base, signal })
    expect(fs.readlinkSync(path.join(dir, 'node_modules/link'))).toBe('../src')
    evictDependencyCaches({ cacheRootDir, maxAgeMs: 0 })

    for (const bad of ['/etc/passwd', '../../outside', 'dep/../../..']) {
      link(bad)
      const attempt = setupFor().provision({ dir: target(), treeSha: base, signal })
      await expect(attempt).rejects.toThrow(/leaves the tree/)
    }
    expect(listDependencyCaches(cacheRootDir)).toEqual([])
  })

  it('never writes through a link the builder put in the tree', async () => {
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(outside)
    script((spec) => put(spec.treePath, 'pkg/node_modules/x.js', 'x'))
    const dir = target()
    fs.symlinkSync(outside, path.join(dir, 'pkg'))
    const setup = setupFor({}, { cachePaths: ['pkg/node_modules'] })
    await expect(setup.provision({ dir, treeSha: base, signal })).rejects.toThrow(/not a directory/)
    expect(fs.readdirSync(outside)).toEqual([])
  })

  it('keeps files the tree itself holds', async () => {
    const dir = target()
    put(dir, 'node_modules/dep/index.js', 'tracked')
    script((spec) => {
      install(spec)
      put(spec.treePath, 'node_modules/new.js', 'new')
    })
    await setupFor().provision({ dir, treeSha: base, signal })
    expect(read(dep(dir))).toBe('tracked')
    expect(read(path.join(dir, 'node_modules/new.js'))).toBe('new')
  })

  it('types setup failures, and only blames the builder for its own dependencies', async () => {
    const built = await treeWith({ lock: 'broken' })
    const fail = async (treeSha: string) => {
      const err = await setupFor()
        .provision({ dir: target(), treeSha, signal })
        .catch((e: unknown) => e)
      expect(err).toBeInstanceOf(DependencySetupError)
      return (err as DependencySetupError).failure
    }
    script(() => [output('no such version\n'), fakeShellResult(1)])
    expect(await fail(base)).toMatchObject({ reason: 'checks-failed', repairable: false })
    const mine = await fail(built)
    expect(mine).toMatchObject({ reason: 'checks-failed', repairable: true })
    expect(mine.repairMessage).toContain('no such version')

    driver.setScript(() => ({ status: 'resource-killed' }))
    expect(await fail(built)).toMatchObject({ reason: 'resource-limit', repairable: false })
    driver.setScript(() => ({ exitCode: 1, stderr: 'runner crashed' }))
    const broken = setupFor().provision({ dir: target(), treeSha: base, signal })
    await expect(broken).rejects.toThrow(/sandbox failed.*runner crashed/)
    expect(driver.live.size).toBe(0)
    expect(listDependencyCaches(cacheRootDir)).toEqual([])
  })

  it('reports sizes and evicts by age, by total size and after crashes', async () => {
    const other = await treeWith({ lock: 'version 2' })
    const setup = setupFor()
    await setup.provision({ dir: target(), treeSha: base, signal })
    await setup.provision({ dir: target(), treeSha: other, signal })
    const entries = listDependencyCaches(cacheRootDir)
    expect(entries.map((e) => e.sizeBytes).sort()).toEqual([2, 9])
    const shared = entries.find((e) => e.scope === 'shared')!
    const old = new Date(Date.now() - 60 * 60_000)
    fs.utimesSync(path.join(shared.path, 'meta.json'), old, old)

    expect(evictDependencyCaches({ cacheRootDir }).removed).toEqual([])
    expect(evictDependencyCaches({ cacheRootDir, maxTotalBytes: 10 })).toMatchObject({
      removed: [{ scope: 'shared' }],
      freedBytes: 2
    })

    const repoStaging = path.join(cacheRootDir, 'staging', shared.repoId)
    fs.mkdirSync(path.join(repoStaging, 'entry-dead'))
    put(repoStaging, '.owner-entry-dead.json', JSON.stringify({ pid: 2 ** 22 + 1, processStartTime: 'x' }))
    evictDependencyCaches({ cacheRootDir, maxAgeMs: 0 })
    expect(fs.readdirSync(repoStaging)).toEqual([])
    expect(listDependencyCaches(cacheRootDir)).toEqual([])

    const dir = target()
    await setup.provision({ dir, treeSha: base, signal })
    expect(read(dep(dir))).toBe('v1')
  })
})

describe('lockfile refresh', () => {
  it('returns a new tree with only the key files changed, once', async () => {
    const built = await treeWith({ 'package.json': '{"new":1}' })
    script((spec) => {
      for (const rel of ['lock', 'src/a.ts', 'extra.txt']) put(spec.treePath, rel, 'touched')
    })
    const setup = setupFor()
    const res = await setup.refreshLockfile({ treeSha: built, signal })
    if (!res.ok) throw new Error(res.message)
    expect(res.treeChanged).toBe(true)
    expect(driver.specs[0]).toMatchObject({ phase: 'setup' })
    const [before, after] = [await git.listTree(built), await git.listTree(res.treeSha)]
    expect([...after.keys()]).toEqual([...before.keys()])
    expect([...after].filter(([p, e]) => before.get(p)!.sha !== e.sha).map(([p]) => p)).toEqual(['lock'])

    expect(await setup.refreshLockfile({ treeSha: res.treeSha, signal })).toEqual({
      ok: true,
      treeSha: res.treeSha,
      treeChanged: false
    })
    expect(commands).toEqual(['relock'])
  })

  it('does nothing without a key file change or a command, and reports a failing command', async () => {
    const built = await treeWith({ lock: 'v2' })
    const same = (treeSha: string) => ({ ok: true, treeSha, treeChanged: false })
    expect(await setupFor().refreshLockfile({ treeSha: base, signal })).toEqual(same(base))
    const without = setupFor({}, { lockfileCmd: null })
    expect(await without.refreshLockfile({ treeSha: built, signal })).toEqual(same(built))
    expect(driver.specs).toEqual([])

    script(() => [output('conflict'), fakeShellResult(3)])
    expect(await setupFor().refreshLockfile({ treeSha: built, signal })).toMatchObject({
      ok: false,
      reason: 'checks-failed',
      repairable: true,
      repairMessage: expect.stringContaining('Exit code: 3')
    })
  })
})

describe('normalizeFailureOutput', () => {
  it('ignores volatile values but keeps the failure itself', () => {
    const run = (n: number, value: string) =>
      [
        `\u001b[31mFAIL\u001b[0m /work/T01-${n}/src/a.test.ts > adds (${n}ms)`,
        `expected ${value} to be 2 at 0x7f${n}ab`,
        `(node:${n}) Warning in /tmp/run-${n}/x.js:3`,
        `Start at 10:0${n}:11, 2026-01-0${n}T10:00:00.${n}Z, pid ${n}, Duration 1.${n}s (tests 1m ${n}s)`
      ]
    const norm = (n: number, lines: string[]) => normalizeFailureOutput(lines.join('\n'), [`/work/T01-${n}`])
    expect(norm(1, run(1, '3'))).toBe(norm(2, run(2, '3').reverse()))
    expect(norm(1, run(1, '3'))).not.toBe(norm(1, run(1, '4')))
  })
})
