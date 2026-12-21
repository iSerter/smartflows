import { diffLines, diffWordsWithSpace } from 'diff'

export const WORD_DIFF_LINE_LIMIT = 500
export const COLLAPSE_UNCHANGED_THRESHOLD = 6
export const COLLAPSE_CONTEXT_LINES = 2

export interface WordSegment {
  text: string
  highlighted: boolean
}

export interface UnifiedDiffLine {
  kind: 'context' | 'add' | 'del'
  oldLine: number | null
  newLine: number | null
  text: string
  segments?: WordSegment[]
}

export interface SplitDiffRow {
  kind: 'context' | 'change'
  left: {
    lineNumber: number | null
    text: string
    kind: 'context' | 'del' | 'empty'
    segments?: WordSegment[]
  }
  right: {
    lineNumber: number | null
    text: string
    kind: 'context' | 'add' | 'empty'
    segments?: WordSegment[]
  }
}

export type CollapsibleBlock<T> =
  | { kind: 'rows'; id: string; rows: T[] }
  | { kind: 'collapsed'; id: string; count: number; rows: T[] }

export interface DiffComputationResult {
  hasChanges: boolean
  addedLines: number
  removedLines: number
  changedLines: number
  wordHighlightsEnabled: boolean
  unifiedBlocks: CollapsibleBlock<UnifiedDiffLine>[]
  splitBlocks: CollapsibleBlock<SplitDiffRow>[]
}

function splitChangeLines(value: string): string[] {
  if (!value) return []
  const cleaned = value.endsWith('\n') ? value.slice(0, -1) : value
  return cleaned.length === 0 && value === '\n' ? [''] : cleaned.split('\n')
}

function computeInlineWordSegments(
  leftLine: string,
  rightLine: string
): { leftSegments: WordSegment[]; rightSegments: WordSegment[] } {
  const parts = diffWordsWithSpace(leftLine, rightLine)
  const leftSegments: WordSegment[] = []
  const rightSegments: WordSegment[] = []
  for (const part of parts) {
    if (part.added) {
      rightSegments.push({ text: part.value, highlighted: true })
    } else if (part.removed) {
      leftSegments.push({ text: part.value, highlighted: true })
    } else {
      leftSegments.push({ text: part.value, highlighted: false })
      rightSegments.push({ text: part.value, highlighted: false })
    }
  }
  return { leftSegments, rightSegments }
}

function collapseUnchanged<T>(
  rows: T[],
  isContext: (row: T) => boolean
): CollapsibleBlock<T>[] {
  const blocks: CollapsibleBlock<T>[] = []
  let idx = 0
  let blockId = 0

  while (idx < rows.length) {
    if (!isContext(rows[idx]!)) {
      const chunk: T[] = []
      while (idx < rows.length && !isContext(rows[idx]!)) {
        chunk.push(rows[idx]!)
        idx++
      }
      blocks.push({ kind: 'rows', id: `b-${blockId++}`, rows: chunk })
      continue
    }

    const start = idx
    while (idx < rows.length && isContext(rows[idx]!)) {
      idx++
    }
    const run = rows.slice(start, idx)
    if (run.length <= COLLAPSE_UNCHANGED_THRESHOLD) {
      blocks.push({ kind: 'rows', id: `b-${blockId++}`, rows: run })
    } else {
      const leading = run.slice(0, COLLAPSE_CONTEXT_LINES)
      const hidden = run.slice(COLLAPSE_CONTEXT_LINES, run.length - COLLAPSE_CONTEXT_LINES)
      const trailing = run.slice(run.length - COLLAPSE_CONTEXT_LINES)
      if (leading.length > 0) {
        blocks.push({ kind: 'rows', id: `b-${blockId++}`, rows: leading })
      }
      if (hidden.length > 0) {
        blocks.push({
          kind: 'collapsed',
          id: `c-${blockId++}`,
          count: hidden.length,
          rows: hidden
        })
      }
      if (trailing.length > 0) {
        blocks.push({ kind: 'rows', id: `b-${blockId++}`, rows: trailing })
      }
    }
  }

  return blocks
}

