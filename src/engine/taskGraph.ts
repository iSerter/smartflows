import type { TaskGraphArtifact, SubtaskNode } from '../schemas/artifacts'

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
  /** Landed subtasks: returned unchanged. A non-empty set selects amend-mode placement. */
  frozenSubtaskIds?: ReadonlySet<string>
  /**
   * Unlanded subtasks the amend did not touch. They keep their wave, even inside a partly
   * landed one, unless a dependency forces them later. Used only with `frozenSubtaskIds`.
   */
  retainedSubtaskIds?: ReadonlySet<string>
}

/**
 * Validates acyclic dependencies, Wave-0 contract ordering, and automatically
 * serializes any subtasks scheduled in parallel whose `ownedPaths` overlap (§3.1 step 5).
 */
export function validateAndNormalizeTaskGraph(
  rawSubtasks: SubtaskNode[],
  opts?: TaskGraphNormalizeOptions
): {
  subtasks: SubtaskNode[]
  autoSerializedOverlaps: AutoSerializedOverlaps
} {
  if (rawSubtasks.length === 0) {
    throw new Error('Task graph must contain at least one subtask.')
  }
  if (opts?.frozenSubtaskIds && opts.frozenSubtaskIds.size > 0) {
    return normalizeAroundFrozen(rawSubtasks, opts.frozenSubtaskIds, opts.retainedSubtaskIds ?? new Set())
  }

  const subtasks: SubtaskNode[] = rawSubtasks.map((t) => ({
    ...t,
    dependsOn: [...new Set(t.dependsOn.filter((d) => d !== t.id))]
  }))

  const byId = indexSubtasksOrThrow(subtasks)

  // Ensure all non-Wave-0 subtasks depend on Wave-0 shared contract subtasks if any exist
  const wave0ContractIds = subtasks.filter((t) => t.isSharedContractWave0 || t.wave === 0).map((t) => t.id)
  if (wave0ContractIds.length > 0) {
    const wave0Set = new Set(wave0ContractIds)
    for (const t of subtasks) {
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
  const topoOrder = topologicalSortOrThrow(subtasks, byId)
  recomputeWaves(topoOrder, byId)

  return serializeOverlaps(subtasks, byId, topoOrder, recomputeWaves)
}

/**
 * Amend-mode normalization. Landed work already exists, so frozen nodes gain no edges
 * and overlap with them needs no serialization.
 */
function normalizeAroundFrozen(
  rawSubtasks: SubtaskNode[],
  frozenIds: ReadonlySet<string>,
  retainedIds: ReadonlySet<string>
): ReturnType<typeof validateAndNormalizeTaskGraph> {
  const isFrozen = (t: SubtaskNode) => frozenIds.has(t.id)
  const isRetained = (t: SubtaskNode) => retainedIds.has(t.id)

  const subtasks: SubtaskNode[] = rawSubtasks.map((t) =>
    isFrozen(t) ? { ...t } : { ...t, dependsOn: [...new Set(t.dependsOn.filter((d) => d !== t.id))] }
  )
  const byId = indexSubtasksOrThrow(subtasks)

  for (const id of frozenIds) {
    const node = byId.get(id)
    if (!node) throw new Error(`Landed subtask '${id}' is missing from the task graph.`)
    const unlanded = node.dependsOn.find((dep) => !frozenIds.has(dep))
    if (unlanded) {
      throw new Error(`Landed subtask '${id}' cannot depend on unlanded subtask '${unlanded}'.`)
    }
  }
  topologicalSortOrThrow(subtasks, byId)

  const unlandedSubtasks = subtasks.filter((t) => !isFrozen(t))
  const firstNewWave = Math.max(...subtasks.filter(isFrozen).map((t) => t.wave)) + 1
  for (const t of unlandedSubtasks) {
    if (isRetained(t)) continue
    t.wave = t.isSharedContractWave0 ? firstNewWave : Math.max(t.wave, firstNewWave)
  }

  const contracts = unlandedSubtasks.filter((t) => t.isSharedContractWave0)
  for (const contract of contracts) {
    for (const t of unlandedSubtasks) {
      if (t.isSharedContractWave0 || t.dependsOn.includes(contract.id)) continue
      if (isRetained(t) && t.wave < contract.wave) continue
      // The contract may itself build on `t`; an edge back would be a cycle of our making.
      if (dependsTransitively(contract, t.id, byId)) continue
      t.dependsOn.push(contract.id)
    }
  }

  const recompute = (order: SubtaskNode[]): void => {
    for (const t of order) {
      if (isFrozen(t)) continue
      for (const dep of t.dependsOn) t.wave = Math.max(t.wave, byId.get(dep)!.wave + 1)
    }
  }
  const topoOrder = topologicalSortOrThrow(subtasks, byId)
  recompute(topoOrder)

  return serializeOverlaps(subtasks, byId, topoOrder, recompute, frozenIds, retainedIds)
}

function indexSubtasksOrThrow(subtasks: SubtaskNode[]): Map<string, SubtaskNode> {
  const byId = new Map<string, SubtaskNode>()
  for (const t of subtasks) {
    if (byId.has(t.id)) {
      throw new Error(`Duplicate subtask ID '${t.id}' in task graph.`)
    }
    byId.set(t.id, t)
  }

  for (const t of subtasks) {
    for (const dep of t.dependsOn) {
      if (!byId.has(dep)) {
        throw new Error(`Subtask '${t.id}' dependsOn unknown subtask '${dep}'.`)
      }
    }
  }
  return byId
}

function dependsTransitively(from: SubtaskNode, targetId: string, byId: Map<string, SubtaskNode>): boolean {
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

/** Auto-serializes subtasks in the same wave that declare overlapping `ownedPaths`. */
function serializeOverlaps(
  subtasks: SubtaskNode[],
  byId: Map<string, SubtaskNode>,
  initialOrder: SubtaskNode[],
  recompute: (order: SubtaskNode[], byId: Map<string, SubtaskNode>) => void,
  frozenIds: ReadonlySet<string> = new Set(),
  retainedIds: ReadonlySet<string> = new Set()
): { subtasks: SubtaskNode[]; autoSerializedOverlaps: AutoSerializedOverlaps } {
  let topoOrder = initialOrder
  const autoSerializedOverlaps: AutoSerializedOverlaps = []
  // Untouched subtasks go first, so an amend moves the new work rather than the old.
  const rank = (t: SubtaskNode) => (retainedIds.has(t.id) ? 0 : 1)
  let changed = true
  let guard = 0
  while (changed && guard < subtasks.length * subtasks.length + 5) {
    changed = false
    guard += 1
    const byWave = new Map<number, SubtaskNode[]>()
    for (const t of topoOrder) {
      if (frozenIds.has(t.id)) continue
      const list = byWave.get(t.wave) ?? []
      list.push(t)
      byWave.set(t.wave, list)
    }

    for (const [, waveSubtasks] of [...byWave.entries()].sort((a, b) => a[0] - b[0])) {
      if (waveSubtasks.length < 2) continue
      waveSubtasks.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))
      for (let i = 0; i < waveSubtasks.length; i++) {
        for (let j = i + 1; j < waveSubtasks.length; j++) {
          const earlier = waveSubtasks[i]!
          const later = waveSubtasks[j]!
          const overlaps = findOverlappingPaths(earlier.ownedPaths, later.ownedPaths)
          if (overlaps.length > 0 && !later.dependsOn.includes(earlier.id)) {
            later.dependsOn.push(earlier.id)
            autoSerializedOverlaps.push({
              earlierSubtaskId: earlier.id,
              laterSubtaskId: later.id,
              overlappingPaths: overlaps
            })
            topoOrder = topologicalSortOrThrow(subtasks, byId)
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

  const finalSubtasks = topoOrder.sort((a, b) => a.wave - b.wave || a.id.localeCompare(b.id))
  return {
    subtasks: finalSubtasks,
    autoSerializedOverlaps
  }
}

function topologicalSortOrThrow(
  subtasks: SubtaskNode[],
  byId: Map<string, SubtaskNode>
): SubtaskNode[] {
  const state = new Map<string, 'visiting' | 'visited'>()
  const ordered: SubtaskNode[] = []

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

  for (const t of subtasks) {
    visit(t.id, [])
  }

  return ordered
}

function recomputeWaves(topoOrder: SubtaskNode[], byId: Map<string, SubtaskNode>): void {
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
