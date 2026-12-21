import type { GithubConfig } from '../schemas/config'
import type { DoctorAlert } from '../schemas/wireTypes'
import { recordBatch, type GithubStateStore } from './state'
import {
  candidatesFromComments,
  candidatesFromIssueEvents,
  classifyCandidates,
  newerThanCursor,
  type RawGithubComment,
  type RawGithubIssueEvent
} from './triggers'
import {
  GhTransportError,
  type GhResponse,
  type GhTransport,
  type PollerState,
  type RepoCoords
} from './types'

const MAX_PAGES_PER_POLL = 10
const INITIAL_BACKOFF_MS = 30_000
const MAX_BACKOFF_MS = 15 * 60_000

export interface PollerStatusSnapshot {
  state: PollerState
  lastPollAt?: string
  nextPollAt?: string
  backoffUntil?: string
  lastError?: string
}

export interface ProjectPollerOptions {
  projectId: string
  coords: RepoCoords
  transport: GhTransport
  store: GithubStateStore
  getConfig: () => GithubConfig
  onQueued: () => void
  onAlert: (alert: DoctorAlert) => void
  onClearAlert?: (alertId: string) => void
  clock?: () => number
  random?: () => number
  setTimeoutImpl?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeoutImpl?: (timer: ReturnType<typeof setTimeout>) => void
  /** Test-only hook invoked right before the atomic batch write. */
  beforeCommit?: () => void
}

function normalizeNextLinkPath(nextUrl: string): string {
  try {
    const u = new URL(nextUrl, 'https://api.github.com')
    return `${u.pathname}${u.search}`
  } catch {
    return nextUrl
  }
}

export class ProjectPoller {
  private readonly opts: ProjectPollerOptions
  private readonly clock: () => number
  private readonly random: () => number
  private readonly setTimeoutImpl: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>
  private readonly clearTimeoutImpl: (timer: ReturnType<typeof setTimeout>) => void

  private running = false
  private abortController: AbortController | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private inFlightTick: Promise<void> | null = null

  private currentState: PollerState = 'polling'
  private lastPollAt?: string
  private nextPollAt?: string
  private backoffUntil?: string
  private lastError?: string
  private consecutiveErrors = 0
  private serverPollIntervalSeconds = 0

  constructor(opts: ProjectPollerOptions) {
    this.opts = opts
    this.clock = opts.clock ?? (() => Date.now())
    this.random = opts.random ?? (() => Math.random())
    this.setTimeoutImpl = opts.setTimeoutImpl ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimeoutImpl = opts.clearTimeoutImpl ?? ((t) => clearTimeout(t))
  }

  status(): PollerStatusSnapshot {
    return {
      state: this.currentState,
      ...(this.lastPollAt ? { lastPollAt: this.lastPollAt } : {}),
      ...(this.nextPollAt ? { nextPollAt: this.nextPollAt } : {}),
      ...(this.backoffUntil ? { backoffUntil: this.backoffUntil } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {})
    }
  }

  start(): void {
    if (this.running) return
    this.running = true
    this.abortController = new AbortController()
    this.currentState = 'polling'
    this.scheduleNext(0)
  }

  retune(): void {
    if (!this.running) return
    if (this.inFlightTick) return
    this.clearTimer()
    this.scheduleNext(this.computeNextDelayMs())
  }

  async stop(): Promise<void> {
    this.running = false
    this.clearTimer()
    this.nextPollAt = undefined
    if (this.abortController && !this.abortController.signal.aborted) {
      this.abortController.abort()
    }
    if (this.inFlightTick) {
      await this.inFlightTick.catch(() => {})
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      this.clearTimeoutImpl(this.timer)
      this.timer = null
    }
  }

  private computeNextDelayMs(overrideDelayMs?: number): number {
    if (overrideDelayMs !== undefined && overrideDelayMs > 0) {
      return overrideDelayMs
    }
    const cfg = this.opts.getConfig()
    const baseSec = Math.max(30, cfg.pollIntervalSeconds, this.serverPollIntervalSeconds)
    const jitterFactor = 0.9 + this.random() * 0.2 // ±10%
    return Math.max(1000, Math.round(baseSec * 1000 * jitterFactor))
  }

