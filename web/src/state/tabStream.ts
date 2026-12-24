import type { TabMessage, WorkerMessage } from './eventsWorker'
import { SseConnection, type StreamHandlers } from './sseConnection'

/** How one tab gets the events: through the shared worker, or else through its own stream. */
export interface TabStream {
  /** After signing in. Does nothing while the stream is open. */
  reconnect: () => void
  close: () => void
}

const HEARTBEAT_MS = 30_000

export function openTabStream(handlers: StreamHandlers): TabStream {
  if (typeof SharedWorker === 'undefined') return openOwnStream(handlers)
  let stream: TabStream
  try {
    stream = openSharedStream(handlers, () => {
      stream.close()
      stream = openOwnStream(handlers)
    })
  } catch {
    return openOwnStream(handlers)
  }
  return { reconnect: () => stream.reconnect(), close: () => stream.close() }
}

function openSharedStream(handlers: StreamHandlers, onFailure: () => void): TabStream {
  // Vite needs exactly this form to emit the worker as a file of its own, as the CSP demands.
  const worker = new SharedWorker(new URL('./eventsWorker.ts', import.meta.url), {
    type: 'module',
    name: 'smartflows-events'
  })
  const { port } = worker
  const say = (message: TabMessage): void => port.postMessage(message)
  let closed = false
  worker.onerror = () => {
    if (!closed) onFailure()
  }
  port.onmessage = ({ data }: MessageEvent<WorkerMessage>) => {
    if (closed) return
    if (data.type === 'status') handlers.onStatus(data.status)
    else handlers.onEvent(data.event)
  }

  const heartbeat = setInterval(() => say('alive'), HEARTBEAT_MS)
  const onHide = (): void => say('bye')
  const onShow = (): void => {
    if (document.visibilityState === 'visible') say('alive')
  }
  window.addEventListener('pagehide', onHide)
  // After the back/forward cache or a long sleep, this attaches the tab again.
  window.addEventListener('pageshow', onShow)
  document.addEventListener('visibilitychange', onShow)
  return {
    reconnect: () => say('reconnect'),
    close: () => {
      closed = true
      clearInterval(heartbeat)
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('pageshow', onShow)
      document.removeEventListener('visibilitychange', onShow)
      say('bye')
      port.close()
    }
  }
}

/** Open only while the tab is visible, because every open stream takes one of about six connections. */
function openOwnStream(handlers: StreamHandlers): TabStream {
  const connection = new SseConnection(handlers)
  const follow = (): void => {
    if (document.visibilityState === 'visible') connection.start()
    else connection.stop()
  }
  const onHide = (): void => connection.stop()
  window.addEventListener('pagehide', onHide)
  window.addEventListener('pageshow', follow)
  document.addEventListener('visibilitychange', follow)
  follow()
  return {
    reconnect: () => connection.reconnect(),
    close: () => {
      window.removeEventListener('pagehide', onHide)
      window.removeEventListener('pageshow', follow)
      document.removeEventListener('visibilitychange', follow)
      connection.stop()
    }
  }
}
