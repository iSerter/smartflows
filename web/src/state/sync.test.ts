import { QueryObserver, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveEventWire } from '../../../src/schemas/wireTypes'
import { createQueryClient, queryKeys } from './queries'
import { LiveSync, REFETCH_COALESCE_MS, RESYNC_INTERVAL_MS } from './sync'

let client: QueryClient
let sync: LiveSync
let hidden: boolean
let refreshRuns: ReturnType<typeof vi.fn<() => Promise<void>>>

beforeEach(() => {
  vi.useFakeTimers()
  hidden = false
  refreshRuns = vi.fn(async () => {})
  client = createQueryClient()
  sync = new LiveSync(client, { refreshRuns, isHidden: () => hidden })
})
afterEach(() => {
  sync.dispose()
  client.clear()
  vi.useRealTimers()
})

/** Something on screen. Its requests wait until the test answers them. */
function show(queryKey: QueryKey) {
  const answers: Array<(value: string) => void> = []
  const observer = new QueryObserver<string>(client, {
    queryKey,
    queryFn: () => new Promise((resolve) => answers.push(resolve))
  })
  const hide = observer.subscribe(() => {})
  return {
    hide,
    get requests() {
      return answers.length
    },
    data: () => observer.getCurrentResult().data,
    async answer(value: string) {
      answers.at(-1)!(value)
      await vi.advanceTimersByTimeAsync(0)
    }
  }
}

const tick = () => vi.advanceTimersByTimeAsync(REFETCH_COALESCE_MS)
const activity = (taskSlug = 'a'): LiveEventWire => ({
  type: 'task-activity',
  projectId: 'p1',
  taskSlug,
  reason: 'test'
})

describe('events', () => {
  const keys = {
    projects: queryKeys.projects,
    tasks: queryKeys.tasks('p1'),
    config: queryKeys.config('p1'),
    alerts: queryKeys.alerts('p1'),
    github: queryKeys.github('p1'),
    doctor: queryKeys.doctor('p1'),
    preview: queryKeys.preview('p1', { slug: 'a', action: 'plan' }),
    task: queryKeys.task('p1', 'a'),
    implementation: queryKeys.implementation('p1', 'a'),
    diff: queryKeys.diff('p1', 'a', 'T01'),
    otherTask: queryKeys.task('p1', 'b'),
    otherRepo: queryKeys.tasks('p2')
  }
  const TASK = ['tasks', 'task', 'implementation', 'diff']
  const about = { projectId: 'p1', taskSlug: 'a' }
  const run = { ...about, agentRunId: 'r', agentId: 'x' }

  it.each<[string, LiveEventWire, string[]]>([
    ['agent output', { type: 'agent-cli-event', ...run, event: { kind: 'thinking' } }, []],
    ['a started run', { type: 'agent-run-started', ...run, command: 'plan', provider: 'x', model: 'x', startedAt: '' }, TASK],
    ['a finished run', { type: 'agent-run-finished', ...run, ok: true, durationMs: 1 }, [...TASK, 'alerts']],
    ['a new badge', { type: 'task-updated', ...about, badge: 'WORKBENCH_READY', reason: '' }, TASK],
    ['a failure', { type: 'task-updated', ...about, badge: 'ERROR', reason: '' }, [...TASK, 'alerts']],
    ['activity', activity(), TASK],
    ['a build', { type: 'implementation-updated', ...about, reason: 'build' }, TASK],
    ['a changed repository', { type: 'project-updated', projectId: 'p1' }, [...TASK, 'config', 'alerts', 'github', 'otherTask']],
    ['a changed repository list', { type: 'projects-updated', projectId: 'p1' }, ['projects']]
  ])('%s refetches exactly what it can have changed', async (_, ev, expected) => {
    const views = Object.entries(keys).map(([name, key]) => ({ name, view: show(key) }))
    for (const { view } of views) await view.answer('old')
    sync.handleEvent(ev)
    await tick()
    const refetched = views.filter(({ view }) => view.requests === 2).map(({ name }) => name)
    expect(refetched.sort()).toEqual([...expected].sort())
  })

  it('causes one refetch for a burst', async () => {
    const tasks = show(keys.tasks)
    await tasks.answer('old')
    for (let i = 0; i < 20; i++) sync.handleEvent(activity(`t${i}`))
    expect(tasks.requests).toBe(1)
    await tick()
    expect(tasks.requests).toBe(2)
  })
})

