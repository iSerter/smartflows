import { useSyncExternalStore } from 'react'
import type { LiveEventWire, LiveRunSummaryWire } from '../../../src/schemas/wireTypes'
import { fetchLiveRuns, getSessionStatus } from '../api'

export const MAX_EVENTS_PER_RUN = 250
/** Of the finished runs. Running ones are always kept. */
export const MAX_FINISHED_RUNS = 200

export type SseConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting'

export interface LiveEventsSnapshot {
  status: SseConnectionStatus
  runs: Map<string, LiveRunSummaryWire>
  /** Ordered newest-first snapshot list for React rendering */
  runsList: LiveRunSummaryWire[]
  lastErrorEvent: {
    projectId: string
    taskSlug: string
    reason: string
    at: number
  } | null
}

export interface LiveEventsCallbacks {
  /** Every event except the output of agents. */
  onEvent: (ev: LiveEventWire) => void
  /** Also for the first connection. Events may have been missed before it. */
  onConnected: () => void
  onErrorToast: (projectId: string, taskSlug: string, reason: string) => void
  onUnauthorized: () => void
}

export interface LiveEventsScheduler {
  requestAnimationFrame: (cb: () => void) => number
  cancelAnimationFrame: (id: number) => void
  setTimeout: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout: (id: ReturnType<typeof setTimeout>) => void
}

const defaultScheduler: LiveEventsScheduler = {
  requestAnimationFrame: (cb) =>
    typeof window !== 'undefined' && window.requestAnimationFrame
      ? window.requestAnimationFrame(cb)
      : (setTimeout(cb, 16) as unknown as number),
  cancelAnimationFrame: (id) => {
    if (typeof window !== 'undefined' && window.cancelAnimationFrame) {
      window.cancelAnimationFrame(id)
    } else {
      clearTimeout(id as unknown as ReturnType<typeof setTimeout>)
    }
  },
  setTimeout: (cb, ms) => setTimeout(cb, ms),
  clearTimeout: (id) => clearTimeout(id)
}

/** Drops the oldest finished runs. Never drops a running one. */
function trimRuns(runs: Map<string, LiveRunSummaryWire>): Map<string, LiveRunSummaryWire> {
  const finished = [...runs.values()].filter((r) => r.status !== 'running')
  if (finished.length <= MAX_FINISHED_RUNS) return runs
  const endOf = (r: LiveRunSummaryWire): string => r.finishedAt ?? r.startedAt
  finished.sort((a, b) => endOf(b).localeCompare(endOf(a)))
  for (const run of finished.slice(MAX_FINISHED_RUNS)) runs.delete(run.agentRunId)
  return runs
}

export function reduceLiveEvent(
  runs: Map<string, LiveRunSummaryWire>,
  ev: LiveEventWire
): Map<string, LiveRunSummaryWire> {
  if (
    ev.type !== 'agent-run-started' &&
    ev.type !== 'agent-cli-event' &&
    ev.type !== 'agent-run-finished'
  ) {
    return runs
  }

  const next = new Map(runs)
  const existing = next.get(ev.agentRunId)
  if (ev.type === 'agent-run-started') {
    next.set(ev.agentRunId, {
      status: 'running',
      recentEvents: [],
      // A run that has already finished stays finished.
      ...existing,
      agentRunId: ev.agentRunId,
      projectId: ev.projectId,
      taskSlug: ev.taskSlug,
      command: ev.command,
      agentId: ev.agentId,
      provider: ev.provider,
      model: ev.model,
      startedAt: ev.startedAt
    })
    return next
  }

  // An event of a run whose start this page has not seen. The runs list fills in the rest.
  const base: LiveRunSummaryWire = existing ?? {
    agentRunId: ev.agentRunId,
    projectId: ev.projectId,
    taskSlug: ev.taskSlug,
    command: 'running',
    agentId: ev.agentId,
    provider: 'unknown',
    model: 'hydrating…',
    startedAt: new Date().toISOString(),
    status: 'running',
    recentEvents: []
  }

  if (ev.type === 'agent-cli-event') {
    next.set(ev.agentRunId, {
      ...base,
      recentEvents: [...base.recentEvents, ev.event].slice(-MAX_EVENTS_PER_RUN)
    })
    return next
  }

  next.set(ev.agentRunId, {
    ...base,
    status: ev.ok ? 'completed' : 'failed',
    finishedAt: new Date().toISOString(),
    durationMs: ev.durationMs,
    tokensIn: ev.tokensIn,
    tokensOut: ev.tokensOut,
    errorMessage: ev.errorMessage
  })
  return trimRuns(next)
}

