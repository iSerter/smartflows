import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getProcessStartTime } from '@iserter/cli-agents'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SmartFlowsEngine } from '../engine/workflows'
import { createFakeSandboxDriver } from '../sandbox/drivers/fake'
import { SandboxOwnership } from '../sandbox/ownership'
import type { ProcessResult, ProcessRunner } from '../sandbox/process'
import { SandboxRegistry } from '../sandbox/registry'
import type { CliContext } from './implementCommands'
import { registerSandboxCommands, resolveSandboxContextDir, type SandboxCommandOptions } from './sandboxCommands'

let tmp: string
let repo: string
let homeDir: string
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sandbox-cli-')))
  repo = path.join(tmp, 'repo')
  homeDir = path.join(tmp, 'home')
  fs.mkdirSync(repo)
})
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const ok = (stdout = ''): ProcessResult => ({
  status: 'exited', exitCode: 0, signal: null, stdout, stderr: '', truncated: false, durationMs: 1
})

function harness(options: SandboxCommandOptions = {}, sandbox?: object) {
  if (sandbox) {
    fs.writeFileSync(
      path.join(repo, 'smartflows.json'),
      JSON.stringify({ version: 1, implementation: { sandbox } })
    )
  }
  const out: string[] = []
  const warn: string[] = []
  const signals = new EventEmitter()
  const state = { exitCode: 0 }
  const driver = createFakeSandboxDriver()
  const ownership = new SandboxOwnership({ homeDir })
  const engine = new SmartFlowsEngine({
    repoRoot: repo,
    homeDir,
    sandboxRegistry: new SandboxRegistry({ drivers: { fake: () => driver }, maxConcurrent: 1, ownership })
  })
  const never = (): never => {
    throw new Error('Unexpected call')
  }
  const ctx: CliContext = {
    repoRoot: () => repo, direct: () => false, createEngine: () => engine, confirm: never, ask: never,
    spawnDetached: never, signals, pollMs: 1,
    out: (l) => out.push(l),
    warn: (l) => warn.push(l),
    setExitCode: (c) => {
      state.exitCode = c
    }
  }
  const program = new Command()
  registerSandboxCommands(program, ctx, {
    run: never, platform: 'darwin', user: { uid: 501, gid: 20 }, onOutput: () => {}, ...options
  })
  const run = (...args: string[]) => program.parseAsync(['node', 'smartflows', 'sandbox', ...args])
  return { run, out, warn, signals, state, engine, ownership }
}

describe('sandbox build', () => {
  it('finds the image files from the source and the packaged layout', () => {
    const root = path.resolve(import.meta.dirname, '../..')
    const contextDir = path.join(root, 'contrib/sandbox')
    expect(resolveSandboxContextDir()).toBe(contextDir)
    expect(resolveSandboxContextDir(path.join(root, 'dist/cli'))).toBe(contextDir)
    expect(resolveSandboxContextDir(path.join(root, 'dist'))).toBe(contextDir)
    expect(() => resolveSandboxContextDir(path.join(tmp, 'a/b'))).toThrow(/Reinstall/)
    const { files } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf-8'))
    expect(files).toContain('contrib/sandbox')
  })

  it('runs docker with an argument array and the default image', async () => {
    const calls: string[][] = []
    const run: ProcessRunner = async (argv) => {
      calls.push([...argv])
      return ok(argv[1] === 'image' ? `sha256:${'a'.repeat(64)} arm64\n` : '')
    }
    const h = harness({ run, contextDir: '/it is/here' }, { image: 'custom:1' })
    await h.run('build')
    expect(calls[0]!.slice(0, 3)).toEqual(['docker', 'build', '--load'])
    expect(calls[0]).toEqual(expect.arrayContaining(['--tag=smartflows-sandbox:1', '--build-arg=BUILDER_UID=501']))
    expect(calls[0]!.at(-1)).toBe('/it is/here')
    expect(h.out.join()).toContain("Built the sandbox image 'smartflows-sandbox:1'")
    expect(h.warn.join()).toContain("another image, 'custom:1'")
  })

  it('runs the documented packer steps for tart, and never replaces an image', async () => {
    const calls: string[][] = []
    let images = ''
    const run: ProcessRunner = async (argv) => {
      calls.push([...argv])
      if (argv[1] === 'build') images = 'smartflows-sandbox-1\n'
      return ok(argv[0] === 'tart' ? images : '')
    }
    const h = harness({ run, contextDir: '/ctx' }, { backend: 'tart' })
    await h.run('build')
    const template = '/ctx/tart/smartflows.pkr.hcl'
    expect(calls.filter((c) => c[0] === 'packer')).toEqual([
      ['packer', 'init', template],
      ['packer', 'build', '-var', 'vm_name=smartflows-sandbox-1', template]
    ])
    calls.length = 0
    await expect(h.run('build', '--backend', 'tart')).rejects.toThrow(/already exists.*tart delete/)
    expect(calls.map((c) => c.slice(0, 2))).toEqual([['tart', 'list']])
  })

  it('explains failures', async () => {
    const missing: ProcessRunner = async () => {
      throw Object.assign(new Error('spawn docker ENOENT'), { code: 'ENOENT' })
    }
    await expect(harness({ run: missing }).run('build')).rejects.toThrow(/`docker` command was not found/)
    await expect(harness({ run: missing }).run('build', '--backend', 'tart')).rejects.toThrow(/`tart` command/)
    await expect(harness({ run: async () => ({ ...ok(), exitCode: 1, stderr: 'no space' }) }).run('build'))
      .rejects.toThrow(/no space/)
    await expect(harness({ platform: 'linux' }).run('build', '--backend', 'tart')).rejects.toThrow(/only runs on macOS/)
    await expect(harness().run('build', '--backend', 'podman')).rejects.toThrow(/Invalid --backend/)
  })

  it('cancels the build on an interrupt', async () => {
    const run: ProcessRunner = (_argv, opts) =>
      new Promise((resolve) => {
        opts!.signal!.addEventListener('abort', () => resolve({ ...ok(), status: 'cancelled', exitCode: null }))
        h.signals.emit('SIGINT')
      })
    const h = harness({ run })
    await expect(h.run('build')).rejects.toThrow(/cancelled/)
  })
})

