import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Copy,
  ExternalLink,
  FolderPlus,
  GitPullRequest,
  MoreHorizontal,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  XCircle
} from 'lucide-react'
import React from 'react'
import type { DoctorAlert } from '../../../../src/schemas/wireTypes'
import type { ProjectEntry, TaskSummaryItem, UnreadableTaskWire } from '../../api'
import { formatRelativeTime } from '../../lib/format'
import {
  alertPresentation,
  doctorLink,
  sortAlerts
} from '../../model/alertsModel'
import {
  deriveNextAction,
  getBadgePresentation,
  hasActiveWorkflowIssue,
  isRunningBadge,
  needsAttention,
  originPill
} from '../../model/taskPresentation'
import { taskWorkflowDisplayName } from '../../model/workflowModel'
import { LoadNotice, RefreshNotice } from '../../app/LoadNotice'
import { EscalationBanner } from '../workbench/EscalationBanner'
import {
  Button,
  EmptyState,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuTrigger,
  StatusPill,
  pushToast
} from '../../ui'

export function HomeView({
  project,
  tasks: loadedTasks,
  tasksError,
  onRetryTasks,
  unreadableTasks = [],
  alerts,
  alertsError,
  onRefreshAlerts,
  onOpenTask,
  onOpenClarify,
  onOpenNewTask,
  onStartPlanning,
  onOpenRuns,
  onOpenWorkflowSettings,
  onResolveTask,
  isBusy
}: {
  project: ProjectEntry | undefined
  /** Null until the list has loaded. */
  tasks: TaskSummaryItem[] | null
  tasksError: string | null
  onRetryTasks: () => void
  unreadableTasks?: UnreadableTaskWire[]
  /** Null until the first check has answered. */
  alerts: DoctorAlert[] | null
  alertsError: string | null
  onRefreshAlerts: () => void
  onOpenTask: (slug: string) => void
  onOpenClarify: (slug: string) => void
  onOpenNewTask: () => void
  onStartPlanning: (task: TaskSummaryItem) => void
  onOpenRuns: () => void
  onOpenWorkflowSettings?: () => void
  onResolveTask: (task: TaskSummaryItem, action: 'complete' | 'cancel' | 'reopen') => void
  /** True while an action of this task is on its way. */
  isBusy: (slug: string) => boolean
}) {
  const tasks = loadedTasks ?? []
  const attentionTasks = tasks.filter((t) => needsAttention(t.state))
  const sortedAlerts = sortAlerts(alerts ?? [])

  const copyRemediation = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd).then(() => {
      pushToast({ title: 'Copied remediation command', tone: 'info' })
    })
  }

  const renderOriginPills = (item: TaskSummaryItem) => {
    const pill = originPill(item)
    if (!pill) return null
    return (
      <>
        {pill.href ? (
          <a
            href={pill.href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-hairline bg-surface-subtle px-2 py-0.5 text-[11px] font-medium text-fg-secondary hover:text-accent-link"
          >
            <span>{pill.label}</span>
            <ExternalLink className="h-3 w-3" />
          </a>
        ) : (
          <StatusPill label={pill.label} tone="info" />
        )}
        {pill.prHref && (
          <a
            href={pill.prHref}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-full border border-info-border/35 bg-info-bg/70 px-2 py-0.5 text-[11px] font-medium text-info-fg hover:opacity-90"
          >
            <GitPullRequest className="h-3 w-3" />
            <span>Draft PR</span>
          </a>
        )}
      </>
    )
  }

  const handleCardCta = (item: TaskSummaryItem) => {
    const next = deriveNextAction(item.state, item.manifest, item.activity)
    if (next.action === 'answer-clarify') {
      onOpenClarify(item.slug)
    } else if (next.action === 'watch-live') {
      onOpenRuns()
    } else if (next.action === 'start-planning') {
      onStartPlanning(item)
    } else if (next.action === 'restore-workflow' && onOpenWorkflowSettings) {
      onOpenWorkflowSettings()
    } else {
      onOpenTask(item.slug)
    }
  }

  const renderTaskOverflowMenu = (item: TaskSummaryItem) => {
    const isCompleted = item.state.badge === 'COMPLETED'
    const isCancelled = item.state.badge === 'CANCELLED'
    return (
      <MenuRoot>
        <MenuTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Task actions for ${item.slug}`}
            disabled={isBusy(item.slug)}
            className="px-2"
          >
            <MoreHorizontal className="h-4 w-4" />
          </Button>
        </MenuTrigger>
        <MenuContent align="end">
          {!isCompleted && (
            <MenuItem onSelect={() => onResolveTask(item, 'complete')}>
              <CheckCircle2 className="h-3.5 w-3.5 text-success-fg" />
              <span>Mark as completed</span>
            </MenuItem>
          )}
          {(isCompleted || isCancelled) && (
            <MenuItem onSelect={() => onResolveTask(item, 'reopen')}>
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reopen task</span>
            </MenuItem>
          )}
          {!isCancelled && (
            <MenuItem
              destructive
              onSelect={() => onResolveTask(item, 'cancel')}
            >
              <XCircle className="h-3.5 w-3.5" />
              <span>Cancel task</span>
            </MenuItem>
          )}
        </MenuContent>
      </MenuRoot>
    )
  }

  return (
    <div className="mx-auto max-w-5xl space-y-9 px-8 py-9">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1.5">
          <h1 className="text-[28px] leading-tight font-semibold tracking-[-0.025em] text-fg">
            {project?.name ?? 'Workspace'}
          </h1>
          {project?.path && (
            <p className="font-mono text-[13px] text-fg-muted">{project.path}</p>
          )}
        </div>
        <Button variant="primary" size="md" onClick={onOpenNewTask}>
          <Plus className="h-4 w-4" />
          <span>New task</span>
        </Button>
      </div>

      {/* System health strip (above Needs your attention) */}
      <section aria-label="System health">
        {alertsError !== null && (
          <LoadNotice
            className={sortedAlerts.length > 0 ? 'mb-3' : undefined}
            title="Could not check system health"
            detail={alertsError}
            onRetry={onRefreshAlerts}
          />
        )}
        {alerts === null ? (
          alertsError === null && (
            <div className="rounded-2xl border border-hairline bg-surface px-4 py-2.5 text-xs text-fg-muted">
              Checking system health…
            </div>
          )
        ) : sortedAlerts.length === 0 ? (
          alertsError === null && (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-hairline bg-surface px-4 py-2.5 text-xs text-fg-secondary">
            <div className="flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-success-fg" />
              <span className="font-medium text-fg">All systems healthy</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onRefreshAlerts}
                className="inline-flex items-center gap-1 text-fg-muted hover:text-fg cursor-pointer"
              >
                <RefreshCw className="h-3 w-3" />
                <span>Refresh</span>
              </button>
              {project && (
                <a
                  href={doctorLink(project.id)}
                  className="font-medium text-accent-link hover:underline"
                >
                  View in Doctor
                </a>
              )}
            </div>
          </div>
          )
        ) : (
          <div className="rounded-2xl border border-attention-border/40 bg-surface p-4 space-y-3 shadow-sf-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-sm font-semibold text-fg">
                <AlertTriangle className="h-4 w-4 text-attention-fg" />
                <span>System health ({sortedAlerts.length})</span>
              </div>
              <div className="flex items-center gap-3 text-xs">
                <button
                  type="button"
                  onClick={onRefreshAlerts}
                  className="inline-flex items-center gap-1 text-fg-muted hover:text-fg cursor-pointer"
                >
                  <RefreshCw className="h-3 w-3" />
                  <span>Refresh</span>
                </button>
                {project && (
                  <a
                    href={doctorLink(project.id)}
                    className="font-medium text-accent-link hover:underline"
                  >
                    View in Doctor
                  </a>
                )}
              </div>
            </div>
            <div className="space-y-2">
              {sortedAlerts.map((alert) => {
                const pres = alertPresentation(alert.severity)
                return (
                  <div
                    key={alert.id}
                    className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-hairline bg-canvas px-3.5 py-2.5 text-xs"
                  >
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusPill label={pres.label} tone={pres.tone} />
                        <span className="font-semibold text-fg">{alert.title}</span>
                      </div>
                      <p className="text-fg-secondary">{alert.detail}</p>
                      {alert.remediation && (
                        <div className="flex items-center gap-2 pt-0.5">
                          <code className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-fg">
                            {alert.remediation}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyRemediation(alert.remediation!)}
                            className="inline-flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}
      </section>

      {loadedTasks !== null && tasksError !== null && (
        <RefreshNotice detail={tasksError} onRetry={onRetryTasks} />
      )}

      {tasks.map((item) => (
        <EscalationBanner
          key={item.slug}
          taskSlug={item.slug}
          escalations={item.state.implementation?.openEscalations ?? []}
          reviseLabel="Open to revise"
          onRevise={() => onOpenTask(item.slug)}
        />
      ))}

      {unreadableTasks.length > 0 && (
        <section className="space-y-4" aria-label="Unreadable tasks">
          <h2 className="text-sm font-semibold text-fg-secondary">
            Cannot be opened ({unreadableTasks.length})
          </h2>
          <ul className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-sf-sm divide-y divide-hairline">
            {unreadableTasks.map(({ slug, error }) => (
              <li key={slug} className="space-y-1 px-5 py-4">
                <p className="text-base font-semibold tracking-tight text-fg">{slug}</p>
                <p className="text-sm text-fg-secondary break-words">{error}</p>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Failed, loading, empty and loaded are four different states */}
      {loadedTasks === null ? (
        tasksError !== null ? (
          <LoadNotice title="Could not load the tasks" detail={tasksError} onRetry={onRetryTasks} />
        ) : (
          <p className="py-10 text-center text-sm text-fg-muted">Loading tasks…</p>
        )
      ) : tasks.length === 0 && unreadableTasks.length > 0 ? null : tasks.length === 0 ? (
        <EmptyState
          icon={<FolderPlus className="h-6 w-6" />}
          title="Create your first planning task"
          description="Write a task brief and let independent blind agents propose, cross-review, and synthesize a verified master plan."
          action={
            <Button variant="primary" size="md" onClick={onOpenNewTask}>
              <Sparkles className="h-4 w-4" />
              <span>Create your first task</span>
            </Button>
          }
        />
      ) : (
        <>
          {/* Needs you cards */}
          {attentionTasks.length > 0 && (
            <section className="space-y-4" aria-label="Tasks needing your attention">
              <h2 className="text-sm font-semibold text-accent-link">
                Needs your attention ({attentionTasks.length})
              </h2>
              <div className="grid gap-4 md:grid-cols-2">
                {attentionTasks.map((item) => {
                  const pres = getBadgePresentation(item.state.badge)
                  const missingWorkflow = hasActiveWorkflowIssue(item.state)
                  const next = deriveNextAction(item.state, item.manifest, item.activity)
                  return (
                    <div
                      key={item.slug}
                      className="flex flex-col justify-between gap-5 rounded-2xl border border-hairline bg-surface p-5 shadow-sf-sm transition-shadow duration-200 hover:shadow-sf-float"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-3">
                          <div className="flex flex-wrap items-center gap-2 min-w-0">
                            <button
                              type="button"
                              onClick={() => onOpenTask(item.slug)}
                              className="text-base font-semibold tracking-tight text-fg hover:text-accent-link truncate cursor-pointer"
                            >
                              {item.slug}
                            </button>
                            {renderOriginPills(item)}
                          </div>
                          {missingWorkflow ? (
                            <StatusPill label="Missing workflow" tone="danger" />
                          ) : (
                            <StatusPill label={pres.label} tone={pres.tone} />
                          )}
                        </div>
                        <p className="text-sm text-fg-secondary leading-relaxed">
                          {next.reason}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-1">
                        <span className="text-[13px] text-fg-muted">
                          {item.state.activeProposalCount} plans ·{' '}
                          {item.state.proposalReviewCount} reviews
                        </span>
                        <div className="flex items-center gap-1.5">
                          {renderTaskOverflowMenu(item)}
                          <Button
                            variant={next.tone === 'danger' ? 'danger' : 'primary'}
                            size="sm"
                            disabled={isBusy(item.slug)}
                            onClick={() => handleCardCta(item)}
                          >
                            <span>{next.ctaLabel}</span>
                            <ArrowRight className="h-4 w-4" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </section>
          )}

          {/* All tasks */}
          <section className="space-y-4" aria-label="All tasks">
            <h2 className="text-sm font-semibold text-fg-secondary">
              All tasks ({tasks.length})
            </h2>
            <div className="overflow-hidden rounded-2xl border border-hairline bg-surface shadow-sf-sm divide-y divide-hairline">
              {tasks.map((item) => {
                const pres = getBadgePresentation(item.state.badge)
                const missingWorkflow = hasActiveWorkflowIssue(item.state)
                const next = deriveNextAction(item.state, item.manifest, item.activity)
                return (
                  <div
                    key={item.slug}
                    className="flex flex-wrap items-center justify-between gap-4 px-5 py-4 hover:bg-surface-subtle/50 transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2.5">
                        <button
                          type="button"
                          onClick={() => onOpenTask(item.slug)}
                          className="text-[15px] font-semibold text-fg hover:text-accent-link cursor-pointer"
                        >
                          {item.slug}
                        </button>
                        <StatusPill
                          label={pres.label}
                          tone={pres.tone}
                          pulse={isRunningBadge(item.state.badge)}
                        />
                        {missingWorkflow && (
                          <StatusPill label="Missing workflow" tone="danger" />
                        )}
                        {renderOriginPills(item)}
                        {item.state.hasStaleArtifacts && (
                          <StatusPill label="Brief changed" tone="attention" />
                        )}
                      </div>
                      <div className="text-[13px] text-fg-muted">
                        {taskWorkflowDisplayName(item.workflow, item.manifest.preset)} ·{' '}
                        {item.state.activeProposalCount} plans ·{' '}
                        {item.state.proposalReviewCount} reviews
                        {item.state.masterPlanState.exists
                          ? ` · Master v${item.manifest.masterPlan?.revision ?? 1}`
                          : ''}
                        {item.manifest.updatedAt
                          ? ` · updated ${formatRelativeTime(item.manifest.updatedAt)}`
                          : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {item.state.badge === 'NEW' && !missingWorkflow && (
                        <Button
                          variant="secondary"
                          size="sm"
                          disabled={isBusy(item.slug)}
                          onClick={() => onStartPlanning(item)}
                        >
                          Start planning
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => handleCardCta(item)}
                      >
                        <span>{next.action === 'answer-clarify' ? 'Answer' : 'Open'}</span>
                        <ArrowRight className="h-4 w-4" />
                      </Button>
                      {renderTaskOverflowMenu(item)}
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        </>
      )}
    </div>
  )
}
