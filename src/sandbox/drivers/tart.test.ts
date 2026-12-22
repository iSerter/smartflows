import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { EgressProxyOptions } from '../egressProxy'
import { SandboxOwnership, sandboxResourceName } from '../ownership'
import type { ProcessResult, ProcessRunner, RunProcessOptions } from '../process'
import { SandboxRegistry } from '../registry'
import { SandboxTeardownError, SecretPayload, type SandboxSpec } from '../types'
import { DEFAULT_TART_IMAGE, createTartDriver, type TartDriverOptions } from './tart'
import { SandboxUnavailableError } from './unavailable'

const USER = { uid: 501, gid: 20 }
const IMAGE_ID = 'a'.repeat(64)
const VM = sandboxResourceName('s1', 'vm')
const GATEWAY = '192.168.66.1'

const result = (over: Partial<ProcessResult> = {}): ProcessResult => ({
  status: 'exited',
  exitCode: 0,
  signal: null,
  stdout: '',
  stderr: '',
  truncated: false,
  durationMs: 1,
  ...over
})
const fail = (stderr: string, exitCode = 1): ProcessResult => result({ exitCode, stderr })

const iface = (address: string, over: object = {}): os.NetworkInterfaceInfo =>
  ({
    address, netmask: '255.255.255.0', family: 'IPv4', mac: '', internal: false,
    cidr: `${address}/24`, ...over
  }) as os.NetworkInterfaceInfo

type Answer = ProcessResult | undefined
type Handler = (args: string[], opts: RunProcessOptions) => Answer | Promise<Answer>

/** Imitates Tart well enough to know which VMs exist and run. */
class FakeTart {
  readonly calls: { argv: string[]; opts: RunProcessOptions }[] = []
  /** What happened, in order, including the proxy. */
  readonly events: string[] = []
  readonly vms = new Map<string, 'running' | 'stopped'>([[DEFAULT_TART_IMAGE, 'stopped']])
  readonly remote: string[] = []
  readonly proxies: EgressProxyOptions[] = []
  openProxies = 0
  oomKills = 0
  /** Return a result to replace the default behaviour. */
  intercept: Handler = () => undefined
  onClone: (name: string) => void = () => {}
  private readonly clients = new Map<string, () => void>()

  run: ProcessRunner = async (argv, opts = {}) => {
    this.calls.push({ argv: [...argv], opts })
    const args = argv.slice(1)
    const [verb, name] = args as [string, string]
    if (verb === 'exec') {
      const script = args.indexOf('/opt/smartflows/session-start.sh')
      this.events.push(script === -1 ? 'exec' : `session-${args[script + 1]}`)
    } else this.events.push(verb)
    const special = await this.intercept(args, opts)
    if (special) return special
    switch (verb) {
      case '--version':
        return result({ stdout: '2.41.1\n' })
      case 'list': {
        const local = [...this.vms.keys()]
        return result({ stdout: (args[1] === '--source=local' ? local : [...local, ...this.remote]).join('\n') })
      }
      case 'get':
        return result({ stdout: JSON.stringify({ OS: 'linux', State: this.vms.get(name) }) })
      case 'clone':
        this.onClone(args[2]!)
        this.vms.set(args[2]!, 'stopped')
        return result()
      case 'run':
        this.vms.set(name, 'running')
        return new Promise((resolve) => {
          const end = (status: 'exited' | 'cancelled') => () => {
            if (this.vms.has(name)) this.vms.set(name, 'stopped')
            resolve(result({ status, exitCode: status === 'exited' ? 0 : null }))
          }
          this.clients.set(name, end('exited'))
          opts.signal!.addEventListener('abort', end('cancelled'))
        })
      case 'stop':
        this.clients.get(name)?.()
        return result()
      case 'delete':
        if (this.vms.get(name) === 'running') return fail(`VM "${name}" is running`)
        this.vms.delete(name)
        return result()
      case 'exec':
        return this.guest(args)
      default:
        return result()
    }
  }

