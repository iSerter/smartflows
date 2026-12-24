import { expect, it } from 'vitest'
import { emptyForm, formValues, missingAgents, offerDefaults, touch } from './formDefaults'

interface Form {
  preset: string
  agents: string[]
}
const fallback: Form = { preset: 'plan-standard', agents: [] }
const standard: Form = { preset: 'plan-standard', agents: ['a', 'b'] }
const deep: Form = { preset: 'plan-deep', agents: ['a', 'b', 'c'] }

it('takes its defaults once and ignores what the data says later', () => {
  const form = offerDefaults(emptyForm<Form>(), standard)
  expect(formValues(form, fallback)).toEqual(standard)
  // The same object, so that a render with new data causes no other one.
  expect(offerDefaults(form, deep)).toBe(form)
})

it('fills only untouched fields when the data arrives late', () => {
  let form = touch(emptyForm<Form>(), { preset: 'plan-deep' })
  expect(formValues(form, fallback)).toEqual({ preset: 'plan-deep', agents: [] })
  form = offerDefaults(form, standard)
  expect(formValues(form, fallback)).toEqual({ preset: 'plan-deep', agents: ['a', 'b'] })
})

it('adds a new question and keeps the answers to the others', () => {
  let form = offerDefaults(emptyForm<Record<string, string>>(), { Q1: 'yes', Q2: 'no' })
  form = touch(form, { Q1: 'my answer' })
  form = offerDefaults(form, { Q1: 'changed', Q2: 'changed', Q3: 'new' })
  expect(formValues(form, {})).toEqual({ Q1: 'my answer', Q2: 'no', Q3: 'new' })
})

it('names selected agents that left the config', () => {
  expect(missingAgents(['a', 'x', 'b'], ['a', 'b', 'c'])).toEqual(['x'])
})
