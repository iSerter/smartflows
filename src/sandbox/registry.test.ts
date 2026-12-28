import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createFakeSandboxDriver,
  createGate,
  fakeShellResult,
  type FakeSandboxDriverOptions
} from './drivers/fake'
import { createLocalDriver } from './drivers/local'
import { RESOURCE_PREFIX, SandboxOwnership } from './ownership'
import { runProcess } from './process'
import { GuestFrameParser, type GuestRequest } from './protocol'
import { SandboxClosedError, SandboxRegistry, type SandboxRegistryOptions } from './registry'
import { SandboxTeardownError, SecretPayload, type SandboxSpec } from './types'

let dir: string
let tree: string
let ownership: SandboxOwnership

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-reg-')))
  tree = path.join(dir, 'tree')
  fs.mkdirSync(tree)
  ownership = new SandboxOwnership({ homeDir: path.join(dir, 'home') })
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

function spec(sessionId: string, over: Partial<SandboxSpec> = {}): SandboxSpec {
  return {
    runId: 'run',
    sessionId,
    phase: 'build',
    treePath: tree,
    treeAccess: 'read-write',
    readOnlyMounts: [],
    network: { kind: 'none' },
    resources: { cpus: 1, memoryMb: 512, pids: 64 },
    timeoutMs: 60_000,
    image: null,
    ...over
  }
}

async function setup(
  fakeOpts: FakeSandboxDriverOptions = {},
  regOpts: Partial<SandboxRegistryOptions> = {}
) {
  const driver = createFakeSandboxDriver(fakeOpts)
  const teardownErrors: SandboxTeardownError[] = []
  const registry = new SandboxRegistry({
    drivers: { fake: () => driver },
    maxConcurrent: 2,
    ownership,
    onTeardownError: (e) => teardownErrors.push(e),
    ...regOpts
  })
  const selection = await registry.select({ config: { backend: 'fake' } })
  return { driver, registry, selection, teardownErrors }
}

const owned = (): string[] => ownership.list().records.map((r) => r.sessionId)
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 5))

