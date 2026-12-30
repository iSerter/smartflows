import { useQuery } from '@tanstack/react-query'
import { Save } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import {
  ConfigValidationError,
  saveConfigApi,
  type ConfigValidationIssue
} from '../../api'
import { LoadNotice, RefreshNotice } from '../../app/LoadNotice'
import { cn } from '../../lib/cn'
import type { SettingsTabId } from '../../lib/router'
import { defaultWorkflowName, workflowNames } from '../../../../src/schemas/workflowLayers'
import {
  UNREAD_CONFIG,
  computeProjectPreviewEffective,
  configWasSaved,
  editConfigText,
  formatRawConfig,
  hasUnsavedConfig,
  resolveConfigOnDisk,
  seeConfigOnDisk,
  validateRawJson,
  type RawConfigObject
} from '../../model/settingsModel'
import {
  findOpenTasksFollowingProject,
  getDefaultWorkflowOverrideForSlot,
  getPresetNames,
  getProjectWorkflowNames,
  hasDefaultWorkflowChanged,
  setDefaultWorkflow
} from '../../model/workflowSettings'
import {
  configQuery,
  doctorQuery,
  errorMessage,
  presetsQuery,
  tasksQuery
} from '../../state/queries'
import { Button, StatusPill, pushToast } from '../../ui'
import { AgentsTab } from './AgentsTab'
import { DoctorTab } from './DoctorTab'
import { GitHubTab } from './GitHubTab'
import { ImplementationTab } from './ImplementationTab'
import { JsonTab } from './JsonTab'
import { PassesTab } from './PassesTab'
import { PlanningTab } from './PlanningTab'
import { SafetyTab } from './SafetyTab'
import { WorkflowsTab } from './WorkflowsTab'

const TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'doctor', label: 'Doctor' },
  { id: 'workflows', label: 'Workflows' },
  { id: 'agents', label: 'Agents & Fallbacks' },
  { id: 'planning', label: 'Planning' },
  { id: 'passes', label: 'Review Passes' },
  { id: 'implementation', label: 'Implementation' },
  { id: 'safety', label: 'Concurrency & Safety' },
  { id: 'github', label: 'GitHub' },
  { id: 'json', label: 'Raw JSON' }
]

/**
 * Schema errors arrive as a list, but an unknown agent only as a sentence. It names the
 * field, so it can be shown next to it.
 */
export function parseConfigIssues(message: string): ConfigValidationIssue[] {
  const reference = /(?:^|:\s+)Config error: (\S+) (references unknown agent .*)$/s.exec(message)
  return reference ? [{ path: reference[1]!, message: `This ${reference[2]!}` }] : []
}

const NO_PRESETS: Record<string, any> = {}

