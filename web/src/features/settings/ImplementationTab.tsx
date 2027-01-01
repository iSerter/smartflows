import { AlertTriangle, ArrowDown, ArrowUp, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import React, { useEffect, useId, useRef, useState } from 'react'
import type { ConfigValidationIssue } from '../../api'
import { cn } from '../../lib/cn'
import {
  DEFAULT_IMPLEMENTATION_CONFIG,
  getImplementationDraft,
  isImplementationSlotOverridden,
  listAgentOptions,
  reorderArray,
  resetRawSlot,
  setImplementationField,
  setImplementationSlot,
  type ImplementationDraft,
  type ImplementationSlot,
  type RawConfigObject,
  type ReviewPassDraft
} from '../../model/settingsModel'
import type { WorkflowSlotSource } from '../../model/workflowSettings'
import { Button, CollapsibleSection, ModalDialog, StatusPill, Switch } from '../../ui'

const INPUT_CLASS =
  'w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg aria-[invalid=true]:border-danger-border'
const CARD_CLASS = 'rounded-2xl border border-hairline bg-surface p-4 space-y-4'
const ERROR_CLASS = 'text-[11px] text-danger-fg'
const HINT_CLASS = 'text-[11px] text-fg-muted'

const BUILTIN_RUBRICS = ['builtin:code-review', 'builtin:security', 'builtin:integration-review']

const BACKENDS = [
  { id: 'local', label: 'This machine (no sandbox)' },
  { id: 'docker', label: 'Docker' },
  { id: 'tart', label: 'Tart (macOS only)' },
  { id: 'auto', label: 'Automatic sandbox (Tart, then Docker on macOS; Docker on Linux)' },
  { id: 'bwrap', label: 'Bubblewrap (not available in this version)', disabled: true },
  { id: 'relayrunner', label: 'RelayRunner (not available in this version)', disabled: true }
]

/** The server names array items by index or by ID, so a field may have several paths. */
function findIssue(
  issues: ConfigValidationIssue[],
  prefix: string,
  ...paths: string[]
): string | undefined {
  return issues.find((issue) =>
    paths.some((p) => {
      const path = `${prefix}.${p}`
      return issue.path === path || issue.path.startsWith(`${path}.`)
    })
  )?.message
}

/** Path of the first value that this form cannot show. Such values come from the JSON tab. */
export function findMalformedSlot(
  value: unknown,
  reference: unknown = DEFAULT_IMPLEMENTATION_CONFIG,
  path = 'implementation'
): string | null {
  if (reference === null) return value === null || typeof value === 'string' ? null : path
  if (Array.isArray(reference)) {
    if (!Array.isArray(value)) return path
    const isPassList = path.endsWith('Passes')
    const bad = value.findIndex((item) =>
      isPassList
        ? !item ||
          typeof item !== 'object' ||
          [item.id, item.rubric].some((v) => v !== undefined && typeof v !== 'string') ||
          !(
            typeof item.reviewers === 'string' ||
            (Array.isArray(item.reviewers) &&
              item.reviewers.every((r: unknown) => typeof r === 'string'))
          )
        : typeof item !== 'string'
    )
    return bad < 0 ? null : `${path}.${bad}`
  }
  if (typeof reference === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return path
    if (/\.per(Wave|Subtask)$/.test(path)) {
      const bad = Object.entries(value).find(([, v]) => typeof v !== 'string')
      return bad ? `${path}.${bad[0]}` : null
    }
    for (const [key, ref] of Object.entries(reference as object)) {
      const found = findMalformedSlot((value as Record<string, unknown>)[key], ref, `${path}.${key}`)
      if (found) return found
    }
    return null
  }
  return typeof value === typeof reference ? null : path
}

function Field({
  label,
  hint,
  error,
  children
}: {
  label: string
  hint?: React.ReactNode
  error?: string
  children: (control: {
    id: string
    'aria-describedby': string | undefined
    'aria-invalid': boolean | undefined
  }) => React.ReactNode
}) {
  const id = useId()
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ')
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-fg-secondary">
        {label}
      </label>
      {children({
        id,
        'aria-describedby': described || undefined,
        'aria-invalid': error ? true : undefined
      })}
      {hint && (
        <p id={`${id}-hint`} className={HINT_CLASS}>
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className={ERROR_CLASS}>
          {error}
        </p>
      )}
    </div>
  )
}

function TextField({
  label,
  hint,
  error,
  value,
  placeholder,
  list,
  required,
  onChange
}: {
  label: string
  hint?: React.ReactNode
  error?: string
  value: string
  placeholder?: string
  list?: string
  required?: boolean
  onChange: (next: string) => void
}) {
  return (
    <Field
      label={label}
      hint={hint}
      error={error ?? (required && !value ? 'This field cannot be empty.' : undefined)}
    >
      {(control) => (
        <input
          {...control}
          type="text"
          value={value}
          placeholder={placeholder}
          list={list}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
          onBlur={() => {
            if (value !== value.trim()) onChange(value.trim())
          }}
          className={cn(INPUT_CLASS, 'font-mono')}
        />
      )}
    </Field>
  )
}

