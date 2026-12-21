import { CheckCircle2, XCircle } from 'lucide-react'
import React, { useMemo } from 'react'
import {
  REQUIRED_PLAN_HEADINGS,
  buildAnchoredHeadings,
  normalizeHeadingTitle,
  validateRequiredPlanHeadings
} from '../../../lib/headingAnchors'
import { cn } from '../../../lib/cn'

export function OutlineTab({
  markdown,
  isMasterOrPlan,
  onJumpToHeading
}: {
  markdown: string
  isMasterOrPlan: boolean
  onJumpToHeading: (heading: string) => void
}) {
  const headings = useMemo(() => buildAnchoredHeadings(markdown), [markdown])
  const validation = useMemo(
    () => (isMasterOrPlan ? validateRequiredPlanHeadings(markdown) : null),
    [isMasterOrPlan, markdown]
  )

  const requiredNorms = useMemo(
    () => new Set(REQUIRED_PLAN_HEADINGS.map((h) => normalizeHeadingTitle(h))),
    []
  )

  return (
    <div className="space-y-4">
      {validation && (
        <div className="rounded-2xl border border-hairline bg-canvas p-3.5 space-y-2.5">
          <div className="flex items-center justify-between text-[13px]">
            <span className="font-semibold text-fg">Required sections</span>
            <span
              className={
                validation.ok
                  ? 'text-success-fg font-semibold'
                  : 'text-danger-fg font-semibold'
              }
            >
              {REQUIRED_PLAN_HEADINGS.length - validation.missingHeadings.length}/
              {REQUIRED_PLAN_HEADINGS.length}
            </span>
          </div>
          <div className="space-y-1">
            {REQUIRED_PLAN_HEADINGS.map((req) => {
              const missing = validation.missingHeadings.includes(req)
              return (
                <button
                  key={req}
                  type="button"
                  disabled={missing}
                  onClick={() => onJumpToHeading(req)}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors',
                    missing
                      ? 'text-danger-fg cursor-default'
                      : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg cursor-pointer'
                  )}
                >
                  {missing ? (
                    <XCircle className="h-4 w-4 shrink-0 text-danger-fg" />
                  ) : (
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-success-fg" />
                  )}
                  <span className="truncate">{req}</span>
                </button>
              )
            })}
          </div>
        </div>
      )}

      <div className="space-y-1">
        <div className="px-1.5 text-xs font-semibold text-fg-muted">
          Document outline ({headings.length})
        </div>
        {headings.length === 0 ? (
          <div className="px-1.5 py-4 text-sm text-fg-muted">
            No headings found in this document.
          </div>
        ) : (
          headings.map((h) => {
            const isRequired = isMasterOrPlan && requiredNorms.has(h.normalizedTitle)
            return (
              <button
                key={`${h.id}-${h.lineNumber}`}
                type="button"
                onClick={() => onJumpToHeading(h.rawLine)}
                className={cn(
                  'flex w-full items-center gap-1.5 rounded-lg py-1.5 pr-2 text-left text-[13px] text-fg-secondary hover:bg-surface-subtle hover:text-fg transition-colors cursor-pointer',
                  h.level === 1 && 'pl-2 font-semibold text-fg',
                  h.level === 2 && 'pl-3 font-medium',
                  h.level === 3 && 'pl-5',
                  h.level === 4 && 'pl-7 text-xs text-fg-muted'
                )}
              >
                <span className="truncate flex-1">{h.text}</span>
                {isRequired && (
                  <CheckCircle2
                    className="h-3 w-3 shrink-0 text-success-fg"
                    aria-label="Required plan section"
                  />
                )}
              </button>
            )
          })
        )}
      </div>
    </div>
  )
}
