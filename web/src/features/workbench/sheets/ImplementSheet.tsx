import { AlertTriangle } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import { previewBatchApi, type BatchCostPreviewDto, type FullTaskDetail } from '../../../api'
import { Button, Sheet } from '../../../ui'

/** What to build. Empty for everything that remains. */
export interface ImplementScope {
  wave?: number
  subtaskId?: string
  fresh?: boolean
}

const BACKEND_NAMES: Record<string, string> = {
  auto: 'Chosen automatically (Tart or Docker)',
  docker: 'Docker container',
  tart: 'Tart virtual machine',
  'unsafe-local': 'None, commands run directly on this machine'
}

function title({ subtaskId, wave, fresh }: ImplementScope): string {
  if (subtaskId) return fresh ? `Rebuild ${subtaskId} from the current branch` : `Build ${subtaskId}`
  return wave === undefined ? 'Build the remaining subtasks' : `Build wave ${wave}`
}

export function ImplementSheet({
  scope,
  onClose,
  slug,
  projectId,
  detail,
  busy,
  onLaunch
}: {
  scope: ImplementScope | null
  onClose: () => void
  slug: string
  projectId: string
  detail: FullTaskDetail
  busy: boolean
  onLaunch: (payload: Record<string, unknown>) => Promise<void>
}) {
  const [builder, setBuilder] = useState('')
  const [note, setNote] = useState('')
  const [confirmed, setConfirmed] = useState(false)
  const [preview, setPreview] = useState<BatchCostPreviewDto | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)

  const open = scope !== null
  const { wave, subtaskId, fresh } = scope ?? {}

  useEffect(() => {
    if (!open) return
    setBuilder('')
    setNote('')
    setConfirmed(false)
  }, [open, slug, wave, subtaskId, fresh])

  useEffect(() => {
    if (!open) return
    const ac = new AbortController()
    setPreview(null)
    setPreviewError(null)
    previewBatchApi(
      { slug, projectId, action: 'implement', wave, subtaskId, ...(builder ? { builder } : {}) },
      ac.signal
    ).then(
      (res) => !ac.signal.aborted && setPreview(res.preview),
      (err) => !ac.signal.aborted && setPreviewError(err?.message ?? String(err))
    )
    return () => ac.abort()
  }, [open, slug, projectId, wave, subtaskId, builder])

  const agents: Record<string, { provider?: string; model?: string }> = detail.config?.agents ?? {}
  const backend: string = detail.config?.implementation?.sandbox?.backend ?? 'auto'
  const unsafe = backend === 'unsafe-local'
  const least = preview?.minRuns ?? preview?.totalPlannedRuns
  const most = preview?.maxRuns ?? preview?.totalPlannedRuns

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={scope ? title(scope) : ''}
      description="Agents build in a sandbox. Work lands on a separate branch after checks and review, and SmartFlows never merges it."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={unsafe ? 'danger' : 'primary'}
            disabled={busy || !confirmed || !preview}
            onClick={() =>
              void onLaunch({
                ...(wave === undefined ? {} : { wave }),
                ...(subtaskId ? { subtaskId } : {}),
                ...(fresh ? { fresh: true } : {}),
                // The engine wants this choice for each run, on top of the setting.
                ...(unsafe ? { sandbox: backend } : {}),
                ...(builder ? { builder } : {}),
                ...(note.trim() ? { note: note.trim() } : {})
              })
            }
          >
            {busy ? 'Starting…' : fresh ? 'Discard and rebuild' : 'Start build'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
        {unsafe && (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-danger-border/45 bg-danger-bg p-3 text-danger-fg"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <strong>No sandbox.</strong> The <code>unsafe-local</code> backend lets builders and the
              code they write read and change anything your user account can.
            </span>
          </div>
        )}
        {fresh && (
          <p className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg">
            The unfinished work on {subtaskId} is set aside and the subtask is built again from the current
            branch. Landed work is not affected.
          </p>
        )}

        <dl className="space-y-2 rounded-xl border border-hairline bg-surface-subtle/60 p-3.5">
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="font-medium text-fg">Agent runs</dt>
            <dd className="tabular-nums text-fg-secondary" aria-live="polite">
              {preview
                ? least === most
                  ? `${least}`
                  : `${least} at least, ${most} in the worst case`
                : previewError
                  ? 'Unknown'
                  : 'Counting…'}
            </dd>
          </div>
          <div className="flex flex-wrap justify-between gap-2">
            <dt className="font-medium text-fg">Sandbox</dt>
            <dd className="text-fg-secondary">{BACKEND_NAMES[backend] ?? backend}</dd>
          </div>
        </dl>

        {previewError && (
          <p role="alert" className="text-danger-fg">
            The build cannot be prepared: {previewError}
          </p>
        )}
        {preview && preview.notes.length > 0 && (
          <ul className="list-disc space-y-1 pl-4 text-fg-secondary">
            {preview.notes.map((n) => (
              <li key={n} className="break-words">
                {n}
              </li>
            ))}
          </ul>
        )}

        <div className="space-y-1.5">
          <label htmlFor="implement-builder" className="block font-medium text-fg">
            Builder
          </label>
          <select
            id="implement-builder"
            value={builder}
            onChange={(e) => setBuilder(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-fg focus:border-accent focus:outline-none"
          >
            <option value="">As configured</option>
            {Object.entries(agents).map(([id, a]) => (
              <option key={id} value={id}>
                {id} ({a.provider}:{a.model})
              </option>
            ))}
          </select>
        </div>

        {subtaskId && (
          <div className="space-y-1.5">
            <label htmlFor="implement-note" className="block font-medium text-fg">
              Note for the builder (optional)
            </label>
            <textarea
              id="implement-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className="w-full rounded-xl border border-hairline bg-canvas p-2.5 text-fg focus:border-accent focus:outline-none"
            />
          </div>
        )}

        <label className="flex cursor-pointer items-start gap-2 text-fg">
          <input
            type="checkbox"
            className="mt-0.5"
            checked={confirmed}
            onChange={(e) => setConfirmed(e.target.checked)}
          />
          <span>
            {unsafe
              ? 'I accept that agents and their code run on this machine without a sandbox.'
              : `I want to use my subscriptions for ${most === undefined ? 'these runs' : `up to ${most} run(s)`}.`}
          </span>
        </label>
      </div>
    </Sheet>
  )
}
