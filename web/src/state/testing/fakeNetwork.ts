import { vi } from 'vitest'
import type { EventSourceLike, SseConnectionOptions } from '../sseConnection'

export class FakeEventSource implements EventSourceLike {
  readyState = 1
  onerror: (() => void) | null = null
  private readonly listeners = new Map<string, (e: { data: string }) => void>()

  addEventListener(type: string, listener: (e: { data: string }) => void): void {
    this.listeners.set(type, listener)
  }
  emit(type: string, data: unknown = {}): void {
    this.listeners.get(type)?.({ data: typeof data === 'string' ? data : JSON.stringify(data) })
  }
  /** With `closed`, the browser has given up. */
  fail(closed: boolean): void {
    this.readyState = closed ? 2 : 0
    this.onerror?.()
  }
  close(): void {
    this.readyState = 2
  }
}

/** The event streams that were opened, and the check of the session. */
export function fakeNetwork() {
  const sources: FakeEventSource[] = []
  const probe = vi.fn(async () => true)
  const opts: SseConnectionOptions = {
    createEventSource: () => {
      sources.push(new FakeEventSource())
      return sources.at(-1)!
    },
    probeSession: probe,
    random: () => 1
  }
  return { sources, probe, opts, last: () => sources.at(-1)! }
}
