import type { TaskGraphArtifact, TaskNode } from '../schemas/artifacts'

function normalizePathPrefix(pattern: string): string {
  return pattern
    .trim()
    .replace(/^\.\//, '')
    .replace(/\/+\*\*.*$/, '')
    .replace(/\/+\*.*$/, '')
    .replace(/\*.*$/, '')
    .replace(/\/+$/, '')
}

/**
 * Conservatively checks whether two `ownedPaths` patterns (`src/engine/**`,
 * `src/engine/locks.ts`, `package.json`, etc.) can touch the same file.
 */
export function doOwnedPathsOverlap(aPattern: string, bPattern: string): boolean {
  const aRaw = aPattern.trim().replace(/^\.\//, '')
  const bRaw = bPattern.trim().replace(/^\.\//, '')
  if (aRaw === bRaw) return true
  if (aRaw === '*' || aRaw === '**' || aRaw === '**/*' || bRaw === '*' || bRaw === '**' || bRaw === '**/*') {
    return true
  }

  const aIsGlob = aRaw.includes('*') || aPattern.trim().endsWith('/')
  const bIsGlob = bRaw.includes('*') || bPattern.trim().endsWith('/')
  const aBase = normalizePathPrefix(aRaw)
  const bBase = normalizePathPrefix(bRaw)

  if (!aBase || !bBase) return aIsGlob || bIsGlob
  if (aBase === bBase && (aIsGlob || bIsGlob)) return true
  if (aIsGlob && (bRaw === aBase || bRaw.startsWith(`${aBase}/`))) return true
  if (bIsGlob && (aRaw === bBase || aRaw.startsWith(`${bBase}/`))) return true

  return false
}

export function findOverlappingPaths(aPaths: string[], bPaths: string[]): string[] {
  const overlaps = new Set<string>()
  for (const ap of aPaths) {
    for (const bp of bPaths) {
      if (doOwnedPathsOverlap(ap, bp)) {
        overlaps.add(`${ap} <-> ${bp}`)
      }
    }
  }
  return [...overlaps]
}

type AutoSerializedOverlaps = TaskGraphArtifact['autoSerializedOverlaps']

export interface TaskGraphNormalizeOptions {
  /** Landed tasks: returned unchanged. A non-empty set selects amend-mode placement. */
  frozenTaskIds?: ReadonlySet<string>
  /**
   * Unlanded tasks the amend did not touch. They keep their wave, even inside a partly
   * landed one, unless a dependency forces them later. Used only with `frozenTaskIds`.
   */
  retainedTaskIds?: ReadonlySet<string>
}

/**
 * Validates acyclic dependencies, Wave-0 contract ordering, and automatically
 * serializes any tasks scheduled in parallel whose `ownedPaths` overlap (§3.1 step 5).
 */
export function validateAndNormalizeTaskGraph(
  rawTasks: TaskNode[],
  opts?: TaskGraphNormalizeOptions
): {
  tasks: TaskNode[]
  autoSerializedOverlaps: AutoSerializedOverlaps
} {
  if (rawTasks.length === 0) {
    throw new Error('Task graph must contain at least one task.')
  }
  if (opts?.frozenTaskIds && opts.frozenTaskIds.size > 0) {
    return normalizeAroundFrozen(rawTasks, opts.frozenTaskIds, opts.retainedTaskIds ?? new Set())
  }

  const tasks: TaskNode[] = rawTasks.map((t) => ({
    ...t,
    dependsOn: [...new Set(t.dependsOn.filter((d) => d !== t.id))]
  }))

  const byId = indexTasksOrThrow(tasks)

  // Ensure all non-Wave-0 tasks depend on Wave-0 shared contract tasks if any exist
  const wave0ContractIds = tasks.filter((t) => t.isSharedContractWave0 || t.wave === 0).map((t) => t.id)
  if (wave0ContractIds.length > 0) {
    const wave0Set = new Set(wave0ContractIds)
    for (const t of tasks) {
      if (wave0Set.has(t.id)) {
        t.wave = 0
        continue
      }
      for (const w0 of wave0ContractIds) {
        if (!t.dependsOn.includes(w0)) {
          t.dependsOn.push(w0)
        }
      }
    }
  }

  // Cycle check + initial topological wave assignment
  const topoOrder = topologicalSortOrThrow(tasks, byId)
  recomputeWaves(topoOrder, byId)

  return serializeOverlaps(tasks, byId, topoOrder, recomputeWaves)
}

/**
 * Amend-mode normalization. Landed work already exists, so frozen nodes gain no edges
 * and overlap with them needs no serialization.
 */
function normalizeAroundFrozen(
  rawTasks: TaskNode[],
  frozenIds: ReadonlySet<string>,
  retainedIds: ReadonlySet<string>
): ReturnType<typeof validateAndNormalizeTaskGraph> {
  const isFrozen = (t: TaskNode) => frozenIds.has(t.id)
  const isRetained = (t: TaskNode) => retainedIds.has(t.id)

  const tasks: TaskNode[] = rawTasks.map((t) =>
    isFrozen(t) ? { ...t } : { ...t, dependsOn: [...new Set(t.dependsOn.filter((d) => d !== t.id))] }
  )
  const byId = indexTasksOrThrow(tasks)

  for (const id of frozenIds) {
    const node = byId.get(id)
    if (!node) throw new Error(`Landed task '${id}' is missing from the task graph.`)
    const unlanded = node.dependsOn.find((dep) => !frozenIds.has(dep))
    if (unlanded) {
      throw new Error(`Landed task '${id}' cannot depend on unlanded task '${unlanded}'.`)
    }
  }
  topologicalSortOrThrow(tasks, byId)

  const unlandedTasks = tasks.filter((t) => !isFrozen(t))
  const firstNewWave = Math.max(...tasks.filter(isFrozen).map((t) => t.wave)) + 1
  for (const t of unlandedTasks) {
    if (isRetained(t)) continue
    t.wave = t.isSharedContractWave0 ? firstNewWave : Math.max(t.wave, firstNewWave)
  }

  const contracts = unlandedTasks.filter((t) => t.isSharedContractWave0)
  for (const contract of contracts) {
    for (const t of unlandedTasks) {
      if (t.isSharedContractWave0 || t.dependsOn.includes(contract.id)) continue
      if (isRetained(t) && t.wave < contract.wave) continue
      // The contract may itself build on `t`; an edge back would be a cycle of our making.
      if (dependsTransitively(contract, t.id, byId)) continue
      t.dependsOn.push(contract.id)
    }
  }

  const recompute = (order: TaskNode[]): void => {
    for (const t of order) {
      if (isFrozen(t)) continue
      for (const dep of t.dependsOn) t.wave = Math.max(t.wave, byId.get(dep)!.wave + 1)
    }
  }
  const topoOrder = topologicalSortOrThrow(tasks, byId)
  recompute(topoOrder)

  return serializeOverlaps(tasks, byId, topoOrder, recompute, frozenIds, retainedIds)
}

function indexTasksOrThrow(tasks: TaskNode[]): Map<string, TaskNode> {
  const byId = new Map<string, TaskNode>()
  for (const t of tasks) {
    if (byId.has(t.id)) {
      throw new Error(`Duplicate task ID '${t.id}' in task graph.`)
    }
    byId.set(t.id, t)
  }

  for (const t of tasks) {
    for (const dep of t.dependsOn) {
      if (!byId.has(dep)) {
        throw new Error(`Task '${t.id}' dependsOn unknown task '${dep}'.`)
      }
    }
  }
  return byId
}

function dependsTransitively(from: TaskNode, targetId: string, byId: Map<string, TaskNode>): boolean {
  const seen = new Set<string>()
  const pending = [...from.dependsOn]
  while (pending.length > 0) {
    const id = pending.pop()!
    if (id === targetId) return true
    if (seen.has(id)) continue
    seen.add(id)
    pending.push(...byId.get(id)!.dependsOn)
  }
  return false
}

/** Auto-serializes tasks in the same wave that declare overlapping `ownedPaths`. */
function serializeOverlaps(
  tasks: TaskNode[],
  byId: Map<string, TaskNode>,
  initialOrder: TaskNode[],
  recompute: (order: TaskNode[], byId: Map<string, TaskNode>) => void,
  frozenIds: ReadonlySet<string> = new Set(),
  retainedIds: ReadonlySet<string> = new Set()
): { tasks: TaskNode[]; autoSerializedOverlaps: AutoSerializedOverlaps } {
  let topoOrder = initialOrder
  const autoSerializedOverlaps: AutoSerializedOverlaps = []
  // Untouched tasks go first, so an amend moves the new work rather than the old.
  const rank = (t: TaskNode) => (retainedIds.has(t.id) ? 0 : 1)
  let changed = true
  let guard = 0
  while (changed && guard < tasks.length * tasks.length + 5) {
    changed = false
    guard += 1
    const byWave = new Map<number, TaskNode[]>()
    for (const t of topoOrder) {
      if (frozenIds.has(t.id)) continue
      const list = byWave.get(t.wave) ?? []
      list.push(t)
      byWave.set(t.wave, list)
    }

    for (const [, waveTasks] of [...byWave.entries()].sort((a, b) => a[0] - b[0])) {
      if (waveTasks.length < 2) continue
      waveTasks.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
      for (let i = 0; i < waveTasks.length; i++) {
        for (let j = i + 1; j < waveTasks.length; j++) {
          const earlier = waveTasks[i]!
          const later = waveTasks[j]!
          const overlaps = findOverlappingPaths(earlier.ownedPaths, later.ownedPaths)
          if (overlaps.length > 0 && !later.dependsOn.includes(earlier.id)) {
            later.dependsOn.push(earlier.id)
            autoSerializedOverlaps.push({
              earlierTaskId: earlier.id,
              laterTaskId: later.id,
              overlappingPaths: overlaps
            })
            topoOrder = topologicalSortOrThrow(tasks, byId)
            recompute(topoOrder, byId)
            changed = true
            break
          }
        }
        if (changed) break
      }
      if (changed) break
    }
  }

  const finalTasks = topoOrder.sort((a, b) => a.wave - b.wave || a.id.localeCompare(b.id))
  return {
    tasks: finalTasks,
    autoSerializedOverlaps
  }
}

function topologicalSortOrThrow(
  tasks: TaskNode[],
  byId: Map<string, TaskNode>
): TaskNode[] {
  const state = new Map<string, 'visiting' | 'visited'>()
  const ordered: TaskNode[] = []

  const visit = (id: string, stack: string[]): void => {
    const st = state.get(id)
    if (st === 'visited') return
    if (st === 'visiting') {
      throw new Error(`Cycle detected in task graph: ${[...stack, id].join(' -> ')}`)
    }
    state.set(id, 'visiting')
    const node = byId.get(id)!
    for (const dep of node.dependsOn) {
      visit(dep, [...stack, id])
    }
    state.set(id, 'visited')
    ordered.push(node)
  }

  for (const t of tasks) {
    visit(t.id, [])
  }

  return ordered
}

function recomputeWaves(topoOrder: TaskNode[], byId: Map<string, TaskNode>): void {
  const hasWave0 = topoOrder.some((t) => t.isSharedContractWave0 || t.wave === 0)
  for (const node of topoOrder) {
    if (node.dependsOn.length === 0) {
      node.wave = node.isSharedContractWave0 ? 0 : hasWave0 && node.wave === 0 ? 0 : Math.max(node.wave, 0)
      continue
    }
    let maxDepWave = -1
    for (const depId of node.dependsOn) {
      const dep = byId.get(depId)!
      if (dep.wave > maxDepWave) maxDepWave = dep.wave
    }
    node.wave = Math.max(node.wave, maxDepWave + 1)
  }
}
