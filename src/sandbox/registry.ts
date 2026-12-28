import path from 'node:path'
import { isProcessOwnerAlive } from '@iserter/cli-agents'
import type { ImplementationSandboxConfig, SandboxBackend } from '../schemas/config'
import { SandboxUnavailableError } from './drivers/unavailable'
import { assertSessionId, SandboxOwnership } from './ownership'
import { requireSandbox, selectSandbox, type SandboxSelection } from './select'
import {
  SandboxTeardownError,
  type ExecOptions,
  type ExecResult,
  type OwnerCheck,
  type SandboxDriver,
  type SandboxDriverId,
  type SandboxReadiness,
  type SandboxSession,
  type SandboxSpec
} from './types'

/**
 * Contract for drivers:
 * - Call `ownership.addResource(spec.sessionId, …)` before creating each container,
 *   network, proxy or VM, and `removeResource` once it is confirmed gone.
 * - If `open()` fails, remove what was created. Anything still listed counts as leaked.
 * - `reapOrphans()` works from `ownership.listOrphans(isOwnerAlive, id)` and throws
 *   unless all of those resources are gone. The registry then drops the records.
 */
export type SandboxDriverFactory = (deps: { ownership: SandboxOwnership }) => SandboxDriver

export interface SandboxRegistryOptions {
  drivers: Partial<Record<SandboxDriverId, SandboxDriverFactory>>
  /** `sandbox.maxConcurrent`, enforced across all drivers of this registry. */
  maxConcurrent: number
  ownership?: SandboxOwnership
  platform?: NodeJS.Platform
  isOwnerAlive?: OwnerCheck
  /** Reports teardown failures that happen with no caller waiting, such as on abort. */
  onTeardownError?: (err: SandboxTeardownError) => void
}

export interface OpenSandboxOptions {
  signal?: AbortSignal
}

export interface ReapReport {
  reaped: string[]
  failures: { driverId: SandboxDriverId; error: Error }[]
  /** Owner files that could not be parsed. They are never reaped automatically. */
  unreadable: string[]
}

export class SandboxClosedError extends Error {
  constructor(sessionId: string) {
    super(`Sandbox session '${sessionId}' is closed`)
    this.name = 'SandboxClosedError'
  }
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason
  return new DOMException('The sandbox request was aborted', 'AbortError')
}

function toError(err: unknown): Error {
  return err instanceof Error ? err : new Error(String(err))
}

/** First come, first served slots. A waiter leaves the queue when its signal aborts. */
class Limiter {
  private active = 0
  private readonly waiters: (() => void)[] = []

  constructor(private readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('maxConcurrent must be a positive integer')
    }
  }

  async acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) throw abortError(signal)
    if (this.active < this.limit) {
      this.active++
    } else {
      // The releasing session hands its slot over, so `active` does not change here.
      await new Promise<void>((resolve, reject) => {
        const grant = (): void => {
          signal?.removeEventListener('abort', onAbort)
          resolve()
        }
        const onAbort = (): void => {
          this.waiters.splice(this.waiters.indexOf(grant), 1)
          reject(abortError(signal!))
        }
        this.waiters.push(grant)
        signal?.addEventListener('abort', onAbort, { once: true })
      })
    }
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiters.shift()
      if (next) next()
      else this.active--
    }
  }
}

function validateSpec(spec: SandboxSpec, driverId: SandboxDriverId): void {
  assertSessionId(spec.sessionId)
  const fail = (message: string): never => {
    throw new Error(`Invalid sandbox spec: ${message}`)
  }
  if (!path.isAbsolute(spec.treePath)) fail('treePath must be absolute')
  if (!(spec.timeoutMs > 0)) fail('timeoutMs must be positive')
  const names = new Set<string>()
  for (const mount of spec.readOnlyMounts) {
    if (!/^[a-z0-9-]+$/.test(mount.name)) fail('mount names may only hold a-z, 0-9 and "-"')
    if (names.has(mount.name)) fail(`duplicate mount '${mount.name}'`)
    if (!path.isAbsolute(mount.hostPath)) fail(`mount '${mount.name}' must have an absolute path`)
    names.add(mount.name)
  }
  if (spec.network.kind === 'allowlist' && spec.network.hosts.length === 0) {
    fail('an allowlist network needs at least one host')
  }
  // Nothing limits the network of this machine, so a spec must not claim that it does.
  if ((spec.network.kind === 'host') !== (driverId === 'local')) {
    fail(`the '${driverId}' backend cannot have the network '${spec.network.kind}'`)
  }
  if (spec.phase === 'checks' && driverId !== 'local' && spec.network.kind !== 'none') {
    fail('the checks phase of a sandbox never gets a network')
  }
  if (spec.phase === 'review' && spec.treeAccess !== 'read-only') {
    fail('the review phase needs a read-only tree')
  }
}

interface ManagedSessionDeps {
  ownership: SandboxOwnership
  onClosed: () => void
  onTeardownError: (err: SandboxTeardownError) => void
}

