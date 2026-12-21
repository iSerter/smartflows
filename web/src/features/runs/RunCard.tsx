import { StopCircle } from 'lucide-react'
import React, { useState } from 'react'
import type { LiveRunSummaryWire } from '../../../../src/schemas/wireTypes'
import { cancelLiveRun } from '../../api'
import { cn } from '../../lib/cn'
import { formatDurationMs, formatElapsedFromIso, formatTokenCount } from '../../lib/format'
import { Button, Popover, StatusPill, pushToast } from '../../ui'
import { EventStream } from './EventStream'

export function RunCard({
  run,
  nowMs,
  projectName,
  onOpenTask,
  onAfterCancel,
  expandedStream = false
}: {
  run: LiveRunSummaryWire
  nowMs: number
  projectName?: string
  onOpenTask: (projectId: string, slug: string) => void
  onAfterCancel: () => void
  expandedStream?: boolean
}) {
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [cancelling, setCancelling] = useState(false)

  const isRunning = run.status === 'running'
  const elapsed =
    run.durationMs !== undefined
      ? formatDurationMs(run.durationMs)
      : formatElapsedFromIso(run.startedAt, nowMs)

  const handleCancel = async () => {
    setCancelling(true)
    try {
      const res = await cancelLiveRun(run.agentRunId)
      setConfirmOpen(false)
      if (!res.cancelled) {
        pushToast({
          title: 'Run already finished',
          description: `${run.agentId} on ${run.taskSlug} had already exited.`,
          tone: 'neutral'
        })
      } else {
        pushToast({
          title: 'Cancellation requested',
          description: `Sent -pgid stop signal to ${run.agentId}.`,
          tone: 'attention'
        })
      }
      onAfterCancel()
    } catch (err: any) {
      pushToast({
        title: 'Cancel failed',
        description: err?.message ?? String(err),
        tone: 'danger'
      })
    } finally {
      setCancelling(false)
    }
  }

  return (
    <div
      className={cn(
        'rounded-2xl border bg-surface p-4 space-y-3 shadow-sf-sm',
        isRunning
          ? 'border-info-border/50'
          : run.status === 'failed'
            ? 'border-danger-border/50'
            : 'border-hairline'
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <StatusPill
              label={
                isRunning ? 'Running' : run.status === 'failed' ? 'Failed' : 'Completed'
              }
              tone={isRunning ? 'info' : run.status === 'failed' ? 'danger' : 'success'}
              pulse={isRunning}
            />
            <span className="text-sm font-semibold text-fg">{run.agentId}</span>
            <span className="rounded-full border border-hairline bg-surface-subtle px-2.5 py-0.5 font-mono text-xs text-fg-secondary">
              {run.provider} · {run.model}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-fg-secondary">
            {projectName && (
              <span className="font-medium text-fg-muted">{projectName} /</span>
            )}
            <button
              type="button"
              onClick={() => onOpenTask(run.projectId, run.taskSlug)}
              className="font-medium text-accent-link hover:underline cursor-pointer"
            >
              {run.taskSlug}
            </button>
            <span>·</span>
            <code className="text-fg-secondary">{run.command}</code>
            <span>·</span>
            <span className="tabular-nums font-medium text-fg">{elapsed}</span>
            {(run.tokensIn || run.tokensOut) && (
              <>
                <span>·</span>
                <span className="tabular-nums">
                  {formatTokenCount(run.tokensIn)} in / {formatTokenCount(run.tokensOut)} out
                </span>
              </>
            )}
          </div>
        </div>

        {isRunning && (
          <Popover
            open={confirmOpen}
            onOpenChange={setConfirmOpen}
            align="end"
            className="w-64"
            trigger={
              <Button variant="danger" size="xs" disabled={cancelling}>
                <StopCircle className="h-3.5 w-3.5" />
                <span>Cancel</span>
              </Button>
            }
          >
            <div className="space-y-2.5">
              <div className="text-xs font-semibold text-fg">Stop this agent run?</div>
              <p className="text-xs text-fg-secondary">
                Sends a process-group signal (<code>-pgid</code>) to terminate{' '}
                <strong>{run.agentId}</strong>.
              </p>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="xs" onClick={() => setConfirmOpen(false)}>
                  Keep running
                </Button>
                <Button
                  variant="danger"
                  size="xs"
                  disabled={cancelling}
                  onClick={() => void handleCancel()}
                >
                  {cancelling ? 'Stopping…' : 'Stop run'}
                </Button>
              </div>
            </div>
          </Popover>
        )}
      </div>

      {run.errorMessage && (
        <div className="rounded-lg border border-danger-border/40 bg-danger-bg px-3 py-2 text-xs text-danger-fg">
          {run.errorMessage}
        </div>
      )}

      <EventStream
        events={run.recentEvents ?? []}
        maxHeightClass={expandedStream ? 'max-h-72' : 'max-h-44'}
      />
    </div>
  )
}
