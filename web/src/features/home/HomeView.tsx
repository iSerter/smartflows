import { ArrowRight, FolderPlus, Plus, Sparkles } from 'lucide-react'
import React from 'react'
import type { ProjectEntry, TaskSummaryItem } from '../../api'
import { formatRelativeTime } from '../../lib/format'
import {
  deriveNextAction,
  getBadgePresentation
} from '../../model/taskPresentation'
import { Button, EmptyState, StatusPill } from '../../ui'

export function HomeView({
  project,
  tasks,
  onOpenTask,
  onOpenClarify,
  onOpenNewTask,
  onStartPlanning,
  onOpenRuns
}: {
  project: ProjectEntry | undefined
  tasks: TaskSummaryItem[]
  onOpenTask: (slug: string) => void
  onOpenClarify: (slug: string) => void
  onOpenNewTask: () => void
  onStartPlanning: (slug: string) => void
  onOpenRuns: () => void
}) {
  const attentionTasks = tasks.filter((t) => getBadgePresentation(t.state.badge).needsHumanAttention)

  const handleCardCta = (item: TaskSummaryItem) => {
    const next = deriveNextAction(item.state, item.manifest)
    if (next.action === 'answer-clarify') {
      onOpenClarify(item.slug)
    } else if (next.action === 'watch-live') {
      onOpenRuns()
    } else if (next.action === 'start-planning') {
      onStartPlanning(item.slug)
    } else {
      onOpenTask(item.slug)
    }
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

      {/* Empty state */}
      {tasks.length === 0 ? (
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
                  const next = deriveNextAction(item.state, item.manifest)
                  return (
                    <div
                      key={item.slug}
                      className="flex flex-col justify-between gap-5 rounded-2xl border border-hairline bg-surface p-5 shadow-sf-sm transition-shadow duration-200 hover:shadow-sf-float"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-3">
                          <button
                            type="button"
                            onClick={() => onOpenTask(item.slug)}
                            className="text-base font-semibold tracking-tight text-fg hover:text-accent-link truncate cursor-pointer"
                          >
                            {item.slug}
                          </button>
                          <StatusPill label={pres.label} tone={pres.tone} />
                        </div>
                        <p className="text-sm text-fg-secondary leading-relaxed">
                          {next.reason}
                        </p>
                      </div>

                      <div className="flex items-center justify-between gap-3 pt-1">
                        <span className="text-[13px] text-fg-muted">
                          {item.state.activeSuggestionCount} plans ·{' '}
                          {item.state.suggestionReviewCount} reviews
                        </span>
                        <Button
                          variant={next.tone === 'danger' ? 'danger' : 'primary'}
                          size="sm"
                          onClick={() => handleCardCta(item)}
                        >
                          <span>{next.ctaLabel}</span>
                          <ArrowRight className="h-4 w-4" />
                        </Button>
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
                const next = deriveNextAction(item.state, item.manifest)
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
                          pulse={item.state.badge === 'RUNNING'}
                        />
                        {item.state.hasStaleArtifacts && (
                          <StatusPill label="Brief changed" tone="attention" />
                        )}
                      </div>
                      <div className="text-[13px] text-fg-muted">
                        {item.manifest.preset} · {item.state.activeSuggestionCount} plans ·{' '}
                        {item.state.suggestionReviewCount} reviews
                        {item.state.masterPlanState.exists
                          ? ` · Master v${item.manifest.masterPlan?.revision ?? 1}`
                          : ''}
                        {item.manifest.updatedAt
                          ? ` · updated ${formatRelativeTime(item.manifest.updatedAt)}`
                          : ''}
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      {item.state.badge === 'NEW' && (
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => onStartPlanning(item.slug)}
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
