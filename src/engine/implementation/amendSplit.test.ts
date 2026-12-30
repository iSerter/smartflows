import { describe, expect, it } from 'vitest'
import type { TaskGraphArtifact, SubtaskNode } from '../../schemas/artifacts'
import { AmendSplitPayloadSchema, type AmendSplitPayload } from '../../schemas/implementation'
import { AmendSplitError, applyAmendSplit } from './amendSplit'

function node(id: string, wave: number, dependsOn: string[] = [], extra: Partial<SubtaskNode> = {}): SubtaskNode {
  return {
    id,
    slug: id.toLowerCase(),
    title: `Subtask ${id}`,
    wave,
    isSharedContractWave0: false,
    dependsOn,
    ownedPaths: [`src/${id}.ts`],
    verifyCommands: ['pnpm test'],
    specMarkdown: `Spec ${id}`,
    ...extra
  }
}

/** T01 (contract) and T02 landed; T03 shares wave 1 with T02; T04 follows. */
const currentGraph = (): TaskGraphArtifact => ({
  version: 1,
  generatedAt: '2026-01-01T00:00:00.000Z',
  decomposerAgentId: 'claude',
  approvedMasterSha256: 'a'.repeat(64),
  autoSerializedOverlaps: [
    { earlierSubtaskId: 'T03', laterSubtaskId: 'T04', overlappingPaths: ['src/x.ts <-> src/x.ts'] }
  ],
  subtasks: [
    node('T01', 0, [], { isSharedContractWave0: true }),
    node('T02', 1, ['T01']),
    node('T03', 1, ['T01']),
    node('T04', 2, ['T01', 'T03'])
  ]
})
const landedSubtaskIds = new Set(['T01', 'T02'])

function amend(payload: Partial<AmendSplitPayload>, graph = currentGraph(), landed = landedSubtaskIds) {
  const result = applyAmendSplit({
    currentGraph: graph,
    landedSubtaskIds: landed,
    payload: AmendSplitPayloadSchema.parse(payload)
  })
  return { ...result, byId: Object.fromEntries(result.graph.subtasks.map((t) => [t.id, t])) }
}

function problemsOf(payload: Partial<AmendSplitPayload>): string {
  try {
    amend(payload)
  } catch (err) {
    expect(err).toBeInstanceOf(AmendSplitError)
    return (err as AmendSplitError).problems.join('\n')
  }
  throw new Error('Expected the payload to be rejected')
}

