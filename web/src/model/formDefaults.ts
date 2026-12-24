import { useEffect, useState } from 'react'

export interface FormState<T extends object> {
  /** As they were when the form first had them. Later changes of the data do not count. */
  defaults: Partial<T>
  /** What the user has changed. */
  touched: Partial<T>
}

export const emptyForm = <T extends object>(): FormState<T> => ({ defaults: {}, touched: {} })

/** Adds defaults for fields that have none yet. */
export function offerDefaults<T extends object>(
  form: FormState<T>,
  defaults: Partial<T>
): FormState<T> {
  const isNew = Object.keys(defaults).some((field) => !(field in form.defaults))
  return isNew ? { ...form, defaults: { ...defaults, ...form.defaults } } : form
}

export function touch<T extends object>(form: FormState<T>, patch: Partial<T>): FormState<T> {
  return { ...form, touched: { ...form.touched, ...patch } }
}

export function formValues<T extends object>(form: FormState<T>, fallback: T): T {
  return { ...fallback, ...form.defaults, ...form.touched }
}

/**
 * A form that background updates cannot change. It takes its defaults when it opens. Data that
 * arrives later only adds fields that were missing, and never replaces what the user entered.
 *
 * @param defaults Null while the data they come from has not loaded.
 */
export function useForm<T extends object>(
  open: boolean,
  defaults: T | null,
  fallback: T
): [T, (patch: Partial<T>) => void] {
  const [form, setForm] = useState<FormState<T>>(emptyForm)
  // Also during this render, so that it never misses a field. A closed form keeps nothing.
  const current = defaults ? offerDefaults(form, defaults) : form

  useEffect(() => {
    if (!open) setForm(emptyForm())
  }, [open])
  useEffect(() => {
    if (open && current !== form) setForm(current)
  })

  return [formValues(current, fallback), (patch) => setForm((f) => touch(f, patch))]
}

/** Selected agents that the config no longer has. They stay selected, and the form marks them. */
export function missingAgents(selected: string[], configured: string[]): string[] {
  return selected.filter((id) => !configured.includes(id))
}
