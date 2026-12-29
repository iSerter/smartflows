import { isDeepStrictEqual } from 'node:util'
import type { TaskGraphArtifact, SubtaskNode } from '../../schemas/artifacts'
import type { AmendSplitPayload } from '../../schemas/implementation'
import { validateAndNormalizeTaskGraph } from '../taskGraph'
import { computeSubtaskSpecSha256 } from './hashing'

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
  /** Landed and unchanged subtasks. */
  keptIds: string[]
  /** Changed subtasks whose spec hash differs, so their checkpoints no longer apply. */
  staleCheckpointIds: string[]
}

export interface AmendSplitResult {
  graph: Pick<TaskGraphArtifact, 'subtasks' | 'autoSerializedOverlaps' | 'manualWork'>
  summary: AmendSplitSummary
}

/**
 * Applies a decomposer's amend payload to the current graph. Landed nodes come back
 * exactly as they were. Unchanged nodes keep their content too, but normalization may
 * still move their `wave` or add to their `dependsOn`, neither of which affects the spec hash.
 */
export function applyAmendSplit(params: {
  currentGraph: TaskGraphArtifact
  landedSubtaskIds: ReadonlySet<string>
  payload: AmendSplitPayload
}): AmendSplitResult {
  const { currentGraph, landedSubtaskIds, payload } = params
  const currentById = new Map(currentGraph.subtasks.map((t) => [t.id, t]))
  for (const id of landedSubtaskIds) {
    if (!currentById.has(id)) {
      throw new Error(`Landed subtask '${id}' is missing from the current task graph.`)
    }
  }

  const problems = findPayloadProblems(currentById, landedSubtaskIds, payload)
  if (problems.length > 0) throw new AmendSplitError(problems)

  const changedById = new Map(
    payload.changed
      .filter((t) => !isDeepStrictEqual(t, currentById.get(t.id)))
      .map((t) => [t.id, t])
  )
  const removed = new Set(payload.removedIds)
  const surviving = currentGraph.subtasks.filter((t) => !removed.has(t.id))
  const kept = surviving.filter((t) => !changedById.has(t.id))
  const merged = [...surviving.map((t) => changedById.get(t.id) ?? t), ...payload.added]

  let normalized: ReturnType<typeof validateAndNormalizeTaskGraph>
  try {
    normalized = validateAndNormalizeTaskGraph(structuredClone(merged), {
      frozenSubtaskIds: landedSubtaskIds,
      retainedSubtaskIds: new Set(kept.filter((t) => !landedSubtaskIds.has(t.id)).map((t) => t.id))
    })
  } catch (err) {
    throw new AmendSplitError([err instanceof Error ? err.message : String(err)])
  }

  const finalById = new Map(normalized.subtasks.map((t) => [t.id, t]))
  const priorOverlaps = currentGraph.autoSerializedOverlaps.filter(
    (o) =>
      finalById.has(o.earlierSubtaskId) &&
      finalById.get(o.laterSubtaskId)?.dependsOn.includes(o.earlierSubtaskId)
  )

  // By path: a returned entry replaces the saved one, and an omitted one is never dropped.
  const manualWork = new Map(
    [...(currentGraph.manualWork ?? []), ...payload.manualWork].map((w) => [w.path, w])
  )

  return {
    graph: {
      subtasks: normalized.subtasks,
      autoSerializedOverlaps: [
        ...structuredClone(priorOverlaps),
        ...normalized.autoSerializedOverlaps
      ],
      manualWork: [...manualWork.values()]
    },
    summary: {
      changedIds: [...changedById.keys()],
      addedIds: payload.added.map((t) => t.id),
      removedIds: [...payload.removedIds],
      keptIds: kept.map((t) => t.id),
      staleCheckpointIds: [...changedById.values()]
        .filter((t) => computeSubtaskSpecSha256(t) !== computeSubtaskSpecSha256(currentById.get(t.id)!))
        .map((t) => t.id)
    }
  }
}

function findPayloadProblems(
  currentById: ReadonlyMap<string, SubtaskNode>,
  landedSubtaskIds: ReadonlySet<string>,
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
      problems.push(`Subtask '${id}' is classified more than once (${lists.join(', ')}); list it exactly once.`)
    }
    for (const list of new Set(lists)) {
      if (list === 'added') {
        if (currentById.has(id)) {
          problems.push(
            `Added subtask '${id}' reuses the ID of ${landedSubtaskIds.has(id) ? 'a landed' : 'an existing'} subtask; give new work an unused ID.`
          )
        }
      } else if (!currentById.has(id)) {
        problems.push(
          `Subtask '${id}' in ${list} does not exist in the current graph${list === 'changed' ? "; put new subtasks in 'added'" : ''}.`
        )
      } else if (landedSubtaskIds.has(id) && list !== 'unchangedIds') {
        problems.push(
          `Subtask '${id}' has already landed and cannot appear in ${list}; add a follow-up subtask with a new ID instead.`
        )
      }
    }
  }

  for (const id of currentById.keys()) {
    if (!landedSubtaskIds.has(id) && !placements.has(id)) {
      problems.push(
        `Unlanded subtask '${id}' is not classified; list it in changed, removedIds or unchangedIds.`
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
          `Removed subtask '${dep}' is still needed by '${t.id}'; keep '${dep}' or list '${t.id}' in changed without that dependency.`
        )
      } else if (!knownIds.has(dep)) {
        problems.push(`Subtask '${t.id}' depends on unknown subtask '${dep}'.`)
      }
    }
  }
  return problems
}
