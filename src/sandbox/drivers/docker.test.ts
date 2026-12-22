import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SandboxOwnership } from '../ownership'
import type { ProcessResult, ProcessRunner, RunProcessOptions } from '../process'
import { SandboxRegistry } from '../registry'
import { SandboxTeardownError, SecretPayload, type SandboxSpec } from '../types'
import {
  DEFAULT_DOCKER_IMAGE,
  buildImage,
  createDockerDriver,
  startAttachedProcess,
  type AttachedStarter,
  type DockerDriverOptions
} from './docker'

const DIGEST = `sha256:${'a'.repeat(64)}`
const USER = { uid: 1234, gid: 5678 }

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

const daemon = (over: Record<string, unknown> = {}): ProcessResult =>
  result({
    stdout: JSON.stringify({
      version: '29.1.0',
      os: 'linux',
      cpus: 8,
      memoryLimit: true,
      pidsLimit: true,
      security: ['name=seccomp,profile=builtin'],
      ...over
    })
  })

type Handler = (args: string[], opts: RunProcessOptions) => ProcessResult | undefined | Promise<ProcessResult | undefined>

/** Imitates the daemon well enough to know which resources exist. */
class FakeDocker {
  readonly calls: { argv: string[]; opts: RunProcessOptions }[] = []
  readonly containers = new Set<string>()
  readonly networks = new Set<string>()
  readonly inputs: string[] = []
  readonly starts: string[][] = []
  stopped = 0
  oomKills = 0
  /** Return a result to replace the default behaviour. */
  intercept: Handler = () => undefined
  ready: () => Promise<string> = async () => '{"ready":true}'
  onCreate: (name: string) => void = () => {}

  run: ProcessRunner = async (argv, opts = {}) => {
    this.calls.push({ argv: [...argv], opts })
    const args = argv.slice(1)
    const special = await this.intercept(args, opts)
    if (special) return special
    const verb = args[0] === 'network' ? `network ${args[1]}` : args[0]!
    const name = args.find((a) => a.startsWith('--name='))?.slice(7)
    switch (verb) {
      case 'info':
        return daemon()
      case 'image':
        return result({ stdout: `${DIGEST} arm64\n` })
      case 'run':
      case 'create':
        this.onCreate(name!)
        this.containers.add(name!)
        return result()
      case 'network create':
        this.onCreate(args.at(-1)!)
        this.networks.add(args.at(-1)!)
        return result()
      case 'ps':
        return result({ stdout: [...this.containers].join('\n') })
      case 'network ls':
        return result({ stdout: [...this.networks].join('\n') })
      case 'rm':
        for (const id of args.slice(3)) this.containers.delete(id)
        return result()
      case 'network rm':
        for (const id of args.slice(2)) this.networks.delete(id)
        return result()
      case 'exec':
        return args.includes('/sys/fs/cgroup/memory.events')
          ? result({ exitCode: 1, stdout: `oom 0\noom_kill ${this.oomKills}\noom_group_kill 0\n` })
          : result({ stdout: 'ok' })
      default:
        return result()
    }
  }

  start: AttachedStarter = (argv, opts) => {
    this.starts.push([...argv])
    this.inputs.push(opts.input.reveal())
    return { firstLine: this.ready(), stop: () => void this.stopped++ }
  }

  find(...prefix: string[]): string[] {
    const call = this.calls.find((c) => prefix.every((p, i) => c.argv[i + 1] === p))
    if (!call) throw new Error(`No call: ${prefix.join(' ')}`)
    return call.argv
  }
}

let root: string
let tree: string
let ownership: SandboxOwnership
let fake: FakeDocker

const spec = (over: Partial<SandboxSpec> = {}): SandboxSpec => ({
  runId: 'run-1',
  sessionId: 's1',
  phase: 'checks',
  treePath: tree,
  treeAccess: 'read-write',
  readOnlyMounts: [],
  network: { kind: 'none' },
  resources: { cpus: 2, memoryMb: 1024, pids: 256 },
  timeoutMs: 60_000,
  image: null,
  ...over
})

const online = (over: Partial<SandboxSpec> = {}): SandboxSpec =>
  spec({ phase: 'build', network: { kind: 'allowlist', hosts: ['api.example.com'] }, ...over })

const driver = (over: Partial<DockerDriverOptions> = {}) =>
  createDockerDriver({
    ownership,
    guestRunnerPath: path.join(root, 'guest-runner.mjs'),
    egressProxyPath: path.join(root, 'egress-proxy.mjs'),
    run: fake.run,
    startAttached: fake.start,
    user: USER,
    homeDir: path.join(root, 'home'),
    retryDelayMs: 0,
    ...over
  })

