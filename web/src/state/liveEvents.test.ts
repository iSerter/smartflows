import { describe, expect, it, vi } from 'vitest'
import {
  LiveEventsStore,
  MAX_EVENTS_PER_RUN,
  REFETCH_COALESCE_MS,
  selectRunsForView,
  type EventSourceLike
} from './liveEvents'

class FakeEventSource implements EventSourceLike {
  readyState = 1
  listeners = new Map<string, Array<(e: { data: string }) => void>>()
  onerror: (() => void) | null = null
  closed = false

  addEventListener(type: string, listener: (e: { data: string }) => void): void {
    const arr = this.listeners.get(type) ?? []
    arr.push(listener)
    this.listeners.set(type, arr)
  }

  emit(type: string, payload: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn({ data: JSON.stringify(payload) })
    }
  }

  close(): void {
    this.closed = true
    this.readyState = 2
  }
}

describe('LiveEventsStore', () => {
  it('reduces started/cli-event/finished, enforces 250-event cap, and batches notifies per rAF', () => {
    const rafQueue: Array<() => void> = []
    const store = new LiveEventsStore({
      scheduler: {
        requestAnimationFrame: (cb) => {
          rafQueue.push(cb)
          return rafQueue.length
        },
        cancelAnimationFrame: () => {},
        setTimeout: (cb, ms) => setTimeout(cb, ms),
        clearTimeout: (id) => clearTimeout(id)
      },
      fetchRunsFn: async () => ({ runs: [] })
    })

    const onNotify = vi.fn()
    store.subscribe(onNotify)

    store.handleEvent({
      type: 'agent-run-started',
      projectId: 'p1',
      agentRunId: 'run-1',
      taskSlug: '01-task',
      command: 'propose',
      agentId: 'claude-opus',
      provider: 'claude-code',
      model: 'opus',
      startedAt: '2026-01-01T00:00:00.000Z'
    })

    for (let i = 0; i < 300; i++) {
      store.handleEvent({
        type: 'agent-cli-event',
        projectId: 'p1',
        agentRunId: 'run-1',
        taskSlug: '01-task',
        agentId: 'claude-opus',
        event: { kind: 'thinking', seq: i }
      })
    }

    // Multiple events within a frame coalesce into 1 rAF notification
    expect(onNotify).toHaveBeenCalledTimes(0)
    expect(rafQueue).toHaveLength(1)
    rafQueue.shift()!()
    expect(onNotify).toHaveBeenCalledTimes(1)

    const run = store.getSnapshot().runs.get('run-1')!
    expect(run.recentEvents).toHaveLength(MAX_EVENTS_PER_RUN)
    expect(run.recentEvents[0]!.seq).toBe(50)
    expect(run.recentEvents[MAX_EVENTS_PER_RUN - 1]!.seq).toBe(299)

    store.handleEvent({
      type: 'agent-run-finished',
      projectId: 'p1',
      agentRunId: 'run-1',
      taskSlug: '01-task',
      agentId: 'claude-opus',
      ok: true,
      durationMs: 1234,
      tokensIn: 100,
      tokensOut: 50
    })
    expect(store.getSnapshot().runs.get('run-1')!.status).toBe('completed')
  })

  it('filters non-active projects, counts +N elsewhere, creates unknown-run placeholders, and coalesces refetches over 250ms', async () => {
    vi.useFakeTimers()
    try {
      const fetchRunsFn = vi.fn(async () => ({
        runs: [
          {
            agentRunId: 'unknown-1',
            projectId: 'p1',
            taskSlug: '01-t',
            command: 'master',
            agentId: 'claude-opus',
            provider: 'claude-code',
            model: 'opus',
            startedAt: '2026-01-01T00:00:01.000Z',
            status: 'running' as const,
            recentEvents: []
          }
        ]
      }))

      const store = new LiveEventsStore({ fetchRunsFn })
      const refetchTasks = vi.fn()
      const refetchDetail = vi.fn()
      const errorToast = vi.fn()

      store.setCallbacks({
        getActiveProjectId: () => 'p1',
        getOpenTaskSlug: () => '01-t',
        onRefetchTasks: refetchTasks,
        onRefetchTaskDetail: refetchDetail,
        onErrorToast: errorToast,
        onUnauthorized: vi.fn()
      })

      // Unknown run cli-event creates placeholder and triggers hydration
      store.handleEvent({
        type: 'agent-cli-event',
        projectId: 'p1',
        agentRunId: 'unknown-1',
        taskSlug: '01-t',
        agentId: 'claude-opus',
        event: { kind: 'thinking', text: 'hi' }
      })
      expect(store.getSnapshot().runs.get('unknown-1')).toBeTruthy()
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchRunsFn).toHaveBeenCalledWith('p1')
      expect(store.getSnapshot().runs.get('unknown-1')?.model).toBe('opus')

      // Run in another project is stored and counted as elsewhere
      store.handleEvent({
        type: 'agent-run-started',
        projectId: 'p2',
        agentRunId: 'other-run',
        taskSlug: '99-other',
        command: 'plan',
        agentId: 'agy-gemini',
        provider: 'antigravity',
        model: 'gemini',
        startedAt: '2026-01-01T00:00:02.000Z'
      })

      const view = selectRunsForView(store.getSnapshot().runsList, 'p1', false)
      expect(view.visibleRuns.every((r) => r.projectId === 'p1')).toBe(true)
      expect(view.activeElsewhereCount).toBe(1)

      // Burst of task-updated events in p1 & p2: p2 is ignored for refetch, p1 coalesces to 1 call
      store.handleEvent({ type: 'task-updated', projectId: 'p2', taskSlug: '99-other', badge: 'WORKBENCH_READY', reason: 'r' })
      store.handleEvent({ type: 'task-updated', projectId: 'p1', taskSlug: '01-t', badge: 'WORKBENCH_READY', reason: 'r1' })
      store.handleEvent({ type: 'task-updated', projectId: 'p1', taskSlug: '01-t', badge: 'ERROR', reason: 'boom' })

      expect(errorToast).toHaveBeenCalledWith('p1', '01-t', 'boom')
      expect(refetchTasks).toHaveBeenCalledTimes(0)

      vi.advanceTimersByTime(REFETCH_COALESCE_MS)
      expect(refetchTasks).toHaveBeenCalledTimes(1)
      expect(refetchDetail).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('probes auth on CLOSED stream and triggers onUnauthorized when unauthenticated', async () => {
    const fakeEs = new FakeEventSource()
    const onUnauthorized = vi.fn()
    const store = new LiveEventsStore({
      createEventSource: () => fakeEs,
      probeAuth: async () => false,
      fetchRunsFn: async () => ({ runs: [] })
    })
    store.setCallbacks({
      getActiveProjectId: () => 'p1',
      getOpenTaskSlug: () => null,
      onRefetchTasks: vi.fn(),
      onRefetchTaskDetail: vi.fn(),
      onErrorToast: vi.fn(),
      onUnauthorized
    })

    store.start()
    fakeEs.readyState = 2 // CLOSED
    fakeEs.onerror?.()
    await new Promise((r) => setTimeout(r, 10))
    expect(onUnauthorized).toHaveBeenCalledTimes(1)
  })

  it('binds implementation-updated and coalesces its refetches', () => {
    vi.useFakeTimers()
    try {
      const fakeEs = new FakeEventSource()
      const store = new LiveEventsStore({
        createEventSource: () => fakeEs,
        fetchRunsFn: async () => ({ runs: [] })
      })
      const refetchTasks = vi.fn()
      const refetchDetail = vi.fn()
      store.setCallbacks({
        getActiveProjectId: () => 'p1',
        getOpenTaskSlug: () => '01-t',
        onRefetchTasks: refetchTasks,
        onRefetchTaskDetail: refetchDetail,
        onErrorToast: vi.fn(),
        onUnauthorized: vi.fn()
      })
      store.start()
      const runsBefore = store.getSnapshot().runs

      for (const scopeId of ['T01', 'T02', 'W0']) {
        fakeEs.emit('implementation-updated', {
          type: 'implementation-updated',
          projectId: 'p1',
          taskSlug: '01-t',
          reason: 'build',
          scopeId
        })
      }
      expect(refetchTasks).not.toHaveBeenCalled()
      vi.advanceTimersByTime(REFETCH_COALESCE_MS)
      expect(refetchTasks).toHaveBeenCalledTimes(1)
      expect(refetchDetail).toHaveBeenCalledExactlyOnceWith('p1', '01-t')
      expect(store.getSnapshot().runs).toBe(runsBefore)
      store.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
