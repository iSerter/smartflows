import type { LiveEventWire } from '../../../src/schemas/wireTypes'
import { SseConnection, type SseConnectionOptions, type StreamStatus } from './sseConnection'

/**
 * A `SharedWorker`: one event stream for all tabs. A browser allows about six connections per
 * server over HTTP/1.1, so one stream per tab would block the seventh tab completely.
 *
 * Tabs only import types from here.
 */

/** From a tab. Any message except `bye` also says that the tab is alive. */
export type TabMessage = 'alive' | 'bye' | 'reconnect'
export type WorkerMessage =
  | { type: 'status'; status: StreamStatus }
  | { type: 'event'; event: LiveEventWire }

export const HEARTBEAT_MS = 30_000
/** Browsers slow the timers of hidden tabs down to about one per minute. */
export const SILENT_PORT_MS = 3 * 60_000

/** The part of a `MessagePort` in use. The `WebWorker` library conflicts with `DOM`. */
export interface TabPort {
  postMessage: (message: WorkerMessage) => void
  onmessage: ((e: { data: TabMessage }) => void) | null
}

export class EventsHub {
  /** When each attached tab spoke last. */
  private readonly ports = new Map<TabPort, number>()
  private readonly connection: SseConnection
  private sweeper: ReturnType<typeof setInterval> | null = null

  constructor(
    opts: SseConnectionOptions = {},
    private readonly clock: () => number = Date.now
  ) {
    this.connection = new SseConnection(
      {
        onStatus: (status) => this.post({ type: 'status', status }),
        onEvent: (event) => this.post({ type: 'event', event })
      },
      opts
    )
  }

  connect(port: TabPort): void {
    port.onmessage = ({ data }) => {
      if (data === 'bye') return this.detach(port)
      // A tab that was dropped or came back from the back/forward cache.
      if (!this.ports.has(port)) this.attach(port)
      else this.ports.set(port, this.clock())
      if (data === 'reconnect') this.connection.reconnect()
    }
    this.attach(port)
  }

  private attach(port: TabPort): void {
    this.ports.set(port, this.clock())
    this.sweeper ??= setInterval(() => this.sweep(), HEARTBEAT_MS)
    const { status } = this.connection
    if (status === null) this.connection.start()
    // Only signed-in tabs come here, so the session may be valid again.
    else if (status === 'unauthorized') this.connection.reconnect()
    // For a stream that is open already, this makes the tab load what it may have missed.
    else port.postMessage({ type: 'status', status })
  }

  private detach(port: TabPort): void {
    this.ports.delete(port)
    if (this.ports.size > 0) return
    if (this.sweeper !== null) clearInterval(this.sweeper)
    this.sweeper = null
    this.connection.stop()
  }

  /** A tab that crashed says no `bye`. */
  private sweep(): void {
    const limit = this.clock() - SILENT_PORT_MS
    for (const [port, seen] of this.ports) if (seen < limit) this.detach(port)
  }

  private post(message: WorkerMessage): void {
    for (const port of this.ports.keys()) port.postMessage(message)
  }
}

interface SharedWorkerScope {
  onconnect: ((e: { ports: readonly TabPort[] }) => void) | null
}

if ('onconnect' in globalThis) {
  const hub = new EventsHub()
  const scope = globalThis as unknown as SharedWorkerScope
  scope.onconnect = ({ ports }) => hub.connect(ports[0]!)
}
