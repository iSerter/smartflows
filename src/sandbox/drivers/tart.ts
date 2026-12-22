import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createEgressToken, isPublicAddress, startEgressProxy } from '../egressProxy'
import { RESOURCE_PREFIX, sandboxResourceName, type SandboxOwnership } from '../ownership'
import { hostToolEnv, runProcess, type ProcessResult, type ProcessRunner } from '../process'
import { GUEST_PROTOCOL_VERSION } from '../protocol'
import {
  SandboxTeardownError,
  type EgressProxyHandle,
  type ExecOptions,
  type ExecResult,
  type SandboxDriver,
  type SandboxPhase,
  type SandboxReadiness,
  type SandboxSession,
  type SandboxSpec
} from '../types'
import { SandboxUnavailableError } from './unavailable'

/** Versioned with the guest protocol, so an outdated image is reported as missing. */
export const DEFAULT_TART_IMAGE = `smartflows-sandbox-${GUEST_PROTOCOL_VERSION}`
/** First release whose `--net-host` is a real host-only network that needs no root helper. */
export const MINIMUM_TART_VERSION = '2.40.1'
/** `--net-host` needs macOS 26, which is Darwin 25. */
const MINIMUM_DARWIN_MAJOR = 25

const BUILD_REMEDIATION = 'Build it as described in contrib/sandbox/tart-README.md.'
const GUEST_REMEDIATION =
  'Rebuild the image as described in contrib/sandbox/tart-README.md, or use the docker backend.'

const WORKSPACE = '/workspace'
const CONTEXT_ROOT = '/context'
const GUEST_HOME = '/home/builder'
const RUNTIME_DIR = '/opt/smartflows/runtime'
const SESSION_START = '/opt/smartflows/session-start.sh'
const GUEST_PATH =
  '/opt/smartflows/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
/** `GUEST_HOME_ENV` in `guest/runner.ts`. */
const GUEST_HOME_ENV = 'SMARTFLOWS_GUEST_HOME'

const QUERY_TIMEOUT_MS = 30_000
const CLONE_TIMEOUT_MS = 180_000
const BOOT_TIMEOUT_MS = 120_000
const NETWORK_TIMEOUT_MS = 60_000
const PREPARE_TIMEOUT_MS = 60_000
const STOP_GRACE_S = 5
/** Lets the registry end a session before its guest ends by itself. */
const LIFETIME_MARGIN_S = 120
const REMOVE_ATTEMPTS = 2

export interface TartUser {
  uid: number
  gid: number
}

export interface TartDriverOptions {
  ownership: SandboxOwnership
  /**
   * Host path of the bundled `guest-runner.mjs`. Tart shares directories only, so its whole
   * directory is mounted read-only. It may hold nothing but `.mjs` files.
   */
  guestRunnerPath: string
  /** Used when a spec names no image, and by `probe()`. */
  image?: string
  run?: ProcessRunner
  startProxy?: typeof startEgressProxy
  hostInterfaces?: typeof os.networkInterfaces
  /** Defaults to the current user. Null where the platform has no user IDs. */
  user?: TartUser | null
  platform?: NodeJS.Platform
  /** Darwin kernel release, as `os.release()` reports it. */
  osRelease?: string
  homeDir?: string
  /** Pause between polls and between removal attempts. */
  retryDelayMs?: number
  bootTimeoutMs?: number
  networkTimeoutMs?: number
}

interface GuestInfo {
  imageId: string
  architecture: string
}

interface RunningVm {
  name: string
  /** Runs as root in the guest. */
  exec(args: string[], timeoutMs?: number): Promise<ProcessResult>
  /** Throws when the VM is no longer running. */
  assertRunning(): void
  remove(): Promise<void>
}

function currentUser(): TartUser | null {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  return uid === undefined || gid === undefined ? null : { uid, gid }
}

function requireUser(user: TartUser | null): TartUser {
  if (!user || user.uid === 0 || user.gid === 0) {
    throw new SandboxUnavailableError(
      'The Tart backend never runs guest commands as root.',
      'Run SmartFlows as a normal user.'
    )
  }
  return user
}

function assertImageName(image: string): void {
  // Also keeps a configured name from being read as an option.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(image)) {
    throw new Error(`Invalid Tart image name '${image}'`)
  }
  if (image.startsWith(RESOURCE_PREFIX)) {
    throw new Error(`Tart image '${image}' uses the prefix of disposable VMs, '${RESOURCE_PREFIX}'`)
  }
}

