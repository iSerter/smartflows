import { Save } from 'lucide-react'
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ConfigValidationError,
  fetchConfig,
  fetchDoctor,
  fetchPresets,
  saveConfigApi,
  type ConfigValidationIssue
} from '../../api'
import { cn } from '../../lib/cn'
import type { SettingsTabId } from '../../lib/router'
import {
  computePreviewEffective,
  updateRawPreset,
  validateRawJson,
  type RawConfigObject
} from '../../model/settingsModel'
import { Button, StatusPill, pushToast } from '../../ui'
import { AgentsTab } from './AgentsTab'
import { DoctorTab } from './DoctorTab'
import { GitHubTab } from './GitHubTab'
import { ImplementationTab } from './ImplementationTab'
import { JsonTab } from './JsonTab'
import { PassesTab } from './PassesTab'
import { PlanningTab } from './PlanningTab'
import { SafetyTab } from './SafetyTab'

const TABS: Array<{ id: SettingsTabId; label: string }> = [
  { id: 'doctor', label: 'Doctor' },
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
  const reference = /^Config error: (\S+) (references unknown agent .*)$/s.exec(message)
  return reference ? [{ path: reference[1]!, message: `This ${reference[2]!}` }] : []
}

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
  const [doctor, setDoctor] = useState<any | null>(null)
  const [probingDoctor, setProbingDoctor] = useState(false)
  const [presets, setPresets] = useState<Record<string, any>>({})
  const [configPath, setConfigPath] = useState('')
  const [savedJson, setSavedJson] = useState('')
  const [rawDraft, setRawDraft] = useState<RawConfigObject>({ version: 1, preset: 'plan-standard' })
  const [rawJsonText, setRawJsonText] = useState('')
  const [saving, setSaving] = useState(false)
  /** Until the file was read, the draft is a placeholder that must never be saved over it. */
  const [configLoaded, setConfigLoaded] = useState(false)
  const [serverError, setServerError] = useState<string | null>(null)
  const [serverIssues, setServerIssues] = useState<ConfigValidationIssue[]>([])

  const abortRef = useRef<AbortController | null>(null)

  const loadConfigAndPresets = useCallback(async () => {
    abortRef.current?.abort()
    const ac = new AbortController()
    abortRef.current = ac
    setConfigLoaded(false)
    try {
      const [cfgRes, preRes] = await Promise.all([
        fetchConfig(projectId, ac.signal),
        fetchPresets(ac.signal)
      ])
      if (ac.signal.aborted) return
      setPresets(preRes.presets)
      setConfigPath(cfgRes.configPath)
      const pretty = JSON.stringify(cfgRes.raw, null, 2)
      setRawDraft(cfgRes.raw)
      setRawJsonText(pretty)
      setSavedJson(pretty)
      setConfigLoaded(true)
      setServerError(null)
      setServerIssues([])
    } catch (err: any) {
      if (!ac.signal.aborted) {
        setServerIssues(err instanceof ConfigValidationError ? err.issues : [])
        setServerError(err?.message ?? String(err))
      }
    }
  }, [projectId])

  const probeDoctor = useCallback(async () => {
    setProbingDoctor(true)
    try {
      const res = await fetchDoctor(projectId)
      setDoctor(res.report)
    } catch (err: any) {
      pushToast({
        title: 'Doctor probe failed',
        description: err?.message ?? String(err),
        tone: 'danger'
      })
    } finally {
      setProbingDoctor(false)
    }
  }, [projectId])

  useEffect(() => {
    void loadConfigAndPresets()
    void probeDoctor()
    return () => {
      abortRef.current?.abort()
    }
  }, [loadConfigAndPresets, probeDoctor])

  const jsonValidation = useMemo(() => validateRawJson(rawJsonText), [rawJsonText])
  const dirty = rawJsonText !== savedJson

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
    () => computePreviewEffective(rawDraft, presets),
    [rawDraft, presets]
  )

  const handleVisualChange = (nextRaw: RawConfigObject) => {
    setRawDraft(nextRaw)
    setRawJsonText(JSON.stringify(nextRaw, null, 2))
    setServerError(null)
    setServerIssues([])
  }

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
      setRawDraft(jsonValidation.value)
    }
    onSelectTab(target)
  }

  const handleSave = async () => {
    if (!configLoaded || !jsonValidation.ok || !jsonValidation.value) return
    setSaving(true)
    setServerError(null)
    setServerIssues([])
    try {
      const payload = activeTab === 'json' ? jsonValidation.value : rawDraft
      const res = await saveConfigApi(payload, projectId)
      const pretty = JSON.stringify(res.raw, null, 2)
      setRawDraft(res.raw)
      setRawJsonText(pretty)
      setSavedJson(pretty)
      await onConfigSaved()
      void probeDoctor()
      pushToast({
        title: 'Configuration saved',
        description: 'Persisted raw overrides to smartflows.json.',
        tone: 'success'
      })
    } catch (err: any) {
      const message: string = err?.message ?? String(err)
      if (err instanceof ConfigValidationError) {
        setServerIssues(err.issues)
        setServerError(message)
      } else {
        const issues = parseConfigIssues(message)
        setServerIssues(issues)
        setServerError(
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
          {configPath && (
            <p className="font-mono text-[13px] text-fg-muted">{configPath}</p>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            aria-label="Project preset"
            value={rawDraft.preset ?? 'plan-standard'}
            disabled={!configLoaded || (activeTab === 'json' && !jsonValidation.ok)}
            onChange={(e) =>
              handleVisualChange(updateRawPreset(rawDraft, e.target.value))
            }
            className="h-9 rounded-full border border-hairline bg-surface px-4 text-sm text-fg"
          >
            {Object.keys(presets).length > 0
              ? Object.keys(presets).map((p) => (
                  <option key={p} value={p}>
                    Preset: {p}
                  </option>
                ))
              : ['plan-standard', 'plan-deep', 'full-factory', 'quick-build'].map((p) => (
                  <option key={p} value={p}>
                    Preset: {p}
                  </option>
                ))}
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

      {serverError && (
        <div
          role="alert"
          className="rounded-xl border border-danger-border/40 bg-danger-bg px-4 py-3 text-xs text-danger-fg whitespace-pre-wrap"
        >
          {serverError}
          {!configLoaded && (
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <span>Correct smartflows.json in an editor, then reload. Editing here is off until it can be read.</span>
              <Button variant="secondary" size="sm" onClick={() => void loadConfigAndPresets()}>
                Reload
              </Button>
            </div>
          )}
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
            doctor={doctor}
            probing={probingDoctor}
            onReprobe={() => void probeDoctor()}
          />
        )}
        {activeTab === 'agents' && (
          <AgentsTab
            raw={rawDraft}
            effective={effectivePreview}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'planning' && (
          <PlanningTab
            raw={rawDraft}
            effective={effectivePreview}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'passes' && (
          <PassesTab
            raw={rawDraft}
            effective={effectivePreview}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'implementation' && (
          <ImplementationTab
            raw={rawDraft}
            effective={effectivePreview}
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
            serverIssues={serverIssues.filter((i) => i.path.startsWith('github'))}
            doctor={doctor}
            onChangeRaw={handleVisualChange}
          />
        )}
        {activeTab === 'json' && (
          <JsonTab
            jsonText={rawJsonText}
            validation={jsonValidation}
            dirty={dirty}
            onChangeText={(txt) => {
              setRawJsonText(txt)
              setServerError(null)
              setServerIssues([])
              const check = validateRawJson(txt)
              if (check.ok && check.value) {
                setRawDraft(check.value)
              }
            }}
          />
        )}
      </fieldset>
    </div>
  )
}