/** Keeps the typed text until it is a valid number, so that a minimum cannot rewrite it midway. */
function NumberField({
  label,
  hint,
  error,
  value,
  min,
  integer = true,
  onChange
}: {
  label: string
  hint?: React.ReactNode
  error?: string
  value: number
  min: number
  integer?: boolean
  onChange: (next: number) => void
}) {
  const [text, setText] = useState<string | null>(null)
  const isValid = (raw: string) => {
    const n = Number(raw)
    return raw.trim() !== '' && Number.isFinite(n) && n >= min && (!integer || Number.isInteger(n))
  }
  const draftError =
    text !== null && !isValid(text)
      ? `Enter a ${integer ? 'whole ' : ''}number of at least ${min}. Until then, ${value} stays in effect.`
      : undefined
  return (
    <Field label={label} hint={hint} error={draftError ?? error}>
      {(control) => (
        <input
          {...control}
          type="number"
          min={min}
          step={integer ? 1 : 'any'}
          value={text ?? String(value)}
          onChange={(e) => {
            setText(e.target.value)
            if (isValid(e.target.value)) onChange(Number(e.target.value))
          }}
          onBlur={() => setText(null)}
          className={cn(INPUT_CLASS, 'tabular-nums')}
        />
      )}
    </Field>
  )
}

function ListField({
  label,
  itemName,
  hint,
  error,
  placeholder,
  values,
  onChange
}: {
  label: string
  itemName: string
  hint?: React.ReactNode
  error?: string
  placeholder: string
  values: string[]
  onChange: (next: string[]) => void
}) {
  const [input, setInput] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const add = () => {
    const item = input.trim()
    if (!item) return
    if (!values.includes(item)) onChange([...values, item])
    setInput('')
  }

  return (
    <Field label={label} hint={hint} error={error}>
      {(control) => (
        <div className="space-y-1.5">
          {values.length > 0 && (
            <ul aria-label={label} className="flex flex-wrap gap-1.5">
              {values.map((v, idx) => (
                <li
                  key={`${idx}-${v}`}
                  className="inline-flex max-w-full items-center gap-1 rounded-full border border-hairline bg-surface-subtle px-2.5 py-0.5 font-mono text-[11px] text-fg"
                >
                  <span className="break-all">{v}</span>
                  <button
                    type="button"
                    aria-label={`Remove ${itemName} ${v}`}
                    onClick={() => {
                      onChange(values.filter((_, i) => i !== idx))
                      inputRef.current?.focus()
                    }}
                    className="rounded-full p-0.5 text-fg-muted hover:text-danger-fg cursor-pointer"
                  >
                    <X className="h-3 w-3" aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex gap-2">
            <input
              {...control}
              ref={inputRef}
              type="text"
              value={input}
              placeholder={placeholder}
              spellCheck={false}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  add()
                }
              }}
              className={cn(INPUT_CLASS, 'min-w-0 flex-1 font-mono')}
            />
            <Button variant="secondary" size="xs" aria-label={`Add ${itemName}`} onClick={add}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add</span>
            </Button>
          </div>
        </div>
      )}
    </Field>
  )
}

type AgentMap = Record<string, { provider?: string } | undefined>

/** Fixed limits of this version, whatever is installed on the machine. */
function sandboxLimit(agents: AgentMap, id: string, phase: 'build' | 'review'): string | null {
  const provider = agents[id]?.provider
  if (provider === 'antigravity') return 'not available in the sandbox yet'
  if (provider === 'codex' && phase === 'review') return 'cannot review in the sandbox'
  return null
}

function BuilderSelect({
  agents,
  value,
  onChange,
  ...control
}: {
  agents: AgentMap
  value: string
  onChange: (next: string) => void
} & Omit<React.SelectHTMLAttributes<HTMLSelectElement>, 'value' | 'onChange'>) {
  const ids = Object.keys(agents)
  return (
    <select
      {...control}
      value={value}
      onChange={(e) => onChange(e.target.value)}
      className={INPUT_CLASS}
    >
      {!ids.includes(value) && (
        <option value={value}>{ids.length > 0 && value ? `${value} (not defined)` : value}</option>
      )}
      {ids.map((id) => {
        const limit = sandboxLimit(agents, id, 'build')
        return (
          <option key={id} value={id} disabled={Boolean(limit) && id !== value}>
            {limit ? `${id} (${limit})` : id}
          </option>
        )
      })}
    </select>
  )
}

function OverrideEditor({
  title,
  keyLabel,
  itemName,
  placeholder,
  validateKey,
  overrides,
  agents,
  defaultAgent,
  issueFor,
  onChange
}: {
  title: string
  keyLabel: string
  itemName: string
  placeholder: string
  validateKey: (key: string) => string | null
  overrides: Record<string, string>
  agents: AgentMap
  defaultAgent: string
  issueFor: (key: string) => string | undefined
  onChange: (next: Record<string, string>) => void
}) {
  const [key, setKey] = useState('')
  const [error, setError] = useState<string>()
  const inputRef = useRef<HTMLInputElement>(null)

  const add = () => {
    const target = key.trim()
    const problem =
      validateKey(target) ??
      (Object.hasOwn(overrides, target) ? `There is already an override for ${itemName} ${target}.` : null)
    if (problem) {
      setError(problem)
      return
    }
    onChange({ ...overrides, [target]: defaultAgent })
    setKey('')
    setError(undefined)
  }

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="font-medium text-fg">{title}</legend>
      {Object.entries(overrides).map(([target, agent]) => {
        const issue = issueFor(target)
        return (
          <div key={target} className="space-y-1">
            <div className="flex items-center gap-2">
              <code className="w-20 shrink-0 break-all text-fg">{target}</code>
              <BuilderSelect
                agents={agents}
                value={agent}
                aria-label={`Builder for ${itemName} ${target}`}
                aria-invalid={issue ? true : undefined}
                onChange={(next) => onChange({ ...overrides, [target]: next })}
              />
              <Button
                variant="ghost"
                size="xs"
                aria-label={`Remove override for ${itemName} ${target}`}
                onClick={() => {
                  onChange(Object.fromEntries(Object.entries(overrides).filter(([k]) => k !== target)))
                  inputRef.current?.focus()
                }}
                className="text-danger-fg hover:bg-danger-bg"
              >
                <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            </div>
            {issue && <p className={ERROR_CLASS}>{issue}</p>}
          </div>
        )
      })}
      <Field label={keyLabel} error={error}>
        {(control) => (
          <div className="flex gap-2">
            <input
              {...control}
              ref={inputRef}
              type="text"
              value={key}
              placeholder={placeholder}
              onChange={(e) => {
                setKey(e.target.value)
                setError(undefined)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  add()
                }
              }}
              className={cn(INPUT_CLASS, 'min-w-0 flex-1 font-mono')}
            />
            <Button
              variant="secondary"
              size="xs"
              aria-label={`Add override for a ${itemName}`}
              onClick={add}
            >
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Add</span>
            </Button>
          </div>
        )}
      </Field>
    </fieldset>
  )
}

