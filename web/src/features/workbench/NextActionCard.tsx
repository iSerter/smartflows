import { ArrowRight, RotateCcw } from 'lucide-react'
import React from 'react'
import type { EvaluatedTaskStateDto } from '../../api'
import { cn } from '../../lib/cn'
import { deriveNextAction, type NextActionKind } from '../../model/taskPresentation'
import { Button, StatusPill } from '../../ui'

export function NextActionCard({
  state,
  manifest,
  busy,
  onTriggerNextAction
}: {
  state: EvaluatedTaskStateDto
  manifest: any
  busy?: boolean
  onTriggerNextAction: (action: NextActionKind) => void
}) {
  const plan = deriveNextAction(state, manifest)

  const containerTone =
    plan.tone === 'danger'
      ? 'border-danger-border/45 bg-danger-bg/55'
      : plan.tone === 'attention'
        ? 'border-attention-border/40 bg-attention-bg/45'
        : plan.tone === 'human'
          ? 'border-human-border/40 bg-human-bg/45'
          : plan.tone === 'success'
            ? 'border-success-border/40 bg-success-bg/40'
            : plan.tone === 'info'
              ? 'border-info-border/40 bg-info-bg/40'
              : 'border-hairline bg-surface'

  const ctaVariant =
    plan.action === 'reopen-task'
      ? 'secondary'
      : plan.tone === 'danger'
        ? 'danger'
        : 'primary'

  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-4 rounded-2xl border px-5 py-4 shadow-sf-sm',
        containerTone
      )}
    >
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-2.5">
          <span className="text-[15px] font-semibold tracking-tight text-fg">{plan.title}</span>
          {plan.secondaryChips.map((chip) => (
            <StatusPill key={chip.id} label={chip.label} tone={chip.tone} />
          ))}
        </div>
        <p className="text-sm text-fg-secondary leading-relaxed">{plan.reason}</p>
      </div>

      <Button
        variant={ctaVariant}
        size="md"
        disabled={busy}
        onClick={() => onTriggerNextAction(plan.action)}
      >
        {plan.action === 'reopen-task' ? (
          <>
            <RotateCcw className="h-4 w-4" />
            <span>{plan.ctaLabel}</span>
          </>
        ) : (
          <>
            <span>{plan.ctaLabel}</span>
            <ArrowRight className="h-4 w-4" />
          </>
        )}
      </Button>
    </div>
  )
}
