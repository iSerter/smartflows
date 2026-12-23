import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DEFAULT_TARGET_TASKS, describeTaskSizing, formatTaskSizingNotice } from './taskSizing'

const graph = (count: number, justification?: string) => ({
  tasks: Array.from({ length: count }, () => ({})),
  sizing: { targetTasks: { ...DEFAULT_TARGET_TASKS }, justification }
})
const lines = (count: number, justification?: string) =>
  formatTaskSizingNotice(describeTaskSizing(graph(count, justification))!, '01-x')

describe('task sizing', () => {
  it('gives a notice only above the target', () => {
    for (const count of [1, 2, 3, 10]) expect(describeTaskSizing(graph(count))).toBeNull()
    expect(describeTaskSizing(graph(11, ' Why. '))).toEqual({
      taskCount: 11,
      target: { min: 3, max: 10 },
      justification: 'Why.',
      suggestMilestones: false
    })
  })

  it('suggests milestones above twice the maximum', () => {
    expect(describeTaskSizing(graph(20))!.suggestMilestones).toBe(false)
    expect(describeTaskSizing(graph(21))!.suggestMilestones).toBe(true)
  })

  it('gives no notice for a graph without a saved target', () => {
    expect(describeTaskSizing({ tasks: graph(37).tasks })).toBeNull()
  })

  it('formats the notice', () => {
    expect(lines(14, 'Independent adapters.')).toEqual([
      '14 tasks, above the target of 3–10.',
      'Reason: Independent adapters.',
      'Accept this result, or run `smartflows split 01-x` again.'
    ])
    expect(lines(21)).toContain('Consider splitting this plan into milestones.')
  })

  it('reports a missing or blank justification', () => {
    expect(describeTaskSizing(graph(11, '  '))!.justification).toBeNull()
    for (const text of [undefined, ' ', '\u001b[31m\u001b[0m', '\u0007']) {
      expect(lines(11, text)[1]).toBe('No justification was given.')
    }
  })

  it('removes terminal escapes, control characters and newlines', () => {
    const text = '\u001b[31mred\u001b[0m\nnext\r\nline\u0007 \u001b]0;title\u0007end\u009b2J\u007f'
    expect(lines(11, text)[1]).toBe('Reason: red next line  end 2J')
  })

  it('has no imports, so the browser bundle stays free of Zod', () => {
    const source = fs.readFileSync(new URL('./taskSizing.ts', import.meta.url), 'utf-8')
    expect(source).not.toMatch(/^\s*(?:import\b|export\b[^\n]*\bfrom\b)|\b(?:import|require)\s*\(/m)
  })
})
