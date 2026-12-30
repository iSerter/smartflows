import { describe, expect, it } from 'vitest'
import { coveredWaves, longestChain, shouldReviewWave, type WaveReviewConfig } from './waves'

type Mode = WaveReviewConfig['integration']['reviewWaves']

const config = (reviewWaves: Mode): WaveReviewConfig => ({ integration: { reviewWaves } })
const graph = (...waves: number[]) => ({ subtasks: waves.map((wave) => ({ wave })) })

describe('shouldReviewWave and coveredWaves', () => {
  // Waves 1, 2, 4, 7 and 9: wave 4 has two subtasks, and the numbers have gaps.
  const gaps = graph(9, 4, 1, 2, 4, 7)

  it.each<[Mode, number, boolean, number[]]>([
    ['every', 1, true, [1]],
    ['every', 4, true, [4]],
    ['every', 9, true, [9]],
    ['final', 1, false, [1]],
    ['final', 4, false, [1, 2, 4]],
    ['final', 9, true, [1, 2, 4, 7, 9]],
    ['multi-and-final', 1, false, [1]],
    ['multi-and-final', 2, false, [1, 2]],
    ['multi-and-final', 4, true, [1, 2, 4]],
    ['multi-and-final', 7, false, [7]],
    ['multi-and-final', 9, true, [7, 9]]
  ])('%s, wave %i: reviewed %s, covers %j', (mode, wave, reviewed, covered) => {
    expect(shouldReviewWave(config(mode), gaps, wave)).toBe(reviewed)
    expect(coveredWaves(config(mode), gaps, wave)).toEqual(covered)
  })

  it.each<Mode>(['every', 'final', 'multi-and-final'])('reviews the only wave with %s', (mode) => {
    for (const single of [graph(0), graph(3, 3)]) {
      const wave = single.subtasks[0]!.wave
      expect(shouldReviewWave(config(mode), single, wave)).toBe(true)
      expect(coveredWaves(config(mode), single, wave)).toEqual([wave])
    }
  })
})

describe('longestChain', () => {
  const node = (id: string, ...dependsOn: string[]) => ({ id, dependsOn })

  it('returns the longest path from its first dependency', () => {
    const subtasks = [node('T04', 'T03'), node('T01'), node('T03', 'T02'), node('T02'), node('T05')]
    expect(longestChain(subtasks)).toEqual(['T02', 'T03', 'T04'])
  })

  it('picks the lower IDs on ties, whatever the order', () => {
    const subtasks = [
      node('T100', 'T99'),
      node('T99'),
      node('T04', 'T03', 'T02'),
      node('T03'),
      node('T02')
    ]
    expect(longestChain(subtasks)).toEqual(['T02', 'T04'])
    expect(longestChain([...subtasks].reverse())).toEqual(['T02', 'T04'])
  })

  it('handles no subtasks, unknown dependencies and cycles', () => {
    expect(longestChain([])).toEqual([])
    expect(longestChain([node('T01', 'T09')])).toEqual(['T01'])
    expect(longestChain([node('T01', 'T02'), node('T02', 'T01')])).toHaveLength(2)
  })
})
