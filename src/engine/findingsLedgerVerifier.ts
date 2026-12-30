import type {
  FindingsLedgerArtifact,
  FindingsLedgerEntry,
  MasterReviewArtifact,
  NotesArtifact,
  ProposalReviewArtifact,
  TaskManifest
} from '../schemas/artifacts'
import type { CodeReviewRecord } from '../schemas/implementation'
import { findMatchingMasterHeading, type ParsedHeading } from './headings'

export interface ActiveRequiredFinding {
  id: string
  sourceId: string
  kind: 'finding' | 'must_adopt' | 'master_blocking' | 'code_finding' | 'integration_finding'
  severity?: 'BLOCKER' | 'MAJOR' | 'MODERATE' | 'MINOR'
  title: string
  detail: string
  reopenedByReviewId?: string
  /** A human dismissed this finding's escalation, so `plan_invalidated` no longer resolves it. */
  escalationDismissed?: boolean
}

/**
 * Computes `ActiveRequiredFindings` (§3.3 item 1):
 * - Union of every `mustAdoptIdeas[]` item and every `BLOCKER` / `MAJOR` entry
 *   in `findings[]` across reviews of proposals with `status === 'active'`;
 * - Plus every `BLOCKER` / `MAJOR` entry in `blockingIssues[]` from Master Plan
 *   reviews (`02-master-plan-review-YY.json`).
 * - Tracks `reopensFindingId` so a reopened finding cannot silently coast on an
 *   older resolution without being freshly verified.
 */
