import React, { useMemo, useState } from 'react'
import {
  createTaskApi,
  registerProject,
  triggerTaskAction,
  type ProjectEntry,
  type TaskSummaryItem
} from '../api'
import { StatusBadge } from '../components/MarkdownAndDiff'

export function InboxScreen({
  projects,
  activeProjectId,
  onSelectProject,
  onProjectsChanged,
  tasks,
  config,
  onOpenTask,
  onOpenClarify,
  onRefresh
}: {
  projects: ProjectEntry[]
  activeProjectId: string
  onSelectProject: (id: string) => void
  onProjectsChanged: () => Promise<void>
  tasks: TaskSummaryItem[]
  config: any
  onOpenTask: (slug: string) => void
  onOpenClarify: (slug: string) => void
  onRefresh: () => Promise<void>
}) {
  const [showNewTask, setShowNewTask] = useState(false)
  const [showAddRepo, setShowAddRepo] = useState(false)
  const [repoPath, setRepoPath] = useState('')
  const [repoName, setRepoName] = useState('')
  const [slug, setSlug] = useState('')
  const [preset, setPreset] = useState<'plan-standard' | 'plan-deep'>(
    config?.preset === 'plan-deep' ? 'plan-deep' : 'plan-standard'
  )
  const defaultPlanners: string[] = config?.planning?.suggestions?.agents ?? [
    'claude-opus',
    'agy-gemini'
  ]
  const [selectedAgents, setSelectedAgents] = useState<string[]>(defaultPlanners)
  const [briefContent, setBriefContent] = useState(
    '# Problem & Goal\n\nDescribe what we are building, key constraints, and acceptance criteria.\n'
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const allAgentIds = Object.keys(config?.agents ?? {})

  const estimatedRuns = useMemo(() => {
    const n = Math.max(1, selectedAgents.length)
    const clarifyRun = config?.planning?.clarify?.enabled ? 1 : 0
    const revPerPlan =
      preset === 'plan-deep'
        ? Math.max(1, n - 1)
        : typeof config?.planning?.crossReview?.reviewsPerSuggestion === 'number'
          ? config.planning.crossReview.reviewsPerSuggestion
          : 1
    return clarifyRun + n + n * revPerPlan
  }, [selectedAgents, preset, config])

  const attentionTasks = tasks.filter((t) =>
    [
      'NEEDS_CLARIFICATION',
      'CONFLICT',
      'HUMAN_EDITED_DIFF_READY',
      'WORKBENCH_READY',
      'MASTER_NEEDS_REVISION',
      'MASTER_VERIFIED'
    ].includes(t.state.badge)
  )

  const toggleAgent = (id: string) => {
    setSelectedAgents((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const handleAddRepo = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!repoPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const res = await registerProject(repoPath.trim(), repoName.trim() || undefined)
      await onProjectsChanged()
      onSelectProject(res.project.id)
      setRepoPath('')
      setRepoName('')
      setShowAddRepo(false)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCreateTask = async (sendToPlanning: boolean) => {
    if (!slug.trim()) {
      setError('Please enter a task slug (e.g. 02-auth-refactor).')
      return
    }
    if (sendToPlanning && selectedAgents.length === 0) {
      setError('Select at least 1 planning agent.')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const created = await createTaskApi({
        projectId: activeProjectId,
        slug: slug.trim(),
        preset,
        briefContent
      })
      if (sendToPlanning) {
        await triggerTaskAction({
          slug: created.slug,
          projectId: activeProjectId,
          action: 'plan',
          payload: {
            agents: selectedAgents,
            reviewsPerPlan: preset === 'plan-deep' ? 'all-peers' : 1
          }
        })
      }
      setShowNewTask(false)
      setSlug('')
      await onRefresh()
      onOpenTask(created.slug)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="space-y-6">
      {/* Top Bar: Repo Switcher + Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-xs font-medium uppercase tracking-wider text-slate-400">
            Repository
          </label>
          <select
            value={activeProjectId}
            onChange={(e) => onSelectProject(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm text-slate-100 focus:border-indigo-500 focus:outline-none"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} — {p.path}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setShowAddRepo((s) => !s)}
            className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            + Register Repo
          </button>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void onRefresh()}
            className="rounded-lg border border-slate-700 bg-slate-800/60 px-3 py-1.5 text-xs text-slate-300 hover:bg-slate-800"
          >
            Refresh
          </button>
          <button
            type="button"
            onClick={() => setShowNewTask((s) => !s)}
            className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow hover:bg-indigo-500"
          >
            + New Planning Task
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-700/70 bg-rose-950/60 px-4 py-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {/* Register Project Modal/Card */}
      {showAddRepo && (
        <form
          onSubmit={handleAddRepo}
          className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3"
        >
          <div className="text-sm font-semibold text-slate-100">
            Register Local Repository (~/.smartflows/projects.json)
          </div>
          <div className="grid gap-3 md:grid-cols-3">
            <input
              type="text"
              placeholder="/absolute/path/to/repository"
              value={repoPath}
              onChange={(e) => setRepoPath(e.target.value)}
              className="md:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              required
            />
            <input
              type="text"
              placeholder="Display name (optional)"
              value={repoName}
              onChange={(e) => setRepoName(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowAddRepo(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Save Project
            </button>
          </div>
        </form>
      )}

      {/* New Task Drawer */}
      {showNewTask && (
        <div className="rounded-xl border border-indigo-500/40 bg-slate-900/90 p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-base font-semibold text-slate-100">
              Create New Multi-Agent Planning Task
            </h2>
            <span className="rounded-full bg-indigo-950 border border-indigo-700 px-3 py-0.5 text-xs text-indigo-200">
              Initial Batch Preview: ~{estimatedRuns} subscription CLI runs
            </span>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Task Slug (`tasks/&lt;slug&gt;/`)
              </label>
              <input
                type="text"
                placeholder="e.g. 02-realtime-sync"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              />
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-400 mb-1">
                Workflow Preset Template
              </label>
              <select
                value={preset}
                onChange={(e) => {
                  const next = e.target.value as 'plan-standard' | 'plan-deep'
                  setPreset(next)
                  if (next === 'plan-deep' && allAgentIds.length >= 3) {
                    setSelectedAgents(allAgentIds.slice(0, 3))
                  } else {
                    setSelectedAgents(defaultPlanners)
                  }
                }}
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
              >
                <option value="plan-standard">plan-standard (2 blind planners + 1 cross-review each)</option>
                <option value="plan-deep">plan-deep (3+ blind planners + all-peers cross-reviews + security pass)</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1.5">
              Blind Planning Agents (2 to 4+ Subscription CLIs)
            </label>
            <div className="flex flex-wrap gap-2">
              {allAgentIds.map((id) => {
                const ag = config?.agents?.[id]
                const checked = selectedAgents.includes(id)
                return (
                  <label
                    key={id}
                    className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition ${
                      checked
                        ? 'border-indigo-500 bg-indigo-950/60 text-indigo-100'
                        : 'border-slate-800 bg-slate-950 text-slate-400'
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleAgent(id)}
                      className="accent-indigo-500"
                    />
                    <span className="font-semibold">{id}</span>
                    <span className="opacity-70">
                      ({ag?.provider}:{ag?.model} · {ag?.family})
                    </span>
                  </label>
                )
              })}
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-400 mb-1">
              Task Brief (`00-task-brief.md` — Native Markdown; reference videos/images for automatic ffmpeg frame extraction)
            </label>
            <textarea
              rows={7}
              value={briefContent}
              onChange={(e) => setBriefContent(e.target.value)}
              className="w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-slate-100 focus:border-indigo-500 focus:outline-none"
            />
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewTask(false)}
              className="rounded-lg border border-slate-700 px-3 py-1.5 text-xs text-slate-300"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateTask(false)}
              className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              Create Brief Only
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleCreateTask(true)}
              className="rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              Send to Planning
            </button>
          </div>
        </div>
      )}

      {/* Actionable Attention Inbox */}
      {attentionTasks.length > 0 && (
        <div className="space-y-2">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-300">
            Awaiting Human Direction ({attentionTasks.length})
          </h3>
          <div className="grid gap-3 md:grid-cols-2">
            {attentionTasks.map(({ slug: s, state }) => (
              <div
                key={s}
                className="flex items-center justify-between rounded-xl border border-amber-500/30 bg-slate-900/80 p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-slate-100">{s}</span>
                    <StatusBadge badge={state.badge} />
                  </div>
                  <div className="text-xs text-slate-400">
                    {state.activeSuggestionCount} suggestions · {state.suggestionReviewCount} reviews ·{' '}
                    {state.activeRequiredFindings.length} required findings
                  </div>
                </div>
                <div className="flex gap-2">
                  {state.badge === 'NEEDS_CLARIFICATION' ? (
                    <button
                      type="button"
                      onClick={() => onOpenClarify(s)}
                      className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-amber-500"
                    >
                      Answer Clarify Gate
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onOpenTask(s)}
                      className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-500"
                    >
                      Open Workbench
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* All Tasks Table */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/50 overflow-hidden">
        <div className="border-b border-slate-800 px-4 py-3 text-xs font-semibold uppercase tracking-wider text-slate-400">
          All Tasks ({tasks.length})
        </div>
        {tasks.length === 0 ? (
          <div className="p-8 text-center text-sm text-slate-400">
            No SmartFlows tasks in this repository yet. Click <strong>+ New Planning Task</strong> above to start.
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {tasks.map(({ slug: s, manifest, state }) => (
              <div
                key={s}
                className="flex flex-wrap items-center justify-between gap-4 px-4 py-3 hover:bg-slate-900/80"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2.5">
                    <button
                      type="button"
                      onClick={() => onOpenTask(s)}
                      className="text-sm font-semibold text-slate-100 hover:text-indigo-300"
                    >
                      {s}
                    </button>
                    <StatusBadge badge={state.badge} />
                    {state.hasStaleArtifacts && (
                      <span className="rounded bg-amber-950/80 border border-amber-700 px-2 py-0.5 text-[10px] text-amber-300">
                        staleBrief
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-slate-400">
                    Preset: <code>{manifest.preset}</code> · Active Plans: {state.activeSuggestionCount} ·
                    Reviews: {state.suggestionReviewCount} · Master:{' '}
                    {state.masterPlanState.exists
                      ? `v${manifest.masterPlan?.revision ?? 1} (${state.masterPlanState.diskSha256?.slice(0, 8)})`
                      : 'not synthesized yet'}
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {state.badge === 'NEW' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await triggerTaskAction({
                          slug: s,
                          projectId: activeProjectId,
                          action: 'plan'
                        })
                        await onRefresh()
                      }}
                      className="rounded-lg border border-indigo-600/60 bg-indigo-950/50 px-3 py-1.5 text-xs font-medium text-indigo-200 hover:bg-indigo-900/60"
                    >
                      Send to Planning
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      state.badge === 'NEEDS_CLARIFICATION' ? onOpenClarify(s) : onOpenTask(s)
                    }
                    className="rounded-lg border border-slate-700 bg-slate-800/80 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-700"
                  >
                    Open →
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
