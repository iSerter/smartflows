import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { LiveEventWire } from '../../../src/schemas/wireTypes'
import { SseConnection, type StreamStatus } from './sseConnection'
import { fakeNetwork } from './testing/fakeNetwork'

describe('SseConnection', () => {
  let net: ReturnType<typeof fakeNetwork>
  let seen: StreamStatus[]
  let onEvent: ReturnType<typeof vi.fn<(event: LiveEventWire) => void>>
  let connection: SseConnection
  beforeEach(() => {
    vi.useFakeTimers()
    net = fakeNetwork()
    seen = []
    onEvent = vi.fn()
    connection = new SseConnection({ onStatus: (s) => seen.push(s), onEvent }, net.opts)
    connection.start()
    return () => void vi.useRealTimers()
  })
  const settle = () => vi.advanceTimersByTimeAsync(0)

  it('passes on events and skips damaged ones', () => {
    connection.start()
    expect(net.sources).toHaveLength(1)
    net.last().emit('connected')
    net.last().emit('project-updated', { type: 'project-updated', projectId: 'p1' })
    net.last().emit('task-updated', '{')
    expect(seen).toEqual(['connecting', 'connected'])
    expect(onEvent.mock.calls).toEqual([[{ type: 'project-updated', projectId: 'p1' }]])
  })

  it('leaves a short interruption to the browser', async () => {
    net.last().emit('connected')
    net.last().fail(false)
    net.last().fail(false)
    await settle()
    net.last().emit('connected')
    expect(seen).toEqual(['connecting', 'connected', 'reconnecting', 'connected'])
    expect(net.probe).not.toHaveBeenCalled()
    expect(net.sources).toHaveLength(1)
  })

  it('waits longer after each failure, and starts over once it was connected', async () => {
    for (const wait of [1_000, 2_000, 4_000]) {
      const before = net.sources.length
      net.last().fail(true)
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(net.sources).toHaveLength(before)
      await vi.advanceTimersByTimeAsync(1)
      expect(net.sources).toHaveLength(before + 1)
    }
    net.last().emit('connected')
    net.last().fail(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(net.sources).toHaveLength(5)
  })

  it('stops at an expired session until it is told to reconnect', async () => {
    net.probe.mockResolvedValueOnce(false)
    net.last().fail(true)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(seen.at(-1)).toBe('unauthorized')
    expect(net.sources).toHaveLength(1)
    connection.reconnect()
    net.last().emit('connected')
    expect(seen.at(-1)).toBe('connected')
    connection.reconnect()
    expect(net.sources).toHaveLength(2)
  })

  it('does not take a server without an answer for an expired session', async () => {
    net.probe.mockRejectedValueOnce(new Error('offline'))
    net.last().fail(true)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(seen).not.toContain('unauthorized')
    expect(net.sources).toHaveLength(2)
  })

  it('stays silent after stop, also with a probe on its way', async () => {
    net.last().fail(true)
    connection.stop()
    await vi.advanceTimersByTimeAsync(60_000)
    net.last().emit('connected')
    expect(seen).toEqual(['connecting', 'reconnecting'])
    expect(net.sources).toHaveLength(1)
    connection.start()
    expect(net.sources).toHaveLength(2)
  })

  it.each([
    [401, 'unauthorized'],
    [502, 'reconnecting']
  ])('takes a session check with status %i for %s', async (status, expected) => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status }))
    const statuses: StreamStatus[] = []
    const { probeSession: _, ...opts } = net.opts
    const real = new SseConnection({ onStatus: (s) => statuses.push(s), onEvent }, opts)
    real.start()
    net.last().fail(true)
    await settle()
    expect(statuses.at(-1)).toBe(expected)
    real.stop()
    vi.unstubAllGlobals()
  })
})