function describe(res: ProcessResult): string {
  if (res.status !== 'exited') return `it ${res.status === 'timed-out' ? 'timed out' : 'was cancelled'}`
  return res.stderr.trim().slice(-1000) || `exit code ${res.exitCode}`
}

function succeeded(res: ProcessResult): boolean {
  return res.status === 'exited' && res.exitCode === 0
}

function isOlder(version: string, minimum: string): boolean {
  const [a, b] = [version, minimum].map((v) => v.split('.').map(Number))
  for (let i = 0; i < b!.length; i++) {
    const difference = (a![i] ?? 0) - b![i]!
    if (difference !== 0) return difference < 0
  }
  return false
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
}

/** Resolves a host directory and refuses everything that would expose more than one tree. */
function checkMountSource(hostPath: string, homeDir: string, tree?: string): string {
  const refuse = (why: string): never => {
    throw new Error(`Refusing to mount '${hostPath}' into the sandbox: ${why}`)
  }
  if (!path.isAbsolute(hostPath)) refuse('the path is not absolute')
  let source: string
  try {
    if (fs.lstatSync(hostPath).isSymbolicLink()) refuse('it is a symbolic link')
    source = fs.realpathSync(hostPath)
  } catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === undefined) throw err
    return refuse(`it cannot be read (${code})`)
  }
  // `--dir` separates its fields with colons.
  if (/[:\x00-\x1f\x7f]/.test(source)) refuse('colons and control characters break mounts')
  if (!fs.statSync(source).isDirectory()) refuse('Tart can only share directories')
  let home = homeDir
  try {
    home = fs.realpathSync(homeDir)
  } catch {
    /* a home that does not exist cannot be exposed */
  }
  if (isInside(home, source)) refuse('it contains the home directory')
  if (source.split(path.sep).includes('.git')) refuse('it belongs to a git directory')
  if (tree !== undefined && isInside(tree, source)) refuse('it contains the build tree')
  return source
}

function share(source: string, tag: string, readOnly: boolean): string {
  return `--dir=${source}:${readOnly ? 'ro,' : ''}tag=${tag}`
}

/** Agents may recover from a killed child process; a check, hook or setup command may not. */
function anyOomKillCounts(phase: SandboxPhase): boolean {
  return phase !== 'build' && phase !== 'review'
}

function parseGuestInfo(output: string, mode: 'info' | 'none' | 'proxy'): GuestInfo | null {
  const line = output.trimEnd().split('\n').at(-1) ?? ''
  const match = /^smartflows-guest (\d+) (\w+) image=([0-9a-f]{64}) arch=(\w+)$/.exec(line)
  if (!match || Number(match[1]) !== GUEST_PROTOCOL_VERSION || match[2] !== mode) return null
  const names: Record<string, string> = { aarch64: 'arm64', x86_64: 'amd64' }
  return { imageId: `build:${match[3]}`, architecture: names[match[4]!] ?? match[4]! }
}