  private guest(args: string[]): ProcessResult {
    if (args.includes('/proc/vmstat')) return result({ stdout: `pgfault 1\noom_kill ${this.oomKills}\n` })
    if (args.includes('ip')) {
      return result({ stdout: '2: enp0s1    inet 192.168.66.2/24 brd 192.168.66.255 scope global enp0s1\\ x\n' })
    }
    if (args.includes('/opt/smartflows/session-start.sh')) {
      const mode = args.includes('info') ? 'info' : args.some((a) => a.startsWith('proxy=')) ? 'proxy' : 'none'
      return result({ stdout: `noise\nsmartflows-guest 1 ${mode} image=${IMAGE_ID} arch=aarch64\n` })
    }
    return result({ stdout: 'ok' })
  }

  startProxy: NonNullable<TartDriverOptions['startProxy']> = async (o) => {
    this.events.push('proxy')
    this.proxies.push(o)
    this.openProxies++
    const token = (o.sessionToken as SecretPayload).reveal()
    return {
      host: o.bindHost,
      port: 50123,
      url: new SecretPayload(`http://smartflows:${token}@${o.bindHost}:50123`),
      close: async () => void this.openProxies--
    }
  }

  find(verb: string): string[] {
    const call = this.calls.find((c) => c.argv[1] === verb)
    if (!call) throw new Error(`No call: ${verb}`)
    return call.argv
  }
  start(): string[] | undefined {
    return this.calls.find((c) => c.argv[4] === 'start')?.argv
  }
}

let root: string
let tree: string
let ownership: SandboxOwnership
let fake: FakeTart
let interfaces: ReturnType<typeof os.networkInterfaces>

const spec = (over: Partial<SandboxSpec> = {}): SandboxSpec => ({
  runId: 'run-1',
  sessionId: 's1',
  phase: 'checks',
  treePath: tree,
  treeAccess: 'read-write',
  readOnlyMounts: [],
  network: { kind: 'none' },
  resources: { cpus: 1, memoryMb: 1024, pids: 256 },
  timeoutMs: 60_000,
  image: null,
  ...over
})
const online = (over: Partial<SandboxSpec> = {}): SandboxSpec =>
  spec({ phase: 'build', network: { kind: 'allowlist', hosts: ['api.example.com'] }, ...over })

const driver = (over: Partial<TartDriverOptions> = {}) =>
  createTartDriver({
    ownership,
    guestRunnerPath: path.join(root, 'runtime', 'guest-runner.mjs'),
    run: fake.run,
    startProxy: fake.startProxy,
    hostInterfaces: () => interfaces,
    user: USER,
    platform: 'darwin',
    osRelease: '25.0.0',
    homeDir: path.join(root, 'home'),
    retryDelayMs: 0,
    ...over
  })
