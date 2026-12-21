import { ImageOff } from 'lucide-react'
import React, { memo, useEffect, useMemo, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  buildAnchoredHeadings,
  createHeadingIdAllocator,
  resolveTargetHeading,
  type AnchoredHeading
} from '../../lib/headingAnchors'
import { CodeBlock } from './CodeBlock'

const SAFE_LINK_PROTOCOLS = new Set(['http:', 'https:', 'mailto:'])

export function sanitizeMarkdownUrl(rawUrl: string): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return ''
  if (trimmed.startsWith('#') || trimmed.startsWith('/') || trimmed.startsWith('./') || trimmed.startsWith('../')) {
    return trimmed
  }
  try {
    const parsed = new URL(trimmed, 'http://localhost')
    // Relative path without explicit scheme resolves to http://localhost
    if (!/^[a-zA-Z][a-zA-Z\d+\-.]*:/.test(trimmed)) {
      return trimmed
    }
    if (SAFE_LINK_PROTOCOLS.has(parsed.protocol.toLowerCase())) {
      return trimmed
    }
    return ''
  } catch {
    return ''
  }
}

export function isAllowedInlineImageSrc(src: string | undefined): boolean {
  if (!src) return false
  const trimmed = src.trim()
  if (!trimmed) return false
  if (trimmed.startsWith('data:image/')) return true
  if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return true
  if (typeof window !== 'undefined') {
    try {
      const parsed = new URL(trimmed, window.location.origin)
      return parsed.origin === window.location.origin
    } catch {
      return false
    }
  }
  return false
}

function flattenChildrenText(children: React.ReactNode): string {
  return React.Children.toArray(children)
    .map((child) => {
      if (typeof child === 'string' || typeof child === 'number') return String(child)
      if (React.isValidElement(child) && (child.props as { children?: React.ReactNode })?.children) {
        return flattenChildrenText((child.props as { children?: React.ReactNode }).children)
      }
      return ''
    })
    .join('')
}

export interface HeadingJumpRequest {
  heading: string
  nonce: number
}

const MemoMarkdownContent = memo(function MemoMarkdownContent({
  markdown,
  highlightedId,
  highlightNonce
}: {
  markdown: string
  highlightedId: string | null
  highlightNonce: number
}) {
  const allocateId = createHeadingIdAllocator()

  const makeHeading =
    (Tag: 'h1' | 'h2' | 'h3' | 'h4') =>
    ({ children }: { children?: React.ReactNode }) => {
      const plain = flattenChildrenText(children)
      const id = allocateId(plain)
      const isTarget = Boolean(highlightedId && id === highlightedId)
      return (
        <Tag
          id={id}
          data-heading-id={id}
          key={isTarget ? `${id}-${highlightNonce}` : id}
          className={isTarget ? 'sf-heading-highlight px-1 -mx-1' : undefined}
        >
          {children}
        </Tag>
      )
    }

  return (
    <div className="markdown-body mx-auto">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={sanitizeMarkdownUrl}
        components={{
          h1: makeHeading('h1'),
          h2: makeHeading('h2'),
          h3: makeHeading('h3'),
          h4: makeHeading('h4'),
          a: ({ href, children, ...rest }) => {
            const safeHref = href ? sanitizeMarkdownUrl(href) : ''
            if (!safeHref) {
              return <span className="text-fg-muted underline decoration-dotted">{children}</span>
            }
            const isExternal = /^https?:\/\//i.test(safeHref)
            return (
              <a
                href={safeHref}
                {...(isExternal ? { target: '_blank', rel: 'noopener noreferrer' } : {})}
                {...rest}
              >
                {children}
              </a>
            )
          },
          img: ({ src, alt }) => {
            if (!isAllowedInlineImageSrc(src)) {
              return (
                <span className="my-2 inline-flex max-w-full items-center gap-2 rounded-lg border border-hairline bg-surface-subtle px-3 py-2 text-xs text-fg-secondary">
                  <ImageOff className="h-4 w-4 shrink-0 text-fg-muted" />
                  <span className="truncate">
                    Remote image blocked{alt ? ` (${alt})` : ''}:{' '}
                    <code className="text-[11px]">{src ?? '(empty)'}</code>
                  </span>
                </span>
              )
            }
            return (
              <img
                src={src}
                alt={alt ?? ''}
                className="my-3 max-w-full rounded-lg border border-hairline"
              />
            )
          },
          pre: ({ children }) => <>{children}</>,
          code: ({ className, children, ...rest }) => {
            const match = /language-([\w-]+)/.exec(className ?? '')
            const rawText = String(children ?? '')
            const isBlock = Boolean(match) || rawText.includes('\n')
            if (isBlock) {
              return (
                <CodeBlock
                  code={rawText.replace(/\n$/, '')}
                  language={match?.[1]}
                />
              )
            }
            return (
              <code className={className} {...rest}>
                {children}
              </code>
            )
          }
        }}
      >
        {markdown || '_Empty document_'}
      </ReactMarkdown>
    </div>
  )
})