  private scheduleNext(delayMs: number): void {
    if (!this.running) return
    this.clearTimer()
    this.nextPollAt = new Date(this.clock() + delayMs).toISOString()
    this.timer = this.setTimeoutImpl(() => {
      this.timer = null
      if (!this.running) return
      const signal = this.abortController?.signal
      this.inFlightTick = this.tickOnce(signal)
        .then((nextDelay) => {
          this.inFlightTick = null
          if (this.running) {
            this.scheduleNext(this.computeNextDelayMs(nextDelay))
          }
        })
        .catch(() => {
          this.inFlightTick = null
          if (this.running) {
            this.scheduleNext(this.computeNextDelayMs(this.nextErrorBackoffMs()))
          }
        })
    }, delayMs)
    if (typeof (this.timer as any)?.unref === 'function') {
      ;(this.timer as any).unref()
    }
  }

  private nextErrorBackoffMs(): number {
    const exp = Math.min(this.consecutiveErrors, 6)
    return Math.min(MAX_BACKOFF_MS, INITIAL_BACKOFF_MS * Math.pow(2, Math.max(0, exp - 1)))
  }

  private applyPollIntervalHeader(res: GhResponse): void {
    const raw = res.headers['x-poll-interval']
    if (raw) {
      const parsed = parseInt(raw, 10)
      if (Number.isFinite(parsed) && parsed > 0) {
        this.serverPollIntervalSeconds = parsed
      }
    }
  }

  private handleRateLimitOrError(res: GhResponse): number | null {
    this.applyPollIntervalHeader(res)
    const nowMs = this.clock()

    if (res.status === 401) {
      this.consecutiveErrors += 1
      const delayMs = this.nextErrorBackoffMs()
      this.currentState = 'auth-error'
      this.lastError = 'GitHub authentication failed (HTTP 401)'
      this.backoffUntil = new Date(nowMs + delayMs).toISOString()
      this.opts.onAlert({
        id: `github-auth-error-${this.opts.projectId}`,
        severity: 'critical',
        source: 'automation',
        title: `GitHub polling auth error (${this.opts.coords.fullName})`,
        detail: 'GitHub API returned 401 Unauthorized. Re-authenticate gh CLI.',
        remediation: 'gh auth login'
      })
      return delayMs
    }

    const remainingZero = res.headers['x-ratelimit-remaining'] === '0'
    if (res.status === 403 || res.status === 429 || remainingZero) {
      let delayMs = 60_000
      const retryAfterRaw = res.headers['retry-after']
      const resetRaw = res.headers['x-ratelimit-reset']
      if (retryAfterRaw) {
        const secs = parseInt(retryAfterRaw, 10)
        if (Number.isFinite(secs) && secs > 0) {
          delayMs = secs * 1000
        }
      } else if (resetRaw) {
        const resetEpochSec = parseInt(resetRaw, 10)
        if (Number.isFinite(resetEpochSec)) {
          delayMs = Math.max(5_000, resetEpochSec * 1000 - nowMs + 1000)
        }
      }
      this.currentState = 'backoff'
      this.lastError = `GitHub rate limit (HTTP ${res.status})`
      this.backoffUntil = new Date(nowMs + delayMs).toISOString()
      this.opts.onAlert({
        id: `github-backoff-${this.opts.projectId}`,
        severity: 'warning',
        source: 'automation',
        title: `GitHub poller backed off (${this.opts.coords.fullName})`,
        detail: `Rate limit encountered (HTTP ${res.status}); resuming at ${this.backoffUntil}.`
      })
      return delayMs
    }

    if (res.status >= 500 || (res.status >= 400 && res.status !== 304)) {
      this.consecutiveErrors += 1
      const delayMs = this.nextErrorBackoffMs()
      this.currentState = 'backoff'
      this.lastError = `GitHub API error (HTTP ${res.status})`
      this.backoffUntil = new Date(nowMs + delayMs).toISOString()
      return delayMs
    }

    return null
  }