const open = (s: SandboxSpec, over?: Partial<TartDriverOptions>) => {
  ownership.claim({ sessionId: s.sessionId, runId: s.runId, driverId: 'tart' })
  return driver(over).open(s)
}
const owned = () => ownership.get('s1')?.resources
const expectClean = () => {
  expect([...fake.vms]).toEqual([[DEFAULT_TART_IMAGE, 'stopped']])
  expect(fake.openProxies).toBe(0)
}

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-tart-test-')))
  tree = path.join(root, 'tree')
  for (const dir of ['tree', 'context', 'home', 'runtime']) fs.mkdirSync(path.join(root, dir))
  for (const f of ['guest-runner.mjs', 'egress-proxy.mjs']) fs.writeFileSync(path.join(root, 'runtime', f), '')
  ownership = new SandboxOwnership({ homeDir: path.join(root, 'state') })
  fake = new FakeTart()
  interfaces = { en0: [iface('192.168.1.7')], bridge100: [iface(GATEWAY)] }
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('startup', () => {
  it('uses exact arguments and no proxy without a network', async () => {
    const session = await open(spec({ phase: 'hooks' }))
    expect(fake.find('clone')).toEqual(['tart', 'clone', DEFAULT_TART_IMAGE, VM])
    expect(fake.find('set')).toEqual(['tart', 'set', VM, '--cpu=1', '--memory=1024'])
    expect(fake.find('run')).toEqual([
      'tart', 'run', VM, '--no-graphics', '--no-audio', '--no-clipboard', '--net-host',
      `--dir=${tree}:tag=workspace`, `--dir=${path.join(root, 'runtime')}:ro,tag=runtime`
    ])
    expect(fake.start()).toEqual([
      'tart', 'exec', VM, '/opt/smartflows/session-start.sh', 'start',
      'uid=501', 'gid=20', 'memory=1024', 'lifetime=180', 'tree=rw'
    ])
    expect(fake.events).toEqual([
      '--version', 'list', 'get', 'list', 'clone', 'set', 'run', 'exec', 'session-start'
    ])
    expect(session.proxyUrl).toBeNull()
    expect(session).toMatchObject({
      driverId: 'tart', imageDigest: `build:${IMAGE_ID}`, unsandboxed: false,
      workspacePath: '/workspace',
      runnerCommand: ['node', '/opt/smartflows/runtime/guest-runner.mjs']
    })
    expect(fake.calls.every((c) => c.opts.env!.TART_NO_AUTO_PRUNE === '1')).toBe(true)
  })

  it('binds the proxy to the gateway before the firewall is set', async () => {
    const session = await open(online())
    expect(fake.events.slice(-4)).toEqual(['exec', 'exec', 'proxy', 'session-start'])
    expect(fake.proxies[0]).toMatchObject({ bindHost: GATEWAY, allowedHosts: ['api.example.com'] })
    expect(fake.proxies[0]!.port).toBeUndefined()
    expect(fake.start()!.slice(-3)).toEqual([
      'iface=enp0s1', 'address=192.168.66.2/24', `proxy=${GATEWAY}:50123`
    ])
    expect(session.proxyUrl!.reveal()).toContain(`@${GATEWAY}:50123`)
  })

  it.each([
    ['no bridge matches', { en0: [iface('192.168.66.9')], bridge100: [iface('192.168.70.1')] }, /did not come up/],
    ['the address is public', { bridge100: [iface('192.168.66.1', { address: '8.8.8.8', cidr: '8.8.8.8/0' })] }, /did not come up/],
    ['two bridges match', { bridge100: [iface(GATEWAY)], bridge101: [iface('192.168.66.3')] }, /More than one host/]
  ])('starts no proxy when %s', async (_, value, message) => {
    interfaces = value
    await expect(open(online(), { networkTimeoutMs: 0 })).rejects.toThrow(message)
    expect(fake.proxies).toEqual([])
    expect(owned()).toEqual([])
    expectClean()
  })

  it('shares the review tree and every context read-only', async () => {
    const session = await open(
      online({
        phase: 'review',
        treeAccess: 'read-only',
        readOnlyMounts: [{ name: 'pack', hostPath: path.join(root, 'context') }]
      })
    )
    expect(fake.find('run').filter((a) => a.startsWith('--dir='))).toEqual([
      `--dir=${tree}:ro,tag=workspace`,
      `--dir=${path.join(root, 'runtime')}:ro,tag=runtime`,
      `--dir=${path.join(root, 'context')}:ro,tag=context0`
    ])
    expect(fake.start()).toEqual(expect.arrayContaining(['tree=ro', 'context=pack']))
    expect(session.mountPath('pack')).toBe('/context/pack')
    expect(() => session.mountPath('other')).toThrow("no mount named 'other'")
  })

  it('never asks for more CPUs than the machine has', async () => {
    await open(spec({ resources: { cpus: 4096, memoryMb: 1024, pids: 9 } }))
    expect(fake.find('set')).toContain(`--cpu=${os.cpus().length}`)
  })

  it('refuses unsafe mount sources before calling Tart', async () => {
    const link = path.join(root, 'link')
    fs.symlinkSync(tree, link)
    const file = path.join(root, 'file')
    fs.writeFileSync(file, '')
    const make = (name: string): string => {
      fs.mkdirSync(path.join(root, name), { recursive: true })
      return path.join(root, name)
    }
    const bad: [string, RegExp][] = [
      [make('a:tag=runtime'), /colons/],
      [make('a\nb'), /control/],
      [make('repo/.git/objects'), /git directory/],
      [path.join(root, 'home'), /home directory/],
      [root, /home directory/],
      [link, /symbolic link/],
      [file, /only share directories/],
      [path.join(root, 'missing'), /cannot be read/],
      ['relative', /not absolute/]
    ]
    for (const [treePath, message] of bad) {
      await expect(driver().open(spec({ treePath }))).rejects.toThrow(message)
    }
    await expect(
      driver().open(spec({ readOnlyMounts: [{ name: 'x', hostPath: tree }] }))
    ).rejects.toThrow(/build tree/)
    fs.writeFileSync(path.join(root, 'runtime', 'notes.txt'), '')
    await expect(driver().open(spec())).rejects.toThrow(/only .mjs bundles/)
    expect(fake.calls).toEqual([])
  })
})

