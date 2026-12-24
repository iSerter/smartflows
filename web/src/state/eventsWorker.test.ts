import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  EventsHub,
  HEARTBEAT_MS,
  SILENT_PORT_MS,
  type TabMessage,
  type TabPort,
  type WorkerMessage
} from './eventsWorker'
import { fakeNetwork } from './testing/fakeNetwork'

class FakeTab implements TabPort {
  onmessage: TabPort['onmessage'] = null
  received: string[] = []
  postMessage(message: WorkerMessage): void {
    this.received.push(message.type === 'status' ? message.status : message.event.type)
  }
  say(data: TabMessage): void {
    this.onmessage!({ data })
  }
}

let net: ReturnType<typeof fakeNetwork>
let hub: EventsHub
beforeEach(() => {
  vi.useFakeTimers()
  net = fakeNetwork()
  hub = new EventsHub(net.opts)
})
afterEach(() => void vi.useRealTimers())

function join(count: number): FakeTab[] {
  const tabs = Array.from({ length: count }, () => new FakeTab())
  for (const tab of tabs) hub.connect(tab)
  return tabs
}
function change(): void {
  net.last().emit('project-updated', { type: 'project-updated', projectId: 'p1' })
}
const lastOf = (tabs: FakeTab[]) => tabs.map((tab) => tab.received.at(-1))

it('serves many tabs with one stream, and tells a late one that it is connected', () => {
  const tabs = join(10)
  net.last().emit('connected')
  const [late] = join(1)
  expect(late!.received).toEqual(['connected'])
  change()
  expect(new Set(lastOf([...tabs, late!]))).toEqual(new Set(['project-updated']))
  expect(net.sources).toHaveLength(1)
})

it('probes and reconnects once for all tabs', async () => {
  const tabs = join(3)
  net.last().emit('connected')
  net.last().fail(true)
  await vi.advanceTimersByTimeAsync(1_000)
  net.last().emit('connected')
  expect(net.probe).toHaveBeenCalledTimes(1)
  expect(net.sources).toHaveLength(2)
  expect(lastOf(tabs)).toEqual(['connected', 'connected', 'connected'])
})

it('connects again for all tabs after one has signed in, or a signed-in one joins', async () => {
  const tabs = join(3)
  for (const signIn of [() => tabs[1]!.say('reconnect'), () => void tabs.push(...join(1))]) {
    net.probe.mockResolvedValueOnce(false)
    net.last().fail(true)
    await vi.advanceTimersByTimeAsync(0)
    expect(new Set(lastOf(tabs))).toEqual(new Set(['unauthorized']))
    const before = net.sources.length
    signIn()
    net.last().emit('connected')
    expect(new Set(lastOf(tabs))).toEqual(new Set(['connected']))
    // The other tabs then ask too, which must not break the new stream.
    for (const tab of tabs) tab.say('reconnect')
    expect(net.sources).toHaveLength(before + 1)
  }
})

it('drops silent tabs, and takes one back when it speaks again', () => {
  const [silent, alive] = join(2)
  net.last().emit('connected')
  for (let t = 0; t <= SILENT_PORT_MS; t += HEARTBEAT_MS) {
    vi.advanceTimersByTime(HEARTBEAT_MS)
    alive!.say('alive')
  }
  silent!.received = []
  change()
  expect(silent!.received).toEqual([])
  expect(alive!.received.at(-1)).toBe('project-updated')
  silent!.say('alive')
  expect(silent!.received).toEqual(['connected'])
  change()
  expect(silent!.received.at(-1)).toBe('project-updated')
})

it('closes the stream with the last tab, and opens it when one returns', () => {
  const [one, two] = join(2)
  net.last().emit('connected')
  one!.say('bye')
  expect(net.last().readyState).toBe(1)
  two!.say('bye')
  expect(net.last().readyState).toBe(2)
  expect(vi.getTimerCount()).toBe(0)
  one!.say('alive')
  expect(net.sources).toHaveLength(2)
  net.last().emit('connected')
  expect(one!.received.at(-1)).toBe('connected')
})
