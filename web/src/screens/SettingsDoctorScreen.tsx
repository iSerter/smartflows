import { useEffect, useState } from 'react'
import {
  fetchConfig,
  fetchDoctor,
  fetchPresets,
  saveConfigApi
} from '../api'

export function SettingsDoctorScreen({
  projectId,
  onConfigSaved
}: {
  projectId: string
  onConfigSaved: () => Promise<void>
}) {
  const [doctor, setDoctor] = useState<any | null>(null)
  const [presets, setPresets] = useState<Record<string, any>>({})
  const [draftConfig, setDraftConfig] = useState<any | null>(null)
  const [rawJsonText, setRawJsonText] = useState('')
  const [tab, setTab] = useState<'form' | 'json'>('form')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null)

  // New agent quick-adder fields
  const [newAgentId, setNewAgentId] = useState('')
  const [newAgentProvider, setNewAgentProvider] = useState('opencode')
  const [newAgentModel, setNewAgentModel] = useState('opencode-go/kimi-k3.1-pro')
  const [newAgentFamily, setNewAgentFamily] = useState('other')

  const loadAll = async () => {
    setLoading(true)
    try {
      const [docRes, cfgRes, preRes] = await Promise.all([
        fetchDoctor(projectId),
        fetchConfig(projectId),
        fetchPresets()
      ])
      setDoctor(docRes.report)
      setPresets(preRes.presets)
      setDraftConfig(cfgRes.effective)
      setRawJsonText(JSON.stringify(cfgRes.effective, null, 2))
    } catch (err: any) {
      setMessage({ kind: 'err', text: err?.message ?? String(err) })
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAll()
  }, [projectId])

  const syncDraft = (next: any) => {
    setDraftConfig(next)
    setRawJsonText(JSON.stringify(next, null, 2))
  }

  const handleLoadPresetTemplate = (presetName: string) => {
    const tpl = presets[presetName]
    if (!tpl) return
    syncDraft(structuredClone(tpl))
    setMessage({
      kind: 'ok',
      text: `Loaded '${presetName}' preset template into editor. Click Save Configuration to persist smartflows.json.`
    })
  }

  const handleSave = async () => {
    setSaving(true)
    setMessage(null)
    try {
      const payload = tab === 'json' ? JSON.parse(rawJsonText) : draftConfig
      const saved = await saveConfigApi(payload, projectId)
      syncDraft(saved.effective)
      await onConfigSaved()
      const docRes = await fetchDoctor(projectId)
      setDoctor(docRes.report)
      setMessage({ kind: 'ok', text: 'Saved smartflows.json and refreshed subscription health.' })
    } catch (err: any) {
      setMessage({ kind: 'err', text: err?.message ?? String(err) })
    } finally {
      setSaving(false)
    }
  }

  if (loading && !draftConfig) {
    return <div className="p-8 text-sm text-slate-400">Probing CLI subscription health...</div>
  }

  const agentIds = Object.keys(draftConfig?.agents ?? {})
  const passes: any[] = draftConfig?.planning?.masterReviewPasses ?? []

  return (
    <div className="space-y-6">
      {/* Live Doctor Health Grid */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-100">
              Subscription &amp; CLI Doctor (`smartflows doctor`)
            </h2>
            <p className="text-xs text-slate-400">
              Zero-token subscription verification (`claude.ai`, `agy` OAuth + quota, `codex`, `opencode-go`) &amp; media tools.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span
              className={`rounded-full border px-3 py-0.5 text-xs font-semibold ${
                doctor?.overallHealthy
                  ? 'border-emerald-600 bg-emerald-950 text-emerald-300'
                  : 'border-amber-600 bg-amber-950 text-amber-300'
              }`}
            >
              {doctor?.overallHealthy ? 'ALL ROLES CALLABLE' : 'CHECK WARNINGS'}
            </span>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
            >
              Re-Probe CLIs
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-slate-400">
                <th className="py-2 pr-3">Agent ID</th>
                <th className="py-2 pr-3">Provider &amp; Version</th>
                <th className="py-2 pr-3">Model &amp; Family</th>
                <th className="py-2 pr-3">Subscription Auth Status</th>
                <th className="py-2">Fallback</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {(doctor?.agents ?? []).map((a: any) => (
                <tr key={a.agentId}>
                  <td className="py-2.5 pr-3 font-semibold text-slate-100">{a.agentId}</td>
                  <td className="py-2.5 pr-3 text-slate-300">
                    <code>{a.provider}</code> {a.version ? `v${a.version}` : '(missing)'}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-300">
                    <code>{a.model}</code> · <span className="text-slate-400">{a.family}</span>
                  </td>
                  <td className="py-2.5 pr-3">
                    <span
                      className={`inline-block rounded px-2 py-0.5 text-[11px] ${
                        a.callable
                          ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                          : 'bg-amber-950 text-amber-300 border border-amber-700'
                      }`}
                    >
                      {a.detail}
                    </span>
                    {a.loginExpiresAt && (
                      <span className="ml-2 text-[11px] text-slate-500">
                        expires {new Date(a.loginExpiresAt).toLocaleDateString()}
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 text-slate-400">
                    {a.fallbackAgentId ? <code>{a.fallbackAgentId}</code> : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3 text-xs text-slate-400">
          <div>
            Host Tools: <code>git</code>={doctor?.tools?.git ? 'OK' : 'MISSING'} ·{' '}
            <code>ffmpeg</code>={doctor?.tools?.ffmpeg ? 'OK' : 'MISSING'} ·{' '}
            <code>ffprobe</code>={doctor?.tools?.ffprobe ? 'OK' : 'MISSING'}
          </div>
          {doctor?.antigravityUsage && (
            <div className="truncate max-w-xl text-slate-400">
              Antigravity Quota:{' '}
              <code>
                {typeof doctor.antigravityUsage === 'string'
                  ? doctor.antigravityUsage.slice(0, 90)
                  : JSON.stringify(doctor.antigravityUsage).slice(0, 90)}
              </code>
            </div>
          )}
        </div>
      </div>

      {message && (
        <div
          className={`rounded-lg border px-4 py-3 text-xs ${
            message.kind === 'ok'
              ? 'border-emerald-700 bg-emerald-950/60 text-emerald-200'
              : 'border-rose-700 bg-rose-950/60 text-rose-200'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Configuration Editor (`smartflows.json`) */}
      {draftConfig && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/60 p-5 space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <h2 className="text-base font-bold text-slate-100">
                Project Configuration (`smartflows.json`)
              </h2>
              <div className="ml-3 flex rounded-lg border border-slate-700 overflow-hidden text-xs">
                <button
                  type="button"
                  onClick={() => setTab('form')}
                  className={`px-3 py-1 ${
                    tab === 'form' ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-300'
                  }`}
                >
                  Structured Form
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRawJsonText(JSON.stringify(draftConfig, null, 2))
                    setTab('json')
                  }}
                  className={`px-3 py-1 ${
                    tab === 'json' ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-300'
                  }`}
                >
                  Raw JSON
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value=""
                onChange={(e) => {
                  if (e.target.value) handleLoadPresetTemplate(e.target.value)
                }}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-200"
              >
                <option value="">Load Preset Template...</option>
                {Object.keys(presets).map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <button
                type="button"
                disabled={saving}
                onClick={() => void handleSave()}
                className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                Save smartflows.json
              </button>
            </div>
          </div>

          {tab === 'json' ? (
            <textarea
              rows={24}
              value={rawJsonText}
              onChange={(e) => setRawJsonText(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          ) : (
            <div className="space-y-6">
              {/* Agents Editor */}
              <div className="space-y-3">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Configured Subscription Agents (2 to 4+)
                </h3>
                <div className="space-y-2">
                  {agentIds.map((id) => {
                    const ag = draftConfig.agents[id]
                    return (
                      <div
                        key={id}
                        className="grid gap-2 rounded-lg border border-slate-800 bg-slate-950 p-3 md:grid-cols-5 items-center text-xs"
                      >
                        <div className="font-semibold text-indigo-300">{id}</div>
                        <select
                          value={ag.provider}
                          onChange={(e) => {
                            const next = structuredClone(draftConfig)
                            next.agents[id].provider = e.target.value
                            syncDraft(next)
                          }}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                        >
                          <option value="claude-code">claude-code</option>
                          <option value="antigravity">antigravity</option>
                          <option value="codex">codex</option>
                          <option value="opencode">opencode</option>
                        </select>
                        <input
                          type="text"
                          value={ag.model}
                          onChange={(e) => {
                            const next = structuredClone(draftConfig)
                            next.agents[id].model = e.target.value
                            syncDraft(next)
                          }}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                        />
                        <select
                          value={ag.family}
                          onChange={(e) => {
                            const next = structuredClone(draftConfig)
                            next.agents[id].family = e.target.value
                            syncDraft(next)
                          }}
                          className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                        >
                          <option value="anthropic">anthropic</option>
                          <option value="google">google</option>
                          <option value="openai">openai</option>
                          <option value="other">other</option>
                        </select>
                        <div className="flex justify-end">
                          <label className="flex items-center gap-1.5 mr-3 text-slate-300">
                            <input
                              type="checkbox"
                              checked={draftConfig.planning.suggestions.agents.includes(id)}
                              onChange={(e) => {
                                const next = structuredClone(draftConfig)
                                const cur: string[] = next.planning.suggestions.agents
                                next.planning.suggestions.agents = e.target.checked
                                  ? [...new Set([...cur, id])]
                                  : cur.filter((x) => x !== id)
                                syncDraft(next)
                              }}
                            />
                            <span>Default Planner</span>
                          </label>
                        </div>
                      </div>
                    )
                  })}
                </div>

                {/* Quick Add 4th/5th Agent */}
                <div className="flex flex-wrap items-center gap-2 pt-1 text-xs">
                  <input
                    type="text"
                    placeholder="new-agent-id"
                    value={newAgentId}
                    onChange={(e) => setNewAgentId(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                  <select
                    value={newAgentProvider}
                    onChange={(e) => setNewAgentProvider(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="opencode">opencode</option>
                    <option value="claude-code">claude-code</option>
                    <option value="antigravity">antigravity</option>
                    <option value="codex">codex</option>
                  </select>
                  <input
                    type="text"
                    placeholder="model string"
                    value={newAgentModel}
                    onChange={(e) => setNewAgentModel(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  />
                  <select
                    value={newAgentFamily}
                    onChange={(e) => setNewAgentFamily(e.target.value)}
                    className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-slate-100"
                  >
                    <option value="other">other</option>
                    <option value="anthropic">anthropic</option>
                    <option value="google">google</option>
                    <option value="openai">openai</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      if (!newAgentId.trim()) return
                      const next = structuredClone(draftConfig)
                      next.agents[newAgentId.trim()] = {
                        provider: newAgentProvider,
                        model: newAgentModel.trim(),
                        family: newAgentFamily,
                        requireSubscriptionAuth: true
                      }
                      syncDraft(next)
                      setNewAgentId('')
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-slate-200 hover:bg-slate-700"
                  >
                    + Add Agent
                  </button>
                </div>
              </div>

              {/* Ordered masterReviewPasses[] List Editor */}
              <div className="space-y-3 border-t border-slate-800 pt-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                    Ordered `planning.masterReviewPasses[]` (Forward-Only, Zero Ping-Pong)
                  </h3>
                  <button
                    type="button"
                    onClick={() => {
                      const next = structuredClone(draftConfig)
                      next.planning.masterReviewPasses.push({
                        id: `pass-${passes.length + 1}`,
                        rubric: 'builtin:security',
                        reviewers: 'different-family',
                        count: 1,
                        defaultReviseRounds: 1
                      })
                      syncDraft(next)
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1 text-xs text-slate-200"
                  >
                    + Add Review Pass
                  </button>
                </div>

                {passes.map((p, idx) => (
                  <div
                    key={idx}
                    className="grid gap-2 rounded-lg border border-slate-800 bg-slate-950 p-3 md:grid-cols-5 items-center text-xs"
                  >
                    <input
                      type="text"
                      value={p.id}
                      onChange={(e) => {
                        const next = structuredClone(draftConfig)
                        next.planning.masterReviewPasses[idx].id = e.target.value
                        syncDraft(next)
                      }}
                      placeholder="pass id"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                    />
                    <input
                      type="text"
                      value={p.rubric}
                      onChange={(e) => {
                        const next = structuredClone(draftConfig)
                        next.planning.masterReviewPasses[idx].rubric = e.target.value
                        syncDraft(next)
                      }}
                      placeholder="builtin:plan-sufficiency"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                    />
                    <select
                      value={Array.isArray(p.reviewers) ? 'explicit' : p.reviewers}
                      onChange={(e) => {
                        const next = structuredClone(draftConfig)
                        next.planning.masterReviewPasses[idx].reviewers =
                          e.target.value === 'all-peers' ? 'all-peers' : 'different-family'
                        syncDraft(next)
                      }}
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                    >
                      <option value="different-family">different-family</option>
                      <option value="all-peers">all-peers</option>
                    </select>
                    <label className="flex items-center gap-2 text-slate-300">
                      <span>Revise rounds:</span>
                      <input
                        type="number"
                        min={0}
                        max={10}
                        value={p.defaultReviseRounds}
                        onChange={(e) => {
                          const next = structuredClone(draftConfig)
                          next.planning.masterReviewPasses[idx].defaultReviseRounds =
                            parseInt(e.target.value, 10) || 0
                          syncDraft(next)
                        }}
                        className="w-16 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-slate-100"
                      />
                    </label>
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          const next = structuredClone(draftConfig)
                          next.planning.masterReviewPasses.splice(idx, 1)
                          syncDraft(next)
                        }}
                        className="rounded border border-rose-800 px-2 py-1 text-rose-300 hover:bg-rose-950"
                      >
                        Remove
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              {/* Git & Safety Policy */}
              <div className="grid gap-4 border-t border-slate-800 pt-4 md:grid-cols-3 text-xs text-slate-300">
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(draftConfig.safety?.includeWorkingTreeInSnapshots)}
                    onChange={(e) => {
                      const next = structuredClone(draftConfig)
                      next.safety.includeWorkingTreeInSnapshots = e.target.checked
                      syncDraft(next)
                    }}
                  />
                  <span>Include dirty working-tree files in snapshots</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(draftConfig.git?.autoCommit)}
                    onChange={(e) => {
                      const next = structuredClone(draftConfig)
                      next.git.autoCommit = e.target.checked
                      syncDraft(next)
                    }}
                  />
                  <span>Auto-commit `tasks/&lt;slug&gt;` (`false` locally)</span>
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={Boolean(draftConfig.git?.ignoreIntermediateArtifacts)}
                    onChange={(e) => {
                      const next = structuredClone(draftConfig)
                      next.git.ignoreIntermediateArtifacts = e.target.checked
                      syncDraft(next)
                    }}
                  />
                  <span>Ignore intermediate drafts for lean PRs</span>
                </label>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
