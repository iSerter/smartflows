import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react'
import React, { useState } from 'react'
import {
  findAgentReferences,
  reorderArray,
  resetRawSlot,
  type RawConfigObject
} from '../../model/settingsModel'
import type { WorkflowSlotSource } from '../../model/workflowSettings'
import { Button, StatusPill, Switch, pushToast } from '../../ui'

function sourcePill(
  scope: 'project' | 'workflow',
  overridden: boolean,
  source: WorkflowSlotSource | undefined,
  preset: string | undefined
) {
  if (scope === 'workflow') {
    if (source === 'workflow') return { label: 'From workflow', tone: 'human' as const }
    if (source === 'project') return { label: 'From project', tone: 'info' as const }
    return { label: `From preset ${preset ?? 'plan-standard'}`, tone: 'neutral' as const }
  }
  return {
    label: overridden ? 'Custom override' : `Inherited from ${preset}`,
    tone: overridden ? ('human' as const) : ('neutral' as const)
  }
}

export function AgentsTab({
  raw,
  effective,
  scope = 'project',
  presets,
  slotSources,
  overriddenByDefaultWorkflow,
  onChangeRaw
}: {
  raw: RawConfigObject
  effective: any
  scope?: 'project' | 'workflow'
  presets?: Record<string, any>
  slotSources?: { agents?: WorkflowSlotSource; fallbacks?: WorkflowSlotSource }
  overriddenByDefaultWorkflow?: { agents?: string | null; fallbacks?: string | null }
  onChangeRaw: (next: RawConfigObject) => void
}) {
  const [newId, setNewId] = useState('')
  const [newProvider, setNewProvider] = useState('opencode')
  const [newModel, setNewModel] = useState('opencode/deepseek-v4.1-flash-free')
  const [newFamily, setNewFamily] = useState('other')
  const [blockedRemove, setBlockedRemove] = useState<{ id: string; refs: string[] } | null>(null)

  const agentsOverridden = raw.agents !== undefined
  const fallbacksOverridden = raw.fallbacks !== undefined
  const displayAgents: Record<string, any> = effective?.agents ?? {}
  const displayFallbacks: Record<string, string[]> = effective?.fallbacks ?? {}
  const agentIds = Object.keys(displayAgents)

  const ensureAgentsOverride = (): Record<string, any> =>
    structuredClone(raw.agents ?? effective?.agents ?? {})

  const ensureFallbacksOverride = (): Record<string, string[]> =>
    structuredClone(raw.fallbacks ?? effective?.fallbacks ?? {})

  const updateAgent = (id: string, patch: Record<string, unknown>) => {
    const next = structuredClone(raw)
    const agents = ensureAgentsOverride()
    agents[id] = { ...agents[id], ...patch }
    next.agents = agents
    onChangeRaw(next)
  }

  const handleAddAgent = () => {
    const clean = newId.trim()
    if (!clean) return
    if (displayAgents[clean]) {
      pushToast({ title: `Agent '${clean}' already exists`, tone: 'attention' })
      return
    }
    const next = structuredClone(raw)
    const agents = ensureAgentsOverride()
    agents[clean] = {
      provider: newProvider,
      model: newModel.trim() || 'default',
      family: newFamily,
      requireSubscriptionAuth: true
    }
    next.agents = agents
    onChangeRaw(next)
    setNewId('')
  }

  const handleRemoveAgent = (id: string) => {
    const refs =
      scope === 'project'
        ? findAgentReferences(id, effective, raw, presets)
        : findAgentReferences(id, effective)
    if (refs.length > 0) {
      setBlockedRemove({ id, refs })
      return
    }
    setBlockedRemove(null)
    const next = structuredClone(raw)
    const agents = ensureAgentsOverride()
    delete agents[id]
    next.agents = agents
    if (next.fallbacks && id in next.fallbacks) {
      delete next.fallbacks[id]
    }
    onChangeRaw(next)
  }

  const updateFallbackChain = (owner: string, chain: string[]) => {
    const next = structuredClone(raw)
    const fbs = ensureFallbacksOverride()
    fbs[owner] = chain
    next.fallbacks = fbs
    onChangeRaw(next)
  }

  return (
    <div className="space-y-6">
      {/* Agents Section */}
      <section className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">Agents</h2>
              {(() => {
                const pill = sourcePill(scope, agentsOverridden, slotSources?.agents, effective?.preset)
                return <StatusPill label={pill.label} tone={pill.tone} />
              })()}
              {scope === 'project' && overriddenByDefaultWorkflow?.agents && (
                <StatusPill
                  label={`Overridden by default workflow ${overriddenByDefaultWorkflow.agents}`}
                  tone="attention"
                />
              )}
            </div>
            <p className="text-xs text-fg-secondary">
              Configure provider, model, family, reasoning effort, and subscription-auth enforcement.
            </p>
          </div>
          {agentsOverridden && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'agents'))}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{scope === 'workflow' ? 'Reset' : 'Reset to preset'}</span>
            </Button>
          )}
        </div>

        {blockedRemove && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg p-3 text-xs text-danger-fg space-y-1">
            <div className="font-semibold">
              Cannot remove <code>{blockedRemove.id}</code> — still referenced by:
            </div>
            <ul className="list-disc pl-5 font-mono text-[11px]">
              {blockedRemove.refs.map((r) => (
                <li key={r}>{r}</li>
              ))}
            </ul>
            <div className="text-[11px]">
              Reassign those slots in Planning, Passes, Implementation, Workflows, or Fallbacks first.
            </div>
          </div>
        )}

        <div className="space-y-2">
          {agentIds.map((id) => {
            const ag = displayAgents[id]
            return (
              <div
                key={id}
                className="grid gap-3 rounded-2xl border border-hairline bg-surface p-4 md:grid-cols-[1.1fr_1fr_1.4fr_0.9fr_0.85fr_auto_auto] items-center text-sm"
              >
                <div className="font-semibold text-fg truncate">{id}</div>
                <select
                  aria-label={`${id} provider`}
                  value={ag.provider}
                  onChange={(e) => updateAgent(id, { provider: e.target.value })}
                  className="h-9 rounded-xl border border-hairline bg-canvas px-2.5 text-[13px] text-fg"
                >
                  <option value="claude-code">claude-code</option>
                  <option value="antigravity">antigravity</option>
                  <option value="codex">codex</option>
                  <option value="opencode">opencode</option>
                </select>
                <input
                  type="text"
                  aria-label={`${id} model`}
                  value={ag.model}
                  onChange={(e) => updateAgent(id, { model: e.target.value })}
                  className="h-9 rounded-xl border border-hairline bg-canvas px-3 font-mono text-xs text-fg"
                />
                <select
                  aria-label={`${id} family`}
                  value={ag.family}
                  onChange={(e) => updateAgent(id, { family: e.target.value })}
                  className="h-9 rounded-xl border border-hairline bg-canvas px-2.5 text-[13px] text-fg"
                >
                  <option value="anthropic">anthropic</option>
                  <option value="google">google</option>
                  <option value="openai">openai</option>
                  <option value="other">other</option>
                </select>
                <select
                  aria-label={`${id} effort`}
                  value={ag.effort ?? ''}
                  onChange={(e) =>
                    updateAgent(id, { effort: e.target.value || undefined })
                  }
                  className="h-9 rounded-xl border border-hairline bg-canvas px-2.5 text-[13px] text-fg"
                >
                  <option value="">effort: auto</option>
                  <option value="low">low</option>
                  <option value="medium">medium</option>
                  <option value="high">high</option>
                </select>
                <label className="inline-flex items-center gap-2 text-xs text-fg-secondary cursor-pointer">
                  <Switch
                    checked={ag.requireSubscriptionAuth !== false}
                    onCheckedChange={(checked) =>
                      updateAgent(id, { requireSubscriptionAuth: checked })
                    }
                    ariaLabel={`${id} require subscription auth`}
                  />
                  <span>Sub auth</span>
                </label>
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`Remove ${id}`}
                  onClick={() => handleRemoveAgent(id)}
                  className="text-danger-fg hover:bg-danger-bg px-2"
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            )
          })}
        </div>

        {/* Add Agent row */}
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-hairline bg-surface-subtle/40 p-3 text-xs">
          <input
            type="text"
            placeholder="new-agent-id"
            value={newId}
            onChange={(e) => setNewId(e.target.value)}
            className="rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-fg"
          />
          <select
            value={newProvider}
            onChange={(e) => setNewProvider(e.target.value)}
            className="rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-fg"
          >
            <option value="opencode">opencode</option>
            <option value="claude-code">claude-code</option>
            <option value="antigravity">antigravity</option>
            <option value="codex">codex</option>
          </select>
          <input
            type="text"
            placeholder="model string"
            value={newModel}
            onChange={(e) => setNewModel(e.target.value)}
            className="min-w-[200px] flex-1 rounded-lg border border-hairline bg-surface px-2.5 py-1.5 font-mono text-[11px] text-fg"
          />
          <select
            value={newFamily}
            onChange={(e) => setNewFamily(e.target.value)}
            className="rounded-lg border border-hairline bg-surface px-2.5 py-1.5 text-fg"
          >
            <option value="other">other</option>
            <option value="anthropic">anthropic</option>
            <option value="google">google</option>
            <option value="openai">openai</option>
          </select>
          <Button variant="secondary" size="xs" onClick={handleAddAgent}>
            <Plus className="h-3.5 w-3.5" />
            <span>Add agent</span>
          </Button>
        </div>
      </section>

      {/* Fallbacks Section */}
      <section className="space-y-3 border-t border-hairline pt-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold text-fg">Fallback Chains</h2>
              {(() => {
                const pill = sourcePill(
                  scope,
                  fallbacksOverridden,
                  slotSources?.fallbacks,
                  effective?.preset
                )
                return <StatusPill label={pill.label} tone={pill.tone} />
              })()}
              {scope === 'project' && overriddenByDefaultWorkflow?.fallbacks && (
                <StatusPill
                  label={`Overridden by default workflow ${overriddenByDefaultWorkflow.fallbacks}`}
                  tone="attention"
                />
              )}
            </div>
            <p className="text-xs text-fg-secondary">
              Ordered fallback agents tried automatically if a primary CLI hits quota or auth failure.
            </p>
          </div>
          {fallbacksOverridden && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'fallbacks'))}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{scope === 'workflow' ? 'Reset' : 'Reset to preset'}</span>
            </Button>
          )}
        </div>

        <div className="grid gap-3 md:grid-cols-2">
          {agentIds.map((owner) => {
            const chain: string[] = displayFallbacks[owner] ?? []
            const available = agentIds.filter((a) => a !== owner && !chain.includes(a))
            return (
              <div
                key={owner}
                className="rounded-xl border border-hairline bg-surface p-3 space-y-2 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-fg">{owner}</span>
                  {available.length > 0 && (
                    <select
                      aria-label={`Add fallback for ${owner}`}
                      value=""
                      onChange={(e) => {
                        if (e.target.value) {
                          updateFallbackChain(owner, [...chain, e.target.value])
                        }
                      }}
                      className="rounded-md border border-hairline bg-canvas px-2 py-1 text-[11px] text-fg"
                    >
                      <option value="">+ Add fallback…</option>
                      {available.map((a) => (
                        <option key={a} value={a}>
                          {a}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                {chain.length === 0 ? (
                  <div className="text-[11px] text-fg-muted">No fallbacks configured.</div>
                ) : (
                  <div className="space-y-1">
                    {chain.map((fb, idx) => (
                      <div
                        key={fb}
                        className="flex items-center justify-between rounded-lg border border-hairline bg-canvas px-2.5 py-1"
                      >
                        <span className="font-mono text-[11px] text-fg">
                          {idx + 1}. {fb}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            aria-label="Move up"
                            onClick={() =>
                              updateFallbackChain(owner, reorderArray(chain, idx, idx - 1))
                            }
                            className="rounded p-1 text-fg-muted hover:text-fg disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === chain.length - 1}
                            aria-label="Move down"
                            onClick={() =>
                              updateFallbackChain(owner, reorderArray(chain, idx, idx + 1))
                            }
                            className="rounded p-1 text-fg-muted hover:text-fg disabled:opacity-30 cursor-pointer"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Remove ${fb} fallback`}
                            onClick={() =>
                              updateFallbackChain(
                                owner,
                                chain.filter((x) => x !== fb)
                              )
                            }
                            className="rounded p-1 text-danger-fg hover:bg-danger-bg cursor-pointer"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    </div>
  )
}
