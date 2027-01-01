import { FileDiff } from 'lucide-react'
import React, { useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import { hasLiveMasterRun } from '../../../model/taskPresentation'
import { Button, RadioCards, Sheet } from '../../../ui'

export type ConflictStrategy = 'keep-human' | 'accept-candidate' | 'merge'

export function ConflictSheet({
  open,
  onOpenChange,
  detail,
  busy,
  onInspectDiff,
  onResolve
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  detail: FullTaskDetail
  busy: boolean
  onInspectDiff: () => void
  onResolve: (strategy: ConflictStrategy) => Promise<void>
}) {
  const [strategy, setStrategy] = useState<ConflictStrategy>('merge')
  const conflict = detail.state.conflict

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="md"
      title="Resolve Master Plan Conflict"
      description="Your edited 02-master-plan.md was preserved untouched while the agent output was staged as a candidate."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              onOpenChange(false)
              onInspectDiff()
            }}
          >
            <FileDiff className="h-3.5 w-3.5" />
            <span>Inspect diff</span>
          </Button>
          <Button
            variant={strategy === 'merge' ? 'primary' : 'danger'}
            disabled={busy || hasLiveMasterRun(detail.state)}
            onClick={() => void onResolve(strategy)}
          >
            {busy ? 'Applying…' : 'Confirm resolution'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {conflict && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg space-y-1">
            <div className="font-semibold">CAS edit conflict on {conflict.target}</div>
            <div>
              Staged candidate: <code>{conflict.candidatePath}</code>
            </div>
          </div>
        )}

        <RadioCards
          ariaLabel="Conflict resolution strategy"
          value={strategy}
          onValueChange={(v) => setStrategy(v as ConflictStrategy)}
          options={[
            {
              value: 'keep-human',
              title: 'Keep mine',
              description:
                'Discard the staged agent candidate and keep your edited 02-master-plan.md on disk.'
            },
            {
              value: 'accept-candidate',
              title: 'Accept candidate',
              description:
                'Replace 02-master-plan.md with the staged agent candidate (your prior file remains in git/history if committed).'
            },
            {
              value: 'merge',
              title: 'Synthesize merge',
              description:
                'Launch the synthesizer agent to merge both your edits and the staged candidate into a single verified master plan.'
            }
          ]}
        />
      </div>
    </Sheet>
  )
}
