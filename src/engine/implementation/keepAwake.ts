import { spawn } from 'node:child_process'

/**
 * Keeps the machine from sleeping while a run lasts. Best effort: it never blocks or
 * fails the run. Closing the lid can still put a laptop to sleep.
 */

/** The part of a child process that is used, so that tests need no real program. */
export interface KeepAwakeChild {
  on(event: 'error', listener: (err: Error) => void): unknown
  on(event: 'exit', listener: (code: number | null) => void): unknown
  kill(): unknown
  stdin: {
    on(event: 'error', listener: (err: Error) => void): unknown
    end(): unknown
  } | null
}

export type KeepAwakeLauncher = (
  command: string,
  args: string[],
  options: { stdin: 'pipe' | 'ignore' }
) => KeepAwakeChild

export interface KeepAwakeOptions {
  /** Called at most once. */
  onWarning?: (message: string) => void
  launch?: KeepAwakeLauncher
  platform?: NodeJS.Platform
}

const launchProcess: KeepAwakeLauncher = (command, args, options) =>
  spawn(command, args, { shell: false, stdio: [options.stdin, 'ignore', 'ignore'] })

function commandFor(
  platform: NodeJS.Platform
): { command: string; args: string[]; stdin: 'pipe' | 'ignore' } | null {
  if (platform === 'darwin') {
    // `-w` ends it if this process dies.
    return { command: '/usr/bin/caffeinate', args: ['-i', '-s', '-w', String(process.pid)], stdin: 'ignore' }
  }
  if (platform === 'linux') {
    // `cat` ends when the pipe closes, which also happens after a `SIGKILL` of this process.
    return {
      command: 'systemd-inhibit',
      args: [
        '--what=idle:sleep',
        '--who=SmartFlows',
        '--why=A SmartFlows build is running',
        '--mode=block',
        'cat'
      ],
      stdin: 'pipe'
    }
  }
  return null
}

/** Starts the inhibitor and returns the function that releases it. */
function acquire(options: KeepAwakeOptions): () => void {
  const platform = options.platform ?? process.platform
  let warned = false
  let released = false
  const warn = (problem: string): void => {
    if (warned) return
    warned = true
    try {
      options.onWarning?.(`The machine may go to sleep during this run: ${problem}.`)
    } catch {
      // A broken listener must not fail the run either.
    }
  }

  const spec = commandFor(platform)
  if (!spec) {
    warn(`keeping it awake is not supported on ${platform}`)
    return () => undefined
  }
  try {
    const child = (options.launch ?? launchProcess)(spec.command, spec.args, { stdin: spec.stdin })
    child.on('error', (err) => warn(`${spec.command} did not start (${err.message})`))
    child.on('exit', (code) => {
      if (!released) warn(`${spec.command} ended early (exit code ${code ?? 'none'})`)
    })
    child.stdin?.on('error', () => undefined)
    return () => {
      released = true
      try {
        if (spec.stdin === 'pipe') child.stdin?.end()
        else child.kill()
      } catch {
        // Already gone.
      }
    }
  } catch (err) {
    warn(`${spec.command} did not start (${(err as Error).message})`)
    return () => undefined
  }
}

export async function withKeepAwake<T>(
  run: () => Promise<T>,
  options: KeepAwakeOptions = {}
): Promise<T> {
  const release = acquire(options)
  try {
    return await run()
  } finally {
    release()
  }
}
