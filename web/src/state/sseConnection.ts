import type { LiveEventWire } from '../../../src/schemas/wireTypes'

/**
 * One connection to `/api/events`. Runs inside the shared worker, or inside a tab without one,
 * so this file must not touch the DOM or `api.ts`.
 */

export type StreamStatus = 'connecting' | 'connected' | 'reconnecting' | 'unauthorized'

export interface StreamHandlers {
  /** `connected` can come repeatedly. Events may have been missed before each one. */
  onStatus: (status: StreamStatus) => void
  onEvent: (event: LiveEventWire) => void
}

export interface EventSourceLike {
  readonly readyState: number
  addEventListener: (type: string, listener: (e: { data: string }) => void) => void
  onerror: (() => void) | null
  close: () => void
}

export interface SseConnectionOptions {
  createEventSource?: (url: string) => EventSourceLike
  /** Whether the session is valid. Rejects if the server gives no answer. */
  probeSession?: () => Promise<boolean>
  setTimeout?: (cb: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimeout?: (id: ReturnType<typeof setTimeout>) => void
  random?: () => number
}

/** `Record`, so that a new event type cannot be forgotten here. */
const EVENT_TYPES: Record<LiveEventWire['type'], true> = {
  'agent-run-started': true,
  'agent-cli-event': true,
  'agent-run-finished': true,
  'task-updated': true,
  'implementation-updated': true,
  'task-activity': true,
  'project-updated': true,
  'projects-updated': true
}

const CLOSED = 2
const FIRST_DELAY_MS = 1_000
const MAX_DELAY_MS = 30_000

async function probeSession(): Promise<boolean> {
  const res = await fetch('/api/session/status')
  if (res.status === 401) return false
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return Boolean(((await res.json()) as { authenticated?: boolean }).authenticated)
}

export class SseConnection {
  /** Null while stopped. */
  status: StreamStatus | null = null
  private source: EventSourceLike | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private delayMs = FIRST_DELAY_MS
  /** Tells an answer for an earlier connection apart. */
  private generation = 0
  private readonly opts: Required<SseConnectionOptions>

  constructor(
    private readonly handlers: StreamHandlers,
    opts: SseConnectionOptions = {}
  ) {
    this.opts = {
      createEventSource: (url) => new EventSource(url) as unknown as EventSourceLike,
      probeSession,
      setTimeout: (cb, ms) => setTimeout(cb, ms),
      clearTimeout: (id) => clearTimeout(id),
      random: Math.random,
      ...opts
    }
  }

  start(): void {
    if (this.status === null) this.open('connecting')
  }

  /** Connects at once instead of waiting. An open connection stays. */
  reconnect(): void {
    if (this.status === null || this.status === 'connected') return
    this.drop()
    this.delayMs = FIRST_DELAY_MS
    this.open('reconnecting')
  }

  stop(): void {
    this.drop()
    this.status = null
    this.delayMs = FIRST_DELAY_MS
  }

  private drop(): void {
    this.generation++
    if (this.timer !== null) this.opts.clearTimeout(this.timer)
    this.timer = null
    this.source?.close()
    this.source = null
  }

  private setStatus(status: StreamStatus): void {
    this.status = status
    this.handlers.onStatus(status)
  }

  private open(status: StreamStatus): void {
    const generation = ++this.generation
    const isCurrent = (): boolean => generation === this.generation
    this.setStatus(status)
    const source = this.opts.createEventSource('/api/events')
    this.source = source

    source.addEventListener('connected', () => {
      if (!isCurrent()) return
      this.delayMs = FIRST_DELAY_MS
      this.setStatus('connected')
    })
    for (const type of Object.keys(EVENT_TYPES)) {
      source.addEventListener(type, (e) => {
        if (!isCurrent()) return
        let event: LiveEventWire
        try {
          event = JSON.parse(e.data)
        } catch {
          return
        }
        this.handlers.onEvent(event)
      })
    }
    source.onerror = () => {
      if (!isCurrent()) return
      if (this.status !== 'reconnecting') this.setStatus('reconnecting')
      // Otherwise the browser tries again by itself.
      if (source.readyState === CLOSED) void this.recover()
    }
  }

  private async recover(): Promise<void> {
    this.drop()
    const { generation } = this
    // Without an answer the session may still be valid, so it is only a reason to try again.
    const valid = await this.opts.probeSession().catch(() => true)
    if (generation !== this.generation) return
    if (!valid) return this.setStatus('unauthorized')
    // Jitter, because every browser on this server lost its connection at the same time.
    const wait = this.delayMs * (0.5 + this.opts.random() / 2)
    this.delayMs = Math.min(MAX_DELAY_MS, this.delayMs * 2)
    this.timer = this.opts.setTimeout(() => {
      this.timer = null
      this.open('reconnecting')
    }, wait)
  }
}
