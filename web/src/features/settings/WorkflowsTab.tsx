import {
  AlertTriangle,
  Check,
  Copy,
  Pencil,
  Plus,
  Star,
  Trash2,
  X
} from 'lucide-react'
import React, { useMemo, useState } from 'react'
import {
  defaultWorkflowName,
  type WorkflowLayerDefinition
} from '../../../../src/schemas/workflowLayers'
import type {
  ConfigValidationIssue,
  TaskSummaryItem,
  WorkflowCatalogEntryWire
} from '../../api'
import { cn } from '../../lib/cn'
import { computePreviewEffective, type RawConfigObject } from '../../model/settingsModel'
import {
  addWorkflow,
  applyWorkflowEditorRaw,
  duplicateWorkflow,
  findOpenTasksUsingWorkflow,
  findWorkflowReferences,
  getPresetNames,
  getProjectWorkflowNames,
  getWorkflowDefinition,
  getWorkflowSlotSource,
  isBuiltinPreset,
  removeWorkflow,
  renameWorkflow,
  resolveSelectedWorkflow,
  setDefaultWorkflow,
  updateWorkflowMeta,
  validateWorkflowName,
  workflowToEditorRaw
} from '../../model/workflowSettings'
import { Button, StatusPill } from '../../ui'
import { AgentsTab } from './AgentsTab'
import { ImplementationTab } from './ImplementationTab'
import { PassesTab } from './PassesTab'
import { PlanningTab } from './PlanningTab'

type EditorSection = 'planning' | 'passes' | 'implementation' | 'agents'

type ActiveAction =
  | null
  | { kind: 'add' }
  | { kind: 'duplicate'; sourceName: string }
  | { kind: 'rename'; oldName: string }
  | { kind: 'remove'; name: string }

function issuesForWorkflow(
  issues: ConfigValidationIssue[],
  name: string
): ConfigValidationIssue[] {
  const prefix = `workflows.${name}`
  return issues.filter((i) => i.path === prefix || i.path.startsWith(`${prefix}.`))
}

function suggestCopyName(
  source: string,
  raw: RawConfigObject,
  presets: Record<string, any>
): string {
  const base = `${source}-copy`.slice(0, 36)
  if (!validateWorkflowName(base, raw, presets)) return base
  for (let i = 2; i < 100; i += 1) {
    const candidate = `${source.slice(0, 34)}-${i}`
    if (!validateWorkflowName(candidate, raw, presets)) return candidate
  }
  return ''
}

