import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { filterGuestEnv } from '../authBridge'
import { RESOURCE_PREFIX, sandboxResourceName, type SandboxOwnership } from '../ownership'
import { runProcess, type ProcessRunner } from '../process'
import { UNSAFE_LOCAL_WARNING } from '../select'
import {
  SandboxTeardownError,
  type ExecOptions,
  type ExecResult,
  type SandboxDriver,
  type SandboxSession,
  type SandboxSpec
} from '../types'

export interface UnsafeLocalDriverOptions {
  ownership: SandboxOwnership
  /** Starts the guest runner on this machine, for example `[process.execPath, '…/runner.js']`. */
  runnerCommand: readonly string[]
  /** Called for every session, so the warning cannot be missed in a long run. */
  warn?: (message: string) => void
  run?: ProcessRunner
  env?: NodeJS.ProcessEnv
  tmpDir?: string
}

const HOME_KIND = 'directory'
/** `GUEST_HOME_ENV` in `guest/runner.ts`, which only starts with a declared private home. */
const GUEST_HOME_ENV = 'SMARTFLOWS_GUEST_HOME'

/**
 * No isolation at all. Reach it only through `SandboxRegistry.select()`, which checks
 * both opt-ins.
 */
export function createUnsafeLocalDriver(opts: UnsafeLocalDriverOptions): SandboxDriver {
  const run = opts.run ?? runProcess
  const warn = opts.warn ?? ((message: string) => void process.stderr.write(`${message}\n`))
  const tmpRoot = opts.tmpDir ?? os.tmpdir()

  const removeHome = (home: string): void => {
    if (path.dirname(home) !== tmpRoot || !path.basename(home).startsWith(RESOURCE_PREFIX)) {
      throw new SandboxTeardownError(home, new Error('It is not a SmartFlows temporary directory'))
    }
    try {
      fs.rmSync(home, { recursive: true, force: true, maxRetries: 2 })
    } catch (err) {
      throw new SandboxTeardownError(home, err)
    }
  }

  return {
    id: 'unsafe-local',

    async probe() {
      return { available: true, detail: UNSAFE_LOCAL_WARNING }
    },

    async open(spec: SandboxSpec): Promise<SandboxSession> {
      warn(UNSAFE_LOCAL_WARNING)
      // The guest runner writes staged logins below HOME. With the real HOME it would
      // overwrite the user's own login files.
      const home = path.join(tmpRoot, sandboxResourceName(spec.sessionId, 'home'))
      const resource = { kind: HOME_KIND, name: home }
      opts.ownership.addResource(spec.sessionId, resource)
      try {
        fs.mkdirSync(home, { mode: 0o700 })
      } catch (err) {
        // Whatever blocks the path is not ours to delete.
        opts.ownership.removeResource(spec.sessionId, resource)
        throw err
      }

      const stop = new AbortController()
      const running = new Set<Promise<unknown>>()

      const exec = async (cmd: string[], execOpts: ExecOptions = {}): Promise<ExecResult> => {
        if (stop.signal.aborted) throw new Error(`Session '${spec.sessionId}' is closed`)
        const pending = run(cmd, {
          ...execOpts,
          cwd: spec.treePath,
          env: {
            ...filterGuestEnv(opts.env ?? process.env),
            ...execOpts.env,
            HOME: home,
            [GUEST_HOME_ENV]: home
          },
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
        driverId: 'unsafe-local',
        imageDigest: null,
        unsandboxed: true,
        workspacePath: spec.treePath,
        runnerCommand: opts.runnerCommand,
        proxyUrl: null,
        mountPath(name) {
          const mount = spec.readOnlyMounts.find((m) => m.name === name)
          if (!mount) throw new Error(`Sandbox session has no mount named '${name}'`)
          return mount.hostPath
        },
        exec,
        async close() {
          stop.abort()
          await Promise.allSettled(running)
          removeHome(home)
        }
      }
    },

    async reapOrphans(isOwnerAlive) {
      const removed: string[] = []
      for (const record of opts.ownership.listOrphans(isOwnerAlive, 'unsafe-local')) {
        for (const resource of record.resources) {
          if (resource.kind !== HOME_KIND) continue
          removeHome(resource.name)
          removed.push(resource.name)
        }
      }
      return removed
    }
  }
}
