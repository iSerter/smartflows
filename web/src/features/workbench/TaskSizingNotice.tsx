import React from 'react'
import { describeTaskSizing } from '../../../../src/schemas/taskSizing'

/** Shown when a split went over its soft target. The justification is agent-written plain text. */
export function TaskSizingNotice({ graph }: { graph: Parameters<typeof describeTaskSizing>[0] }) {
  const notice = describeTaskSizing(graph)
  if (!notice) return null
  return (
    <section
      aria-label="Task count above target"
      className="space-y-1.5 rounded-2xl border border-attention-border/40 bg-attention-bg/45 p-4 text-xs text-fg-secondary"
    >
      <h3 className="text-sm font-semibold text-fg">
        {`${notice.taskCount} tasks, above the target of ${notice.target.min}–${notice.target.max}`}
      </h3>
      <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
        {notice.justification ?? 'No justification was given.'}
      </p>
      {notice.suggestMilestones && <p>Consider splitting this plan into milestones.</p>}
    </section>
  )
}