describe('firewall confirmation', () => {
  const line = (text: string) => result({ stdout: `${text}\n` })
  it.each([
    ['the script fails', fail('session-start: the firewall could not be confirmed'), /could not be confirmed/],
    ['a failed script still prints the line', { ...line(`smartflows-guest 1 proxy image=${IMAGE_ID} arch=aarch64`), exitCode: 1 }, /exit code 1/],
    ['nothing is printed', result(), /unexpected answer/],
    ['the wrong mode is confirmed', line(`smartflows-guest 1 none image=${IMAGE_ID} arch=aarch64`), /unexpected answer/],
    ['the image is outdated', line(`smartflows-guest 0 proxy image=${IMAGE_ID} arch=aarch64`), /unexpected answer/],
    ['the script hangs', result({ status: 'timed-out', exitCode: null }), /timed out/]
  ])('refuses the phase when %s', async (_, answer, message) => {
    fake.intercept = (a) => (a.includes('start') ? answer : undefined)
    const err = await open(online()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SandboxUnavailableError)
    expect((err as Error).message).toMatch(message)
    expect(owned()).toEqual([])
    expectClean()
  })
})

describe('secrets', () => {
  it('only pass over stdin', async () => {
    const session = await open(online())
    const token = (fake.proxies[0]!.sessionToken as SecretPayload).reveal()
    const secret = new SecretPayload('top-secret-login')
    await session.exec(['node', 'x'], { stdin: secret })
    await session.close()
    const visible = JSON.stringify([
      fake.calls.map((c) => [c.argv, c.opts.env]), session, ownership.get('s1')
    ])
    expect(visible).not.toContain(token)
    expect(visible).not.toContain('top-secret-login')
    expect(fake.calls.find((c) => c.argv.includes('x'))!.opts.stdin).toBe(secret)
  })
})

