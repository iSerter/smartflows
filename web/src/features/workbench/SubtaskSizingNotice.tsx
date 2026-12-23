import React from 'react'
import { describeSubtaskSizing } from '../../../../src/schemas/subtaskSizing'

/** Shown when a split went over its soft target. The justification is agent-written plain text. */
export function SubtaskSizingNotice({ graph }: { graph: Parameters<typeof describeSubtaskSizing>[0] }) {
  const notice = describeSubtaskSizing(graph)
  if (!notice) return null
  return (
    <section
      aria-label="Subtask count above target"
      className="space-y-1.5 rounded-2xl border border-attention-border/40 bg-attention-bg/45 p-4 text-xs text-fg-secondary"
    >
      <h3 className="text-sm font-semibold text-fg">
        {`${notice.subtaskCount} subtasks, above the target of ${notice.target.min}–${notice.target.max}`}
      </h3>
      <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
        {notice.justification ?? 'No justification was given.'}
      </p>
      {notice.suggestMilestones && <p>Consider splitting this plan into milestones.</p>}
    </section>
  )
}
