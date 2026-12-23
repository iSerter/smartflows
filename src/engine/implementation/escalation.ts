import fs from 'node:fs'
import path from 'node:path'
import type {
  BuilderEscalation,
  CodeFindingsLedgerEntry,
  DecisionRecord,
  EscalationRecord
} from '../../schemas/implementation'
import type { ImplementationEscalationWire } from '../../schemas/wireTypes'
import { findMatchingMasterHeading, parseMarkdownHeadings } from '../headings'
import { loadManifest, withTaskLock } from '../locks'
import { sha256Text } from '../utils'
import { fenceUntrusted } from './prompts'
import {
  loadImplementationRecords,
  recordRelPath,
  redactAndBound,
  writeImplementationRecordUnsafe,
  type ImplementationRecords
} from './records'

/** Same minimum as the `dismiss-escalation` record schema. */
export const MIN_DISMISSAL_RATIONALE = 20

const MAX_TEXT_BYTES = 8_192
const MAX_LABEL_BYTES = 512
const MAX_LIST_ITEMS = 100

type EscalationRecords = Pick<ImplementationRecords, 'escalation' | 'decision'>

// ── Openness ───────────────────────────────────────────────────────────

function dismissedIds(records: EscalationRecords): Set<string> {
  return new Set(
    records.decision.flatMap((d) => (d.kind === 'dismiss-escalation' ? [d.escalationId] : []))
  )
}

/** Open while the master plan is unchanged and no human has dismissed it. */
export function selectOpenEscalations(
  records: EscalationRecords,
  masterSha256: string | null
): EscalationRecord[] {
  const dismissed = dismissedIds(records)
  return records.escalation.filter(
    (e) => e.masterSha256 === masterSha256 && !dismissed.has(e.id)
  )
}

/** For the scheduler: while true, start nothing new and let running steps checkpoint. */
export function hasOpenEscalation(
  records: EscalationRecords,
  masterSha256: string | null
): boolean {
  return selectOpenEscalations(records, masterSha256).length > 0
}

/** Open escalations against the master plan on disk right now, oldest first. */
export function listOpenEscalations(taskDir: string): EscalationRecord[] {
  return selectOpenEscalations(
    loadImplementationRecords(taskDir),
    readMasterPlan(taskDir)?.sha256 ?? null
  )
}

/**
 * Findings reopened by dismissals, for `computeActiveCodeFindings({ dismissedFindingIds })`.
 * `scopeId` limits them to escalations raised by that subtask or wave.
 */
export function collectDismissedFindingIds(
  records: EscalationRecords,
  scopeId?: string
): string[] {
  const scopes = new Map(records.escalation.map((e) => [e.id, e.scopeId]))
  return [
    ...new Set(
      records.decision.flatMap((d) =>
        d.kind === 'dismiss-escalation' &&
        (scopeId === undefined || scopes.get(d.escalationId) === scopeId)
          ? d.reopenedFindingIds
          : []
      )
    )
  ]
}

function readMasterPlan(taskDir: string): { sha256: string; markdown: string } | null {
  const hasManifest = fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))
  const relPath = (hasManifest && loadManifest(taskDir).masterPlan?.path) || '02-master-plan.md'
  const absPath = path.join(taskDir, relPath)
  if (!fs.existsSync(absPath)) return null
  const raw = fs.readFileSync(absPath)
  return { sha256: sha256Text(raw), markdown: raw.toString('utf-8') }
}

// ── Raising ────────────────────────────────────────────────────────────

/** Combines the `plan_invalidated` entries of one findings ledger, or null when it has none. */
export function escalationFromFindingsLedgerEntries(entries: CodeFindingsLedgerEntry[]): BuilderEscalation | null {
  const invalidated = entries.filter((e) => e.resolution === 'plan_invalidated')
  if (invalidated.length === 0) return null
  const describe = (pick: (e: CodeFindingsLedgerEntry) => string | undefined, fallback: string) =>
    invalidated.map((e) => `${e.findingId} (${e.title}): ${pick(e)?.trim() || fallback}`).join('\n')
  return {
    findingIds: invalidated.map((e) => e.findingId),
    evidence: describe((e) => e.rationale, 'No rationale given.'),
    affectedHeadings: invalidated.flatMap((e) => e.targetHeading?.trim() || []),
    proposedPlanDelta: describe((e) => e.summaryOfChange, 'No plan change proposed.')
  }
}

export interface RaiseEscalationInput {
  taskDir: string
  /** Subtask ID, or `W<N>` for a wave. */
  scopeId: string
  escalation: BuilderEscalation
  /** `recordPath` is relative to `data/04-implementation/`. */
  source: EscalationRecord['source']
}

export interface RaisedEscalation {
  record: EscalationRecord
  /** Relative to `data/04-implementation/`. */
  path: string
  /** False when the same escalation had already been raised. */
  created: boolean
  /** A human already dismissed it: the findings need a normal resolution instead. */
  dismissed: boolean
}

const cleanText = (text: string, fallback: string): string =>
  redactAndBound(text, MAX_TEXT_BYTES).trim() || fallback

const cleanList = (items: string[]): string[] =>
  [
    ...new Set(items.map((i) => redactAndBound(i, MAX_LABEL_BYTES).trim()).filter(Boolean))
  ].slice(0, MAX_LIST_ITEMS)