const open = (s: SandboxSpec, over?: Partial<DockerDriverOptions>) => {
  ownership.claim({ sessionId: s.sessionId, runId: s.runId, driverId: 'docker' })
  return driver(over).open(s)
}
const owned = () => ownership.get('s1')?.resources.map((r) => r.kind)

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-docker-test-')))
  tree = path.join(root, 'tree')
  for (const dir of ['tree', 'context', 'home']) fs.mkdirSync(path.join(root, dir))
  for (const f of ['guest-runner.mjs', 'egress-proxy.mjs']) fs.writeFileSync(path.join(root, f), '')
  ownership = new SandboxOwnership({ homeDir: path.join(root, 'state') })
  fake = new FakeDocker()
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const HARDENING = [
  '--pull=never', '--init', '--user=1234:5678', '--cap-drop=ALL',
  '--security-opt=no-new-privileges', '--read-only', '--log-driver=none', '--ulimit=core=0',
  ...['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY'].flatMap((k) => [
    `--env=${k}=`,
    `--env=${k.toLowerCase()}=`
  ]),
  '--label=smartflows.managed=true', '--label=smartflows.run=run-1', '--label=smartflows.session=s1'
]
const guestTail = (memoryMb: number): string[] => [
  '--mount', `type=bind,source=${path.join(root, 'guest-runner.mjs')},destination=/opt/smartflows/runtime/guest-runner.mjs,readonly`,
  '--tmpfs', `/home/builder:rw,exec,nosuid,nodev,size=${memoryMb / 2}m,uid=1234,gid=5678,mode=0700`,
  '--tmpfs', `/tmp:rw,exec,nosuid,nodev,size=${memoryMb / 4}m,uid=1234,gid=5678,mode=1777`,
  '--tmpfs', `/var/tmp:rw,exec,nosuid,nodev,size=${memoryMb / 8}m,uid=1234,gid=5678,mode=1777`,
  '--env=HOME=/home/builder', '--env=SMARTFLOWS_GUEST_HOME=/home/builder',
  '--env=USER=builder', '--env=LOGNAME=builder',
  '--workdir=/workspace', '--entrypoint=sleep', DIGEST, '180'
]

