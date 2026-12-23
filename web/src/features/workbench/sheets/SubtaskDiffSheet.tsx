import React, { useEffect, useMemo, useRef, useState } from 'react'
import { fetchImplementationDiff, type ImplementationDiffDto } from '../../../api'
import type { DiffLayoutMode } from '../../../lib/router'
import { parsePatch, type PatchFile } from '../../../model/patchModel'
import { Sheet, StatusPill } from '../../../ui'
import { DiffView } from '../DiffView'

const OPEN_AT_FIRST = 4

export interface DiffTarget {
  subtaskId: string
  /** File to open and scroll to. */
  file?: string
  /** `file:line`, as the finding names it. */
  label?: string
}

function FileDiff({ file, startOpen, focused }: { file: PatchFile; startOpen: boolean; focused: boolean }) {
  const [open, setOpen] = useState(startOpen)
  const [layout, setLayout] = useState<DiffLayoutMode>('unified')
  const ref = useRef<HTMLDetailsElement>(null)
  useEffect(() => {
    if (focused) ref.current?.scrollIntoView({ block: 'start' })
  }, [focused])

  return (
    <details ref={ref} open={open} onToggle={(e) => setOpen(e.currentTarget.open)} className="space-y-2">
      <summary className="cursor-pointer rounded-lg px-1 py-1 text-xs font-medium text-fg">
        <span className="break-all font-mono">{file.path}</span>{' '}
        <span className="text-fg-muted">
          {file.previousPath ? `renamed from ${file.previousPath}` : file.change}
        </span>
      </summary>
      {open &&
        (file.withoutLines ? (
          <p className="px-1 text-xs text-fg-muted">No text to compare in this file.</p>
        ) : (
          <DiffView
            leftTitle="Before"
            leftText={file.oldText}
            rightTitle="After"
            rightText={file.newText}
            layout={layout}
            onLayoutChange={setLayout}
          />
        ))}
    </details>
  )
}

export function SubtaskDiffSheet({
  target,
  onClose,
  slug,
  projectId
}: {
  target: DiffTarget | null
  onClose: () => void
  slug: string
  projectId: string
}) {
  const [result, setResult] = useState<ImplementationDiffDto | null>(null)
  const [error, setError] = useState<string | null>(null)
  const subtaskId = target?.subtaskId

  useEffect(() => {
    setResult(null)
    setError(null)
    if (!subtaskId) return
    const ac = new AbortController()
    fetchImplementationDiff(slug, subtaskId, projectId, ac.signal).then(
      (res) => !ac.signal.aborted && setResult(res),
      (err) => !ac.signal.aborted && setError(err?.message ?? String(err))
    )
    return () => ac.abort()
  }, [slug, projectId, subtaskId])

  const files = useMemo(() => (result ? parsePatch(result.diff) : []), [result])
  const missing = Boolean(result && target?.file && !files.some((f) => f.path === target.file))

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(o) => !o && onClose()}
      size="xl"
      title={`Changes of ${subtaskId ?? ''}`}
      description={target?.label ? `Finding at ${target.label}` : 'The landed commit, or else the latest build.'}
    >
      <div className="space-y-3">
        {error && (
          <p role="alert" className="text-xs text-danger-fg">
            Could not load the changes: {error}
          </p>
        )}
        {!error && !result && <p className="text-xs text-fg-muted">Loading the changes…</p>}
        {result?.truncated && (
          <p className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-xs text-attention-fg">
            This diff is too large to show in full and was cut. Use git to see the rest.
          </p>
        )}
        {missing && (
          <StatusPill
            label={<span className="whitespace-normal break-all">{target!.file} is not among these changes</span>}
            tone="attention"
          />
        )}
        {result && files.length === 0 && (
          <p className="text-xs text-fg-muted">This subtask has not changed any files.</p>
        )}
        {files.map((file, i) => (
          <FileDiff
            key={file.path}
            file={file}
            startOpen={file.path === target?.file || (!target?.file && i < OPEN_AT_FIRST)}
            focused={file.path === target?.file}
          />
        ))}
      </div>
    </Sheet>
  )
}
