import { describe, expect, it } from 'vitest'
import { WORD_DIFF_LINE_LIMIT, computeDiffModel } from './diffModel'

describe('diffModel', () => {
  it('aligns unified and split diffs, computes word marks, and collapses unchanged runs > 6 lines', () => {
    const unchanged = Array.from({ length: 12 }, (_, i) => `same line ${i + 1}`)
    const left = [...unchanged, 'hello old world'].join('\n') + '\n'
    const right = [...unchanged, 'hello new world'].join('\n') + '\n'

    const res = computeDiffModel(left, right)
    expect(res.hasChanges).toBe(true)
    expect(res.addedLines).toBe(1)
    expect(res.removedLines).toBe(1)
    expect(res.wordHighlightsEnabled).toBe(true)

    const collapsed = res.unifiedBlocks.filter((b) => b.kind === 'collapsed')
    expect(collapsed).toHaveLength(1)
    expect(collapsed[0]!.kind === 'collapsed' && collapsed[0]!.count).toBe(8)

    const splitChangeBlock = res.splitBlocks.find(
      (b) => b.kind === 'rows' && b.rows.some((r) => r.kind === 'change')
    )
    expect(splitChangeBlock && splitChangeBlock.kind === 'rows').toBe(true)
    if (splitChangeBlock && splitChangeBlock.kind === 'rows') {
      const changeRow = splitChangeBlock.rows.find((r) => r.kind === 'change')!
      expect(changeRow.left.segments?.some((s) => s.highlighted && s.text.includes('old'))).toBe(true)
      expect(changeRow.right.segments?.some((s) => s.highlighted && s.text.includes('new'))).toBe(true)
    }
  })

  it('enables word highlights at exactly 500 changed lines and disables them at 501', () => {
    const left500 = Array.from({ length: 250 }, (_, i) => `old ${i}`).join('\n')
    const right500 = Array.from({ length: 250 }, (_, i) => `new ${i}`).join('\n')
    const res500 = computeDiffModel(left500, right500)
    expect(res500.changedLines).toBe(WORD_DIFF_LINE_LIMIT)
    expect(res500.wordHighlightsEnabled).toBe(true)

    const right501 = Array.from({ length: 251 }, (_, i) => `new ${i}`).join('\n')
    const res501 = computeDiffModel(left500, right501)
    expect(res501.changedLines).toBe(WORD_DIFF_LINE_LIMIT + 1)
    expect(res501.wordHighlightsEnabled).toBe(false)
  })
})