/**
 * Takes over what `/api/runs` says. `knownBefore` holds the runs that were running here before
 * a request for *all* runs began. The server would list them, so a missing one has ended.
 */
export function mergeHydratedRuns(
  current: Map<string, LiveRunSummaryWire>,
  incoming: LiveRunSummaryWire[],
  knownBefore: ReadonlySet<string> = new Set()
): Map<string, LiveRunSummaryWire> {
  const next = new Map(current)
  for (const run of incoming) {
    const prev = next.get(run.agentRunId)
    // Whichever copy holds more output is the newer one.
    const longer =
      prev && prev.recentEvents.length >= run.recentEvents.length ? prev : run
    const merged = { ...run, recentEvents: longer.recentEvents.slice(-MAX_EVENTS_PER_RUN) }
    if (prev && prev.status !== 'running' && run.status === 'running') {
      // The answer is older than the end of the run. It only adds missing details.
      merged.status = prev.status
      merged.finishedAt = prev.finishedAt
      merged.durationMs = prev.durationMs
      merged.tokensIn = prev.tokensIn
      merged.tokensOut = prev.tokensOut
      merged.errorMessage = prev.errorMessage
    }
    next.set(run.agentRunId, merged)
  }

  const listed = new Set(incoming.map((r) => r.agentRunId))
  for (const id of knownBefore) {
    const run = next.get(id)
    if (run?.status === 'running' && !listed.has(id)) {
      next.set(id, {
        ...run,
        status: 'failed',
        finishedAt: new Date().toISOString(),
        errorMessage: 'Interrupted'
      })
    }
  }
  return trimRuns(next)
}

export function selectRunsForView(
  runsList: LiveRunSummaryWire[],
  activeProjectId: string,
  showAllRepos: boolean
): { visibleRuns: LiveRunSummaryWire[]; activeElsewhereCount: number; activeHereCount: number } {
  let activeElsewhereCount = 0
  let activeHereCount = 0
  for (const r of runsList) {
    if (r.status === 'running') {
      if (r.projectId === activeProjectId) activeHereCount++
      else activeElsewhereCount++
    }
  }
  const visibleRuns = showAllRepos
    ? runsList
    : runsList.filter((r) => r.projectId === activeProjectId)
  return { visibleRuns, activeElsewhereCount, activeHereCount }
}

