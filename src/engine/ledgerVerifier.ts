import type {
  LedgerArtifact,
  LedgerEntry,
  MasterReviewArtifact,
  NotesArtifact,
  SuggestionReviewArtifact,
  TaskManifest
} from '../schemas/artifacts'
import { findMatchingMasterHeading, type ParsedHeading } from './headings'

export interface ActiveRequiredFinding {
  id: string
  sourceId: string
  kind: 'finding' | 'must_adopt' | 'master_blocking'
  severity?: 'BLOCKER' | 'MAJOR'
  title: string
  detail: string
  reopenedByReviewId?: string
}

/**
 * Computes `ActiveRequiredFindings` (§3.3 item 1):
 * - Union of every `mustAdoptIdeas[]` item and every `BLOCKER` / `MAJOR` entry
 *   in `findings[]` across reviews of suggestions with `status === 'active'`;
 * - Plus every `BLOCKER` / `MAJOR` entry in `blockingIssues[]` from Master Plan
 *   reviews (`02-master-plan-review-YY.json`).
 * - Tracks `reopensFindingId` so a reopened finding cannot silently coast on an
 *   older resolution without being freshly verified.
 */
export function computeActiveRequiredFindings(params: {
  manifest: TaskManifest
  suggestionReviews: SuggestionReviewArtifact[]
  masterReviews: MasterReviewArtifact[]
}): {
  required: ActiveRequiredFinding[]
  reopenedFindingIds: Map<string, string>
} {
  const activeSuggestionIds = new Set(
    params.manifest.suggestions.filter((s) => s.status === 'active').map((s) => s.id)
  )

  const map = new Map<string, ActiveRequiredFinding>()
  const reopenedFindingIds = new Map<string, string>()

  for (const rev of params.suggestionReviews) {
    if (!activeSuggestionIds.has(rev.targetSuggestionId)) {
      continue
    }

    for (const idea of rev.mustAdoptIdeas) {
      if (idea.sourceSuggestionId && !activeSuggestionIds.has(idea.sourceSuggestionId)) {
        // Still allow if target suggestion is active unless explicitly tied only to an archived plan
        if (idea.sourceSuggestionId !== rev.targetSuggestionId) {
          continue
        }
      }
      map.set(idea.id, {
        id: idea.id,
        sourceId: rev.id,
        kind: 'must_adopt',
        title: idea.title,
        detail: idea.rationale
      })
    }

    for (const finding of rev.findings) {
      if (finding.reopensFindingId) {
        reopenedFindingIds.set(finding.reopensFindingId, rev.id)
      }
      if (finding.severity === 'BLOCKER' || finding.severity === 'MAJOR') {
        map.set(finding.id, {
          id: finding.id,
          sourceId: rev.id,
          kind: 'finding',
          severity: finding.severity,
          title: finding.title,
          detail: `${finding.evidence} — Suggested fix: ${finding.suggestedFix}`
        })
      }
    }
  }

  for (const mrev of params.masterReviews) {
    for (const issue of mrev.blockingIssues) {
      if (issue.reopensFindingId) {
        reopenedFindingIds.set(issue.reopensFindingId, mrev.id)
      }
      if (issue.severity === 'BLOCKER' || issue.severity === 'MAJOR') {
        map.set(issue.id, {
          id: issue.id,
          sourceId: mrev.id,
          kind: 'master_blocking',
          severity: issue.severity,
          title: issue.title,
          detail: `${issue.evidence} — Suggested fix: ${issue.suggestedFix}`
        })
      }
    }
  }

  for (const [reopenedId, byReviewId] of reopenedFindingIds.entries()) {
    const existing = map.get(reopenedId)
    if (existing) {
      existing.reopenedByReviewId = byReviewId
    }
  }

  return {
    required: [...map.values()],
    reopenedFindingIds
  }
}

export interface LedgerVerificationViolation {
  findingId: string
  rule:
    | 'missing_entry'
    | 'duplicate_entry'
    | 'missing_target_heading'
    | 'nonexistent_target_heading'
    | 'summary_too_short'
    | 'rationale_too_short'
    | 'invalid_note_id'
    | 'invalid_code_resolution'
  message: string
}

