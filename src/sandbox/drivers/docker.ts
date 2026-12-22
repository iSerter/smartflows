import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { buildProxyUrl, createEgressToken } from '../egressProxy'
import {
  MANAGED_LABEL,
  SESSION_LABEL,
  managedLabels,
  sandboxResourceName,
  type OwnedResource,
  type SandboxOwnership
} from '../ownership'
import { hostToolEnv, runProcess, type ProcessResult, type ProcessRunner } from '../process'
import { GUEST_PROTOCOL_VERSION } from '../protocol'
import {
  SandboxTeardownError,
  SecretPayload,
  type ExecOptions,
  type ExecResult,
  type SandboxDriver,
  type SandboxPhase,
  type SandboxSession,
  type SandboxSpec
} from '../types'
import { SandboxUnavailableError } from './unavailable'

/** Versioned with the guest protocol, so an outdated image is reported as missing. */
export const DEFAULT_DOCKER_IMAGE = `smartflows-sandbox:${GUEST_PROTOCOL_VERSION}`
/** First release whose internal networks can hide the host itself (`isolated` gateway mode). */
export const MINIMUM_DOCKER_VERSION = 28

const BUILD_REMEDIATION = 'Run `smartflows sandbox build`.'

const WORKSPACE = '/workspace'
const CONTEXT_ROOT = '/context'
const GUEST_HOME = '/home/builder'
const RUNTIME_DIR = '/opt/smartflows/runtime'
const GUEST_RUNNER = `${RUNTIME_DIR}/guest-runner.mjs`
/** `egressProxy.ts` only starts itself under this file name. */
const EGRESS_PROXY = `${RUNTIME_DIR}/egress-proxy.mjs`
/** `GUEST_HOME_ENV` in `guest/runner.ts`. */
const GUEST_HOME_ENV = 'SMARTFLOWS_GUEST_HOME'

const PROXY_ALIAS = 'egress-proxy'
const PROXY_PORT = 3128

const QUERY_TIMEOUT_MS = 15_000
/** Generous, because the first container of a new image can take long to prepare. */
const CREATE_TIMEOUT_MS = 180_000
const REMOVE_TIMEOUT_MS = 30_000
const PROXY_READY_TIMEOUT_MS = 30_000
const BUILD_TIMEOUT_MS = 30 * 60_000
/** Lets the registry end a session before its container ends by itself. */
const LIFETIME_MARGIN_S = 120
const REMOVE_ATTEMPTS = 6

/** `docker exec` starts with umask 0, which would leave world-writable files in the host tree. */
const WITH_UMASK = ['sh', '-c', 'umask 022; exec "$@"', 'sh']

/** The Docker CLI copies proxies from its own config into every container. */
const PROXY_ENV_KEYS = ['HTTP_PROXY', 'HTTPS_PROXY', 'FTP_PROXY', 'ALL_PROXY', 'NO_PROXY']

/** A long-running command whose stdin stays open after the first write. */
export interface AttachedProcess {
  /** Rejects when the process ends, or the time runs out, before a full line arrives. */
  readonly firstLine: Promise<string>
  /** Closes stdin and kills the client. */
  stop(): void
}

export type AttachedStarter = (
  argv: readonly string[],
  opts: { input: SecretPayload; env: Record<string, string>; readyTimeoutMs: number }
) => AttachedProcess

export interface DockerUser {
  uid: number
  gid: number
}

export interface DockerDriverOptions {
  ownership: SandboxOwnership
  /** Host path of the bundled `guest-runner.mjs`. */
  guestRunnerPath: string
  /** Host path of the bundled `egress-proxy.mjs`. */
  egressProxyPath: string
  /** Used when a spec names no image, and by `probe()`. */
  image?: string
  /** Network that connects only the proxy sidecar to the outside. */
  outboundNetwork?: string
  run?: ProcessRunner
  startAttached?: AttachedStarter
  /** Defaults to the current user. Null where the platform has no user IDs. */
  user?: DockerUser | null
  homeDir?: string
  retryDelayMs?: number
}

export interface BuildImageOptions {
  /** The packaged `contrib/sandbox` directory. */
  contextDir: string
  image?: string
  /** Dockerfile arguments such as `CLAUDE_CODE_VERSION`. Never put a secret here. */
  buildArgs?: Record<string, string>
  noCache?: boolean
  user?: DockerUser | null
  run?: ProcessRunner
  signal?: AbortSignal
  timeoutMs?: number
  onOutput?: (chunk: Buffer) => void
}