describe('container arguments', () => {
  it.each(['checks', 'hooks'] as const)('gives the %s phase no network and no proxy', async (phase) => {
    const session = await open(spec({ phase }))
    const argv = fake.find('run')
    const name = argv[3]!.slice(7)
    expect(argv).toEqual([
      'docker', 'run', '--detach', `--name=${name}`,
      ...HARDENING, `--label=smartflows.phase=${phase}`,
      '--cpus=2', '--memory=1024m', '--memory-swap=1024m', '--pids-limit=256',
      '--network=none',
      '--mount', `type=bind,source=${tree},destination=/workspace`,
      ...guestTail(1024)
    ])
    expect(session.proxyUrl).toBeNull()
    expect(fake.starts).toEqual([])
    expect(fake.networks.size).toBe(0)
    expect(session).toMatchObject({
      driverId: 'docker', imageDigest: DIGEST, unsandboxed: false, workspacePath: '/workspace',
      runnerCommand: ['node', '/opt/smartflows/runtime/guest-runner.mjs']
    })
  })

  it.each(['setup', 'build', 'hooks'] as const)(
    'puts the %s phase on an internal network behind the proxy',
    async (phase) => {
      const session = await open(online({ phase }))
      const create = fake.find('network', 'create')
      const net = create.at(-1)!
      expect(create).toEqual([
        'docker', 'network', 'create', '--driver=bridge', '--internal', '--ipv6=false',
        '--opt=com.docker.network.bridge.gateway_mode_ipv4=isolated',
        ...HARDENING.slice(-3), `--label=smartflows.phase=${phase}`, net
      ])
      expect(fake.find('run').filter((a) => a.startsWith('--network'))).toEqual([`--network=${net}`])

      const proxy = fake.find('create')
      const proxyName = proxy.find((a) => a.startsWith('--name='))!
      expect(proxy).toEqual([
        'docker', 'create', '--interactive', '--attach=stdin', '--attach=stdout', '--attach=stderr',
        proxyName,
        ...HARDENING, `--label=smartflows.phase=${phase}`,
        '--cpus=1', '--memory=256m', '--memory-swap=256m', '--pids-limit=64',
        `--network=name=${net},alias=egress-proxy`,
        '--mount', `type=bind,source=${path.join(root, 'egress-proxy.mjs')},destination=/opt/smartflows/runtime/egress-proxy.mjs,readonly`,
        '--workdir=/', '--entrypoint=node', DIGEST, '/opt/smartflows/runtime/egress-proxy.mjs'
      ])
      expect(fake.find('network', 'connect').slice(3)).toEqual(['bridge', proxyName.slice(7)])
      expect(fake.starts).toEqual([
        ['docker', 'start', '--attach', '--interactive', proxyName.slice(7)]
      ])
      const config = JSON.parse(fake.inputs[0]!) as { token: string }
      expect(config).toEqual({
        token: expect.any(String), allowedHosts: ['api.example.com'], bindHost: 'egress-proxy', port: 3128
      })
      expect(session.proxyUrl!.reveal()).toBe(`http://smartflows:${config.token}@egress-proxy:3128`)
    }
  )

  it('mounts the review tree and every context read-only', async () => {
    const session = await open(
      online({
        phase: 'review',
        treeAccess: 'read-only',
        readOnlyMounts: [{ name: 'pack', hostPath: path.join(root, 'context') }]
      })
    )
    const mounts = fake.find('run').filter((_, i, all) => all[i - 1] === '--mount')
    expect(mounts).toHaveLength(3)
    expect(mounts.every((m) => m.endsWith(',readonly'))).toBe(true)
    expect(mounts[1]).toContain('destination=/context/pack,')
    expect(session.mountPath('pack')).toBe('/context/pack')
    expect(() => session.mountPath('other')).toThrow("no mount named 'other'")
  })

  it('never asks for more CPUs than the machine has', async () => {
    fake.intercept = (a) => (a[0] === 'info' ? daemon({ cpus: 1 }) : undefined)
    await open(spec())
    expect(fake.find('run')).toContain('--cpus=1')
  })

  it('refuses unsafe mount sources before creating anything', async () => {
    const link = path.join(root, 'link')
    fs.symlinkSync(tree, link)
    const make = (name: string): string => {
      fs.mkdirSync(path.join(root, name), { recursive: true })
      return path.join(root, name)
    }
    const bad: [string, RegExp][] = [
      [make('a,readonly=false'), /commas/],
      [make('a"b'), /quotes/],
      [make('a\nb'), /control/],
      [make('repo/.git'), /git directory/],
      [make('repo/.git/objects'), /git directory/],
      [path.join(root, 'home'), /home directory/],
      [root, /home directory/],
      ['/', /home directory/],
      [link, /symbolic link/],
      [path.join(root, 'missing'), /cannot be read/],
      ['relative', /not absolute/]
    ]
    for (const [treePath, message] of bad) {
      await expect(driver().open(spec({ treePath }))).rejects.toThrow(message)
    }
    await expect(
      driver().open(spec({ readOnlyMounts: [{ name: 'x', hostPath: tree }] }))
    ).rejects.toThrow(/build tree/)
    expect(fake.calls).toEqual([])
  })

  it('refuses an image name that would be read as an option', async () => {
    await expect(open(spec({ image: '--privileged' }))).rejects.toThrow('Invalid Docker image name')
    expect(fake.calls.some((c) => c.argv[1] === 'run')).toBe(false)
  })
})

describe('secrets', () => {
  it('only pass over stdin', async () => {
    const session = await open(online())
    const token = (JSON.parse(fake.inputs[0]!) as { token: string }).token
    const secret = new SecretPayload('top-secret-login')
    await session.exec(['node', 'x'], { stdin: secret })
    await session.close()

    const visible = JSON.stringify([
      fake.starts,
      fake.calls.map((c) => [c.argv, c.opts.env]),
      session,
      ownership.get('s1')
    ])
    expect(visible).not.toContain(token)
    expect(visible).not.toContain('top-secret-login')
    expect(fake.calls.find((c) => c.argv.includes('x'))!.opts.stdin).toBe(secret)
  })
})

describe('ownership', () => {
  it('records each resource before it is created', async () => {
    const seen: string[] = []
    fake.onCreate = (name) => {
      const resource = ownership.get('s1')!.resources.find((r) => r.name === name)
      seen.push(resource ? resource.kind : `unrecorded ${name}`)
    }
    const session = await open(online())
    expect(seen.sort()).toEqual(['container', 'network', 'proxy'])
    await session.close()
    expect(owned()).toEqual([])
  })
})

