import { describe, expect, it, vi } from 'vitest'
import type { SmartFlowsLiveEvent } from '../engine/workflows'
import { runOperation, TaskOperations, type TaskStatusView } from './operations'

const task = { projectId: 'p', slug: 'one' }

function view(manifest: object = {}, state: object = {}): TaskStatusView {
  return {
    manifest: { proposals: [], proposalReviews: [], masterReviews: [], ...manifest },
    state: { badge: 'NEW', inFlightRuns: [], ...state }
  } as unknown as TaskStatusView
}

function setup() {
  const events: SmartFlowsLiveEvent[] = []
  const ops = new TaskOperations((_, e) => events.push(e))
  const token = (status = view()): string => ops.decorate(task, status).activity.token
  return { ops, events, token }
}

describe('activity token', () => {
  it.each<[string, object, object?]>([
    ['a proposal', { proposals: [{ id: 'P01', status: 'active' }] }],
    ['a proposal review', { proposalReviews: [{ id: 'P01-R01' }] }],
    ['a master review', { masterReviews: [{ id: 'M-R01' }] }],
    ['the plan revision', { masterPlan: { revision: 2 } }],
    ['the approval', { approval: { status: 'APPROVED' } }],
    ['a conflict', { conflict: { target: 'x' } }],
    ['the answers', { clarifications: { sha256: 'a' } }],
    ['the task graph', { taskGraph: { sha256: 'a' } }],
    ['the workflow', { workflow: 'plan-deep' }],
    ['a running command', {}, { inFlightRuns: [{ runId: 'r' }] }]
  ])('changes with %s', (_, manifest, state) => {
    const { token } = setup()
    expect(token(view(manifest, state))).not.toBe(token())
    expect(token(view(manifest, state))).toBe(token(view(manifest, state)))
  })

  it('changes with the status of a proposal, but not with the brief or its own timestamps', () => {
    const { token } = setup()
    const proposal = (status: string) => view({ proposals: [{ id: 'P01', status }] })
    expect(token(proposal('active'))).not.toBe(token(proposal('inactive')))
    expect(token(view({ brief: { sha256: 'new' }, updatedAt: 'later' }))).toBe(token())
  })

  it('stays different after an operation ended', () => {
    const { ops, token } = setup()
    const before = token()
    const operation = ops.start({ ...task, action: 'review', status: view() })
    const during = token()
    operation.end()
    expect(new Set([before, during, token()]).size).toBe(3)
  })
})

describe('TaskOperations', () => {
  it('lets only one of two starts with the same token win', () => {
    const { ops, token } = setup()
    const start = { ...task, action: 'propose', expectedActivity: token(), status: view() }
    ops.start(start)
    expect(() => ops.start(start)).toThrow(expect.objectContaining({ code: 'STALE_ACTIVITY' }))
    ops.start({ ...start, expectedActivity: token() })
    ops.start({ ...start, expectedActivity: undefined })
    expect(ops.list(task)).toHaveLength(3)
  })

  it('refuses a second plan for any spelling of the task, but tracks one of the intake', () => {
    const { ops } = setup()
    const first = ops.start({ projectId: 'p', slug: ' my task', action: 'plan', status: view() })
    const again = { projectId: 'p', slug: 'my-task', action: 'plan', status: view() }
    expect(() => ops.start(again)).toThrow(expect.objectContaining({ code: 'ALREADY_RUNNING' }))
    ops.start({ ...again, action: 'master' })
    ops.start({ ...again, projectId: 'other' })
    ops.track(again).end()
    first.end()
    ops.start(again)
  })

  it('refuses set-workflow while any operation is active, and refuses other actions during set-workflow', () => {
    const { ops } = setup()
    const op = ops.start({ ...task, action: 'propose', status: view() })
    expect(() => ops.start({ ...task, action: 'set-workflow', status: view() })).toThrow(
      expect.objectContaining({ code: 'ALREADY_RUNNING' })
    )
    op.end()

    const change = ops.start({ ...task, action: 'set-workflow', status: view() })
    expect(() => ops.start({ ...task, action: 'set-workflow', status: view() })).toThrow(
      expect.objectContaining({ code: 'ALREADY_RUNNING' })
    )
    expect(() => ops.start({ ...task, action: 'propose', status: view() })).toThrow(
      expect.objectContaining({ code: 'ALREADY_RUNNING' })
    )
    change.end()
    ops.start({ ...task, action: 'set-workflow', status: view() }).end()
  })

  it('announces the start and one end', () => {
    const { ops, events } = setup()
    const operation = ops.track({ ...task, action: 'plan' })
    operation.end()
    operation.end()
    expect(events).toEqual([
      { type: 'task-activity', taskSlug: 'one', reason: 'plan accepted' },
      { type: 'task-activity', taskSlug: 'one', reason: 'plan ended' }
    ])
    expect(ops.list(task)).toEqual([])
  })

  it('shows the work in the badge without changing the state of the engine', () => {
    const { ops } = setup()
    const badge = (own: string): string => {
      const status = view({}, { badge: own })
      const shown = ops.decorate(task, status).state.badge
      expect(status.state.badge).toBe(own)
      return shown
    }
    expect(badge('NEW')).toBe('NEW')
    ops.track({ ...task, action: 'check' })
    expect(['NEW', 'CONFLICT', 'COMPLETED', 'CANCELLED', 'IMPLEMENTING'].map(badge)).toEqual([
      'RUNNING', 'RUNNING', 'COMPLETED', 'CANCELLED', 'IMPLEMENTING'
    ])
    ops.track({ ...task, action: 'implement' })
    expect(badge('NEW')).toBe('IMPLEMENTING')
  })
})

describe('runOperation', () => {
  const never = new Promise<never>(() => {})
  const base = () => ({ operation: { id: 'o', end: vi.fn() }, onLateFailure: vi.fn(), limitMs: 60_000 })

  it('answers when the work has started, and reports a later failure after the end', async () => {
    const p = base()
    let fail = (_: Error): void => {}
    const outcome = await runOperation({
      ...p,
      run: (onStarted) => {
        onStarted()
        return new Promise((_, reject) => (fail = reject))
      }
    })
    expect(outcome).toEqual({ queued: true })
    expect(p.operation.end).not.toHaveBeenCalled()
    fail(new Error('late'))
    await vi.waitFor(() => expect(p.onLateFailure).toHaveBeenCalledTimes(1))
    expect(p.operation.end.mock.invocationCallOrder[0]).toBeLessThan(p.onLateFailure.mock.invocationCallOrder[0]!)
  })

  it('throws an early failure, and does not report it a second time', async () => {
    const p = base()
    await expect(runOperation({ ...p, run: () => Promise.reject(new Error('early')) })).rejects.toThrow('early')
    expect(p.operation.end).toHaveBeenCalledTimes(1)
    await new Promise((r) => setTimeout(r, 5))
    expect(p.onLateFailure).not.toHaveBeenCalled()
  })

  it('answers after the time limit, or when the work ended without a start', async () => {
    const slow = base()
    expect(await runOperation({ ...slow, limitMs: 5, run: () => never })).toEqual({ queued: true })
    expect(slow.operation.end).not.toHaveBeenCalled()
    expect(await runOperation({ ...base(), run: async () => 1 })).toEqual({ queued: true })
  })

  it('treats an unrecorded problem as a failure, except for a caller that waits', async () => {
    const problem = { ...base(), run: async () => 'x', unrecorded: () => new Error('not recorded') }
    await expect(runOperation(problem)).rejects.toThrow('not recorded')
    expect(await runOperation({ ...problem, wait: true })).toEqual({ result: 'x' })
  })
})