/** Adds the lifetime limit, automatic cleanup and owner bookkeeping to a driver session. */
class ManagedSession implements SandboxSession {
  readonly id: string
  readonly driverId: SandboxDriverId
  readonly imageDigest: string | null
  readonly unsandboxed: boolean
  readonly workspacePath: string
  readonly runnerCommand: readonly string[]
  readonly proxyUrl: SandboxSession['proxyUrl']

  private readonly stop = new AbortController()
  private readonly lifetime: NodeJS.Timeout
  private expired = false
  private closing: Promise<void> | null = null

  constructor(
    private readonly inner: SandboxSession,
    private readonly spec: SandboxSpec,
    private readonly deps: ManagedSessionDeps,
    private readonly signal: AbortSignal | undefined
  ) {
    this.id = spec.sessionId
    this.driverId = inner.driverId
    this.imageDigest = inner.imageDigest
    this.unsandboxed = inner.unsandboxed || inner.driverId === 'local'
    this.workspacePath = inner.workspacePath
    this.runnerCommand = inner.runnerCommand
    this.proxyUrl = inner.proxyUrl
    this.lifetime = setTimeout(
      () => {
        this.expired = true
        void this.closeQuietly()
      },
      Math.min(spec.timeoutMs, 2 ** 31 - 1)
    )
    signal?.addEventListener('abort', this.onAbort, { once: true })
  }

  mountPath(name: string): string {
    if (!this.spec.readOnlyMounts.some((m) => m.name === name)) {
      throw new Error(`Sandbox session has no mount named '${name}'`)
    }
    return this.inner.mountPath(name)
  }

  async exec(cmd: string[], opts: ExecOptions = {}): Promise<ExecResult> {
    if (this.closing || this.stop.signal.aborted) throw new SandboxClosedError(this.id)
    const signal = opts.signal
      ? AbortSignal.any([this.stop.signal, opts.signal])
      : this.stop.signal
    let result: ExecResult
    try {
      result = await this.inner.exec(cmd, { ...opts, signal })
    } catch (err) {
      await this.closeQuietly()
      throw err
    }
    // Killing the client does not prove that the guest process died, so drop the guest.
    if (result.status !== 'exited') await this.closeQuietly()
    return this.expired && result.status === 'cancelled'
      ? { ...result, status: 'timed-out' }
      : result
  }

  close(): Promise<void> {
    // A failed attempt is forgotten so that calling again retries the teardown.
    this.closing ??= this.teardown().catch((err) => {
      this.closing = null
      throw err
    })
    return this.closing
  }

  private readonly onAbort = (): void => void this.closeQuietly()

  private async closeQuietly(): Promise<void> {
    try {
      await this.close()
    } catch (err) {
      this.deps.onTeardownError(err as SandboxTeardownError)
    }
  }

  private async teardown(): Promise<void> {
    clearTimeout(this.lifetime)
    this.signal?.removeEventListener('abort', this.onAbort)
    this.stop.abort()
    try {
      await this.inner.close()
      this.deps.ownership.release(this.id)
    } catch (err) {
      const failure =
        err instanceof SandboxTeardownError ? err : new SandboxTeardownError(this.id, err)
      abandon(this.deps.ownership, this.id)
      throw failure
    } finally {
      this.deps.onClosed()
    }
  }
}

function abandon(ownership: SandboxOwnership, sessionId: string): void {
  try {
    ownership.markAbandoned(sessionId)
  } catch {
    // The unmarked record still becomes an orphan when this process ends.
  }
}

export class SandboxRegistry {
  readonly ownership: SandboxOwnership
  private readonly drivers = new Map<SandboxDriverId, SandboxDriver>()
  private readonly limiter: Limiter
  private readonly platform: NodeJS.Platform
  private readonly isOwnerAlive: OwnerCheck
  private readonly onTeardownError: (err: SandboxTeardownError) => void
  /** Selections made by `select()`, so a hand-made object cannot leave the sandbox. */
  private readonly localSelections = new WeakSet<SandboxSelection>()
  private readonly sessions = new Set<ManagedSession>()
  private readonly opening = new Set<Promise<unknown>>()
  private readonly shutdown = new AbortController()

  constructor(opts: SandboxRegistryOptions) {
    this.ownership = opts.ownership ?? new SandboxOwnership()
    this.limiter = new Limiter(opts.maxConcurrent)
    this.platform = opts.platform ?? process.platform
    this.isOwnerAlive = opts.isOwnerAlive ?? isProcessOwnerAlive
    this.onTeardownError = opts.onTeardownError ?? (() => {})
    for (const [id, factory] of Object.entries(opts.drivers)) {
      const driver = factory({ ownership: this.ownership })
      if (driver.id !== id) throw new Error(`Driver '${driver.id}' is registered as '${id}'`)
      this.drivers.set(driver.id, driver)
    }
  }

  get driverIds(): SandboxDriverId[] {
    return [...this.drivers.keys()]
  }

