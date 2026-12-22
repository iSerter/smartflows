import fs from 'node:fs'
import path from 'node:path'
import {
  encodeFrame,
  GUEST_PROTOCOL_VERSION,
  GuestRequestSchema,
  SafeRelativePathSchema,
  type GuestAgentResult,
  type GuestFrame,
  type GuestRequest
} from '../protocol'
import {
  SandboxTeardownError,
  SecretPayload,
  type ExecOptions,
  type ExecResult,
  type ExecStatus,
  type SandboxDriver,
  type SandboxReadiness,
  type SandboxSession,
  type SandboxSpec
} from '../types'

/**
 * In-memory driver for tests. It has no way to start a process: a script callback
 * decides what each command "did".
 */
export interface FakeExecContext extends Omit<ExecOptions, 'stdin'> {
  signal: AbortSignal
  stdinKind: 'none' | 'text' | 'secret'
  /** The parsed guest request, when stdin held one. It may contain credentials. */
  request: GuestRequest | null
  /** Streams output before the outcome is returned. Not added to the captured result. */
  emit: (chunk: string, stream?: 'stdout' | 'stderr') => void
  /** Edits the phase tree on the host. Null deletes the file. */
  writeTree: (relativePath: string, content: string | null) => void
}

export interface FakeExecOutcome {
  /** Default `exited`. */
  status?: ExecStatus
  /** Default 0. Ignored unless `status` is `exited`. */
  exitCode?: number
  stdout?: string
  stderr?: string
  /** Guest protocol frames, sent as stdout after `stdout`. */
  frames?: GuestFrame[]
  truncated?: boolean
}

export type FakeScript = (
  spec: SandboxSpec,
  cmd: readonly string[],
  opts: FakeExecContext
) => FakeExecOutcome | void | Promise<FakeExecOutcome | void>

export interface FakeSandboxDriverOptions {
  readiness?: SandboxReadiness
  script?: FakeScript
  /** Runs inside `open()`. Throw to simulate a failed start. */
  onOpen?: (spec: SandboxSpec) => void | Promise<void>
  /** Number of `close()` attempts that fail for each session. */
  failTeardowns?: number
  imageDigest?: string
  runnerCommand?: string[]
  /** Runs for `reapOrphans()` and returns the removed names. */
  onReap?: SandboxDriver['reapOrphans']
}

export interface FakeExecRecord {
  sessionId: string
  phase: SandboxSpec['phase']
  cmd: string[]
  env: Record<string, string>
  stdinKind: FakeExecContext['stdinKind']
  /** Operation of the guest request, never its content. */
  op: GuestRequest['op'] | null
}

export interface FakeSandboxDriver extends SandboxDriver {
  readonly specs: SandboxSpec[]
  readonly execs: FakeExecRecord[]
  readonly closed: string[]
  /** Sessions opened and not yet removed. */
  readonly live: ReadonlySet<string>
  readonly maxLive: number
  setScript(script: FakeScript): void
}

/** A promise a test can hold a fake command on. */
export function createGate(): { wait: Promise<void>; release: () => void } {
  let release!: () => void
  const wait = new Promise<void>((resolve) => {
    release = resolve
  })
  return { wait, release }
}

export function fakeAgentResult(run: Partial<GuestAgentResult> = {}): GuestFrame {
  return {
    t: 'result',
    protocol: GUEST_PROTOCOL_VERSION,
    result: { op: 'agent', run: { exitCode: 0, durationMs: 1, ...run } }
  }
}

export function fakeShellResult(exitCode = 0): GuestFrame {
  return {
    t: 'result',
    protocol: GUEST_PROTOCOL_VERSION,
    result: { op: 'shell', status: 'exited', exitCode }
  }
}

export function fakeCommitResult(
  commit: { treeSha: string; message: string } | null,
  exitCode = commit ? 0 : 1
): GuestFrame {
  return {
    t: 'result',
    protocol: GUEST_PROTOCOL_VERSION,
    result: { op: 'commit', status: 'exited', exitCode, commit }
  }
}

function parseRequest(stdin: ExecOptions['stdin']): GuestRequest | null {
  if (stdin === undefined) return null
  try {
    const raw: unknown = JSON.parse(stdin instanceof SecretPayload ? stdin.reveal() : stdin)
    return GuestRequestSchema.safeParse(raw).data ?? null
  } catch {
    return null
  }
}

function writeTree(spec: SandboxSpec, relativePath: string, content: string | null): void {
  if (spec.treeAccess !== 'read-write') throw new Error('The fake sandbox tree is read-only')
  const rel = SafeRelativePathSchema.parse(relativePath)
  const root = fs.realpathSync(spec.treePath)
  const target = path.join(root, rel)
  // Check each parent before creating the next, so no link can lead out of the tree.
  let dir = root
  for (const part of rel.split('/').slice(0, -1)) {
    dir = path.join(dir, part)
    if (!fs.existsSync(dir)) {
      if (content === null) return
      fs.mkdirSync(dir)
    }
    if (!fs.lstatSync(dir).isDirectory()) throw new Error(`Not a directory in the tree: ${rel}`)
  }
  fs.rmSync(target, { force: true, recursive: true })
  if (content !== null) fs.writeFileSync(target, content, { flag: 'wx' })
}

