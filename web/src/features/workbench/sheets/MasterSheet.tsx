import React, { useEffect, useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import { Button, Sheet, Switch } from '../../../ui'
import { BatchPreviewBox, useActionPreview } from './BatchPreviewBox'

export function MasterSheet({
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
  const { config, state } = detail
  const allAgentIds = Object.keys(config?.agents ?? {})
  const exists = state.masterPlanState.exists

  const [agent, setAgent] = useState(config?.planning?.synthesis?.agent ?? allAgentIds[0] ?? '')
  const [onlyPasses, setOnlyPasses] = useState(false)
  const [notes, setNotes] = useState('')
  const [confirmed, setConfirmed] = useState(false)

  useEffect(() => {
    if (!open) return
    setAgent(config?.planning?.synthesis?.agent ?? allAgentIds[0] ?? '')
    setOnlyPasses(false)
    setNotes('')
    setConfirmed(false)
  }, [open, slug])

  const passCount = (config?.planning?.masterReviewPasses ?? []).length
  const estimate = (onlyPasses ? 0 : 2) + passCount

  const prev = useActionPreview({
    enabled: open,
    slug,
    projectId,
    action: 'master',
    agents: agent ? [agent] : undefined,
    skipInitialSynthesis: exists ? onlyPasses : false,
    clientEstimateRuns: estimate,
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title={exists ? 'Revise Master Plan' : 'Synthesize Master Plan'}
      description="Two-step verified synthesis with deterministic FindingsLedgerVerifier and ordered master review passes."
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
                agent: agent || undefined,
                skipInitialSynthesis: exists ? onlyPasses : false,
                notes: notes || undefined
              })
            }
          >
            {busy
              ? 'Launching…'
              : onlyPasses && exists
                ? 'Run review passes'
                : exists
                  ? 'Revise master plan'
                  : 'Synthesize master plan'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="space-y-1.5">
          <label htmlFor="master-agent" className="block text-xs font-medium text-fg">
            Synthesizer agent
          </label>
          <select
            id="master-agent"
            value={agent}
            onChange={(e) => setAgent(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-xs text-fg focus:border-accent focus:outline-none"
          >
            {allAgentIds.map((id) => (
              <option key={id} value={id}>
                {id} ({config.agents[id]?.provider}:{config.agents[id]?.model})
              </option>
            ))}
          </select>
        </div>

        {exists && (
          <div className="rounded-xl border border-hairline bg-canvas p-3.5 text-xs">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div>
                <div className="font-medium text-fg">Re-run passes only</div>
                <div className="text-[11px] text-fg-muted">
                  Skip initial synthesis and run configured review passes directly against the current <code>02-master-plan.md</code>.
                </div>
              </div>
              <Switch
                checked={onlyPasses}
                onCheckedChange={setOnlyPasses}
                ariaLabel="Re-run review passes only"
              />
            </label>
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="master-notes" className="block text-xs font-medium text-fg">
            Optional revision directives
          </label>
          <textarea
            id="master-notes"
            rows={3}
            placeholder="Optional direction for synthesis or leave blank…"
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
