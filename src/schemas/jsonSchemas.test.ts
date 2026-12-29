import { describe, expect, it } from 'vitest'
import { SubtaskIdSchema } from './artifacts'
import { AMEND_SPLIT_OUTPUT_JSON_SCHEMA, TASK_GRAPH_OUTPUT_JSON_SCHEMA } from './jsonSchemas'

describe('split output schemas', () => {
  // Strict structured output rejects a property that `required` does not list.
  it.each([
    ['initial split', TASK_GRAPH_OUTPUT_JSON_SCHEMA],
    ['amend split', AMEND_SPLIT_OUTPUT_JSON_SCHEMA],
    ['subtask node', TASK_GRAPH_OUTPUT_JSON_SCHEMA.properties.subtasks.items],
    ['added node', AMEND_SPLIT_OUTPUT_JSON_SCHEMA.properties.added.items],
    ['changed node', AMEND_SPLIT_OUTPUT_JSON_SCHEMA.properties.changed.items]
  ])('lists every property of the %s as required', (_name, schema) => {
    expect([...schema.required].sort()).toEqual(Object.keys(schema.properties).sort())
    expect(schema.additionalProperties).toBe(false)
  })

  it('allows an empty size justification', () => {
    for (const schema of [TASK_GRAPH_OUTPUT_JSON_SCHEMA, AMEND_SPLIT_OUTPUT_JSON_SCHEMA]) {
      expect(schema.properties.sizeJustification).toEqual({ type: 'string' })
    }
  })

  it('requires a manual work list with closed items', () => {
    for (const schema of [TASK_GRAPH_OUTPUT_JSON_SCHEMA, AMEND_SPLIT_OUTPUT_JSON_SCHEMA]) {
      expect(schema.required).toContain('manualWork')
      const { items } = schema.properties.manualWork
      expect(items.additionalProperties).toBe(false)
      expect(items.required).toEqual(Object.keys(items.properties))
      expect(items.required).toEqual(['path', 'instructions'])
    }
  })

  it.each([
    ['T01', true], ['T09', true], ['T100', true],
    ['T1', false], ['../T01', false], ['S01', false], ['T01/x', false], ['t01', false], ['T01\n', false]
  ])('accepts the subtask ID %j: %s, in Zod and in the JSON Schema', (id, valid) => {
    const { pattern } = TASK_GRAPH_OUTPUT_JSON_SCHEMA.properties.subtasks.items.properties.id
    expect(SubtaskIdSchema.safeParse(id).success).toBe(valid)
    expect(new RegExp(pattern).test(id)).toBe(valid)
  })
})
