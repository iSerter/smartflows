import { AlertTriangle } from 'lucide-react'
import React, { useEffect, useRef, useState } from 'react'
import { previewBatchApi, type BatchCostPreviewDto } from '../../../api'

export function useActionPreview(params: {
  enabled: boolean
  slug: string
  projectId: string
  action: 'plan' | 'propose' | 'review' | 'master' | 'split'
  agents?: string[]
  reviewsPerPlan?: number | 'all-peers'
  autoReview?: boolean
  preset?: string
  skipInitialSynthesis?: boolean
  clientEstimateRuns: number
  confirmThreshold: number
}) {
  const [preview, setPreview] = useState<BatchCostPreviewDto | null>(null)
  const [isEstimate, setIsEstimate] = useState(true)
  const abortRef = useRef<AbortController | null>(null)

  const agentsKey = (params.agents ?? []).join(',')

  useEffect(() => {
    if (!params.enabled || !params.projectId) return
    const timer = setTimeout(() => {
      abortRef.current?.abort()
      const ac = new AbortController()
      abortRef.current = ac

      void previewBatchApi(
        {
          slug: params.slug || '_new',
          projectId: params.projectId,
          action: params.action,
          ...(params.agents && params.agents.length > 0 ? { agents: params.agents } : {}),
          ...(params.reviewsPerPlan !== undefined ? { reviewsPerPlan: params.reviewsPerPlan } : {}),
          ...(params.autoReview !== undefined ? { autoReview: params.autoReview } : {}),
          ...(params.preset ? { preset: params.preset } : {}),
          ...(params.skipInitialSynthesis !== undefined
            ? { skipInitialSynthesis: params.skipInitialSynthesis }
            : {})
        },
        ac.signal
      )
        .then((res) => {
          if (ac.signal.aborted) return
          setPreview(res.preview)
          setIsEstimate(false)
        })
        .catch(() => {
          if (ac.signal.aborted) return
          setPreview(null)
          setIsEstimate(true)
        })
    }, 200)

    return () => {
      clearTimeout(timer)
      abortRef.current?.abort()
    }
  }, [
    params.enabled,
    params.slug,
    params.projectId,
    params.action,
    agentsKey,
    params.reviewsPerPlan,
    params.autoReview,
    params.preset,
    params.skipInitialSynthesis
  ])

  const totalRuns = preview?.totalPlannedRuns ?? params.clientEstimateRuns
  const threshold = preview?.confirmThreshold ?? params.confirmThreshold
  const requiresConfirmation =
    preview?.requiresConfirmation ?? totalRuns > threshold

  return {
    preview,
    isEstimate,
    totalRuns,
    threshold,
    requiresConfirmation
  }
}

export function BatchPreviewBox({
  preview,
  isEstimate,
  totalRuns,
  threshold,
  requiresConfirmation,
  confirmed,
  onConfirmedChange
}: {
  preview: BatchCostPreviewDto | null
  isEstimate: boolean
  totalRuns: number
  threshold: number
  requiresConfirmation: boolean
  confirmed: boolean
  onConfirmedChange: (checked: boolean) => void
}) {
  return (
    <div className="rounded-xl border border-hairline bg-surface-subtle/60 p-3.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-fg">
          Planned batch:{' '}
          <span className="tabular-nums">{totalRuns} subscription CLI run(s)</span>
        </span>
        <span className="text-[11px] text-fg-muted">
          {isEstimate ? 'estimate' : 'server preview'}
        </span>
      </div>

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
              Exceeds safety confirmation threshold ({threshold} runs).
            </span>
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={confirmed}
              onChange={(e) => onConfirmedChange(e.target.checked)}
            />
            <span>I confirm launching {totalRuns} planned runs.</span>
          </label>
        </div>
      )}
    </div>
  )
}
