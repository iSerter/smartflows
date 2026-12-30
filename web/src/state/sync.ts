import type { Query, QueryClient, QueryFilters } from '@tanstack/react-query'
import type { LiveEventWire } from '../../../src/schemas/wireTypes'
import { liveEventsStore } from './liveEvents'
import { isSlowKey, queryClient, queryKeys } from './queries'

/** A burst of events within this time causes one refetch. */
export const REFETCH_COALESCE_MS = 250
export const RESYNC_INTERVAL_MS = 1000

/** What an event makes outdated. */
export function filtersForEvent(ev: LiveEventWire): QueryFilters[] {
  const task = (pid: string, slug: string): QueryFilters[] => [
    { queryKey: queryKeys.tasks(pid), exact: true },
    { queryKey: queryKeys.task(pid, slug) }
  ]
  const alerts = (pid: string): QueryFilters => ({ queryKey: queryKeys.alerts(pid), exact: true })

  switch (ev.type) {
    case 'agent-cli-event':
      return []
    case 'agent-run-started':
    case 'task-activity':
    case 'implementation-updated':
      return task(ev.projectId, ev.taskSlug)
    case 'task-updated':
      return ev.badge === 'ERROR'
        ? [...task(ev.projectId, ev.taskSlug), alerts(ev.projectId)]
        : task(ev.projectId, ev.taskSlug)
    case 'agent-run-finished':
      return [...task(ev.projectId, ev.taskSlug), alerts(ev.projectId)]
    case 'project-updated':
      return [{ queryKey: queryKeys.project(ev.projectId) }]
    case 'projects-updated':
      return [{ queryKey: queryKeys.projects, exact: true }]
  }
}

/**
 * The only place that decides what to load again.
 *
 * Each key has at most one request in flight and one that follows it. Cancelling on every
 * event could starve a slow request, and ignoring the event could keep an old answer.
 */
export class LiveSync {
  private readonly followUps = new Map<string, Promise<void>>()
  private readonly silences = new Map<string, Promise<void>>()
  private pending: QueryFilters[] = []
  private flushTimer: ReturnType<typeof setTimeout> | null = null
  private resyncTimer: ReturnType<typeof setTimeout> | null = null
  private lastResync = Number.NEGATIVE_INFINITY

  constructor(
    private readonly client: QueryClient,
    private readonly opts: { refreshRuns: () => Promise<void>; isHidden: () => boolean }
  ) {}

  handleEvent(ev: LiveEventWire): void {
    const filters = filtersForEvent(ev)
    if (filters.length === 0) return
    this.pending.push(...filters)
    this.flushTimer ??= setTimeout(() => {
      this.flushTimer = null
      const due = this.pending
      this.pending = []
      this.changed(due)
    }, REFETCH_COALESCE_MS)
  }

  /** Loads everything on screen again, at most once per second. */
  resync(): void {
    if (this.resyncTimer !== null) return
    const wait = this.lastResync + RESYNC_INTERVAL_MS - Date.now()
    if (wait > 0) {
      this.resyncTimer = setTimeout(() => {
        this.resyncTimer = null
        this.resync()
      }, wait)
      return
    }
    if (this.changed([{}])) {
      this.lastResync = Date.now()
      void this.opts.refreshRuns()
    }
  }

  /**
   * For the user's own actions. Also runs in a hidden tab, and resolves when an answer
   * has arrived that was asked for after this call.
   */
  async refetch(...filters: QueryFilters[]): Promise<void> {
    await Promise.all(this.matching(filters).map((query) => this.refetchQuery(query)))
  }

  refetchTask(pid: string, slug: string): Promise<void> {
    return this.refetch(
      { queryKey: queryKeys.tasks(pid), exact: true },
      { queryKey: queryKeys.task(pid, slug) }
    )
  }

  /**
   * Loads a task once before the page warns that an agent is silent, because output causes no
   * reload and the data may be stale. `silence` names one stretch without output.
   */
  checkSilence(pid: string, slug: string, silence: string): Promise<void> {
    const key = JSON.stringify([pid, slug, silence])
    let check = this.silences.get(key)
    if (!check) {
      // The query hands its data to the page on a timer, which has to run first.
      check = this.refetchTask(pid, slug).then(
        () => new Promise<void>((resolve) => setTimeout(resolve, 0))
      )
      this.silences.set(key, check)
    }
    return check
  }

  refetchProject(pid: string): Promise<void> {
    return this.refetch({ queryKey: queryKeys.project(pid) })
  }

  refetchProjects(): Promise<void> {
    return this.refetch({ queryKey: queryKeys.projects, exact: true })
  }

  dispose(): void {
    if (this.flushTimer !== null) clearTimeout(this.flushTimer)
    if (this.resyncTimer !== null) clearTimeout(this.resyncTimer)
    this.flushTimer = this.resyncTimer = null
    this.pending = []
    this.silences.clear()
  }

  /** Returns false in a hidden tab, which only marks its data and loads it when it is shown. */
  private changed(filters: QueryFilters[]): boolean {
    for (const query of this.matching(filters)) query.invalidate()
    if (this.opts.isHidden()) return false
    void this.refetch(...filters)
    return true
  }

  private matching(filters: QueryFilters[]): Query[] {
    const cache = this.client.getQueryCache()
    const found = new Set(filters.flatMap((filter) => cache.findAll(filter)))
    return [...found].filter((query) => !isSlowKey(query.queryKey))
  }

  private refetchQuery(query: Query): Promise<void> {
    const waiting = this.followUps.get(query.queryHash)
    if (waiting) return waiting
    if (query.state.fetchStatus === 'idle') return this.request(query)
    // The request in flight may have been answered before the change, so one more follows it.
    const next = this.request(query).then(() => {
      this.followUps.delete(query.queryHash)
      return this.request(query)
    })
    this.followUps.set(query.queryHash, next)
    return next
  }

  /** Joins the request in flight, if there is one. Never rejects: the query holds the error. */
  private request(query: Query): Promise<void> {
    return this.client.refetchQueries(
      { queryKey: query.queryKey, exact: true, type: 'active' },
      { cancelRefetch: false }
    )
  }
}

export const liveSync = new LiveSync(queryClient, {
  refreshRuns: () => liveEventsStore.refreshRuns(),
  isHidden: () => typeof document !== 'undefined' && document.visibilityState === 'hidden'
})
