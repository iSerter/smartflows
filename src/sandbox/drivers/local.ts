import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { RESOURCE_PREFIX, type SandboxOwnership } from '../ownership'
import { runProcess, type ProcessRunner } from '../process'
import { HOST_PID_ENV, LOCAL_MODE_ENV } from '../protocol'
import {
  SandboxTeardownError,
  type ExecOptions,
  type ExecResult,
  type SandboxDriver,
  type SandboxSession,
  type SandboxSpec
} from '../types'

export interface LocalDriverOptions {
  ownership: SandboxOwnership
  /** Starts the guest runner on this machine, for example `[process.execPath, '…/runner.js']`. */
  runnerCommand: readonly string[]
  run?: ProcessRunner
  env?: NodeJS.ProcessEnv
  /** Where older versions left their temporary homes. */
  tmpDir?: string
}

/** The runner needs up to 6 s to end its children, and `engine.shutdown()` waits 10 s. */
const RUNNER_GRACE_MS = 8_000
const CONTEXT_MOUNT = 'context'

/**
 * Runs phases directly on this machine: same user, same home, same network. The runner is
 * still a child process, so that it can clean up after SmartFlows itself was killed.
 */
export function createLocalDriver(opts: LocalDriverOptions): SandboxDriver {
  const run = opts.run ?? runProcess
  const tmpRoot = opts.tmpDir ?? os.tmpdir()

  return {
    id: 'local',

    async probe() {
      return process.platform === 'win32'
        ? { available: false, detail: 'Local builds need macOS or Linux.' }
        : { available: true }
    },

    async open(spec: SandboxSpec): Promise<SandboxSession> {
      const mounts = new Map(spec.readOnlyMounts.map((m) => [m.name, m.hostPath]))
      let contextCopy: string | null = null
      const context = mounts.get(CONTEXT_MOUNT)
      if (context) {
        // Antigravity can only read files inside its workspace, and the plan lies outside.
        contextCopy = path.join(spec.treePath, `.smartflows-context-${spec.sessionId}`)
        fs.cpSync(context, contextCopy, { recursive: true, errorOnExist: true, force: false })
        fs.writeFileSync(path.join(contextCopy, '.gitignore'), '*\n')
        mounts.set(CONTEXT_MOUNT, contextCopy)
      }

      const stop = new AbortController()
      const running = new Set<Promise<unknown>>()

      const exec = async (cmd: string[], execOpts: ExecOptions = {}): Promise<ExecResult> => {
        if (stop.signal.aborted) throw new Error(`Session '${spec.sessionId}' is closed`)
        const env: Record<string, string> = {}
        for (const [key, value] of Object.entries(opts.env ?? process.env)) {
          if (value !== undefined) env[key] = value
        }
        const pending = run(cmd, {
          ...execOpts,
          cwd: spec.treePath,
          env: {
            ...env,
            ...execOpts.env,
            [LOCAL_MODE_ENV]: '1',
            [HOST_PID_ENV]: String(process.pid)
          },
          killGraceMs: RUNNER_GRACE_MS,
          signal: execOpts.signal ? AbortSignal.any([stop.signal, execOpts.signal]) : stop.signal
        })
        running.add(pending)
        try {
          const { status, exitCode, stdout, stderr, truncated, durationMs } = await pending
          return { status, exitCode, stdout, stderr, truncated, durationMs }
        } finally {
          running.delete(pending)
        }
      }

      return {
        id: spec.sessionId,
        driverId: 'local',
        imageDigest: null,
        unsandboxed: true,
        workspacePath: spec.treePath,
        runnerCommand: opts.runnerCommand,
        proxyUrl: null,
        mountPath(name) {
          const hostPath = mounts.get(name)
          if (!hostPath) throw new Error(`Sandbox session has no mount named '${name}'`)
          return hostPath
        },
        exec,
        async close() {
          stop.abort()
          await Promise.allSettled(running)
          if (!contextCopy) return
          try {
            fs.rmSync(contextCopy, { recursive: true, force: true, maxRetries: 2 })
          } catch (err) {
            throw new SandboxTeardownError(contextCopy, err)
          }
        }
      }
    },

    /** Only `unsafe-local` sessions of older versions own something: a home with copied logins. */
    async reapOrphans(isOwnerAlive) {
      const removed: string[] = []
      for (const record of opts.ownership.listOrphans(isOwnerAlive, 'local')) {
        for (const { kind, name } of record.resources) {
          if (kind !== 'directory') continue
          if (path.dirname(name) !== tmpRoot || !path.basename(name).startsWith(RESOURCE_PREFIX)) {
            throw new SandboxTeardownError(name, new Error('It is not a SmartFlows temporary directory'))
          }
          try {
            fs.rmSync(name, { recursive: true, force: true, maxRetries: 2 })
          } catch (err) {
            throw new SandboxTeardownError(name, err)
          }
          removed.push(name)
        }
      }
      return removed
    }
  }
}
