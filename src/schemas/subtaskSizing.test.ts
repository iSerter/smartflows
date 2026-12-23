import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_TARGET_SUBTASKS, describeSubtaskSizing, formatSubtaskSizingNotice } from './subtaskSizing'

const graph = (count: number, justification?: string) => ({
  subtasks: Array.from({ length: count }, () => ({})),
  sizing: { targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }, justification }
})
const lines = (count: number, justification?: string) =>
  formatSubtaskSizingNotice(describeSubtaskSizing(graph(count, justification))!, '01-x')

describe('subtask sizing', () => {
  it('gives a notice only above the target', () => {
    for (const count of [1, 2, 3, 10]) expect(describeSubtaskSizing(graph(count))).toBeNull()
    expect(describeSubtaskSizing(graph(11, ' Why. '))).toEqual({
      subtaskCount: 11,
      target: { min: 3, max: 10 },
      justification: 'Why.',
      suggestMilestones: false
    })
  })

  it('suggests milestones above twice the maximum', () => {
    expect(describeSubtaskSizing(graph(20))!.suggestMilestones).toBe(false)
    expect(describeSubtaskSizing(graph(21))!.suggestMilestones).toBe(true)
  })

  it('gives no notice for a graph without a saved target', () => {
    expect(describeSubtaskSizing({ subtasks: graph(37).subtasks })).toBeNull()
  })

  it('formats the notice', () => {
    expect(lines(14, 'Independent adapters.')).toEqual([
      '14 subtasks, above the target of 3–10.',
      'Reason: Independent adapters.',
      'Accept this result, or run `smartflows split 01-x` again.'
    ])
    expect(lines(21)).toContain('Consider splitting this plan into milestones.')
  })

  it('reports a missing or blank justification', () => {
    expect(describeSubtaskSizing(graph(11, '  '))!.justification).toBeNull()
    for (const text of [undefined, ' ', '\u001b[31m\u001b[0m', '\u0007']) {
      expect(lines(11, text)[1]).toBe('No justification was given.')
    }
  })

  it('removes terminal escapes, control characters and newlines', () => {
    const text = '\u001b[31mred\u001b[0m\nnext\r\nline\u0007 \u001b]0;title\u0007end\u009b2J\u007f'
    expect(lines(11, text)[1]).toBe('Reason: red next line  end 2J')
  })

  it('has no imports, so the browser bundle stays free of Zod', () => {
    const source = fs.readFileSync(new URL('./subtaskSizing.ts', import.meta.url), 'utf-8')
    expect(source).not.toMatch(/^\s*(?:import\b|export\b[^\n]*\bfrom\b)|\b(?:import|require)\s*\(/m)
  })
})
