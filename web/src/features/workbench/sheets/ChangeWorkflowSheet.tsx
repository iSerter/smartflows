import { AlertTriangle, ArrowRight, CheckCircle2, Info, RefreshCw } from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import {
  previewTaskWorkflowApi,
  setTaskWorkflowApi,
  type ApiError,
  type FullTaskDetail,
  type WorkflowCatalogEntryWire,
  type WorkflowChangePreviewWire
} from '../../../api'
import { getBadgePresentation } from '../../../model/taskPresentation'
import {
  FOLLOW_PROJECT_VALUE,
  buildWorkflowSelectOptions,
  decodeWorkflowChoice,
  encodeWorkflowChoice,
  findWorkflowEntry
} from '../../../model/workflowModel'
import { useTaskAction } from '../../../state/actions'
import { Button, Sheet, StatusPill, pushToast } from '../../../ui'

function initialSelectedValue(
  detail: FullTaskDetail,
  workflows: readonly WorkflowCatalogEntryWire[]
): string {
  if (detail.state.workflowIssue) {
    const projectDefault = workflows.find((w) => w.kind === 'project-default' && w.available)
    if (projectDefault) return FOLLOW_PROJECT_VALUE
    const firstAvailable = workflows.find((w) => w.available)
    return firstAvailable ? encodeWorkflowChoice(firstAvailable.choice) : FOLLOW_PROJECT_VALUE
  }
  return encodeWorkflowChoice(detail.workflow?.choice ?? null)
}