export function createFakeSandboxDriver(opts: FakeSandboxDriverOptions = {}): FakeSandboxDriver {
  let script: FakeScript = opts.script ?? (() => {})
  const specs: SandboxSpec[] = []
  const execs: FakeExecRecord[] = []
  const closed: string[] = []
  const live = new Set<string>()
  let maxLive = 0

  const openSession = (spec: SandboxSpec): SandboxSession => {
    const stop = new AbortController()
    let remainingFailures = opts.failTeardowns ?? 0

    const exec = async (cmd: string[], execOpts: ExecOptions = {}): Promise<ExecResult> => {
      if (stop.signal.aborted) throw new Error(`Fake session '${spec.sessionId}' is closed`)
      const { stdin, ...rest } = execOpts
      const request = parseRequest(stdin)
      const stdinKind =
        stdin === undefined ? 'none' : stdin instanceof SecretPayload ? 'secret' : 'text'
      execs.push({
        sessionId: spec.sessionId,
        phase: spec.phase,
        cmd: [...cmd],
        env: { ...execOpts.env },
        stdinKind,
        op: request?.op ?? null
      })

      const started = Date.now()
      const finish = (status: ExecStatus, outcome: FakeExecOutcome = {}): ExecResult => ({
        status,
        exitCode: status === 'exited' ? (outcome.exitCode ?? 0) : null,
        stdout: outcome.stdout ?? '',
        stderr: outcome.stderr ?? '',
        truncated: outcome.truncated ?? false,
        durationMs: Date.now() - started
      })

      const signal = execOpts.signal ? AbortSignal.any([stop.signal, execOpts.signal]) : stop.signal
      if (signal.aborted) return finish('cancelled')

      let timer: NodeJS.Timeout | undefined
      let onAbort: (() => void) | undefined
      const interrupted = new Promise<ExecResult>((resolve) => {
        onAbort = () => resolve(finish('cancelled'))
        signal.addEventListener('abort', onAbort, { once: true })
        if (execOpts.timeoutMs !== undefined) {
          timer = setTimeout(() => resolve(finish('timed-out')), execOpts.timeoutMs)
        }
      })

      let done = false
      const scripted = (async (): Promise<ExecResult> => {
        const raw =
          (await script(spec, cmd, {
            ...rest,
            signal,
            stdinKind,
            request,
            emit: (chunk, stream = 'stdout') => {
              if (done) return
              const callback = stream === 'stdout' ? execOpts.onStdout : execOpts.onStderr
              callback?.(Buffer.from(chunk))
            },
            writeTree: (rel, content) => {
              if (done) throw new Error('The fake command has already ended')
              writeTree(spec, rel, content)
            }
          })) ?? {}
        const outcome = {
          ...raw,
          stdout: (raw.stdout ?? '') + (raw.frames ?? []).map(encodeFrame).join('')
        }
        if (!done) {
          if (outcome.stdout) execOpts.onStdout?.(Buffer.from(outcome.stdout))
          if (outcome.stderr) execOpts.onStderr?.(Buffer.from(outcome.stderr))
        }
        return finish(outcome.status ?? 'exited', outcome)
      })()

      try {
        return await Promise.race([scripted, interrupted])
      } finally {
        done = true
        clearTimeout(timer)
        if (onAbort) signal.removeEventListener('abort', onAbort)
      }
    }

    return {
      id: spec.sessionId,
      driverId: 'fake',
      imageDigest: opts.imageDigest ?? `sha256:${'0'.repeat(64)}`,
      unsandboxed: false,
      // Deliberately not the host path, so tests notice code that confuses the two.
      workspacePath: '/workspace',
      runnerCommand: opts.runnerCommand ?? ['fake-guest-runner'],
      proxyUrl:
        spec.network.kind === 'allowlist'
          ? new SecretPayload('http://smartflows:fake-token@proxy.invalid:3128')
          : null,
      mountPath: (name) => `/context/${name}`,
      exec,
      async close() {
        stop.abort()
        if (!live.has(spec.sessionId)) return
        if (remainingFailures > 0) {
          remainingFailures--
          throw new SandboxTeardownError(`fake-${spec.sessionId}`, new Error('simulated failure'))
        }
        live.delete(spec.sessionId)
        closed.push(spec.sessionId)
      }
    }
  }

  return {
    id: 'fake',
    specs,
    execs,
    closed,
    live,
    get maxLive() {
      return maxLive
    },
    setScript(next) {
      script = next
    },
    async probe() {
      return opts.readiness ?? { available: true, version: 'fake' }
    },
    async open(spec) {
      specs.push(structuredClone(spec))
      await opts.onOpen?.(spec)
      live.add(spec.sessionId)
      maxLive = Math.max(maxLive, live.size)
      return openSession(spec)
    },
    async reapOrphans(isOwnerAlive) {
      return (await opts.onReap?.(isOwnerAlive)) ?? []
    }
  }
}