function PassListEditor({
  slot,
  issuePrefix,
  passes,
  agents,
  issues,
  defaultRubric,
  onChange
}: {
  slot: 'codeReviewPasses' | 'integrationReviewPasses'
  issuePrefix: string
  passes: ReviewPassDraft[]
  agents: AgentMap
  issues: ConfigValidationIssue[]
  defaultRubric: string
  onChange: (next: ReviewPassDraft[]) => void
}) {
  const baseId = useId()
  const addRef = useRef<HTMLButtonElement>(null)
  // Focus follows a moved pass, so that pressing the key again moves the same one.
  const focusAfterMove = useRef<{ idx: number; dir: 'up' | 'down' } | null>(null)
  useEffect(() => {
    const target = focusAfterMove.current
    if (!target) return
    focusAfterMove.current = null
    const buttons = [target.dir, target.dir === 'up' ? 'down' : 'up'].map(
      (dir) => document.getElementById(`${baseId}-${target.idx}-${dir}`) as HTMLButtonElement | null
    )
    buttons.find((b) => b && !b.disabled)?.focus()
  })

  const update = (idx: number, patch: Partial<ReviewPassDraft>) =>
    onChange(passes.map((p, i) => (i === idx ? { ...p, ...patch } : p)))
  const move = (idx: number, dir: 'up' | 'down') => {
    const to = dir === 'up' ? idx - 1 : idx + 1
    focusAfterMove.current = { idx: to, dir }
    onChange(reorderArray(passes, idx, to))
  }
  const add = () => {
    let n = passes.length + 1
    while (passes.some((p) => p.id === `pass-${n}`)) n += 1
    onChange([
      ...passes,
      {
        id: `pass-${n}`,
        rubric: defaultRubric,
        reviewers: 'different-family',
        count: 1,
        defaultReviseRounds: 1
      }
    ])
  }
  const agentIds = Object.keys(agents)

  return (
    <div className="space-y-2.5">
      <datalist id={`${baseId}-rubrics`}>
        {BUILTIN_RUBRICS.map((r) => (
          <option key={r} value={r} />
        ))}
      </datalist>
      {passes.length === 0 && <p className="text-fg-secondary">No review passes.</p>}
      <ol className="space-y-2.5">
        {passes.map((p, idx) => {
          const explicit = Array.isArray(p.reviewers) ? p.reviewers : null
          const issue = (field: string) =>
            findIssue(issues, issuePrefix, `${slot}.${idx}.${field}`, `${slot}[${p.id}].${field}`)
          const duplicateId = passes.some((other, i) => i !== idx && other.id === p.id)
          const limited = (explicit ?? []).filter((id) => sandboxLimit(agents, id, 'review'))
          const reviewers = listAgentOptions(agentIds, explicit ?? [])
          return (
            <li key={idx} className="space-y-3 rounded-xl border border-hairline bg-canvas p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-fg-muted">
                  Pass {idx + 1}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    id={`${baseId}-${idx}-up`}
                    variant="ghost"
                    size="xs"
                    disabled={idx === 0}
                    aria-label={`Move pass ${p.id} up`}
                    onClick={() => move(idx, 'up')}
                  >
                    <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    id={`${baseId}-${idx}-down`}
                    variant="ghost"
                    size="xs"
                    disabled={idx === passes.length - 1}
                    aria-label={`Move pass ${p.id} down`}
                    onClick={() => move(idx, 'down')}
                  >
                    <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={`Remove pass ${p.id}`}
                    onClick={() => {
                      onChange(passes.filter((_, i) => i !== idx))
                      addRef.current?.focus()
                    }}
                    className="text-danger-fg hover:bg-danger-bg"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <TextField
                  label="Pass ID"
                  required
                  value={p.id ?? ''}
                  error={issue('id') ?? (duplicateId ? 'Another pass already uses this ID.' : undefined)}
                  onChange={(id) => update(idx, { id })}
                />
                <TextField
                  label="Rubric"
                  required
                  list={`${baseId}-rubrics`}
                  value={p.rubric ?? ''}
                  error={issue('rubric')}
                  onChange={(rubric) => update(idx, { rubric })}
                />
              </div>
              <div className="grid gap-3 md:grid-cols-3">
                <Field label="Reviewers" error={issue('reviewers')}>
                  {(control) => (
                    <select
                      {...control}
                      value={explicit ? 'explicit' : String(p.reviewers)}
                      onChange={(e) => {
                        const next = e.target.value
                        if (next !== 'explicit') {
                          update(idx, { reviewers: next as 'different-family' | 'all-peers' })
                          return
                        }
                        const first =
                          agentIds.find((id) => !sandboxLimit(agents, id, 'review')) ?? agentIds[0]
                        if (first) update(idx, { reviewers: [first] })
                      }}
                      className={INPUT_CLASS}
                    >
                      <option value="different-family">Different model family</option>
                      <option value="all-peers">All other agents</option>
                      <option value="explicit">Chosen agents…</option>
                    </select>
                  )}
                </Field>
                {!explicit && (
                  <NumberField
                    label="Number of reviewers"
                    min={1}
                    value={p.count ?? 1}
                    error={issue('count')}
                    onChange={(count) => update(idx, { count })}
                  />
                )}
                <NumberField
                  label="Revision rounds"
                  min={0}
                  value={p.defaultReviseRounds ?? 0}
                  error={issue('defaultReviseRounds')}
                  onChange={(defaultReviseRounds) => update(idx, { defaultReviseRounds })}
                />
              </div>

              {explicit && (
                <div
                  role="group"
                  aria-label={`Chosen reviewers for ${p.id}`}
                  className="flex flex-wrap items-center gap-2"
                >
                  {reviewers.map(({ id, label }) => {
                    const selected = explicit.includes(id)
                    const limit = sandboxLimit(agents, id, 'review')
                    return (
                      <button
                        key={id}
                        type="button"
                        aria-pressed={selected}
                        disabled={selected ? explicit.length === 1 : Boolean(limit)}
                        onClick={() =>
                          update(idx, {
                            reviewers: selected ? explicit.filter((x) => x !== id) : [...explicit, id]
                          })
                        }
                        className={cn(
                          'rounded-md border px-2 py-0.5 cursor-pointer disabled:cursor-not-allowed',
                          selected
                            ? 'border-accent bg-accent/10 font-medium text-fg'
                            : 'border-hairline bg-surface text-fg-secondary disabled:text-fg-muted'
                        )}
                      >
                        {limit ? `${label} (${limit})` : label}
                      </button>
                    )
                  })}
                </div>
              )}
              {limited.length > 0 && (
                <p className="text-[11px] text-attention-fg">
                  {limited.join(', ')} cannot review in the sandbox. A fallback agent reviews
                  instead, or the run pauses.
                </p>
              )}
            </li>
          )
        })}
      </ol>
      <Button ref={addRef} variant="secondary" size="xs" onClick={add}>
        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
        <span>Add pass</span>
      </Button>
    </div>
  )
}

