import { hostToolEnv, runProcess, type ProcessRunner } from '../process'
import type { SandboxDriver, SandboxReadiness } from '../types'

export const SANDBOX_DOCS_PATH = 'docs/dev-guide/sandboxing.md'

/** Maps to the `sandbox-unavailable` pause reason. */
export class SandboxUnavailableError extends Error {
  readonly reason = 'sandbox-unavailable' as const

  constructor(
    readonly detail: string,
    readonly remediation: string
  ) {
    super(`${detail} ${remediation}`)
    this.name = 'SandboxUnavailableError'
  }
}

export interface UnavailableDriverOptions {
  run?: ProcessRunner
  platform?: NodeJS.Platform
}

const REMEDIATION = `Use the 'docker' or 'tart' backend instead; see ${SANDBOX_DOCS_PATH}.`

function createUnavailableDriver(
  id: 'bwrap' | 'relayrunner',
  label: string,
  binary: string,
  platforms: readonly NodeJS.Platform[],
  opts: UnavailableDriverOptions
): SandboxDriver {
  const run = opts.run ?? runProcess
  const platform = opts.platform ?? process.platform

  const detectVersion = async (): Promise<string | null> => {
    if (!platforms.includes(platform)) return null
    try {
      const res = await run([binary, '--version'], {
        env: hostToolEnv(),
        timeoutMs: 3_000,
        maxCaptureBytes: 4_096
      })
      if (res.status !== 'exited' || res.exitCode !== 0) return null
      return /\d+(?:\.\d+)+/.exec(res.stdout)?.[0] ?? 'unknown'
    } catch {
      return null
    }
  }

  return {
    id,
    async probe(): Promise<SandboxReadiness> {
      const version = await detectVersion()
      return {
        available: false,
        detail: version
          ? `${label} was detected, but SmartFlows has no driver for it yet.`
          : `${label} is not supported yet.`,
        remediation: REMEDIATION,
        ...(version ? { version } : {})
      }
    },
    async open() {
      throw new SandboxUnavailableError(`${label} is not supported yet.`, REMEDIATION)
    },
    async reapOrphans() {
      return []
    }
  }
}

export function createBubblewrapDriver(opts: UnavailableDriverOptions = {}): SandboxDriver {
  return createUnavailableDriver('bwrap', 'Bubblewrap', 'bwrap', ['linux'], opts)
}

export function createRelayRunnerDriver(opts: UnavailableDriverOptions = {}): SandboxDriver {
  return createUnavailableDriver('relayrunner', 'RelayRunner', 'relayrunner', ['darwin', 'linux'], opts)
}
