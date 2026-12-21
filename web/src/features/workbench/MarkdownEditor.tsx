import {
  AlertTriangle,
  CheckCircle2,
  Columns2,
  Edit3,
  Save,
  XCircle
} from 'lucide-react'
import React, { useEffect, useMemo, useState } from 'react'
import {
  REQUIRED_PLAN_HEADINGS,
  validateRequiredPlanHeadings
} from '../../lib/headingAnchors'
import { shortSha } from '../../lib/format'
import type { EditorSessionState } from '../../model/editorSession'
import { Button, CopyButton, ModalDialog, SegmentedControl } from '../../ui'
import { DiffView } from './DiffView'
import { MarkdownReader } from './MarkdownReader'

export function MarkdownEditor({
  title,
  session,
  onChangeDraft,
  onSave,
  onCancel,
  onRebase,
  onReloadDisk
}: {
  title: string
  session: EditorSessionState
  onChangeDraft: (content: string) => void
  onSave: () => Promise<void>
  onCancel: () => void
  onRebase: () => void
  onReloadDisk: () => void
}) {
  const [paneMode, setPaneMode] = useState<'write' | 'split'>('write')
  const [driftDiffOpen, setDriftDiffOpen] = useState(false)

  const isDirty = session.status === 'dirty' || session.status === 'conflict'
  const isSaving = session.status === 'saving'

  // Live 7 required headings checklist when editing Master Plan
  const headingValidation = useMemo(() => {
    if (session.kind !== 'master') return null
    return validateRequiredPlanHeadings(session.draftContent)
  }, [session.kind, session.draftContent])

  const stats = useMemo(() => {
    const text = session.draftContent
    const lines = text.length === 0 ? 0 : text.split('\n').length
    const words = text.trim() ? text.trim().split(/\s+/).length : 0
    return { lines, words }
  }, [session.draftContent])

  // Cmd/Ctrl + S shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (!isSaving) void onSave()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [isSaving, onSave])

  // Browser unload guard while dirty
  useEffect(() => {
    if (!isDirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isDirty])

  const missingSet = new Set(headingValidation?.missingHeadings ?? [])

  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface">
      {/* Editor Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-hairline bg-surface-subtle/60 px-4 py-2.5">
        <div className="flex flex-wrap items-center gap-2.5 text-xs">
          <span className="font-semibold text-fg">{title}</span>
          <span className="rounded-md border border-hairline bg-surface px-2 py-0.5 font-mono text-[10px] text-fg-muted">
            base {shortSha(session.baseSha256)}
          </span>
          {isDirty && (
            <span className="rounded-full bg-attention-bg px-2 py-0.5 text-[11px] font-medium text-attention-fg">
              Unsaved draft
            </span>
          )}
          <span className="text-fg-muted tabular-nums">
            {stats.lines} lines · {stats.words} words
          </span>
        </div>

        <div className="flex items-center gap-2">
          <SegmentedControl<'write' | 'split'>
            value={paneMode}
            onValueChange={setPaneMode}
            layoutId="sf-editor-pane"
            size="xs"
            ariaLabel="Editor view"
            options={[
              {
                value: 'write',
                label: (
                  <>
                    <Edit3 className="h-3 w-3" />
                    <span>Write</span>
                  </>
                )
              },
              {
                value: 'split',
                label: (
                  <>
                    <Columns2 className="h-3 w-3" />
                    <span>Split preview</span>
                  </>
                )
              }
            ]}
          />
          <Button variant="ghost" size="xs" onClick={onCancel} disabled={isSaving}>
            Cancel
          </Button>
          <Button
            variant="primary"
            size="xs"
            disabled={isSaving}
            onClick={() => void onSave()}
          >
            <Save className="h-3.5 w-3.5" />
            <span>{isSaving ? 'Saving…' : 'Save (⌘S)'}</span>
          </Button>
        </div>
      </div>

      {/* Live 7 Required Headings Bar (Master Plan only) */}
      {headingValidation && (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-hairline bg-canvas/70 px-4 py-2 text-[11px]">
          <span className="mr-1 font-medium text-fg-muted">Required sections:</span>
          {REQUIRED_PLAN_HEADINGS.map((h) => {
            const missing = missingSet.has(h)
            return (
              <span
                key={h}
                className={
                  missing
                    ? 'inline-flex items-center gap-1 rounded-md border border-danger-border/35 bg-danger-bg px-1.5 py-0.5 text-danger-fg'
                    : 'inline-flex items-center gap-1 rounded-md border border-success-border/30 bg-success-bg/70 px-1.5 py-0.5 text-success-fg'
                }
              >
                {missing ? (
                  <XCircle className="h-3 w-3" />
                ) : (
                  <CheckCircle2 className="h-3 w-3" />
                )}
                <span>{h}</span>
              </span>
            )
          })}
        </div>
      )}

      {/* Non-blocking Drift Banner */}
      {session.drifted && session.status !== 'conflict' && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-attention-border/40 bg-attention-bg px-4 py-2 text-xs text-attention-fg">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>
              This file changed on disk since you started editing (now{' '}
              <code>{shortSha(session.latestDiskSha256)}</code>). Saving will check for conflicts instead of overwriting.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="secondary" size="xs" onClick={() => setDriftDiffOpen(true)}>
              View diff (mine vs disk)
            </Button>
          </div>
        </div>
      )}

      {session.errorMessage && session.status !== 'conflict' && (
        <div className="border-b border-danger-border/40 bg-danger-bg px-4 py-2 text-xs text-danger-fg">
          {session.errorMessage}
        </div>
      )}

      {/* Editor Body */}
      <div
        className={
          paneMode === 'split'
            ? 'grid flex-1 min-h-0 lg:grid-cols-2 divide-x divide-hairline'
            : 'flex flex-1 min-h-0 flex-col'
        }
      >
        <textarea
          value={session.draftContent}
          onChange={(e) => onChangeDraft(e.target.value)}
          aria-label={`Markdown editor for ${title}`}
          spellCheck={false}
          className="h-full w-full flex-1 resize-none bg-canvas p-6 font-mono text-sm leading-relaxed text-fg focus:outline-none"
        />
        {paneMode === 'split' && (
          <div className="h-full min-h-0 overflow-hidden bg-surface">
            <MarkdownReader markdown={session.draftContent} />
          </div>
        )}
      </div>

      {/* Drift Diff Modal */}
      <ModalDialog
        open={driftDiffOpen}
        onOpenChange={setDriftDiffOpen}
        size="lg"
        title="Disk changes since you started editing"
        description="Left is the latest version on disk; right is your current draft."
        footer={
          <>
            <CopyButton value={session.draftContent} label="Copy my draft" />
            <Button variant="ghost" onClick={() => setDriftDiffOpen(false)}>
              Keep editing
            </Button>
            <Button
              variant="secondary"
              onClick={() => {
                setDriftDiffOpen(false)
                onReloadDisk()
              }}
            >
              Reload disk version
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setDriftDiffOpen(false)
                onRebase()
              }}
            >
              Keep my draft &amp; rebase base
            </Button>
          </>
        }
      >
        <DiffView
          leftTitle={`On disk (${shortSha(session.latestDiskSha256)})`}
          leftText={session.latestDiskContent ?? session.baseContent}
          rightTitle="My draft"
          rightText={session.draftContent}
          layout="unified"
          maxHeightClass="max-h-[55vh]"
        />
      </ModalDialog>

      {/* 409 CAS Conflict Sheet */}
      <ModalDialog
        open={session.status === 'conflict'}
        onOpenChange={() => {}}
        preventDismiss
        size="lg"
        title="Save blocked — file changed on disk (409 CAS)"
        description="Your draft is preserved untouched. Review the diff against the latest on-disk file and choose how to proceed."
        footer={
          <>
            <CopyButton value={session.draftContent} label="Copy my draft" />
            <Button variant="secondary" onClick={onReloadDisk}>
              Reload disk version
            </Button>
            <Button variant="primary" onClick={onRebase}>
              Keep editing and rebase
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {session.errorMessage && (
            <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
              {session.errorMessage}
            </div>
          )}
          <DiffView
            leftTitle={`Latest on disk (${shortSha(session.conflictSha256 ?? session.latestDiskSha256)})`}
            leftText={session.latestDiskContent ?? session.baseContent}
            rightTitle="My preserved draft"
            rightText={session.draftContent}
            layout="unified"
            maxHeightClass="max-h-[50vh]"
          />
        </div>
      </ModalDialog>
    </div>
  )
}