describe('exec', () => {
  it('runs in the container and keeps the private home', async () => {
    const session = await open(spec())
    const res = await session.exec(['echo', 'hi'], { env: { A: 'b', HOME: '/evil' }, timeoutMs: 5 })
    expect(res).toMatchObject({ status: 'exited', exitCode: 0, stdout: 'ok' })
    expect(Object.keys(res)).not.toContain('signal')
    const call = fake.calls.find((c) => c.argv.includes('echo'))!
    expect(call.argv).toEqual([
      'docker', 'exec', '--interactive', '--env=A=b', '--env=HOME=/home/builder',
      '--env=SMARTFLOWS_GUEST_HOME=/home/builder', fake.find('run')[3]!.slice(7),
      'sh', '-c', 'umask 022; exec "$@"', 'sh', 'echo', 'hi'
    ])
    expect(call.opts.timeoutMs).toBe(5)
    expect(call.opts.env).not.toHaveProperty('A')
    await expect(session.exec(['x'], { env: { 'A=B': 'c' } })).rejects.toThrow('Invalid variable')
  })

  const command = (outcome: () => ProcessResult | Promise<ProcessResult>): void => {
    fake.intercept = (a) => (a[0] === 'exec' && a.at(-1) === 'cmd' ? outcome() : undefined)
  }

  it.each(['timed-out', 'cancelled'] as const)('removes everything when %s', async (status) => {
    const session = await open(online())
    command(() => result({ status, exitCode: null }))
    expect(await session.exec(['cmd'])).toMatchObject({ status, exitCode: null })
    expect(fake.containers.size + fake.networks.size).toBe(0)
    expect(fake.stopped).toBe(1)
    await expect(session.exec(['cmd'])).rejects.toThrow('is closed')
  })

  it('removes everything when an output callback throws', async () => {
    const session = await open(online())
    command(() => Promise.reject(new Error('callback')))
    await expect(session.exec(['cmd'])).rejects.toThrow('callback')
    expect(fake.containers.size + fake.networks.size).toBe(0)
  })

  it('maps a grown OOM counter to resource-killed and removes the container', async () => {
    const session = await open(spec())
    command(() => {
      fake.oomKills = 1
      return fail('', 137)
    })
    expect(await session.exec(['cmd'])).toMatchObject({ status: 'resource-killed', exitCode: null })
    expect(fake.containers.size).toBe(0)
  })

  it('reports an OOM below a successful runner in checks, but not in an agent phase', async () => {
    command(() => {
      fake.oomKills++
      return result()
    })
    const checks = await open(spec())
    expect((await checks.exec(['cmd'])).status).toBe('resource-killed')

    fake.oomKills = 0
    const build = await open(spec({ sessionId: 's2', phase: 'build' }))
    expect((await build.exec(['cmd'])).status).toBe('exited')
    // The old kill must not be blamed on the next command.
    command(() => fail('', 1))
    expect(await build.exec(['cmd'])).toMatchObject({ status: 'exited', exitCode: 1 })
  })

  it('does not take every exit code 137 for an OOM', async () => {
    const session = await open(spec())
    command(() => fail('', 137))
    expect(await session.exec(['cmd'])).toMatchObject({ status: 'exited', exitCode: 137 })
  })

  it.each([
    ['false true', 'resource-killed'],
    ['true true', 'resource-killed'],
    ['true false', 'exited']
  ])('falls back to the container state (%s)', async (state, status) => {
    const session = await open(spec())
    fake.intercept = (a) => {
      if (a[0] === 'container') return result({ stdout: `${state}\n` })
      if (a[0] === 'exec') return a.at(-1) === 'cmd' ? fail('', 137) : fail('not running')
      return undefined
    }
    expect((await session.exec(['cmd'])).status).toBe(status)
  })

  it('rejects when the container stopped for another reason', async () => {
    const session = await open(spec())
    fake.intercept = (a) => {
      if (a[0] === 'container') return result({ stdout: 'false false\n' })
      return a[0] === 'exec' ? fail('not running') : undefined
    }
    await expect(session.exec(['cmd'])).rejects.toThrow('stopped unexpectedly')
    expect(fake.containers.size).toBe(0)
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
  it('removes only resources with the labels of this session', async () => {
    const session = await open(online())
    await session.close()
    const filters = ['--filter=label=smartflows.managed=true', '--filter=label=smartflows.session=s1']
    expect(fake.find('ps')).toEqual(['docker', 'ps', '--all', '--quiet', '--no-trunc', ...filters])
    expect(fake.find('network', 'ls').slice(-2)).toEqual(filters)
    expect(fake.find('rm').slice(0, 4)).toEqual(['docker', 'rm', '--force', '--volumes'])
    const count = fake.calls.length
    await session.close()
    expect(fake.calls).toHaveLength(count)
  })

  it('reports a resource that will not go away, then succeeds on a second close', async () => {
    const session = await open(spec())
    fake.intercept = (a) => (a[0] === 'rm' ? fail('device busy') : undefined)
    await expect(session.close()).rejects.toThrow(SandboxTeardownError)
    expect(owned()).toEqual(['container'])
    fake.intercept = () => undefined
    await session.close()
    expect(owned()).toEqual([])
  })

  it.each([
    ['network', (a: string[]) => a[0] === 'network' && a[1] === 'create'],
    ['proxy', (a: string[]) => a[0] === 'create'],
    ['container', (a: string[]) => a[0] === 'run']
  ])('cleans up when the %s cannot be created', async (kind, match) => {
    fake.intercept = (a) => (match(a) ? fail('no space') : undefined)
    await expect(open(online())).rejects.toThrow(`Could not create the sandbox ${kind}: no space`)
    expect(fake.containers.size + fake.networks.size).toBe(0)
    expect(owned()).toEqual([])
  })

  it('cleans up when the proxy fails, and only after the guest has settled', async () => {
    fake.ready = () => Promise.reject(new Error('bad config'))
    fake.intercept = async (a) => {
      if (a[0] === 'run') await new Promise((resolve) => setTimeout(resolve, 20))
      return undefined
    }
    await expect(open(online())).rejects.toThrow('The egress proxy did not start: bad config')
    expect(fake.containers.size + fake.networks.size).toBe(0)
    expect(fake.stopped).toBe(1)
    expect(owned()).toEqual([])
  })

  it('keeps the record of a creation that may still finish', async () => {
    fake.intercept = (a) => (a[0] === 'run' ? result({ status: 'timed-out', exitCode: null }) : undefined)
    await expect(open(spec())).rejects.toThrow('timed out')
    expect(owned()).toEqual(['container'])
  })

  it('reports a cleanup failure after a failed open', async () => {
    fake.intercept = (a) => {
      if (a[0] === 'run') return fail('first problem')
      return a[0] === 'ps' ? fail('daemon gone') : undefined
    }
    const err = await open(spec()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(SandboxTeardownError)
    expect((err as Error).message).toMatch(/daemon gone.*first problem/)
  })

  it('works through the registry on abort', async () => {
    const registry = new SandboxRegistry({
      ownership,
      maxConcurrent: 1,
      drivers: { docker: () => driver() }
    })
    const selection = await registry.select({ config: { backend: 'docker', allowUnsafeLocal: false } })
    const abort = new AbortController()
    await registry.open(selection, online(), { signal: abort.signal })
    abort.abort()
    await registry.closeAll()
    expect(fake.containers.size + fake.networks.size).toBe(0)
    expect(ownership.list().records).toEqual([])
  })
})

describe('reapOrphans', () => {
  it('removes the resources of dead owners only', async () => {
    await open(spec({ sessionId: 'live' }))
    const dead = new SandboxOwnership({ homeDir: path.join(root, 'state'), pid: 99999 })
    dead.claim({ sessionId: 'dead', runId: 'r', driverId: 'docker' })
    dead.addResource('dead', { kind: 'container', name: 'sf-dead' })
    fake.calls.length = 0
    expect(await driver().reapOrphans((pid) => pid === process.pid)).toEqual(['sf-dead'])
    expect(JSON.stringify(fake.calls.map((c) => c.argv))).not.toContain('session=live')
  })

  it('throws when one cannot be removed, but still tries the rest', async () => {
    for (const id of ['a', 'b']) ownership.claim({ sessionId: id, runId: 'r', driverId: 'docker' })
    fake.intercept = (a) => (a.join().includes('session=a') ? fail('down') : undefined)
    await expect(driver().reapOrphans(() => false)).rejects.toThrow(SandboxTeardownError)
    expect(fake.calls.some((c) => c.argv.join().includes('session=b'))).toBe(true)
  })

  it('does not need Docker when there is nothing to reap', async () => {
    expect(await driver().reapOrphans(() => true)).toEqual([])
    expect(fake.calls).toEqual([])
  })
})

describe('probe', () => {
  it('reports version, digest and architecture', async () => {
    expect(await driver().probe()).toEqual({
      available: true, version: '29.1.0', imageDigest: DIGEST, architecture: 'arm64'
    })
  })

  it('points to the build command when the image is missing', async () => {
    fake.intercept = (a) => (a[0] === 'image' ? fail('Error: No such image: x') : undefined)
    expect(await driver().probe()).toMatchObject({
      available: false,
      detail: `The sandbox image '${DEFAULT_DOCKER_IMAGE}' is missing.`,
      remediation: 'Run `smartflows sandbox build`.'
    })
    expect(await driver({ image: 'me/own:2' }).probe()).toMatchObject({
      remediation: 'Run `docker pull me/own:2` or build it.'
    })
    await expect(open(spec())).rejects.toThrow('is missing')
    expect(owned()).toEqual([])
  })

  it('reports a missing client', async () => {
    fake.intercept = () => Promise.reject(Object.assign(new Error('spawn'), { code: 'ENOENT' }))
    expect(await driver().probe()).toMatchObject({
      available: false, detail: 'The `docker` command was not found.'
    })
  })

  it.each([
    ['a stopped daemon', result({ exitCode: 1, stdout: '{"version":""}', stderr: 'Cannot connect' }), /Cannot connect/],
    ['an old engine', daemon({ version: '27.5.1' }), /cannot hide the host/],
    ['Windows containers', daemon({ os: 'windows' }), /windows/],
    ['rootless mode', daemon({ security: ['name=rootless'] }), /remaps user IDs/],
    ['missing limits', daemon({ pidsLimit: false }), /does not enforce/]
  ])('refuses %s in probe and open', async (_, info, detail) => {
    fake.intercept = (a) => (a[0] === 'info' ? info : undefined)
    const readiness = await driver().probe()
    expect(readiness.available).toBe(false)
    expect(readiness.detail).toMatch(detail)
    expect(readiness.remediation).toBeTruthy()
    await expect(open(online())).rejects.toThrow(detail)
    expect(owned()).toEqual([])
  })

  it('refuses to run as root or without user IDs', async () => {
    expect((await driver({ user: { uid: 0, gid: 0 } }).probe()).detail).toMatch(/root/)
    expect((await driver({ user: null }).probe()).available).toBe(false)
  })
})

describe('buildImage', () => {
  it('builds the default image for the host user from the given context only', async () => {
    const out: string[] = []
    const built = await buildImage({
      contextDir: '/pkg/contrib/sandbox', user: USER, run: fake.run,
      buildArgs: { CODEX_VERSION: '1.2.3' }, onOutput: (c) => out.push(String(c))
    })
    expect(built).toEqual({ image: DEFAULT_DOCKER_IMAGE, imageDigest: DIGEST })
    expect(fake.find('build')).toEqual([
      'docker', 'build', '--load', '--progress=plain', `--tag=${DEFAULT_DOCKER_IMAGE}`,
      '--file=/pkg/contrib/sandbox/Dockerfile', '--build-arg=BUILDER_UID=1234',
      '--build-arg=BUILDER_GID=5678', '--build-arg=CODEX_VERSION=1.2.3', '/pkg/contrib/sandbox'
    ])
  })

  it('reports a failed build', async () => {
    fake.intercept = (a) => (a[0] === 'build' ? fail('step 3 failed') : undefined)
    await expect(buildImage({ contextDir: '/x', user: USER, run: fake.run })).rejects.toThrow('step 3')
  })
})

describe('startAttachedProcess', () => {
  const start = (script: string, readyTimeoutMs = 10_000) =>
    startAttachedProcess([process.execPath, '-e', script], {
      input: new SecretPayload('hello'),
      env: { PATH: process.env.PATH ?? '' },
      readyTimeoutMs
    })

  it('sends the input, returns the first line and leaves stdin open', async () => {
    const child = start(
      `process.stdin.once('data', d => process.stdout.write('got ' + d + 'more'));
       process.stdin.on('end', () => process.stdout.write('ended'))`
    )
    expect(await child.firstLine).toBe('got hello')
    child.stop()
  })

  it('rejects with the error output when the process ends first', async () => {
    await expect(start(`console.error('broken'); process.exit(3)`).firstLine).rejects.toThrow('broken')
  })

  it('rejects when nothing arrives in time', async () => {
    const child = start('setInterval(() => {}, 1000)', 50)
    await expect(child.firstLine).rejects.toThrow('no answer in time')
    child.stop()
  })
})
