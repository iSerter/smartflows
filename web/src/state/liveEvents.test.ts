import { describe, expect, it, vi } from 'vitest'
import type { LiveEventWire, LiveRunSummaryWire } from '../../../src/schemas/wireTypes'
import {
  LiveEventsStore,
  MAX_EVENTS_PER_RUN,
  MAX_FINISHED_RUNS,
  mergeHydratedRuns,
  reduceLiveEvent,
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

function fakeCallbacks() {
  return {
    onEvent: vi.fn<(ev: LiveEventWire) => void>(),
    onConnected: vi.fn(),
    onErrorToast: vi.fn(),
    onUnauthorized: vi.fn()
  }
}

function run(id: string, patch: Partial<LiveRunSummaryWire> = {}): LiveRunSummaryWire {
  return {
    agentRunId: id,
    projectId: 'p1',
    taskSlug: '01-t',
    command: 'master',
    agentId: 'claude-opus',
    provider: 'claude-code',
    model: 'opus',
    startedAt: '2026-01-01T00:00:01.000Z',
    status: 'running',
    recentEvents: [],
    ...patch
  }
}

const started = (agentRunId: string, projectId: string): LiveEventWire => ({
  type: 'agent-run-started',
  projectId,
  agentRunId,
  taskSlug: '01-t',
  command: 'plan',
  agentId: 'claude-opus',
  provider: 'claude-code',
  model: 'opus',
  startedAt: '2026-01-01T00:00:02.000Z'
})

const finished = (agentRunId: string): LiveEventWire => ({
  type: 'agent-run-finished',
  projectId: 'p1',
  agentRunId,
  taskSlug: '01-t',
  agentId: 'claude-opus',
  ok: true,
  durationMs: 5
})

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

  it('counts runs elsewhere, loads the details of unknown runs, and reports errors', async () => {
    const fetchRunsFn = vi.fn(async () => ({ runs: [run('unknown-1', { model: 'opus' })] }))
    const store = new LiveEventsStore({ fetchRunsFn })
    const callbacks = fakeCallbacks()
    store.setCallbacks(callbacks)

    store.handleEvent({
      type: 'agent-cli-event',
      projectId: 'p1',
      agentRunId: 'unknown-1',
      taskSlug: '01-t',
      agentId: 'claude-opus',
      event: { kind: 'thinking', text: 'hi' }
    })
    expect(store.getSnapshot().runs.get('unknown-1')).toBeTruthy()
    await vi.waitFor(() =>
      expect(store.getSnapshot().runs.get('unknown-1')?.model).toBe('opus')
    )
    expect(fetchRunsFn).toHaveBeenCalledWith('p1')
    expect(callbacks.onEvent).not.toHaveBeenCalled()

    store.handleEvent(started('other-run', 'p2'))
    const view = selectRunsForView(store.getSnapshot().runsList, 'p1', false)
    expect(view.visibleRuns.every((r) => r.projectId === 'p1')).toBe(true)
    expect(view.activeElsewhereCount).toBe(1)

    store.handleEvent({ type: 'task-updated', projectId: 'p1', taskSlug: '01-t', badge: 'ERROR', reason: 'boom' })
    expect(callbacks.onErrorToast).toHaveBeenCalledExactlyOnceWith('p1', '01-t', 'boom')
    expect(callbacks.onEvent).toHaveBeenCalledTimes(2)
  })

  it('probes auth on CLOSED stream and triggers onUnauthorized when unauthenticated', async () => {
    const fakeEs = new FakeEventSource()
    const store = new LiveEventsStore({
      createEventSource: () => fakeEs,
      probeAuth: async () => false,
      fetchRunsFn: async () => ({ runs: [] })
    })
    const callbacks = fakeCallbacks()
    store.setCallbacks(callbacks)
    store.start()
    fakeEs.readyState = 2 // CLOSED
    fakeEs.onerror?.()
    await vi.waitFor(() => expect(callbacks.onUnauthorized).toHaveBeenCalledTimes(1))
  })

  it('passes on every kind of change and every connection without touching the runs', () => {
    const fakeEs = new FakeEventSource()
    const store = new LiveEventsStore({
      createEventSource: () => fakeEs,
      fetchRunsFn: async () => ({ runs: [] })
    })
    const callbacks = fakeCallbacks()
    store.setCallbacks(callbacks)
    store.start()
    const runsBefore = store.getSnapshot().runs

    fakeEs.emit('connected', {})
    fakeEs.emit('connected', {})
    expect(callbacks.onConnected).toHaveBeenCalledTimes(2)

    const events: LiveEventWire[] = [
      { type: 'implementation-updated', projectId: 'p1', taskSlug: '01-t', reason: 'build', scopeId: 'T01' },
      { type: 'task-activity', projectId: 'p1', taskSlug: '01-t', reason: 'note' },
      { type: 'project-updated', projectId: 'p1' },
      { type: 'projects-updated', projectId: 'p1' }
    ]
    for (const ev of events) fakeEs.emit(ev.type, ev)
    expect(callbacks.onEvent.mock.calls.map(([ev]) => ev)).toEqual(events)
    expect(store.getSnapshot().runs).toBe(runsBefore)
    store.stop()
  })
})

describe('runs', () => {
  it('never runs again once it has finished', () => {
    let runs = reduceLiveEvent(new Map(), finished('r1'))
    runs = reduceLiveEvent(runs, started('r1', 'p1'))
    expect(runs.get('r1')).toMatchObject({ status: 'completed', durationMs: 5, provider: 'claude-code' })

    // A late answer only adds what is missing.
    runs = reduceLiveEvent(new Map(), finished('r1'))
    runs = mergeHydratedRuns(runs, [run('r1', { model: 'opus' })], new Set(['r1']))
    expect(runs.get('r1')).toMatchObject({ status: 'completed', durationMs: 5, model: 'opus' })
  })

  it('marks a run as interrupted only if it was known before a request for all runs', async () => {
    let answer!: (v: { runs: LiveRunSummaryWire[] }) => void
    const store = new LiveEventsStore({
      fetchRunsFn: () => new Promise((resolve) => (answer = resolve))
    })
    store.handleEvent(started('old', 'p1'))
    const refresh = store.refreshRuns()
    store.handleEvent(started('new', 'p1'))
    answer({ runs: [] })
    await refresh
    expect(store.getSnapshot().runs.get('old')).toMatchObject({
      status: 'failed',
      errorMessage: 'Interrupted'
    })
    expect(store.getSnapshot().runs.get('new')!.status).toBe('running')

    // The list of one repository says nothing about the others.
    const partial = store.refreshRuns('p2')
    answer({ runs: [] })
    await partial
    expect(store.getSnapshot().runs.get('new')!.status).toBe('running')
  })

  it('keeps every running run and the latest finished ones', () => {
    const many = Array.from({ length: MAX_FINISHED_RUNS + 5 }, (_, i) =>
      run(`done-${i}`, {
        status: 'completed',
        finishedAt: new Date(Date.UTC(2026, 0, 2, 0, 0, i)).toISOString()
      })
    )
    const running = Array.from({ length: MAX_FINISHED_RUNS + 5 }, (_, i) => run(`busy-${i}`))
    const runs = mergeHydratedRuns(new Map(), [...running, ...many])
    expect(running.every((r) => runs.has(r.agentRunId))).toBe(true)
    expect(runs.size).toBe(running.length + MAX_FINISHED_RUNS)
    expect(runs.has('done-4')).toBe(false)
    expect(runs.has('done-5')).toBe(true)
  })
})
