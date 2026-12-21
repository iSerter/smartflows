import {
  REQUIRED_PLAN_HEADINGS,
  findMatchingMasterHeading,
  normalizeHeadingTitle,
  parseMarkdownHeadings,
  validateRequiredPlanHeadings,
  type HeadingValidationResult,
  type ParsedHeading
} from '../../../src/engine/headings'

export {
  REQUIRED_PLAN_HEADINGS,
  findMatchingMasterHeading,
  normalizeHeadingTitle,
  parseMarkdownHeadings,
  validateRequiredPlanHeadings,
  type HeadingValidationResult,
  type ParsedHeading
}

export interface AnchoredHeading extends ParsedHeading {
  /** Container-scoped DOM element ID (deduplicated within a render: h-<slug>, h-<slug>-2, ...) */
  id: string
}

export function slugifyNormalizedTitle(raw: string): string {
  const norm = normalizeHeadingTitle(raw)
  const slug = norm.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
  return slug || 'section'
}

export function createHeadingIdAllocator(): (rawText: string) => string {
  const counts = new Map<string, number>()
  return (rawText: string): string => {
    const base = `h-${slugifyNormalizedTitle(rawText)}`
    const seen = (counts.get(base) ?? 0) + 1
    counts.set(base, seen)
    return seen === 1 ? base : `${base}-${seen}`
  }
}

export function buildAnchoredHeadings(markdown: string): AnchoredHeading[] {
  const parsed = parseMarkdownHeadings(markdown).filter((h) => h.level <= 4)
  const alloc = createHeadingIdAllocator()
  return parsed.map((h) => ({
    ...h,
    id: alloc(h.text)
  }))
}

export interface HeadingLookupResult {
  matched: AnchoredHeading | null
  closestSuggestion: AnchoredHeading | null
}

/**
 * Resolves a target heading string against a document's anchored h1-h4 headings
 * using the exact server `findMatchingMasterHeading` semantics, with a normalized
 * prefix fallback suggestion when no exact match exists.
 */
export function resolveTargetHeading(
  targetHeading: string | undefined,
  anchoredHeadings: AnchoredHeading[]
): HeadingLookupResult {
  if (!targetHeading || !targetHeading.trim()) {
    return { matched: null, closestSuggestion: null }
  }

  const exact = findMatchingMasterHeading(targetHeading, anchoredHeadings)
  if (exact) {
    const found = anchoredHeadings.find(
      (h) => h.lineNumber === exact.lineNumber && h.rawLine === exact.rawLine
    )
    if (found) return { matched: found, closestSuggestion: null }
  }

  const needleNorm = normalizeHeadingTitle(targetHeading)
  if (!needleNorm) return { matched: null, closestSuggestion: null }

  const prefixMatch =
    anchoredHeadings.find((h) => h.normalizedTitle.startsWith(needleNorm)) ??
    anchoredHeadings.find((h) => needleNorm.startsWith(h.normalizedTitle) && h.normalizedTitle.length >= 4) ??
    anchoredHeadings.find((h) => h.normalizedTitle.includes(needleNorm)) ??
    null

  return { matched: null, closestSuggestion: prefixMatch }
}