  /**
   * Executes one single-flight polling tick across enabled endpoints.
   * Returns an optional override delay (ms) when backed off.
   */
  async tickOnce(signal?: AbortSignal): Promise<number | undefined> {
    if (signal?.aborted) return undefined
    const cfg = this.opts.getConfig()
    const nowMs = this.clock()
    const nowIso = new Date(nowMs).toISOString()
    let queuedAny = false

    try {
      // Ensure ghLogin is cached once (no mutation if already stored)
      const currentState = this.opts.store.read()
      if (!currentState.ghLogin) {
        const userRes = await this.opts.transport.api({ method: 'GET', path: '/user' }, signal)
        const errDelay = this.handleRateLimitOrError(userRes)
        if (errDelay !== null) return errDelay
        const login = (userRes.json as { login?: unknown } | null)?.login
        if (typeof login === 'string' && login.trim()) {
          await this.opts.store.update((s) => {
            s.ghLogin = login.trim()
          })
        }
      }

      const endpoints: Array<{
        key: 'issueEvents' | 'issueComments'
        enabled: boolean
        basePath: string
      }> = [
        {
          key: 'issueEvents',
          enabled: cfg.triggers.label !== null,
          basePath: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/events?per_page=100`
        },
        {
          key: 'issueComments',
          enabled: cfg.triggers.slashCommand !== null,
          basePath: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments?sort=created&direction=desc&per_page=100`
        }
      ]

      for (const ep of endpoints) {
        if (!ep.enabled) continue
        if (signal?.aborted) return undefined

        const snapshot = this.opts.store.read()
        const cursor = snapshot.endpoints[ep.key]

        // 1. Conditional GET page 1 (byte-identical URL every tick)
        const page1 = await this.opts.transport.api(
          {
            method: 'GET',
            path: ep.basePath,
            ...(cursor.etag ? { etag: cursor.etag } : {})
          },
          signal
        )

        if (page1.status === 304) {
          this.applyPollIntervalHeader(page1)
          continue
        }

        const errDelay = this.handleRateLimitOrError(page1)
        if (errDelay !== null) return errDelay

        if (!Array.isArray(page1.json)) {
          throw new GhTransportError('parse', `Expected array from ${ep.basePath}`)
        }

        const page1Items = page1.json as Array<{ id: number }>
        const newEtag = page1.etag ?? cursor.etag

        // 2. Cold start: seed cursor to max ID on page 1 and ingest nothing historical
        if (cursor.lastId === undefined) {
          const maxId = page1Items.reduce(
            (max, item) => (typeof item?.id === 'number' && item.id > max ? item.id : max),
            0
          )
          this.opts.beforeCommit?.()
          await this.opts.store.update((s) => {
            recordBatch(s, {
              endpoint: ep.key,
              classifications: [],
              ...(newEtag ? { newEtag } : {}),
              newLastId: maxId,
              seededAt: nowIso,
              nowIso
            })
          })
          continue
        }

        // 3. Paginate via Link rel="next" until id <= lastId, up to MAX_PAGES_PER_POLL
        const collected: Array<{ id: number }> = [...page1Items]
        let pagesFetched = 1
        let nextLink = page1.link?.next
        let reachedCursor = page1Items.some(
          (item) => typeof item?.id === 'number' && item.id <= cursor.lastId!
        )

        while (!reachedCursor && nextLink && pagesFetched < MAX_PAGES_PER_POLL) {
          if (signal?.aborted) return undefined
          const nextRes = await this.opts.transport.api(
            { method: 'GET', path: normalizeNextLinkPath(nextLink) },
            signal
          )
          const pageErrDelay = this.handleRateLimitOrError(nextRes)
          if (pageErrDelay !== null) return pageErrDelay
          if (!Array.isArray(nextRes.json)) {
            throw new GhTransportError('parse', `Expected array from paginated ${ep.key}`)
          }
          const items = nextRes.json as Array<{ id: number }>
          collected.push(...items)
          pagesFetched += 1
          if (items.length === 0 || items.some((it) => typeof it?.id === 'number' && it.id <= cursor.lastId!)) {
            reachedCursor = true
            break
          }
          nextLink = nextRes.link?.next
        }

        if (!reachedCursor && nextLink && pagesFetched >= MAX_PAGES_PER_POLL) {
          this.opts.onAlert({
            id: `github-poll-gap-${this.opts.projectId}-${ep.key}`,
            severity: 'warning',
            source: 'automation',
            title: `GitHub poll gap detected on ${ep.key} (${this.opts.coords.fullName})`,
            detail: `More than ${MAX_PAGES_PER_POLL} pages of new ${ep.key} arrived since cursor ${cursor.lastId} (gap=true). Re-apply labels or re-comment on any missed issues.`
          })
        }

        // 4. Filter newer than cursor -> build candidates -> classify
        const freshItems = newerThanCursor(
          collected.filter((it) => typeof it?.id === 'number'),
          cursor.lastId
        )
        const maxSeenId = freshItems.reduce((m, it) => (it.id > m ? it.id : m), cursor.lastId)

        const candidates =
          ep.key === 'issueEvents'
            ? candidatesFromIssueEvents(freshItems as RawGithubIssueEvent[], cfg)
            : candidatesFromComments(freshItems as RawGithubComment[], cfg)

        // Process oldest-to-newest so earlier triggers in a batch win dedupe deterministically
        candidates.sort((a, b) => a.sourceId - b.sourceId)

        const classifications = classifyCandidates(candidates, snapshot, cfg)

        // 5. One atomic write committing outcomes, queued issues, cursor, and ETag together
        this.opts.beforeCommit?.()
        await this.opts.store.update((s) => {
          recordBatch(s, {
            endpoint: ep.key,
            classifications,
            ...(newEtag ? { newEtag } : {}),
            newLastId: maxSeenId,
            nowIso
          })
        })

        if (classifications.some((c) => c.outcome === 'queued')) {
          queuedAny = true
        }
      }

      // Tick succeeded cleanly
      this.consecutiveErrors = 0
      this.currentState = 'polling'
      this.lastPollAt = nowIso
      this.lastError = undefined
      this.backoffUntil = undefined
      this.opts.onClearAlert?.(`github-auth-error-${this.opts.projectId}`)
      this.opts.onClearAlert?.(`github-backoff-${this.opts.projectId}`)

      // Re-kick intake worker if new items were queued OR existing queued items await cap/window expiry
      const hasPendingQueued =
        queuedAny ||
        Object.values(this.opts.store.read().issues).some((r) => r.stage === 'queued')
      if (hasPendingQueued) {
        this.opts.onQueued()
      }
      return undefined
    } catch (err) {
      if (err instanceof GhTransportError && err.kind === 'aborted') {
        return undefined
      }
      if (signal?.aborted) return undefined

      this.consecutiveErrors += 1
      const delayMs = this.nextErrorBackoffMs()
      this.lastError = err instanceof Error ? err.message : String(err)
      this.backoffUntil = new Date(nowMs + delayMs).toISOString()

      // Probe auth status when transport fails to distinguish auth-error vs transient backoff
      const auth = await this.opts.transport.authStatus().catch(() => null)
      if (auth && (!auth.installed || !auth.ok)) {
        this.currentState = 'auth-error'
        this.opts.onAlert({
          id: `github-auth-error-${this.opts.projectId}`,
          severity: 'critical',
          source: 'automation',
          title: `GitHub CLI auth error (${this.opts.coords.fullName})`,
          detail: auth.detail,
          remediation: 'gh auth login'
        })
      } else {
        this.currentState = 'backoff'
      }
      return delayMs
    }
  }
}