export function WorkflowsTab({
  raw,
  presets,
  catalog,
  tasks,
  serverIssues,
  onChangeRaw,
  onOpenJson
}: {
  raw: RawConfigObject
  presets: Record<string, any>
  catalog: WorkflowCatalogEntryWire[]
  tasks: TaskSummaryItem[]
  serverIssues: ConfigValidationIssue[]
  onChangeRaw: (next: RawConfigObject) => void
  onOpenJson: () => void
}) {
  const presetNames = useMemo(() => getPresetNames(presets), [presets])
  const projectWorkflowNames = useMemo(() => getProjectWorkflowNames(raw), [raw])
  const currentDefault = defaultWorkflowName(raw)

  // Null until the user picks one, because the config may not have loaded yet.
  const [selectedName, setSelectedName] = useState<string | null>(null)
  const [section, setSection] = useState<EditorSection>('planning')
  const [action, setAction] = useState<ActiveAction>(null)
  const [nameInput, setNameInput] = useState('')
  const [basePresetInput, setBasePresetInput] = useState(presetNames[0] ?? 'plan-standard')
  const [descInput, setDescInput] = useState('')

  const effectiveSelected = resolveSelectedWorkflow(selectedName, raw, presets)

  const catalogByName = useMemo(() => {
    const map = new Map<string, WorkflowCatalogEntryWire>()
    for (const entry of catalog) {
      if (entry.kind !== 'project-default') {
        map.set(entry.name, entry)
      }
    }
    return map
  }, [catalog])

  const defaultIssues = useMemo(
    () => serverIssues.filter((i) => i.path === 'defaultWorkflow'),
    [serverIssues]
  )

  const selectedIsBuiltin = isBuiltinPreset(effectiveSelected, presets)
  const selectedRawEntry =
    !selectedIsBuiltin && raw.workflows && Object.hasOwn(raw.workflows, effectiveSelected)
      ? raw.workflows[effectiveSelected]
      : undefined
  const selectedDef: WorkflowLayerDefinition | undefined = selectedIsBuiltin
    ? undefined
    : getWorkflowDefinition(raw, effectiveSelected)
  const selectedCatalog = catalogByName.get(effectiveSelected)
  const selectedServerIssues = useMemo(
    () => (selectedIsBuiltin ? [] : issuesForWorkflow(serverIssues, effectiveSelected)),
    [selectedIsBuiltin, serverIssues, effectiveSelected]
  )

  const selectedEffective = useMemo(
    () => computePreviewEffective(raw, presets, effectiveSelected),
    [raw, presets, effectiveSelected]
  )

  const selectedEditorRaw = useMemo(
    () => (selectedDef ? workflowToEditorRaw(selectedDef) : null),
    [selectedDef]
  )

  const openAdd = () => {
    setNameInput('')
    setBasePresetInput(presetNames[0] ?? 'plan-standard')
    setDescInput('')
    setAction({ kind: 'add' })
  }

  const openDuplicate = (sourceName: string) => {
    setNameInput(suggestCopyName(sourceName, raw, presets))
    setAction({ kind: 'duplicate', sourceName })
  }

  const openRename = (oldName: string) => {
    setNameInput(oldName)
    setAction({ kind: 'rename', oldName })
  }

  const openRemove = (name: string) => {
    setAction({ kind: 'remove', name })
  }

  const handleEditorChange = (nextEditorRaw: RawConfigObject) => {
    if (selectedIsBuiltin) return
    onChangeRaw(applyWorkflowEditorRaw(raw, effectiveSelected, nextEditorRaw))
  }

  const handleConfirmAdd = () => {
    const res = addWorkflow(raw, nameInput.trim(), basePresetInput, presets, descInput)
    if (!res.ok) return
    onChangeRaw(res.raw)
    setSelectedName(nameInput.trim())
    setAction(null)
  }

  const handleConfirmDuplicate = (sourceName: string) => {
    const res = duplicateWorkflow(raw, sourceName, nameInput.trim(), presets)
    if (!res.ok) return
    onChangeRaw(res.raw)
    setSelectedName(nameInput.trim())
    setAction(null)
  }

  const handleConfirmRename = (oldName: string) => {
    const res = renameWorkflow(raw, oldName, nameInput.trim(), presets)
    if (!res.ok) return
    onChangeRaw(res.raw)
    setSelectedName(nameInput.trim())
    setAction(null)
  }

  const handleConfirmRemove = (name: string) => {
    const res = removeWorkflow(raw, name)
    if (!res.ok) return
    onChangeRaw(res.raw)
    const remaining = projectWorkflowNames.filter((n) => n !== name)
    setSelectedName(remaining[0] ?? defaultWorkflowName(res.raw))
    setAction(null)
  }

  const nameValidationError =
    action?.kind === 'add' || action?.kind === 'duplicate'
      ? validateWorkflowName(nameInput.trim(), raw, presets)
      : action?.kind === 'rename'
        ? nameInput.trim() === action.oldName
          ? 'Enter a different name.'
          : validateWorkflowName(nameInput.trim(), raw, presets)
        : null

  const hasMalformedSelected =
    !selectedIsBuiltin &&
    (!selectedDef ||
      typeof selectedDef.extends !== 'string' ||
      !presetNames.includes(selectedDef.extends))

  return (
    <div className="space-y-5 text-xs">
      {defaultIssues.length > 0 && (
        <div
          role="alert"
          className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg space-y-1"
        >
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-3.5 w-3.5" />
            <span>Default workflow issue</span>
          </div>
          <ul className="list-disc pl-5 text-[11px]">
            {defaultIssues.map((i) => (
              <li key={`${i.path}:${i.message}`}>{i.message}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-[260px_1fr] items-start">
        {/* Left List */}
        <aside className="rounded-2xl border border-hairline bg-surface p-3 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-fg">Workflows</h2>
            <Button variant="secondary" size="xs" onClick={openAdd}>
              <Plus className="h-3.5 w-3.5" />
              <span>New</span>
            </Button>
          </div>

          {/* Project workflows */}
          <div className="space-y-1">
            <div className="px-2 text-[11px] font-medium uppercase tracking-wide text-fg-muted">
              Project workflows
            </div>
            {projectWorkflowNames.length === 0 ? (
              <p className="px-2 py-1.5 text-[11px] text-fg-muted">
                No custom workflows yet. Create one or duplicate a built-in preset.
              </p>
            ) : (
              <ul className="space-y-1">
                {projectWorkflowNames.map((name) => {
                  const active = effectiveSelected === name
                  const isDef = currentDefault === name
                  const def = getWorkflowDefinition(raw, name)
                  const cat = catalogByName.get(name)
                  const wfIssues = issuesForWorkflow(serverIssues, name)
                  const broken =
                    wfIssues.length > 0 ||
                    (cat !== undefined && !cat.available) ||
                    !def ||
                    !presetNames.includes(def.extends)
                  return (
                    <li key={name}>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedName(name)
                          setAction(null)
                        }}
                        className={cn(
                          'w-full rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer space-y-1',
                          active
                            ? 'bg-accent-tint text-fg font-medium'
                            : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                        )}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <span className="truncate font-mono text-xs">{name}</span>
                          <div className="flex shrink-0 items-center gap-1">
                            {isDef && <StatusPill label="Default" tone="info" />}
                            {broken && <StatusPill label="Broken" tone="danger" />}
                          </div>
                        </div>
                        <div className="text-[11px] text-fg-muted truncate">
                          extends {def?.extends ?? '?'}
                        </div>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>

          {/* Built-in presets */}
          <div className="space-y-1 border-t border-hairline pt-3">
            <div className="px-2 text-[11px] font-medium uppercase tracking-wide text-fg-muted">
              Built-in presets
            </div>
            <ul className="space-y-1">
              {presetNames.map((name) => {
                const active = effectiveSelected === name
                const isDef = currentDefault === name
                const cat = catalogByName.get(name)
                const unavailable = cat !== undefined && !cat.available
                return (
                  <li key={name}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedName(name)
                        setAction(null)
                      }}
                      className={cn(
                        'w-full rounded-xl px-2.5 py-2 text-left transition-colors cursor-pointer',
                        active
                          ? 'bg-accent-tint text-fg font-medium'
                          : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="truncate font-mono text-xs">{name}</span>
                        <div className="flex shrink-0 items-center gap-1">
                          {isDef && <StatusPill label="Default" tone="info" />}
                          {unavailable && <StatusPill label="Unavailable" tone="attention" />}
                        </div>
                      </div>
                    </button>
                  </li>
                )
              })}
            </ul>
          </div>
        </aside>

        {/* Right Detail / Editor Pane */}
        <div className="min-w-0 space-y-4">
          {/* Action panels: Add / Duplicate / Rename / Remove */}
          {action?.kind === 'add' && (
            <div className="rounded-2xl border border-accent/40 bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-fg">New workflow</h3>
                <Button variant="ghost" size="xs" onClick={() => setAction(null)} aria-label="Close">
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <label htmlFor="wf-new-name" className="block text-fg-secondary">
                    Name
                  </label>
                  <input
                    id="wf-new-name"
                    type="text"
                    value={nameInput}
                    placeholder="bugfix"
                    onChange={(e) => setNameInput(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
                  />
                  {nameInput.length > 0 && nameValidationError && (
                    <p className="text-[11px] text-danger-fg">{nameValidationError}</p>
                  )}
                </div>
                <div className="space-y-1">
                  <label htmlFor="wf-new-extends" className="block text-fg-secondary">
                    Base preset
                  </label>
                  <select
                    id="wf-new-extends"
                    value={basePresetInput}
                    onChange={(e) => setBasePresetInput(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                  >
                    {presetNames.map((p) => (
                      <option key={p} value={p}>
                        {p}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div className="space-y-1">
                <label htmlFor="wf-new-desc" className="block text-fg-secondary">
                  Description (optional)
                </label>
                <input
                  id="wf-new-desc"
                  type="text"
                  value={descInput}
                  placeholder="Short description of when to use this workflow"
                  onChange={(e) => setDescInput(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                />
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="xs" onClick={() => setAction(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={Boolean(nameValidationError)}
                  onClick={handleConfirmAdd}
                >
                  <Check className="h-3.5 w-3.5" />
                  <span>Create workflow</span>
                </Button>
              </div>
            </div>
          )}

          {action?.kind === 'duplicate' && (
            <div className="rounded-2xl border border-accent/40 bg-surface p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-fg">
                  Duplicate <code>{action.sourceName}</code>
                </h3>
                <Button variant="ghost" size="xs" onClick={() => setAction(null)} aria-label="Close">
                  <X className="h-3.5 w-3.5" />
                </Button>
              </div>
              <div className="space-y-1">
                <label htmlFor="wf-dup-name" className="block text-fg-secondary">
                  New workflow name
                </label>
                <input
                  id="wf-dup-name"
                  type="text"
                  value={nameInput}
                  placeholder="my-workflow"
                  onChange={(e) => setNameInput(e.target.value)}
                  className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
                />
                {nameValidationError && (
                  <p className="text-[11px] text-danger-fg">{nameValidationError}</p>
                )}
              </div>
              <div className="flex justify-end gap-2">
                <Button variant="ghost" size="xs" onClick={() => setAction(null)}>
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="xs"
                  disabled={Boolean(nameValidationError)}
                  onClick={() => handleConfirmDuplicate(action.sourceName)}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Duplicate</span>
                </Button>
              </div>
            </div>
          )}

          {action?.kind === 'rename' && (() => {
            const refs = findWorkflowReferences(raw, action.oldName)
            const affectedTasks = findOpenTasksUsingWorkflow(tasks, action.oldName)
            return (
              <div className="rounded-2xl border border-accent/40 bg-surface p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-fg">
                    Rename <code>{action.oldName}</code>
                  </h3>
                  <Button variant="ghost" size="xs" onClick={() => setAction(null)} aria-label="Close">
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
                <div className="space-y-1">
                  <label htmlFor="wf-rename-name" className="block text-fg-secondary">
                    New name
                  </label>
                  <input
                    id="wf-rename-name"
                    type="text"
                    value={nameInput}
                    onChange={(e) => setNameInput(e.target.value)}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
                  />
                  {nameValidationError && (
                    <p className="text-[11px] text-danger-fg">{nameValidationError}</p>
                  )}
                </div>
                {refs.length > 0 && (
                  <div className="rounded-xl border border-hairline bg-canvas p-2.5 text-[11px] text-fg-secondary">
                    Config references updated automatically:{' '}
                    <span className="font-mono text-fg">{refs.join(', ')}</span>
                  </div>
                )}
                {affectedTasks.length > 0 && (
                  <div className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-[11px] text-attention-fg space-y-1">
                    <div className="font-semibold">
                      Open tasks using <code>{action.oldName}</code> ({affectedTasks.length})
                    </div>
                    <p>
                      Existing tasks are not rewritten automatically. They will keep referring to{' '}
                      <code>{action.oldName}</code> until you change their workflow.
                    </p>
                    <ul className="list-disc pl-5 font-mono">
                      {affectedTasks.map((t) => (
                        <li key={t.slug}>{t.slug}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="xs" onClick={() => setAction(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="primary"
                    size="xs"
                    disabled={Boolean(nameValidationError)}
                    onClick={() => handleConfirmRename(action.oldName)}
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Rename</span>
                  </Button>
                </div>
              </div>
            )
          })()}

          {action?.kind === 'remove' && (() => {
            const refs = findWorkflowReferences(raw, action.name)
            const affectedTasks = findOpenTasksUsingWorkflow(tasks, action.name)
            const blocked = refs.length > 0
            return (
              <div className="rounded-2xl border border-danger-border/40 bg-surface p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-fg">
                    Remove <code>{action.name}</code>
                  </h3>
                  <Button variant="ghost" size="xs" onClick={() => setAction(null)} aria-label="Close">
                    <X className="h-3.5 w-3.5" />
                  </Button>
                </div>
                {blocked ? (
                  <div className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg space-y-1">
                    <div className="font-semibold">
                      Cannot remove <code>{action.name}</code> while it is still referenced by:
                    </div>
                    <ul className="list-disc pl-5 font-mono text-[11px]">
                      {refs.map((r) => (
                        <li key={r}>{r}</li>
                      ))}
                    </ul>
                    <p className="text-[11px]">
                      Update those settings first, then remove the workflow.
                    </p>
                  </div>
                ) : (
                  <p className="text-fg-secondary">
                    Remove <code>{action.name}</code> from <code>smartflows.json</code>.
                  </p>
                )}
                {affectedTasks.length > 0 && (
                  <div className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-[11px] text-attention-fg space-y-1">
                    <div className="font-semibold">
                      Open tasks using <code>{action.name}</code> ({affectedTasks.length})
                    </div>
                    <p>
                      Existing tasks are not rewritten automatically. They will report a missing
                      workflow until changed or restored.
                    </p>
                    <ul className="list-disc pl-5 font-mono">
                      {affectedTasks.map((t) => (
                        <li key={t.slug}>{t.slug}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="xs" onClick={() => setAction(null)}>
                    Cancel
                  </Button>
                  <Button
                    variant="danger"
                    size="xs"
                    disabled={blocked}
                    onClick={() => handleConfirmRemove(action.name)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Remove workflow</span>
                  </Button>
                </div>
              </div>
            )
          })()}

          {/* Selected workflow header card */}
          <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <h3 className="font-mono text-base font-semibold text-fg">{effectiveSelected}</h3>
                {selectedIsBuiltin && <StatusPill label="Built-in preset" tone="neutral" />}
                {currentDefault === effectiveSelected && (
                  <StatusPill label="Default workflow" tone="info" />
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={currentDefault === effectiveSelected}
                  onClick={() =>
                    onChangeRaw(setDefaultWorkflow(raw, effectiveSelected, presets))
                  }
                >
                  <Star className="h-3.5 w-3.5" />
                  <span>Set as default</span>
                </Button>
                <Button
                  variant="secondary"
                  size="xs"
                  onClick={() => openDuplicate(effectiveSelected)}
                >
                  <Copy className="h-3.5 w-3.5" />
                  <span>Duplicate</span>
                </Button>
                {!selectedIsBuiltin && (
                  <>
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => openRename(effectiveSelected)}
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Rename</span>
                    </Button>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => openRemove(effectiveSelected)}
                      className="text-danger-fg hover:bg-danger-bg"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Remove</span>
                    </Button>
                  </>
                )}
              </div>
            </div>

            {selectedServerIssues.length > 0 && (
              <div
                role="alert"
                className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg space-y-1"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Validation errors in this workflow</span>
                </div>
                <ul className="list-disc pl-5 text-[11px] space-y-0.5">
                  {selectedServerIssues.map((iss) => (
                    <li key={`${iss.path}:${iss.message}`}>
                      <code>{iss.path}</code>: {iss.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {selectedCatalog && !selectedCatalog.available && selectedCatalog.unavailableReason && (
              <div
                role="alert"
                className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg space-y-1"
              >
                <div className="flex items-center gap-1.5 font-semibold">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  <span>Unavailable on disk</span>
                </div>
                <p className="text-[11px]">{selectedCatalog.unavailableReason}</p>
              </div>
            )}

            {selectedIsBuiltin ? (
              <div className="space-y-3 text-fg-secondary">
                {selectedCatalog?.description && <p>{selectedCatalog.description}</p>}
                <p className="text-[11px] text-fg-muted">
                  Built-in presets cannot be edited directly. Duplicate this preset to create a
                  custom workflow.
                </p>
                <dl className="grid gap-2 sm:grid-cols-2 rounded-xl border border-hairline bg-canvas p-3 text-[11px]">
                  <div>
                    <dt className="text-fg-muted">Clarify</dt>
                    <dd className="font-medium text-fg">
                      {selectedEffective?.planning?.clarify?.enabled
                        ? `Enabled (${selectedEffective.planning.clarify.agent})`
                        : 'Off'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-fg-muted">Planners</dt>
                    <dd className="font-mono text-fg">
                      {(selectedEffective?.planning?.proposals?.agents ?? []).join(', ') || 'None'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-fg-muted">Reviews per proposal</dt>
                    <dd className="font-medium text-fg">
                      {String(selectedEffective?.planning?.crossReview?.reviewsPerProposal ?? 1)}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-fg-muted">Master review passes</dt>
                    <dd className="font-mono text-fg">
                      {(selectedEffective?.planning?.masterReviewPasses ?? [])
                        .map((p: any) => p.id)
                        .join(', ') || 'None'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-fg-muted">Implementation</dt>
                    <dd className="font-medium text-fg">
                      {selectedEffective?.implementation?.enabled ? 'Builds enabled' : 'Planning only'}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-fg-muted">Integration reviews</dt>
                    <dd className="font-medium text-fg">
                      {selectedEffective?.implementation?.integration?.reviewWaves === 'final'
                        ? 'Only after the last wave'
                        : selectedEffective?.implementation?.integration?.reviewWaves ===
                            'multi-and-final'
                          ? 'After waves with several subtasks, and the last wave'
                          : 'After every wave'}
                    </dd>
                  </div>
                </dl>
              </div>
            ) : hasMalformedSelected ? (
              <div
                role="alert"
                className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg space-y-2"
              >
                <p>
                  This workflow entry is malformed (
                  <code>
                    {typeof selectedRawEntry === 'object' && selectedRawEntry !== null
                      ? `extends: ${String((selectedRawEntry as any).extends)}`
                      : typeof selectedRawEntry}
                  </code>
                  ). Repair its base preset below or edit it in Raw JSON.
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  {selectedDef && (
                    <select
                      aria-label="Repair base preset"
                      value={presetNames.includes(selectedDef.extends) ? selectedDef.extends : ''}
                      onChange={(e) => {
                        if (e.target.value) {
                          onChangeRaw(
                            updateWorkflowMeta(raw, effectiveSelected, { extends: e.target.value })
                          )
                        }
                      }}
                      className="rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-fg"
                    >
                      <option value="">Choose a valid base preset…</option>
                      {presetNames.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  )}
                  <Button variant="secondary" size="xs" onClick={onOpenJson}>
                    Open Raw JSON
                  </Button>
                </div>
              </div>
            ) : (
              selectedDef && (
                <div className="grid gap-3 sm:grid-cols-2 pt-1">
                  <div className="space-y-1">
                    <label htmlFor="wf-edit-extends" className="block text-fg-secondary">
                      Base preset (<code>extends</code>)
                    </label>
                    <select
                      id="wf-edit-extends"
                      value={selectedDef.extends}
                      onChange={(e) =>
                        onChangeRaw(
                          updateWorkflowMeta(raw, effectiveSelected, { extends: e.target.value })
                        )
                      }
                      className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                    >
                      {presetNames.map((p) => (
                        <option key={p} value={p}>
                          {p}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="space-y-1">
                    <label htmlFor="wf-edit-desc" className="block text-fg-secondary">
                      Description (optional)
                    </label>
                    <input
                      id="wf-edit-desc"
                      type="text"
                      value={selectedDef.description ?? ''}
                      placeholder="When should tasks use this workflow?"
                      onChange={(e) =>
                        onChangeRaw(
                          updateWorkflowMeta(raw, effectiveSelected, {
                            description: e.target.value
                          })
                        )
                      }
                      onBlur={() => {
                        if (
                          selectedDef.description !== undefined &&
                          selectedDef.description !== selectedDef.description.trim()
                        ) {
                          onChangeRaw(
                            updateWorkflowMeta(raw, effectiveSelected, {
                              description: selectedDef.description.trim()
                            })
                          )
                        }
                      }}
                      className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                    />
                  </div>
                </div>
              )
            )}
          </div>

          {/* Workflow slot editors */}
          {!selectedIsBuiltin && !hasMalformedSelected && selectedEditorRaw && (
            <div key={effectiveSelected} className="space-y-4">
              <div
                role="tablist"
                aria-label="Workflow sections"
                className="flex flex-wrap items-center gap-1.5 border-b border-hairline pb-2.5"
              >
                {(
                  [
                    { id: 'planning', label: 'Planning' },
                    { id: 'passes', label: 'Review Passes' },
                    { id: 'implementation', label: 'Implementation' },
                    { id: 'agents', label: 'Agents & Fallbacks' }
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={section === t.id}
                    onClick={() => setSection(t.id)}
                    className={cn(
                      'rounded-full px-3.5 py-1 text-xs font-medium transition-colors cursor-pointer',
                      section === t.id
                        ? 'bg-accent-tint text-accent-link font-semibold'
                        : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>

              {section === 'planning' && (
                <PlanningTab
                  scope="workflow"
                  raw={selectedEditorRaw}
                  effective={selectedEffective}
                  onChangeRaw={handleEditorChange}
                />
              )}
              {section === 'passes' && (
                <PassesTab
                  scope="workflow"
                  raw={selectedEditorRaw}
                  effective={selectedEffective}
                  onChangeRaw={handleEditorChange}
                />
              )}
              {section === 'implementation' && (
                <ImplementationTab
                  scope="workflow"
                  issuePrefix={`workflows.${effectiveSelected}.`}
                  raw={selectedEditorRaw}
                  effective={selectedEffective}
                  slotSources={{
                    enabled: getWorkflowSlotSource(raw, effectiveSelected, 'implementation.enabled'),
                    builder: getWorkflowSlotSource(raw, effectiveSelected, 'implementation.builder'),
                    checks: getWorkflowSlotSource(raw, effectiveSelected, 'implementation.checks'),
                    finalChecks: getWorkflowSlotSource(
                      raw,
                      effectiveSelected,
                      'implementation.finalChecks'
                    ),
                    codeReviewPasses: getWorkflowSlotSource(
                      raw,
                      effectiveSelected,
                      'implementation.codeReviewPasses'
                    ),
                    integrationReviewPasses: getWorkflowSlotSource(
                      raw,
                      effectiveSelected,
                      'implementation.integrationReviewPasses'
                    ),
                    integration: getWorkflowSlotSource(
                      raw,
                      effectiveSelected,
                      'implementation.integration'
                    )
                  }}
                  serverIssues={serverIssues}
                  onChangeRaw={handleEditorChange}
                  onOpenJson={onOpenJson}
                />
              )}
              {section === 'agents' && (
                <AgentsTab
                  scope="workflow"
                  raw={selectedEditorRaw}
                  effective={selectedEffective}
                  slotSources={{
                    agents: getWorkflowSlotSource(raw, effectiveSelected, 'agents'),
                    fallbacks: getWorkflowSlotSource(raw, effectiveSelected, 'fallbacks')
                  }}
                  onChangeRaw={handleEditorChange}
                />
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