function sortRunsNewestFirst(runs: Map<string, LiveRunSummaryWire>): LiveRunSummaryWire[] {
  return [...runs.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
}

export interface EventSourceLike {
  readonly readyState: number
  addEventListener: (type: string, listener: (e: { data: string }) => void) => void
  onerror: (() => void) | null
  close: () => void
}

export class LiveEventsStore {
  private snapshot: LiveEventsSnapshot = {
    status: 'disconnected',
    runs: new Map(),
    runsList: [],
    lastErrorEvent: null
  }
  private listeners = new Set<() => void>()
  private rafPending = false
  private rafId: number | null = null

  private es: EventSourceLike | null = null
  private hadErrorSinceConnected = false
  private reconnectDelayMs = 1000
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null
  private disposed = false

  private callbacks: LiveEventsCallbacks | null = null
  private readonly scheduler: LiveEventsScheduler
  private readonly createEventSource: (url: string) => EventSourceLike
  private readonly probeAuth: () => Promise<boolean>
  private readonly fetchRunsFn: (projectId?: string) => Promise<{ runs: LiveRunSummaryWire[] }>

  constructor(opts?: {
    scheduler?: LiveEventsScheduler
    createEventSource?: (url: string) => EventSourceLike
    probeAuth?: () => Promise<boolean>
    fetchRunsFn?: (projectId?: string) => Promise<{ runs: LiveRunSummaryWire[] }>
  }) {
    this.scheduler = opts?.scheduler ?? defaultScheduler
    this.createEventSource =
      opts?.createEventSource ?? ((url) => new EventSource(url) as unknown as EventSourceLike)
    this.probeAuth =
      opts?.probeAuth ??
      (async () => {
        const s = await getSessionStatus().catch(() => ({ authenticated: false }))
        return Boolean(s.authenticated)
      })
    this.fetchRunsFn = opts?.fetchRunsFn ?? ((pid) => fetchLiveRuns(pid))
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): LiveEventsSnapshot => this.snapshot

  setCallbacks(callbacks: LiveEventsCallbacks | null): void {
    this.callbacks = callbacks
  }

  private scheduleNotify(): void {
    if (this.rafPending) return
    this.rafPending = true
    this.rafId = this.scheduler.requestAnimationFrame(() => {
      this.rafPending = false
      this.rafId = null
      for (const l of this.listeners) l()
    })
  }

  private updateSnapshot(partial: Partial<LiveEventsSnapshot>): void {
    const runs = partial.runs ?? this.snapshot.runs
    this.snapshot = {
      ...this.snapshot,
      ...partial,
      runs,
      runsList: partial.runs ? sortRunsNewestFirst(runs) : this.snapshot.runsList
    }
    this.scheduleNotify()
  }

  /** Loads the runs of one repository, or of all of them. */
  async refreshRuns(projectId?: string): Promise<void> {
    const running = this.snapshot.runsList.filter((r) => r.status === 'running')
    const knownBefore = new Set(projectId ? [] : running.map((r) => r.agentRunId))
    try {
      const res = await this.fetchRunsFn(projectId)
      this.updateSnapshot({ runs: mergeHydratedRuns(this.snapshot.runs, res.runs, knownBefore) })
    } catch {
      /* The next connection or focus tries again. */
    }
  }

  handleEvent(ev: LiveEventWire): void {
    const isUnknownRun =
      (ev.type === 'agent-cli-event' || ev.type === 'agent-run-finished') &&
      !this.snapshot.runs.has(ev.agentRunId)

    const nextRuns = reduceLiveEvent(this.snapshot.runs, ev)
    if (nextRuns !== this.snapshot.runs) this.updateSnapshot({ runs: nextRuns })
    if (isUnknownRun) void this.refreshRuns(ev.projectId)

    if (ev.type === 'task-updated' && ev.badge === 'ERROR') {
      this.updateSnapshot({
        lastErrorEvent: {
          projectId: ev.projectId,
          taskSlug: ev.taskSlug,
          reason: ev.reason,
          at: Date.now()
        }
      })
      this.callbacks?.onErrorToast(ev.projectId, ev.taskSlug, ev.reason)
    }
    if (ev.type !== 'agent-cli-event') this.callbacks?.onEvent(ev)
  }

  start(): void {
    if (this.es) return
    this.disposed = false
    this.connect()
  }

  stop(): void {
    this.disposed = true
    if (this.reconnectTimer !== null) {
      this.scheduler.clearTimeout(this.reconnectTimer)
      this.reconnectTimer = null
    }
    if (this.rafId !== null) {
      this.scheduler.cancelAnimationFrame(this.rafId)
      this.rafId = null
      this.rafPending = false
    }
    if (this.es) {
      this.es.close()
      this.es = null
    }
    this.updateSnapshot({ status: 'disconnected' })
  }

  private connect(): void {
    if (this.disposed) return
    this.updateSnapshot({
      status: this.hadErrorSinceConnected ? 'reconnecting' : 'connecting'
    })

    const es = this.createEventSource('/api/events')
    this.es = es

    es.addEventListener('connected', () => {
      this.hadErrorSinceConnected = false
      this.reconnectDelayMs = 1000
      this.updateSnapshot({ status: 'connected' })
      this.callbacks?.onConnected()
    })

    const bind = (type: LiveEventWire['type']) => {
      es.addEventListener(type, (e) => {
        try {
          const parsed = JSON.parse(e.data) as LiveEventWire
          this.handleEvent(parsed)
        } catch {
          /* ignore malformed SSE frame */
        }
      })
    }

    bind('agent-run-started')
    bind('agent-cli-event')
    bind('agent-run-finished')
    bind('task-updated')
    bind('implementation-updated')
    bind('task-activity')
    bind('project-updated')
    bind('projects-updated')

    es.onerror = () => {
      this.hadErrorSinceConnected = true
      this.updateSnapshot({ status: 'reconnecting' })

      const CLOSED = typeof EventSource !== 'undefined' ? EventSource.CLOSED : 2
      if (es.readyState === CLOSED) {
        es.close()
        if (this.es === es) {
          this.es = null
        }
        void this.handleClosedStream()
      }
    }
  }

  private async handleClosedStream(): Promise<void> {
    if (this.disposed) return
    const authed = await this.probeAuth()
    if (this.disposed) return
    if (!authed) {
      this.updateSnapshot({ status: 'disconnected' })
      this.callbacks?.onUnauthorized()
      return
    }
    const delay = this.reconnectDelayMs
    this.reconnectDelayMs = Math.min(30_000, this.reconnectDelayMs * 2)
    this.reconnectTimer = this.scheduler.setTimeout(() => {
      this.reconnectTimer = null
      this.connect()
    }, delay)
  }
}

export const liveEventsStore = new LiveEventsStore()

export function useLiveEvents(): LiveEventsSnapshot {
  return useSyncExternalStore(
    liveEventsStore.subscribe,
    liveEventsStore.getSnapshot,
    liveEventsStore.getSnapshot
  )
}
