import { useEffect, useState } from 'react'
import { cancelLiveRun } from '../api'

export function LiveRunScreen({
  runs,
  onRefreshRuns,
  onOpenTask
}: {
  runs: any[]
  onRefreshRuns: () => Promise<void>
  onOpenTask: (slug: string) => void
}) {
  const [, setTick] = useState(0)

  useEffect(() => {
    const timer = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(timer)
  }, [])

  const formatElapsed = (run: any): string => {
    if (run.durationMs !== undefined) return `${(run.durationMs / 1000).toFixed(1)}s`
    const elapsedMs = Math.max(0, Date.now() - Date.parse(run.startedAt))
    return `${(elapsedMs / 1000).toFixed(0)}s`
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-lg font-semibold text-slate-100">Live Agent Run Stream (SSE)</h2>
          <p className="text-xs text-slate-400">
            Real-time tool calls, reasoning blocks, and per-run process-group (`-pgid`) cancellation.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void onRefreshRuns()}
          className="rounded-lg border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
        >
          Refresh Runs
        </button>
      </div>

      {runs.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-10 text-center text-sm text-slate-400">
          No active or recent agent runs in this session yet. Launch a planning, review, or synthesis action from the Inbox or Workbench to watch live CLI activity here.
        </div>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {runs.map((run) => {
            const isRunning = run.status === 'running'
            return (
              <div
                key={run.agentRunId}
                className={`rounded-xl border p-4 space-y-3 ${
                  isRunning
                    ? 'border-sky-500/50 bg-slate-900/90'
                    : run.status === 'failed'
                      ? 'border-rose-700/50 bg-slate-900/60'
                      : 'border-slate-800 bg-slate-900/50'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          isRunning
                            ? 'bg-sky-400 animate-ping'
                            : run.status === 'failed'
                              ? 'bg-rose-400'
                              : 'bg-emerald-400'
                        }`}
                      />
                      <span className="font-semibold text-sm text-slate-100">{run.agentId}</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] text-slate-300">
                        {run.provider} · {run.model}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-slate-400">
                      Task:{' '}
                      <button
                        type="button"
                        onClick={() => onOpenTask(run.taskSlug)}
                        className="text-indigo-300 hover:underline"
                      >
                        {run.taskSlug}
                      </button>{' '}
                      · Step: <code>{run.command}</code> · Elapsed: {formatElapsed(run)}
                      {(run.tokensIn || run.tokensOut) && (
                        <span>
                          {' '}
                          · Tokens: {run.tokensIn ?? 0} in / {run.tokensOut ?? 0} out
                        </span>
                      )}
                    </div>
                  </div>

                  {isRunning && (
                    <button
                      type="button"
                      onClick={async () => {
                        await cancelLiveRun(run.agentRunId)
                        await onRefreshRuns()
                      }}
                      className="rounded-lg border border-rose-600/70 bg-rose-950/70 px-2.5 py-1 text-xs font-medium text-rose-200 hover:bg-rose-900"
                    >
                      Cancel (-pgid)
                    </button>
                  )}
                </div>

                {run.errorMessage && (
                  <div className="rounded border border-rose-800 bg-rose-950/60 px-3 py-2 text-xs text-rose-200">
                    {run.errorMessage}
                  </div>
                )}

                <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-800 bg-slate-950 p-2.5 font-mono text-[11px] space-y-1">
                  {(run.recentEvents ?? []).length === 0 ? (
                    <div className="text-slate-500">Waiting for first CLI stream event...</div>
                  ) : (
                    (run.recentEvents ?? []).slice(-50).map((ev: any, idx: number) => {
                      if (ev.kind === 'session-start') {
                        return (
                          <div key={idx} className="text-slate-500">
                            ⚡ spawned <code>{ev.provider}</code> ({ev.model ?? 'default'}) — streaming events...
                          </div>
                        )
                      }
                      if (ev.kind === 'tool-call') {
                        return (
                          <div key={idx} className="text-amber-300">
                            → tool: <strong>{ev.tool}</strong>{' '}
                            <span className="text-slate-500">
                              {JSON.stringify(ev.input).slice(0, 120)}
                            </span>
                          </div>
                        )
                      }
                      if (ev.kind === 'tool-result') {
                        return (
                          <div
                            key={idx}
                            className={ev.ok === false ? 'text-rose-400' : 'text-slate-500'}
                          >
                            {ev.ok === false ? '✖' : '←'} {ev.tool} finished
                          </div>
                        )
                      }
                      if (ev.kind === 'thinking') {
                        return (
                          <div key={idx} className="text-slate-500 italic">
                            💭 {String(ev.text).slice(0, 160)}
                          </div>
                        )
                      }
                      if (ev.kind === 'message') {
                        return (
                          <div
                            key={idx}
                            className={ev.final ? 'text-emerald-300' : 'text-slate-300'}
                          >
                            {ev.final ? '✔ final: ' : ''}
                            {String(ev.text).slice(0, 200)}
                          </div>
                        )
                      }
                      if (ev.kind === 'session-end') {
                        return (
                          <div
                            key={idx}
                            className={ev.ok ? 'text-emerald-400' : 'text-rose-400'}
                          >
                            {ev.ok ? '✔' : '✖'} session completed in{' '}
                            {((ev.durationMs ?? 0) / 1000).toFixed(1)}s
                          </div>
                        )
                      }
                      if (ev.kind === 'error') {
                        return (
                          <div key={idx} className="text-rose-400">
                            ✖ [{ev.code}] {ev.message}
                          </div>
                        )
                      }
                      return null
                    })
                  )}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
