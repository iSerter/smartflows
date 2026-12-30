import { AlertTriangle } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import {
  BACKEND_NAMES,
  builderLine,
  checkTimeLabel,
  configuredBuilderLabel
} from '../../../model/buildActivity'
import { Button, Sheet } from '../../../ui'
import { AgentOptions } from './AgentPicker'
import { useBatchPreview } from './BatchPreviewBox'

/** What to build. Empty for everything that remains. */
export interface ImplementScope {
  wave?: number
  subtaskId?: string
  fresh?: boolean
  /** Fix or reject the open findings of a finished build. */
  cleanup?: boolean
}

function title({ subtaskId, wave, fresh, cleanup }: ImplementScope): string {
  if (cleanup) return 'Clean up the open findings'
  if (subtaskId) return fresh ? `Rebuild ${subtaskId} from the current branch` : `Build ${subtaskId}`
  return wave === undefined ? 'Build the remaining subtasks' : `Build wave ${wave}`
}

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap justify-between gap-2">
      <dt className="font-medium text-fg">{label}</dt>
      <dd className="min-w-0 text-right text-fg-secondary">{children}</dd>
    </div>
  )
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
  /** `allowLocal`: the user has just agreed to build this task on this machine. */
  onLaunch: (payload: Record<string, unknown>, allowLocal: boolean) => Promise<void>
}) {
  const [builder, setBuilder] = useState('')
  const [note, setNote] = useState('')
  /** What the user has agreed to. Another builder or notice needs a new confirmation. */
  const [confirmedFor, setConfirmedFor] = useState<string | null>(null)

  const open = scope !== null
  const { wave, subtaskId, fresh, cleanup } = scope ?? {}

  useEffect(() => {
    if (!open) return
    setBuilder('')
    setNote('')
    setConfirmedFor(null)
  }, [open, slug, wave, subtaskId, fresh, cleanup])

  const { preview, error: previewError } = useBatchPreview(open, projectId, {
    slug,
    action: 'implement',
    wave,
    subtaskId,
    ...(cleanup ? { cleanup: true } : {}),
    ...(builder ? { builder } : {})
  })

  const agents: Record<string, { provider?: string; model?: string }> = detail.config?.agents ?? {}
  const backend: string = detail.config?.implementation?.sandbox?.backend ?? 'local'
  const consent = preview?.localConsent
  const defaultBuilder: string | undefined = detail.config?.implementation?.builder?.agent
  // The preview of a chosen builder no longer says what is configured, so keep the last one.
  const [configured, setConfigured] = useState<string | null>(null)
  useEffect(() => setConfigured(null), [open, slug, wave, subtaskId, cleanup])
  useEffect(() => {
    if (preview && !builder) {
      setConfigured(configuredBuilderLabel(preview.builders, defaultBuilder))
    }
  }, [preview, builder, defaultBuilder])
  const place = preview?.place
  const offer = JSON.stringify([builder, consent?.text ?? null])
  const confirmed = confirmedFor === offer
  const least = preview?.minRuns ?? preview?.totalPlannedRuns
  const most = preview?.maxRuns ?? preview?.totalPlannedRuns

  return (
    <Sheet
      open={open}
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={scope ? title(scope) : ''}
      description="Agents work in a separate copy of the repository. Work lands on a separate branch after checks and review, and SmartFlows never merges it."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="primary"
            disabled={busy || !confirmed || !preview || consent?.recordable === false}
            onClick={() =>
              void onLaunch(
                {
                ...(wave === undefined ? {} : { wave }),
                ...(subtaskId ? { subtaskId } : {}),
                ...(fresh ? { fresh: true } : {}),
                ...(cleanup ? { cleanup: true } : {}),
                ...(builder ? { builder } : {}),
                ...(note.trim() ? { note: note.trim() } : {})
                },
                consent !== undefined
              )
            }
          >
            {busy ? 'Starting…' : fresh ? 'Discard and rebuild' : 'Start build'}
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-xs">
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
          <Fact label="Builds on">
            {BACKEND_NAMES[place?.backend ?? backend] ?? place?.backend ?? backend}
          </Fact>
          {place && (
            <>
              <Fact label="Branch">
                <code className="break-all">{place.branch}</code>
              </Fact>
              <Fact label="Folder of the copies">
                <code className="break-all">{place.workDir}</code>
              </Fact>
            </>
          )}
          {preview?.cleanupFindingCount !== undefined && (
            <Fact label="Open findings">{preview.cleanupFindingCount}</Fact>
          )}
          {preview?.builders && preview.builders.length > 0 && (
            <Fact label="Builders">
              <ul className="space-y-0.5 break-words">
                {preview.builders.map((b) => (
                  <li key={b.scopeId}>{builderLine(b)}</li>
                ))}
              </ul>
            </Fact>
          )}
          {preview?.longestChain && preview.longestChain.length > 0 && (
            <Fact label="Longest chain">{preview.longestChain.join(' → ')}</Fact>
          )}
          {preview?.checkDuration && (
            <Fact label="Measured check time (one run, not a build estimate)">
              {checkTimeLabel(preview.checkDuration)}
            </Fact>
          )}
        </dl>

        {consent && (
          <div
            role="note"
            className="flex items-start gap-2 rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-2">
              {consent.text.split('\n\n').map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </div>
        )}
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
            <option value="">
              {configured ?? configuredBuilderLabel(undefined, defaultBuilder)}
            </option>
            <AgentOptions agents={agents} selected={builder} />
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
            onChange={(e) => setConfirmedFor(e.target.checked ? offer : null)}
          />
          <span>
            {consent && 'I have read the notice, and this task may be built on this machine. '}
            {`I want to use my subscriptions for ${most === undefined ? 'these runs' : `up to ${most} run(s)`}.`}
          </span>
        </label>
      </div>
    </Sheet>
  )
}
