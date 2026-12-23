import { AlertTriangle, Archive, ArchiveRestore, Link2 } from 'lucide-react'
import React, { useCallback, useRef, useState } from 'react'
import type { FullTaskDetail } from '../../api'
import type { AnchoredHeading } from '../../lib/headingAnchors'
import type { DiffLayoutMode, TaskViewMode } from '../../lib/router'
import type { DocCatalogItem } from '../../model/docCatalog'
import type { EditorSessionState } from '../../model/editorSession'
import { Button, Switch } from '../../ui'
import { DiffView } from './DiffView'
import { MarkdownEditor } from './MarkdownEditor'
import { MarkdownReader, type HeadingJumpRequest } from './MarkdownReader'
import { SubtaskDagView, type BoardHandlers } from './SubtaskDagView'

export function ReaderCanvas({
  detail,
  primaryDoc,
  secondaryDoc,
  mode,
  diffLayout,
  compactViewport,
  jumpRequest,
  onHeadingMissing,
  onDiffLayoutChange,
  onOpenSubtaskSpec,
  onToggleArchive,
  editorSession,
  onChangeDraft,
  onSaveEditor,
  onCancelEditor,
  onRebaseEditor,
  onReloadEditorDisk,
  boardHandlers
}: {
  detail: FullTaskDetail
  primaryDoc: DocCatalogItem
  secondaryDoc: DocCatalogItem
  mode: TaskViewMode
  diffLayout: DiffLayoutMode
  compactViewport: boolean
  jumpRequest: HeadingJumpRequest | null
  onHeadingMissing: (heading: string, suggestion: AnchoredHeading | null) => void
  onDiffLayoutChange: (next: DiffLayoutMode) => void
  onOpenSubtaskSpec: (docKey: string) => void
  onToggleArchive: (item: DocCatalogItem) => void
  editorSession: EditorSessionState
  onChangeDraft: (content: string) => void
  onSaveEditor: () => Promise<void>
  onCancelEditor: () => void
  onRebaseEditor: () => void
  onReloadEditorDisk: () => void
  boardHandlers: BoardHandlers
}) {
  const [syncHeadings, setSyncHeadings] = useState(false)
  const [syncedRightJump, setSyncedRightJump] = useState<HeadingJumpRequest | null>(null)
  const syncNonceRef = useRef(0)

  const handleLeftVisibleHeading = useCallback(
    (normalizedTitle: string) => {
      if (!syncHeadings) return
      syncNonceRef.current += 1
      setSyncedRightJump({ heading: normalizedTitle, nonce: syncNonceRef.current })
    },
    [syncHeadings]
  )

  // Subtask DAG View
  if (primaryDoc.isDag) {
    return (
      <SubtaskDagView
        taskGraph={detail.records.taskGraph}
        subtaskPaths={detail.documents.subtasks.map((s) => s.path)}
        onOpenSubtaskSpec={onOpenSubtaskSpec}
        state={detail.state}
        handlers={boardHandlers}
      />
    )
  }

  // CAS-protected Markdown Editor
  if (mode === 'edit' && editorSession.status !== 'idle') {
    return (
      <MarkdownEditor
        title={primaryDoc.label}
        session={editorSession}
        onChangeDraft={onChangeDraft}
        onSave={onSaveEditor}
        onCancel={onCancelEditor}
        onRebase={onRebaseEditor}
        onReloadDisk={onReloadEditorDisk}
      />
    )
  }

  // Diff Mode
  if (mode === 'diff') {
    return (
      <div className="h-full overflow-y-auto p-4">
        <DiffView
          leftTitle={primaryDoc.label}
          leftText={primaryDoc.content}
          rightTitle={secondaryDoc.label}
          rightText={secondaryDoc.content}
          layout={diffLayout}
          onLayoutChange={onDiffLayoutChange}
          compactViewport={compactViewport}
          maxHeightClass="max-h-[calc(100vh-280px)]"
        />
      </div>
    )
  }

  const renderDocBanner = (doc: DocCatalogItem) => (
    <>
      {doc.blindnessViolated && (
        <div className="flex items-center gap-2 border-b border-attention-border/40 bg-attention-bg px-4 py-2 text-xs text-attention-fg">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>
            <strong>Blindness audit notice:</strong> {doc.proposalId} referenced files outside its isolated snapshot. See Inspector › Info for paths.
          </span>
        </div>
      )}
    </>
  )

  const renderArchiveBtn = (doc: DocCatalogItem) =>
    doc.proposalId ? (
      <Button variant="ghost" size="xs" onClick={() => onToggleArchive(doc)}>
        {doc.proposalStatus === 'inactive' ? (
          <>
            <ArchiveRestore className="h-3.5 w-3.5" />
            <span>Restore active</span>
          </>
        ) : (
          <>
            <Archive className="h-3.5 w-3.5" />
            <span>Archive</span>
          </>
        )}
      </Button>
    ) : null

  // Compare Mode (two independently scrolling panes on >=1024px)
  if (mode === 'compare' && !compactViewport) {
    return (
      <div className="flex h-full flex-col overflow-hidden">
        <div className="flex items-center justify-between border-b border-hairline bg-surface-subtle/40 px-4 py-1.5 text-xs">
          <span className="text-fg-muted">Side-by-side comparison</span>
          <label className="inline-flex items-center gap-2 text-fg-secondary cursor-pointer">
            <Link2 className="h-3.5 w-3.5 text-fg-muted" />
            <span>Sync by heading</span>
            <Switch
              checked={syncHeadings}
              onCheckedChange={setSyncHeadings}
              ariaLabel="Sync compare panes by heading"
            />
          </label>
        </div>

        <div className="grid flex-1 min-h-0 grid-cols-2 divide-x divide-hairline">
          <div className="flex min-h-0 flex-col bg-surface">
            <div className="flex items-center justify-between border-b border-hairline px-4 py-2 text-xs">
              <span className="font-semibold text-fg truncate">{primaryDoc.label}</span>
              {renderArchiveBtn(primaryDoc)}
            </div>
            {renderDocBanner(primaryDoc)}
            <div className="flex-1 min-h-0">
              <MarkdownReader
                markdown={primaryDoc.content}
                jumpRequest={primaryDoc.key === 'master' ? jumpRequest : null}
                onHeadingMissing={onHeadingMissing}
                onVisibleHeadingChange={syncHeadings ? handleLeftVisibleHeading : undefined}
              />
            </div>
          </div>

          <div className="flex min-h-0 flex-col bg-surface">
            <div className="flex items-center justify-between border-b border-hairline px-4 py-2 text-xs">
              <span className="font-semibold text-fg truncate">{secondaryDoc.label}</span>
              {renderArchiveBtn(secondaryDoc)}
            </div>
            {renderDocBanner(secondaryDoc)}
            <div className="flex-1 min-h-0">
              <MarkdownReader
                markdown={secondaryDoc.content}
                jumpRequest={
                  secondaryDoc.key === 'master' && jumpRequest
                    ? jumpRequest
                    : syncHeadings
                      ? syncedRightJump
                      : null
                }
                onHeadingMissing={secondaryDoc.key === 'master' ? onHeadingMissing : undefined}
              />
            </div>
          </div>
        </div>
      </div>
    )
  }

  // Single-pane Read Mode
  return (
    <div className="flex h-full flex-col overflow-hidden bg-surface">
      {(primaryDoc.proposalId || compactViewport && mode === 'compare') && (
        <div className="flex items-center justify-between border-b border-hairline px-4 py-2 text-xs">
          <span className="font-medium text-fg-secondary">
            {primaryDoc.label}
            {compactViewport && mode === 'compare' && (
              <span className="ml-2 text-fg-muted">(Single pane below 1024px)</span>
            )}
          </span>
          {renderArchiveBtn(primaryDoc)}
        </div>
      )}
      {renderDocBanner(primaryDoc)}
      <div className="flex-1 min-h-0">
        <MarkdownReader
          markdown={primaryDoc.content}
          jumpRequest={jumpRequest}
          onHeadingMissing={onHeadingMissing}
        />
      </div>
    </div>
  )
}
