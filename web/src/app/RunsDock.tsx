import { Activity, ChevronDown, ChevronUp, Maximize2, X } from 'lucide-react'
import React from 'react'
import type { ProjectEntry } from '../api'
import { RunsPanel } from '../features/runs/RunsPanel'
import { selectRunsForView, useLiveEvents } from '../state/liveEvents'
import { Button, Tooltip } from '../ui'

export function RunsDock({
  open,
  activeProjectId,
  projects,
  onToggleOpen,
  onExpandFull,
  onOpenTask
}: {
  open: boolean
  activeProjectId: string
  projects: ProjectEntry[]
  onToggleOpen: (nextOpen: boolean) => void
  onExpandFull: () => void
  onOpenTask: (projectId: string, slug: string) => void
}) {
  const live = useLiveEvents()
  const { activeHereCount, activeElsewhereCount } = selectRunsForView(
    live.runsList,
    activeProjectId,
    false
  )

  // Minimized bottom strip when closed
  if (!open) {
    return (
      <div className="flex h-11 shrink-0 items-center justify-between border-t border-hairline bg-surface px-4 text-sm">
        <button
          type="button"
          onClick={() => onToggleOpen(true)}
          className="inline-flex items-center gap-2 text-fg-secondary hover:text-fg transition-colors cursor-pointer"
        >
          <Activity
            className={activeHereCount > 0 ? 'h-4 w-4 text-info-fg animate-pulse' : 'h-4 w-4'}
          />
          <span className="font-medium">Live Runs</span>
          <span className="text-[13px] text-fg-muted tabular-nums">
            {activeHereCount > 0 ? `${activeHereCount} active` : 'Idle'}
            {activeElsewhereCount > 0 ? ` · +${activeElsewhereCount} elsewhere` : ''}
          </span>
        </button>

        <div className="flex items-center gap-1">
          <Tooltip content="Open Runs dock">
            <Button variant="ghost" size="xs" onClick={() => onToggleOpen(true)}>
              <ChevronUp className="h-3.5 w-3.5" />
              <span>Dock</span>
            </Button>
          </Tooltip>
          <Tooltip content="Open full Runs view">
            <Button variant="ghost" size="xs" onClick={onExpandFull} aria-label="Expand Runs view">
              <Maximize2 className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </div>
      </div>
    )
  }

  return (
    <section
      aria-label="Live Runs Dock"
      className="flex h-[380px] shrink-0 flex-col border-t border-hairline bg-canvas shadow-sf-sheet"
    >
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-hairline bg-surface px-4">
        <div className="flex items-center gap-2 text-sm font-semibold text-fg">
          <Activity className="h-4 w-4 text-brand" />
          <span>Live Runs</span>
        </div>
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="xs" onClick={onExpandFull}>
            <Maximize2 className="h-3.5 w-3.5" />
            <span>Expand</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onToggleOpen(false)}
            aria-label="Minimize Runs dock"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            <span className="sr-only">Minimize</span>
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => onToggleOpen(false)}
            aria-label="Close Runs dock"
          >
            <X className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-4">
        <RunsPanel
          activeProjectId={activeProjectId}
          projects={projects}
          onOpenTask={onOpenTask}
        />
      </div>
    </section>
  )
}
