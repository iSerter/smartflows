import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Command } from 'commander'
import { evictDependencyCaches, listDependencyCaches } from '../engine/implementation/setup'
import { buildImage, DEFAULT_DOCKER_IMAGE, type DockerUser } from '../sandbox/drivers/docker'
import { DEFAULT_TART_IMAGE } from '../sandbox/drivers/tart'
import { hostToolEnv, runProcess, type ProcessRunner } from '../sandbox/process'
import { withInterrupts, type CliContext } from './implementCommands'

/** Same age as the default of `evictDependencyCaches`, so the list and the removal agree. */
const CACHE_MAX_AGE_DAYS = 14
const CACHE_MAX_AGE_MS = CACHE_MAX_AGE_DAYS * 24 * 60 * 60 * 1000
const QUERY_TIMEOUT_MS = 30_000
const INIT_TIMEOUT_MS = 10 * 60_000
const BUILD_TIMEOUT_MS = 60 * 60_000

export interface SandboxCommandOptions {
  /** Starts `docker`, `packer` and `tart`. */
  run?: ProcessRunner
  platform?: NodeJS.Platform
  contextDir?: string
  /** Defaults to the current user. */
  user?: DockerUser | null
  onOutput?: (chunk: Buffer) => void
}

/** Finds the image files from `dist/cli/bin.js`, `dist/index.js` and `src/cli/`. */
export function resolveSandboxContextDir(
  moduleDir = path.dirname(fileURLToPath(import.meta.url))
): string {
  const candidates = ['../../contrib/sandbox', '../contrib/sandbox'].map((d) =>
    path.resolve(moduleDir, d)
  )
  const found = candidates.find((d) => fs.existsSync(path.join(d, 'Dockerfile')))
  if (!found) throw new Error('The sandbox image files are missing. Reinstall SmartFlows.')
  return found
}

type BuildBackend = 'docker' | 'tart'

function parseBackend(raw: string): BuildBackend {
  if (raw === 'docker' || raw === 'tart') return raw
  throw new Error(`Invalid --backend '${raw}' (expected docker or tart)`)
}

/** Explains a program that is not installed. Other errors pass through. */
async function needs<T>(program: string, hint: string, work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    throw new Error(`The \`${program}\` command was not found. ${hint}`)
  }
}

/** The steps of `contrib/sandbox/tart-README.md`. */
async function buildTartImage(params: {
  contextDir: string
  run: ProcessRunner
  signal: AbortSignal
  onOutput: (chunk: Buffer) => void
}): Promise<void> {
  const { run, signal, onOutput } = params
  const template = path.join(params.contextDir, 'tart', 'smartflows.pkr.hcl')
  // As in the driver: Tart may otherwise delete cached images of the user to make room.
  const env = { ...hostToolEnv(), TART_NO_AUTO_PRUNE: '1' }
  const exists = async (): Promise<boolean> => {
    const res = await needs('tart', 'See https://tart.run, or use `--backend docker`.', () =>
      run(['tart', 'list', '--source=local', '--quiet'], { env, signal, timeoutMs: QUERY_TIMEOUT_MS })
    )
    if (res.status !== 'exited' || res.exitCode !== 0) {
      throw new Error(`Could not list Tart VMs: ${res.stderr.trim().slice(-1000) || res.status}`)
    }
    return res.stdout.split('\n').some((l) => l.trim() === DEFAULT_TART_IMAGE)
  }
  if (await exists()) {
    throw new Error(
      `The Tart image '${DEFAULT_TART_IMAGE}' already exists. To replace it, first run: tart delete ${DEFAULT_TART_IMAGE}`
    )
  }
  const packer = async (args: string[], timeoutMs: number): Promise<void> => {
    const res = await needs('packer', 'Install Packer, or use `--backend docker`.', () =>
      run(['packer', ...args], { env, signal, timeoutMs, onStdout: onOutput, onStderr: onOutput })
    )
    if (res.status !== 'exited' || res.exitCode !== 0) {
      const why = res.status === 'exited' ? `exit code ${res.exitCode}` : res.status
      throw new Error(`\`packer ${args[0]}\` failed (${why}).`)
    }
  }
  await packer(['init', template], INIT_TIMEOUT_MS)
  await packer(['build', '-var', `vm_name=${DEFAULT_TART_IMAGE}`, template], BUILD_TIMEOUT_MS)
  if (!(await exists())) {
    throw new Error(`Packer finished, but the image '${DEFAULT_TART_IMAGE}' does not exist.`)
  }
}

