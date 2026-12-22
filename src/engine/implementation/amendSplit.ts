import { isDeepStrictEqual } from 'node:util'
import type { TaskGraphArtifact, TaskNode } from '../../schemas/artifacts'
import type { AmendSplitPayload } from '../../schemas/implementation'
import { validateAndNormalizeTaskGraph } from '../taskGraph'
import { computeTaskSpecSha256 } from './hashing'

/** The decomposer's payload is unusable. `problems` lists everything one retry must fix. */
export class AmendSplitError extends Error {
  constructor(readonly problems: string[]) {
    super(`Amend split rejected:\n${problems.map((p) => `- ${p}`).join('\n')}`)
    this.name = 'AmendSplitError'
  }
}

export interface AmendSplitSummary {
  changedIds: string[]
  addedIds: string[]
  removedIds: string[]
  /** Landed and unchanged tasks. */
  keptIds: string[]
  /** Changed tasks whose spec hash differs, so their checkpoints no longer apply. */
  staleCheckpointIds: string[]
}

export interface AmendSplitResult {
  graph: Pick<TaskGraphArtifact, 'tasks' | 'autoSerializedOverlaps'>
  summary: AmendSplitSummary
}

/**
 * Applies a decomposer's amend payload to the current graph. Landed nodes come back
 * exactly as they were. Unchanged nodes keep their content too, but normalization may
 * still move their `wave` or add to their `dependsOn`, neither of which affects the spec hash.
 */
export function applyAmendSplit(params: {
  currentGraph: TaskGraphArtifact
  landedTaskIds: ReadonlySet<string>
  payload: AmendSplitPayload
}): AmendSplitResult {
  const { currentGraph, landedTaskIds, payload } = params
  const currentById = new Map(currentGraph.tasks.map((t) => [t.id, t]))
  for (const id of landedTaskIds) {
    if (!currentById.has(id)) {
      throw new Error(`Landed task '${id}' is missing from the current task graph.`)
    }
  }

  const problems = findPayloadProblems(currentById, landedTaskIds, payload)
  if (problems.length > 0) throw new AmendSplitError(problems)

  const changedById = new Map(
    payload.changed
      .filter((t) => !isDeepStrictEqual(t, currentById.get(t.id)))
      .map((t) => [t.id, t])
  )
  const removed = new Set(payload.removedIds)
  const surviving = currentGraph.tasks.filter((t) => !removed.has(t.id))
  const kept = surviving.filter((t) => !changedById.has(t.id))
  const merged = [...surviving.map((t) => changedById.get(t.id) ?? t), ...payload.added]

  let normalized: ReturnType<typeof validateAndNormalizeTaskGraph>
  try {
    normalized = validateAndNormalizeTaskGraph(structuredClone(merged), {
      frozenTaskIds: landedTaskIds,
      retainedTaskIds: new Set(kept.filter((t) => !landedTaskIds.has(t.id)).map((t) => t.id))
    })
  } catch (err) {
    throw new AmendSplitError([err instanceof Error ? err.message : String(err)])
  }

  const finalById = new Map(normalized.tasks.map((t) => [t.id, t]))
  const priorOverlaps = currentGraph.autoSerializedOverlaps.filter(
    (o) =>
      finalById.has(o.earlierTaskId) &&
      finalById.get(o.laterTaskId)?.dependsOn.includes(o.earlierTaskId)
  )

  return {
    graph: {
      tasks: normalized.tasks,
      autoSerializedOverlaps: [
        ...structuredClone(priorOverlaps),
        ...normalized.autoSerializedOverlaps
      ]
    },
    summary: {
      changedIds: [...changedById.keys()],
      addedIds: payload.added.map((t) => t.id),
      removedIds: [...payload.removedIds],
      keptIds: kept.map((t) => t.id),
      staleCheckpointIds: [...changedById.values()]
        .filter((t) => computeTaskSpecSha256(t) !== computeTaskSpecSha256(currentById.get(t.id)!))
        .map((t) => t.id)
    }
  }
}

function findPayloadProblems(
  currentById: ReadonlyMap<string, TaskNode>,
  landedTaskIds: ReadonlySet<string>,
  payload: AmendSplitPayload
): string[] {
  const problems: string[] = []
  const placements = new Map<string, string[]>()
  const place = (id: string, list: string) =>
    placements.set(id, [...(placements.get(id) ?? []), list])
  payload.changed.forEach((t) => place(t.id, 'changed'))
  payload.added.forEach((t) => place(t.id, 'added'))
  payload.removedIds.forEach((id) => place(id, 'removedIds'))
  payload.unchangedIds.forEach((id) => place(id, 'unchangedIds'))

  for (const [id, lists] of placements) {
    if (lists.length > 1) {
      problems.push(`Task '${id}' is classified more than once (${lists.join(', ')}); list it exactly once.`)
    }
    for (const list of new Set(lists)) {
      if (list === 'added') {
        if (currentById.has(id)) {
          problems.push(
            `Added task '${id}' reuses the ID of ${landedTaskIds.has(id) ? 'a landed' : 'an existing'} task; give new work an unused ID.`
          )
        }
      } else if (!currentById.has(id)) {
        problems.push(
          `Task '${id}' in ${list} does not exist in the current graph${list === 'changed' ? "; put new tasks in 'added'" : ''}.`
        )
      } else if (landedTaskIds.has(id) && list !== 'unchangedIds') {
        problems.push(
          `Task '${id}' has already landed and cannot appear in ${list}; add a follow-up task with a new ID instead.`
        )
      }
    }
  }

  for (const id of currentById.keys()) {
    if (!landedTaskIds.has(id) && !placements.has(id)) {
      problems.push(
        `Unlanded task '${id}' is not classified; list it in changed, removedIds or unchangedIds.`
      )
    }
  }

  const removed = new Set(payload.removedIds)
  const replaced = new Set(payload.changed.map((t) => t.id))
  const remaining = [
    ...[...currentById.values()].filter((t) => !removed.has(t.id) && !replaced.has(t.id)),
    ...payload.changed,
    ...payload.added
  ]
  const knownIds = new Set([...currentById.keys(), ...remaining.map((t) => t.id)])
  for (const t of remaining) {
    for (const dep of new Set(t.dependsOn)) {
      if (removed.has(dep)) {
        problems.push(
          `Removed task '${dep}' is still needed by '${t.id}'; keep '${dep}' or list '${t.id}' in changed without that dependency.`
        )
      } else if (!knownIds.has(dep)) {
        problems.push(`Task '${t.id}' depends on unknown task '${dep}'.`)
      }
    }
  }
  return problems
}