export function createTartDriver(opts: TartDriverOptions): SandboxDriver {
  const run = opts.run ?? runProcess
  const startProxy = opts.startProxy ?? startEgressProxy
  const hostInterfaces = opts.hostInterfaces ?? os.networkInterfaces
  const defaultImage = opts.image ?? DEFAULT_TART_IMAGE
  const user = opts.user === undefined ? currentUser() : opts.user
  const platform = opts.platform ?? process.platform
  const osRelease = opts.osRelease ?? os.release()
  const homeDir = opts.homeDir ?? os.homedir()
  const retryDelayMs = opts.retryDelayMs ?? 500
  const bootTimeoutMs = opts.bootTimeoutMs ?? BOOT_TIMEOUT_MS
  const networkTimeoutMs = opts.networkTimeoutMs ?? NETWORK_TIMEOUT_MS

  // A clone may otherwise delete cached images of the user to make room.
  const tartEnv = (): Record<string, string> => ({ ...hostToolEnv(), TART_NO_AUTO_PRUNE: '1' })
  const pause = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, retryDelayMs))

  const tart = (args: string[], timeoutMs = QUERY_TIMEOUT_MS): Promise<ProcessResult> =>
    run(['tart', ...args], { env: tartEnv(), timeoutMs })

  const tartOk = async (what: string, args: string[], timeoutMs?: number): Promise<string> => {
    const res = await tart(args, timeoutMs)
    if (!succeeded(res)) throw new Error(`${what}: ${describe(res)}`)
    return res.stdout
  }

  const listNames = async (source?: 'local'): Promise<string[]> => {
    const args = ['list', ...(source ? [`--source=${source}`] : []), '--quiet']
    const out = await tartOk('Could not list Tart VMs', args)
    return out.split('\n').map((l) => l.trim()).filter(Boolean)
  }

  /** Throws `SandboxUnavailableError` when this host cannot enforce the sandbox. */
  const inspectHost = async (): Promise<string> => {
    if (platform !== 'darwin') {
      throw new SandboxUnavailableError('Tart only runs on macOS.', 'Use the docker backend.')
    }
    if (!(Number.parseInt(osRelease, 10) >= MINIMUM_DARWIN_MAJOR)) {
      throw new SandboxUnavailableError(
        'Host-only networking in Tart needs macOS 26 or later.',
        'Update macOS, or use the docker backend.'
      )
    }
    let res: ProcessResult
    try {
      res = await tart(['--version'])
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      throw new SandboxUnavailableError(
        'The `tart` command was not found.',
        'Install Tart (see https://tart.run), or use the docker backend.'
      )
    }
    const version = /^\d+\.\d+\.\d+/.exec(res.stdout.trim())?.[0]
    if (!succeeded(res) || !version) {
      throw new SandboxUnavailableError(
        `The Tart version cannot be read: ${succeeded(res) ? 'unexpected answer' : describe(res)}`,
        `Install Tart ${MINIMUM_TART_VERSION} or later.`
      )
    }
    if (isOlder(version, MINIMUM_TART_VERSION)) {
      throw new SandboxUnavailableError(
        `Tart ${version} is too old for SmartFlows.`,
        `Update Tart to version ${MINIMUM_TART_VERSION} or later.`
      )
    }
    return version
  }

  const inspectImage = async (image: string): Promise<void> => {
    assertImageName(image)
    // `tart clone` would silently download a missing remote image.
    if (!(await listNames()).includes(image)) {
      throw new SandboxUnavailableError(
        `The Tart image '${image}' is missing.`,
        image.includes('/') ? `Run \`tart pull ${image}\`.` : BUILD_REMEDIATION
      )
    }
    if (image.includes('/')) return
    const out = await tartOk(`Could not inspect the Tart image '${image}'`, [
      'get', image, '--format=json'
    ])
    let state: unknown
    try {
      state = (JSON.parse(out) as { State?: unknown } | null)?.State
    } catch {
      /* reported below */
    }
    // Copying a disk in use gives a damaged clone, and a suspended VM would be resumed.
    if (state !== 'stopped') {
      throw new SandboxUnavailableError(
        `The Tart image '${image}' is not stopped.`,
        `Run \`tart stop ${image}\`.`
      )
    }
  }

  /**
   * Stops and deletes the clone of one session, and returns only once a fresh listing no
   * longer shows it. The name comes from the session ID, never from a file.
   */
  const removeVm = async (sessionId: string, stopClient?: () => Promise<void>): Promise<void> => {
    const name = sandboxResourceName(sessionId, 'vm')
    let problem: unknown
    for (let attempt = 0; attempt < REMOVE_ATTEMPTS; attempt++) {
      if (attempt > 0) await pause()
      try {
        const existed = (await listNames('local')).includes(name)
        // Fails when the VM is not running. The deletion then shows whether that is true.
        if (existed) await tart(['stop', name, `--timeout=${STOP_GRACE_S}`])
        await stopClient?.()
        if (!existed) return
        const res = await tart(['delete', name])
        if (!(await listNames('local')).includes(name)) return
        problem = new Error(succeeded(res) ? 'it still exists' : describe(res))
      } catch (err) {
        problem = err
      }
    }
    await stopClient?.()
    throw new SandboxTeardownError(name, problem)
  }

  /** Removes what it created when it fails. */
  const startVm = async (
    sessionId: string,
    image: string,
    settings: string[],
    shares: string[]
  ): Promise<RunningVm> => {
    const name = sandboxResourceName(sessionId, 'vm')
    const resource = { kind: 'vm', name }
    // Without a record, a VM of this name is not ours to replace or to clean up.
    if ((await listNames('local')).includes(name)) {
      throw new Error(`A Tart VM named '${name}' already exists`)
    }
    opts.ownership.addResource(sessionId, resource)

    const client = new AbortController()
    let ended: string | null = null
    let exited: Promise<void> = Promise.resolve()

    const remove = async (): Promise<void> => {
      await removeVm(sessionId, () => {
        client.abort()
        return exited
      })
      opts.ownership.removeResource(sessionId, resource)
    }
    const assertRunning = (): void => {
      if (ended !== null) throw new Error(`The sandbox VM stopped: ${ended}`)
    }

    try {
      await tartOk('Could not clone the sandbox VM', ['clone', image, name], CLONE_TIMEOUT_MS)
      if (settings.length > 0) {
        await tartOk('Could not configure the sandbox VM', ['set', name, ...settings])
      }
      // Lives as long as the VM.
      exited = run(
        ['tart', 'run', name, '--no-graphics', '--no-audio', '--no-clipboard', '--net-host', ...shares],
        { env: tartEnv(), signal: client.signal, killGraceMs: 1_000, maxCaptureBytes: 8 * 1024 }
      ).then(
        (res) => void (ended = describe(res)),
        (err: unknown) => void (ended = (err as Error).message)
      )
      const deadline = Date.now() + bootTimeoutMs
      for (;;) {
        const res = await tart(['exec', name, 'true'], 10_000)
        assertRunning()
        if (succeeded(res)) break
        if (Date.now() >= deadline) {
          throw new SandboxUnavailableError(
            `The guest agent of the Tart image '${image}' does not answer: ${describe(res)}`,
            GUEST_REMEDIATION
          )
        }
        await pause()
      }
    } catch (err) {
      return failAfterCleanup(name, remove, err)
    }

    return {
      name,
      exec: (args, timeoutMs) => tart(['exec', name, ...args], timeoutMs),
      assertRunning,
      remove
    }
  }

  const failAfterCleanup = async (
    name: string,
    cleanup: () => Promise<void>,
    err: unknown
  ): Promise<never> => {
    try {
      await cleanup()
    } catch (failure) {
      throw new SandboxTeardownError(
        name,
        new Error(`${(failure as Error).message} (after: ${(err as Error).message})`)
      )
    }
    throw err
  }

  /**
   * Finds the guest's address and the host's end of the same host-only network. The bind
   * address comes from the host's own interface list, so a guest cannot choose it.
   */
  const findNetwork = async (
    vm: RunningVm
  ): Promise<{ iface: string; address: string; gateway: string }> => {
    const deadline = Date.now() + networkTimeoutMs
    for (;;) {
      const res = await vm.exec(['ip', '-4', '-o', 'addr', 'show', 'scope', 'global'])
      vm.assertRunning()
      const guests = [
        ...res.stdout.matchAll(/^\d+:\s+([A-Za-z0-9._-]+)\s+inet (\d+(?:\.\d+){3})\/(\d+)\s/gm)
      ]
      if (guests.length > 1) throw new Error('The sandbox VM has more than one network address')
      const [, iface, ip, prefix] = guests[0] ?? []
      if (iface && ip && prefix && net.isIPv4(ip)) {
        const gateways = Object.entries(hostInterfaces()).flatMap(([name, addresses]) =>
          // vmnet names its host interfaces `bridge100` and up. A LAN address must never match.
          !/^bridge\d+$/.test(name)
            ? []
            : (addresses ?? []).filter((a) => {
                if (a.family !== 'IPv4' || a.internal || !a.cidr || a.address === ip) return false
                if (isPublicAddress(a.address)) return false
                const subnet = new net.BlockList()
                subnet.addSubnet(a.address, Number(a.cidr.split('/')[1]), 'ipv4')
                return subnet.check(ip, 'ipv4')
              })
        )
        if (gateways.length > 1) {
          throw new Error('More than one host interface matches the network of the sandbox VM')
        }
        if (gateways[0]) return { iface, address: `${ip}/${prefix}`, gateway: gateways[0].address }
      }
      if (Date.now() >= deadline) {
        throw new Error('The host-only network of the sandbox VM did not come up')
      }
      await pause()
    }
  }

  const open = async (spec: SandboxSpec): Promise<SandboxSession> => {
    const builder = requireUser(user)
    const image = spec.image ?? defaultImage
    const tree = checkMountSource(spec.treePath, homeDir)
    const readOnlyTree = spec.treeAccess === 'read-only'
    const contexts = spec.readOnlyMounts.map((m, i) =>
      // The device limits tags to 36 bytes, so names do not fit.
      share(checkMountSource(m.hostPath, homeDir, tree), `context${i}`, true)
    )
    const runtime = checkMountSource(path.dirname(opts.guestRunnerPath), homeDir)
    const runner = path.basename(opts.guestRunnerPath)
    const files = fs.readdirSync(runtime, { withFileTypes: true })
    if (!files.every((f) => f.isFile() && f.name.endsWith('.mjs')) || !files.some((f) => f.name === runner)) {
      throw new Error(`The directory of the guest runner must hold only .mjs bundles: ${runtime}`)
    }

    await inspectHost()
    await inspectImage(image)

    const { cpus, memoryMb, pids } = spec.resources
    const vm = await startVm(
      spec.sessionId,
      image,
      // The hypervisor refuses more CPUs than the machine has.
      [`--cpu=${Math.min(cpus, os.cpus().length || cpus)}`, `--memory=${memoryMb}`],
      [
        share(tree, 'workspace', readOnlyTree),
        share(runtime, 'runtime', true),
        ...contexts
      ]
    )

    let proxy: EgressProxyHandle | null = null
    let guest: GuestInfo

    const teardown = async (): Promise<void> => {
      const closed = proxy?.close()
      await vm.remove()
      await closed
    }

    try {
      const network: string[] = []
      if (spec.network.kind === 'allowlist') {
        const { iface, address, gateway } = await findNetwork(vm)
        proxy = await startProxy({
          bindHost: gateway,
          allowedHosts: spec.network.hosts,
          sessionToken: createEgressToken()
        })
        network.push(`iface=${iface}`, `address=${address}`, `proxy=${gateway}:${proxy.port}`)
      }
      const res = await vm.exec(
        [
          SESSION_START,
          'start',
          `uid=${builder.uid}`,
          `gid=${builder.gid}`,
          `memory=${memoryMb}`,
          // Bounds the life of a guest whose owner crashed and was never followed by a reaper.
          `lifetime=${Math.ceil(spec.timeoutMs / 1000) + LIFETIME_MARGIN_S}`,
          `tree=${readOnlyTree ? 'ro' : 'rw'}`,
          ...spec.readOnlyMounts.map((m) => `context=${m.name}`),
          ...network
        ],
        PREPARE_TIMEOUT_MS
      )
      const info = parseGuestInfo(res.stdout, proxy ? 'proxy' : 'none')
      // The last line appears only after the script has tested the firewall as `builder`.
      if (!succeeded(res) || !info) {
        throw new SandboxUnavailableError(
          `The Tart guest could not confirm its firewall and mounts: ${succeeded(res) ? 'unexpected answer' : describe(res)}`,
          GUEST_REMEDIATION
        )
      }
      guest = info
    } catch (err) {
      return failAfterCleanup(vm.name, teardown, err)
    }

    const stop = new AbortController()
    let closing: Promise<void> | null = null
    let oomKills = 0

    const close = (): Promise<void> => {
      stop.abort()
      // A failed attempt is forgotten so that calling again retries the teardown.
      closing ??= teardown().catch((err) => {
        closing = null
        throw err
      })
      return closing
    }
    /** For paths that already have an outcome. The caller's own `close()` reports failures. */
    const closeQuietly = (): Promise<void> => close().catch(() => {})

    /** Also notices a VM that died, which `tart exec` reports like a failed command. */
    const wasOomKilled = async (exitCode: number | null): Promise<boolean> => {
      const res = await vm.exec(['cat', '/proc/vmstat'])
      if (stop.signal.aborted) return false
      const count = /^oom_kill (\d+)$/m.exec(res.stdout)?.[1]
      if (!succeeded(res) || count === undefined) {
        throw new Error(`The sandbox VM stopped answering: ${describe(res)}`)
      }
      const grew = Number(count) > oomKills
      oomKills = Number(count)
      return grew && (exitCode !== 0 || anyOomKillCounts(spec.phase))
    }

    const exec = async (cmd: string[], execOpts: ExecOptions = {}): Promise<ExecResult> => {
      if (stop.signal.aborted) throw new Error(`Session '${spec.sessionId}' is closed`)
      if (cmd.length === 0) throw new Error('Cannot run an empty command')
      const env = Object.entries({
        PATH: GUEST_PATH,
        LANG: 'C.UTF-8',
        USER: 'builder',
        LOGNAME: 'builder',
        ...execOpts.env,
        HOME: GUEST_HOME,
        [GUEST_HOME_ENV]: GUEST_HOME
      })
      for (const [key] of env) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) throw new Error(`Invalid variable name '${key}'`)
      }
      const { env: _env, ...passed } = execOpts
      const started = Date.now()
      try {
        const res = await run(
          [
            'tart', 'exec',
            // Only with input: Tart may never see the end of a null device.
            ...(execOpts.stdin === undefined ? [] : ['-i']),
            vm.name,
            // The guest agent runs as root, so every command drops its rights first.
            'prlimit', `--nproc=${pids}:${pids}`, '--core=0:0',
            'setpriv', `--reuid=${builder.uid}`, `--regid=${builder.gid}`, '--clear-groups',
            '--inh-caps=-all', '--ambient-caps=-all', '--bounding-set=-all', '--no-new-privs',
            'env', '-i', ...env.map(([key, value]) => `${key}=${value}`),
            'sh', '-c', `umask 022; cd ${WORKSPACE} && exec "$@"`, 'sh',
            ...cmd
          ],
          {
            ...passed,
            env: tartEnv(),
            killGraceMs: 1_000,
            signal: execOpts.signal
              ? AbortSignal.any([stop.signal, execOpts.signal])
              : stop.signal
          }
        )
        const { stdout, stderr, truncated } = res
        let { status, exitCode } = res
        if (status === 'exited') {
          const oom = await wasOomKilled(exitCode).catch((err: unknown) => {
            if (stop.signal.aborted) return false
            throw err
          })
          if (oom) status = 'resource-killed'
          // The VM went away under the command, so its exit code means nothing.
          else if (stop.signal.aborted && exitCode !== 0) status = 'cancelled'
        }
        if (status !== 'exited') {
          exitCode = null
          await closeQuietly()
        }
        return { status, exitCode, stdout, stderr, truncated, durationMs: Date.now() - started }
      } catch (err) {
        await closeQuietly()
        throw err
      }
    }

    return {
      id: spec.sessionId,
      driverId: 'tart',
      imageDigest: guest.imageId,
      unsandboxed: false,
      workspacePath: WORKSPACE,
      runnerCommand: ['node', `${RUNTIME_DIR}/${runner}`],
      proxyUrl: proxy?.url ?? null,
      mountPath(name) {
        if (!spec.readOnlyMounts.some((m) => m.name === name)) {
          throw new Error(`Sandbox session has no mount named '${name}'`)
        }
        return `${CONTEXT_ROOT}/${name}`
      },
      exec,
      close
    }
  }

  /** Boots a disposable clone, because only a running guest shows that its agent works. */
  const probeGuest = async (): Promise<GuestInfo> => {
    const sessionId = `probe-${randomUUID()}`
    opts.ownership.claim({ sessionId, runId: 'probe', driverId: 'tart' })
    try {
      const vm = await startVm(sessionId, defaultImage, [], [])
      let info: GuestInfo | null
      try {
        info = parseGuestInfo((await vm.exec([SESSION_START, 'info'])).stdout, 'info')
      } catch (err) {
        return await failAfterCleanup(vm.name, vm.remove, err)
      }
      await vm.remove()
      if (!info) {
        throw new SandboxUnavailableError(
          `The Tart image '${defaultImage}' is not a current SmartFlows guest.`,
          GUEST_REMEDIATION
        )
      }
      opts.ownership.release(sessionId)
      return info
    } catch (err) {
      if (err instanceof SandboxTeardownError) opts.ownership.markAbandoned(sessionId)
      else opts.ownership.release(sessionId)
      throw err
    }
  }
  let guestCheck: Promise<GuestInfo> | null = null

  return {
    id: 'tart',

    async probe(): Promise<SandboxReadiness> {
      try {
        requireUser(user)
        const version = await inspectHost()
        await inspectImage(defaultImage)
        // Booting takes seconds, so a success is remembered for the life of this driver.
        guestCheck ??= probeGuest().catch((err: unknown) => {
          guestCheck = null
          throw err
        })
        const { imageId, architecture } = await guestCheck
        return { available: true, version, imageDigest: imageId, architecture }
      } catch (err) {
        if (!(err instanceof SandboxUnavailableError)) throw err
        return { available: false, detail: err.detail, remediation: err.remediation }
      }
    },

    open,

    async reapOrphans(isOwnerAlive) {
      const removed: string[] = []
      const failures: unknown[] = []
      for (const record of opts.ownership.listOrphans(isOwnerAlive, 'tart')) {
        const name = sandboxResourceName(record.sessionId, 'vm')
        try {
          for (const resource of record.resources) {
            if (resource.kind !== 'vm' || resource.name !== name) {
              throw new SandboxTeardownError(
                resource.name,
                new Error('it does not belong to the session in its owner record')
              )
            }
            await removeVm(record.sessionId)
            removed.push(name)
          }
        } catch (err) {
          failures.push(err)
        }
      }
      if (failures.length > 0) throw failures[0]
      return removed
    }
  }
}