const formatBytes = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`

export function registerSandboxCommands(
  program: Command,
  ctx: CliContext,
  options: SandboxCommandOptions = {}
): void {
  const run = options.run ?? runProcess
  const onOutput = options.onOutput ?? ((chunk: Buffer) => void process.stderr.write(chunk))
  const sandbox = program
    .command('sandbox')
    .description('[experimental] Manage the sandboxes that `implement` runs in')

  sandbox
    .command('build')
    .description('Build the sandbox image. Downloads the base image and the vendor CLIs')
    .option('--backend <name>', 'docker or tart (default: the configured one, or docker)', parseBackend)
    .action(async (opts: { backend?: BuildBackend }) => {
      const { backend: configured, image } = ctx.createEngine(ctx.repoRoot()).getProjectConfig().implementation.sandbox
      const backend = opts.backend ?? (configured === 'tart' ? 'tart' : 'docker')
      if (backend === 'tart' && (options.platform ?? process.platform) !== 'darwin') {
        throw new Error('Tart only runs on macOS. Use `--backend docker`.')
      }
      const contextDir = options.contextDir ?? resolveSandboxContextDir()
      const name = backend === 'tart' ? DEFAULT_TART_IMAGE : DEFAULT_DOCKER_IMAGE
      ctx.warn(`Building '${name}' from ${contextDir}. This can take several minutes.`)

      // The build runs in its own process group, so Ctrl-C does not reach it by itself.
      const abort = new AbortController()
      await withInterrupts(
        ctx.signals,
        { first: async () => false, second: async () => abort.abort() },
        async () => {
          if (backend === 'tart') {
            return buildTartImage({ contextDir, run, signal: abort.signal, onOutput })
          }
          await needs('docker', 'Install Docker Engine, Docker Desktop or OrbStack.', () =>
            buildImage({ contextDir, run, signal: abort.signal, onOutput, user: options.user })
          )
        }
      )
      ctx.out(`Built the sandbox image '${name}'.`)
      if (image && image !== name) {
        ctx.warn(
          `⚠ smartflows.json names another image, '${image}' (\`implementation.sandbox.image\`), so this one is not used.`
        )
      }
    })

  sandbox
    .command('prune')
    .description(
      `Remove sandboxes whose process has ended and dependency caches that are unfinished or unused for ${CACHE_MAX_AGE_DAYS} days`
    )
    .action(async () => {
      const engine = ctx.createEngine(ctx.repoRoot())
      const registry = engine.getSandboxRegistry()
      const cacheRootDir = path.join(engine.homeDir, 'cache', 'dependencies')
      const orphans = registry.ownership
        .listOrphans()
        .filter((o) => registry.driverIds.includes(o.driverId))
      const oldest = Date.now() - CACHE_MAX_AGE_MS
      const caches = listDependencyCaches(cacheRootDir).filter((c) => c.lastUsedAt.getTime() <= oldest)

      if (orphans.length === 0 && caches.length === 0) ctx.out('No leftover sandboxes or unused caches.')
      else ctx.out('Will remove:')
      for (const o of orphans) {
        const names = o.resources.map((r) => `${r.kind} ${r.name}`).join(', ')
        ctx.out(`  ${o.driverId} sandbox of ${o.runId}: ${names || 'only its record'}`)
      }
      for (const c of caches) {
        ctx.out(
          `  cache ${c.path} (${formatBytes(c.sizeBytes)}, last used ${c.lastUsedAt.toISOString().slice(0, 10)})`
        )
      }

      // Both look again before they remove, so whatever got an owner meanwhile stays.
      const report = await engine.reapSandboxes()
      const evicted = evictDependencyCaches({ cacheRootDir, maxAgeMs: CACHE_MAX_AGE_MS })
      ctx.out(
        `Removed ${report.reaped.length} sandbox resource(s) and ${evicted.removed.length} cache(s), freed ${formatBytes(evicted.freedBytes)} of cache.`
      )
      for (const f of report.failures) ctx.warn(`✖ ${f.driverId}: ${f.error.message}`)
      for (const file of report.unreadable) {
        ctx.warn(`⚠ Kept an owner record that cannot be read: ${file}`)
      }
      if (report.failures.length > 0) ctx.setExitCode(1)
    })
}
