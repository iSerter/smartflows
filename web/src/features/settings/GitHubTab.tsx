import { AlertTriangle, ExternalLink, Plus, RotateCcw, Trash2, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import React, { useMemo, useState } from 'react'
import type { ConfigValidationIssue } from '../../api'
import { LoadNotice, RefreshNotice } from '../../app/LoadNotice'
import {
  getGithubDraft,
  resetRawSlot,
  setGithubField,
  validateGithubDraft,
  type RawConfigObject
} from '../../model/settingsModel'
import {
  getPresetNames,
  getProjectWorkflowNames,
  removeGithubWorkflowLabel,
  setGithubWorkflow,
  setGithubWorkflowLabel
} from '../../model/workflowSettings'
import { errorMessage, githubQuery } from '../../state/queries'
import { Button, StatusPill, Switch } from '../../ui'

function TagListEditor({
  label,
  hint,
  placeholder,
  values,
  error,
  onChange
}: {
  label: string
  hint?: string
  placeholder: string
  values: string[]
  error?: string
  onChange: (next: string[]) => void
}) {
  const [input, setInput] = useState('')

  const addTag = () => {
    const trimmed = input.trim()
    if (!trimmed) return
    if (!values.includes(trimmed)) {
      onChange([...values, trimmed])
    }
    setInput('')
  }

  return (
    <div className="space-y-1.5">
      <label className="block font-medium text-fg">{label}</label>
      {hint && <p className="text-[11px] text-fg-muted">{hint}</p>}
      <div className="flex flex-wrap gap-1.5">
        {values.map((v) => (
          <span
            key={v}
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-subtle px-2.5 py-0.5 font-mono text-[11px] text-fg"
          >
            <span>{v}</span>
            <button
              type="button"
              aria-label={`Remove ${v}`}
              onClick={() => onChange(values.filter((x) => x !== v))}
              className="text-fg-muted hover:text-danger-fg cursor-pointer"
            >
              <X className="h-3 w-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          placeholder={placeholder}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault()
              addTag()
            }
          }}
          className="flex-1 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg font-mono text-xs"
        />
        <Button variant="secondary" size="xs" onClick={addTag}>
          <Plus className="h-3.5 w-3.5" />
          <span>Add</span>
        </Button>
      </div>
      {error && <p className="text-[11px] text-danger-fg">{error}</p>}
    </div>
  )
}

export function GitHubTab({
  projectId,
  raw,
  effective,
  validWorkflowNames,
  serverIssues,
  doctor,
  onChangeRaw
}: {
  projectId: string
  raw: RawConfigObject
  effective: any
  validWorkflowNames: readonly string[]
  serverIssues?: ConfigValidationIssue[]
  doctor?: any | null
  onChangeRaw: (next: RawConfigObject) => void
}) {
  const status = useQuery(githubQuery(projectId))
  const ghStatus = status.data
  const statusError = errorMessage(status.error)

  const draft = useMemo(
    () => getGithubDraft(raw, effective?.github),
    [raw, effective?.github]
  )

  const clientIssues = useMemo(
    () => validateGithubDraft(draft, validWorkflowNames),
    [draft, validWorkflowNames]
  )
  const allIssues = useMemo(() => {
    const map = new Map<string, string>()
    for (const iss of clientIssues) map.set(iss.path, iss.message)
    for (const iss of serverIssues ?? []) map.set(iss.path, iss.message)
    return map
  }, [clientIssues, serverIssues])

  const setField = (path: string, value: unknown) => {
    onChangeRaw(setGithubField(raw, path, value))
  }

  const projectWorkflowNames = useMemo(() => getProjectWorkflowNames(raw), [raw])
  const builtinPresetNames = useMemo(() => {
    const projectSet = new Set(projectWorkflowNames)
    const fromValid = validWorkflowNames.filter((n) => !projectSet.has(n))
    return fromValid.length > 0 ? fromValid : getPresetNames()
  }, [projectWorkflowNames, validWorkflowNames])

  const selectedWorkflow = draft.workflow ?? draft.preset ?? ''
  const isLegacyPresetOnly = Boolean(raw.github?.preset && !raw.github?.workflow)
  const workflowLabels = draft.workflowLabels ?? {}
  const [newLabelKey, setNewLabelKey] = useState('')
  const [newLabelTarget, setNewLabelTarget] = useState(validWorkflowNames[0] ?? 'plan-standard')
  const [labelError, setLabelError] = useState<string | null>(null)

  const handleAddWorkflowLabel = () => {
    const label = newLabelKey.trim()
    if (!label) {
      setLabelError('Enter a GitHub label name.')
      return
    }
    if (Object.hasOwn(workflowLabels, label)) {
      setLabelError(`Label "${label}" is already mapped.`)
      return
    }
    const target = validWorkflowNames.includes(newLabelTarget)
      ? newLabelTarget
      : (validWorkflowNames[0] ?? 'plan-standard')
    onChangeRaw(setGithubWorkflowLabel(raw, label, target))
    setNewLabelKey('')
    setLabelError(null)
  }

  const detectedRepo = ghStatus?.repo || doctor?.github?.repo || null
  const localHostname = ghStatus?.hostname || null
  const previewBase =
    draft.workbenchBaseUrl?.trim().replace(/\/+$/, '') ||
    `http://${effective?.server?.host ?? '127.0.0.1'}:${effective?.server?.port ?? 4317}`
  const previewDeepLink = `${previewBase}/#/p/${encodeURIComponent(projectId)}/t/gh-123-example`

  return (
    <div className="space-y-5 text-xs">
      {/* Enable + Status */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Opt-In GitHub Automation</h3>
            <StatusPill
              label={raw.github ? 'Override' : 'Default (Off)'}
              tone={raw.github ? 'human' : 'neutral'}
            />
            {!ghStatus && statusError === null && <StatusPill label="Checking the poller…" />}
            {ghStatus?.state && ghStatus.state !== 'disabled' && (
              <StatusPill
                label={`Poller: ${ghStatus.state}`}
                tone={
                  ghStatus.state === 'polling'
                    ? 'success'
                    : ghStatus.state === 'standby'
                      ? 'info'
                      : 'attention'
                }
              />
            )}
          </div>
          {raw.github && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'github'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        {statusError !== null &&
          (ghStatus ? (
            <RefreshNotice detail={statusError} onRetry={() => void status.refetch()} />
          ) : (
            <LoadNotice
              title="Could not load the GitHub status"
              detail={statusError}
              onRetry={() => void status.refetch()}
            />
          ))}

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2.5 cursor-pointer">
          <div>
            <div className="font-medium text-fg">Enable outbound GitHub polling &amp; Draft PR sync</div>
            <div className="text-[11px] text-fg-muted">
              Off by default. Uses outbound <code>gh api</code> ETags; never mutates your primary checkout.
            </div>
          </div>
          <Switch
            checked={Boolean(draft.enabled)}
            onCheckedChange={(v) => setField('enabled', v)}
            ariaLabel="Enable GitHub automation"
          />
        </label>

        {allIssues.size > 0 && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-danger-fg space-y-1">
            <div className="flex items-center gap-1.5 font-semibold">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Fix validation issues before saving</span>
            </div>
            <ul className="list-disc pl-5 space-y-0.5 text-[11px]">
              {[...allIssues.entries()].map(([p, msg]) => (
                <li key={p}>
                  <code>{p}</code>: {msg}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      {/* Access Control & Multi-Host */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-4">
        <div className="space-y-1">
          <h3 className="text-sm font-semibold text-fg">Allowlist &amp; Subscription Safety</h3>
          <p className="text-[11px] text-fg-muted">
            List only the subscription owner. SmartFlows runs agents on your personal subscription.
          </p>
        </div>

        <TagListEditor
          label="Allowed GitHub actors (required when enabled)"
          placeholder="github-username"
          values={draft.allowedActors}
          error={allIssues.get('github.allowedActors')}
          onChange={(next) => setField('allowedActors', next)}
        />

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
          <div>
            <div className="font-medium text-fg">Require issue author to be allowlisted</div>
            <div className="text-[11px] text-fg-muted">
              Recommended. Rejects outsider-authored issues even if labeled by an allowlisted actor.
            </div>
          </div>
          <Switch
            checked={Boolean(draft.requireAllowlistedAuthor)}
            onCheckedChange={(v) => setField('requireAllowlistedAuthor', v)}
            ariaLabel="Require allowlisted issue author"
          />
        </label>

        <TagListEditor
          label="Poller hosts (optional hostname allowlist)"
          hint={
            localHostname
              ? `Empty polls on any host (Doctor warns). This host: ${localHostname}`
              : 'Empty polls on any host (Doctor warns). Restrict to one machine when running on multiple hosts.'
          }
          placeholder={localHostname ?? 'devbox'}
          values={draft.pollerHosts}
          onChange={(next) => setField('pollerHosts', next)}
        />
      </section>

      {/* Repository, Triggers & Branching */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-4">
        <h3 className="text-sm font-semibold text-fg">Repository, Triggers &amp; PR Sync</h3>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label className="block text-fg-secondary">Repository (owner/name)</label>
            <input
              type="text"
              value={draft.repo ?? ''}
              placeholder={
                detectedRepo
                  ? `auto-detected from ${draft.remote}: ${detectedRepo}`
                  : 'auto-detected from origin'
              }
              onChange={(e) => setField('repo', e.target.value.trim() || null)}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
            />
            {allIssues.get('github.repo') && (
              <p className="text-[11px] text-danger-fg">{allIssues.get('github.repo')}</p>
            )}
          </div>

          <div className="space-y-1">
            <label className="block text-fg-secondary">Base branch (blank = repo default)</label>
            <input
              type="text"
              value={draft.baseBranch ?? ''}
              placeholder="default branch"
              onChange={(e) => setField('baseBranch', e.target.value.trim() || null)}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-fg-secondary">Trigger label (blank = disabled)</label>
            <input
              type="text"
              value={draft.triggers.label ?? ''}
              placeholder="smartflows:plan"
              onChange={(e) => setField('triggers.label', e.target.value.trim() || null)}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
            />
          </div>

          <div className="space-y-1">
            <label className="block text-fg-secondary">Slash command (blank = disabled)</label>
            <input
              type="text"
              value={draft.triggers.slashCommand ?? ''}
              placeholder="/smartflows plan"
              onChange={(e) =>
                setField('triggers.slashCommand', e.target.value.trim() || null)
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
            />
          </div>
          {allIssues.get('github.triggers') && (
            <p className="sm:col-span-2 text-[11px] text-danger-fg">
              {allIssues.get('github.triggers')}
            </p>
          )}

          <div className="space-y-1">
            <label className="block text-fg-secondary">Branch prefix</label>
            <input
              type="text"
              value={draft.branchPrefix}
              onChange={(e) => setField('branchPrefix', e.target.value)}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
            />
            {allIssues.get('github.branchPrefix') && (
              <p className="text-[11px] text-danger-fg">
                {allIssues.get('github.branchPrefix')}
              </p>
            )}
          </div>

          <div className="space-y-1">
            <label className="block text-fg-secondary">Workflow override (optional)</label>
            <select
              aria-label="GitHub workflow override"
              value={selectedWorkflow}
              onChange={(e) => onChangeRaw(setGithubWorkflow(raw, e.target.value || null))}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              <option value="">Follow project default</option>
              {selectedWorkflow && !validWorkflowNames.includes(selectedWorkflow) && (
                <option value={selectedWorkflow}>{selectedWorkflow} (unknown)</option>
              )}
              {projectWorkflowNames.length > 0 && (
                <optgroup label="Project workflows">
                  {projectWorkflowNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Built-in presets">
                {builtinPresetNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            </select>
            {isLegacyPresetOnly && (
              <p className="text-[11px] text-fg-muted">
                Currently set via legacy <code>github.preset</code> (<code>{raw.github?.preset}</code>
                ). Changing this writes <code>github.workflow</code>.
              </p>
            )}
            {allIssues.get('github.workflow') && (
              <p className="text-[11px] text-danger-fg">{allIssues.get('github.workflow')}</p>
            )}
          </div>
        </div>

        {/* Workflow label mapping */}
        <div className="space-y-2 rounded-xl border border-hairline bg-canvas/50 p-3">
          <div>
            <div className="font-medium text-fg">Workflow label mapping</div>
            <p className="text-[11px] text-fg-muted">
              Map exact GitHub labels to workflows. These labels only select the workflow; the
              trigger label or slash command above still starts intake.
            </p>
          </div>

          {Object.keys(workflowLabels).length > 0 && (
            <div className="space-y-1.5">
              {Object.keys(workflowLabels).map((label) => {
                if (!Object.hasOwn(workflowLabels, label)) return null
                const target = workflowLabels[label] ?? ''
                const rowError = allIssues.get(`github.workflowLabels.${label}`)
                return (
                  <div key={label} className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="min-w-[140px] flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-fg">
                        {label}
                      </code>
                      <select
                        aria-label={`Workflow for label ${label}`}
                        value={target}
                        onChange={(e) =>
                          onChangeRaw(setGithubWorkflowLabel(raw, label, e.target.value))
                        }
                        className="min-w-[160px] rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                      >
                        {target && !validWorkflowNames.includes(target) && (
                          <option value={target}>{target} (unknown)</option>
                        )}
                        {projectWorkflowNames.length > 0 && (
                          <optgroup label="Project workflows">
                            {projectWorkflowNames.map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        <optgroup label="Built-in presets">
                          {builtinPresetNames.map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                        </optgroup>
                      </select>
                      <Button
                        variant="ghost"
                        size="xs"
                        aria-label={`Remove label mapping ${label}`}
                        onClick={() => onChangeRaw(removeGithubWorkflowLabel(raw, label))}
                        className="text-danger-fg hover:bg-danger-bg"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    {rowError && <p className="text-[11px] text-danger-fg">{rowError}</p>}
                  </div>
                )
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <input
              type="text"
              aria-label="New workflow label"
              placeholder="workflow:feature"
              value={newLabelKey}
              onChange={(e) => {
                setNewLabelKey(e.target.value)
                setLabelError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  handleAddWorkflowLabel()
                }
              }}
              className="min-w-[160px] flex-1 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-xs text-fg"
            />
            <select
              aria-label="Workflow for new label"
              value={
                validWorkflowNames.includes(newLabelTarget)
                  ? newLabelTarget
                  : (validWorkflowNames[0] ?? '')
              }
              onChange={(e) => setNewLabelTarget(e.target.value)}
              className="min-w-[160px] rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              {projectWorkflowNames.length > 0 && (
                <optgroup label="Project workflows">
                  {projectWorkflowNames.map((name) => (
                    <option key={name} value={name}>
                      {name}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="Built-in presets">
                {builtinPresetNames.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </optgroup>
            </select>
            <Button variant="secondary" size="xs" onClick={handleAddWorkflowLabel}>
              <Plus className="h-3.5 w-3.5" />
              <span>Add mapping</span>
            </Button>
          </div>
          {labelError && <p className="text-[11px] text-danger-fg">{labelError}</p>}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-fg-secondary">Poll interval (seconds, ≥30)</label>
            <input
              type="number"
              min={30}
              value={draft.pollIntervalSeconds}
              onChange={(e) =>
                setField('pollIntervalSeconds', Math.max(30, parseInt(e.target.value, 10) || 60))
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Max intakes / hour</label>
            <input
              type="number"
              min={1}
              value={draft.maxIntakesPerHour}
              onChange={(e) =>
                setField('maxIntakesPerHour', Math.max(1, parseInt(e.target.value, 10) || 4))
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Max concurrent issue tasks</label>
            <input
              type="number"
              min={1}
              value={draft.maxConcurrentIssueTasks}
              onChange={(e) =>
                setField(
                  'maxConcurrentIssueTasks',
                  Math.max(1, parseInt(e.target.value, 10) || 1)
                )
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
        </div>

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
          <div>
            <div className="font-medium text-fg">Create Draft PR at first human gate</div>
            <div className="text-[11px] text-fg-muted">
              Pushes <code>{draft.branchPrefix}&lt;slug&gt;</code> and opens a Draft PR referencing the issue.
            </div>
          </div>
          <Switch
            checked={Boolean(draft.createDraftPr)}
            onCheckedChange={(v) => setField('createDraftPr', v)}
            ariaLabel="Create Draft PR"
          />
        </label>

        <div className="space-y-1.5">
          <label className="block text-fg-secondary">Workbench base URL</label>
          <input
            type="url"
            value={draft.workbenchBaseUrl ?? ''}
            placeholder="https://devbox.your-tailnet.ts.net"
            onChange={(e) => setField('workbenchBaseUrl', e.target.value.trim() || null)}
            className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 font-mono text-fg"
          />
          {allIssues.get('github.workbenchBaseUrl') && (
            <p className="text-[11px] text-danger-fg">
              {allIssues.get('github.workbenchBaseUrl')}
            </p>
          )}
          <div className="flex items-center gap-1.5 rounded-lg border border-hairline bg-surface-subtle/60 px-2.5 py-1.5 font-mono text-[11px] text-fg-muted">
            <ExternalLink className="h-3 w-3 shrink-0" />
            <span className="truncate">Deep-link preview: {previewDeepLink}</span>
          </div>
        </div>
      </section>
    </div>
  )
}
