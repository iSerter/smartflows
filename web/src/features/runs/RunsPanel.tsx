import { Activity, RefreshCw } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import type { ProjectEntry } from '../../api'
import { liveEventsStore, selectRunsForView, useLiveEvents } from '../../state/liveEvents'
import { Button, EmptyState, Switch } from '../../ui'
import { RunCard } from './RunCard'

export function RunsPanel({
  activeProjectId,
  projects,
  onOpenTask,
  expanded = false
}: {
  activeProjectId: string
  projects: ProjectEntry[]
  onOpenTask: (projectId: string, slug: string) => void
  expanded?: boolean
}) {
  const live = useLiveEvents()
  const [showAllRepos, setShowAllRepos] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())

  const { visibleRuns, activeElsewhereCount, activeHereCount } = selectRunsForView(
    live.runsList,
    activeProjectId,
    showAllRepos
  )

  const hasRunning = visibleRuns.some((r) => r.status === 'running')

  useEffect(() => {
    if (!hasRunning) return
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [hasRunning])

  const projectNameById = new Map(projects.map((p) => [p.id, p.name]))

  const handleToggleAllRepos = (checked: boolean) => {
    setShowAllRepos(checked)
    // Hydrate earlier runs across all repositories when switched on
    void liveEventsStore.refreshRuns(checked ? undefined : activeProjectId)
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="text-xs text-fg-secondary">
            <span className="font-semibold text-fg tabular-nums">{activeHereCount}</span> active
            here
            {activeElsewhereCount > 0 && !showAllRepos && (
              <span className="ml-1.5 text-fg-muted">
                · +{activeElsewhereCount} elsewhere
              </span>
            )}
          </div>
          <label className="inline-flex items-center gap-2 text-xs text-fg-secondary cursor-pointer">
            <Switch
              checked={showAllRepos}
              onCheckedChange={handleToggleAllRepos}
              ariaLabel="Show runs from all repositories"
            />
            <span>All repos</span>
          </label>
        </div>

        <Button
          variant="secondary"
          size="xs"
          onClick={() => void liveEventsStore.refreshRuns(showAllRepos ? undefined : activeProjectId)}
        >
          <RefreshCw className="h-3 w-3" />
          <span>Refresh</span>
        </Button>
      </div>

      {visibleRuns.length === 0 ? (
        <EmptyState
          icon={<Activity className="h-5 w-5" />}
          title="No agent runs yet"
          description={
            showAllRepos
              ? 'Launch planning, review, or master synthesis on any task to stream live tool calls here.'
              : 'No runs recorded for this repository in the current session. Toggle "All repos" to inspect other repositories.'
          }
        />
      ) : (
        <div
          className={
            expanded
              ? 'grid gap-4 lg:grid-cols-2'
              : 'grid gap-3 md:grid-cols-2'
          }
        >
          {visibleRuns.map((run) => (
            <RunCard
              key={run.agentRunId}
              run={run}
              nowMs={nowMs}
              projectName={showAllRepos ? projectNameById.get(run.projectId) : undefined}
              onOpenTask={onOpenTask}
              onAfterCancel={() =>
                void liveEventsStore.refreshRuns(showAllRepos ? undefined : activeProjectId)
              }
              expandedStream={expanded}
            />
          ))}
        </div>
      )}
    </div>
  )
}
