/**
 * Which waves get an integration review, shared by the engine, the CLI and the browser.
 * Keep this file free of imports: the Web UI loads it.
 */

export interface WaveReviewConfig {
  integration: { reviewWaves: 'every' | 'final' | 'multi-and-final' }
}

export interface WaveGraph {
  subtasks: ReadonlyArray<{ wave: number }>
}

/** Wave numbers in use, ascending. They may have gaps. */
function waveNumbers(graph: WaveGraph): number[] {
  return [...new Set(graph.subtasks.map((s) => s.wave))].sort((a, b) => a - b)
}

export function shouldReviewWave(config: WaveReviewConfig, graph: WaveGraph, wave: number): boolean {
  const mode = config.integration.reviewWaves
  if (mode === 'every' || wave === waveNumbers(graph).at(-1)) return true
  return mode === 'multi-and-final' && graph.subtasks.filter((s) => s.wave === wave).length >= 2
}

/** The wave and all directly preceding waves that were not reviewed, ascending. */
export function coveredWaves(config: WaveReviewConfig, graph: WaveGraph, wave: number): number[] {
  const covered = [wave]
  const earlier = waveNumbers(graph).filter((w) => w < wave)
  for (let i = earlier.length - 1; i >= 0; i -= 1) {
    if (shouldReviewWave(config, graph, earlier[i]!)) break
    covered.unshift(earlier[i]!)
  }
  return covered
}

const compareIds = (a: string, b: string): number => a.localeCompare(b, 'en', { numeric: true })

/** Longer first, then the chain with the lower IDs, compared from its start. */
function compareChains(a: readonly string[], b: readonly string[]): number {
  if (a.length !== b.length) return b.length - a.length
  for (let i = 0; i < a.length; i += 1) {
    const order = compareIds(a[i]!, b[i]!)
    if (order !== 0) return order
  }
  return 0
}

/**
 * Subtask IDs of the longest `dependsOn` path, the first dependency first. Unknown
 * dependencies and edges that close a cycle are ignored.
 */
export function longestChain(
  subtasks: ReadonlyArray<{ id: string; dependsOn: readonly string[] }>
): string[] {
  const byId = new Map(subtasks.map((s) => [s.id, s]))
  const chains = new Map<string, string[]>()
  const open = new Set<string>()

  const chainEndingAt = (id: string): string[] => {
    const known = chains.get(id)
    if (known) return known
    open.add(id)
    let best: string[] = []
    for (const dep of [...byId.get(id)!.dependsOn].sort(compareIds)) {
      if (!byId.has(dep) || open.has(dep)) continue
      const chain = chainEndingAt(dep)
      if (compareChains(chain, best) < 0) best = chain
    }
    open.delete(id)
    const result = [...best, id]
    chains.set(id, result)
    return result
  }

  let longest: string[] = []
  for (const id of [...byId.keys()].sort(compareIds)) {
    const chain = chainEndingAt(id)
    if (compareChains(chain, longest) < 0) longest = chain
  }
  return longest
}
