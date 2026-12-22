import { AlertTriangle } from 'lucide-react'
import React, { useId, useState } from 'react'
import type { ImplementationEscalationWire } from '../../../../src/schemas/wireTypes'
import { Button, CollapsibleSection } from '../../ui'

const MIN_RATIONALE = 20

function DismissForm({
  escalationId,
  busy,
  onDismiss
}: {
  escalationId: string
  busy: boolean
  onDismiss: (escalationId: string, rationale: string) => void
}) {
  const id = useId()
  const [rationale, setRationale] = useState('')
  const missing = MIN_RATIONALE - rationale.trim().length
  return (
    <CollapsibleSection triggerLabel="Keep the plan and dismiss this…">
      <div className="space-y-2">
        <label htmlFor={id} className="block text-xs font-medium text-fg">
          Why is the plan still right? The builder will read this.
        </label>
        <textarea
          id={id}
          rows={2}
          value={rationale}
          onChange={(e) => setRationale(e.target.value)}
          aria-describedby={`${id}-hint`}
          className="w-full rounded-xl border border-hairline bg-canvas p-2.5 text-xs text-fg focus:border-accent focus:outline-none"
        />
        <div className="flex items-center justify-between gap-3">
          <span id={`${id}-hint`} className="text-[11px] text-fg-muted">
            {missing > 0 ? `${missing} more character(s) needed` : 'Ready to send'}
          </span>
          <Button
            variant="secondary"
            size="xs"
            disabled={busy || missing > 0}
            onClick={() => onDismiss(escalationId, rationale.trim())}
          >
            Dismiss escalation
          </Button>
        </div>
      </div>
    </CollapsibleSection>
  )
}

export function EscalationBanner({
  escalations,
  taskSlug,
  busy = false,
  reviseLabel = 'Revise Master Plan',
  onRevise,
  onDismiss
}: {
  escalations: ImplementationEscalationWire[]
  /** Named in lists that show several tasks. */
  taskSlug?: string
  busy?: boolean
  reviseLabel?: string
  onRevise: () => void
  onDismiss?: (escalationId: string, rationale: string) => void
}) {
  if (escalations.length === 0) return null
  return (
    <section
      aria-label={taskSlug ? `Plan problem in ${taskSlug}` : 'Plan problem'}
      className="space-y-3 rounded-2xl border border-danger-border/45 bg-surface p-4 shadow-sf-sm"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2 text-sm font-semibold text-fg">
          <AlertTriangle className="h-4 w-4 shrink-0 text-danger-fg" aria-hidden="true" />
          <span>
            {taskSlug && `${taskSlug}: `}
            {escalations.length === 1
              ? 'A builder found a problem in the plan'
              : `Builders found ${escalations.length} problems in the plan`}
          </span>
        </div>
        <Button variant="primary" size="sm" disabled={busy} onClick={onRevise}>
          {reviseLabel}
        </Button>
      </div>

      <ul className="space-y-3">
        {escalations.map((e) => (
          <li key={e.id} className="space-y-2 border-t border-hairline pt-3 text-xs text-fg-secondary">
            <div className="font-medium text-fg">
              {e.id} from {e.scopeId}
            </div>
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">{e.evidence}</p>
            {e.affectedHeadings.length > 0 && (
              <p>
                <span className="font-medium text-fg">Affected sections: </span>
                {e.affectedHeadings
                  .map((h) => `${h.heading.replace(/^#+\s*/, '')}${h.resolved ? '' : ' (not in the plan)'}`)
                  .join(', ')}
              </p>
            )}
            <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words">
              <span className="font-medium text-fg">Proposed change: </span>
              {e.proposedPlanDelta}
            </p>
            {onDismiss && <DismissForm escalationId={e.id} busy={busy} onDismiss={onDismiss} />}
          </li>
        ))}
      </ul>
    </section>
  )
}
