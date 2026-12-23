import React, { useEffect, useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import { cn } from '../../../lib/cn'
import { familyColorClass } from '../../../lib/format'
import { Button, Sheet } from '../../../ui'
import { BatchPreviewBox, useActionPreview } from './BatchPreviewBox'

export function ReviewSheet({
  open,
  onOpenChange,
  slug,
  projectId,
  detail,
  busy,
  onLaunch
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slug: string
  projectId: string
  detail: FullTaskDetail
  busy: boolean
  onLaunch: (payload: Record<string, unknown>) => Promise<void>
}) {
  const { config, state, manifest } = detail
  const allAgentIds = Object.keys(config?.agents ?? {})

  const [target, setTarget] = useState('master')
  const [rubric, setRubric] = useState('builtin:plan-sufficiency')
  const [selectedAgents, setSelectedAgents] = useState<string[]>([])
  const [notes, setNotes] = useState('')
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (!open) return
    const firstProposal = manifest.proposals.find((s: any) => s.status === 'active')?.id
    const defaultTarget = state.masterPlanState.exists ? 'master' : (firstProposal ?? 'P01')
    setTarget(defaultTarget)
    setRubric(
      state.masterPlanState.exists ? 'builtin:plan-sufficiency' : 'builtin:cross-review'
    )
    setSelectedAgents([])
    setNotes('')
    setConfirmed(false)
  }, [open, slug, state.masterPlanState.exists])

  const prev = useActionPreview({
    enabled: open,
    slug,
    projectId,
    action: 'review',
    agents: selectedAgents.length > 0 ? selectedAgents : undefined,
    clientEstimateRuns: Math.max(1, selectedAgents.length),
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  const toggle = (id: string) =>
    setSelectedAgents((cur) =>
      cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]
    )

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="Add Review & Rubric"
      description="Run a read-only targeted review against the Master Plan or any plan proposal."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || (prev.requiresConfirmation && !confirmed)}
            onClick={() =>
              void onLaunch({
                target,
                rubric,
                agents: selectedAgents.length > 0 ? selectedAgents : undefined,
                notes: notes || undefined
              })
            }
          >
            {busy ? 'Launching…' : 'Run review'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="review-target" className="block text-xs font-medium text-fg">
              Target artifact
            </label>
            <select
              id="review-target"
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-xs text-fg focus:border-accent focus:outline-none"
            >
              {state.masterPlanState.exists && (
                <option value="master">master (02-master-plan.md)</option>
              )}
              {manifest.proposals.map((s: any) => (
                <option key={s.id} value={s.id}>
                  {s.id} ({s.path} · by {s.agentId})
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="review-rubric" className="block text-xs font-medium text-fg">
              Rubric
            </label>
            <input
              id="review-rubric"
              type="text"
              list="sf-builtin-rubrics"
              value={rubric}
              onChange={(e) => setRubric(e.target.value)}
              className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-xs text-fg focus:border-accent focus:outline-none"
            />
            <datalist id="sf-builtin-rubrics">
              <option value="builtin:cross-review" />
              <option value="builtin:plan-sufficiency" />
              <option value="builtin:security" />
            </datalist>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-xs font-medium text-fg">
            Reviewer agents{' '}
            <span className="font-normal text-fg-muted">
              (leave empty to auto-pick cross-family reviewer)
            </span>
          </div>
          <div className="flex flex-wrap gap-2">
            {allAgentIds.map((id) => {
              const ag = config.agents[id]
              const active = selectedAgents.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggle(id)}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors cursor-pointer',
                    active
                      ? 'border-accent bg-accent/10 text-fg font-medium'
                      : 'border-hairline bg-canvas text-fg-secondary hover:bg-surface-subtle'
                  )}
                >
                  <span className={cn('h-2 w-2 rounded-full', familyColorClass(ag?.family))} />
                  <span>{id}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="review-notes" className="block text-xs font-medium text-fg">
            Optional review focus
          </label>
          <textarea
            id="review-notes"
            rows={2}
            placeholder="Optional focus area or constraints…"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            className="w-full rounded-xl border border-hairline bg-canvas p-2.5 text-xs text-fg focus:border-accent focus:outline-none"
          />
        </div>

        <BatchPreviewBox
          {...prev}
          confirmed={confirmed}
          onConfirmedChange={setConfirmed}
        />
      </div>
    </Sheet>
  )
}