describe('exec', () => {
  const command = (outcome: () => ProcessResult | Promise<ProcessResult>): void => {
    fake.intercept = (a) => (a.at(-1) === 'cmd' ? outcome() : undefined)
  }

  it('drops all rights and keeps the private home', async () => {
    const session = await open(spec())
    const res = await session.exec(['echo', 'hi'], { env: { A: 'b', HOME: '/evil' }, timeoutMs: 5 })
    expect(res).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'ok' })
    const call = fake.calls.find((c) => c.argv.includes('echo'))!
    expect(call.argv).toEqual([
      'tart', 'exec', VM, 'prlimit', '--nproc=256:256', '--core=0:0',
      'setpriv', '--reuid=501', '--regid=20', '--clear-groups', '--inh-caps=-all',
      '--ambient-caps=-all', '--bounding-set=-all', '--no-new-privs',
      'env', '-i',
      'PATH=/opt/smartflows/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      'LANG=C.UTF-8', 'USER=builder', 'LOGNAME=builder', 'A=b', 'HOME=/home/builder',
      'SMARTFLOWS_GUEST_HOME=/home/builder',
      'sh', '-c', 'umask 022; cd /workspace && exec "$@"', 'sh', 'echo', 'hi'
    ])
    expect(call.opts.timeoutMs).toBe(5)
    expect(call.opts.env).not.toHaveProperty('A')
    await session.exec(['cat'], { stdin: 'text' })
    expect(fake.calls.find((c) => c.argv.at(-1) === 'cat')!.argv.slice(0, 4)).toEqual([
      'tart', 'exec', '-i', VM
    ])
    await expect(session.exec(['x'], { env: { 'A=B': 'c' } })).rejects.toThrow('Invalid variable')
  })

  it.each(['timed-out', 'cancelled'] as const)('removes everything when %s', async (status) => {
    const session = await open(online())
    command(() => result({ status, exitCode: null }))
    expect(await session.exec(['cmd'])).toMatchObject({ status, exitCode: null })
    expectClean()
    await expect(session.exec(['cmd'])).rejects.toThrow('is closed')
  })

  it('removes everything when an output callback throws', async () => {
    const session = await open(online())
    command(() => Promise.reject(new Error('callback')))
    await expect(session.exec(['cmd'])).rejects.toThrow('callback')
    expectClean()
  })

  it('maps a grown OOM counter to resource-killed, but not in a recovered agent phase', async () => {
    command(() => {
      fake.oomKills++
      return result()
    })
    const build = await open(spec({ phase: 'build' }))
    expect((await build.exec(['cmd'])).status).toBe('exited')
    // The old kill must not be blamed on the next command.
    command(() => fail('', 137))
    expect(await build.exec(['cmd'])).toMatchObject({ status: 'exited', exitCode: 137 })
    await build.close()

    fake.oomKills = 0
    const checks = await open(spec({ sessionId: 's2' }))
    command(() => {
      fake.oomKills++
      return result()
    })
    expect(await checks.exec(['cmd'])).toMatchObject({ status: 'resource-killed', exitCode: null })
    expectClean()
  })

  it('rejects when the VM died under the command', async () => {
    const session = await open(spec())
    fake.intercept = (a) => (a[0] === 'exec' ? fail(`VM "${VM}" is not running`) : undefined)
    await expect(session.exec(['cmd'])).rejects.toThrow('stopped answering')
    expectClean()
  })

  it('close() cancels a running command', async () => {
    const session = await open(spec())
    fake.intercept = (a, o) =>
      a.at(-1) === 'cmd'
        ? new Promise((resolve) =>
            o.signal!.addEventListener('abort', () =>
              resolve(result({ status: 'cancelled', exitCode: null }))
            )
          )
        : undefined
    const pending = session.exec(['cmd'])
    await session.close()
    expect((await pending).status).toBe('cancelled')
  })
})