interface DaemonInfo {
  version: string
  cpus: number
}

function currentUser(): DockerUser | null {
  const uid = process.getuid?.()
  const gid = process.getgid?.()
  return uid === undefined || gid === undefined ? null : { uid, gid }
}

function requireUser(user: DockerUser | null): DockerUser {
  if (!user) {
    throw new SandboxUnavailableError(
      'The Docker backend needs a host with user IDs.',
      'Run SmartFlows on macOS or Linux.'
    )
  }
  if (user.uid === 0) {
    throw new SandboxUnavailableError(
      'The Docker backend never runs guests as root, and files of the root user would be out of reach.',
      'Run SmartFlows as a normal user.'
    )
  }
  return user
}

function assertImageName(image: string): void {
  // Also keeps a configured name from being read as an option.
  if (!/^[A-Za-z0-9][A-Za-z0-9._/:@-]*$/.test(image)) {
    throw new Error(`Invalid Docker image name '${image}'`)
  }
}

function describe(res: ProcessResult): string {
  if (res.status !== 'exited') return `it ${res.status === 'timed-out' ? 'timed out' : 'was cancelled'}`
  return res.stderr.trim().slice(-1000) || `exit code ${res.exitCode}`
}

function isInside(child: string, parent: string): boolean {
  const relative = path.relative(parent, child)
  return relative === '' || (relative.split(path.sep)[0] !== '..' && !path.isAbsolute(relative))
}

/** Default `AttachedStarter`. `runProcess` cannot do this, because it ends stdin at once. */
export const startAttachedProcess: AttachedStarter = (argv, opts) => {
  const [command, ...args] = argv
  const child = spawn(command!, args, {
    env: opts.env,
    // Ctrl-C must reach only SmartFlows, which then removes the container in order.
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe']
  })
  let stderr = ''
  child.stderr.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString('utf-8')).slice(-2000)
  })
  child.stdin.on('error', () => {})
  child.stdin.write(`${opts.input.reveal()}\n`)

  const firstLine = new Promise<string>((resolve, reject) => {
    let out = ''
    let done = false
    const finish = (fn: () => void): void => {
      done = true
      clearTimeout(timer)
      fn()
    }
    const timer = setTimeout(
      () => finish(() => reject(new Error(`no answer in time. ${stderr.trim()}`.trim()))),
      opts.readyTimeoutMs
    )
    // Stays attached, so that the pipe never fills up.
    child.stdout.on('data', (chunk: Buffer) => {
      if (done) return
      out += chunk.toString('utf-8')
      const nl = out.indexOf('\n')
      if (nl !== -1) finish(() => resolve(out.slice(0, nl)))
      else if (out.length > 64 * 1024) finish(() => reject(new Error('unexpected output')))
    })
    child.on('error', (err) => finish(() => reject(err)))
    child.on('close', (code) =>
      finish(() => reject(new Error(stderr.trim() || `it ended with exit code ${code}`)))
    )
  })
  // The caller may stop the process without ever waiting for the line.
  firstLine.catch(() => {})

  return {
    firstLine,
    stop() {
      child.stdin.destroy()
      child.kill('SIGKILL')
    }
  }
}

