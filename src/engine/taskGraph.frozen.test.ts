import { describe, expect, it } from 'vitest'
import type { SubtaskNode } from '../schemas/artifacts'
import { validateAndNormalizeTaskGraph } from './taskGraph'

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
const contract = (id: string, wave: number, dependsOn: string[] = []) =>
  node(id, wave, dependsOn, { isSharedContractWave0: true })

function normalize(subtasks: SubtaskNode[], frozen: string[], retained: string[] = []) {
  const result = validateAndNormalizeTaskGraph(subtasks, {
    frozenSubtaskIds: new Set(frozen),
    retainedSubtaskIds: new Set(retained)
  })
  return { ...result, byId: Object.fromEntries(result.subtasks.map((t) => [t.id, t])) }
}

describe('validateAndNormalizeTaskGraph without frozen subtasks', () => {
  const raw = () => [
    contract('T01', 3),
    node('T02', 1, ['T02']),
    node('T03', 1, [], { ownedPaths: ['src/T02.ts'] })
  ]
  const expected = {
    subtasks: [
      contract('T01', 0),
      node('T02', 1, ['T01']),
      node('T03', 2, ['T01', 'T02'], { ownedPaths: ['src/T02.ts'] })
    ],
    autoSerializedOverlaps: [
      { earlierSubtaskId: 'T02', laterSubtaskId: 'T03', overlappingPaths: ['src/T02.ts <-> src/T02.ts'] }
    ]
  }

  it.each([
    ['no options', undefined],
    ['empty options', {}],
    ['an empty frozen set', { frozenSubtaskIds: new Set<string>() }]
  ])('keeps the original behaviour with %s', (_name, opts) => {
    expect(validateAndNormalizeTaskGraph(raw(), opts)).toEqual(expected)
  })
})

describe('validateAndNormalizeTaskGraph with frozen subtasks', () => {
  it('returns frozen nodes untouched, including values normalization would change', () => {
    const frozen = [contract('T01', 0), node('T02', 4, ['T01', 'T01'])]
    const before = structuredClone(frozen)
    const { byId } = normalize([...frozen, contract('T09', 0), node('T10', 1)], ['T01', 'T02'])
    expect([byId.T01, byId.T02]).toEqual(before)
  })

  it('puts a new contract in the first new wave, ahead of other unlanded work', () => {
    const { byId } = normalize(
      [contract('T01', 0), node('T02', 1, ['T01']), node('T03', 2, ['T02']), contract('T09', 0)],
      ['T01', 'T02']
    )
    expect(byId.T09).toMatchObject({ wave: 2, dependsOn: [] })
    expect(byId.T03).toMatchObject({ wave: 3, dependsOn: ['T02', 'T09'] })
    expect(byId.T02!.dependsOn).toEqual(['T01'])
  })

  it('does not create a cycle when a contract builds on unlanded work', () => {
    const { byId } = normalize([node('T01', 0), node('T02', 1), contract('T09', 1, ['T02'])], ['T01'])
    expect(byId.T02).toMatchObject({ wave: 1, dependsOn: [] })
    expect(byId.T09!.wave).toBe(2)
  })

  it('keeps retained work inside a partly landed wave', () => {
    const t03 = node('T03', 1, ['T01'])
    const { byId } = normalize(
      [contract('T01', 0), node('T02', 1, ['T01']), t03, contract('T09', 0), node('T10', 1)],
      ['T01', 'T02'],
      ['T03']
    )
    expect(byId.T03).toEqual(t03)
    expect(byId.T09!.wave).toBe(2)
    expect(byId.T10).toMatchObject({ wave: 3, dependsOn: ['T09'] })
  })

  it('serializes unlanded overlaps but adds no edge for landed paths', () => {
    const shared = { ownedPaths: ['src/shared/**'] }
    const { byId, autoSerializedOverlaps } = normalize(
      [node('T01', 1, [], shared), node('T02', 1, [], shared), node('T03', 1, [], shared)],
      ['T01']
    )
    expect(byId.T01!.dependsOn).toEqual([])
    expect(byId.T02).toMatchObject({ wave: 2, dependsOn: [] })
    expect(byId.T03).toMatchObject({ wave: 3, dependsOn: ['T02'] })
    expect(autoSerializedOverlaps).toHaveLength(1)
  })

  it('moves new work behind retained work when they overlap', () => {
    const shared = { ownedPaths: ['src/shared.ts'] }
    const { byId } = normalize(
      [node('T01', 0), node('T02', 1, [], shared), node('T05', 1, [], shared)],
      ['T01'],
      ['T05']
    )
    expect(byId.T05).toMatchObject({ wave: 1, dependsOn: [] })
    expect(byId.T02).toMatchObject({ wave: 2, dependsOn: ['T05'] })
  })

  it.each([
    ['unknown dependency', [node('T01', 0, ['T99'])], ['T01'], /unknown subtask 'T99'/],
    ['unlanded dependency', [node('T01', 1, ['T02']), node('T02', 0)], ['T01'], /'T01' cannot depend on unlanded subtask 'T02'/],
    ['missing frozen node', [node('T01', 0)], ['T01', 'T07'], /'T07' is missing/],
    ['frozen cycle', [node('T01', 0, ['T02']), node('T02', 0, ['T01'])], ['T01', 'T02'], /Cycle detected/],
    [
      'unlanded cycle',
      [node('T01', 0), node('T02', 1, ['T03']), node('T03', 1, ['T02'])],
      ['T01'],
      /Cycle detected/
    ]
  ])('throws on %s', (_name, subtasks, frozen, error) => {
    expect(() => normalize(subtasks, frozen)).toThrow(error)
  })
})
