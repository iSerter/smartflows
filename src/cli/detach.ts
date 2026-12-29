import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { redactAndBound } from '../engine/implementation/records'
import { isProcessOwnerAlive } from '../engine/processIdentity'
import { readJsonIfExists } from '../engine/utils'
import { RuntimeStateSchema } from '../schemas/artifacts'

const DETACH_TIMEOUT_MS = 180_000
const LOG_TAIL_BYTES = 4_000

export interface DetachedProcess {
  pid: number | undefined
  /** Epoch milliseconds, taken before the process was started. */
  spawnedAt: number
}

export interface DetachIo {
  spawnDetached(logFile: string): Pick<ChildProcess, 'pid' | 'once'>
  out(line: string): void
  warn(line: string): void
  setExitCode(code: number): void
  pollMs: number
}

/**
 * True once the child holds a live lease of the task, or has already finished one. The start
 * time rules out an older process that had the same PID.
 */
export function hasRegisteredRun(taskDir: string, child: DetachedProcess): boolean {
  if (child.pid === undefined) return false
  const runtime = readJsonIfExists(path.join(taskDir, '.smartflows', 'runtime.json'), RuntimeStateSchema)
  if (!runtime) return false
  return (
    runtime.inFlight.some((r) => r.pid === child.pid && isProcessOwnerAlive(r.pid, r.processStartTime)) ||
    runtime.history.some((h) => h.pid === child.pid && Date.parse(h.startedAt) >= child.spawnedAt)
  )
}

/** Log output can hold credentials and terminal control codes. */
function logTail(logFile: string): string {
  try {
    return redactAndBound(fs.readFileSync(logFile, 'utf-8'), LOG_TAIL_BYTES)
      .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
      .trim()
  } catch {
    return ''
  }
}

/**
 * Runs the current command in the background and returns once it has registered itself, so
 * that a `wait` right after it does not see an idle task. The caller validates the task and
 * confirms the batch first, because the child gets `--yes`.
 */
export async function detachAndWait(
  io: DetachIo,
  params: {
    slug: string
    taskDir: string
    /** First part of the log file name. */
    name: string
    waitCommand: string
    isRegistered(child: DetachedProcess): boolean | Promise<boolean>
    timeoutMs?: number
  }
): Promise<void> {
  const logDir = path.join(params.taskDir, '.smartflows', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const spawnedAt = Date.now()
  const logFile = path.join(logDir, `${params.name}-detached-${spawnedAt}-${process.pid}.log`)
  fs.closeSync(fs.openSync(logFile, 'a', 0o600))

  const child = io.spawnDetached(logFile)
  let exitCode: number | undefined
  const exited = new Promise<void>((resolve) => {
    const settle = (code: number): void => {
      exitCode ??= code
      resolve()
    }
    child.once('exit', (code) => settle(code ?? 1))
    child.once('error', () => settle(1))
  })

  const deadline = spawnedAt + (params.timeoutMs ?? DETACH_TIMEOUT_MS)
  let registered = false
  for (;;) {
    // Read after the exit was seen, so that a very short command still counts.
    const ended = exitCode !== undefined
    registered = await params.isRegistered({ pid: child.pid, spawnedAt })
    if (registered || ended || Date.now() >= deadline) break
    let timer: NodeJS.Timeout | undefined
    const pause = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, io.pollMs)
    })
    await Promise.race([exited, pause])
    clearTimeout(timer)
  }

  if (!registered && exitCode !== undefined) {
    io.out(logTail(logFile))
    io.warn(`The background run has already ended. Log: ${logFile}`)
    io.setExitCode(exitCode)
    return
  }
  if (!registered) io.warn('⚠ The background run has not registered itself yet. Check its log.')
  io.out(
    JSON.stringify(
      { detached: true, pid: child.pid, slug: params.slug, logFile, waitCommand: params.waitCommand },
      null,
      2
    )
  )
}