describe('requests', () => {
  it('neither cancels nor repeats a slow one, and always follows the last event', async () => {
    const tasks = show(queryKeys.tasks('p1'))
    for (let i = 0; i < 10; i++) {
      sync.handleEvent(activity())
      await tick()
    }
    expect(tasks.requests).toBe(1)
    await tasks.answer('from before the events')
    expect(tasks.data()).toBe('from before the events')
    expect(tasks.requests).toBe(2)

    // An event during the follow-up needs one more.
    sync.handleEvent(activity())
    await tick()
    await tasks.answer('newer')
    expect(tasks.requests).toBe(3)
    await tasks.answer('newest')
    expect(tasks.data()).toBe('newest')
    expect(tasks.requests).toBe(3)
  })

  it('resolves a refetch for the user only with an answer asked for after it', async () => {
    const task = show(queryKeys.task('p1', 'a'))
    let done = false
    void sync.refetchTask('p1', 'a').then(() => (done = true))
    await task.answer('old')
    expect(done).toBe(false)
    await task.answer('new')
    expect(done).toBe(true)
  })

  it('does not follow up for a view that is gone', async () => {
    const task = show(queryKeys.task('p1', 'a'))
    const done = sync.refetchTask('p1', 'a')
    task.hide()
    await task.answer('late')
    await done
    expect(task.requests).toBe(1)
  })
})

describe('resync', () => {
  it('loads everything on screen, except the slow requests, and the runs', async () => {
    const tasks = show(queryKeys.tasks('p1'))
    const doctor = show(queryKeys.doctor('p1'))
    await tasks.answer('old')
    await doctor.answer('old')
    sync.resync()
    expect([tasks.requests, doctor.requests, refreshRuns.mock.calls.length]).toEqual([2, 1, 1])
  })

  it('runs once per second, and a skipped call at the end of it', async () => {
    for (let i = 0; i < 5; i++) sync.resync()
    expect(refreshRuns).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(RESYNC_INTERVAL_MS)
    expect(refreshRuns).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(5 * RESYNC_INTERVAL_MS)
    expect(refreshRuns).toHaveBeenCalledTimes(2)
  })
})

it('only marks its data in a hidden tab, until it is shown or the user acts', async () => {
  const tasks = show(queryKeys.tasks('p1'))
  await tasks.answer('old')
  hidden = true
  sync.handleEvent(activity())
  await tick()
  sync.resync()
  expect(tasks.requests).toBe(1)
  expect(refreshRuns).not.toHaveBeenCalled()
  expect(client.getQueryState(queryKeys.tasks('p1'))!.isInvalidated).toBe(true)

  void sync.refetchTask('p1', 'a')
  expect(tasks.requests).toBe(2)
  await tasks.answer('mine')

  hidden = false
  sync.resync()
  expect(tasks.requests).toBe(3)
})

describe('a silent agent', () => {
  it('loads the task once for each silence, and waits for the answer', async () => {
    const task = show(queryKeys.task('p1', 'a'))
    await task.answer('old')

    let done = 0
    void sync.checkSilence('p1', 'a', 'T01 run-1').then(() => done++)
    void sync.checkSilence('p1', 'a', 'T01 run-1').then(() => done++)
    await vi.advanceTimersByTimeAsync(0)
    expect(task.requests).toBe(2)
    expect(done).toBe(0)

    await task.answer('new')
    await vi.advanceTimersByTimeAsync(0)
    expect(done).toBe(2)
    await sync.checkSilence('p1', 'a', 'T01 run-1')
    expect(task.requests).toBe(2)

    void sync.checkSilence('p1', 'a', 'T01 run-1 later')
    await vi.advanceTimersByTimeAsync(0)
    expect(task.requests).toBe(3)
  })
})