describe('sandbox prune', () => {
  const DAY = 24 * 60 * 60 * 1000
  const cache = (key: string, ageDays: number): string => {
    const dir = path.join(homeDir, 'cache', 'dependencies', 'entries', 'repo1', 'shared', key)
    fs.mkdirSync(path.join(dir, 'files'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'files', 'a'), 'x'.repeat(2048))
    const used = new Date(Date.now() - ageDays * DAY)
    for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), used, used)
    fs.utimesSync(dir, used, used)
    return dir
  }

  it('removes only sandboxes of dead owners and unused caches', async () => {
    const h = harness()
    const session = { runId: 'run-01', driverId: 'fake' as const }
    h.ownership.claim({ ...session, sessionId: 'live' })
    h.ownership.addResource('live', { kind: 'container', name: 'sf-live' })
    // The process ID is in use again, by another process than the owner.
    const dead = new SandboxOwnership({ homeDir, pid: process.pid, processStartTime: 'long ago' })
    expect(getProcessStartTime(process.pid)).not.toBe('long ago')
    dead.claim({ ...session, sessionId: 'dead' })
    dead.addResource('dead', { kind: 'container', name: 'sf-dead' })
    const unreadable = path.join(h.ownership.dir, 'broken.json')
    fs.writeFileSync(unreadable, '{')
    const oldCache = cache('old', 20)
    const newCache = cache('new', 2)

    await h.run('prune')
    const text = h.out.join('\n')
    expect(text).toContain('container sf-dead')
    expect(text).toContain(oldCache)
    expect(text).not.toContain('sf-live')
    expect(text).not.toContain(newCache)
    expect(text).toMatch(/1 cache\(s\), freed 2\.\d KB/)
    expect(h.ownership.list().records.map((r) => r.sessionId)).toEqual(['live'])
    expect([oldCache, newCache, unreadable].map((p) => fs.existsSync(p))).toEqual([false, true, true])
    expect(h.warn.join('\n')).toContain(unreadable)
    expect(h.state.exitCode).toBe(0)
  })

  it('exits 1 when a sandbox cannot be removed', async () => {
    const h = harness()
    h.engine.reapSandboxes = async () => ({
      reaped: [], unreadable: [], failures: [{ driverId: 'docker', error: new Error('Docker is not running') }]
    })
    await h.run('prune')
    expect(h.out[0]).toContain('No leftover')
    expect(h.warn.join()).toContain('Docker is not running')
    expect(h.state.exitCode).toBe(1)
  })
})
