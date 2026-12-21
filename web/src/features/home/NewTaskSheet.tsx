import { AlertTriangle, Sparkles } from 'lucide-react'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  createTaskApi,
  previewBatchApi,
  triggerTaskAction,
  type BatchCostPreviewDto
} from '../../api'
import { cn } from '../../lib/cn'
import { familyColorClass } from '../../lib/format'
import { Button, Sheet, pushToast } from '../../ui'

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
  const defaultPlanners: string[] = useMemo(
    () => config?.planning?.suggestions?.agents ?? ['claude-opus', 'agy-gemini'],
    [config]
  )
  const allAgentIds = useMemo(() => Object.keys(config?.agents ?? {}), [config])

  const [slug, setSlug] = useState('')
  const [preset, setPreset] = useState<'plan-standard' | 'plan-deep'>(
    config?.preset === 'plan-deep' ? 'plan-deep' : 'plan-standard'
  )
  const [selectedAgents, setSelectedAgents] = useState<string[]>(defaultPlanners)
  const [briefContent, setBriefContent] = useState(
    '# Problem & Goal\n\nDescribe what we are building, key constraints, and acceptance criteria.\n'
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [preview, setPreview] = useState<BatchCostPreviewDto | null>(null)
  const [previewIsEstimate, setPreviewIsEstimate] = useState(true)
  const [confirmAck, setConfirmAck] = useState(false)

  const previewAbortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!open) return
    setSelectedAgents(defaultPlanners)
    setPreset(config?.preset === 'plan-deep' ? 'plan-deep' : 'plan-standard')
    setConfirmAck(false)
    setError(null)
  }, [open, config, defaultPlanners])

  // Instant client-side estimate shown while server preview loads or if preview fails
  const clientEstimate = useMemo(() => {
    const n = Math.max(1, selectedAgents.length)
    const clarifyRun = config?.planning?.clarify?.enabled ? 1 : 0
    const revPerPlan =
      preset === 'plan-deep'
        ? Math.max(1, n - 1)
        : typeof config?.planning?.crossReview?.reviewsPerSuggestion === 'number'
          ? config.planning.crossReview.reviewsPerSuggestion
          : 1
    const total = clarifyRun + n + n * revPerPlan
    const threshold = config?.safety?.confirmBatchAboveRuns ?? 10
    return {
      totalPlannedRuns: total,
      requiresConfirmation: total > threshold,
      confirmThreshold: threshold
    }
  }, [selectedAgents, preset, config])

  useEffect(() => {
    if (!open || !projectId || selectedAgents.length === 0) return
    setConfirmAck(false)

    const timer = setTimeout(() => {
      previewAbortRef.current?.abort()
      const ac = new AbortController()
      previewAbortRef.current = ac

      void previewBatchApi(
        {
          slug: slug.trim() || '_new',
          projectId,
          action: 'plan',
          preset,
          agents: selectedAgents,
          reviewsPerPlan: preset === 'plan-deep' ? 'all-peers' : 1
        },
        ac.signal
      )
        .then((res) => {
          if (ac.signal.aborted) return
          setPreview(res.preview)
          setPreviewIsEstimate(false)
        })
        .catch(() => {
          if (ac.signal.aborted) return
          setPreview(null)
          setPreviewIsEstimate(true)
        })
    }, 200)

    return () => {
      clearTimeout(timer)
      previewAbortRef.current?.abort()
    }
  }, [open, projectId, slug, preset, selectedAgents])

  const effectiveTotal = preview?.totalPlannedRuns ?? clientEstimate.totalPlannedRuns
  const needsConfirmation =
    preview?.requiresConfirmation ?? clientEstimate.requiresConfirmation
  const confirmThreshold =
    preview?.confirmThreshold ?? clientEstimate.confirmThreshold

  const toggleAgent = (id: string) => {
    setSelectedAgents((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    )
  }

  const handleSubmit = async (sendToPlanning: boolean) => {
    if (!slug.trim()) {
      setError('Enter a task slug (for example, 03-auth-refactor).')
      return
    }
    if (sendToPlanning && selectedAgents.length === 0) {
      setError('Select at least one planning agent.')
      return
    }
    if (sendToPlanning && needsConfirmation && !confirmAck) {
      setError(`Confirm launching ${effectiveTotal} agent runs before continuing.`)
      return
    }

    setBusy(true)
    setError(null)
    try {
      const created = await createTaskApi({
        projectId,
        slug: slug.trim(),
        preset,
        briefContent
      })
      if (sendToPlanning) {
        await triggerTaskAction({
          slug: created.slug,
          projectId,
          action: 'plan',
          payload: {
            agents: selectedAgents,
            reviewsPerPlan: preset === 'plan-deep' ? 'all-peers' : 1
          }
        })
        pushToast({
          title: 'Planning batch started',
          description: `Streaming ${effectiveTotal} planned run(s) for ${created.slug}.`,
          tone: 'info'
        })
      } else {
        pushToast({
          title: 'Draft task created',
          description: `Created tasks/${created.slug}/00-task-brief.md.`,
          tone: 'success'
        })
      }
      setSlug('')
      onOpenChange(false)
      onCreated(created.slug, sendToPlanning)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="New Planning Task"
      description="Create a task brief and optionally launch blind multi-agent planning with cross-reviews."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void handleSubmit(false)}
          >
            Create brief only
          </Button>
          <Button
            variant="primary"
            disabled={
              busy ||
              selectedAgents.length === 0 ||
              (needsConfirmation && !confirmAck)
            }
            onClick={() => void handleSubmit(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{busy ? 'Starting…' : 'Create & start planning'}</span>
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
              onChange={(e) => {
                const next = e.target.value as 'plan-standard' | 'plan-deep'
                setPreset(next)
                if (next === 'plan-deep' && allAgentIds.length >= 3) {
                  setSelectedAgents(allAgentIds.slice(0, 3))
                } else {
                  setSelectedAgents(defaultPlanners)
                }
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
          <div className="flex flex-wrap gap-2">
            {allAgentIds.map((id) => {
              const ag = config?.agents?.[id]
              const active = selectedAgents.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => toggleAgent(id)}
                  className={cn(
                    'inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-[13px] transition-colors cursor-pointer',
                    active
                      ? 'border-brand bg-accent-tint text-fg font-medium'
                      : 'border-hairline bg-canvas text-fg-secondary hover:bg-surface-subtle'
                  )}
                >
                  <span
                    className={cn('h-2 w-2 rounded-full', familyColorClass(ag?.family))}
                    aria-hidden="true"
                  />
                  <span>{id}</span>
                  <span className="text-xs text-fg-muted">
                    {ag?.provider}:{ag?.model}
                  </span>
                </button>
              )
            })}
          </div>
        </div>

        <div className="space-y-1.5">
          <label htmlFor="new-task-brief" className="block text-sm font-medium text-fg">
            Task brief (<code>00-task-brief.md</code>)
          </label>
          <textarea
            id="new-task-brief"
            rows={8}
            value={briefContent}
            onChange={(e) => setBriefContent(e.target.value)}
            className="w-full rounded-xl border border-hairline bg-canvas p-3.5 font-mono text-[13px] leading-relaxed text-fg focus:border-accent focus:outline-none"
          />
        </div>

        {/* Server-backed Batch Cost Preview */}
        <div className="rounded-xl border border-hairline bg-surface-subtle/60 p-3.5 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-fg">
              Planned batch:{' '}
              <span className="tabular-nums">{effectiveTotal} subscription CLI run(s)</span>
            </span>
            <span className="text-[11px] text-fg-muted">
              {previewIsEstimate ? 'client estimate' : 'server preview'}
            </span>
          </div>

          {preview && Object.keys(preview.byAgent).length > 0 && (
            <div className="flex flex-wrap gap-1.5 text-[11px] text-fg-secondary">
              {Object.entries(preview.byAgent).map(([agent, count]) => (
                <span
                  key={agent}
                  className="rounded-md border border-hairline bg-surface px-2 py-0.5 tabular-nums"
                >
                  {agent}: {count}
                </span>
              ))}
            </div>
          )}

          {needsConfirmation && (
            <div className="mt-2 rounded-lg border border-attention-border/40 bg-attention-bg p-3 text-xs text-attention-fg space-y-2">
              <div className="flex items-start gap-2 font-medium">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  This batch exceeds your safety confirmation threshold ({confirmThreshold} runs).
                </span>
              </div>
              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmAck}
                  onChange={(e) => setConfirmAck(e.target.checked)}
                />
                <span>I confirm launching {effectiveTotal} planned agent runs.</span>
              </label>
            </div>
          )}
        </div>
      </div>
    </Sheet>
  )
}
