import React, { useCallback, useEffect, useState } from 'react'
import {
  bootstrapSessionFromUrlHash,
  fetchConfig,
  fetchLiveRuns,
  fetchProjects,
  fetchTasks,
  loginWithToken,
  type ProjectEntry,
  type TaskSummaryItem
} from './api'
import { ClarifyScreen } from './screens/ClarifyScreen'
import { InboxScreen } from './screens/InboxScreen'
import { LiveRunScreen } from './screens/LiveRunScreen'
import { SettingsDoctorScreen } from './screens/SettingsDoctorScreen'
import { WorkbenchScreen } from './screens/WorkbenchScreen'

type ScreenId = 'inbox' | 'workbench' | 'clarify' | 'runs' | 'settings'

export function App() {
  const [authReady, setAuthReady] = useState<boolean | null>(null)
  const [tokenInput, setTokenInput] = useState('')
  const [authError, setAuthError] = useState<string | null>(null)

  const [screen, setScreen] = useState<ScreenId>('inbox')
  const [projects, setProjects] = useState<ProjectEntry[]>([])
  const [activeProjectId, setActiveProjectId] = useState<string>('')
  const [tasks, setTasks] = useState<TaskSummaryItem[]>([])
  const [config, setConfig] = useState<any>(null)
  const [activeTaskSlug, setActiveTaskSlug] = useState<string | null>(null)
  const [liveRuns, setLiveRuns] = useState<any[]>([])
  const [sseConnected, setSseConnected] = useState(false)
  const [refreshSignal, setRefreshSignal] = useState(0)

  useEffect(() => {
    bootstrapSessionFromUrlHash()
      .then((ok) => setAuthReady(ok))
      .catch(() => setAuthReady(false))
  }, [])

  const refreshProjects = useCallback(async () => {
    const res = await fetchProjects()
    setProjects(res.projects)
    setActiveProjectId((cur) => cur || res.defaultProjectId || res.projects[0]?.id || '')
  }, [])

  const refreshProjectData = useCallback(async (projId: string) => {
    if (!projId) return
    const [tasksRes, cfgRes, runsRes] = await Promise.all([
      fetchTasks(projId),
      fetchConfig(projId),
      fetchLiveRuns(projId)
    ])
    setTasks(tasksRes.tasks)
    setConfig(cfgRes.effective)
    setLiveRuns(runsRes.runs)
  }, [])

  useEffect(() => {
    if (!authReady) return
    void refreshProjects()
  }, [authReady, refreshProjects])

  useEffect(() => {
    if (!authReady || !activeProjectId) return
    void refreshProjectData(activeProjectId)
  }, [authReady, activeProjectId, refreshProjectData])

  // Native Cookie-Authenticated `EventSource` SSE (zero `?token=` query leaks!)
  useEffect(() => {
    if (!authReady) return
    const es = new EventSource('/api/events')
    es.addEventListener('connected', () => setSseConnected(true))
    es.onerror = () => setSseConnected(false)

    es.addEventListener('agent-run-started', (e: MessageEvent) => {
      const data = JSON.parse(e.data)
      setLiveRuns((prev) => [
        {
          agentRunId: data.agentRunId,
          projectId: data.projectId,
          taskSlug: data.taskSlug,
          command: data.command,
          agentId: data.agentId,
          provider: data.provider,
          model: data.model,
          startedAt: data.startedAt,
          status: 'running',
          recentEvents: []
        },
        ...prev.filter((r) => r.agentRunId !== data.agentRunId)
      ])
    })

    es.addEventListener('agent-cli-event', (e: MessageEvent) => {
      const data = JSON.parse(e.data)
      setLiveRuns((prev) =>
        prev.map((r) =>
          r.agentRunId === data.agentRunId
            ? { ...r, recentEvents: [...(r.recentEvents ?? []).slice(-120), data.event] }
            : r
        )
      )
    })

    es.addEventListener('agent-run-finished', (e: MessageEvent) => {
      const data = JSON.parse(e.data)
      setLiveRuns((prev) =>
        prev.map((r) =>
          r.agentRunId === data.agentRunId
            ? {
                ...r,
                status: data.ok ? 'completed' : 'failed',
                durationMs: data.durationMs,
                tokensIn: data.tokensIn,
                tokensOut: data.tokensOut,
                errorMessage: data.errorMessage
              }
            : r
        )
      )
      setRefreshSignal((s) => s + 1)
      if (activeProjectId) void refreshProjectData(activeProjectId)
    })

    es.addEventListener('task-updated', () => {
      setRefreshSignal((s) => s + 1)
      if (activeProjectId) void refreshProjectData(activeProjectId)
    })

    return () => {
      es.close()
    }
  }, [authReady, activeProjectId, refreshProjectData])

  if (authReady === null) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-400">
        Connecting to SmartFlows localhost daemon...
      </div>
    )
  }

  if (!authReady) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <form
          onSubmit={async (e: React.FormEvent) => {
            e.preventDefault()
            setAuthError(null)
            try {
              await loginWithToken(tokenInput.trim())
              setAuthReady(true)
            } catch (err: any) {
              setAuthError(err?.message ?? 'Authentication failed')
            }
          }}
          className="w-full max-w-md rounded-2xl border border-slate-800 bg-slate-900 p-6 space-y-4 shadow-xl"
        >
          <div>
            <h1 className="text-lg font-bold text-slate-100">SmartFlows Session Sign-In</h1>
            <p className="mt-1 text-xs text-slate-400">
              Open the bootstrap URL printed by <code>smartflows serve</code>, or paste the contents of <code>~/.smartflows/server.token</code> below to establish an <code>HttpOnly; SameSite=Strict</code> session cookie.
            </p>
          </div>
          {authError && (
            <div className="rounded border border-rose-700 bg-rose-950/60 p-2.5 text-xs text-rose-200">
              {authError}
            </div>
          )}
          <input
            type="password"
            placeholder="Paste ~/.smartflows/server.token"
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
            className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-slate-100"
            required
          />
          <button
            type="submit"
            className="w-full rounded-lg bg-indigo-600 py-2 text-xs font-semibold text-white hover:bg-indigo-500"
          >
            Establish Local Session
          </button>
        </form>
      </div>
    )
  }

  const runningCount = liveRuns.filter((r) => r.status === 'running').length

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100">
      {/* Top Navigation */}
      <header className="sticky top-0 z-20 border-b border-slate-800/90 bg-slate-950/90 backdrop-blur">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-4 px-4 py-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setScreen('inbox')}
              className="flex items-center gap-2 text-sm font-bold tracking-tight text-slate-100"
            >
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-indigo-600 text-xs font-extrabold text-white">
                SF
              </span>
              <span>SmartFlows</span>
            </button>
            <span className="text-[11px] text-slate-500">Subscription-Native Software Factory</span>
          </div>

          <nav className="flex flex-wrap items-center gap-1.5 text-xs">
            <button
              type="button"
              onClick={() => setScreen('inbox')}
              className={`rounded-lg px-3 py-1.5 font-medium ${
                screen === 'inbox'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              1. Inbox &amp; Projects
            </button>

            <button
              type="button"
              onClick={() => setScreen('runs')}
              className={`rounded-lg px-3 py-1.5 font-medium ${
                screen === 'runs'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              2. Live Run View
              {runningCount > 0 && (
                <span className="ml-1.5 rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] text-white">
                  {runningCount}
                </span>
              )}
            </button>

            <button
              type="button"
              disabled={!activeTaskSlug}
              onClick={() => activeTaskSlug && setScreen('workbench')}
              className={`rounded-lg px-3 py-1.5 font-medium disabled:opacity-40 ${
                screen === 'workbench'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              3. Planning Workbench{activeTaskSlug ? ` (${activeTaskSlug})` : ''}
            </button>

            <button
              type="button"
              disabled={!activeTaskSlug}
              onClick={() => activeTaskSlug && setScreen('clarify')}
              className={`rounded-lg px-3 py-1.5 font-medium disabled:opacity-40 ${
                screen === 'clarify'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              4. Clarify Gate
            </button>

            <button
              type="button"
              onClick={() => setScreen('settings')}
              className={`rounded-lg px-3 py-1.5 font-medium ${
                screen === 'settings'
                  ? 'bg-slate-800 text-white'
                  : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              5. Settings &amp; Doctor
            </button>
          </nav>

          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span
              className={`h-2 w-2 rounded-full ${sseConnected ? 'bg-emerald-400' : 'bg-amber-400'}`}
            />
            <span>{sseConnected ? 'SSE Live' : 'Reconnecting'}</span>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl px-4 py-6">
        {screen === 'inbox' && (
          <InboxScreen
            projects={projects}
            activeProjectId={activeProjectId}
            onSelectProject={(id) => {
              setActiveProjectId(id)
              setActiveTaskSlug(null)
            }}
            onProjectsChanged={refreshProjects}
            tasks={tasks}
            config={config}
            onOpenTask={(s) => {
              setActiveTaskSlug(s)
              setScreen('workbench')
            }}
            onOpenClarify={(s) => {
              setActiveTaskSlug(s)
              setScreen('clarify')
            }}
            onRefresh={() => refreshProjectData(activeProjectId)}
          />
        )}

        {screen === 'runs' && (
          <LiveRunScreen
            runs={liveRuns}
            onRefreshRuns={async () => {
              const res = await fetchLiveRuns(activeProjectId)
              setLiveRuns(res.runs)
            }}
            onOpenTask={(s) => {
              setActiveTaskSlug(s)
              setScreen('workbench')
            }}
          />
        )}

        {screen === 'workbench' && activeTaskSlug && (
          <WorkbenchScreen
            slug={activeTaskSlug}
            projectId={activeProjectId}
            refreshSignal={refreshSignal}
            onOpenClarify={(s) => {
              setActiveTaskSlug(s)
              setScreen('clarify')
            }}
            onOpenLiveRuns={() => setScreen('runs')}
          />
        )}

        {screen === 'clarify' && activeTaskSlug && (
          <ClarifyScreen
            slug={activeTaskSlug}
            projectId={activeProjectId}
            onDone={() => {
              void refreshProjectData(activeProjectId)
              setScreen('workbench')
            }}
          />
        )}

        {screen === 'settings' && (
          <SettingsDoctorScreen
            projectId={activeProjectId}
            onConfigSaved={() => refreshProjectData(activeProjectId)}
          />
        )}
      </main>
    </div>
  )
}