const findingKey = (ids: string[]): string => JSON.stringify([...ids].sort())

/**
 * Records that the plan itself is wrong. The same subtask and findings raise only one record
 * per master plan. Takes `task.lock`, so the caller must not hold it.
 */
export async function raiseEscalation(input: RaiseEscalationInput): Promise<RaisedEscalation> {
  const { taskDir, scopeId, escalation, source } = input
  const findingIds = cleanList(escalation.findingIds)
  const headings = cleanList(escalation.affectedHeadings)

  return withTaskLock(taskDir, async () => {
    const master = readMasterPlan(taskDir)
    if (!master) throw new Error('Cannot raise an escalation: the master plan does not exist')

    const records = loadImplementationRecords(taskDir)
    const dismissed = dismissedIds(records)
    const key = findingKey(findingIds)
    const existing = records.escalation.findLast(
      (e) =>
        e.scopeId === scopeId &&
        e.masterSha256 === master.sha256 &&
        findingKey(e.findingIds) === key &&
        // Without finding IDs, a dismissed escalation may have been about something else.
        (findingIds.length > 0 || !dismissed.has(e.id))
    )
    if (existing) {
      return {
        record: existing,
        path: recordRelPath('escalation', existing),
        created: false,
        dismissed: dismissed.has(existing.id)
      }
    }

    const parsed = parseMarkdownHeadings(master.markdown)
    const written = await writeImplementationRecordUnsafe(taskDir, 'escalation', {
      scopeId,
      findingIds,
      evidence: cleanText(escalation.evidence, 'No evidence given.'),
      affectedHeadings: headings.map((heading) => ({
        heading,
        resolved: findMatchingMasterHeading(heading, parsed) !== null
      })),
      proposedPlanDelta: cleanText(escalation.proposedPlanDelta, 'No plan change proposed.'),
      masterSha256: master.sha256,
      source
    })
    return { record: written.record, path: written.path, created: true, dismissed: false }
  })
}

// ── Human answers ──────────────────────────────────────────────────────

/** Text for `addHumanNote`, whose note ID then goes to `runMaster({ noteIds })`. */
export function renderEscalationNote(escalations: ImplementationEscalationWire[]): string {
  if (escalations.length === 0) throw new Error('There is no open escalation to render')
  const sections = escalations.map((e) => {
    const details = {
      findingIds: e.findingIds,
      affectedHeadings: e.affectedHeadings.map((h) =>
        h.resolved ? h.heading : `${h.heading} (not found in the current plan)`
      )
    }
    return [
      `### ${e.id}: raised by ${e.scopeId}`,
      '',
      fenceUntrusted('Findings and affected plan headings', JSON.stringify(details, null, 2), {
        info: 'json',
        maxChars: Infinity
      }),
      '',
      fenceUntrusted('Evidence', e.evidence, { maxChars: Infinity }),
      '',
      fenceUntrusted('Proposed plan change', e.proposedPlanDelta, { maxChars: Infinity })
    ].join('\n')
  })
  return [
    'Implementation showed that the approved Master Plan cannot be carried out as written. Revise the plan so that every escalation below is resolved. Check each claim against the code first: the proposed changes are suggestions, not decisions. Keep the parts of the plan that are not affected.',
    ...sections
  ].join('\n\n')
}

export interface DismissEscalationInput {
  taskDir: string
  id: string
  rationale: string
  by: string
}

export interface DismissedEscalation {
  decision: Extract<DecisionRecord, { kind: 'dismiss-escalation' }>
  /** Relative to `data/04-implementation/`. */
  path: string
  escalation: EscalationRecord
}

/**
 * Keeps the plan as it is. The escalation's findings reopen and need a normal resolution.
 * Takes `task.lock`, so the caller must not hold it.
 */
export async function dismissEscalation(
  input: DismissEscalationInput
): Promise<DismissedEscalation> {
  const { taskDir, id } = input
  const rationale = redactAndBound(input.rationale, MAX_TEXT_BYTES).trim()
  if (rationale.length < MIN_DISMISSAL_RATIONALE) {
    throw new Error(
      `Dismissing an escalation needs a rationale of at least ${MIN_DISMISSAL_RATIONALE} characters (got ${rationale.length})`
    )
  }

  return withTaskLock(taskDir, async () => {
    const records = loadImplementationRecords(taskDir)
    const escalation = records.escalation.find((e) => e.id === id)
    if (!escalation) throw new Error(`Escalation '${id}' does not exist or cannot be read`)
    if (dismissedIds(records).has(id)) throw new Error(`Escalation '${id}' is already dismissed`)
    if (escalation.masterSha256 !== readMasterPlan(taskDir)?.sha256) {
      throw new Error(
        `Escalation '${id}' is already superseded: the master plan changed after it was raised`
      )
    }
    const written = await writeImplementationRecordUnsafe(taskDir, 'decision', {
      kind: 'dismiss-escalation',
      by: input.by,
      escalationId: id,
      rationale,
      reopenedFindingIds: escalation.findingIds
    })
    return {
      decision: written.record as DismissedEscalation['decision'],
      path: written.path,
      escalation
    }
  })
}
