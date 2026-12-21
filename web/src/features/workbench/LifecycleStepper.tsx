import { AlertCircle, Check, Circle } from 'lucide-react'
import React from 'react'
import type { EvaluatedTaskStateDto } from '../../api'
import { cn } from '../../lib/cn'
import { deriveLifecycleStages } from '../../model/taskPresentation'

export function LifecycleStepper({ state }: { state: EvaluatedTaskStateDto }) {
  const stages = deriveLifecycleStages(state)

  return (
    <nav aria-label="Task lifecycle" className="flex flex-wrap items-center gap-y-2 gap-x-1.5">
      {stages.map((stage, idx) => (
        <React.Fragment key={stage.id}>
          <div className="flex items-center gap-2">
            <span
              className={cn(
                'flex h-6 w-6 items-center justify-center rounded-full border text-xs font-semibold',
                stage.status === 'done' &&
                  'border-transparent bg-success-bg text-success-fg',
                stage.status === 'current' &&
                  'border-transparent bg-accent text-accent-fg',
                stage.status === 'attention' &&
                  'border-transparent bg-attention-bg text-attention-fg',
                stage.status === 'upcoming' &&
                  'border-hairline bg-surface-subtle text-fg-muted'
              )}
              aria-hidden="true"
            >
              {stage.status === 'done' ? (
                <Check className="h-3.5 w-3.5" />
              ) : stage.status === 'attention' ? (
                <AlertCircle className="h-3.5 w-3.5" />
              ) : (
                <Circle className="h-2 w-2 fill-current" />
              )}
            </span>
            <div className="flex items-baseline gap-1.5">
              <span
                className={cn(
                  'text-[13px]',
                  stage.status === 'current' || stage.status === 'attention'
                    ? 'font-semibold text-fg'
                    : stage.status === 'done'
                      ? 'font-medium text-fg-secondary'
                      : 'text-fg-muted'
                )}
              >
                {stage.label}
              </span>
              {stage.caption && (
                <span className="text-xs text-fg-muted">· {stage.caption}</span>
              )}
            </div>
          </div>
          {idx < stages.length - 1 && (
            <div
              className={cn(
                'mx-1.5 h-px w-6 sm:w-8',
                stage.status === 'done' ? 'bg-success-border/50' : 'bg-hairline'
              )}
              aria-hidden="true"
            />
          )}
        </React.Fragment>
      ))}
    </nav>
  )
}