export function MarkdownReader({
  markdown,
  jumpRequest,
  onHeadingMissing,
  scrollContainerRef,
  onVisibleHeadingChange
}: {
  markdown: string
  jumpRequest?: HeadingJumpRequest | null
  onHeadingMissing?: (heading: string, suggestion: AnchoredHeading | null) => void
  scrollContainerRef?: React.RefObject<HTMLDivElement | null>
  onVisibleHeadingChange?: (normalizedTitle: string) => void
}) {
  const internalRef = useRef<HTMLDivElement | null>(null)
  const containerRef = scrollContainerRef ?? internalRef
  const [highlightedId, setHighlightedId] = useState<string | null>(null)
  const [highlightNonce, setHighlightNonce] = useState(0)

  const anchored = useMemo(() => buildAnchoredHeadings(markdown), [markdown])

  // Container-scoped heading jump (never global document.getElementById)
  useEffect(() => {
    if (!jumpRequest?.heading) return
    const lookup = resolveTargetHeading(jumpRequest.heading, anchored)
    if (!lookup.matched) {
      onHeadingMissing?.(jumpRequest.heading, lookup.closestSuggestion)
      return
    }

    const container = containerRef.current
    if (!container) return
    const el = container.querySelector<HTMLElement>(
      `[data-heading-id="${CSS.escape(lookup.matched.id)}"]`
    )
    if (!el) return

    const reducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

    const top = Math.max(0, el.offsetTop - 24)
    container.scrollTo({
      top,
      behavior: reducedMotion ? 'auto' : 'smooth'
    })
    setHighlightedId(lookup.matched.id)
    setHighlightNonce(jumpRequest.nonce)
  }, [jumpRequest, anchored, containerRef, onHeadingMissing])

  // Optional IntersectionObserver for Compare heading sync
  useEffect(() => {
    if (!onVisibleHeadingChange) return
    const container = containerRef.current
    if (!container || typeof IntersectionObserver === 'undefined') return

    const headingEls = [...container.querySelectorAll<HTMLElement>('[data-heading-id]')]
    if (headingEls.length === 0) return

    const idToNorm = new Map(anchored.map((h) => [h.id, h.normalizedTitle]))
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)
        const first = visible[0]?.target as HTMLElement | undefined
        const id = first?.dataset.headingId
        if (id) {
          const norm = idToNorm.get(id)
          if (norm) onVisibleHeadingChange(norm)
        }
      },
      { root: container, rootMargin: '0px 0px -75% 0px', threshold: 0.1 }
    )

    for (const el of headingEls) observer.observe(el)
    return () => observer.disconnect()
  }, [anchored, containerRef, onVisibleHeadingChange])

  return (
    <div ref={containerRef} className="relative h-full overflow-y-auto px-6 py-6">
      <MemoMarkdownContent
        markdown={markdown}
        highlightedId={highlightedId}
        highlightNonce={highlightNonce}
      />
    </div>
  )
}
