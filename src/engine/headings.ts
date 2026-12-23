/**
 * Deterministic Markdown `#` / `##` / `###` parser and required-section
 * validator (§2.3, §3.1 step 2, §3.3).
 */

export const REQUIRED_PLAN_HEADINGS = [
  'Problem & Constraints',
  'Existing Repo Primitives to Reuse',
  'Proposed Architecture & Data Flow',
  'Edge Cases & Failure Modes',
  'Security & Policy Guardrails',
  'Verification Strategy',
  'Explicit Non-Goals'
] as const

export interface ParsedHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6
  /** Exact ATX line without trailing whitespace, e.g. `## 1. Problem & Constraints` */
  rawLine: string
  /** Heading text with leading `#`s stripped, e.g. `1. Problem & Constraints` */
  text: string
  /** Normalized title with optional leading numbering stripped and lowercased */
  normalizedTitle: string
  lineNumber: number
}

/**
 * Strips leading section numbering (`1.`, `2.1`, `3.2.1)`, `A.`) and collapses
 * whitespace for resilient heading comparison while keeping `rawLine` intact.
 */
export function normalizeHeadingTitle(raw: string): string {
  return raw
    .trim()
    .replace(/^#{1,6}\s+/, '')
    .replace(/^(?:\d+(?:\.\d+)*[.)]?|[A-Z][.)])\s+/i, '')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/**
 * Extracts all ATX Markdown headings outside fenced code blocks (` ``` ` or `~~~`).
 */
export function parseMarkdownHeadings(markdown: string): ParsedHeading[] {
  const lines = markdown.split(/\r?\n/)
  const headings: ParsedHeading[] = []
  let fenceMarker: '```' | '~~~' | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    const trimmed = line.trimStart()

    if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
      const marker = trimmed.startsWith('```') ? '```' : '~~~'
      if (!fenceMarker) {
        fenceMarker = marker
      } else if (fenceMarker === marker) {
        fenceMarker = null
      }
      continue
    }

    if (fenceMarker) continue

    const match = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed)
    if (!match) continue

    const level = match[1]!.length as ParsedHeading['level']
    const text = match[2]!.trim()
    headings.push({
      level,
      rawLine: `${match[1]} ${text}`,
      text,
      normalizedTitle: normalizeHeadingTitle(text),
      lineNumber: i + 1
    })
  }

  return headings
}

export interface HeadingValidationResult {
  ok: boolean
  missingHeadings: string[]
  parsedHeadings: ParsedHeading[]
}

/**
 * Verifies that a Plan Proposal or Master Plan contains all 7 required `##`
 * headings (allowing optional numeric prefixes such as `## 1. Problem & Constraints`).
 */
export function validateRequiredPlanHeadings(markdown: string): HeadingValidationResult {
  const parsedHeadings = parseMarkdownHeadings(markdown)
  const level2And3Normalized = new Set(
    parsedHeadings.filter((h) => h.level === 2 || h.level === 3).map((h) => h.normalizedTitle)
  )

  const missingHeadings: string[] = []
  for (const required of REQUIRED_PLAN_HEADINGS) {
    const targetNorm = normalizeHeadingTitle(required)
    const found =
      level2And3Normalized.has(targetNorm) ||
      [...level2And3Normalized].some((cand) => cand.includes(targetNorm))
    if (!found) {
      missingHeadings.push(required)
    }
  }

  return {
    ok: missingHeadings.length === 0,
    missingHeadings,
    parsedHeadings
  }
}

/**
 * Checks whether a `targetHeading` cited by a `FindingsLedgerEntry` matches an actual
 * `#` / `##` / `###` heading in `02-master-plan.md`.
 */
export function findMatchingMasterHeading(
  targetHeading: string | undefined,
  parsedHeadings: ParsedHeading[]
): ParsedHeading | null {
  if (!targetHeading || !targetHeading.trim()) return null
  const needleRaw = targetHeading.trim()
  const needleNoHashes = needleRaw.replace(/^#{1,6}\s+/, '').trim()
  const needleNorm = normalizeHeadingTitle(needleRaw)

  for (const h of parsedHeadings) {
    if (h.level > 4) continue
    if (
      h.rawLine === needleRaw ||
      h.text === needleNoHashes ||
      h.text.toLowerCase() === needleNoHashes.toLowerCase() ||
      (needleNorm.length > 0 && h.normalizedTitle === needleNorm)
    ) {
      return h
    }
  }

  return null
}
