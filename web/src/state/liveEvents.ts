import { useSyncExternalStore } from 'react'
import type { LiveEventWire, LiveRunSummaryWire } from '../../../src/schemas/wireTypes'
import { fetchLiveRuns, getSessionStatus } from '../api'

export const MAX_EVENTS_PER_RUN = 250
export const REFETCH_COALESCE_MS = 250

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
  getActiveProjectId: () => string
  getOpenTaskSlug: () => string | null
  onRefetchTasks: (projectId: string) => void
  onRefetchTaskDetail: (projectId: string, slug: string) => void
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

export function reduceLiveEvent(
  runs: Map<string, LiveRunSummaryWire>,
  ev: LiveEventWire
): Map<string, LiveRunSummaryWire> {
  if (ev.type === 'task-updated' || ev.type === 'implementation-updated') {
    return runs
  }

  const next = new Map(runs)
  if (ev.type === 'agent-run-started') {
    const existing = next.get(ev.agentRunId)
    next.set(ev.agentRunId, {
      agentRunId: ev.agentRunId,
      projectId: ev.projectId,
      taskSlug: ev.taskSlug,
      command: ev.command,
      agentId: ev.agentId,
      provider: ev.provider,
      model: ev.model,
      startedAt: ev.startedAt,
      status: 'running',
      recentEvents: existing?.recentEvents ?? []
    })
    return next
  }

  if (ev.type === 'agent-cli-event') {
    const existing = next.get(ev.agentRunId)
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
    const appended = [...base.recentEvents, ev.event]
    const recentEvents =
      appended.length > MAX_EVENTS_PER_RUN
        ? appended.slice(appended.length - MAX_EVENTS_PER_RUN)
        : appended
    next.set(ev.agentRunId, { ...base, recentEvents })
    return next
  }

  if (ev.type === 'agent-run-finished') {
    const existing = next.get(ev.agentRunId)
    const base: LiveRunSummaryWire = existing ?? {
      agentRunId: ev.agentRunId,
      projectId: ev.projectId,
      taskSlug: ev.taskSlug,
      command: 'completed',
      agentId: ev.agentId,
      provider: 'unknown',
      model: '',
      startedAt: new Date().toISOString(),
      status: ev.ok ? 'completed' : 'failed',
      recentEvents: []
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
    return next
  }

  return runs
}

export function mergeHydratedRuns(
  current: Map<string, LiveRunSummaryWire>,
  incoming: LiveRunSummaryWire[]
): Map<string, LiveRunSummaryWire> {
  const next = new Map(current)
  for (const run of incoming) {
    const prev = next.get(run.agentRunId)
    if (!prev) {
      next.set(run.agentRunId, {
        ...run,
        recentEvents: run.recentEvents.slice(-MAX_EVENTS_PER_RUN)
      })
    } else {
      // Preserve live events if local buffer is fresher, otherwise take server hydrated copy
      const recentEvents =
        prev.recentEvents.length >= run.recentEvents.length
          ? prev.recentEvents.slice(-MAX_EVENTS_PER_RUN)
          : run.recentEvents.slice(-MAX_EVENTS_PER_RUN)
      next.set(run.agentRunId, {
        ...prev,
        ...run,
        recentEvents
      })
    }
  }
  return next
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

  private refetchTimer: ReturnType<typeof setTimeout> | null = null
  private pendingRefetchTasks = false
  private pendingRefetchDetailSlug: string | null = null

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

  hydrateRuns(incoming: LiveRunSummaryWire[]): void {
    const merged = mergeHydratedRuns(this.snapshot.runs, incoming)
    this.updateSnapshot({ runs: merged })
  }

  async refreshRuns(projectId?: string): Promise<void> {
    try {
      const res = await this.fetchRunsFn(projectId)
      this.hydrateRuns(res.runs)
    } catch {
      /* ignore transient hydration failure */
    }
  }

  private scheduleCoalescedRefetch(projectId: string, taskSlug: string): void {
    const activeProject = this.callbacks?.getActiveProjectId()
    if (!activeProject || projectId !== activeProject) return

    this.pendingRefetchTasks = true
    const openSlug = this.callbacks?.getOpenTaskSlug()
    if (openSlug && openSlug === taskSlug) {
      this.pendingRefetchDetailSlug = openSlug
    }

    if (this.refetchTimer !== null) return
    this.refetchTimer = this.scheduler.setTimeout(() => {
      this.refetchTimer = null
      const curProject = this.callbacks?.getActiveProjectId()
      const shouldRefetchTasks = this.pendingRefetchTasks
      const slugToRefetch = this.pendingRefetchDetailSlug
      this.pendingRefetchTasks = false
      this.pendingRefetchDetailSlug = null

      if (curProject && shouldRefetchTasks) {
        this.callbacks?.onRefetchTasks(curProject)
      }
      if (curProject && slugToRefetch && this.callbacks?.getOpenTaskSlug() === slugToRefetch) {
        this.callbacks?.onRefetchTaskDetail(curProject, slugToRefetch)
      }
    }, REFETCH_COALESCE_MS)
  }

  handleEvent(ev: LiveEventWire): void {
    const unknownPlaceholder =
      ev.type === 'agent-cli-event' && !this.snapshot.runs.has(ev.agentRunId)

    const nextRuns = reduceLiveEvent(this.snapshot.runs, ev)
    if (nextRuns !== this.snapshot.runs) {
      this.updateSnapshot({ runs: nextRuns })
    }

    if (unknownPlaceholder) {
      void this.refreshRuns(ev.projectId)
    }

    if (ev.type === 'task-updated') {
      if (ev.badge === 'ERROR') {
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
      this.scheduleCoalescedRefetch(ev.projectId, ev.taskSlug)
    } else if (ev.type === 'agent-run-finished' || ev.type === 'implementation-updated') {
      this.scheduleCoalescedRefetch(ev.projectId, ev.taskSlug)
    }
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
    if (this.refetchTimer !== null) {
      this.scheduler.clearTimeout(this.refetchTimer)
      this.refetchTimer = null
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
      const wasErrored = this.hadErrorSinceConnected
      this.hadErrorSinceConnected = false
      this.reconnectDelayMs = 1000
      this.updateSnapshot({ status: 'connected' })

      if (wasErrored) {
        // Full rehydrate on reconnect
        const activeProj = this.callbacks?.getActiveProjectId()
        void this.refreshRuns()
        if (activeProj) {
          this.callbacks?.onRefetchTasks(activeProj)
          const openSlug = this.callbacks?.getOpenTaskSlug()
          if (openSlug) this.callbacks?.onRefetchTaskDetail(activeProj, openSlug)
        }
      }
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