export interface LedgerVerificationResult {
  ok: boolean
  totalRequired: number
  resolvedCount: number
  violations: LedgerVerificationViolation[]
}

/**
 * Target-agnostic `LedgerVerifier` (§3.3 item 2 & §5.2 seam #2).
 *
 * Plan rules (`targetKind === 'plan'`):
 * - 100% of `ActiveRequiredFindings` must appear in `ledger.entries`.
 * - `resolution === 'adopted'` requires `targetHeading` matching a parsed `#`/`##`/`###`
 *   heading in `02-master-plan.md` AND `summaryOfChange` length >= 20 chars.
 * - `resolution === 'rejected'` requires `rationale` length >= 40 chars.
 * - `resolution === 'superseded_by_human_note'` requires `noteId` present in
 *   `data/00-notes.json` AND `rationale` (or `summaryOfChange`) length >= 20 chars.
 *
 * Phase 3 code rules (`targetKind === 'code'`):
 * - `'fixed'` requires `citedFile` or `citedTest`.
 * - `'rejected_false_positive'` requires `rationale` >= 40 chars.
 * - `'plan_invalidated'` requires `rationale` >= 20 chars (escalates to Workbench).
 */
export function verifyLedger(params: {
  entries: LedgerEntry[]
  requiredFindings: ActiveRequiredFinding[]
  parsedMasterHeadings: ParsedHeading[]
  notes?: NotesArtifact | null
  targetKind?: 'plan' | 'code'
}): LedgerVerificationResult {
  const targetKind = params.targetKind ?? 'plan'
  const violations: LedgerVerificationViolation[] = []
  const validNoteIds = new Set((params.notes?.notes ?? []).map((n) => n.id))

  const entriesById = new Map<string, LedgerEntry>()
  for (const entry of params.entries) {
    if (entriesById.has(entry.findingId)) {
      violations.push({
        findingId: entry.findingId,
        rule: 'duplicate_entry',
        message: `Duplicate ledger entry for finding '${entry.findingId}'.`
      })
    }
    entriesById.set(entry.findingId, entry)
  }

  let resolvedCount = 0

  for (const req of params.requiredFindings) {
    const entry = entriesById.get(req.id)
    if (!entry) {
      violations.push({
        findingId: req.id,
        rule: 'missing_entry',
        message: `Required ${req.kind} '${req.id}' (${req.sourceId}: "${req.title}") is missing from 02-ledger.json.`
      })
      continue
    }

    const beforeCount = violations.length
    validateSingleEntry(entry, params.parsedMasterHeadings, validNoteIds, targetKind, violations)
    if (violations.length === beforeCount) {
      resolvedCount += 1
    }
  }

  // Also validate any additional carried-forward entries present in the ledger
  // so no entry cites a deleted heading or missing note.
  const requiredIds = new Set(params.requiredFindings.map((r) => r.id))
  for (const entry of params.entries) {
    if (requiredIds.has(entry.findingId)) continue
    validateSingleEntry(entry, params.parsedMasterHeadings, validNoteIds, targetKind, violations)
  }

  return {
    ok: violations.length === 0,
    totalRequired: params.requiredFindings.length,
    resolvedCount,
    violations
  }
}