export function SettingsView({
  projectId,
  activeTab,
  onSelectTab,
  onConfigSaved,
  onDirtyChange
}: {
  projectId: string
  activeTab: SettingsTabId
  onSelectTab: (tab: SettingsTabId) => void
  onConfigSaved: () => Promise<void>
  onDirtyChange: (dirty: boolean) => void
}) {
  const config = useQuery(configQuery(projectId))
  const presetList = useQuery(presetsQuery())
  const doctor = useQuery(doctorQuery(projectId))
  const tasksResult = useQuery(tasksQuery(projectId))
  const presets = presetList.data ?? NO_PRESETS
  const loadedTasks = tasksResult.data?.tasks ?? []

  const [storedDraft, setDraft] = useState(UNREAD_CONFIG)
  const draft = config.data ? seeConfigOnDisk(storedDraft, config.data.raw) : storedDraft
  if (draft !== storedDraft) setDraft(draft)
  const { raw: rawDraft, text: rawJsonText } = draft

  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const [saveIssues, setSaveIssues] = useState<ConfigValidationIssue[]>([])

  const configLoaded = draft.seen !== null && presetList.data !== undefined
  const loadError = config.error ?? presetList.error
  const reload = () => {
    void config.refetch()
    if (presetList.error) void presetList.refetch()
  }
  const serverIssues =
    loadError instanceof ConfigValidationError && !configLoaded ? loadError.issues : saveIssues

  const jsonValidation = useMemo(() => validateRawJson(rawJsonText), [rawJsonText])
  const dirty = hasUnsavedConfig(draft)

  useEffect(() => {
    onDirtyChange(dirty)
    return () => onDirtyChange(false)
  }, [dirty, onDirtyChange])

  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const effectivePreview = useMemo(
    () => computeProjectPreviewEffective(rawDraft, presets),
    [rawDraft, presets]
  )
  const presetNames = useMemo(() => getPresetNames(presets), [presets])
  const projectWorkflowNames = useMemo(() => getProjectWorkflowNames(rawDraft), [rawDraft])
  const currentDefault = defaultWorkflowName(rawDraft)
  const validWorkflowNames = useMemo(
    () => workflowNames(rawDraft, presetNames),
    [rawDraft, presetNames]
  )
  const defaultChanged = useMemo(
    () => hasDefaultWorkflowChanged(config.data?.raw, rawDraft),
    [config.data?.raw, rawDraft]
  )
  const tasksAffectedByDefaultChange = useMemo(
    () => (defaultChanged ? findOpenTasksFollowingProject(loadedTasks) : []),
    [defaultChanged, loadedTasks]
  )

  const handleTextChange = (text: string) => {
    setDraft((current) => editConfigText(current, text))
    setSaveError(null)
    setSaveIssues([])
  }
  const handleVisualChange = (nextRaw: RawConfigObject) => handleTextChange(formatRawConfig(nextRaw))

  const handleTabSwitch = (target: SettingsTabId) => {
    if (activeTab === 'json' && target !== 'json') {
      if (!jsonValidation.ok || !jsonValidation.value) {
        pushToast({
          title: 'Fix invalid JSON first',
          description: 'Resolve JSON syntax errors before switching to the visual editor.',
          tone: 'danger'
        })
        return
      }
    }
    onSelectTab(target)
  }

  const handleSave = async () => {
    if (!configLoaded || !jsonValidation.ok || !jsonValidation.value) return
    setSaving(true)
    setSaveError(null)
    setSaveIssues([])
    try {
      const res = await saveConfigApi(jsonValidation.value, projectId)
      setDraft((current) => configWasSaved(current, rawJsonText, res.raw))
      await onConfigSaved()
      void doctor.refetch()
      pushToast({
        title: 'Configuration saved',
        description: 'Persisted raw overrides to smartflows.json.',
        tone: 'success'
      })
    } catch (err: any) {
      const message: string = err?.message ?? String(err)
      if (err instanceof ConfigValidationError) {
        setSaveIssues(err.issues)
        setSaveError(message)
      } else {
        const issues = parseConfigIssues(message)
        setSaveIssues(issues)
        setSaveError(
          issues.length > 0
            ? `The configuration was not saved.\n${issues.map((i) => `${i.path || 'smartflows.json'}: ${i.message}`).join('\n')}`
            : message
        )
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-5xl space-y-7 px-8 py-9">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.025em] text-fg">
              Settings &amp; Doctor
            </h1>
            {dirty && <StatusPill label="Unsaved changes" tone="attention" />}
          </div>
          {config.data && (
            <p className="font-mono text-[13px] text-fg-muted">{config.data.configPath}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Default workflow"
            value={currentDefault}
            disabled={!configLoaded || (activeTab === 'json' && !jsonValidation.ok)}
            onChange={(e) =>
              handleVisualChange(setDefaultWorkflow(rawDraft, e.target.value, presets))
            }
            className="h-9 rounded-full border border-hairline bg-surface px-4 text-sm text-fg"
          >
            {!validWorkflowNames.includes(currentDefault) && (
              <option value={currentDefault}>Default: {currentDefault} (unknown)</option>
            )}
            {projectWorkflowNames.length > 0 && (
              <optgroup label="Project workflows">
                {projectWorkflowNames.map((name) => (
                  <option key={name} value={name}>
                    Default: {name}
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Built-in presets">
              {presetNames.map((p) => (
                <option key={p} value={p}>
                  Default: {p}
                </option>
              ))}
            </optgroup>
          </select>

          <Button
            variant="primary"
            size="sm"
            disabled={saving || !configLoaded || !jsonValidation.ok || !dirty}
            onClick={() => void handleSave()}
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? 'Saving…' : 'Save smartflows.json'}</span>
          </Button>
        </div>
      </div>

      {loadError &&
        (configLoaded ? (
          <RefreshNotice detail={loadError.message} onRetry={reload} />
        ) : (
          <LoadNotice
            title="Could not read the settings"
            detail={`${loadError.message}\nIf smartflows.json is invalid, correct it in an editor. Editing here is off until it can be read.`}
            onRetry={reload}
          />
        ))}

      {saveError && (
        <div
          role="alert"
          className="rounded-xl border border-danger-border/40 bg-danger-bg px-4 py-3 text-xs text-danger-fg whitespace-pre-wrap"
        >
          {saveError}
        </div>
      )}

      {draft.changedOnDisk !== null && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-attention-border/40 bg-attention-bg px-4 py-3 text-xs text-attention-fg"
        >
          <span>
            <strong>smartflows.json changed on disk.</strong> Your unsaved edits are still here. If
            you keep and save them, they replace that change.
          </span>
          <div className="flex gap-2">
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setDraft((current) => resolveConfigOnDisk(current, 'reload'))}
            >
              Reload from disk
            </Button>
            <Button
              variant="secondary"
              size="xs"
              onClick={() => setDraft((current) => resolveConfigOnDisk(current, 'keep'))}
            >
              Keep my edits
            </Button>
          </div>
        </div>
      )}

      {tasksAffectedByDefaultChange.length > 0 && (
        <div
          role="status"
          className="rounded-xl border border-attention-border/40 bg-attention-bg px-4 py-3 text-xs text-attention-fg space-y-1"
        >
          <div className="font-semibold">
            Changing the default workflow to <code>{currentDefault}</code> will affect{' '}
            {tasksAffectedByDefaultChange.length} open{' '}
            {tasksAffectedByDefaultChange.length === 1 ? 'task that follows' : 'tasks that follow'}{' '}
            the project once saved:
          </div>
          <ul className="list-disc pl-5 font-mono text-[11px]">
            {tasksAffectedByDefaultChange.map((t) => (
              <li key={t.slug}>{t.slug}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Horizontal Tab Bar */}
      <div
        role="tablist"
        aria-label="Settings sections"
        className="flex flex-wrap items-center gap-1.5 border-b border-hairline pb-3"
      >
        {TABS.map((t) => {
          const active = activeTab === t.id
          const blocked = activeTab === 'json' && t.id !== 'json' && !jsonValidation.ok
          return (
            <button
              key={t.id}
              role="tab"
              aria-selected={active}
              disabled={blocked}
              type="button"
              onClick={() => handleTabSwitch(t.id)}
              className={cn(
                'rounded-full px-4 py-1.5 text-sm font-medium transition-colors cursor-pointer disabled:opacity-40 disabled:pointer-events-none',
                active
                  ? 'bg-accent-tint text-accent-link font-semibold'
                  : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
              )}
            >
              {t.label}
            </button>
          )
        })}
      </div>

      {/* Tab Content */}
      <fieldset disabled={!configLoaded && activeTab !== 'doctor'} className="m-0 min-w-0 border-0 p-0">
        {activeTab === 'doctor' && (
          <DoctorTab
            doctor={doctor.data ?? null}
            error={errorMessage(doctor.error)}
            probing={doctor.isFetching}
            onReprobe={() => void doctor.refetch()}
          />
        )}
        {activeTab === 'workflows' && (
          <WorkflowsTab
            raw={rawDraft}
            presets={presets}
            catalog={config.data?.workflows ?? []}
            tasks={loadedTasks}
            serverIssues={serverIssues}
            onChangeRaw={handleVisualChange}
            onOpenJson={() => handleTabSwitch('json')}
          />
        )}
        {activeTab === 'agents' && (
          <AgentsTab
            raw={rawDraft}
            effective={effectivePreview}
            presets={presets}
            overriddenByDefaultWorkflow={{
              agents: getDefaultWorkflowOverrideForSlot(rawDraft, 'agents'),
              fallbacks: getDefaultWorkflowOverrideForSlot(rawDraft, 'fallbacks')
            }}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'planning' && (
          <PlanningTab
            raw={rawDraft}
            effective={effectivePreview}
            overriddenByDefaultWorkflow={{
              clarify: getDefaultWorkflowOverrideForSlot(rawDraft, 'planning.clarify'),
              proposals: getDefaultWorkflowOverrideForSlot(rawDraft, 'planning.proposals'),
              crossReview: getDefaultWorkflowOverrideForSlot(rawDraft, 'planning.crossReview'),
              synthesis: getDefaultWorkflowOverrideForSlot(rawDraft, 'planning.synthesis')
            }}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'passes' && (
          <PassesTab
            raw={rawDraft}
            effective={effectivePreview}
            overriddenByDefaultWorkflow={getDefaultWorkflowOverrideForSlot(
              rawDraft,
              'planning.masterReviewPasses'
            )}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'implementation' && (
          <ImplementationTab
            raw={rawDraft}
            effective={effectivePreview}
            overriddenByDefaultWorkflow={{
              enabled: getDefaultWorkflowOverrideForSlot(rawDraft, 'implementation.enabled'),
              builder: getDefaultWorkflowOverrideForSlot(rawDraft, 'implementation.builder'),
              checks: getDefaultWorkflowOverrideForSlot(rawDraft, 'implementation.checks'),
              finalChecks: getDefaultWorkflowOverrideForSlot(
                rawDraft,
                'implementation.finalChecks'
              ),
              codeReviewPasses: getDefaultWorkflowOverrideForSlot(
                rawDraft,
                'implementation.codeReviewPasses'
              ),
              integrationReviewPasses: getDefaultWorkflowOverrideForSlot(
                rawDraft,
                'implementation.integrationReviewPasses'
              ),
              integration: getDefaultWorkflowOverrideForSlot(
                rawDraft,
                'implementation.integration'
              )
            }}
            serverIssues={serverIssues}
            onChangeRaw={handleVisualChange}
            onOpenDoctor={() => handleTabSwitch('doctor')}
            onOpenJson={() => handleTabSwitch('json')}
          />
        )}
        {activeTab === 'safety' && (
          <SafetyTab
            raw={rawDraft}
            effective={effectivePreview}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'github' && (
          <GitHubTab
            projectId={projectId}
            raw={rawDraft}
            effective={effectivePreview}
            validWorkflowNames={validWorkflowNames}
            serverIssues={serverIssues.filter((i) => i.path.startsWith('github'))}
            doctor={doctor.data ?? null}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'json' && (
          <JsonTab
            jsonText={rawJsonText}
            validation={jsonValidation}
            dirty={dirty}
            onChangeText={handleTextChange}
          />
        )}
      </fieldset>
    </div>
  )
}
