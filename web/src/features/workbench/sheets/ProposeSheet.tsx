import React from 'react'
import { useForm } from '../../../model/formDefaults'
import { Button, Sheet, Switch } from '../../../ui'
import { AgentPicker } from './AgentPicker'
import { BatchPreviewBox, useActionPreview } from './BatchPreviewBox'

export function ProposeSheet({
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
  const defaults = {
    agents: (config?.planning?.proposals?.agents ?? []) as string[],
    blind: false,
    autoReview: true,
    notes: ''
  }
  const [form, change] = useForm(open, defaults, defaults)
  const { agents: selectedAgents, blind, autoReview, notes } = form

  const revPerPlan =
    config?.planning?.crossReview?.reviewsPerProposal === 'all-peers'
      ? Math.max(1, selectedAgents.length - 1)
      : Number(config?.planning?.crossReview?.reviewsPerProposal ?? 1)
  const estimate = selectedAgents.length + (autoReview ? selectedAgents.length * revPerPlan : 0)

  const prev = useActionPreview({
    enabled: open && selectedAgents.length > 0,
    slug,
    projectId,
    action: 'propose',
    agents: selectedAgents,
    autoReview,
    clientEstimateRuns: estimate,
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="New Plan Proposal(s)"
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
              prev.needsConfirmation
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
            {busy ? 'Launching…' : 'Launch proposals'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-2">
          <div className="text-xs font-medium text-fg">Agents</div>
          <AgentPicker
            agents={config?.agents ?? {}}
            selected={selectedAgents}
            onChange={(agents) => change({ agents })}
            describe={(agent) => agent.provider}
          />
        </div>

        <div className="space-y-3 rounded-xl border border-hairline bg-canvas p-3.5 text-xs">
          <label className="flex items-center justify-between gap-3 cursor-pointer">
            <div>
              <div className="font-medium text-fg">Fresh blind snapshot</div>
              <div className="text-[11px] text-fg-muted">
                Hide prior proposals, reviews, and unscoped notes.
              </div>
            </div>
            <Switch checked={blind} onCheckedChange={(next) => change({ blind: next })} ariaLabel="Blind snapshot" />
          </label>

          <label className="flex items-center justify-between gap-3 cursor-pointer border-t border-hairline pt-3">
            <div>
              <div className="font-medium text-fg">Auto cross-review</div>
              <div className="text-[11px] text-fg-muted">
                Automatically pair cross-family reviewers for each new proposal.
              </div>
            </div>
            <Switch
              checked={autoReview}
              onCheckedChange={(next) => change({ autoReview: next })}
              ariaLabel="Auto cross-review"
            />
          </label>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="propose-notes" className="block text-xs font-medium text-fg">
            Optional focus notes
          </label>
          <textarea
            id="propose-notes"
            rows={3}
            placeholder="Leave blank to run without extra notes…"
            value={notes}
            onChange={(e) => change({ notes: e.target.value })}
            className="w-full rounded-xl border border-hairline bg-canvas p-2.5 text-xs text-fg focus:border-accent focus:outline-none"
          />
        </div>

        <BatchPreviewBox {...prev} />
      </div>
    </Sheet>
  )
}