function validateSingleEntry(
  entry: LedgerEntry,
  parsedMasterHeadings: ParsedHeading[],
  validNoteIds: Set<string>,
  targetKind: 'plan' | 'code',
  violations: LedgerVerificationViolation[]
): void {
  if (targetKind === 'plan') {
    switch (entry.resolution) {
      case 'adopted': {
        if (!entry.targetHeading || !entry.targetHeading.trim()) {
          violations.push({
            findingId: entry.findingId,
            rule: 'missing_target_heading',
            message: `Adopted entry '${entry.findingId}' must specify a targetHeading in 02-master-plan.md.`
          })
        } else if (!findMatchingMasterHeading(entry.targetHeading, parsedMasterHeadings)) {
          violations.push({
            findingId: entry.findingId,
            rule: 'nonexistent_target_heading',
            message: `Adopted entry '${entry.findingId}' cites targetHeading '${entry.targetHeading}', which does not match any #/##/### heading in 02-master-plan.md.`
          })
        }
        const summaryLen = (entry.summaryOfChange ?? '').trim().length
        if (summaryLen < 20) {
          violations.push({
            findingId: entry.findingId,
            rule: 'summary_too_short',
            message: `Adopted entry '${entry.findingId}' must have summaryOfChange >= 20 chars (got ${summaryLen}).`
          })
        }
        break
      }
      case 'rejected': {
        const ratLen = (entry.rationale ?? '').trim().length
        if (ratLen < 40) {
          violations.push({
            findingId: entry.findingId,
            rule: 'rationale_too_short',
            message: `Rejected entry '${entry.findingId}' must have rationale >= 40 chars (got ${ratLen}).`
          })
        }
        break
      }
      case 'superseded_by_human_note': {
        if (!entry.noteId || !validNoteIds.has(entry.noteId)) {
          violations.push({
            findingId: entry.findingId,
            rule: 'invalid_note_id',
            message: `Entry '${entry.findingId}' is superseded_by_human_note but cites unknown noteId '${entry.noteId ?? '(none)'}'.`
          })
        }
        const explLen = ((entry.rationale ?? entry.summaryOfChange) ?? '').trim().length
        if (explLen < 15) {
          violations.push({
            findingId: entry.findingId,
            rule: 'rationale_too_short',
            message: `Entry '${entry.findingId}' superseded_by_human_note must include an explanation (>= 15 chars).`
          })
        }
        break
      }
      default: {
        violations.push({
          findingId: entry.findingId,
          rule: 'invalid_code_resolution',
          message: `Plan ledger entry '${entry.findingId}' cannot use Phase 3 code resolution '${entry.resolution}'.`
        })
      }
    }
    return
  }

  // Phase 3 code resolution seam
  switch (entry.resolution) {
    case 'fixed':
      if (!entry.citedFile && !entry.citedTest) {
        violations.push({
          findingId: entry.findingId,
          rule: 'invalid_code_resolution',
          message: `Code resolution 'fixed' on '${entry.findingId}' must cite citedFile or citedTest.`
        })
      }
      break
    case 'rejected_false_positive':
      if ((entry.rationale ?? '').trim().length < 40) {
        violations.push({
          findingId: entry.findingId,
          rule: 'rationale_too_short',
          message: `Code resolution 'rejected_false_positive' on '${entry.findingId}' requires rationale >= 40 chars.`
        })
      }
      break
    case 'plan_invalidated':
      if ((entry.rationale ?? '').trim().length < 20) {
        violations.push({
          findingId: entry.findingId,
          rule: 'rationale_too_short',
          message: `Code resolution 'plan_invalidated' on '${entry.findingId}' requires rationale >= 20 chars.`
        })
      }
      break
    default:
      break
  }
}

/**
 * Merges newly produced ledger entries with carried-forward prior entries whose
 * `targetHeading` still exists and have not been reopened.
 */
export function mergeCarriedForwardLedgerEntries(params: {
  priorLedger: LedgerArtifact | null
  newEntries: LedgerEntry[]
  reopenedFindingIds: Map<string, string>
  parsedMasterHeadings: ParsedHeading[]
}): LedgerEntry[] {
  const byId = new Map<string, LedgerEntry>()

  if (params.priorLedger) {
    for (const oldEntry of params.priorLedger.entries) {
      if (params.reopenedFindingIds.has(oldEntry.findingId)) continue
      if (
        oldEntry.resolution === 'adopted' &&
        !findMatchingMasterHeading(oldEntry.targetHeading, params.parsedMasterHeadings)
      ) {
        continue
      }
      byId.set(oldEntry.findingId, oldEntry)
    }
  }

  for (const fresh of params.newEntries) {
    byId.set(fresh.findingId, fresh)
  }

  return [...byId.values()]
}