export function computeActiveRequiredFindings(params: {
  manifest: TaskManifest
  proposalReviews: ProposalReviewArtifact[]
  masterReviews: MasterReviewArtifact[]
}): {
  required: ActiveRequiredFinding[]
  reopenedFindingIds: Map<string, string>
} {
  const activeProposalIds = new Set(
    params.manifest.proposals.filter((s) => s.status === 'active').map((s) => s.id)
  )

  const map = new Map<string, ActiveRequiredFinding>()
  const reopenedFindingIds = new Map<string, string>()

  for (const rev of params.proposalReviews) {
    if (!activeProposalIds.has(rev.targetProposalId)) {
      continue
    }

    for (const idea of rev.mustAdoptIdeas) {
      if (idea.sourceProposalId && !activeProposalIds.has(idea.sourceProposalId)) {
        // Still allow if target proposal is active unless explicitly tied only to an archived plan
        if (idea.sourceProposalId !== rev.targetProposalId) {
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

/** Marks findings reopened by a human dismissal, where no review ID applies. */
export const DISMISSED_ESCALATION_SOURCE = 'dismissed-escalation'

/**
 * Code counterpart of `computeActiveRequiredFindings`: every `BLOCKER` / `MAJOR`
 * finding from code and integration reviews. A finding is reopened by a later
 * review's `reopensFindingId`, or when its `plan_invalidated` escalation was dismissed.
 */
export function computeActiveCodeFindings(params: {
  reviews: CodeReviewRecord[]
  dismissedFindingIds?: Iterable<string>
  /** Findings that are required whatever their severity and scope, for a clean-up. */
  includeIds?: ReadonlySet<string>
  /** With it, only this scope's findings are required because of their severity. */
  scopeId?: string
}): {
  required: ActiveRequiredFinding[]
  reopenedFindingIds: Map<string, string>
} {
  const map = new Map<string, ActiveRequiredFinding>()
  const reopenedFindingIds = new Map<string, string>()

  for (const review of params.reviews) {
    for (const finding of review.findings) {
      if (finding.reopensFindingId) {
        reopenedFindingIds.set(finding.reopensFindingId, review.id)
      }
      const blocking =
        (finding.severity === 'BLOCKER' || finding.severity === 'MAJOR') &&
        (params.scopeId === undefined || review.scopeId === params.scopeId)
      if (blocking || params.includeIds?.has(finding.id)) {
        const { file, startLine } = finding.anchor
        map.set(finding.id, {
          id: finding.id,
          sourceId: review.id,
          kind: review.kind === 'integration' ? 'integration_finding' : 'code_finding',
          severity: finding.severity,
          title: finding.title,
          detail: `${file}${startLine ? `:${startLine}` : ''}: ${finding.evidence} — Suggested fix: ${finding.suggestedFix}`
        })
      }
    }
  }

  for (const [reopenedId, byReviewId] of reopenedFindingIds) {
    const existing = map.get(reopenedId)
    if (existing) existing.reopenedByReviewId = byReviewId
  }

  for (const id of params.dismissedFindingIds ?? []) {
    if (!reopenedFindingIds.has(id)) reopenedFindingIds.set(id, DISMISSED_ESCALATION_SOURCE)
    const existing = map.get(id)
    if (existing) existing.escalationDismissed = true
  }

  return { required: [...map.values()], reopenedFindingIds }
}

/** Paths a code findings ledger may cite, supplied by the caller so verification stays pure. */
export interface CodeFindingsLedgerTarget {
  treePaths: ReadonlySet<string>
  /** Paths the reviewed diff deletes. */
  deletedPaths: ReadonlySet<string>
}

export interface FindingsLedgerVerificationViolation {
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
    | 'invalid_citation'
    | 'missing_code_target'
  message: string
}

export interface FindingsLedgerVerificationResult {
  ok: boolean
  totalRequired: number
  resolvedCount: number
  violations: FindingsLedgerVerificationViolation[]
}

/**
 * Target-agnostic `FindingsLedgerVerifier` (§3.3 item 2 & §5.2 seam #2).
 *
 * Plan rules (`targetKind === 'plan'`):
 * - 100% of `ActiveRequiredFindings` must appear in `entries`.
 * - `resolution === 'adopted'` requires `targetHeading` matching a parsed `#`/`##`/`###`
 *   heading in `02-master-plan.md` AND `summaryOfChange` length >= 20 chars.
 * - `resolution === 'rejected'` requires `rationale` length >= 40 chars.
 * - `resolution === 'superseded_by_human_note'` requires `noteId` present in
 *   `data/00-notes.json` AND `rationale` (or `summaryOfChange`) length >= 20 chars.
 *
 * Phase 3 code rules (`targetKind === 'code'`):
 * - `codeTarget` is mandatory; verification fails without it.
 * - `'fixed'` requires `citedFile` or `citedTest`, and every cited path must exist in
 *   the target tree or be deleted by the diff.
 * - `'rejected_false_positive'` requires `rationale` >= 40 chars.
 * - `'plan_invalidated'` requires `rationale` >= 20 chars (escalates to Workbench),
 *   unless a human already dismissed that escalation.
 * - Every plan-only resolution is rejected.
 */
export function verifyFindingsLedger(params: {
  entries: FindingsLedgerEntry[]
  requiredFindings: ActiveRequiredFinding[]
  parsedMasterHeadings: ParsedHeading[]
  notes?: NotesArtifact | null
  targetKind?: 'plan' | 'code'
  codeTarget?: CodeFindingsLedgerTarget
  /** Findings ledger file named in error text. */
  findingsLedgerLabel?: string
}): FindingsLedgerVerificationResult {
  const targetKind = params.targetKind ?? 'plan'
  const findingsLedgerLabel = params.findingsLedgerLabel ?? '02-findings-ledger.json'
  const violations: FindingsLedgerVerificationViolation[] = []
  const validNoteIds = new Set((params.notes?.notes ?? []).map((n) => n.id))

  if (targetKind === 'code' && !params.codeTarget) {
    violations.push({
      findingId: '(findings-ledger)',
      rule: 'missing_code_target',
      message: `Cannot verify ${findingsLedgerLabel}: no target tree was supplied to check citations against.`
    })
  }

  const validate = (entry: FindingsLedgerEntry, req?: ActiveRequiredFinding): void => {
    if (targetKind === 'plan') {
      validatePlanEntry(entry, params.parsedMasterHeadings, validNoteIds, violations)
    } else {
      validateCodeEntry(entry, req, params.codeTarget, findingsLedgerLabel, violations)
    }
  }

  const entriesById = new Map<string, FindingsLedgerEntry>()
  for (const entry of params.entries) {
    if (entriesById.has(entry.findingId)) {
      violations.push({
        findingId: entry.findingId,
        rule: 'duplicate_entry',
        message:
          targetKind === 'code'
            ? `Duplicate findings ledger entry for finding '${entry.findingId}' in ${findingsLedgerLabel}.`
            : `Duplicate findings ledger entry for finding '${entry.findingId}'.`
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
        message: `Required ${req.kind} '${req.id}' (${req.sourceId}: "${req.title}") is missing from ${findingsLedgerLabel}.`
      })
      continue
    }

    const beforeCount = violations.length
    validate(entry, req)
    if (violations.length === beforeCount) {
      resolvedCount += 1
    }
  }

  // Also validate any additional carried-forward entries present in the findings ledger
  // so no entry cites a deleted heading or missing note.
  const requiredIds = new Set(params.requiredFindings.map((r) => r.id))
  for (const entry of params.entries) {
    if (requiredIds.has(entry.findingId)) continue
    validate(entry)
  }

  return {
    ok: violations.length === 0,
    totalRequired: params.requiredFindings.length,
    resolvedCount,
    violations
  }
}

function validatePlanEntry(
  entry: FindingsLedgerEntry,
  parsedMasterHeadings: ParsedHeading[],
  validNoteIds: Set<string>,
  violations: FindingsLedgerVerificationViolation[]
): void {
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
        message: `Plan findings ledger entry '${entry.findingId}' cannot use Phase 3 code resolution '${entry.resolution}'.`
      })
    }
  }
}

/** Repo-relative form of a cited path, or null when it could point outside the repo. */
function normalizeCitedPath(raw: string): string | null {
  const cited = raw.trim().replace(/^(?:\.\/+)+/, '')
  if (!cited || /^(?:[\\/]|[A-Za-z]:)/.test(cited)) return null
  return cited.split(/[\\/]/).includes('..') ? null : cited
}

function validateCodeEntry(
  entry: FindingsLedgerEntry,
  required: ActiveRequiredFinding | undefined,
  codeTarget: CodeFindingsLedgerTarget | undefined,
  findingsLedgerLabel: string,
  violations: FindingsLedgerVerificationViolation[]
): void {
  const add = (rule: FindingsLedgerVerificationViolation['rule'], message: string): void => {
    violations.push({ findingId: entry.findingId, rule, message: `${findingsLedgerLabel}: ${message}` })
  }

  switch (entry.resolution) {
    case 'fixed': {
      const citations = (['citedFile', 'citedTest'] as const).flatMap((field) => {
        const value = entry[field]
        return value?.trim() ? [{ field, value }] : []
      })
      if (citations.length === 0) {
        add(
          'invalid_code_resolution',
          `Code resolution 'fixed' on '${entry.findingId}' must cite citedFile or citedTest.`
        )
      }
      for (const { field, value } of citations) {
        const cited = normalizeCitedPath(value)
        if (cited === null) {
          add(
            'invalid_citation',
            `${field} '${value}' on '${entry.findingId}' must be a repo-relative path without '..'.`
          )
        } else if (
          codeTarget &&
          !codeTarget.treePaths.has(cited) &&
          !codeTarget.deletedPaths.has(cited)
        ) {
          add(
            'invalid_citation',
            `${field} '${value}' on '${entry.findingId}' does not exist in the target tree and is not deleted by the diff.`
          )
        }
      }
      break
    }
    case 'rejected_false_positive': {
      const ratLen = (entry.rationale ?? '').trim().length
      if (ratLen < 40) {
        add(
          'rationale_too_short',
          `Code resolution 'rejected_false_positive' on '${entry.findingId}' requires rationale >= 40 chars (got ${ratLen}).`
        )
      }
      break
    }
    case 'plan_invalidated': {
      if (required?.escalationDismissed) {
        add(
          'invalid_code_resolution',
          `The escalation for '${entry.findingId}' was dismissed by a human; resolve it as 'fixed' or 'rejected_false_positive'.`
        )
      }
      const ratLen = (entry.rationale ?? '').trim().length
      if (ratLen < 20) {
        add(
          'rationale_too_short',
          `Code resolution 'plan_invalidated' on '${entry.findingId}' requires rationale >= 20 chars (got ${ratLen}).`
        )
      }
      break
    }
    default:
      add(
        'invalid_code_resolution',
        `Code findings ledger entry '${entry.findingId}' cannot use plan resolution '${entry.resolution}'.`
      )
  }
}

/**
 * Merges newly produced findings ledger entries with carried-forward prior entries whose
 * `targetHeading` still exists and have not been reopened.
 */
export function mergeCarriedForwardFindingsLedgerEntries(params: {
  priorLedger: FindingsLedgerArtifact | null
  newEntries: FindingsLedgerEntry[]
  reopenedFindingIds: Map<string, string>
  parsedMasterHeadings: ParsedHeading[]
}): FindingsLedgerEntry[] {
  const byId = new Map<string, FindingsLedgerEntry>()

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
