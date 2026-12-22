import { Activity, PanelLeft, PanelRight } from 'lucide-react'
import React from 'react'
import type { ProjectEntry, TaskSummaryItem } from '../api'
import { cn } from '../lib/cn'
import type { ThemePreference } from '../lib/theme'
import { getBadgePresentation, isRunningBadge } from '../model/taskPresentation'
import { selectRunsForView, useLiveEvents } from '../state/liveEvents'
import { Button, StatusPill, ThemeSwitcher, Tooltip } from '../ui'
import { RepoSwitcher } from './RepoSwitcher'

export function TopBar({
  projects,
  activeProjectId,
  defaultProjectId,
  activeTask,
  attentionCount,
  criticalAlertCount = 0,
  loadingBarVisible,
  themePref,
  onThemeChange,
  onToggleSidebar,
  onSelectProject,
  onOpenRegister,
  onRemovedProject,
  onNavigateHome,
  runsOpen,
  onToggleRuns,
  showInspectorToggle,
  inspectorOpen,
  onToggleInspector
}: {
  projects: ProjectEntry[]
  activeProjectId: string
  defaultProjectId: string
  activeTask?: TaskSummaryItem
  attentionCount: number
  criticalAlertCount?: number
  loadingBarVisible: boolean
  themePref: ThemePreference
  onThemeChange: (next: ThemePreference) => void
  onToggleSidebar: () => void
  onSelectProject: (id: string) => void
  onOpenRegister: () => void
  onRemovedProject: (removedId: string) => void
  onNavigateHome: () => void
  runsOpen: boolean
  onToggleRuns: () => void
  showInspectorToggle?: boolean
  inspectorOpen?: boolean
  onToggleInspector?: () => void
}) {
  const live = useLiveEvents()
  const { activeHereCount, activeElsewhereCount } = selectRunsForView(
    live.runsList,
    activeProjectId,
    false
  )

  const sseDotClass =
    live.status === 'connected'
      ? 'bg-success-border'
      : live.status === 'reconnecting' || live.status === 'connecting'
        ? 'bg-attention-border animate-pulse'
        : 'bg-danger-border'

  const sseLabel =
    live.status === 'connected'
      ? 'Live'
      : live.status === 'reconnecting'
        ? 'Reconnecting…'
        : live.status === 'connecting'
          ? 'Connecting…'
          : 'Offline'

  const totalAttentionCount = attentionCount + criticalAlertCount
  const taskPres = activeTask ? getBadgePresentation(activeTask.state.badge) : null

  return (
    <header className="sticky top-0 z-30 h-14 border-b border-hairline bg-glass backdrop-blur-xl backdrop-saturate-150">
      <div className="flex h-full items-center justify-between gap-3 px-4">
        {/* Left: Sidebar toggle + Repo switcher + Task breadcrumb */}
        <div className="flex min-w-0 items-center gap-2">
          <Tooltip content="Toggle sidebar">
            <button
              type="button"
              onClick={onToggleSidebar}
              aria-label="Toggle sidebar"
              className="inline-flex h-9 w-9 items-center justify-center rounded-full text-fg-secondary hover:bg-surface-subtle hover:text-fg transition-colors cursor-pointer"
            >
              <PanelLeft className="h-[18px] w-[18px]" />
            </button>
          </Tooltip>

          <RepoSwitcher
            projects={projects}
            activeProjectId={activeProjectId}
            defaultProjectId={defaultProjectId}
            onSelectProject={onSelectProject}
            onOpenRegister={onOpenRegister}
            onRemovedProject={onRemovedProject}
          />

          {activeTask && taskPres && (
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="text-fg-muted select-none">/</span>
              <span className="truncate text-[15px] font-semibold tracking-tight text-fg">
                {activeTask.slug}
              </span>
              <StatusPill
                label={taskPres.label}
                tone={taskPres.tone}
                pulse={isRunningBadge(activeTask.state.badge)}
                className="hidden sm:inline-flex"
              />
            </div>
          )}
        </div>

        {/* Right: Attention pill + SSE + Runs button + Inspector toggle + ThemeSwitcher */}
        <div className="flex shrink-0 items-center gap-2.5">
          {totalAttentionCount > 0 && (
            <button
              type="button"
              onClick={onNavigateHome}
              className={cn(
                'hidden md:inline-flex items-center gap-2 rounded-full px-3.5 py-1.5 text-xs font-medium hover:opacity-90 cursor-pointer',
                criticalAlertCount > 0
                  ? 'bg-danger-bg text-danger-fg'
                  : 'bg-attention-bg text-attention-fg'
              )}
            >
              <span
                className={cn(
                  'h-2 w-2 rounded-full',
                  criticalAlertCount > 0 ? 'bg-danger-border' : 'bg-attention-border'
                )}
                aria-hidden="true"
              />
              <span className="tabular-nums">{totalAttentionCount} need you</span>
            </button>
          )}

          <Tooltip
            content={
              activeElsewhereCount > 0
                ? `SSE ${sseLabel} · ${activeElsewhereCount} active run(s) in other repos`
                : `SSE ${sseLabel}`
            }
          >
            <div className="hidden lg:inline-flex items-center gap-2 rounded-full px-2.5 py-1 text-[13px] text-fg-secondary">
              <span className={cn('h-2 w-2 rounded-full', sseDotClass)} aria-hidden="true" />
              <span>{sseLabel}</span>
              {activeElsewhereCount > 0 && (
                <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-xs text-fg-secondary tabular-nums">
                  +{activeElsewhereCount} elsewhere
                </span>
              )}
            </div>
          </Tooltip>

          <Button
            variant={runsOpen ? 'primary' : 'secondary'}
            size="sm"
            onClick={onToggleRuns}
            aria-pressed={runsOpen}
          >
            <Activity className={cn('h-4 w-4', activeHereCount > 0 && 'animate-pulse')} />
            <span>Runs</span>
            {activeHereCount > 0 && (
              <span
                className={cn(
                  'rounded-full px-1.5 py-0.2 text-xs font-semibold tabular-nums',
                  runsOpen
                    ? 'bg-white/20 text-accent-fg'
                    : 'bg-info-bg text-info-fg'
                )}
              >
                {activeHereCount}
              </span>
            )}
          </Button>

          {showInspectorToggle && onToggleInspector && (
            <Tooltip content={inspectorOpen ? 'Hide inspector' : 'Show inspector'}>
              <Button
                variant={inspectorOpen ? 'secondary' : 'ghost'}
                size="sm"
                onClick={onToggleInspector}
                aria-label="Toggle inspector"
                aria-pressed={inspectorOpen}
                className="px-2.5"
              >
                <PanelRight className="h-4 w-4" />
              </Button>
            </Tooltip>
          )}

          <ThemeSwitcher preference={themePref} onChange={onThemeChange} />
        </div>
      </div>

      {/* Subtle SWR loading hairline */}
      {loadingBarVisible && (
        <div className="absolute bottom-0 left-0 right-0 h-[2px] overflow-hidden bg-transparent">
          <div className="h-full w-1/3 bg-accent animate-pulse" />
        </div>
      )}
    </header>
  )
}