/** Resolves a host path and refuses everything that would expose more than one tree. */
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
  // `--mount` takes one CSV record.
  if (/[,"\x00-\x1f\x7f]/.test(source)) refuse('commas, quotes and control characters break mounts')
  const stat = fs.statSync(source)
  if (!stat.isDirectory() && !stat.isFile()) refuse('it is neither a directory nor a file')
  let home = homeDir
  try {
    home = fs.realpathSync(homeDir)
  } catch {
    /* a home that does not exist cannot be exposed */
  }
  if (isInside(home, source)) refuse('it contains the home directory')
  if (source.split(path.sep).includes('.git')) refuse('it belongs to a git directory')
  if (isInside('/var/run/docker.sock', source) || isInside('/run/docker.sock', source)) {
    refuse('it contains the Docker socket')
  }
  if (tree !== undefined && isInside(tree, source)) refuse('it contains the build tree')
  return source
}

function bindMount(source: string, destination: string, readOnly: boolean): string[] {
  const parts = ['type=bind', `source=${source}`, `destination=${destination}`]
  if (readOnly) parts.push('readonly')
  return ['--mount', parts.join(',')]
}

function tmpfs(destination: string, sizeMb: number, user: DockerUser, mode: string): string[] {
  // Not `--mount type=tmpfs`, which cannot set an owner. Docker defaults to `noexec`, but
  // Bun based CLIs load native libraries from the temp directory.
  return [
    '--tmpfs',
    `${destination}:rw,exec,nosuid,nodev,size=${sizeMb}m,uid=${user.uid},gid=${user.gid},mode=${mode}`
  ]
}

/** Agents may recover from a killed child process; a check, hook or setup command may not. */
function anyOomKillCounts(phase: SandboxPhase): boolean {
  return phase !== 'build' && phase !== 'review'
}

async function inspectImage(
  docker: (args: string[]) => Promise<ProcessResult>,
  image: string
): Promise<{ digest: string; architecture: string } | null> {
  assertImageName(image)
  const res = await docker(['image', 'inspect', '--format', '{{.Id}} {{.Architecture}}', image])
  const match = /^(sha256:[0-9a-f]{64}) (\S+)$/.exec(res.stdout.trim())
  if (res.status === 'exited' && res.exitCode === 0 && match) {
    return { digest: match[1]!, architecture: match[2]! }
  }
  if (/no such image/i.test(res.stderr)) return null
  throw new Error(`Could not inspect the image '${image}': ${describe(res)}`)
}

function missingImage(image: string): SandboxUnavailableError {
  return new SandboxUnavailableError(
    `The sandbox image '${image}' is missing.`,
    image === DEFAULT_DOCKER_IMAGE ? BUILD_REMEDIATION : `Run \`docker pull ${image}\` or build it.`
  )
}

/** Builds the default image. The build user gets the IDs that the driver runs guests with. */
export async function buildImage(
  opts: BuildImageOptions
): Promise<{ image: string; imageDigest: string }> {
  const run = opts.run ?? runProcess
  const image = opts.image ?? DEFAULT_DOCKER_IMAGE
  assertImageName(image)
  const user = requireUser(opts.user === undefined ? currentUser() : opts.user)
  const args = { BUILDER_UID: String(user.uid), BUILDER_GID: String(user.gid), ...opts.buildArgs }
  const res = await run(
    [
      'docker', 'build', '--load', '--progress=plain',
      `--tag=${image}`,
      `--file=${path.join(opts.contextDir, 'Dockerfile')}`,
      ...(opts.noCache ? ['--no-cache'] : []),
      ...Object.entries(args).map(([key, value]) => `--build-arg=${key}=${value}`),
      opts.contextDir
    ],
    {
      env: { ...hostToolEnv(), DOCKER_BUILDKIT: '1' },
      signal: opts.signal,
      timeoutMs: opts.timeoutMs ?? BUILD_TIMEOUT_MS,
      onStdout: opts.onOutput,
      onStderr: opts.onOutput
    }
  )
  if (res.status !== 'exited' || res.exitCode !== 0) {
    throw new Error(`Building the sandbox image failed: ${describe(res)}`)
  }
  const built = await inspectImage(
    (a) => run(['docker', ...a], { env: hostToolEnv(), timeoutMs: QUERY_TIMEOUT_MS }),
    image
  )
  if (!built) throw new Error(`The build finished, but the image '${image}' does not exist`)
  return { image, imageDigest: built.digest }
}

export function createDockerDriver(opts: DockerDriverOptions): SandboxDriver {
  const run = opts.run ?? runProcess
  const startAttached = opts.startAttached ?? startAttachedProcess
  const defaultImage = opts.image ?? DEFAULT_DOCKER_IMAGE
  const user = opts.user === undefined ? currentUser() : opts.user
  const homeDir = opts.homeDir ?? os.homedir()
  const retryDelayMs = opts.retryDelayMs ?? 250

  const docker = (args: string[], timeoutMs = QUERY_TIMEOUT_MS): Promise<ProcessResult> =>
    run(['docker', ...args], { env: hostToolEnv(), timeoutMs })

  const dockerOk = async (what: string, args: string[], timeoutMs?: number): Promise<string> => {
    const res = await docker(args, timeoutMs)
    if (res.status !== 'exited' || res.exitCode !== 0) throw new Error(`${what}: ${describe(res)}`)
    return res.stdout
  }

  /** Throws `SandboxUnavailableError` when this daemon cannot enforce the sandbox. */
  const inspectDaemon = async (): Promise<DaemonInfo> => {
    const fields = {
      version: '.ServerVersion',
      os: '.OSType',
      cpus: '.NCPU',
      memoryLimit: '.MemoryLimit',
      pidsLimit: '.PidsLimit',
      security: '.SecurityOptions'
    }
    const format = `{${Object.entries(fields)
      .map(([key, field]) => `"${key}":{{json ${field}}}`)
      .join(',')}}`
    let res: ProcessResult
    try {
      res = await docker(['info', '--format', format])
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
      throw new SandboxUnavailableError(
        'The `docker` command was not found.',
        'Install Docker Engine, Docker Desktop or OrbStack.'
      )
    }
    let info: Record<keyof typeof fields, unknown> | null = null
    try {
      info = JSON.parse(res.stdout) as Record<keyof typeof fields, unknown>
    } catch {
      /* reported below */
    }
    if (res.status !== 'exited' || res.exitCode !== 0 || !info?.version) {
      throw new SandboxUnavailableError(
        `The Docker daemon cannot be reached: ${describe(res)}`,
        'Start Docker and check that your user may use it.'
      )
    }
    const version = String(info.version)
    if (info.os !== 'linux') {
      throw new SandboxUnavailableError(
        `Docker runs '${String(info.os)}' containers.`,
        'Switch Docker to Linux containers.'
      )
    }
    if (!(Number.parseInt(version, 10) >= MINIMUM_DOCKER_VERSION)) {
      throw new SandboxUnavailableError(
        `Docker ${version} cannot hide the host from sandbox networks.`,
        `Update Docker Engine to version ${MINIMUM_DOCKER_VERSION} or later.`
      )
    }
    const security = Array.isArray(info.security) ? info.security.map(String) : []
    if (security.some((o) => /^name=(rootless|userns)\b/.test(o))) {
      throw new SandboxUnavailableError(
        'This Docker daemon remaps user IDs, so a non-root guest cannot own files in the build tree.',
        'Use a daemon without rootless mode and userns-remap.'
      )
    }
    if (info.memoryLimit !== true || info.pidsLimit !== true) {
      throw new SandboxUnavailableError(
        'This Docker host does not enforce memory and process limits.',
        'Enable the memory and pids cgroup controllers.'
      )
    }
    return { version, cpus: Number(info.cpus) }
  }

  /**
   * Finds resources by label instead of by name, so that nothing foreign is ever removed,
   * and returns only once a fresh listing is empty.
   */
  const removeSession = async (sessionId: string): Promise<void> => {
    const filters = [
      `--filter=label=${MANAGED_LABEL}=true`,
      `--filter=label=${SESSION_LABEL}=${sessionId}`
    ]
    const steps = [
      {
        list: ['ps', '--all', '--quiet', '--no-trunc', ...filters],
        remove: ['rm', '--force', '--volumes']
      },
      { list: ['network', 'ls', '--quiet', '--no-trunc', ...filters], remove: ['network', 'rm'] }
    ]
    try {
      for (const step of steps) {
        let problem = ''
        for (let attempt = 0; ; attempt++) {
          const ids = (await dockerOk('Listing failed', step.list)).split(/\s+/).filter(Boolean)
          if (ids.length === 0) break
          if (attempt === REMOVE_ATTEMPTS) throw new Error(problem || `${ids.join(', ')} remains`)
          if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, retryDelayMs))
          // A failure may only mean that another removal is in progress, so list again.
          const res = await docker([...step.remove, ...ids], REMOVE_TIMEOUT_MS)
          problem = res.exitCode === 0 ? '' : describe(res)
        }
      }
    } catch (err) {
      throw new SandboxTeardownError(sandboxResourceName(sessionId), err)
    }
  }

  const open = async (spec: SandboxSpec): Promise<SandboxSession> => {
    const guest = requireUser(user)
    const image = spec.image ?? defaultImage
    const tree = checkMountSource(spec.treePath, homeDir)
    if (!fs.statSync(tree).isDirectory()) throw new Error(`Not a directory: ${tree}`)
    const contexts = spec.readOnlyMounts.map((m) =>
      bindMount(checkMountSource(m.hostPath, homeDir, tree), `${CONTEXT_ROOT}/${m.name}`, true)
    )
    const runnerMount = bindMount(checkMountSource(opts.guestRunnerPath, homeDir), GUEST_RUNNER, true)
    const { network } = spec
    const proxyMount =
      network.kind === 'allowlist'
        ? bindMount(checkMountSource(opts.egressProxyPath, homeDir), EGRESS_PROXY, true)
        : []

    const [daemon, found] = await Promise.all([inspectDaemon(), inspectImage(docker, image)])
    if (!found) throw missingImage(image)

    const labels = Object.entries(managedLabels(spec)).map(([k, v]) => `--label=${k}=${v}`)
    const networkName = sandboxResourceName(spec.sessionId, 'net')
    const proxyName = sandboxResourceName(spec.sessionId, 'proxy')
    const guestName = sandboxResourceName(spec.sessionId, 'guest')

    const owned: OwnedResource[] = []
    /** Creations whose client was killed. The daemon may still finish them later. */
    const uncertain = new Set<OwnedResource>()
    const own = (kind: string, name: string): OwnedResource => {
      const resource = { kind, name }
      opts.ownership.addResource(spec.sessionId, resource)
      owned.push(resource)
      return resource
    }
    const create = async (resource: OwnedResource, args: string[]): Promise<void> => {
      const res = await docker(args, CREATE_TIMEOUT_MS)
      if (res.status !== 'exited') uncertain.add(resource)
      if (res.status !== 'exited' || res.exitCode !== 0) {
        throw new Error(`Could not create the sandbox ${resource.kind}: ${describe(res)}`)
      }
    }

    const hardening = [
      '--pull=never',
      '--init',
      `--user=${guest.uid}:${guest.gid}`,
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges',
      '--read-only',
      '--log-driver=none',
      '--ulimit=core=0',
      ...PROXY_ENV_KEYS.flatMap((k) => [`--env=${k}=`, `--env=${k.toLowerCase()}=`]),
      ...labels
    ]
    const caps = (cpus: number, memoryMb: number, pids: number): string[] => [
      // Docker refuses more CPUs than the machine has.
      `--cpus=${daemon.cpus > 0 ? Math.min(cpus, daemon.cpus) : cpus}`,
      `--memory=${memoryMb}m`,
      // Equal to the memory limit, which means no swap.
      `--memory-swap=${memoryMb}m`,
      `--pids-limit=${pids}`
    ]

    let proxy: AttachedProcess | null = null

    const startProxy = async (hosts: string[]): Promise<SecretPayload> => {
      const token = createEgressToken()
      await create(own('proxy', proxyName), [
        'create', '--interactive', '--attach=stdin', '--attach=stdout', '--attach=stderr',
        `--name=${proxyName}`,
        ...hardening,
        ...caps(1, 256, 64),
        `--network=name=${networkName},alias=${PROXY_ALIAS}`,
        ...proxyMount,
        '--workdir=/',
        '--entrypoint=node',
        found.digest,
        EGRESS_PROXY
      ])
      // `create` refuses to combine the default bridge with another network.
      await dockerOk('Could not connect the egress proxy', [
        'network', 'connect', opts.outboundNetwork ?? 'bridge', proxyName
      ])
      proxy = startAttached(['docker', 'start', '--attach', '--interactive', proxyName], {
        // Bound to the alias, so the port stays closed on the outbound network.
        input: new SecretPayload(
          JSON.stringify({
            token: token.reveal(),
            allowedHosts: hosts,
            bindHost: PROXY_ALIAS,
            port: PROXY_PORT
          })
        ),
        env: hostToolEnv(),
        readyTimeoutMs: PROXY_READY_TIMEOUT_MS
      })
      let ready = false
      try {
        ready = (JSON.parse(await proxy.firstLine) as { ready?: unknown } | null)?.ready === true
      } catch (err) {
        throw new Error(`The egress proxy did not start: ${(err as Error).message}`)
      }
      if (!ready) throw new Error('The egress proxy did not start: unexpected answer')
      return buildProxyUrl(PROXY_ALIAS, PROXY_PORT, token)
    }

    const startGuest = (): Promise<void> => {
      const { cpus, memoryMb, pids } = spec.resources
      const share = (part: number): number => Math.max(64, Math.floor(memoryMb * part))
      return create(own('container', guestName), [
        'run', '--detach', `--name=${guestName}`,
        ...hardening,
        ...caps(cpus, memoryMb, pids),
        `--network=${network.kind === 'none' ? 'none' : networkName}`,
        ...bindMount(tree, WORKSPACE, spec.treeAccess === 'read-only'),
        ...contexts.flat(),
        ...runnerMount,
        ...tmpfs(GUEST_HOME, share(0.5), guest, '0700'),
        ...tmpfs('/tmp', share(0.25), guest, '1777'),
        ...tmpfs('/var/tmp', share(0.125), guest, '1777'),
        `--env=HOME=${GUEST_HOME}`,
        `--env=${GUEST_HOME_ENV}=${GUEST_HOME}`,
        '--env=USER=builder',
        '--env=LOGNAME=builder',
        `--workdir=${WORKSPACE}`,
        '--entrypoint=sleep',
        found.digest,
        // Bounds the life of a guest whose owner crashed and was never followed by a reaper.
        String(Math.ceil(spec.timeoutMs / 1000) + LIFETIME_MARGIN_S)
      ])
    }

    const teardown = async (): Promise<void> => {
      try {
        await removeSession(spec.sessionId)
      } finally {
        proxy?.stop()
      }
      for (const resource of owned) {
        if (!uncertain.has(resource)) opts.ownership.removeResource(spec.sessionId, resource)
      }
    }

    let proxyUrl: SecretPayload | null = null
    try {
      if (network.kind === 'allowlist') {
        await create(own('network', networkName), [
          'network', 'create', '--driver=bridge', '--internal', '--ipv6=false',
          // Without this the bridge has a host address, which would reach host services.
          '--opt=com.docker.network.bridge.gateway_mode_ipv4=isolated',
          ...labels,
          networkName
        ])
        // Both must settle first, or a late container would escape the cleanup.
        const [started, guestStarted] = await Promise.allSettled([
          startProxy(network.hosts),
          startGuest()
        ])
        if (started.status === 'rejected') throw started.reason
        if (guestStarted.status === 'rejected') throw guestStarted.reason
        proxyUrl = started.value
      } else {
        await startGuest()
      }
    } catch (err) {
      try {
        await teardown()
      } catch (cleanup) {
        throw new SandboxTeardownError(
          guestName,
          new Error(`${(cleanup as Error).message} (after: ${(err as Error).message})`)
        )
      }
      throw err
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

    const wasOomKilled = async (exitCode: number | null): Promise<boolean> => {
      const events = await docker([
        'exec', guestName, 'cat',
        '/sys/fs/cgroup/memory.events', '/sys/fs/cgroup/memory/memory.oom_control'
      ])
      if (stop.signal.aborted) return false
      const count = /^oom_kill (\d+)$/m.exec(events.stdout)?.[1]
      if (count !== undefined) {
        const grew = Number(count) > oomKills
        oomKills = Number(count)
        return grew && (exitCode !== 0 || anyOomKillCounts(spec.phase))
      }
      const state = await dockerOk('Could not inspect the sandbox container', [
        'container', 'inspect', '--format', '{{.State.Running}} {{.State.OOMKilled}}', guestName
      ])
      if (stop.signal.aborted) return false
      const [running, oomKilled] = state.trim().split(' ')
      if (running === 'true') return oomKilled === 'true' && exitCode === 137
      if (oomKilled === 'true') return true
      throw new Error('The sandbox container stopped unexpectedly')
    }

    const exec = async (cmd: string[], execOpts: ExecOptions = {}): Promise<ExecResult> => {
      if (stop.signal.aborted) throw new Error(`Session '${spec.sessionId}' is closed`)
      if (cmd.length === 0) throw new Error('Cannot run an empty command')
      const env = Object.entries({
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
            'docker', 'exec', '--interactive',
            ...env.map(([key, value]) => `--env=${key}=${value}`),
            guestName,
            ...WITH_UMASK,
            ...cmd
          ],
          {
            ...passed,
            env: hostToolEnv(),
            // Only the client gets this signal. The guest process ends with its container.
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
          // The container went away under the command, so its exit code means nothing.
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
      driverId: 'docker',
      imageDigest: found.digest,
      unsandboxed: false,
      workspacePath: WORKSPACE,
      runnerCommand: ['node', GUEST_RUNNER],
      proxyUrl,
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

  return {
    id: 'docker',

    async probe() {
      try {
        requireUser(user)
        const { version } = await inspectDaemon()
        const found = await inspectImage(docker, defaultImage)
        if (!found) {
          const { detail, remediation } = missingImage(defaultImage)
          return { available: false, detail, remediation, version }
        }
        return {
          available: true,
          version,
          imageDigest: found.digest,
          architecture: found.architecture
        }
      } catch (err) {
        if (!(err instanceof SandboxUnavailableError)) throw err
        return { available: false, detail: err.detail, remediation: err.remediation }
      }
    },

    open,

    async reapOrphans(isOwnerAlive) {
      const removed: string[] = []
      const failures: unknown[] = []
      for (const record of opts.ownership.listOrphans(isOwnerAlive, 'docker')) {
        try {
          await removeSession(record.sessionId)
          removed.push(...record.resources.map((r) => r.name))
        } catch (err) {
          failures.push(err)
        }
      }
      if (failures.length > 0) throw failures[0]
      return removed
    }
  }
}