describe('SandboxRegistry', () => {
  it('records the owner before the driver starts and removes it after close', async () => {
    const seen: string[][] = []
    const { registry, selection, driver } = await setup({ onOpen: () => void seen.push(owned()) })
    const session = await registry.open(selection, spec('s1'))
    expect(seen).toEqual([['s1']])
    await Promise.all([session.close(), session.close()])
    await session.close()
    expect(driver.closed).toEqual(['s1'])
    expect(owned()).toEqual([])
    await expect(session.exec(['x'])).rejects.toThrow(SandboxClosedError)
  })

  it('caps concurrency and serves waiters in order', async () => {
    const { registry, selection, driver } = await setup()
    const [a, b] = await Promise.all([
      registry.open(selection, spec('a')),
      registry.open(selection, spec('b'))
    ])
    const c = registry.open(selection, spec('c'))
    const d = registry.open(selection, spec('d'))
    await tick()
    expect(driver.specs.map((s) => s.sessionId)).toEqual(['a', 'b'])
    expect(owned()).toEqual(['a', 'b'])
    await a.close()
    await (await c).close()
    await (await d).close()
    await b.close()
    expect(driver.maxLive).toBe(2)
    expect(driver.closed).toEqual(['a', 'c', 'd', 'b'])
  })

  it('drops an aborted waiter without using a slot', async () => {
    const { registry, selection, driver } = await setup({}, { maxConcurrent: 1 })
    const a = await registry.open(selection, spec('a'))
    const aborter = new AbortController()
    const b = registry.open(selection, spec('b'), { signal: aborter.signal })
    const c = registry.open(selection, spec('c'))
    aborter.abort()
    await expect(b).rejects.toMatchObject({ name: 'AbortError' })
    await a.close()
    await (await c).close()
    expect(driver.specs.map((s) => s.sessionId)).toEqual(['a', 'c'])
  })

  it('removes the guest when aborted during open or exec', async () => {
    const gate = createGate()
    const { registry, selection, driver } = await setup({
      onOpen: () => gate.wait,
      script: () => new Promise(() => {})
    })
    const early = new AbortController()
    const opening = registry.open(selection, spec('a'), { signal: early.signal })
    await tick()
    early.abort()
    gate.release()
    await expect(opening).rejects.toMatchObject({ name: 'AbortError' })

    const late = new AbortController()
    const session = await registry.open(selection, spec('b'), { signal: late.signal })
    const running = session.exec(['x'])
    late.abort()
    expect(await running).toMatchObject({ status: 'cancelled', exitCode: null })
    await session.close()
    expect(driver.closed).toEqual(['a', 'b'])
    expect(owned()).toEqual([])
  })

  it('closes after a timeout, an OOM kill, a driver error and the session lifetime', async () => {
    const { registry, selection, driver } = await setup({
      script: (_spec, [name]) => {
        if (name === 'oom') return { status: 'resource-killed' }
        if (name === 'crash') throw new Error('driver crashed')
        return new Promise(() => {})
      }
    })
    const run = async (id: string, timeoutMs?: number, lifetime = 60_000) =>
      (await registry.open(selection, spec(id, { timeoutMs: lifetime }))).exec([id], { timeoutMs })
    expect(await run('slow', 10)).toMatchObject({ status: 'timed-out' })
    expect(await run('oom')).toMatchObject({ status: 'resource-killed', exitCode: null })
    await expect(run('crash')).rejects.toThrow('driver crashed')
    expect(await run('life', undefined, 20)).toMatchObject({ status: 'timed-out' })
    expect(driver.closed).toEqual(['slow', 'oom', 'crash', 'life'])
    expect(owned()).toEqual([])
  })

  it('keeps the session open after an ordinary failing command', async () => {
    const { registry, selection } = await setup({ script: () => ({ exitCode: 3 }) })
    const session = await registry.open(selection, spec('a'))
    expect(await session.exec(['x'])).toMatchObject({ status: 'exited', exitCode: 3 })
    expect(await session.exec(['x'])).toMatchObject({ exitCode: 3 })
    await session.close()
  })

  it('surfaces teardown failures, keeps the record and lets close() retry', async () => {
    const { registry, selection } = await setup({ failTeardowns: 1 }, { maxConcurrent: 1 })
    const session = await registry.open(selection, spec('a'))
    await expect(session.close()).rejects.toMatchObject({
      name: 'SandboxTeardownError',
      resourceName: 'fake-a'
    })
    expect(ownership.get('a')?.abandoned).toBe(true)
    // The slot is free again, so a stuck guest cannot block the run.
    const next = await registry.open(selection, spec('b'))
    await session.close()
    expect(owned()).toEqual(['b'])
    await next.close().catch(() => {})
  })

  it('reports teardown failures that no caller awaits', async () => {
    const { registry, selection, teardownErrors } = await setup({ failTeardowns: 1 })
    const aborter = new AbortController()
    await registry.open(selection, spec('a'), { signal: aborter.signal })
    aborter.abort()
    await tick()
    expect(teardownErrors.map((e) => e.resourceName)).toEqual(['fake-a'])
  })

  it('drops the record of a clean failed open and keeps a leaking one', async () => {
    const { registry, selection } = await setup({
      onOpen: (s) => {
        if (s.sessionId === 'leaky') {
          ownership.addResource('leaky', { kind: 'container', name: 'sf-leaky' })
        }
        throw new Error('no image')
      }
    })
    await expect(registry.open(selection, spec('clean'))).rejects.toThrow('no image')
    await expect(registry.open(selection, spec('leaky'))).rejects.toThrow('no image')
    await expect(registry.open(selection, spec('third'))).rejects.toThrow('no image')
    expect(ownership.list().records).toMatchObject([{ sessionId: 'leaky', abandoned: true }])
  })

  it('reaps dead owners, leaves live ones and retries after a failure', async () => {
    let fail = true
    const { registry, selection } = await setup({
      onReap: async (isAlive) => {
        if (fail) throw new SandboxTeardownError('sf-dead', new Error('busy'))
        return ownership.listOrphans(isAlive, 'fake').map((r) => r.sessionId)
      }
    })
    const live = await registry.open(selection, spec('live'))
    new SandboxOwnership({
      homeDir: path.join(dir, 'home'),
      pid: 2 ** 30,
      processStartTime: 'gone'
    }).claim({ sessionId: 'dead', runId: 'r', driverId: 'fake' })

    expect((await registry.reapOrphans()).failures).toMatchObject([{ driverId: 'fake' }])
    expect(owned()).toEqual(['dead', 'live'])
    fail = false
    expect(await registry.reapOrphans()).toEqual({ reaped: ['dead'], failures: [], unreadable: [] })
    expect(owned()).toEqual(['live'])
    await live.close()
  })

  it('closeAll() closes sessions, rejects waiters and refuses new ones', async () => {
    const { registry, selection, driver } = await setup({}, { maxConcurrent: 1 })
    await registry.open(selection, spec('a'))
    const waiting = registry.open(selection, spec('b'))
    const rejected = expect(waiting).rejects.toThrow(/shutting down/)
    await registry.closeAll()
    await rejected
    await expect(registry.open(selection, spec('c'))).rejects.toThrow(/shutting down/)
    expect(driver.closed).toEqual(['a'])
  })

  it('rejects unsafe specs before anything is created', async () => {
    const { registry, selection, driver } = await setup()
    for (const bad of [
      { sessionId: '../x' },
      { treePath: 'relative' },
      { timeoutMs: 0 },
      { network: { kind: 'allowlist', hosts: [] } },
      { phase: 'checks', network: { kind: 'allowlist', hosts: ['a.com'] } },
      { phase: 'review' },
      { readOnlyMounts: [{ name: '../up', hostPath: '/x' }] }
    ] as Partial<SandboxSpec>[]) {
      await expect(registry.open(selection, spec('a', bad)), JSON.stringify(bad)).rejects.toThrow()
    }
    expect(driver.specs).toEqual([])
    expect(owned()).toEqual([])
  })
})