export function ChangeWorkflowSheet({
  open,
  onOpenChange,
  projectId,
  slug,
  detail,
  workflows
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectId: string
  slug: string
  detail: FullTaskDetail
  workflows: WorkflowCatalogEntryWire[]
}) {
  const [selectedValue, setSelectedValue] = useState<string>(() =>
    initialSelectedValue(detail, workflows)
  )
  const [preview, setPreview] = useState<WorkflowChangePreviewWire | null>(null)
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [staleNotice, setStaleNotice] = useState(false)
  const [previewNonce, setPreviewNonce] = useState(0)

  const { run, isBusy } = useTaskAction()
  const busy = isBusy(projectId, slug)

  // Reset selection when opening the sheet
  useEffect(() => {
    if (!open) return
    setSelectedValue(initialSelectedValue(detail, workflows))
    setPreview(null)
    setPreviewError(null)
    setStaleNotice(false)
  }, [open, slug])

  const options = useMemo(() => buildWorkflowSelectOptions(workflows), [workflows])
  const defaultOptions = useMemo(() => options.filter((o) => o.group === 'default'), [options])
  const projectOptions = useMemo(() => options.filter((o) => o.group === 'workflows'), [options])
  const presetOptions = useMemo(() => options.filter((o) => o.group === 'presets'), [options])

  const selectedChoice = decodeWorkflowChoice(selectedValue)
  const selectedEntry = useMemo(
    () => findWorkflowEntry(workflows, selectedValue),
    [workflows, selectedValue]
  )
  const selectedAvailable = selectedEntry ? selectedEntry.available : true

  const currentChoice = detail.workflow?.choice ?? null
  const isUnchanged = !detail.state.workflowIssue && selectedChoice === currentChoice

  // Fetch server preview whenever the selection changes or after a stale token
  useEffect(() => {
    if (!open || !selectedAvailable) {
      setPreview(null)
      setLoadingPreview(false)
      return
    }
    const controller = new AbortController()
    setLoadingPreview(true)
    setPreviewError(null)

    previewTaskWorkflowApi(
      { slug, projectId, workflow: selectedChoice },
      controller.signal
    )
      .then((res) => {
        if (controller.signal.aborted) return
        setPreview(res.preview)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setPreview(null)
        setPreviewError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingPreview(false)
      })

    return () => controller.abort()
  }, [open, projectId, slug, selectedChoice, selectedAvailable, previewNonce])

  const handleConfirm = async () => {
    if (!preview || busy || isUnchanged || !selectedAvailable) return
    let wasStale = false
    const outcome = await run({
      projectId,
      slug,
      action: 'set-workflow',
      token: detail.activity.token,
      failure: 'Could not change workflow',
      send: async (expectedActivity) => {
        try {
          return await setTaskWorkflowApi({
            slug,
            projectId,
            workflow: selectedChoice,
            token: preview.token,
            expectedActivity
          })
        } catch (err) {
          const apiErr = err as ApiError
          if (
            apiErr?.code === 'WORKFLOW_CHANGE_STALE_TOKEN' ||
            apiErr?.code === 'STALE_ACTIVITY'
          ) {
            wasStale = true
          }
          throw err
        }
      },
      onAccepted: () => {
        pushToast({
          title: 'Workflow updated',
          description:
            selectedChoice === null
              ? `${slug} now follows the project default (${preview.to.name}).`
              : `${slug} now uses workflow '${preview.to.name}'.`,
          tone: 'success'
        })
        onOpenChange(false)
      }
    })
    if (outcome === 'failed' && wasStale) {
      setStaleNotice(true)
      setPreview(null)
      setPreviewNonce((n) => n + 1)
    }
  }

  const fromBadge = preview ? getBadgePresentation(preview.from.badge) : null
  const toBadge = preview ? getBadgePresentation(preview.to.badge) : null

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title={`Change workflow for ${slug}`}
      description="Preview the effects of switching this task's workflow. All existing artifacts are kept."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={preview?.approvalWithdrawn ? 'danger' : 'primary'}
            disabled={busy || loadingPreview || !preview || isUnchanged || !selectedAvailable}
            onClick={() => void handleConfirm()}
          >
            <span>
              {busy
                ? 'Changing…'
                : staleNotice
                  ? 'Confirm updated change'
                  : 'Change workflow'}
            </span>
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {staleNotice && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-xl border border-attention-border/40 bg-attention-bg px-3.5 py-2.5 text-xs text-attention-fg"
          >
            <RefreshCw className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              The task changed while you were reviewing the preview. The updated effects are shown
              below — review them and confirm again.
            </span>
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="change-task-workflow" className="block text-sm font-medium text-fg">
            Workflow
          </label>
          <select
            id="change-task-workflow"
            value={selectedValue}
            disabled={busy}
            onChange={(e) => {
              setStaleNotice(false)
              setSelectedValue(e.target.value)
            }}
            className="h-10 w-full rounded-xl border border-hairline bg-canvas px-3.5 text-sm text-fg focus:border-accent focus:outline-none"
          >
            {defaultOptions.length === 0 && <option value="">Project default</option>}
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
          </select>
          {selectedEntry?.description && (
            <p className="text-xs text-fg-secondary">{selectedEntry.description}</p>
          )}
          {selectedEntry && !selectedEntry.available && (
            <p className="text-xs text-danger-fg">
              Unavailable: {selectedEntry.unavailableReason ?? 'Cannot resolve this workflow.'}
            </p>
          )}
        </div>

        {/* Server preview effects */}
        {loadingPreview && (
          <div className="rounded-xl border border-hairline bg-surface-subtle/50 px-4 py-3 text-xs text-fg-muted">
            Loading workflow change preview…
          </div>
        )}

        {previewError && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
            {previewError}
          </div>
        )}

        {preview && !loadingPreview && (
          <div className="space-y-4">
            {/* Before -> After summary */}
            <div className="rounded-xl border border-hairline bg-surface p-4 text-xs space-y-3">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                Preview of effects
              </div>

              <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-fg">
                <span>
                  {preview.from.choice === null
                    ? `Project default (${preview.from.name})`
                    : preview.from.name}
                </span>
                <ArrowRight className="h-4 w-4 text-fg-muted" />
                <span>
                  {preview.to.choice === null
                    ? `Project default (${preview.to.name})`
                    : preview.to.name}
                </span>
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-lg border border-hairline bg-canvas p-2.5 space-y-1">
                  <div className="text-[11px] text-fg-muted">Before</div>
                  {fromBadge && <StatusPill label={fromBadge.label} tone={fromBadge.tone} />}
                  <div className="text-[11px] text-fg-secondary">
                    Split: {preview.from.canSplit ? 'allowed' : 'no'} · Build:{' '}
                    {preview.from.canImplement ? 'ready' : 'off / not ready'}
                  </div>
                </div>
                <div className="rounded-lg border border-hairline bg-canvas p-2.5 space-y-1">
                  <div className="text-[11px] text-fg-muted">After</div>
                  {toBadge && <StatusPill label={toBadge.label} tone={toBadge.tone} />}
                  <div className="text-[11px] text-fg-secondary">
                    Split: {preview.to.canSplit ? 'allowed' : 'no'} · Build:{' '}
                    {preview.to.canImplement ? 'ready' : 'off / not ready'}
                  </div>
                </div>
              </div>
            </div>

            {preview.approvalWithdrawn && (
              <div className="flex items-start gap-2 rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Existing approval will be withdrawn because the new workflow introduces
                  unverified review passes. All artifacts stay on disk.
                </span>
              </div>
            )}

            {/* Pass diffs */}
            {(preview.passesBecomingOpen.length > 0 ||
              preview.passesStayingVerified.length > 0 ||
              preview.passesDisappearing.length > 0) && (
              <div className="rounded-xl border border-hairline bg-surface p-4 text-xs space-y-2.5">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
                  Master review passes
                </div>

                {preview.passesBecomingOpen.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-medium text-attention-fg">Becoming open</div>
                    <div className="flex flex-wrap gap-1.5">
                      {preview.passesBecomingOpen.map((p) => (
                        <StatusPill
                          key={`open:${p.id}:${p.rubric}`}
                          label={`${p.id} (${p.rubric})`}
                          tone="attention"
                        />
                      ))}
                    </div>
                  </div>
                )}

                {preview.passesStayingVerified.length > 0 && (
                  <div className="space-y-1">
                    <div className="flex items-center gap-1 font-medium text-success-fg">
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Staying verified</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {preview.passesStayingVerified.map((p) => (
                        <StatusPill
                          key={`kept:${p.id}:${p.rubric}`}
                          label={`${p.id} (${p.rubric})`}
                          tone="success"
                        />
                      ))}
                    </div>
                  </div>
                )}

                {preview.passesDisappearing.length > 0 && (
                  <div className="space-y-1">
                    <div className="font-medium text-fg-muted">No longer required</div>
                    <div className="flex flex-wrap gap-1.5">
                      {preview.passesDisappearing.map((p) => (
                        <StatusPill
                          key={`drop:${p.id}:${p.rubric}`}
                          label={`${p.id} (${p.rubric})`}
                          tone="neutral"
                        />
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {preview.notes.length > 0 && (
              <div className="rounded-xl border border-hairline bg-surface-subtle/50 p-3.5 text-xs space-y-1.5">
                <div className="flex items-center gap-1.5 font-medium text-fg">
                  <Info className="h-3.5 w-3.5 text-fg-muted" />
                  <span>Notes</span>
                </div>
                <ul className="list-disc pl-4 space-y-1 text-fg-secondary">
                  {preview.notes.map((note, idx) => (
                    <li key={idx}>{note}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </Sheet>
  )
}