describe('cleanup', () => {
  it('records the VM before it is cloned and forgets it once it is gone', async () => {
    let seen: unknown
    fake.onClone = () => (seen = owned())
    const session = await open(online())
    expect(seen).toEqual([{ kind: 'vm', name: VM }])
    await session.close()
    expect(owned()).toEqual([])
    expectClean()
    expect(fake.find('stop')).toEqual(['tart', 'stop', VM, '--timeout=5'])
    expect(fake.find('delete')).toEqual(['tart', 'delete', VM])
    const count = fake.calls.length
    await session.close()
    expect(fake.calls).toHaveLength(count)
  })

  it('retries once, reports the name, and succeeds on a second close', async () => {
    const session = await open(online())
    fake.intercept = (a) => (a[0] === 'delete' ? fail('busy') : undefined)
    const err = await session.close().catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SandboxTeardownError)
    expect(err).toMatchObject({ resourceName: VM })
    expect(fake.calls.filter((c) => c.argv[1] === 'delete')).toHaveLength(2)
    expect(owned()).toHaveLength(1)
    expect(fake.vms.get(VM)).toBe('stopped')
    fake.intercept = () => undefined
    await session.close()
    expect(owned()).toEqual([])
  })

  it('deletes a VM that `tart stop` could not stop', async () => {
    const session = await open(spec())
    fake.intercept = (a) => (a[0] === 'stop' ? fail('no') : undefined)
    await session.close()
    expectClean()
  })

  it.each([
    ['clone', /Could not clone the sandbox VM: no space/],
    ['set', /Could not configure the sandbox VM: no space/],
    ['run', /The sandbox VM stopped: no space/]
  ])('cleans up when `tart %s` fails', async (verb, message) => {
    fake.intercept = (a) => (a[0] === verb ? fail('no space') : undefined)
    await expect(open(online())).rejects.toThrow(message)
    expect(owned()).toEqual([])
    expectClean()
  })

  it('cleans up when the agent never answers or the proxy cannot start', async () => {
    fake.intercept = (a) => (a.at(-1) === 'true' ? fail('is the Tart Guest Agent running?') : undefined)
    await expect(open(spec(), { bootTimeoutMs: 0 })).rejects.toThrow(/guest agent.*does not answer/)
    expectClean()
    fake.intercept = () => undefined
    const startProxy = () => Promise.reject(new Error('EADDRNOTAVAIL'))
    await expect(open(online({ sessionId: 's2' }), { startProxy })).rejects.toThrow('EADDRNOTAVAIL')
    expectClean()
  })

  it('reports a cleanup failure after a failed open', async () => {
    fake.intercept = (a) => {
      if (a[0] === 'set') return fail('first problem')
      return a[0] === 'delete' ? fail('busy') : undefined
    }
    const err = await open(spec()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SandboxTeardownError)
    expect((err as Error).message).toMatch(/busy.*first problem/)
  })

  it('leaves a VM alone that has its name but no record', async () => {
    fake.vms.set(VM, 'running')
    await expect(open(spec())).rejects.toThrow('already exists')
    expect(owned()).toEqual([])
    expect(fake.vms.get(VM)).toBe('running')
  })

  it('works through the registry on abort', async () => {
    const registry = new SandboxRegistry({
      ownership, maxConcurrent: 1, platform: 'darwin', drivers: { tart: () => driver() }
    })
    const selection = await registry.select({ config: { backend: 'auto', allowUnsafeLocal: false } })
    const abort = new AbortController()
    await registry.open(selection, online(), { signal: abort.signal })
    abort.abort()
    await registry.closeAll()
    expectClean()
    expect(ownership.list().records).toEqual([])
  })
})

