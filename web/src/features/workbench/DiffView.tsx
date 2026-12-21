import { Columns2, Rows2 } from 'lucide-react'
import React, { useDeferredValue, useMemo, useState } from 'react'
import { cn } from '../../lib/cn'
import type { DiffLayoutMode } from '../../lib/router'
import {
  WORD_DIFF_LINE_LIMIT,
  computeDiffModel,
  type WordSegment
} from '../../model/diffModel'
import { SegmentedControl } from '../../ui'

function renderSegments(
  text: string,
  segments: WordSegment[] | undefined,
  highlightClass: string
) {
  if (!segments || segments.length === 0) return text || ' '
  return segments.map((seg, i) =>
    seg.highlighted ? (
      <mark key={i} className={cn('rounded-[2px] px-0.5 text-inherit', highlightClass)}>
        {seg.text}
      </mark>
    ) : (
      <React.Fragment key={i}>{seg.text}</React.Fragment>
    )
  )
}

export function DiffView({
  leftTitle,
  leftText,
  rightTitle,
  rightText,
  layout,
  onLayoutChange,
  compactViewport = false,
  maxHeightClass = 'max-h-[68vh]'
}: {
  leftTitle: string
  leftText: string
  rightTitle: string
  rightText: string
  layout: DiffLayoutMode
  onLayoutChange?: (next: DiffLayoutMode) => void
  compactViewport?: boolean
  maxHeightClass?: string
}) {
  const deferredLeft = useDeferredValue(leftText ?? '')
  const deferredRight = useDeferredValue(rightText ?? '')
  const [expandedBlockIds, setExpandedBlockIds] = useState<Set<string>>(() => new Set())

  const model = useMemo(
    () => computeDiffModel(deferredLeft, deferredRight),
    [deferredLeft, deferredRight]
  )

  const effectiveLayout: DiffLayoutMode = compactViewport ? 'unified' : layout

  const expandBlock = (id: string) => {
    setExpandedBlockIds((prev) => {
      const next = new Set(prev)
      next.add(id)
      return next
    })
  }

  return (
    <div className="flex flex-col overflow-hidden rounded-2xl border border-hairline bg-surface shadow-sf-sm">
      {/* Diff Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-hairline bg-surface-subtle/60 px-4 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2 min-w-0">
          <span className="truncate font-medium text-fg">{leftTitle}</span>
          <span className="text-fg-muted">→</span>
          <span className="truncate font-medium text-fg">{rightTitle}</span>
          <span className="ml-1 inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-2 py-0.5 font-mono text-[11px] tabular-nums">
            <span className="text-diff-add-fg font-semibold">+{model.addedLines}</span>
            <span className="text-fg-muted">/</span>
            <span className="text-diff-del-fg font-semibold">−{model.removedLines}</span>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {!model.wordHighlightsEnabled && (
            <span className="rounded-md bg-attention-bg px-2 py-0.5 text-[11px] text-attention-fg">
              Word highlights off for large diffs (&gt;{WORD_DIFF_LINE_LIMIT} lines)
            </span>
          )}
          {compactViewport && layout === 'split' && (
            <span className="text-[11px] text-fg-muted">
              Unified view below 1024px
            </span>
          )}
          {onLayoutChange && !compactViewport && (
            <SegmentedControl<DiffLayoutMode>
              value={effectiveLayout}
              onValueChange={onLayoutChange}
              layoutId="sf-diff-layout"
              size="xs"
              ariaLabel="Diff layout"
              options={[
                {
                  value: 'unified',
                  label: (
                    <>
                      <Rows2 className="h-3 w-3" />
                      <span>Unified</span>
                    </>
                  )
                },
                {
                  value: 'split',
                  label: (
                    <>
                      <Columns2 className="h-3 w-3" />
                      <span>Split</span>
                    </>
                  )
                }
              ]}
            />
          )}
        </div>
      </div>

      {!model.hasChanges ? (
        <div className="p-10 text-center text-xs text-fg-muted">
          No differences between these two documents.
        </div>
      ) : effectiveLayout === 'unified' ? (
        <div className={cn('overflow-auto font-mono text-[13px] leading-relaxed', maxHeightClass)}>
          {model.unifiedBlocks.map((block) => {
            if (block.kind === 'collapsed' && !expandedBlockIds.has(block.id)) {
              return (
                <button
                  key={block.id}
                  type="button"
                  onClick={() => expandBlock(block.id)}
                  className="flex w-full items-center justify-center border-y border-hairline bg-surface-subtle/70 py-1.5 text-[11px] font-sans font-medium text-fg-secondary hover:bg-surface-subtle hover:text-fg cursor-pointer"
                >
                  Show {block.count} unchanged lines
                </button>
              )
            }

            return block.rows.map((row, idx) => (
              <div
                key={`${block.id}-${idx}`}
                className={cn(
                  'grid grid-cols-[3rem_3rem_1.25rem_1fr] px-2',
                  row.kind === 'add' && 'bg-diff-add-bg text-diff-add-fg',
                  row.kind === 'del' && 'bg-diff-del-bg text-diff-del-fg',
                  row.kind === 'context' && 'text-fg-secondary'
                )}
              >
                <span className="select-none pr-2 text-right text-[11px] text-fg-muted tabular-nums">
                  {row.oldLine ?? ''}
                </span>
                <span className="select-none pr-2 text-right text-[11px] text-fg-muted tabular-nums">
                  {row.newLine ?? ''}
                </span>
                <span className="select-none font-semibold" aria-hidden="true">
                  {row.kind === 'add' ? '+' : row.kind === 'del' ? '−' : ' '}
                </span>
                <span className="whitespace-pre-wrap break-words">
                  {row.kind === 'add' && <span className="sr-only">added: </span>}
                  {row.kind === 'del' && <span className="sr-only">removed: </span>}
                  {renderSegments(
                    row.text,
                    row.segments,
                    row.kind === 'add' ? 'bg-diff-add-word' : 'bg-diff-del-word'
                  )}
                </span>
              </div>
            ))
          })}
        </div>
      ) : (
        <div className={cn('overflow-auto font-mono text-[13px] leading-relaxed', maxHeightClass)}>
          {model.splitBlocks.map((block) => {
            if (block.kind === 'collapsed' && !expandedBlockIds.has(block.id)) {
              return (
                <button
                  key={block.id}
                  type="button"
                  onClick={() => expandBlock(block.id)}
                  className="flex w-full items-center justify-center border-y border-hairline bg-surface-subtle/70 py-1.5 text-[11px] font-sans font-medium text-fg-secondary hover:bg-surface-subtle hover:text-fg cursor-pointer"
                >
                  Show {block.count} unchanged lines
                </button>
              )
            }

            return block.rows.map((row, idx) => (
              <div
                key={`${block.id}-${idx}`}
                className="grid grid-cols-2 divide-x divide-hairline"
              >
                {/* Left pane */}
                <div
                  className={cn(
                    'grid grid-cols-[2.75rem_1.25rem_1fr] px-2',
                    row.left.kind === 'del' && 'bg-diff-del-bg text-diff-del-fg',
                    row.left.kind === 'empty' && 'bg-surface-subtle/40',
                    row.left.kind === 'context' && 'text-fg-secondary'
                  )}
                >
                  <span className="select-none pr-2 text-right text-[11px] text-fg-muted tabular-nums">
                    {row.left.lineNumber ?? ''}
                  </span>
                  <span className="select-none font-semibold" aria-hidden="true">
                    {row.left.kind === 'del' ? '−' : ' '}
                  </span>
                  <span className="whitespace-pre-wrap break-words">
                    {row.left.kind === 'del' && <span className="sr-only">removed: </span>}
                    {renderSegments(row.left.text, row.left.segments, 'bg-diff-del-word')}
                  </span>
                </div>

                {/* Right pane */}
                <div
                  className={cn(
                    'grid grid-cols-[2.75rem_1.25rem_1fr] px-2',
                    row.right.kind === 'add' && 'bg-diff-add-bg text-diff-add-fg',
                    row.right.kind === 'empty' && 'bg-surface-subtle/40',
                    row.right.kind === 'context' && 'text-fg-secondary'
                  )}
                >
                  <span className="select-none pr-2 text-right text-[11px] text-fg-muted tabular-nums">
                    {row.right.lineNumber ?? ''}
                  </span>
                  <span className="select-none font-semibold" aria-hidden="true">
                    {row.right.kind === 'add' ? '+' : ' '}
                  </span>
                  <span className="whitespace-pre-wrap break-words">
                    {row.right.kind === 'add' && <span className="sr-only">added: </span>}
                    {renderSegments(row.right.text, row.right.segments, 'bg-diff-add-word')}
                  </span>
                </div>
              </div>
            ))
          })}
        </div>
      )}
    </div>
  )
}
