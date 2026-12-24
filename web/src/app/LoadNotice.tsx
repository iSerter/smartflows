import { AlertTriangle, RefreshCw } from 'lucide-react'
import React from 'react'
import { cn } from '../lib/cn'
import { Button } from '../ui'

/** Says that something could not be loaded, and offers to try again. */
export function LoadNotice({
  title,
  detail,
  onRetry,
  className
}: {
  title: string
  detail?: string | null
  onRetry: () => void
  className?: string
}) {
  return (
    <div
      role="alert"
      className={cn(
        'flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-danger-border/40 bg-danger-bg px-4 py-3 text-xs text-danger-fg',
        className
      )}
    >
      <div className="flex min-w-0 items-start gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0" />
        <div className="min-w-0 space-y-0.5">
          <p className="font-semibold">{title}</p>
          {detail && <p className="break-words opacity-90">{detail}</p>}
        </div>
      </div>
      <Button variant="secondary" size="xs" onClick={onRetry}>
        <RefreshCw className="h-3 w-3" />
        <span>Retry</span>
      </Button>
    </div>
  )
}

/** For data that is still on screen after a failed refresh. */
export function RefreshNotice(props: { detail: string; onRetry: () => void; className?: string }) {
  return <LoadNotice title="Could not refresh. Showing the last loaded state." {...props} />
}
