import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ImplementationSandboxSchema, type ImplementationSandboxConfig } from '../schemas/config'
import { createDockerDriver } from './drivers/docker'
import { createTartDriver } from './drivers/tart'
import {
  createBubblewrapDriver,
  createRelayRunnerDriver,
  SandboxUnavailableError
} from './drivers/unavailable'
import { createUnsafeLocalDriver } from './drivers/unsafeLocal'
import { SandboxOwnership } from './ownership'
import type { ProcessRunner } from './process'
import { SandboxRegistry, type SandboxRegistryOptions } from './registry'
import type { SandboxDriver } from './types'

const GUEST_RUNNER = 'guest-runner.mjs'
const EGRESS_PROXY = 'egress-proxy.mjs'
const BUNDLE_REMEDIATION =
  'Reinstall SmartFlows, or run `pnpm build:node` when working from a source checkout.'

/** Finds the guest bundles from `dist/index.js`, `dist/cli/bin.js` and `src/sandbox/`. */
export function resolveSandboxBundleDir(
  moduleDir = path.dirname(fileURLToPath(import.meta.url))
): string {
  const candidates = ['sandbox', '../sandbox', '../../dist/sandbox'].map((d) =>
    path.resolve(moduleDir, d)
  )
  return candidates.find((d) => fs.existsSync(path.join(d, GUEST_RUNNER))) ?? candidates.at(-1)!
}

/** Reaping needs no bundle, so leftovers can be removed from a broken installation too. */
function requireBundles(driver: SandboxDriver, files: string[]): SandboxDriver {
  const missingDetail = (): string | null => {
    const file = files.find((f) => !fs.existsSync(f))
    return file ? `The sandbox bundle '${path.basename(file)}' is missing from this installation.` : null
  }
  return {
    id: driver.id,
    async probe() {
      const detail = missingDetail()
      if (detail) return { available: false, detail, remediation: BUNDLE_REMEDIATION }
      return driver.probe()
    },
    async open(spec) {
      const detail = missingDetail()
      if (detail) throw new SandboxUnavailableError(detail, BUNDLE_REMEDIATION)
      return driver.open(spec)
    },
    reapOrphans: (isOwnerAlive) => driver.reapOrphans(isOwnerAlive)
  }
}

export interface DefaultSandboxRegistryOptions
  extends Pick<SandboxRegistryOptions, 'platform' | 'isOwnerAlive' | 'onTeardownError'> {
  /** `implementation.sandbox`. Defaults to the schema defaults. */
  config?: Pick<ImplementationSandboxConfig, 'image' | 'maxConcurrent'>
  /** SmartFlows home directory, which holds the owner records. */
  homeDir?: string
  bundleDir?: string
  run?: ProcessRunner
}

/** The production drivers. The fake driver is left out, so tests must register it themselves. */
export function createDefaultSandboxRegistry(
  opts: DefaultSandboxRegistryOptions = {}
): SandboxRegistry {
  const { platform, isOwnerAlive, onTeardownError, run } = opts
  const config = opts.config ?? ImplementationSandboxSchema.parse({})
  const image = config.image ?? undefined
  const bundleDir = opts.bundleDir ?? resolveSandboxBundleDir()
  const guestRunnerPath = path.join(bundleDir, GUEST_RUNNER)
  const egressProxyPath = path.join(bundleDir, EGRESS_PROXY)

  return new SandboxRegistry({
    maxConcurrent: config.maxConcurrent,
    ownership: new SandboxOwnership({ homeDir: opts.homeDir }),
    platform,
    isOwnerAlive,
    onTeardownError,
    drivers: {
      docker: ({ ownership }) =>
        requireBundles(
          createDockerDriver({ ownership, guestRunnerPath, egressProxyPath, image, run }),
          [guestRunnerPath, egressProxyPath]
        ),
      tart: ({ ownership }) =>
        requireBundles(createTartDriver({ ownership, guestRunnerPath, image, run, platform }), [
          guestRunnerPath
        ]),
      bwrap: () => createBubblewrapDriver({ run, platform }),
      relayrunner: () => createRelayRunnerDriver({ run, platform }),
      'unsafe-local': ({ ownership }) =>
        requireBundles(
          createUnsafeLocalDriver({
            ownership,
            runnerCommand: [process.execPath, guestRunnerPath],
            run
          }),
          [guestRunnerPath]
        )
    }
  })
}
