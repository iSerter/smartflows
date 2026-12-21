import { diffLines } from 'diff'
import React, { useEffect } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'

export function slugifyHeadingId(text: string): string {
  return text
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:\d+(?:\.\d+)*[.)]?|[A-Z][.)])\s+/i, '')
    .replace(/`/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function flattenChildrenText(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child)
      if (React.isValidElement(child) && (child.props as any)?.children) {
        return flattenChildrenText((child.props as any).children)
      }
      return ''
    })
    .join('')
}

export function MarkdownViewer({
  markdown,
  highlightHeading
}: {
  markdown: string
  highlightHeading?: string | null
}) {
  const targetSlug = highlightHeading ? slugifyHeadingId(highlightHeading) : null

  useEffect(() => {
    if (!targetSlug) return
    const el = document.getElementById(`md-h-${targetSlug}`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [targetSlug, markdown])

  const makeHeading =
    (Tag: 'h1' | 'h2' | 'h3') =>
    ({ children }: { children?: React.ReactNode }) => {
      const plain = flattenChildrenText(children)
      const slug = slugifyHeadingId(plain)
      const isHighlighted = Boolean(targetSlug && slug && slug === targetSlug)
      return (
        <Tag
          id={`md-h-${slug}`}
          className={
            isHighlighted
              ? 'rounded bg-indigo-500/25 px-2 py-1 ring-1 ring-indigo-400 transition-colors'
              : undefined
          }
        >
          {children}
        </Tag>
      )
    }

  return (
    <div className="markdown-body text-sm">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          h1: makeHeading('h1'),
          h2: makeHeading('h2'),
          h3: makeHeading('h3')
        }}
      >
        {markdown || '_Empty document_'}
      </ReactMarkdown>
    </div>
  )
}

export function LineDiffViewer({
  leftTitle,
  leftText,
  rightTitle,
  rightText
}: {
  leftTitle: string
  leftText: string
  rightTitle: string
  rightText: string
}) {
  const parts = diffLines(leftText ?? '', rightText ?? '')
  const hasChanges = parts.some((p) => p.added || p.removed)

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 overflow-hidden">
      <div className="flex items-center justify-between border-b border-slate-800 bg-slate-900/70 px-3 py-2 text-xs text-slate-400">
        <span>
          Comparing <strong className="text-rose-300">{leftTitle}</strong> →{' '}
          <strong className="text-emerald-300">{rightTitle}</strong>
        </span>
        <span>{hasChanges ? 'Differences highlighted' : 'Identical content'}</span>
      </div>
      {!hasChanges ? (
        <div className="p-6 text-center text-xs text-slate-400">
          No differences between these two documents.
        </div>
      ) : (
        <pre className="max-h-[68vh] overflow-auto p-3 text-xs leading-relaxed">
          {parts.map((part, idx) => {
            const lines = part.value.replace(/\n$/, '').split('\n')
            const cls = part.added
              ? 'bg-emerald-950/60 text-emerald-200 border-l-2 border-emerald-400'
              : part.removed
                ? 'bg-rose-950/60 text-rose-200 border-l-2 border-rose-400'
                : 'text-slate-400'
            const prefix = part.added ? '+' : part.removed ? '-' : ' '
            return lines.map((ln, li) => (
              <div key={`${idx}-${li}`} className={`px-2 whitespace-pre-wrap ${cls}`}>
                <span className="select-none opacity-60 mr-2">{prefix}</span>
                {ln}
              </div>
            ))
          })}
        </pre>
      )}
    </div>
  )
}

export function StatusBadge({ badge }: { badge: string }) {
  const palette: Record<string, string> = {
    NEW: 'bg-slate-800 text-slate-300 border-slate-700',
    RUNNING: 'bg-sky-950 text-sky-300 border-sky-700 animate-pulse',
    NEEDS_CLARIFICATION: 'bg-amber-950 text-amber-300 border-amber-700',
    CONFLICT: 'bg-rose-950 text-rose-300 border-rose-600',
    WORKBENCH_READY: 'bg-indigo-950 text-indigo-300 border-indigo-700',
    MASTER_NEEDS_REVISION: 'bg-orange-950 text-orange-300 border-orange-700',
    MASTER_VERIFIED: 'bg-teal-950 text-teal-300 border-teal-700',
    HUMAN_EDITED_DIFF_READY: 'bg-purple-950 text-purple-300 border-purple-700',
    APPROVED: 'bg-emerald-950 text-emerald-300 border-emerald-700',
    SPLIT_COMPLETE: 'bg-emerald-900/70 text-emerald-200 border-emerald-500'
  }
  const cls = palette[badge] ?? 'bg-slate-800 text-slate-300 border-slate-700'
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium ${cls}`}>
      {badge}
    </span>
  )
}
