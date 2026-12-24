import { Sparkles } from 'lucide-react'
import React, { useRef, useState } from 'react'
import { createTaskApi } from '../../api'
import { useForm } from '../../model/formDefaults'
import { useTaskAction } from '../../state/actions'
import { queryClient, tasksQuery } from '../../state/queries'
import { Button, Sheet, pushToast } from '../../ui'
import { AgentPicker } from '../workbench/sheets/AgentPicker'
import { BatchPreviewBox, useActionPreview } from '../workbench/sheets/BatchPreviewBox'

type Preset = 'plan-standard' | 'plan-deep'

interface PlanForm {
  preset: Preset
  agents: string[]
}

function formDefaults(config: any): PlanForm {
  return {
    preset: config?.preset === 'plan-deep' ? 'plan-deep' : 'plan-standard',
    agents: config?.planning?.proposals?.agents ?? ['claude-opus', 'agy-gemini']
  }
}

export function NewTaskSheet({
  open,
  onOpenChange,
  projectId,
  config,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  config: any
  onCreated: (slug: string, launched: boolean) => void
}) {
  const configuredAgents: Record<string, any> = config?.agents ?? {}
  const allAgentIds = Object.keys(configuredAgents)

  const [slug, setSlug] = useState('')
  const [briefContent, setBriefContent] = useState(
    '# Problem & Goal\n\nDescribe what we are building, key constraints, and acceptance criteria.\n'
  )
  const [form, change] = useForm(open, config ? formDefaults(config) : null, formDefaults(null))
  const { preset, agents } = form
  /** Set when the task exists but planning did not start, so that a retry does not create it again. */
  const [created, setCreated] = useState<{ slug: string; token: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const workingRef = useRef(false)
  const { run } = useTaskAction()

  // Decides about the confirmation until the server's preview arrives.
  const planners = Math.max(1, agents.length)
  const configuredReviews = config?.planning?.crossReview?.reviewsPerProposal
  const reviewsEach =
    preset === 'plan-deep'
      ? Math.max(1, planners - 1)
      : typeof configuredReviews === 'number'
        ? configuredReviews
        : 1
  const reviewsPerPlan = preset === 'plan-deep' ? ('all-peers' as const) : 1
  const preview = useActionPreview({
    enabled: open && agents.length > 0,
    projectId,
    slug: slug.trim(),
    action: 'plan',
    preset,
    agents,
    reviewsPerPlan,
    clientEstimateRuns:
      (config?.planning?.clarify?.enabled ? 1 : 0) + planners + planners * reviewsEach,
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  const finish = (taskSlug: string, launched: boolean) => {
    setSlug('')
    setCreated(null)
    onOpenChange(false)
    onCreated(taskSlug, launched)
  }

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      setError(null)
      // The name belongs to a task now.
      if (created) setSlug('')
      setCreated(null)
    }
    onOpenChange(next)
  }

  const startPlanning = async (task: { slug: string; token: string }) => {
    const outcome = await run({
      projectId,
      slug: task.slug,
      action: 'plan',
      payload: { agents, reviewsPerPlan },
      token: task.token,
      failure: 'Could not start planning',
      onAccepted: () => {
        pushToast({
          title: 'Planning batch started',
          description: `Streaming ${preview.totalRuns} planned run(s) for ${task.slug}.`,
          tone: 'info'
        })
        finish(task.slug, true)
      }
    })
    if (outcome !== 'failed') return
    // The failed start has loaded the tasks again, and the next click refers to that state.
    const now = queryClient
      .getQueryData(tasksQuery(projectId).queryKey)
      ?.tasks.find((t) => t.slug === task.slug)
    setCreated({ slug: task.slug, token: now?.activity.token ?? task.token })
  }

  const handleSubmit = async (sendToPlanning: boolean) => {
    if (workingRef.current) return
    if (!slug.trim()) {
      setError('Enter a task slug (for example, 03-auth-refactor).')
      return
    }
    workingRef.current = true
    setBusy(true)
    setError(null)
    try {
      let task = created
      if (!task) {
        const res = await createTaskApi({ projectId, slug: slug.trim(), preset, briefContent })
        task = { slug: res.slug, token: res.activity.token }
        setCreated(task)
      }
      if (sendToPlanning) {
        await startPlanning(task)
      } else {
        pushToast({
          title: 'Draft task created',
          description: `Created tasks/${task.slug}/00-task-brief.md.`,
          tone: 'success'
        })
        finish(task.slug, false)
      }
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      workingRef.current = false
      setBusy(false)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={handleOpenChange}
      size="lg"
      title="New Planning Task"
      description="Create a task brief and optionally launch blind multi-agent planning with cross-reviews."
      footer={
        <>
          <Button variant="ghost" onClick={() => handleOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void handleSubmit(false)}
          >
            {created && !busy ? 'Open the task' : 'Create brief only'}
          </Button>
          <Button
            variant="primary"
            disabled={busy || agents.length === 0 || preview.needsConfirmation}
            onClick={() => void handleSubmit(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{busy ? 'Starting…' : created ? 'Start planning' : 'Create & start planning'}</span>
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
            {error}
          </div>
        )}

        {created && !busy && (
          <div
            role="status"
            className="rounded-xl border border-attention-border/40 bg-attention-bg px-3.5 py-2.5 text-xs text-attention-fg"
          >
            The task {created.slug} was created, but planning has not started. You can start it here
            or open the task.
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label htmlFor="new-task-slug" className="block text-sm font-medium text-fg">
              Task slug
            </label>
            <input
              id="new-task-slug"
              type="text"
              placeholder="e.g. 03-realtime-sync"
              value={slug}
              disabled={created !== null}
              onChange={(e) => setSlug(e.target.value)}
              className="h-10 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="new-task-preset" className="block text-sm font-medium text-fg">
              Workflow preset
            </label>
            <select
              id="new-task-preset"
              value={preset}
              disabled={created !== null}
              onChange={(e) => {
                const next = e.target.value as Preset
                const deep = next === 'plan-deep' && allAgentIds.length >= 3
                change({
                  preset: next,
                  agents: deep ? allAgentIds.slice(0, 3) : formDefaults(config).agents
                })
              }}
              className="h-10 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-fg focus:border-accent focus:outline-none"
            >
              <option value="plan-standard">plan-standard (2 planners, 1 review each)</option>
              <option value="plan-deep">plan-deep (3+ planners, all-peers, security pass)</option>
            </select>
          </div>
        </div>

        <div className="space-y-2">
          <div className="text-sm font-medium text-fg">Blind planning agents</div>
          <AgentPicker
            agents={configuredAgents}
            selected={agents}
            onChange={(next) => change({ agents: next })}
            describe={(agent) => `${agent.provider}:${agent.model}`}
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="new-task-brief" className="block text-sm font-medium text-fg">
            Task brief (<code>00-task-brief.md</code>)
          </label>
          <textarea
            id="new-task-brief"
            rows={8}
            value={briefContent}
            disabled={created !== null}
            onChange={(e) => setBriefContent(e.target.value)}
            className="w-full rounded-xl border border-hairline bg-canvas p-3.5 font-mono text-[13px] leading-relaxed text-fg focus:border-accent focus:outline-none"
          />
        </div>

        <BatchPreviewBox {...preview} />
      </div>
    </Sheet>
  )
}
