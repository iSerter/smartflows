import { Info, Sparkles } from 'lucide-react'
import React, { useMemo, useRef, useState } from 'react'
import { createTaskApi, type WorkflowCatalogEntryWire } from '../../api'
import {
  buildCreateTaskRequest,
  buildStartPlanPayload,
  buildWorkflowSelectOptions,
  decodeWorkflowChoice,
  defaultSelectedWorkflowValue,
  findWorkflowEntry,
  formatWorkflowSummary,
  showsDiffersFromProjectHint,
  workflowAvailability
} from '../../model/workflowModel'
import { useTaskAction } from '../../state/actions'
import { queryClient, tasksQuery } from '../../state/queries'
import { Button, Sheet, pushToast } from '../../ui'
import { BatchPreviewBox, useActionPreview } from '../workbench/sheets/BatchPreviewBox'

const DEFAULT_BRIEF =
  '# Problem & Goal\n\nDescribe what we are building, key constraints, and acceptance criteria.\n'

export function NewTaskSheet({
  open,
  onOpenChange,
  projectId,
  config,
  workflows,
  onCreated
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  config: any
  workflows: WorkflowCatalogEntryWire[]
  onCreated: (slug: string, launched: boolean) => void
}) {
  const [slug, setSlug] = useState('')
  const [briefContent, setBriefContent] = useState(DEFAULT_BRIEF)
  const [selectedValue, setSelectedValue] = useState(defaultSelectedWorkflowValue)
  /** Set when the task exists but planning did not start, so that a retry does not create it again. */
  const [created, setCreated] = useState<{ slug: string; token: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const workingRef = useRef(false)
  const { run } = useTaskAction()

  const options = useMemo(() => buildWorkflowSelectOptions(workflows), [workflows])
  const defaultOptions = useMemo(() => options.filter((o) => o.group === 'default'), [options])
  const projectOptions = useMemo(() => options.filter((o) => o.group === 'workflows'), [options])
  const presetOptions = useMemo(() => options.filter((o) => o.group === 'presets'), [options])

  const selectedEntry = useMemo(
    () => findWorkflowEntry(workflows, selectedValue),
    [workflows, selectedValue]
  )
  const selectedChoice = decodeWorkflowChoice(selectedValue)
  const availability = useMemo(
    () => workflowAvailability(workflows, selectedValue),
    [workflows, selectedValue]
  )
  const selectedAvailable = availability.available
  const differsFromDefault = showsDiffersFromProjectHint(selectedEntry)
  const formattedSummary = useMemo(
    () => (selectedEntry?.summary ? formatWorkflowSummary(selectedEntry.summary) : null),
    [selectedEntry]
  )

  const preview = useActionPreview({
    enabled: open && selectedAvailable,
    projectId,
    slug: slug.trim(),
    action: 'plan',
    workflow: selectedChoice,
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  const finish = (taskSlug: string, launched: boolean) => {
    setSlug('')
    setSelectedValue(defaultSelectedWorkflowValue())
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
      setSelectedValue(defaultSelectedWorkflowValue())
    }
    onOpenChange(next)
  }

  const startPlanning = async (task: { slug: string; token: string }) => {
    const outcome = await run({
      projectId,
      slug: task.slug,
      action: 'plan',
      payload: buildStartPlanPayload(),
      token: task.token,
      failure: 'Could not start planning',
      onAccepted: () => {
        pushToast({
          title: 'Planning batch started',
          description:
            preview.totalRuns !== null
              ? `Streaming ${preview.totalRuns} planned run(s) for ${task.slug}.`
              : `Streaming agents for ${task.slug}.`,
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
    if ((!created || sendToPlanning) && !availability.available) {
      setError(availability.reason)
      return
    }
    workingRef.current = true
    setBusy(true)
    setError(null)
    try {
      let task = created
      if (!task) {
        const res = await createTaskApi(
          buildCreateTaskRequest({
            projectId,
            slug,
            selectedValue,
            briefContent
          })
        )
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
            disabled={busy || (!created && !selectedAvailable)}
            onClick={() => void handleSubmit(false)}
          >
            {created && !busy ? 'Open the task' : 'Create brief only'}
          </Button>
          <Button
            variant="primary"
            disabled={busy || !selectedAvailable || preview.needsConfirmation}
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
            <label htmlFor="new-task-workflow" className="block text-sm font-medium text-fg">
              Workflow
            </label>
            <select
              id="new-task-workflow"
              value={selectedValue}
              disabled={created !== null}
              onChange={(e) => setSelectedValue(e.target.value)}
              className="h-10 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-fg focus:border-accent focus:outline-none"
            >
              {defaultOptions.length === 0 && (
                <option value="">Project default</option>
              )}
              {defaultOptions.map((opt) => (
                <option key={`default:${opt.value}`} value={opt.value} disabled={opt.disabled}>
                  {opt.label}
                </option>
              ))}
              {projectOptions.length > 0 && (
                <optgroup label="Project workflows">
                  {projectOptions.map((opt) => (
                    <option key={`wf:${opt.value}`} value={opt.value} disabled={opt.disabled}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {presetOptions.length > 0 && (
                <optgroup label="Built-in presets">
                  {presetOptions.map((opt) => (
                    <option key={`preset:${opt.value}`} value={opt.value} disabled={opt.disabled}>
                      {opt.label}
                    </option>
                  ))}
                </optgroup>
              )}
              {/* Keeps the picked name on screen after it has left the catalog. */}
              {!selectedEntry && selectedChoice !== null && (
                <option value={selectedValue} disabled>
                  {selectedChoice}
                </option>
              )}
            </select>
          </div>
        </div>

        {/* Read-only workflow summary from the catalog */}
        {(selectedEntry || !availability.available) && (
          <div className="rounded-xl border border-hairline bg-surface-subtle/40 p-3.5 text-xs space-y-2">
            {selectedEntry?.description && (
              <p className="text-fg-secondary">{selectedEntry.description}</p>
            )}

            {!availability.available && (
              <p className="text-danger-fg">Unavailable: {availability.reason}</p>
            )}

            {selectedEntry && differsFromDefault && (
              <div className="flex items-start gap-2 rounded-lg border border-info-border/40 bg-info-bg/50 px-2.5 py-2 text-info-fg">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                <span>
                  Naming &ldquo;{selectedEntry.name}&rdquo; ignores top-level project process
                  overrides and differs from &ldquo;Project default ({selectedEntry.name})&rdquo;.
                </span>
              </div>
            )}

            {formattedSummary && (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-3">
                <div>
                  <dt className="text-fg-muted">Clarify</dt>
                  <dd className="font-medium text-fg">{formattedSummary.clarify}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Planners</dt>
                  <dd className="font-medium text-fg">{formattedSummary.planners}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Cross-reviews</dt>
                  <dd className="font-medium text-fg">{formattedSummary.reviewsPerProposal}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Master passes</dt>
                  <dd className="font-medium text-fg">{formattedSummary.masterReviewPasses}</dd>
                </div>
                <div>
                  <dt className="text-fg-muted">Builds</dt>
                  <dd className="font-medium text-fg">{formattedSummary.builds}</dd>
                </div>
                {formattedSummary.codeReviewPasses !== null && (
                  <div>
                    <dt className="text-fg-muted">Build passes</dt>
                    <dd className="font-medium text-fg">
                      Code: {formattedSummary.codeReviewPasses} · Integration:{' '}
                      {formattedSummary.integrationReviewPasses}
                    </dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        )}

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
