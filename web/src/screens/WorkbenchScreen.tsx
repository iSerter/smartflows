import { useEffect, useMemo, useState } from 'react'
import {
  fetchTaskDetail,
  saveTaskBrief,
  saveTaskMasterPlan,
  triggerTaskAction,
  type FullTaskDetail
} from '../api'
import {
  LineDiffViewer,
  MarkdownViewer,
  StatusBadge
} from '../components/MarkdownAndDiff'

interface DocOption {
  key: string
  label: string
  content: string
  editableKind?: 'brief' | 'master'
  suggestionId?: string
  suggestionStatus?: 'active' | 'inactive'
  blindnessViolated?: boolean
}

export function WorkbenchScreen({
  slug,
  projectId,
  refreshSignal,
  onOpenClarify,
  onOpenLiveRuns
}: {
  slug: string
  projectId: string
  refreshSignal: number
  onOpenClarify: (slug: string) => void
  onOpenLiveRuns: () => void
}) {
  const [detail, setDetail] = useState<FullTaskDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const [viewMode, setViewMode] = useState<'single' | 'split' | 'diff' | 'edit'>('split')
  const [leftDocKey, setLeftDocKey] = useState<string>('master')
  const [rightDocKey, setRightDocKey] = useState<string>('summary')
  const [editorText, setEditorText] = useState<string>('')
  const [highlightHeading, setHighlightHeading] = useState<string | null>(null)

  // Findings & Ledger Explorer filters
  const [ledgerFilterRes, setLedgerFilterRes] = useState<string>('all')
  const [ledgerSearch, setLedgerSearch] = useState<string>('')

  // Unbounded Action Bar modal state
  const [activeDrawer, setActiveDrawer] = useState<
    null | 'suggest' | 'review' | 'master' | 'approve'
  >(null)
  const [actionNotes, setActionNotes] = useState('')
  const [selectedAgents, setSelectedAgents] = useState<string[]>([])
  const [suggestBlind, setSuggestBlind] = useState(false)
  const [suggestAutoReview, setSuggestAutoReview] = useState(true)
  const [reviewTarget, setReviewTarget] = useState('master')
  const [reviewRubric, setReviewRubric] = useState('builtin:plan-sufficiency')
  const [masterAgent, setMasterAgent] = useState('')
  const [masterOnlyPasses, setMasterOnlyPasses] = useState(false)
  const [ackStaleBrief, setAckStaleBrief] = useState(false)
  const [busyAction, setBusyAction] = useState(false)

  const load = async () => {
    try {
      const res = await fetchTaskDetail(slug, projectId)
      setDetail(res)
      setError(null)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    setLoading(true)
    void load()
  }, [slug, projectId, refreshSignal])

  const docOptions = useMemo<DocOption[]>(() => {
    if (!detail) return []
    const opts: DocOption[] = [
      {
        key: 'brief',
        label: '00-task-brief.md (Editable)',
        content: detail.documents.briefMarkdown,
        editableKind: 'brief'
      }
    ]

    if (detail.documents.masterPlanMarkdown !== null) {
      opts.push({
        key: 'master',
        label: `02-master-plan.md (v${detail.manifest.masterPlan?.revision ?? 1} · Editable)`,
        content: detail.documents.masterPlanMarkdown,
        editableKind: 'master'
      })
    }
    if (detail.documents.decisionSummaryMarkdown) {
      opts.push({
        key: 'summary',
        label: '02-decision-summary.md',
        content: detail.documents.decisionSummaryMarkdown
      })
    }
    if (detail.documents.ledgerMarkdown) {
      opts.push({
        key: 'ledger',
        label: '02-ledger.md',
        content: detail.documents.ledgerMarkdown
      })
    }

    for (const s of detail.documents.suggestions) {
      opts.push({
        key: `sug:${s.id}`,
        label: `${s.id} — ${s.path} (${s.agentId}${s.status === 'inactive' ? ' · INACTIVE' : ''})`,
        content: s.markdown,
        suggestionId: s.id,
        suggestionStatus: s.status,
        blindnessViolated: s.blindnessViolated
      })
    }

    for (const sr of detail.documents.suggestionReviews) {
      opts.push({
        key: `srev:${sr.id}`,
        label: `${sr.id} — Review of ${sr.targetSuggestionId} (${sr.reviewerAgentId})`,
        content: sr.markdown
      })
    }

    for (const mr of detail.documents.masterReviews) {
      opts.push({
        key: `mrev:${mr.id}`,
        label: `${mr.id} — Master Review (${mr.passId ?? mr.rubric} · ${mr.approved ? 'APPROVED' : 'CHANGES'})`,
        content: mr.markdown
      })
    }

    for (const h of detail.documents.masterHistory) {
      opts.push({
        key: `mhist:v${h.revision}`,
        label: `Master History v${h.revision} (${h.author} · ${h.sha256.slice(0, 7)})`,
        content: h.markdown
      })
    }

    if (detail.documents.conflictCandidateMarkdown) {
      opts.push({
        key: 'candidate',
        label: `CAS Conflict Candidate (${detail.manifest.conflict?.candidatePath})`,
        content: detail.documents.conflictCandidateMarkdown
      })
    }

    for (const st of detail.documents.splitTasks) {
      opts.push({
        key: `task:${st.path}`,
        label: `Task DAG: ${st.path}`,
        content: st.markdown
      })
    }

    return opts
  }, [detail])

  useEffect(() => {
    if (docOptions.length === 0) return
    if (!docOptions.some((d) => d.key === leftDocKey)) {
      const preferred =
        docOptions.find((d) => d.key === 'master') ??
        docOptions.find((d) => d.key.startsWith('sug:')) ??
        docOptions[0]!
      setLeftDocKey(preferred.key)
    }
    if (!docOptions.some((d) => d.key === rightDocKey)) {
      const second =
        docOptions.find((d) => d.key === 'summary') ??
        docOptions.filter((d) => d.key.startsWith('sug:'))[1] ??
        docOptions[0]!
      setRightDocKey(second.key)
    }
  }, [docOptions])

  if (loading && !detail) {
    return <div className="p-8 text-sm text-slate-400">Loading Planning Workbench...</div>
  }
  if (!detail) {
    return (
      <div className="rounded-xl border border-rose-800 bg-rose-950/60 p-6 text-sm text-rose-200">
        {error ?? 'Failed to load task'}
      </div>
    )
  }

  const { state, manifest, config } = detail
  const allAgentIds = Object.keys(config.agents ?? {})
  const leftDoc = docOptions.find((d) => d.key === leftDocKey) ?? docOptions[0]!
  const rightDoc = docOptions.find((d) => d.key === rightDocKey) ?? docOptions[0]!

  const ledgerEntries: any[] = detail.records.ledger?.entries ?? []
  const ledgerById = new Map(ledgerEntries.map((e) => [e.findingId, e]))

  const combinedFindings = [
    ...state.activeRequiredFindings.map((rf: any) => ({
      id: rf.id,
      sourceId: rf.sourceId,
      kind: rf.kind,
      severity: rf.severity ?? 'MUST_ADOPT',
      title: rf.title,
      ledgerEntry: ledgerById.get(rf.id) ?? null
    })),
    ...ledgerEntries
      .filter((e) => !state.activeRequiredFindings.some((rf: any) => rf.id === e.findingId))
      .map((e) => ({
        id: e.findingId,
        sourceId: e.sourceId,
        kind: e.kind,
        severity: 'CARRIED',
        title: e.title,
        ledgerEntry: e
      }))
  ].filter((item) => {
    const res = item.ledgerEntry?.resolution ?? 'open'
    if (ledgerFilterRes !== 'all' && res !== ledgerFilterRes) return false
    if (
      ledgerSearch.trim() &&
      !`${item.id} ${item.title} ${item.ledgerEntry?.targetHeading ?? ''}`
        .toLowerCase()
        .includes(ledgerSearch.toLowerCase())
    ) {
      return false
    }
    return true
  })

  const openDrawer = (kind: 'suggest' | 'review' | 'master' | 'approve') => {
    setActionNotes('')
    if (kind === 'suggest') {
      setSelectedAgents(config.planning.suggestions.agents)
    } else if (kind === 'review') {
      const firstSug = manifest.suggestions.find((s: any) => s.status === 'active')?.id
      setReviewTarget(state.masterPlanState.exists ? 'master' : (firstSug ?? 'S01'))
      setReviewRubric(
        state.masterPlanState.exists ? 'builtin:plan-sufficiency' : 'builtin:cross-review'
      )
      setSelectedAgents([])
    } else if (kind === 'master') {
      setMasterAgent(config.planning.synthesis.agent)
    }
    setActiveDrawer(activeDrawer === kind ? null : kind)
  }

  const runAction = async (action: string, payload?: Record<string, unknown>) => {
    setBusyAction(true)
    setError(null)
    try {
      const res = await triggerTaskAction({
        slug,
        projectId,
        action,
        payload
      })
      setActiveDrawer(null)
      await load()
      if (res?.queued) {
        onOpenLiveRuns()
      }
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusyAction(false)
    }
  }

  const handleStartEdit = (doc: DocOption) => {
    setLeftDocKey(doc.key)
    setEditorText(doc.content)
    setViewMode('edit')
  }

  const handleSaveEditor = async () => {
    if (!leftDoc.editableKind) return
    setBusyAction(true)
    setError(null)
    try {
      if (leftDoc.editableKind === 'brief') {
        await saveTaskBrief(slug, editorText, projectId)
      } else {
        await saveTaskMasterPlan({
          slug,
          content: editorText,
          expectedSha256: state.masterPlanState.diskSha256 ?? undefined,
          projectId
        })
      }
      setViewMode('single')
      await load()
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusyAction(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Header & Status Summary */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-slate-100">{slug}</h2>
            <StatusBadge badge={state.badge} />
            {state.inFlightRuns.length > 0 && (
              <button
                type="button"
                onClick={onOpenLiveRuns}
                className="rounded-full bg-sky-950 border border-sky-600 px-2.5 py-0.5 text-xs text-sky-200 hover:bg-sky-900"
              >
                {state.inFlightRuns.length} Run(s) In Flight → Watch Live
              </button>
            )}
          </div>
          <div className="text-xs text-slate-400">
            Active Suggestions: <strong>{state.activeSuggestionCount}</strong> · Reviews:{' '}
            <strong>{state.suggestionReviewCount}</strong> · Required Findings:{' '}
            <strong>{state.activeRequiredFindings.length}</strong>
            {state.masterPlanState.exists && (
              <>
                {' '}
                · Headings:{' '}
                <strong
                  className={
                    state.masterPlanState.headingsCheck?.ok ? 'text-emerald-300' : 'text-rose-300'
                  }
                >
                  {state.masterPlanState.headingsCheck?.ok ? 'VALID' : 'MISSING'}
                </strong>{' '}
                · Ledger:{' '}
                <strong
                  className={
                    state.masterPlanState.ledgerCheck?.ok ? 'text-emerald-300' : 'text-rose-300'
                  }
                >
                  {state.masterPlanState.ledgerCheck?.ok
                    ? `100% (${state.masterPlanState.ledgerCheck.resolvedCount}/${state.masterPlanState.ledgerCheck.totalRequired})`
                    : `${state.masterPlanState.ledgerCheck?.violations?.length ?? 0} violation(s)`}
                </strong>
                {state.masterPlanState.passStatuses.length > 0 && (
                  <>
                    {' '}
                    · Passes:{' '}
                    {state.masterPlanState.passStatuses.map((p: any) => (
                      <span
                        key={p.passId}
                        className={`ml-1 rounded px-1.5 py-0.5 text-[10px] ${
                          p.verified
                            ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                            : 'bg-amber-950 text-amber-300 border border-amber-700'
                        }`}
                      >
                        {p.passId}: {p.verified ? p.verifiedVia : 'open'}
                      </span>
                    ))}
                  </>
                )}
              </>
            )}
          </div>
        </div>

        {/* Unbounded Workbench Action Bar */}
        <div className="flex flex-wrap items-center gap-2">
          {state.badge === 'NEEDS_CLARIFICATION' && (
            <button
              type="button"
              onClick={() => onOpenClarify(slug)}
              className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
            >
              Answer Clarify Gate ({state.unansweredClarificationsCount})
            </button>
          )}
          <button
            type="button"
            onClick={() => openDrawer('suggest')}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
          >
            + New Plan Suggestion
          </button>
          <button
            type="button"
            onClick={() => openDrawer('review')}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-100 hover:bg-slate-700"
          >
            + Add Review + Rubric
          </button>
          <button
            type="button"
            onClick={() => openDrawer('master')}
            className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            {state.masterPlanState.exists ? 'Revise Master Plan' : 'Synthesize Master Plan'}
          </button>
          {state.masterPlanState.exists && (
            <button
              type="button"
              onClick={() => openDrawer('approve')}
              className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500"
            >
              Approve &amp; Split
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-700 bg-rose-950/70 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Stale Brief Warning Banner (§3.4.2) */}
      {state.hasStaleArtifacts && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-600/60 bg-amber-950/40 px-4 py-3 text-xs text-amber-200">
          <div>
            <strong>Stale Brief Detected:</strong> `00-task-brief.md` was edited after{' '}
            <code>{state.staleArtifactIds.join(', ')}</code> were created. You can re-synthesize the Master Plan or acknowledge staleness when approving.
          </div>
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={ackStaleBrief}
              onChange={(e) => setAckStaleBrief(e.target.checked)}
              className="accent-amber-500"
            />
            <span>Acknowledge stale brief for approval</span>
          </label>
        </div>
      )}

      {/* CAS Conflict Resolution Banner (§3.4.1) */}
      {state.conflict && (
        <div className="rounded-xl border border-rose-600/80 bg-rose-950/50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-rose-100">
              <strong className="text-sm">CAS Edit Conflict Protected:</strong> `02-master-plan.md` was edited in your IDE while synthesis was running. SmartFlows preserved your file untouched and staged the agent output at{' '}
              <code>{state.conflict.candidatePath}</code>.
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => {
                  setLeftDocKey('master')
                  setRightDocKey('candidate')
                  setViewMode('diff')
                }}
                className="rounded-lg border border-rose-500/60 bg-slate-900 px-3 py-1 text-xs text-rose-200"
              >
                Inspect Diff
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void runAction('resolve-conflict', { strategy: 'keep-human' })}
                className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1 text-xs font-medium text-slate-100"
              >
                Keep My Edited File
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void runAction('resolve-conflict', { strategy: 'accept-candidate' })}
                className="rounded-lg bg-indigo-600 px-3 py-1 text-xs font-semibold text-white"
              >
                Accept Candidate
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void runAction('resolve-conflict', { strategy: 'merge' })}
                className="rounded-lg bg-emerald-600 px-3 py-1 text-xs font-semibold text-white"
              >
                Synthesize Merge of Both
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Action Drawers (+ Suggest / + Review / Synthesize Master / Approve & Split) */}
      {activeDrawer === 'suggest' && (
        <div className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            Request Additional Plan Suggestion(s) (No Iteration Ceiling)
          </div>
          <div className="flex flex-wrap gap-2">
            {allAgentIds.map((id) => (
              <label
                key={id}
                className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs"
              >
                <input
                  type="checkbox"
                  checked={selectedAgents.includes(id)}
                  onChange={() =>
                    setSelectedAgents((prev) =>
                      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                    )
                  }
                />
                <span>{id}</span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-5 text-xs text-slate-300">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={suggestBlind}
                onChange={(e) => setSuggestBlind(e.target.checked)}
              />
              <span>Fresh `--blind` snapshot (hide prior suggestions/reviews &amp; unscoped notes)</span>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={suggestAutoReview}
                onChange={(e) => setSuggestAutoReview(e.target.checked)}
              />
              <span>Automatically trigger cross-reviews (`--auto-review`)</span>
            </label>
          </div>
          <textarea
            rows={3}
            placeholder="Optional Revisions / Extra Notes (leave blank to run without extra notes)..."
            value={actionNotes}
            onChange={(e) => setActionNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-slate-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction || selectedAgents.length === 0}
              onClick={() =>
                void runAction('suggest', {
                  agents: selectedAgents,
                  blind: suggestBlind,
                  autoReview: suggestAutoReview,
                  notes: actionNotes || undefined
                })
              }
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Launch Suggestion Batch
            </button>
          </div>
        </div>
      )}

      {activeDrawer === 'review' && (
        <div className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            Launch Targeted Read-Only Review + Rubric
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Target Artifact</label>
              <select
                value={reviewTarget}
                onChange={(e) => setReviewTarget(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
              >
                {state.masterPlanState.exists && (
                  <option value="master">master (02-master-plan.md)</option>
                )}
                {manifest.suggestions.map((s: any) => (
                  <option key={s.id} value={s.id}>
                    {s.id} ({s.path} · by {s.agentId})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">
                Rubric (`builtin:*` or `prompts/*.md`)
              </label>
              <input
                type="text"
                list="builtin-rubrics"
                value={reviewRubric}
                onChange={(e) => setReviewRubric(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
              />
              <datalist id="builtin-rubrics">
                <option value="builtin:cross-review" />
                <option value="builtin:plan-sufficiency" />
                <option value="builtin:security" />
              </datalist>
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">
              Reviewer Agents (leave unchecked to auto-assign cross-family reviewer)
            </label>
            <div className="flex flex-wrap gap-2">
              {allAgentIds.map((id) => (
                <label
                  key={id}
                  className="flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1 text-xs"
                >
                  <input
                    type="checkbox"
                    checked={selectedAgents.includes(id)}
                    onChange={() =>
                      setSelectedAgents((prev) =>
                        prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
                      )
                    }
                  />
                  <span>{id}</span>
                </label>
              ))}
            </div>
          </div>
          <textarea
            rows={2}
            placeholder="Optional review focus / extra notes..."
            value={actionNotes}
            onChange={(e) => setActionNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-slate-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() =>
                void runAction('review', {
                  target: reviewTarget,
                  rubric: reviewRubric,
                  agents: selectedAgents.length > 0 ? selectedAgents : undefined,
                  notes: actionNotes || undefined
                })
              }
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Run Review
            </button>
          </div>
        </div>
      )}

      {activeDrawer === 'master' && (
        <div className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-4 space-y-3">
          <div className="text-sm font-semibold text-slate-100">
            Two-Step Master Plan Synthesis + `LedgerVerifier` + Ordered `masterReviewPasses[]`
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Synthesizer Agent</label>
              <select
                value={masterAgent}
                onChange={(e) => setMasterAgent(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs text-slate-100"
              >
                {allAgentIds.map((id) => (
                  <option key={id} value={id}>
                    {id} ({config.agents[id]?.provider}:{config.agents[id]?.model})
                  </option>
                ))}
              </select>
            </div>
            {state.masterPlanState.exists && (
              <div className="flex items-end pb-1">
                <label className="flex items-center gap-2 text-xs text-slate-300">
                  <input
                    type="checkbox"
                    checked={masterOnlyPasses}
                    onChange={(e) => setMasterOnlyPasses(e.target.checked)}
                  />
                  <span>
                    Re-run `masterReviewPasses[]` directly on current `02-master-plan.md` without re-synthesizing first
                  </span>
                </label>
              </div>
            )}
          </div>
          <textarea
            rows={3}
            placeholder="Optional Revisions / Extra Notes for the Master Plan (or run directly without extra notes)..."
            value={actionNotes}
            onChange={(e) => setActionNotes(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-2.5 text-xs text-slate-100"
          />
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busyAction}
              onClick={() =>
                void runAction('master', {
                  agent: masterAgent || undefined,
                  skipInitialSynthesis: masterOnlyPasses,
                  notes: actionNotes || undefined
                })
              }
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
            >
              Run Master Synthesis &amp; Passes
            </button>
          </div>
        </div>
      )}

      {activeDrawer === 'approve' && (
        <div className="rounded-xl border border-emerald-500/40 bg-slate-900/90 p-4 space-y-3">
          <div className="text-sm font-semibold text-emerald-200">
            Human Approval &amp; Task DAG Decomposition (`03-task-graph.json`)
          </div>

          {state.masterPlanState.humanEditedOnDisk && state.masterPlanState.diffSinceLastVerified && (
            <div className="space-y-1.5">
              <div className="text-xs text-purple-200">
                Direct human edits detected since last pass-verified SHA (
                <code>{state.masterPlanState.lastVerifiedSha256?.slice(0, 8)}</code>). Zero-token heading &amp; `LedgerVerifier` checks passed—you may approve directly against this diff without re-running every pass:
              </div>
              <pre className="max-h-48 overflow-auto rounded border border-slate-800 bg-slate-950 p-2.5 text-[11px] text-slate-300">
                {state.masterPlanState.diffSinceLastVerified}
              </pre>
            </div>
          )}

          {!state.canApproveDirectly && (
            <div className="rounded border border-amber-700/70 bg-amber-950/50 p-2.5 text-xs text-amber-200">
              Cannot approve yet: ensure all required `##` headings exist, `LedgerVerifier` has 0 violations, and `masterReviewPasses[]` are verified (or human-edited on top of a verified plan).
            </div>
          )}

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveDrawer(null)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            {state.canSplit && (
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void runAction('split')}
                className="rounded-lg border border-emerald-600 bg-emerald-950/60 px-4 py-1.5 text-xs font-semibold text-emerald-200"
              >
                Run Split Only (`03-task-graph.json`)
              </button>
            )}
            <button
              type="button"
              disabled={
                busyAction ||
                !state.canApproveDirectly ||
                (state.requiresStaleBriefAckForApprove && !ackStaleBrief)
              }
              onClick={() =>
                void runAction('approve', {
                  split: false,
                  acknowledgeStaleBrief: ackStaleBrief
                })
              }
              className="rounded-lg bg-teal-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            >
              Approve Master Plan
            </button>
            <button
              type="button"
              disabled={
                busyAction ||
                !state.canApproveDirectly ||
                (state.requiresStaleBriefAckForApprove && !ackStaleBrief)
              }
              onClick={() =>
                void runAction('approve', {
                  split: true,
                  acknowledgeStaleBrief: ackStaleBrief
                })
              }
              className="rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
            >
              Approve &amp; Split into Tasks
            </button>
          </div>
        </div>
      )}

      {/* Document Reader / Diff / Editor Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/50 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2">
          {(['single', 'split', 'diff'] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              onClick={() => setViewMode(mode)}
              className={`rounded-lg px-3 py-1 text-xs font-medium capitalize ${
                viewMode === mode
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {mode === 'split' ? 'Side-by-Side' : mode === 'diff' ? 'Revision Diff' : 'Single Pane'}
            </button>
          ))}
          {leftDoc?.editableKind && viewMode !== 'edit' && (
            <button
              type="button"
              onClick={() => handleStartEdit(leftDoc)}
              className="rounded-lg border border-indigo-500/50 bg-indigo-950/50 px-3 py-1 text-xs font-medium text-indigo-200 hover:bg-indigo-900/60"
            >
              ✎ Edit {leftDoc.editableKind === 'brief' ? '00-task-brief.md' : '02-master-plan.md'}
            </button>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select
            value={leftDocKey}
            onChange={(e) => {
              setLeftDocKey(e.target.value)
              setHighlightHeading(null)
            }}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
          >
            {docOptions.map((d) => (
              <option key={d.key} value={d.key}>
                Left: {d.label}
              </option>
            ))}
          </select>

          {(viewMode === 'split' || viewMode === 'diff') && (
            <select
              value={rightDocKey}
              onChange={(e) => setRightDocKey(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
            >
              {docOptions.map((d) => (
                <option key={d.key} value={d.key}>
                  Right: {d.label}
                </option>
              ))}
            </select>
          )}

          {leftDoc?.suggestionId && (
            <button
              type="button"
              onClick={() =>
                void runAction(
                  leftDoc.suggestionStatus === 'inactive'
                    ? 'restore-suggestion'
                    : 'archive-suggestion',
                  { suggestionId: leftDoc.suggestionId }
                )
              }
              className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs text-slate-300 hover:bg-slate-700"
            >
              {leftDoc.suggestionStatus === 'inactive' ? 'Restore Active' : 'Mark Inactive'}
            </button>
          )}
        </div>
      </div>

      {/* Blindness audit warning if selected suggestion read outside snapshot */}
      {leftDoc?.blindnessViolated && (
        <div className="rounded-lg border border-amber-600/70 bg-amber-950/60 px-4 py-2 text-xs text-amber-200">
          ⚠ <strong>Cooperative Blindness Audit Warning:</strong> `{leftDoc.suggestionId}` issued tool calls referencing paths outside its isolated `~/.smartflows/work/` snapshot (`blindnessViolated: true`).
        </div>
      )}

      {/* Main Reader / Diff / Editor Canvas */}
      {viewMode === 'edit' ? (
        <div className="rounded-xl border border-indigo-500/50 bg-slate-900/70 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-indigo-200">
              Editing {leftDoc.label} (CAS Protected)
            </span>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setViewMode('single')}
                className="rounded-lg border border-slate-700 px-3 py-1 text-xs text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction}
                onClick={() => void handleSaveEditor()}
                className="rounded-lg bg-emerald-600 px-4 py-1 text-xs font-semibold text-white"
              >
                Save Markdown
              </button>
            </div>
          </div>
          <textarea
            rows={24}
            value={editorText}
            onChange={(e) => setEditorText(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs leading-relaxed text-slate-100 focus:border-indigo-500 focus:outline-none"
          />
        </div>
      ) : viewMode === 'diff' ? (
        <LineDiffViewer
          leftTitle={leftDoc?.label ?? 'Left'}
          leftText={leftDoc?.content ?? ''}
          rightTitle={rightDoc?.label ?? 'Right'}
          rightText={rightDoc?.content ?? ''}
        />
      ) : viewMode === 'split' ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 max-h-[68vh] overflow-y-auto">
            <div className="mb-3 border-b border-slate-800 pb-2 text-xs font-semibold text-indigo-300">
              {leftDoc?.label}
            </div>
            <MarkdownViewer
              markdown={leftDoc?.content ?? ''}
              highlightHeading={leftDoc?.key === 'master' ? highlightHeading : null}
            />
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-4 max-h-[68vh] overflow-y-auto">
            <div className="mb-3 border-b border-slate-800 pb-2 text-xs font-semibold text-teal-300">
              {rightDoc?.label}
            </div>
            <MarkdownViewer
              markdown={rightDoc?.content ?? ''}
              highlightHeading={rightDoc?.key === 'master' ? highlightHeading : null}
            />
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-slate-800 bg-slate-900/40 p-5 max-h-[70vh] overflow-y-auto">
          <div className="mb-3 border-b border-slate-800 pb-2 text-xs font-semibold text-indigo-300">
            {leftDoc?.label}
          </div>
          <MarkdownViewer
            markdown={leftDoc?.content ?? ''}
            highlightHeading={leftDoc?.key === 'master' ? highlightHeading : null}
          />
        </div>
      )}

      {/* Filterable Findings & Ledger Explorer */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/60 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-4 py-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-100">
              Findings &amp; 100% Adoption Ledger Explorer ({combinedFindings.length})
            </h3>
            <p className="text-[11px] text-slate-400">
              Click any adopted finding&apos;s target heading to jump directly to that section in `02-master-plan.md`.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <input
              type="text"
              placeholder="Filter by ID, title, or heading..."
              value={ledgerSearch}
              onChange={(e) => setLedgerSearch(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
            />
            <select
              value={ledgerFilterRes}
              onChange={(e) => setLedgerFilterRes(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1 text-xs text-slate-200"
            >
              <option value="all">All Resolutions</option>
              <option value="open">Open / Unresolved</option>
              <option value="adopted">Adopted</option>
              <option value="rejected">Rejected</option>
              <option value="superseded_by_human_note">Superseded by Note</option>
            </select>
          </div>
        </div>

        {combinedFindings.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-400">
            No matching required findings or ledger entries yet.
          </div>
        ) : (
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-800/70">
            {combinedFindings.map((item) => {
              const entry = item.ledgerEntry
              const res = entry?.resolution ?? 'open'
              return (
                <div
                  key={item.id}
                  className="flex flex-wrap items-start justify-between gap-3 px-4 py-2.5 text-xs hover:bg-slate-900/90"
                >
                  <div className="space-y-0.5 max-w-3xl">
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="font-semibold text-indigo-300">{item.id}</code>
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">
                        {item.sourceId} · {item.severity}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                          res === 'adopted'
                            ? 'bg-emerald-950 text-emerald-300 border border-emerald-700'
                            : res === 'rejected'
                              ? 'bg-slate-800 text-slate-300 border border-slate-600'
                              : res === 'superseded_by_human_note'
                                ? 'bg-purple-950 text-purple-300 border border-purple-700'
                                : 'bg-amber-950 text-amber-300 border border-amber-700'
                        }`}
                      >
                        {res}
                      </span>
                      <span className="font-medium text-slate-100">{item.title}</span>
                    </div>
                    {entry && (
                      <div className="text-slate-400">
                        {entry.summaryOfChange || entry.rationale}
                      </div>
                    )}
                  </div>

                  {entry?.targetHeading && (
                    <button
                      type="button"
                      onClick={() => {
                        if (docOptions.some((d) => d.key === 'master')) {
                          setLeftDocKey('master')
                          if (viewMode === 'diff' || viewMode === 'edit') {
                            setViewMode('single')
                          }
                          setHighlightHeading(entry.targetHeading)
                        }
                      }}
                      className="rounded-lg border border-indigo-700/60 bg-indigo-950/50 px-2.5 py-1 text-[11px] text-indigo-200 hover:bg-indigo-900/70"
                    >
                      Jump to `{entry.targetHeading}` →
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
