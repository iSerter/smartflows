import { useQuery } from '@tanstack/react-query'
import { AlertTriangle } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import type { BatchCostPreviewDto } from '../../../api'
import { errorMessage, previewQuery, type PreviewParams } from '../../../state/queries'

const PREVIEW_DELAY_MS = 200

/** The server's count for exactly these parameters, or null until it has arrived. */
export function useBatchPreview(
  enabled: boolean,
  projectId: string,
  params: PreviewParams
): { preview: BatchCostPreviewDto | null; error: string | null } {
  const key = JSON.stringify([enabled, projectId, params])
  const [settledKey, setSettledKey] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setSettledKey(key), PREVIEW_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key])

  const query = useQuery({
    ...previewQuery(projectId, params),
    enabled: enabled && projectId !== '' && settledKey === key,
    // The count depends on the config and the task, so an old answer is no help.
    gcTime: 0
  })
  return { preview: query.data ?? null, error: errorMessage(query.error) }
}

/**
 * Whether the user still has to wait or confirm before a batch may start. Without any count,
 * the start waits for the answer, and a failed count needs its own confirmation.
 */
export function confirmationNeed(p: {
  enabled: boolean
  totalRuns: number | null
  failed: boolean
  serverRequires: boolean | undefined
  threshold: number
}): 'none' | 'wait' | 'confirm' {
  if (p.totalRuns === null) return !p.enabled ? 'none' : p.failed ? 'confirm' : 'wait'
  return (p.serverRequires ?? p.totalRuns > p.threshold) ? 'confirm' : 'none'
}

export function useActionPreview({
  enabled,
  projectId,
  clientEstimateRuns,
  confirmThreshold,
  ...params
}: PreviewParams & {
  enabled: boolean
  projectId: string
  clientEstimateRuns?: number
  confirmThreshold: number
}) {
  const { preview, error } = useBatchPreview(enabled, projectId, params)
  const totalRuns = preview?.totalPlannedRuns ?? clientEstimateRuns ?? null
  const threshold = preview?.confirmThreshold ?? confirmThreshold
  const need = confirmationNeed({
    enabled,
    totalRuns,
    failed: error !== null,
    serverRequires: preview?.requiresConfirmation,
    threshold
  })
  const requiresConfirmation = need === 'confirm'

  // The user confirms the number on screen, so another number needs another confirmation.
  // Without a number, the confirmation counts for exactly these parameters.
  const subject = totalRuns ?? JSON.stringify(params)
  const [confirmedSubject, setConfirmedSubject] = useState<number | string | null>(null)
  useEffect(() => {
    if (!enabled) setConfirmedSubject(null)
  }, [enabled])
  const confirmed = confirmedSubject === subject

  return {
    preview,
    error,
    isEstimate: preview === null && clientEstimateRuns !== undefined,
    totalRuns,
    threshold,
    requiresConfirmation,
    confirmed,
    onConfirmedChange: (checked: boolean) => setConfirmedSubject(checked ? subject : null),
    needsConfirmation: need === 'wait' || (requiresConfirmation && !confirmed)
  }
}

export function BatchPreviewBox({
  preview,
  error,
  isEstimate,
  totalRuns,
  threshold,
  requiresConfirmation,
  confirmed,
  onConfirmedChange
}: Omit<ReturnType<typeof useActionPreview>, 'needsConfirmation'>) {
  return (
    <div className="rounded-xl border border-hairline bg-surface-subtle/60 p-3.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-fg">
          Planned batch:{' '}
          <span className="tabular-nums">
            {totalRuns !== null
              ? `${totalRuns} subscription CLI run(s)`
              : error
                ? 'unavailable'
                : 'calculating…'}
          </span>
        </span>
        <span className="text-[11px] text-fg-muted">
          {isEstimate ? 'estimate' : 'server preview'}
        </span>
      </div>

      {error && !preview && (
        <p className="text-[11px] text-danger-fg">{error}</p>
      )}

      {preview && Object.keys(preview.byAgent).length > 0 && (
        <div className="flex flex-wrap gap-1.5 text-[11px] text-fg-secondary">
          {Object.entries(preview.byAgent).map(([agent, count]) => (
            <span
              key={agent}
              className="rounded-md border border-hairline bg-surface px-2 py-0.5 tabular-nums"
            >
              {agent}: {count}
            </span>
          ))}
        </div>
      )}

      {preview?.notes?.map((note, idx) => (
        <p key={idx} className="text-[11px] text-fg-muted">
          {note}
        </p>
      ))}

      {requiresConfirmation && (
        <div className="mt-2 rounded-lg border border-attention-border/40 bg-attention-bg p-3 text-xs text-attention-fg space-y-2">
          <div className="flex items-start gap-2 font-medium">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              {totalRuns === null
                ? 'The number of runs is unknown, because the preview failed.'
                : `Exceeds safety confirmation threshold (${threshold} runs).`}
            </span>
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => onConfirmedChange(e.target.checked)}
            />
            <span>
              {totalRuns === null
                ? 'I confirm launching this batch without knowing its size.'
                : `I confirm launching ${totalRuns} planned runs.`}
            </span>
          </label>
        </div>
      )}
    </div>
  )
}
