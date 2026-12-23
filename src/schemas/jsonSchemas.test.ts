import { describe, expect, it } from 'vitest'
import { AMEND_SPLIT_OUTPUT_JSON_SCHEMA, TASK_GRAPH_OUTPUT_JSON_SCHEMA } from './jsonSchemas'

describe('split output schemas', () => {
  // Strict structured output rejects a property that `required` does not list.
  it.each([
    ['initial split', TASK_GRAPH_OUTPUT_JSON_SCHEMA],
    ['amend split', AMEND_SPLIT_OUTPUT_JSON_SCHEMA],
    ['task node', TASK_GRAPH_OUTPUT_JSON_SCHEMA.properties.tasks.items],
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
})