describe('applyAmendSplit', () => {
  it('returns an equal graph when nothing changes', () => {
    const graph = currentGraph()
    const { graph: next, summary } = amend({ unchangedIds: ['T01', 'T03', 'T04'] }, graph)
    expect(JSON.stringify(next.subtasks)).toBe(JSON.stringify(graph.subtasks))
    expect(next.autoSerializedOverlaps).toEqual(graph.autoSerializedOverlaps)
    expect(graph).toEqual(currentGraph())
    expect(summary).toEqual({
      changedIds: [],
      addedIds: [],
      removedIds: [],
      keptIds: ['T01', 'T02', 'T03', 'T04'],
      staleCheckpointIds: []
    })
  })

  it('merges changes and reports stale checkpoints only when the spec hash moved', () => {
    const { byId, summary, graph } = amend({
      changed: [
        node('T03', 1, ['T01'], { specMarkdown: 'New spec' }),
        node('T04', 2, ['T01'])
      ],
      added: [node('T05', 0)]
    })
    expect(summary).toEqual({
      changedIds: ['T03', 'T04'],
      addedIds: ['T05'],
      removedIds: [],
      keptIds: ['T01', 'T02'],
      staleCheckpointIds: ['T03']
    })
    expect(byId.T03).toMatchObject({ wave: 2, specMarkdown: 'New spec' })
    expect(byId.T05!.wave).toBe(2)
    expect(graph.autoSerializedOverlaps).toEqual([])
  })

  it('treats a "changed" subtask that is identical as kept', () => {
    const { summary } = amend({ changed: [node('T03', 1, ['T01'])], unchangedIds: ['T04'] })
    expect(summary.changedIds).toEqual([])
    expect(summary.keptIds).toContain('T03')
  })

  it('rejects a decomposer that rewords every subtask, naming each landed one', () => {
    const problems = problemsOf({
      changed: currentGraph().subtasks.map((t) => ({ ...t, title: `${t.title} (reworded)` }))
    })
    expect(problems).toMatch(/'T01' has already landed/)
    expect(problems).toMatch(/'T02' has already landed/)
    expect(problems).not.toMatch(/'T03'|'T04'/)
  })

  it('places a new contract after landed Wave 0 without touching landed nodes', () => {
    const graph = currentGraph()
    const { byId } = amend({
      added: [node('T05', 0, [], { isSharedContractWave0: true })],
      unchangedIds: ['T03', 'T04']
    })
    expect([byId.T01, byId.T02, byId.T03]).toEqual(graph.subtasks.slice(0, 3))
    expect(byId.T05!.wave).toBe(2)
    expect(byId.T04).toEqual({ ...graph.subtasks[3], wave: 3, dependsOn: ['T01', 'T03', 'T05'] })
  })

  it('allows a follow-up subtask on landed paths without an overlap edge', () => {
    const { byId, graph } = amend({
      added: [node('T05', 1, [], { ownedPaths: ['src/T02.ts'] })],
      unchangedIds: ['T03', 'T04']
    })
    expect(byId.T05).toMatchObject({ wave: 2, dependsOn: [] })
    expect(byId.T02).toEqual(currentGraph().subtasks[1])
    expect(graph.autoSerializedOverlaps).toHaveLength(1)
  })

  it('removes an unlanded subtask nobody needs', () => {
    const { byId, summary } = amend({ removedIds: ['T04'], unchangedIds: ['T03'] })
    expect(byId.T04).toBeUndefined()
    expect(summary.removedIds).toEqual(['T04'])
  })

  it.each<[string, Partial<AmendSplitPayload>, RegExp]>([
    ['a missing classification', { unchangedIds: ['T03'] }, /Unlanded subtask 'T04' is not classified/],
    [
      'a double classification',
      { removedIds: ['T04'], unchangedIds: ['T03', 'T04'] },
      /'T04' is classified more than once \(removedIds, unchangedIds\)/
    ],
    [
      'a landed removal',
      { removedIds: ['T02'], unchangedIds: ['T03', 'T04'] },
      /'T02' has already landed and cannot appear in removedIds/
    ],
    [
      'reuse of a landed ID',
      { added: [node('T02', 3)], unchangedIds: ['T03', 'T04'] },
      /'T02' reuses the ID of a landed subtask/
    ],
    [
      'reuse of an unlanded ID',
      { added: [node('T03', 3)], unchangedIds: ['T04'] },
      /'T03' reuses the ID of an existing subtask/
    ],
    [
      'removal of a needed subtask',
      { removedIds: ['T03'], unchangedIds: ['T04'] },
      /Removed subtask 'T03' is still needed by 'T04'/
    ],
    [
      'an unknown changed subtask',
      { changed: [node('T09', 3)], unchangedIds: ['T03', 'T04'] },
      /'T09' in changed does not exist.*'added'/
    ],
    [
      'an unknown dependency',
      { added: [node('T05', 3, ['T77'])], unchangedIds: ['T03', 'T04'] },
      /'T05' depends on unknown subtask 'T77'/
    ],
    [
      'a cycle',
      { changed: [node('T03', 1, ['T04'])], unchangedIds: ['T04'] },
      /Cycle detected in task graph/
    ]
  ])('rejects %s', (_name, payload, expected) => {
    expect(problemsOf(payload)).toMatch(expected)
  })

  it('reports corrupt landed state as an engine error, not a retryable one', () => {
    let error: unknown
    try {
      amend({ unchangedIds: ['T03', 'T04'] }, currentGraph(), new Set(['T99']))
    } catch (err) {
      error = err
    }
    expect(error).toBeInstanceOf(Error)
    expect(error).not.toBeInstanceOf(AmendSplitError)
  })
})

describe('applyAmendSplit manual work', () => {
  const entry = (path: string, instructions: string) => ({ path, instructions })
  const unchangedIds = ['T01', 'T03', 'T04']

  it('replaces a returned path, keeps a missing one and adds a new one', () => {
    const graph = {
      ...currentGraph(),
      manualWork: [entry('.mcp.json', 'old'), entry('opencode.json', 'keep')]
    }
    const result = amend({ unchangedIds, manualWork: [entry('.mcp.json', 'new'), entry('.codex/a', 'add')] }, graph)
    expect(result.graph.manualWork).toEqual([
      entry('.mcp.json', 'new'),
      entry('opencode.json', 'keep'),
      entry('.codex/a', 'add')
    ])
  })

  it('works on a graph without a list', () => {
    expect(amend({ unchangedIds }).graph.manualWork).toEqual([])
    expect(amend({ unchangedIds, manualWork: [entry('.mcp.json', 'add')] }).graph.manualWork).toEqual([
      entry('.mcp.json', 'add')
    ])
  })
})
