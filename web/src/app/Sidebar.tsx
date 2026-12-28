import {
  AlertTriangle,
  CheckCircle2,
  FolderX,
  Home,
  Loader2,
  Plus,
  Settings
} from 'lucide-react'
import React from 'react'
import type { TaskSummaryItem } from '../api'
import { cn } from '../lib/cn'
import {
  getBadgePresentation,
  hasActiveWorkflowIssue,
  isRunningBadge,
  needsAttention
} from '../model/taskPresentation'
import { Button, Tooltip } from '../ui'

export function Sidebar({
  collapsed,
  activeKind,
  activeSlug,
  tasks,
  tasksError,
  hasUnreadableTasks,
  onRetryTasks,
  projectUnavailable,
  onSelectHome,
  onSelectTask,
  onSelectSettings,
  onOpenNewTask,
  onOpenRegister
}: {
  collapsed: boolean
  activeKind: 'home' | 'task' | 'runs' | 'settings'
  activeSlug: string | null
  /** Null until the list has loaded. */
  tasks: TaskSummaryItem[] | null
  tasksError: string | null
  hasUnreadableTasks: boolean
  onRetryTasks: () => void
  projectUnavailable: boolean
  onSelectHome: () => void
  onSelectTask: (slug: string) => void
  onSelectSettings: () => void
  onOpenNewTask: () => void
  onOpenRegister: () => void
}) {
  const known = tasks ?? []
  const needsYou = known.filter((t) => needsAttention(t.state))
  const running = known.filter((t) => !needsAttention(t.state) && isRunningBadge(t.state.badge))
  const doneAndDraft = known.filter(
    (t) => !needsAttention(t.state) && !isRunningBadge(t.state.badge)
  )

  const renderTaskItem = (item: TaskSummaryItem) => {
    const pres = getBadgePresentation(item.state.badge)
    const missingWorkflow = hasActiveWorkflowIssue(item.state)
    const isSelected = activeKind === 'task' && activeSlug === item.slug
    const isCancelled = item.state.badge === 'CANCELLED'
    const dotClass = missingWorkflow
      ? 'bg-danger-border'
      : pres.tone === 'danger'
        ? 'bg-danger-border'
        : pres.tone === 'attention'
          ? 'bg-attention-border'
          : pres.tone === 'info'
            ? 'bg-info-border animate-pulse'
            : pres.tone === 'human'
              ? 'bg-human-border'
              : pres.tone === 'success'
                ? 'bg-success-border'
                : 'bg-strong'

    const button = (
      <button
        key={item.slug}
        type="button"
        onClick={() => onSelectTask(item.slug)}
        className={cn(
          'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors cursor-pointer',
          isSelected
            ? 'bg-accent-tint text-fg font-semibold'
            : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg',
          isCancelled && !isSelected && 'opacity-60',
          collapsed && 'justify-center px-0'
        )}
      >
        <span className={cn('h-2 w-2 shrink-0 rounded-full', dotClass)} aria-hidden="true" />
        {!collapsed && (
          <span className={cn('min-w-0 flex-1 truncate', isCancelled && 'line-through')}>
            {item.slug}
          </span>
        )}
      </button>
    )

    if (collapsed) {
      return (
        <Tooltip
          key={item.slug}
          side="right"
          content={`${item.slug} · ${missingWorkflow ? 'Missing workflow' : pres.label}`}
        >
          {button}
        </Tooltip>
      )
    }
    return button
  }

  return (
    <aside
      aria-label="Workspace navigation"
      className={cn(
        'flex h-full shrink-0 flex-col border-r border-hairline bg-surface transition-[width] duration-150',
        collapsed ? 'w-[60px]' : 'w-[272px]'
      )}
    >
      {/* Primary Actions */}
      <div className={cn('p-3 space-y-2', collapsed && 'px-2.5')}>
        {collapsed ? (
          <Tooltip side="right" content="New planning task">
            <Button
              variant="primary"
              size="sm"
              onClick={onOpenNewTask}
              aria-label="New task"
              className="w-full px-0"
            >
              <Plus className="h-4 w-4" />
            </Button>
          </Tooltip>
        ) : (
          <Button variant="primary" size="sm" onClick={onOpenNewTask} className="w-full justify-center">
            <Plus className="h-4 w-4" />
            <span>New task</span>
          </Button>
        )}

        {collapsed ? (
          <Tooltip side="right" content="Home">
            <button
              type="button"
              onClick={onSelectHome}
              aria-label="Home"
              className={cn(
                'flex h-9 w-full items-center justify-center rounded-xl transition-colors cursor-pointer',
                activeKind === 'home'
                  ? 'bg-accent-tint text-accent-link font-medium'
                  : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
              )}
            >
              <Home className="h-4 w-4" />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={onSelectHome}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
              activeKind === 'home'
                ? 'bg-accent-tint text-accent-link font-semibold'
                : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
            )}
          >
            <Home className="h-4 w-4" />
            <span>Home</span>
          </button>
        )}
      </div>

      {/* Task Groups */}
      <div className="flex-1 overflow-y-auto px-3 py-1 space-y-5">
        {projectUnavailable ? (
          !collapsed && (
            <div className="rounded-xl border border-danger-border/40 bg-danger-bg p-3.5 text-sm text-danger-fg space-y-2">
              <div className="flex items-center gap-1.5 font-semibold">
                <FolderX className="h-4 w-4 shrink-0" />
                <span>Repository unavailable</span>
              </div>
              <p className="text-xs opacity-90">
                The directory for this repository could not be read on disk.
              </p>
              <Button variant="secondary" size="xs" onClick={onOpenRegister}>
                Re-register repo
              </Button>
            </div>
          )
        ) : (
          <>
            {needsYou.length > 0 && (
              <div className="space-y-1">
                {!collapsed && (
                  <div className="flex items-center gap-1.5 px-3 pb-0.5 text-xs font-semibold text-fg-muted">
                    <AlertTriangle className="h-3.5 w-3.5 text-attention-fg" />
                    <span>Needs you ({needsYou.length})</span>
                  </div>
                )}
                {needsYou.map(renderTaskItem)}
              </div>
            )}

            {running.length > 0 && (
              <div className="space-y-1">
                {!collapsed && (
                  <div className="flex items-center gap-1.5 px-3 pb-0.5 text-xs font-semibold text-fg-muted">
                    <Loader2 className="h-3.5 w-3.5 text-info-fg animate-spin" />
                    <span>Running ({running.length})</span>
                  </div>
                )}
                {running.map(renderTaskItem)}
              </div>
            )}

            {doneAndDraft.length > 0 && (
              <div className="space-y-1">
                {!collapsed && (
                  <div className="flex items-center gap-1.5 px-3 pb-0.5 text-xs font-semibold text-fg-muted">
                    <CheckCircle2 className="h-3.5 w-3.5 text-success-fg" />
                    <span>Tasks ({doneAndDraft.length})</span>
                  </div>
                )}
                {doneAndDraft.map(renderTaskItem)}
              </div>
            )}

            {tasksError !== null && !collapsed && (
              <div className="space-y-1.5 px-3 py-2 text-xs text-danger-fg">
                <p>{tasks ? 'Could not refresh the tasks.' : 'Could not load the tasks.'}</p>
                <Button variant="secondary" size="xs" onClick={onRetryTasks}>
                  Retry
                </Button>
              </div>
            )}

            {tasks === null && tasksError === null && !collapsed && (
              <div className="px-3 py-4 text-sm text-fg-muted">Loading tasks…</div>
            )}

            {tasks?.length === 0 && !hasUnreadableTasks && !collapsed && (
              <div className="px-3 py-4 text-sm text-fg-muted">
                No tasks in this repository yet.
              </div>
            )}
          </>
        )}
      </div>

      {/* Footer: Settings & Doctor */}
      <div className="border-t border-hairline p-3">
        {collapsed ? (
          <Tooltip side="right" content="Settings & Doctor">
            <button
              type="button"
              onClick={onSelectSettings}
              aria-label="Settings and Doctor"
              className={cn(
                'flex h-9 w-full items-center justify-center rounded-xl transition-colors cursor-pointer',
                activeKind === 'settings'
                  ? 'bg-accent-tint text-accent-link'
                  : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
              )}
            >
              <Settings className="h-4 w-4" />
            </button>
          </Tooltip>
        ) : (
          <button
            type="button"
            onClick={onSelectSettings}
            className={cn(
              'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium transition-colors cursor-pointer',
              activeKind === 'settings'
                ? 'bg-accent-tint text-accent-link font-semibold'
                : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
            )}
          >
            <Settings className="h-4 w-4" />
            <span>Settings &amp; Doctor</span>
          </button>
        )}
      </div>
    </aside>
  )
}
