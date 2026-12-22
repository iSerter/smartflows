import { spawn, type ChildProcess } from 'node:child_process'
import { SecretPayload, type ExecOptions, type ExecResult } from './types'

export const DEFAULT_MAX_CAPTURE_BYTES = 1024 * 1024
const DEFAULT_KILL_GRACE_MS = 5_000
/** How long to wait for pipes held open by processes that left the group. */
const DEFAULT_DRAIN_MS = 1_000
/** Larger delays make `setTimeout` fire at once. */
const MAX_TIMER_MS = 2 ** 31 - 1

const HOST_TOOL_ENV_KEYS = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  'XDG_RUNTIME_DIR',
  'DOCKER_HOST',
  'DOCKER_CONTEXT',
  'DOCKER_CONFIG',
  'DOCKER_TLS_VERIFY',
  'DOCKER_CERT_PATH',
  'TART_HOME'
]

/** Environment for trusted host tools (`docker`, `tart`). Omits every ambient secret. */
export function hostToolEnv(base: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of HOST_TOOL_ENV_KEYS) {
    const value = base[key]
    if (value !== undefined) env[key] = value
  }
  return env
}

export interface RunProcessOptions extends ExecOptions {
  cwd?: string
  /** The complete child environment. Defaults to `hostToolEnv()`, never all of `process.env`. */
  env?: Record<string, string>
  /** Delay between SIGTERM and SIGKILL. */
  killGraceMs?: number
  drainMs?: number
}

export interface ProcessResult extends ExecResult {
  /** Signal that ended the process, whoever sent it. */
  signal: NodeJS.Signals | null
}

export type ProcessRunner = (
  argv: readonly string[],
  opts?: RunProcessOptions
) => Promise<ProcessResult>

/** Keeps only the last `limit` bytes. */
class TailBuffer {
  private chunks: Buffer[] = []
  private size = 0
  truncated = false

  constructor(private readonly limit: number) {}

  push(chunk: Buffer): void {
    this.chunks.push(chunk)
    this.size += chunk.length
    while (this.size > this.limit) {
      this.truncated = true
      const first = this.chunks[0]!
      const excess = this.size - this.limit
      if (first.length <= excess) {
        this.chunks.shift()
        this.size -= first.length
      } else {
        this.chunks[0] = first.subarray(excess)
        this.size -= excess
      }
    }
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString('utf-8')
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (!child.pid) return
  try {
    if (process.platform === 'win32') child.kill(signal)
    else process.kill(-child.pid, signal)
  } catch {
    /* the group is already gone */
  }
}

/**
 * Runs an argument array without a shell, in its own process group. Rejects when the
 * program cannot start or an output callback throws; every other outcome is a result.
 */
export const runProcess: ProcessRunner = async (argv, opts = {}) => {
  const [command, ...args] = argv
  if (!command) throw new Error('Cannot run an empty command')

  const started = Date.now()
  const limit = Math.max(0, opts.maxCaptureBytes ?? DEFAULT_MAX_CAPTURE_BYTES)
  const stdout = new TailBuffer(limit)
  const stderr = new TailBuffer(limit)
  const result = (
    status: ProcessResult['status'],
    exitCode: number | null,
    signal: NodeJS.Signals | null
  ): ProcessResult => ({
    status,
    exitCode,
    signal,
    stdout: stdout.toString(),
    stderr: stderr.toString(),
    truncated: stdout.truncated || stderr.truncated,
    durationMs: Date.now() - started
  })

  if (opts.signal?.aborted) return result('cancelled', null, null)

  const child = spawn(command, args, {
    cwd: opts.cwd,
    env: opts.env ?? hostToolEnv(),
    detached: process.platform !== 'win32',
    stdio: [opts.stdin === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
  })

  return new Promise<ProcessResult>((resolve, reject) => {
    let stopReason: 'timed-out' | 'cancelled' | null = null
    let failure: unknown = null
    let settled = false
    let exit: { code: number | null; signal: NodeJS.Signals | null } | null = null
    const timers = new Set<NodeJS.Timeout>()

    const later = (ms: number, fn: () => void): void => {
      timers.add(setTimeout(fn, Math.min(Math.max(ms, 0), MAX_TIMER_MS)))
    }

    const settle = (): void => {
      if (settled) return
      settled = true
      for (const timer of timers) clearTimeout(timer)
      opts.signal?.removeEventListener('abort', onAbort)
      child.stdin?.destroy()
      child.stdout?.destroy()
      child.stderr?.destroy()
      if (failure !== null) {
        reject(failure)
      } else if (stopReason) {
        resolve(result(stopReason, null, exit?.signal ?? null))
      } else {
        // A process killed by an outside signal reports 128 so it can never look like success.
        resolve(result('exited', exit?.code ?? 128, exit?.signal ?? null))
      }
    }

    let stopping = false
    const stop = (): void => {
      if (stopping || exit) return
      stopping = true
      signalGroup(child, 'SIGTERM')
      later(opts.killGraceMs ?? DEFAULT_KILL_GRACE_MS, () => {
        signalGroup(child, 'SIGKILL')
        later(opts.drainMs ?? DEFAULT_DRAIN_MS, settle)
      })
    }

    const onAbort = (): void => {
      if (exit) return
      stopReason ??= 'cancelled'
      stop()
    }

    const consume =
      (tail: TailBuffer, callback?: (chunk: Buffer) => void) =>
      (chunk: Buffer): void => {
        tail.push(chunk)
        if (!callback || failure !== null) return
        try {
          callback(chunk)
        } catch (err) {
          failure = err ?? new Error('Output callback failed')
          stop()
        }
      }

    child.stdout?.on('data', consume(stdout, opts.onStdout))
    child.stderr?.on('data', consume(stderr, opts.onStderr))
    child.on('error', (err) => {
      // Also emitted for failed kills, which the exit path already covers.
      if (child.pid !== undefined) return
      failure = err
      settle()
    })
    child.on('exit', (code, signal) => {
      exit = { code, signal }
      // Background children must not outlive the command that started them.
      signalGroup(child, 'SIGKILL')
      later(opts.drainMs ?? DEFAULT_DRAIN_MS, settle)
    })
    child.on('close', settle)

    if (child.stdin) {
      // EPIPE only means the command did not read its input.
      child.stdin.on('error', () => {})
      const { stdin } = opts
      child.stdin.end(stdin instanceof SecretPayload ? stdin.reveal() : stdin)
    }

    opts.signal?.addEventListener('abort', onAbort, { once: true })
    if (opts.timeoutMs !== undefined) {
      later(opts.timeoutMs, () => {
        if (exit) return
        stopReason ??= 'timed-out'
        stop()
      })
    }
  })
}
