import { ArrowDown, ChevronRight } from 'lucide-react'
import React, { memo, useEffect, useRef, useState } from 'react'
import type { WireCliEvent } from '../../../../src/schemas/wireTypes'
import { cn } from '../../lib/cn'

const SCROLL_LOCK_THRESHOLD_PX = 40
const TEXT_CLAMP_CHARS = 320

const EventRow = memo(function EventRow({ ev }: { ev: WireCliEvent }) {
  const [expanded, setExpanded] = useState(false)

  if (ev.kind === 'session-start') {
    return (
      <div className="py-0.5 text-fg-muted">
        Spawned <code className="text-fg-secondary">{String(ev.provider ?? '')}</code>{' '}
        {ev.model ? `(${String(ev.model)})` : ''}
      </div>
    )
  }

  if (ev.kind === 'tool-call') {
    const toolName = String(ev.tool ?? 'tool')
    const rawJson = (() => {
      try {
        return JSON.stringify(ev.input ?? {}, null, 2)
      } catch {
        return String(ev.input ?? '')
      }
    })()
    const compactPreview = rawJson.replace(/\s+/g, ' ').slice(0, 96)

    return (
      <div className="my-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center gap-1.5 text-left cursor-pointer"
        >
          <ChevronRight
            className={cn(
              'h-3 w-3 shrink-0 text-fg-muted transition-transform duration-150',
              expanded && 'rotate-90'
            )}
          />
          <span className="font-semibold text-attention-fg">{toolName}</span>
          {!expanded && (
            <span className="truncate text-fg-muted font-normal">{compactPreview}</span>
          )}
        </button>
        {expanded && (
          <pre className="mt-1.5 max-h-64 overflow-auto rounded-md border border-hairline bg-code-bg p-2 text-[11px] leading-relaxed text-code-fg whitespace-pre-wrap break-all">
            {rawJson}
          </pre>
        )}
      </div>
    )
  }

  if (ev.kind === 'tool-result') {
    const ok = ev.ok !== false
    return (
      <div className={cn('py-0.5', ok ? 'text-fg-muted' : 'text-danger-fg')}>
        {ok ? '←' : '✖'} {String(ev.tool ?? 'tool')} {ok ? 'completed' : 'failed'}
      </div>
    )
  }

  if (ev.kind === 'thinking') {
    const full = String(ev.text ?? '')
    const isLong = full.length > TEXT_CLAMP_CHARS
    return (
      <div className="py-0.5 text-fg-muted italic">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="inline-flex items-start gap-1 text-left hover:text-fg-secondary cursor-pointer"
        >
          <ChevronRight
            className={cn(
              'mt-0.5 h-3 w-3 shrink-0 transition-transform duration-150',
              expanded && 'rotate-90'
            )}
          />
          <span className="whitespace-pre-wrap break-words">
            {expanded || !isLong ? full : `${full.slice(0, TEXT_CLAMP_CHARS)}…`}
          </span>
        </button>
      </div>
    )
  }

  if (ev.kind === 'message') {
    const full = String(ev.text ?? '')
    const isLong = full.length > TEXT_CLAMP_CHARS
    const isFinal = Boolean(ev.final)
    return (
      <div
        className={cn(
          'my-1 rounded-lg px-2.5 py-1.5 whitespace-pre-wrap break-words',
          isFinal
            ? 'border border-success-border/35 bg-success-bg/60 text-success-fg font-medium'
            : 'text-fg-secondary'
        )}
      >
        {isFinal && <span className="mr-1.5 font-semibold">Final:</span>}
        {expanded || !isLong ? full : `${full.slice(0, TEXT_CLAMP_CHARS)}…`}
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="ml-2 text-accent-link underline cursor-pointer"
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
    )
  }

  if (ev.kind === 'session-end') {
    const ok = Boolean(ev.ok)
    const sec = ((Number(ev.durationMs ?? 0)) / 1000).toFixed(1)
    return (
      <div className={cn('py-0.5 font-medium', ok ? 'text-success-fg' : 'text-danger-fg')}>
        {ok ? '✔' : '✖'} Session completed in {sec}s
      </div>
    )
  }

  if (ev.kind === 'error') {
    return (
      <div className="my-1 rounded-md border border-danger-border/40 bg-danger-bg px-2.5 py-1.5 text-danger-fg">
        [{String(ev.code ?? 'ERROR')}] {String(ev.message ?? 'Unknown error')}
      </div>
    )
  }

  return null
})

export function EventStream({
  events,
  maxHeightClass = 'max-h-56'
}: {
  events: WireCliEvent[]
  maxHeightClass?: string
}) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const atBottomRef = useRef(true)
  const prevLenRef = useRef(events.length)
  const [unseenCount, setUnseenCount] = useState(0)

  const handleScroll = () => {
    const el = containerRef.current
    if (!el) return
    const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const isNearBottom = distFromBottom <= SCROLL_LOCK_THRESHOLD_PX
    atBottomRef.current = isNearBottom
    if (isNearBottom && unseenCount > 0) {
      setUnseenCount(0)
    }
  }

  useEffect(() => {
    const added = events.length - prevLenRef.current
    prevLenRef.current = events.length
    if (added <= 0) return

    const el = containerRef.current
    if (!el) return
    if (atBottomRef.current) {
      el.scrollTop = el.scrollHeight
    } else {
      setUnseenCount((c) => c + added)
    }
  }, [events.length])

  const jumpToLatest = () => {
    const el = containerRef.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    atBottomRef.current = true
    setUnseenCount(0)
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        onScroll={handleScroll}
        className={cn(
          'overflow-y-auto rounded-xl border border-hairline bg-code-bg p-3 font-mono text-xs leading-relaxed',
          maxHeightClass
        )}
      >
        {events.length === 0 ? (
          <div className="py-3 text-center text-fg-muted">
            Waiting for first CLI stream event…
          </div>
        ) : (
          events.map((ev, idx) => <EventRow key={idx} ev={ev} />)
        )}
      </div>

      {unseenCount > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-2.5 right-3 inline-flex items-center gap-1 rounded-full bg-accent px-2.5 py-1 text-[11px] font-medium text-accent-fg shadow-sf-sheet hover:bg-accent-hover cursor-pointer"
        >
          <ArrowDown className="h-3 w-3" />
          <span>{unseenCount} new · Jump to latest</span>
        </button>
      )}
    </div>
  )
}