  async probe(id: SandboxDriverId): Promise<SandboxReadiness> {
    const driver = this.drivers.get(id)
    if (!driver) return { available: false, detail: `The '${id}' backend is not registered.` }
    try {
      return await driver.probe()
    } catch (err) {
      return { available: false, detail: `Probe failed: ${toError(err).message}` }
    }
  }

  async probeAll(): Promise<{ driverId: SandboxDriverId; readiness: SandboxReadiness }[]> {
    return Promise.all(
      this.driverIds.map(async (driverId) => ({ driverId, readiness: await this.probe(driverId) }))
    )
  }

  async select(input: {
    config: Pick<ImplementationSandboxConfig, 'backend'>
    override?: SandboxBackend
  }): Promise<SandboxSelection> {
    const selection = await selectSandbox({
      ...input,
      platform: this.platform,
      probe: (id) => this.probe(id)
    })
    if (selection.ok && selection.driverId === 'local') this.localSelections.add(selection)
    return selection
  }

  /**
   * Waits for a free slot, records the owner, then opens the driver session. Aborting
   * leaves the queue at once. Once the driver has started, the promise settles only
   * after the half-open guest has been removed. The signal keeps guarding the session.
   */
  open(
    selection: SandboxSelection,
    spec: SandboxSpec,
    opts: OpenSandboxOptions = {}
  ): Promise<SandboxSession> {
    const pending = this.openSession(selection, spec, opts)
    const tracked = pending.catch(() => {}).finally(() => this.opening.delete(tracked))
    this.opening.add(tracked)
    return pending
  }

  /** Closes every session and refuses new ones. Throws if any teardown failed. */
  async closeAll(): Promise<void> {
    this.shutdown.abort(new Error('The sandbox registry is shutting down'))
    await Promise.all(this.opening)
    const results = await Promise.allSettled([...this.sessions].map((s) => s.close()))
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []))
    if (errors.length === 1) throw errors[0]
    if (errors.length > 1) throw new AggregateError(errors, 'Some sandboxes could not be removed')
  }

  /** Never throws for a single backend, so one broken driver cannot hide the others. */
  async reapOrphans(): Promise<ReapReport> {
    const report: ReapReport = { reaped: [], failures: [], unreadable: [] }
    for (const [driverId, driver] of this.drivers) {
      // Taken first, so a session that dies during the call keeps its record.
      const orphans = this.ownership.listOrphans(this.isOwnerAlive, driverId)
      try {
        report.reaped.push(...(await driver.reapOrphans(this.isOwnerAlive)))
        for (const orphan of orphans) this.ownership.release(orphan.sessionId)
      } catch (err) {
        // A backend that is not installed and owns nothing has nothing to report.
        if (orphans.length > 0 || err instanceof SandboxTeardownError) {
          report.failures.push({ driverId, error: toError(err) })
        }
      }
    }
    report.unreadable = this.ownership.list().unreadable
    return report
  }

  private async openSession(
    selection: SandboxSelection,
    spec: SandboxSpec,
    opts: OpenSandboxOptions
  ): Promise<SandboxSession> {
    const { driverId } = requireSandbox(selection)
    if (driverId === 'local' && !this.localSelections.has(selection)) {
      throw new SandboxUnavailableError(
        'Building on this machine was not selected.',
        'Select it with SandboxRegistry.select().'
      )
    }
    const driver = this.drivers.get(driverId)
    if (!driver) {
      throw new SandboxUnavailableError(
        `The '${driverId}' backend is not registered.`,
        'Run `smartflows doctor` for details.'
      )
    }
    validateSpec(spec, driverId)

    const signal = opts.signal
      ? AbortSignal.any([opts.signal, this.shutdown.signal])
      : this.shutdown.signal
    const releaseSlot = await this.limiter.acquire(signal)

    let inner: SandboxSession
    try {
      if (signal.aborted) throw abortError(signal)
      this.ownership.claim({ sessionId: spec.sessionId, runId: spec.runId, driverId })
      try {
        inner = await driver.open(spec)
      } catch (err) {
        this.settleFailedOpen(spec.sessionId, err)
        throw err
      }
    } catch (err) {
      releaseSlot()
      throw err
    }

    const session = new ManagedSession(
      inner,
      spec,
      {
        ownership: this.ownership,
        onClosed: () => {
          this.sessions.delete(session)
          releaseSlot()
        },
        onTeardownError: this.onTeardownError
      },
      opts.signal
    )
    this.sessions.add(session)
    if (signal.aborted) {
      await session.close()
      throw abortError(signal)
    }
    return session
  }

  private settleFailedOpen(sessionId: string, err: unknown): void {
    let leaked = err instanceof SandboxTeardownError
    try {
      leaked ||= (this.ownership.get(sessionId)?.resources.length ?? 0) > 0
    } catch {
      leaked = true
    }
    if (leaked) abandon(this.ownership, sessionId)
    else this.ownership.release(sessionId)
  }
}
