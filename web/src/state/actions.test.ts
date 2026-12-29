import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiError } from '../api'
import { ActionGuard, startsWork, type TaskActionRequest } from './actions'

const refetch = vi.fn<(projectId: string, slug: string) => Promise<void>>()
const notify = vi.fn()
let guard: ActionGuard

beforeEach(() => {
  refetch.mockReset().mockResolvedValue()
  notify.mockReset()
  guard = new ActionGuard({ refetch, notify })
})

function deferred() {
  let resolve!: (value?: unknown) => void
  let reject!: (err: unknown) => void
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const request = (patch: Partial<TaskActionRequest> = {}): TaskActionRequest => ({
  projectId: 'p1',
  slug: 'a',
  action: 'plan',
  token: 'on-screen',
  failure: 'Could not start',
  send: async () => ({}),
  ...patch
})

const refused = (code: ApiError['code'], message = 'From the server') =>
  Object.assign(new Error(message), { code })

describe('ActionGuard', () => {
  it('ignores a second click in the same tick', async () => {
    const send = vi.fn(async () => ({}))
    const outcomes = await Promise.all([guard.run(request({ send })), guard.run(request({ send }))])
    expect(outcomes).toEqual(['accepted', 'ignored'])
    expect(send).toHaveBeenCalledExactlyOnceWith('on-screen')
  })

  it('blocks only the same action on the same thing', async () => {
    const answer = deferred()
    const send = vi.fn(() => answer.promise)
    void guard.run(request({ send }))
    void guard.run(request({ send, slug: 'b' }))
    void guard.run(request({ send, projectId: 'p2' }))
    void guard.run(request({ send, action: 'archive-proposal', target: 'P01' }))
    void guard.run(request({ send, action: 'archive-proposal', target: 'P02' }))
    expect(send).toHaveBeenCalledTimes(5)
    answer.resolve()
  })

  it('reacts at once and stays busy until the page is refreshed', async () => {
    const answer = deferred()
    const refreshed = deferred()
    refetch.mockReturnValue(refreshed.promise as Promise<void>)
    const onChange = vi.fn()
    const onAccepted = vi.fn()
    guard.subscribe(onChange)

    const done = guard.run(request({ send: () => answer.promise, onAccepted }))
    expect(guard.isBusy('p1', 'a')).toBe(true)
    expect(guard.isBusy('p1', 'b')).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(1)

    answer.resolve({ queued: true })
    await vi.waitFor(() => expect(onAccepted).toHaveBeenCalledWith({ queued: true }))
    expect(guard.isBusy('p1', 'a')).toBe(true)
    refreshed.resolve()
    await done
    expect(guard.isBusy('p1', 'a')).toBe(false)
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it.each<[ApiError['code'], string, string]>([
    ['STALE_ACTIVITY', 'This task just changed.', 'Check its state and start again.'],
    ['ALREADY_RUNNING', 'This task just changed.', 'Check its state and start again.'],
    ['COMMAND_CONFLICT', 'Could not start', 'From the server'],
    [undefined, 'Could not start', 'From the server']
  ])('after %s it says why, refreshes, and tries nothing by itself', async (code, title, description) => {
    const send = vi.fn(async () => {
      throw refused(code)
    })
    const onAccepted = vi.fn()
    expect(await guard.run(request({ send, onAccepted }))).toBe('failed')
    expect(notify).toHaveBeenCalledExactlyOnceWith({ title, description })
    expect(refetch).toHaveBeenCalledExactlyOnceWith('p1', 'a')
    expect(send).toHaveBeenCalledTimes(1)
    expect(onAccepted).not.toHaveBeenCalled()
    expect(guard.isBusy('p1', 'a')).toBe(false)
  })
})

describe('the token', () => {
  it.each<[string, Record<string, unknown> | undefined, boolean]>([
    ['plan', undefined, true],
    ['propose', undefined, true],
    ['review', undefined, true],
    ['master', undefined, true],
    ['split', undefined, true],
    ['implement', undefined, true],
    ['check', undefined, true],
    ['set-workflow', undefined, true],
    ['approve', { split: true }, true],
    ['approve', { split: false }, false],
    ['resolve-conflict', { strategy: 'merge' }, true],
    ['resolve-conflict', { strategy: 'keep-human' }, false],
    ['clarify', { continuePlan: true }, true],
    ['clarify', { continuePlan: false }, false],
    ['complete', undefined, false],
    ['stop-implementation', undefined, false]
  ])('%s %o starts work: %s', async (action, payload, expected) => {
    expect(startsWork(action, payload)).toBe(expected)
    const send = vi.fn(async () => ({}))
    await guard.run(request({ action, payload, send }))
    expect(send).toHaveBeenCalledWith(expected ? 'on-screen' : undefined)
  })
})
