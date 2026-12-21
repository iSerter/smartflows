import React, { useEffect, useState } from 'react'
import { cn } from '../../../lib/cn'
import { familyColorClass } from '../../../lib/format'
import { Button, Sheet, Switch } from '../../../ui'
import { BatchPreviewBox, useActionPreview } from './BatchPreviewBox'

export function SuggestSheet({
  open,
  onOpenChange,
  slug,
  projectId,
  config,
  busy,
  onLaunch
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slug: string
  projectId: string
  config: any
  busy: boolean
  onLaunch: (payload: Record<string, unknown>) => Promise<void>
}) {
  const allAgentIds = Object.keys(config?.agents ?? {})
  const defaultAgents: string[] = config?.planning?.suggestions?.agents ?? []

  const [selectedAgents, setSelectedAgents] = useState<string[]>(defaultAgents)
  const [blind, setBlind] = useState(false)
  const [autoReview, setAutoReview] = useState(true)
  const [notes, setNotes] = useState('')
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (!open) return
    setSelectedAgents(defaultAgents)
    setNotes('')
    setConfirmed(false)
  }, [open, slug])

  const revPerPlan =
    config?.planning?.crossReview?.reviewsPerSuggestion === 'all-peers'
      ? Math.max(1, selectedAgents.length - 1)
      : Number(config?.planning?.crossReview?.reviewsPerSuggestion ?? 1)
  const estimate = selectedAgents.length + (autoReview ? selectedAgents.length * revPerPlan : 0)

  const prev = useActionPreview({
    enabled: open && selectedAgents.length > 0,
    slug,
    projectId,
    action: 'suggest',
    agents: selectedAgents,
    autoReview,
    clientEstimateRuns: estimate,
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
      title="New Plan Suggestion(s)"
      description="Request additional plan proposals from any configured subscription CLI agent."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={
              busy ||
              selectedAgents.length === 0 ||
              (prev.requiresConfirmation && !confirmed)
            }
            onClick={() =>
              void onLaunch({
                agents: selectedAgents,
                blind,
                autoReview,
                notes: notes || undefined
              })
            }
          >
            {busy ? 'Launching…' : 'Launch suggestions'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="text-xs font-medium text-fg">Agents</div>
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
                  <span className="text-[11px] text-fg-muted">{ag?.provider}</span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-hairline bg-canvas p-3.5 text-xs">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <div className="font-medium text-fg">Fresh blind snapshot</div>
              <div className="text-[11px] text-fg-muted">
                Hide prior suggestions, reviews, and unscoped notes.
              </div>
            </div>
            <Switch checked={blind} onCheckedChange={setBlind} ariaLabel="Blind snapshot" />
          </label>

          <label className="flex items-center justify-between gap-3 cursor-pointer border-t border-hairline pt-3">
            <div>
              <div className="font-medium text-fg">Auto cross-review</div>
              <div className="text-[11px] text-fg-muted">
                Automatically pair cross-family reviewers for each new suggestion.
              </div>
            </div>
            <Switch
              checked={autoReview}
              onCheckedChange={setAutoReview}
              ariaLabel="Auto cross-review"
            />
          </label>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="suggest-notes" className="block text-xs font-medium text-fg">
            Optional focus notes
          </label>
          <textarea
            id="suggest-notes"
            rows={3}
            placeholder="Leave blank to run without extra notes…"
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