function SlotSection({
  title,
  description,
  overridden,
  preset,
  scope = 'project',
  source,
  overriddenByDefaultWorkflow,
  overriddenFieldNote,
  onReset,
  children
}: {
  title: string
  description?: React.ReactNode
  overridden: boolean
  preset: string
  scope?: 'project' | 'workflow'
  source?: WorkflowSlotSource
  overriddenByDefaultWorkflow?: string | null
  overriddenFieldNote?: string
  onReset: () => void
  children: React.ReactNode
}) {
  const headingId = useId()
  const headingRef = useRef<HTMLHeadingElement>(null)
  const pill =
    scope === 'workflow'
      ? source === 'workflow'
        ? { label: 'From workflow', tone: 'human' as const }
        : source === 'project'
          ? { label: 'From project', tone: 'info' as const }
          : { label: `From preset ${preset}`, tone: 'neutral' as const }
      : {
          label: overridden ? 'Override' : `From preset ${preset}`,
          tone: overridden ? ('human' as const) : ('neutral' as const)
        }
  const canReset = scope === 'workflow' ? source === 'workflow' : overridden

  return (
    <section aria-labelledby={headingId} className={CARD_CLASS}>
      <div className="space-y-1">
        <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3
              id={headingId}
              ref={headingRef}
              tabIndex={-1}
              className="text-sm font-semibold text-fg"
            >
              {title}
            </h3>
            <StatusPill label={pill.label} tone={pill.tone} />
            {scope === 'project' && overriddenByDefaultWorkflow && (
              <StatusPill
                label={
                  overriddenFieldNote
                    ? `${overriddenFieldNote} overridden by default workflow ${overriddenByDefaultWorkflow}`
                    : `Overridden by default workflow ${overriddenByDefaultWorkflow}`
                }
                tone="attention"
              />
            )}
          </div>
          {canReset && (
            <Button
              variant="ghost"
              size="xs"
              aria-label={scope === 'workflow' ? `Reset ${title}` : `Reset ${title} to preset`}
              onClick={() => {
                onReset()
                // The button disappears, which would drop keyboard focus.
                headingRef.current?.focus()
              }}
            >
              <RotateCcw className="h-3 w-3" aria-hidden="true" />
              <span>{scope === 'workflow' ? 'Reset' : 'Reset to preset'}</span>
            </Button>
          )}
        </div>
        {description && <p className={HINT_CLASS}>{description}</p>}
      </div>
      {children}
    </section>
  )
}