export function computeDiffModel(leftText: string, rightText: string): DiffComputationResult {
  const parts = diffLines(leftText ?? '', rightText ?? '')

  let addedLines = 0
  let removedLines = 0
  for (const part of parts) {
    const count = splitChangeLines(part.value).length
    if (part.added) addedLines += count
    else if (part.removed) removedLines += count
  }

  const changedLines = addedLines + removedLines
  const hasChanges = changedLines > 0
  const wordHighlightsEnabled = changedLines <= WORD_DIFF_LINE_LIMIT

  const unifiedRows: UnifiedDiffLine[] = []
  const splitRows: SplitDiffRow[] = []

  let oldNum = 1
  let newNum = 1

  let i = 0
  while (i < parts.length) {
    const part = parts[i]!

    if (!part.added && !part.removed) {
      const lines = splitChangeLines(part.value)
      for (const line of lines) {
        unifiedRows.push({
          kind: 'context',
          oldLine: oldNum,
          newLine: newNum,
          text: line
        })
        splitRows.push({
          kind: 'context',
          left: { lineNumber: oldNum, text: line, kind: 'context' },
          right: { lineNumber: newNum, text: line, kind: 'context' }
        })
        oldNum++
        newNum++
      }
      i++
      continue
    }

    // Collect contiguous removed + added hunk so we can pair lines cleanly
    const delLines: string[] = []
    const addLines: string[] = []
    while (i < parts.length && (parts[i]!.removed || parts[i]!.added)) {
      const p = parts[i]!
      const lines = splitChangeLines(p.value)
      if (p.removed) delLines.push(...lines)
      else if (p.added) addLines.push(...lines)
      i++
    }

    const pairCount = Math.min(delLines.length, addLines.length)
    const delSegments: Array<WordSegment[] | undefined> = []
    const addSegments: Array<WordSegment[] | undefined> = []

    if (wordHighlightsEnabled) {
      for (let k = 0; k < pairCount; k++) {
        const { leftSegments, rightSegments } = computeInlineWordSegments(
          delLines[k]!,
          addLines[k]!
        )
        delSegments[k] = leftSegments
        addSegments[k] = rightSegments
      }
    }

    // Unified: deletions first, then additions
    for (let k = 0; k < delLines.length; k++) {
      unifiedRows.push({
        kind: 'del',
        oldLine: oldNum + k,
        newLine: null,
        text: delLines[k]!,
        ...(delSegments[k] ? { segments: delSegments[k] } : {})
      })
    }
    for (let k = 0; k < addLines.length; k++) {
      unifiedRows.push({
        kind: 'add',
        oldLine: null,
        newLine: newNum + k,
        text: addLines[k]!,
        ...(addSegments[k] ? { segments: addSegments[k] } : {})
      })
    }

    // Split: align paired rows side by side
    const maxLen = Math.max(delLines.length, addLines.length)
    for (let k = 0; k < maxLen; k++) {
      const hasLeft = k < delLines.length
      const hasRight = k < addLines.length
      splitRows.push({
        kind: 'change',
        left: hasLeft
          ? {
              lineNumber: oldNum + k,
              text: delLines[k]!,
              kind: 'del',
              ...(delSegments[k] ? { segments: delSegments[k] } : {})
            }
          : { lineNumber: null, text: '', kind: 'empty' },
        right: hasRight
          ? {
              lineNumber: newNum + k,
              text: addLines[k]!,
              kind: 'add',
              ...(addSegments[k] ? { segments: addSegments[k] } : {})
            }
          : { lineNumber: null, text: '', kind: 'empty' }
      })
    }

    oldNum += delLines.length
    newNum += addLines.length
  }

  return {
    hasChanges,
    addedLines,
    removedLines,
    changedLines,
    wordHighlightsEnabled,
    unifiedBlocks: collapseUnchanged(unifiedRows, (r) => r.kind === 'context'),
    splitBlocks: collapseUnchanged(splitRows, (r) => r.kind === 'context')
  }
}