describe('fake driver', () => {
  it('gives scripts the request but records no secret', async () => {
    const request: GuestRequest = {
      protocol: 1,
      op: 'shell',
      workspace: '/workspace',
      repository: null,
      proxyUrl: null,
      command: 'echo TOP-SECRET',
      timeoutMs: 1000
    }
    const { registry, selection, driver } = await setup({
      script: (_spec, _cmd, ctx) => {
        expect(ctx.request).toMatchObject({ op: 'shell', command: 'echo TOP-SECRET' })
        ctx.writeTree('src/new.ts', 'content')
        expect(() => ctx.writeTree('../escape', 'x')).toThrow()
        return { frames: [fakeShellResult(0)] }
      }
    })
    const session = await registry.open(selection, spec('a'))
    const parser = new GuestFrameParser(() => {})
    await session.exec([...session.runnerCommand], {
      stdin: new SecretPayload(JSON.stringify(request)),
      onStdout: (chunk) => parser.push(chunk)
    })
    await session.close()
    expect(parser.finish()).toMatchObject({ t: 'result', result: { op: 'shell', exitCode: 0 } })
    expect(fs.readFileSync(path.join(tree, 'src/new.ts'), 'utf-8')).toBe('content')
    expect(driver.execs).toMatchObject([{ stdinKind: 'secret', op: 'shell' }])
    expect(JSON.stringify([driver.execs, driver.specs])).not.toContain('TOP-SECRET')
  })

  it('does not write through links or into read-only trees', async () => {
    fs.symlinkSync(dir, path.join(tree, 'link'))
    const { registry, selection } = await setup({
      script: (_spec, _cmd, ctx) => ctx.writeTree('link/x', 'x')
    })
    const a = await registry.open(selection, spec('a'))
    await expect(a.exec(['x'])).rejects.toThrow(/Not a directory/)
    const b = await registry.open(selection, spec('b', { treeAccess: 'read-only' }))
    await expect(b.exec(['x'])).rejects.toThrow(/read-only/)
    expect(fs.existsSync(path.join(dir, 'x'))).toBe(false)
  })
})

describe('local driver', () => {
  const setupLocal = async (env: NodeJS.ProcessEnv = { PATH: process.env.PATH }) => {
    const registry = new SandboxRegistry({
      drivers: {
        local: (deps) => createLocalDriver({ ...deps, runnerCommand: ['node'], env, tmpDir: dir })
      },
      maxConcurrent: 1,
      ownership,
      isOwnerAlive: () => false
    })
    return { registry, selection: await registry.select({ config: { backend: 'local' } }) }
  }
  const network = { kind: 'host' } as const

  it('runs in the tree with the environment of the person', async () => {
    const { registry, selection } = await setupLocal({
      PATH: process.env.PATH, HOME: '/real/home', GH_TOKEN: 'x'
    })
    await expect(registry.open({ ...selection }, spec('forged', { network }))).rejects.toThrow(/not selected/)
    const session = await registry.open(selection, spec('u1', { network }))
    expect(session).toMatchObject({ unsandboxed: true, workspacePath: tree, proxyUrl: null })
    const res = await session.exec([
      process.execPath,
      '-e',
      'const e = process.env; console.log(JSON.stringify([process.cwd(), e.HOME, e.GH_TOKEN, e.SMARTFLOWS_LOCAL, e.SMARTFLOWS_HOST_PID]))'
    ])
    expect(JSON.parse(res.stdout)).toEqual([tree, '/real/home', 'x', '1', String(process.pid)])
    await session.close()
    expect(owned()).toEqual([])
  })

  it('claims no network limits, and no sandbox may use the network of the host', async () => {
    const { registry, selection } = await setupLocal()
    await expect(registry.open(selection, spec('a'))).rejects.toThrow(/cannot have the network 'none'/)
    const fake = await setup()
    await expect(fake.registry.open(fake.selection, spec('b', { network }))).rejects.toThrow(/network 'host'/)
  })

  it('copies the context into the tree, hidden from git, and removes it', async () => {
    const hostPath = path.join(dir, 'context')
    fs.mkdirSync(hostPath)
    fs.writeFileSync(path.join(hostPath, 'plan.md'), 'plan')
    const { registry, selection } = await setupLocal()
    const session = await registry.open(
      selection,
      spec('c1', { network, readOnlyMounts: [{ name: 'context', hostPath }] })
    )
    const copy = session.mountPath('context')
    expect(path.dirname(copy)).toBe(tree)
    expect(fs.readFileSync(path.join(copy, 'plan.md'), 'utf-8')).toBe('plan')
    expect(fs.readFileSync(path.join(copy, '.gitignore'), 'utf-8')).toBe('*\n')
    await session.close()
    expect(fs.readdirSync(tree)).toEqual([])
    expect(fs.existsSync(path.join(hostPath, 'plan.md'))).toBe(true)
  })

  it('removes homes that unsafe-local of older versions left behind', async () => {
    const home = path.join(dir, `${RESOURCE_PREFIX}old`)
    fs.mkdirSync(home)
    ownership.claim({ sessionId: 'old', runId: 'r', driverId: 'local' })
    ownership.addResource('old', { kind: 'directory', name: home })
    for (const file of fs.readdirSync(path.join(dir, 'home'), { recursive: true, encoding: 'utf-8' })) {
      const full = path.join(dir, 'home', file)
      if (!fs.statSync(full).isFile()) continue
      fs.writeFileSync(full, fs.readFileSync(full, 'utf-8').replace('"local"', '"unsafe-local"'))
    }
    const { registry } = await setupLocal()
    expect((await registry.reapOrphans()).reaped).toEqual([home])
    expect(fs.existsSync(home)).toBe(false)
  })
})

