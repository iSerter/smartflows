/**
 * Soft sizing target for `smartflows split`, shared by the engine, the CLI and the browser.
 * Keep this file free of imports: the Web UI loads it, and Zod must stay out of that bundle.
 */

export interface TargetTasks {
  min: number
  max: number
}

export const DEFAULT_TARGET_TASKS: Readonly<TargetTasks> = Object.freeze({ min: 3, max: 10 })

export interface TaskSizingNotice {
  taskCount: number
  target: TargetTasks
  justification: string | null
  /** The split is more than twice the maximum. */
  suggestMilestones: boolean
}

/** Returns null when the graph is within its target or has no saved target. */
export function describeTaskSizing(graph: {
  tasks: readonly unknown[]
  sizing?: { targetTasks: TargetTasks; justification?: string }
}): TaskSizingNotice | null {
  if (!graph.sizing) return null
  const { targetTasks, justification } = graph.sizing
  const taskCount = graph.tasks.length
  if (taskCount <= targetTasks.max) return null
  return {
    taskCount,
    target: { min: targetTasks.min, max: targetTasks.max },
    justification: justification?.trim() || null,
    suggestMilestones: taskCount > 2 * targetTasks.max
  }
}

const ANSI_ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g

/** Terminal-safe lines for the CLI. The justification is agent-written, so it is cleaned here. */
export function formatTaskSizingNotice(notice: TaskSizingNotice, slug: string): string[] {
  const reason = (notice.justification ?? '')
    .replace(ANSI_ESCAPES, '')
    .replace(CONTROL_CHARACTERS, ' ')
    .trim()
  return [
    `${notice.taskCount} tasks, above the target of ${notice.target.min}–${notice.target.max}.`,
    reason ? `Reason: ${reason}` : 'No justification was given.',
    ...(notice.suggestMilestones ? ['Consider splitting this plan into milestones.'] : []),
    `Accept this result, or run \`smartflows split ${slug}\` again.`
  ]
}