describe('reapOrphans', () => {
  const dead = (id: string, name = sandboxResourceName(id, 'vm')): string => {
    const other = new SandboxOwnership({ homeDir: path.join(root, 'state'), pid: 99999 })
    other.claim({ sessionId: id, runId: 'r', driverId: 'tart' })
    other.addResource(id, { kind: 'vm', name })
    fake.vms.set(name, 'stopped')
    return name
  }
  const isAlive = (pid: number) => pid === process.pid

  it('removes only VMs of dead owners', async () => {
    await open(spec())
    const name = dead('dead')
    fake.vms.set('sf-without-record', 'stopped')
    fake.vms.set('my-vm', 'stopped')
    expect(await driver().reapOrphans(isAlive)).toEqual([name])
    expect([...fake.vms.keys()]).toEqual([DEFAULT_TART_IMAGE, VM, 'sf-without-record', 'my-vm'])
  })

  it.each(['my-vm', 'sf-other'])('never trusts a record that names %s', async (name) => {
    dead('dead', name)
    await expect(driver().reapOrphans(isAlive)).rejects.toThrow(SandboxTeardownError)
    expect(fake.vms.has(name)).toBe(true)
  })

  it('throws when one cannot be removed, but still tries the rest', async () => {
    const [a, b] = [dead('a'), dead('b')]
    fake.intercept = (args) => (args[0] === 'delete' && args[1] === a ? fail('busy') : undefined)
    await expect(driver().reapOrphans(isAlive)).rejects.toThrow('busy')
    expect(fake.vms.has(b)).toBe(false)
  })

  it('does not need Tart when there is nothing to reap', async () => {
    expect(await driver().reapOrphans(() => true)).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

describe('probe', () => {
  it('boots a disposable clone once and removes it', async () => {
    const d = driver()
    const ready = { available: true, version: '2.41.1', imageDigest: `build:${IMAGE_ID}`, architecture: 'arm64' }
    expect(await d.probe()).toEqual(ready)
    expect(await d.probe()).toEqual(ready)
    expect(fake.calls.filter((c) => c.argv[1] === 'clone')).toHaveLength(1)
    expect(fake.find('run').some((a) => a.startsWith('--dir='))).toBe(false)
    expect(ownership.list().records).toEqual([])
    expectClean()
  })

  it('reports an image without a working agent or session script', async () => {
    fake.intercept = (a) => (a.at(-1) === 'true' ? fail('no agent') : undefined)
    expect(await driver({ bootTimeoutMs: 0 }).probe()).toMatchObject({
      available: false, detail: expect.stringMatching(/guest agent/)
    })
    fake.intercept = (a) => (a.at(-1) === 'info' ? result({ exitCode: 125 }) : undefined)
    expect(await driver().probe()).toMatchObject({
      available: false, detail: expect.stringMatching(/not a current SmartFlows guest/)
    })
    expect(ownership.list().records).toEqual([])
    expectClean()
  })

  it('leaves a record for the reaper when its clone cannot be removed', async () => {
    fake.intercept = (a) => (a[0] === 'delete' ? fail('busy') : undefined)
    await expect(driver().probe()).rejects.toThrow(SandboxTeardownError)
    fake.intercept = () => undefined
    expect(await driver().reapOrphans(() => true)).toHaveLength(1)
    expectClean()
  })

  it.each<[string, Partial<TartDriverOptions>, Handler, RegExp]>([
    ['another platform', { platform: 'linux' }, () => undefined, /only runs on macOS/],
    ['an old macOS', { osRelease: '24.6.0' }, () => undefined, /macOS 26/],
    ['the root user', { user: { uid: 0, gid: 0 } }, () => undefined, /as root/],
    ['a missing command', {}, () => Promise.reject(Object.assign(new Error('x'), { code: 'ENOENT' })), /not found/],
    ['an old Tart', {}, (a) => (a[0] === '--version' ? result({ stdout: '2.9.9\n' }) : undefined), /2\.9\.9 is too old/],
    ['an unknown Tart', {}, (a) => (a[0] === '--version' ? result({ stdout: 'SNAPSHOT\n' }) : undefined), /cannot be read/],
    ['a missing image', { image: 'other' }, () => undefined, /'other' is missing/],
    ['a running image', {}, (a) => (a[0] === 'get' ? result({ stdout: '{"State":"running"}' }) : undefined), /not stopped/]
  ])('refuses %s in probe and open', async (_, over, intercept, detail) => {
    fake.intercept = intercept
    const readiness = await driver(over).probe()
    expect(readiness.available).toBe(false)
    expect(readiness.detail).toMatch(detail)
    expect(readiness.remediation).toBeTruthy()
    await expect(open(online(), over)).rejects.toThrow(detail)
    expect(fake.calls.some((c) => c.argv[1] === 'clone')).toBe(false)
  })

  it('never downloads a remote image, and uses one that was pulled', async () => {
    const image = 'ghcr.io/me/guest:1'
    await expect(open(spec({ image }))).rejects.toThrow(`Run \`tart pull ${image}\``)
    fake.remote.push(image)
    await driver().open(spec({ image }))
    expect(fake.find('clone')).toEqual(['tart', 'clone', image, VM])
  })

  it.each(['--help', 'sf-other'])('refuses the image name %s', async (image) => {
    await expect(open(spec({ image }))).rejects.toThrow(/Invalid Tart image|disposable/)
    expect(fake.calls.some((c) => c.argv[1] === 'clone')).toBe(false)
  })
})