describe('runProcess', () => {
  const node = (script: string): string[] => [process.execPath, '-e', script]

  it('passes stdin, keeps the tail and reports the exit code', async () => {
    const chunks: string[] = []
    const res = await runProcess(
      node('process.stdin.on("data", d => process.stdout.write(d)).on("end", () => process.exit(3))'),
      { stdin: new SecretPayload('0123456789'), maxCaptureBytes: 4, onStdout: (c) => chunks.push(String(c)) }
    )
    expect(res).toMatchObject({ status: 'exited', exitCode: 3, stdout: '6789', truncated: true })
    expect(chunks.join('')).toBe('0123456789')
  })

  it('does not leak the parent environment by default', async () => {
    process.env.SF_TEST_API_KEY = 'x'
    try {
      const res = await runProcess(node('console.log(process.env.SF_TEST_API_KEY)'))
      expect(res.stdout).toBe('undefined\n')
    } finally {
      delete process.env.SF_TEST_API_KEY
    }
  })

  it('kills the whole group and escalates to SIGKILL', async () => {
    // Both processes ignore SIGTERM; the grandchild also holds stdout open.
    const script = `
      process.on('SIGTERM', () => {})
      const c = require('node:child_process').spawn(process.execPath,
        ['-e', 'process.on("SIGTERM", () => {}); console.log("up"); setInterval(() => {}, 1000)'],
        { stdio: ['ignore', 'inherit', 'inherit'] })
      console.log('pid ' + c.pid)
      setInterval(() => {}, 1000)`
    const aborter = new AbortController()
    let out = ''
    const res = await runProcess(node(script), {
      signal: aborter.signal,
      killGraceMs: 30,
      onStdout: (c) => {
        out += String(c)
        if (out.includes('up') && out.includes('pid')) aborter.abort()
      }
    })
    expect(res).toMatchObject({ status: 'cancelled', exitCode: null, signal: 'SIGKILL' })
    const pid = Number(/pid (\d+)/.exec(out)![1])
    // The orphan stays visible until init collects it.
    for (let i = 0; i < 100; i++) {
      try {
        process.kill(pid, 0)
      } catch {
        return
      }
      await tick()
    }
    throw new Error('The grandchild survived')
  })

  it('distinguishes timeouts, start failures and callback failures', async () => {
    expect(
      await runProcess(node('setInterval(() => {}, 1000)'), { timeoutMs: 20, killGraceMs: 20 })
    ).toMatchObject({ status: 'timed-out', exitCode: null })
    await expect(runProcess(['/nonexistent/tool'])).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      runProcess(node('console.log(1); setInterval(() => {}, 1000)'), {
        killGraceMs: 20,
        onStdout: () => {
          throw new Error('bad frame')
        }
      })
    ).rejects.toThrow('bad frame')
    expect(await runProcess(['x'], { signal: AbortSignal.abort() })).toMatchObject({ status: 'cancelled' })
  })
})