/**
 * Writes only `implementation.integration.reviewWaves` for workflow-scoped edits,
 * without adding project-only `branchPrefix` or `hotFiles` keys that the strict schema rejects.
 */
export function setWorkflowIntegrationReviewWaves(
  raw: RawConfigObject,
  reviewWaves: 'every' | 'final' | 'multi-and-final'
): RawConfigObject {
  const next = structuredClone(raw)
  const existingIntegration =
    next.implementation?.integration &&
    typeof next.implementation.integration === 'object' &&
    !Array.isArray(next.implementation.integration)
      ? next.implementation.integration
      : {}
  next.implementation = {
    ...next.implementation,
    integration: { ...existingIntegration, reviewWaves }
  }
  return next
}

export function ImplementationTab({
  raw,
  effective,
  scope = 'project',
  issuePrefix = '',
  slotSources,
  overriddenByDefaultWorkflow,
  serverIssues = [],
  onChangeRaw,
  onOpenDoctor,
  onOpenJson
}: {
  raw: RawConfigObject
  effective: any
  scope?: 'project' | 'workflow'
  issuePrefix?: string
  slotSources?: Partial<Record<ImplementationSlot, WorkflowSlotSource>>
  overriddenByDefaultWorkflow?: Partial<Record<ImplementationSlot, string | null>>
  serverIssues?: ConfigValidationIssue[]
  onChangeRaw: (next: RawConfigObject) => void
  onOpenDoctor?: () => void
  onOpenJson: () => void
}) {
  // `effective` already contains the raw slots, and applying them again changes nothing.
  const inherited: ImplementationDraft | undefined = effective?.implementation
  const draft = getImplementationDraft(raw, inherited)
  const agents: AgentMap = effective?.agents ?? {}
  const preset: string = effective?.preset ?? 'plan-standard'
  const fullPrefix = issuePrefix ? `${issuePrefix}implementation` : 'implementation'
  const issues = serverIssues.filter(
    (i) => i.path === fullPrefix || i.path.startsWith(`${fullPrefix}.`)
  )

  const malformed = findMalformedSlot(draft, DEFAULT_IMPLEMENTATION_CONFIG, fullPrefix)
  if (malformed) {
    return (
      <div
        role="alert"
        className="space-y-3 rounded-2xl border border-danger-border/40 bg-danger-bg p-4 text-xs text-danger-fg"
      >
        <p>
          <code>{malformed}</code> has a value this form cannot show. Correct it in the raw JSON.
        </p>
        <Button variant="secondary" size="xs" onClick={onOpenJson}>
          Open Raw JSON
        </Button>
      </div>
    )
  }

  const setSlot = <K extends ImplementationSlot>(slot: K, value: ImplementationDraft[K]) =>
    onChangeRaw(setImplementationSlot(raw, slot, value))
  const setBuilder = <F extends keyof ImplementationDraft['builder']>(
    field: F,
    value: ImplementationDraft['builder'][F]
  ) => onChangeRaw(setImplementationField(raw, 'builder', field, value, inherited))
  const setSetup = <F extends keyof ImplementationDraft['setup']>(
    field: F,
    value: ImplementationDraft['setup'][F]
  ) => onChangeRaw(setImplementationField(raw, 'setup', field, value, inherited))
  const setSandbox = <F extends keyof ImplementationDraft['sandbox']>(
    field: F,
    value: ImplementationDraft['sandbox'][F]
  ) => onChangeRaw(setImplementationField(raw, 'sandbox', field, value, inherited))
  const setIntegration = <F extends keyof ImplementationDraft['integration']>(
    field: F,
    value: ImplementationDraft['integration'][F]
  ) => onChangeRaw(setImplementationField(raw, 'integration', field, value, inherited))
  const setWorkflowReviewWaves = (reviewWaves: 'every' | 'final' | 'multi-and-final') =>
    onChangeRaw(setWorkflowIntegrationReviewWaves(raw, reviewWaves))

  const slotProps = (slot: ImplementationSlot) => ({
    overridden: isImplementationSlotOverridden(raw, slot),
    preset,
    scope,
    source:
      slotSources?.[slot] ??
      (isImplementationSlotOverridden(raw, slot) ? ('workflow' as const) : ('preset' as const)),
    overriddenByDefaultWorkflow: overriddenByDefaultWorkflow?.[slot] ?? null,
    onReset: () => onChangeRaw(resetRawSlot(raw, `implementation.${slot}`))
  })
  const issue = (...paths: string[]) => findIssue(issues, fullPrefix, ...paths)

  const { builder, setup, sandbox, integration } = draft
  const builderLimit = sandboxLimit(agents, builder.agent, 'build')
  const knownBackend = BACKENDS.find((b) => b.id === sandbox.backend)
  const hasLimitIssue = Boolean(
    issue(
      'sandbox.image',
      'sandbox.maxConcurrent',
      'sandbox.cpus',
      'sandbox.memoryMb',
      'sandbox.checkTimeoutMinutes'
    )
  )

  return (
    <div className="space-y-5 text-xs">
      {scope === 'project' && (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-semibold text-fg">Implementation</h2>
              <StatusPill label="Experimental" tone="attention" />
            </div>
            <p className="max-w-2xl text-sm text-fg-secondary">
              Builds the subtasks of an approved plan in a sandbox, checks and reviews the code, and
              lands it on a separate branch. This feature is experimental, so read the result before
              you merge it.
            </p>
          </div>
          {onOpenDoctor && (
            <Button variant="secondary" size="sm" onClick={onOpenDoctor}>
              Check this machine in Doctor
            </Button>
          )}
        </div>
      )}

      {issues.length > 0 && (
        <div className="space-y-1 rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            <span>The server did not accept these settings</span>
          </div>
          <ul className="list-disc space-y-0.5 pl-5 text-[11px]">
            {issues.map((i) => (
              <li key={`${i.path} ${i.message}`}>
                <code>{i.path}</code>: {i.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <SlotSection title="Enable implementation" {...slotProps('enabled')}>
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-hairline bg-canvas px-3 py-2.5">
          <div>
            <div className="font-medium text-fg">Let SmartFlows build subtasks (experimental)</div>
            <div className={HINT_CLASS}>
              While this is off, SmartFlows only plans. You can still edit the settings below.
            </div>
          </div>
          <Switch
            checked={draft.enabled}
            onCheckedChange={(v) => setSlot('enabled', v)}
            ariaLabel="Enable implementation (experimental)"
          />
        </label>
      </SlotSection>

      <SlotSection
        title="Builder"
        description="The agent that writes the code. Claude Code, Codex and OpenCode can build with your subscription login. Antigravity is not available in the sandbox yet."
        {...slotProps('builder')}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            label="Builder agent"
            error={issue('builder.agent')}
            hint={
              builderLimit
                ? `${builder.agent} is ${builderLimit}, so builds use a fallback agent or pause.`
                : undefined
            }
          >
            {(control) => (
              <BuilderSelect
                {...control}
                agents={agents}
                value={builder.agent}
                onChange={(v) => setBuilder('agent', v)}
              />
            )}
          </Field>
          <NumberField
            label="Automatic repair rounds"
            hint="How often the builder may fix failing checks of one subtask before the run pauses."
            min={0}
            value={builder.autoRepairRounds}
            error={issue('builder.autoRepairRounds')}
            onChange={(v) => setBuilder('autoRepairRounds', v)}
          />
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <OverrideEditor
            title="Builder per wave"
            keyLabel="Add a wave number"
            itemName="wave"
            placeholder="0"
            validateKey={(k) =>
              /^(0|[1-9]\d*)$/.test(k) ? null : 'Enter a wave number, such as 0 or 2.'
            }
            overrides={builder.perWave}
            agents={agents}
            defaultAgent={builder.agent}
            issueFor={(k) => issue(`builder.perWave[${k}]`, `builder.perWave.${k}`)}
            onChange={(v) => setBuilder('perWave', v)}
          />
          <OverrideEditor
            title="Builder per subtask"
            keyLabel="Add a subtask ID"
            itemName="subtask"
            placeholder="T01"
            validateKey={(k) => (k ? null : 'Enter a subtask ID, such as T01.')}
            overrides={builder.perSubtask}
            agents={agents}
            defaultAgent={builder.agent}
            issueFor={(k) => issue(`builder.perSubtask[${k}]`, `builder.perSubtask.${k}`)}
            onChange={(v) => setBuilder('perSubtask', v)}
          />
        </div>
      </SlotSection>

      <SlotSection
        title="Checks"
        description="Commands that must pass for every subtask and every wave, in addition to the checks each subtask brings. They run without network access."
        {...slotProps('checks')}
      >
        <ListField
          label="Check commands"
          itemName="check"
          placeholder="pnpm typecheck"
          values={draft.checks}
          error={issue('checks')}
          onChange={(v) => setSlot('checks', v)}
        />
      </SlotSection>

      <SlotSection
        title="Final checks"
        description="These commands run only on the integrated result. They must not depend on files created by the check commands above."
        {...slotProps('finalChecks')}
      >
        <ListField
          label="Final check commands"
          itemName="final check"
          placeholder="pnpm test:e2e"
          values={draft.finalChecks}
          error={issue('finalChecks')}
          onChange={(v) => setSlot('finalChecks', v)}
        />
      </SlotSection>

      {scope === 'project' && (
        <>
          <SlotSection
            title="Setup command"
            description="Prepares a fresh copy of the repository, for example by installing dependencies."
            {...slotProps('worktreeSetupCmd')}
          >
            <TextField
              label="Command (blank for none)"
              placeholder="pnpm install --frozen-lockfile"
              value={draft.worktreeSetupCmd ?? ''}
              error={issue('worktreeSetupCmd')}
              onChange={(v) => setSlot('worktreeSetupCmd', v.trim() ? v : null)}
            />
          </SlotSection>

          <SlotSection
            title="Setup cache"
            description="Keeps installed dependencies between runs."
            {...slotProps('setup')}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <NumberField
                label="Setup timeout (minutes)"
                min={0.1}
                integer={false}
                value={setup.timeoutMinutes}
                error={issue('setup.timeoutMinutes')}
                onChange={(v) => setSetup('timeoutMinutes', v)}
              />
              <TextField
                label="Lockfile command (blank for none)"
                hint="Runs when a builder changes one of the cache key files."
                placeholder="pnpm install --lockfile-only"
                value={setup.lockfileCmd ?? ''}
                error={issue('setup.lockfileCmd')}
                onChange={(v) => setSetup('lockfileCmd', v.trim() ? v : null)}
              />
              <ListField
                label="Cache key files"
                itemName="cache key file"
                hint="A change in one of these files starts a new cache."
                placeholder="pnpm-lock.yaml"
                values={setup.cacheKeyFiles}
                error={issue('setup.cacheKeyFiles')}
                onChange={(v) => setSetup('cacheKeyFiles', v)}
              />
              <ListField
                label="Cached paths"
                itemName="cached path"
                placeholder="node_modules"
                values={setup.cachePaths}
                error={issue('setup.cachePaths')}
                onChange={(v) => setSetup('cachePaths', v)}
              />
            </div>
          </SlotSection>
        </>
      )}

      <SlotSection
        title="Code review passes"
        description="Reviews of each subtask, in this order. Codex can build, but cannot review in the sandbox."
        {...slotProps('codeReviewPasses')}
      >
        <PassListEditor
          slot="codeReviewPasses"
          issuePrefix={fullPrefix}
          passes={draft.codeReviewPasses}
          agents={agents}
          issues={issues}
          defaultRubric="builtin:code-review"
          onChange={(v) => setSlot('codeReviewPasses', v)}
        />
      </SlotSection>

      <SlotSection
        title="Integration review passes"
        description="Reviews of a finished wave as a whole, in this order."
        {...slotProps('integrationReviewPasses')}
      >
        <PassListEditor
          slot="integrationReviewPasses"
          issuePrefix={fullPrefix}
          passes={draft.integrationReviewPasses}
          agents={agents}
          issues={issues}
          defaultRubric="builtin:integration-review"
          onChange={(v) => setSlot('integrationReviewPasses', v)}
        />
      </SlotSection>

      {scope === 'project' && (
        <SlotSection
          title="Where to build"
          description="Builders, checks and reviewers work in separate copies of the repository, on this machine or in a sandbox."
          {...slotProps('sandbox')}
        >
          <Field
            label="Backend"
            hint={
              sandbox.backend === 'local'
                ? 'Model-written code runs as your user, with access to your files and network. The host, CPU and memory limits below apply only to a sandbox.'
                : undefined
            }
            error={
              issue('sandbox.backend') ??
              (knownBackend?.disabled
                ? 'This backend is not available in this version. Choose another one.'
                : undefined)
            }
          >
            {(control) => (
              <select
                {...control}
                value={sandbox.backend}
                onChange={(e) => setSandbox('backend', e.target.value)}
                className={INPUT_CLASS}
              >
                {!knownBackend && <option value={sandbox.backend}>{sandbox.backend}</option>}
                {BACKENDS.map((b) => (
                  <option key={b.id} value={b.id} disabled={b.disabled}>
                    {b.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <ListField
              label="Hosts allowed during setup"
              itemName="setup host"
              hint={
                <>
                  Host names such as <code>registry.npmjs.org</code> or <code>*.example.com</code>.
                </>
              }
              placeholder="registry.npmjs.org"
              values={sandbox.setupAllowedHosts}
              error={issue('sandbox.setupAllowedHosts')}
              onChange={(v) => setSandbox('setupAllowedHosts', v)}
            />
            <ListField
              label="Hosts allowed for git hooks"
              itemName="hook host"
              hint="With an empty list, git hooks have no network access."
              placeholder="example.com"
              values={sandbox.hookAllowedHosts}
              error={issue('sandbox.hookAllowedHosts')}
              onChange={(v) => setSandbox('hookAllowedHosts', v)}
            />
          </div>
          <CollapsibleSection
            triggerLabel={hasLimitIssue ? 'Advanced limits (contains an error)' : 'Advanced limits'}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <NumberField
                label="Sandboxes at the same time"
                min={1}
                value={sandbox.maxConcurrent}
                error={issue('sandbox.maxConcurrent')}
                onChange={(v) => setSandbox('maxConcurrent', v)}
              />
              <NumberField
                label="CPUs per sandbox"
                min={1}
                value={sandbox.cpus}
                error={issue('sandbox.cpus')}
                onChange={(v) => setSandbox('cpus', v)}
              />
              <NumberField
                label="Memory per sandbox (MB)"
                min={256}
                value={sandbox.memoryMb}
                error={issue('sandbox.memoryMb')}
                onChange={(v) => setSandbox('memoryMb', v)}
              />
              <NumberField
                label="Check timeout (minutes)"
                min={0.1}
                integer={false}
                value={sandbox.checkTimeoutMinutes}
                error={issue('sandbox.checkTimeoutMinutes')}
                onChange={(v) => setSandbox('checkTimeoutMinutes', v)}
              />
              <TextField
                label="Custom image (blank for the default)"
                value={sandbox.image ?? ''}
                error={issue('sandbox.image')}
                onChange={(v) => setSandbox('image', v.trim() ? v : null)}
              />
            </div>
          </CollapsibleSection>
        </SlotSection>
      )}

      <SlotSection
        title={scope === 'workflow' ? 'Integration reviews' : 'Integration branch'}
        description={
          scope === 'workflow'
            ? 'Controls how often integration review passes run. Branch prefix and hot files stay project-level.'
            : 'Finished subtasks land here. SmartFlows never merges it for you.'
        }
        overriddenFieldNote={scope === 'project' ? 'Review waves' : undefined}
        {...slotProps('integration')}
      >
        <div className={scope === 'project' ? 'grid gap-3 sm:grid-cols-2' : 'max-w-sm'}>
          {scope === 'project' && (
            <TextField
              label="Branch prefix"
              required
              hint="Tasks that come from GitHub use their own branch."
              value={integration.branchPrefix}
              error={issue('integration.branchPrefix')}
              onChange={(v) => setIntegration('branchPrefix', v)}
            />
          )}
          <Field label="Run integration reviews" error={issue('integration.reviewWaves')}>
            {(control) => (
              <select
                {...control}
                value={integration.reviewWaves}
                onChange={(e) => {
                  const nextVal = e.target.value as 'every' | 'final' | 'multi-and-final'
                  if (scope === 'workflow') {
                    setWorkflowReviewWaves(nextVal)
                  } else {
                    setIntegration('reviewWaves', nextVal)
                  }
                }}
                className={INPUT_CLASS}
              >
                <option value="every">After every wave</option>
                <option value="multi-and-final">
                  After waves with several subtasks, and the last wave
                </option>
                <option value="final">Only after the last wave</option>
              </select>
            )}
          </Field>
        </div>
        {scope === 'project' && (
          <ListField
            label="Hot files"
            itemName="hot file"
            hint="Shared files that any subtask may change, such as manifests and lockfiles. Patterns are allowed."
            placeholder="**/package.json"
            values={integration.hotFiles}
            error={issue('integration.hotFiles')}
            onChange={(v) => setIntegration('hotFiles', v)}
          />
        )}
      </SlotSection>
    </div>
  )
}
