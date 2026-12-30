import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  RunQueue,
  type CliAgentRegistry,
  type CliRunError,
  type CliRunRequest,
  type CliRunResult,
  type StructuredValidationOutcome
} from '@iserter/cli-agents'
import { SandboxUnavailableError } from '../../sandbox/drivers/unavailable'
import { GuestFrameParser } from '../../sandbox/protocol'
import { SandboxedProvider, type SandboxedProviderOptions } from '../../sandbox/sandboxedProvider'
import type { SandboxMount, SandboxSession } from '../../sandbox/types'
import { NotesArtifactSchema } from '../../schemas/artifacts'
import type { EffectiveSmartFlowsConfig, ReviewPassConfig } from '../../schemas/config'
import {
  CodeReviewPayloadSchema,
  type BuilderEscalation,
  type CodeFinding,
  type CodeFindingsLedgerArtifact,
  type CodeFindingsLedgerEntry,
  type CodeReviewPayload,
  type CodeReviewRecord
} from '../../schemas/implementation'
import { CODE_REVIEW_OUTPUT_JSON_SCHEMA } from '../../schemas/jsonSchemas'
import type { MinorFindingWire, PassBadgeWire } from '../../schemas/wireTypes'
import { coveredWaves } from '../../schemas/waves'
import {
  computeActiveCodeFindings,
  verifyFindingsLedger,
  type FindingsLedgerVerificationViolation
} from '../findingsLedgerVerifier'
import {
  AgentUnavailableError,
  resolveCallableAgentId
} from '../pairing'
import { renderNotesMarkdown } from '../renderers'
import { loadRubricText } from '../rubrics'
import { readJsonIfExists, sha256Text, writeTextAtomic } from '../utils'
import type { SmartFlowsLiveEvent } from '../workflows'
import type { ActivitySink } from './activity'
import { createOwnedDir, materializeTree } from './buildTrees'
import {
  REVIEW_RESTORED_PATH_GLOBS,
  type GateFailure,
  type PhaseSessionOpener,
  type ReviewInvoker,
  type ReviewRequest
} from './contracts'
import { isProtectedPath, matchPathGlob, parseRawDiff } from './diffAudit'
import { collectDismissedFindingIds, escalationFromFindingsLedgerEntries } from './escalation'
import type { HardenedGit, TreeEntry } from './gitPlumbing'
import {
  CONTEXT_FILES,
  buildCodeReviewPrompt,
  buildIntegrationReviewPrompt,
  type ContextFileKey,
  type PromptContext,
  type PromptFinding
} from './prompts'
import {
  IMPLEMENTATION_DATA_DIR,
  loadImplementationRecords,
  recordNumber,
  redactAndBound,
  sinceFreshStart,
  writeImplementationRecordWithId,
  type ImplementationRecords
} from './records'
import {
  assignReviewers,
  authorRules,
  type Assignment,
  type AuthorRules
} from './reviewerAssignment'

const CONTEXT_MOUNT = 'context'
const MAX_DIFF_BYTES = 64 * 1024 * 1024
const MAX_TEXT_BYTES = 8_192
const MAX_LABEL_BYTES = 512
/** Errors that say nothing about the review itself, so another agent may do it. */
const REPLACEABLE: ReadonlySet<CliRunError['code']> = new Set([
  'quota-exceeded',
  'provider-not-authenticated',
  // This CLI cannot run in a review sandbox at all.
  'no-provider'
])

type Detections = Awaited<ReturnType<CliAgentRegistry['detectAll']>>
type ReviewRecords = Pick<
  ImplementationRecords,
  'build' | 'review' | 'findings-ledger' | 'escalation' | 'decision' | 'landing'
>

const isBlocking = (f: CodeFinding): boolean => f.severity === 'BLOCKER' || f.severity === 'MAJOR'
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))
const clean = (text: string, fallback: string, maxBytes = MAX_TEXT_BYTES): string =>
  redactAndBound(text, maxBytes).trim() || fallback

const failure = (reason: GateFailure['reason'], message: string): GateFailure => ({
  ok: false,
  reason,
  message,
  evidencePaths: [],
  repairable: false
})
const stopped = (): GateFailure => failure('stopped', 'The review was cancelled.')

// ── Pass order ─────────────────────────────────────────────────────────

/**
 * First pass without a valid approval, or null when all have one. `badges` are the `passes`
 * of the evaluated subtask or wave state, which already decides what a later build invalidates.
 */
export function nextPassToRun(
  passes: ReviewPassConfig[],
  badges: ReadonlyArray<Pick<PassBadgeWire, 'passId' | 'status'>>
): ReviewPassConfig | null {
  const approved = new Set(badges.filter((b) => b.status === 'approved').map((b) => b.passId))
  return passes.find((p) => !approved.has(p.id)) ?? null
}

// ── Findings and the code findings ledger ───────────────────────────────────────

interface KnownFinding {
  finding: CodeFinding
  review: CodeReviewRecord
}

function findingsById(records: Pick<ReviewRecords, 'review'>, scopeId?: string): Map<string, KnownFinding> {
  return new Map(
    records.review
      .filter((r) => scopeId === undefined || r.scopeId === scopeId)
      .flatMap((review) => review.findings.map((finding) => [finding.id, { finding, review }]))
  )
}

// ── Clean-ups ──────────────────────────────────────────────────────────

type LandingRecords = Pick<ImplementationRecords, 'build' | 'landing'>

const buildKey = (r: { scopeId: string; buildId: string }): string => `${r.scopeId}/${r.buildId}`

/** Builds of clean-ups, as `scope/build`. */
function cleanupBuilds(records: Pick<ImplementationRecords, 'build'>): Set<string> {
  return new Set(
    records.build
      .filter((b) => b.cleanupFindingIds)
      .map((b) => buildKey({ scopeId: b.scopeId, buildId: b.id }))
  )
}

/** When the newest clean-up of a scope landed, also as a no-op. Null when none has. */
export function cleanupLandedAt(records: LandingRecords, scopeId: string): number | null {
  const cleanups = cleanupBuilds(records)
  const times = records.landing
    .filter((l) => l.scopeId === scopeId && cleanups.has(buildKey(l)))
    .map((l) => Date.parse(l.createdAt))
  return times.length > 0 ? Math.max(...times) : null
}

/**
 * False for a gate or integration review from before the newest landed clean-up of its scope:
 * nobody who gave it has seen the clean-up's answers. Check results are not affected.
 */
export function countsSinceCleanup(
  records: LandingRecords,
  record: { scopeId: string; createdAt: string }
): boolean {
  const at = cleanupLandedAt(records, record.scopeId)
  return at === null || Date.parse(record.createdAt) >= at
}

/**
 * Builds whose work reached the branch: each landed build and the attempts of the same kind
 * since the landing before it.
 */
function landedBuilds(records: LandingRecords): Set<string> {
  const cleanups = cleanupBuilds(records)
  const landed = new Set<string>()
  const previous = new Map<string, number>()
  const landings = [...records.landing].sort(
    (a, b) => recordNumber(a.buildId) - recordNumber(b.buildId)
  )
  for (const landing of landings) {
    const after = previous.get(landing.scopeId) ?? 0
    const end = recordNumber(landing.buildId)
    landed.add(buildKey(landing))
    for (const build of records.build) {
      const key = buildKey({ scopeId: build.scopeId, buildId: build.id })
      const number = recordNumber(build.id)
      if (build.scopeId !== landing.scopeId || number <= after || number > end) continue
      if (cleanups.has(key) === cleanups.has(buildKey(landing))) landed.add(key)
    }
    previous.set(landing.scopeId, end)
  }
  return landed
}

/**
 * The ledgers whose answers a build of this kind may rely on. A clean-up and a normal fix
 * never take over what the other one answered without landing it.
 */
function usableLedgers(
  records: ReviewRecords,
  scopeId: string,
  cleanup: boolean
): CodeFindingsLedgerArtifact[] {
  const cleanups = cleanupBuilds(records)
  const landed = landedBuilds(records)
  const lastLanded = Math.max(
    0,
    ...records.landing.filter((l) => l.scopeId === scopeId).map((l) => recordNumber(l.buildId))
  )
  return records['findings-ledger'].filter((ledger) => {
    if (ledger.scopeId !== scopeId) return false
    if (landed.has(buildKey(ledger))) return true
    return cleanup
      ? cleanups.has(buildKey(ledger)) && recordNumber(ledger.buildId) > lastLanded
      : !cleanups.has(buildKey(ledger))
  })
}

/** The newest answer of these ledgers to each finding, without those a review reopened since. */
function newestAnswers(
  ledgers: CodeFindingsLedgerArtifact[],
  reviews: CodeReviewRecord[]
): CodeFindingsLedgerEntry[] {
  const answers = new Map<string, { entry: CodeFindingsLedgerEntry; at: number }>()
  const ordered = [...ledgers].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  for (const ledger of ordered) {
    for (const entry of ledger.entries) {
      answers.set(entry.findingId, { entry, at: Date.parse(ledger.createdAt) })
    }
  }
  for (const review of reviews) {
    for (const { reopensFindingId } of review.findings) {
      const answer = reopensFindingId ? answers.get(reopensFindingId) : undefined
      if (answer && Date.parse(review.createdAt) > answer.at) answers.delete(reopensFindingId!)
    }
  }
  return (
    [...answers.values()]
      .map((a) => a.entry)
      // Work only continues after a new plan or a dismissal. Both need a new answer.
      .filter((e) => e.resolution !== 'plan_invalidated')
  )
}

function settledEntries(
  records: ReviewRecords,
  scopeId: string,
  cleanup = false
): CodeFindingsLedgerEntry[] {
  return newestAnswers(
    usableLedgers(records, scopeId, cleanup),
    records.review.filter((r) => r.scopeId === scopeId)
  )
}

/**
 * `MODERATE` and `MINOR` findings of landed work that no landed build has answered. Subtask
 * findings count since the last fresh start of their subtask.
 */
export function listMinorFindings(records: ImplementationRecords): MinorFindingWire[] {
  const scopes = [...new Set(records.review.map((r) => r.scopeId))].sort((a, b) =>
    a.localeCompare(b, 'en', { numeric: true })
  )
  const current = scopes.reduce((all, scopeId) => sinceFreshStart(all, scopeId), records)
  const landed = landedBuilds(records)
  const answered = new Set(
    newestAnswers(
      current['findings-ledger'].filter((l) => landed.has(buildKey(l))),
      current.review
    ).map((e) => e.findingId)
  )
  const listed = scopes.flatMap((scopeId) => {
    const landing = records.landing.findLast((l) => l.scopeId === scopeId)
    const isWave = /^W\d+$/.test(scopeId)
    // Unlanded work of a subtask is still in progress.
    if (!isWave && !landing) return []
    return current.review
      .filter((r) => r.scopeId === scopeId)
      .flatMap((review) => {
        // A wave review looked at landed work, so only a later fix can have changed it.
        const later =
          landing && (!isWave || Date.parse(landing.createdAt) > Date.parse(review.createdAt))
        const maybeFixed = Boolean(later) && landing!.codeTreeSha !== review.codeTreeSha
        return review.findings.flatMap((f): MinorFindingWire[] => {
          if (f.severity !== 'MODERATE' && f.severity !== 'MINOR') return []
          if (answered.has(f.id)) return []
          const { file, startLine, endLine } = f.anchor
          return [
            {
              id: f.id,
              sourceId: review.id,
              scopeId,
              severity: f.severity,
              title: f.title,
              evidence: f.evidence,
              suggestedFix: f.suggestedFix,
              file,
              ...(startLine ? { startLine } : {}),
              ...(endLine ? { endLine } : {}),
              maybeFixed
            }
          ]
        })
      })
  })
  // One reviewer that fills several slots records the same finding ID in each of them.
  const unique = new Map<string, MinorFindingWire>()
  for (const f of listed) if (!unique.has(f.id)) unique.set(f.id, f)
  return [...unique.values()]
}

/** Blocking findings of the scope, and for a clean-up exactly the listed ones of any scope. */
function requiredFindings(records: ReviewRecords, scopeId: string, cleanupIds?: string[]) {
  const include = new Set(cleanupIds)
  return computeActiveCodeFindings({
    reviews: records.review.filter(
      (r) => r.scopeId === scopeId || r.findings.some((f) => include.has(f.id))
    ),
    scopeId,
    includeIds: include,
    dismissedFindingIds: collectDismissedFindingIds(records, scopeId)
  }).required
}

/**
 * Findings of a scope that still need a findings ledger entry, for the builder: every BLOCKER
 * and MAJOR one, and for a clean-up its listed findings.
 */
export function listOpenCodeFindings(
  all: ReviewRecords,
  scopeId: string,
  cleanupFindingIds?: string[]
): PromptFinding[] {
  const records = sinceFreshStart(all, scopeId)
  const settled = new Set(
    settledEntries(records, scopeId, cleanupFindingIds !== undefined).map((e) => e.findingId)
  )
  const known = findingsById(records)
  return requiredFindings(records, scopeId, cleanupFindingIds)
    .filter((r) => !settled.has(r.id))
    .map((r) => ({ ...known.get(r.id)!.finding, sourceId: r.sourceId }))
}

export interface VerifyCodeFindingsLedgerInput {
  git: HardenedGit
  taskDir: string
  scopeId: string
  /** The build whose report holds `entries`. */
  buildId: string
  /** Diff base, for citations of deleted files. */
  baseTreeSha: string
  treeSha: string
  codeTreeSha: string
  /** `findingsLedgerEntries` of the builder report. Earlier valid answers are added. */
  entries: CodeFindingsLedgerEntry[]
  /** Set for a clean-up: findings of any scope that need an answer. */
  cleanupFindingIds?: string[]
}

export type CodeFindingsLedgerOutcome =
  | {
      ok: true
      record: CodeFindingsLedgerArtifact
      recordPath: string
      /** Set when an entry says `plan_invalidated`: raise it and do not land. */
      escalation: BuilderEscalation | null
    }
  | (GateFailure & { violations: FindingsLedgerVerificationViolation[] })

/** Checks that every required finding is answered, and records the findings ledger only if so. */
export async function verifyCodeFindingsLedger(input: VerifyCodeFindingsLedgerInput): Promise<CodeFindingsLedgerOutcome> {
  const { git, taskDir, scopeId } = input
  const records = sinceFreshStart(loadImplementationRecords(taskDir), scopeId)
  const { cleanupFindingIds } = input
  const own = findingsById(records, scopeId)
  const known = new Map(own)
  const everywhere = findingsById(records)
  for (const id of cleanupFindingIds ?? []) {
    const found = everywhere.get(id)
    if (found) known.set(id, found)
  }

  const fresh = input.entries.flatMap((entry): CodeFindingsLedgerEntry[] => {
    const source = known.get(entry.findingId)
    // An entry for an invented finding answers nothing; a mistyped ID shows up as missing.
    if (!source) return []
    const optional = Object.fromEntries(
      (
        ['targetHeading', 'summaryOfChange', 'rationale', 'noteId', 'citedFile', 'citedTest'] as const
      ).flatMap((key) => {
        const value = entry[key]
        return value === undefined ? [] : [[key, redactAndBound(value, MAX_TEXT_BYTES)]]
      })
    )
    return [
      {
        findingId: entry.findingId,
        sourceId: source.review.id,
        kind: source.review.kind === 'integration' ? 'integration_finding' : 'code_finding',
        title: source.finding.title,
        resolution: entry.resolution,
        ...optional
      }
    ]
  })
  const answered = new Set(fresh.map((e) => e.findingId))
  const required = requiredFindings(records, scopeId, cleanupFindingIds)
  const requiredIds = new Set(required.map((r) => r.id))
  // A landed clean-up keeps its answers in its own ledger. Carried on, a later change to a
  // cited file would break them.
  const cleanups = cleanupBuilds(records)
  const cleanedUp = new Set(
    records['findings-ledger']
      .filter((l) => cleanups.has(buildKey(l)))
      .flatMap((l) => l.entries.map((e) => e.findingId))
  )
  const carried = settledEntries(records, scopeId, cleanupFindingIds !== undefined).filter(
    (e) =>
      !answered.has(e.findingId) &&
      (requiredIds.has(e.findingId) || (own.has(e.findingId) && !cleanedUp.has(e.findingId)))
  )
  const entries = [...carried, ...fresh]

  const deleted = parseRawDiff(await git.rawDiff(input.baseTreeSha, input.treeSha))
    .filter((e) => e.status === 'D')
    .map((e) => e.path)
  const { ok, violations } = verifyFindingsLedger({
    entries,
    requiredFindings: required,
    parsedMasterHeadings: [],
    targetKind: 'code',
    codeTarget: {
      treePaths: new Set((await git.listTree(input.treeSha)).keys()),
      deletedPaths: new Set(deleted)
    },
    findingsLedgerLabel: `${scopeId} code findings ledger`
  })
  if (!ok) {
    return {
      ok: false,
      reason: 'review-blocked',
      message: `The code findings ledger of ${scopeId} has ${violations.length} problem(s).`,
      evidencePaths: [],
      repairable: true,
      repairMessage: violations.map((v) => `- ${v.message}`).join('\n'),
      violations
    }
  }
  const { record, path: recordPath } = await writeImplementationRecordWithId(
    taskDir,
    'findings-ledger',
    scopeId,
    () => ({
      scopeId,
      buildId: input.buildId,
      treeSha: input.treeSha,
      codeTreeSha: input.codeTreeSha,
      entries
    })
  )
  return { ok: true, record, recordPath, escalation: escalationFromFindingsLedgerEntries(entries) }
}

// ── Review trees and anchors ───────────────────────────────────────────

/** Case-insensitive, like the audit. Also covers a link in place of a protected directory. */
export function isRestoredPath(filePath: string, trackedHooksDir: string | null): boolean {
  if (isProtectedPath(filePath, trackedHooksDir)) return true
  const target = filePath.toLowerCase()
  return REVIEW_RESTORED_PATH_GLOBS.some((glob) => {
    const pattern = glob.toLowerCase()
    return (
      matchPathGlob(pattern, target) ||
      (pattern.endsWith('/**') && matchPathGlob(pattern.slice(0, -'/**'.length), target))
    )
  })
}

interface AnchorTarget {
  git: HardenedGit
  entries: Map<string, TreeEntry>
  deletedPaths: Set<string>
}

async function countLines(git: HardenedGit, blobSha: string): Promise<number> {
  const content = await git.readBlob(blobSha)
  let lines = 0
  for (let at = content.indexOf(10); at !== -1; at = content.indexOf(10, at + 1)) lines += 1
  return content.length > 0 && content.at(-1) !== 10 ? lines + 1 : lines
}

/** Checks a cited place against the candidate itself, not the tree with restored files. */
async function resolveAnchor(
  target: AnchorTarget,
  anchor: CodeFinding['anchor'],
  workspacePath: string
): Promise<{ anchor: CodeFinding['anchor']; resolved: boolean }> {
  const { startLine, endLine } = anchor
  // Agents often cite the absolute path they see inside the sandbox.
  const inside = anchor.file.startsWith(`${workspacePath}/`)
    ? anchor.file.slice(workspacePath.length + 1)
    : anchor.file
  const file = path.posix.normalize(inside.trim())
  const entry = target.entries.get(file)
  if (!entry) {
    const resolved = target.deletedPaths.has(file) && !startLine && !endLine
    return {
      anchor: { ...anchor, file: resolved ? file : clean(anchor.file, '(unknown)', 1024) },
      resolved
    }
  }
  const found = { ...anchor, file }
  if (!startLine && !endLine) return { anchor: found, resolved: true }
  if (entry.type !== 'blob' || (startLine && endLine && endLine < startLine)) {
    return { anchor: found, resolved: false }
  }
  // A file too large to read cannot confirm a line.
  const lines = await countLines(target.git, entry.sha).catch(() => 0)
  return { anchor: found, resolved: Math.max(startLine ?? 0, endLine ?? 0) <= lines }
}

// ── Markdown ───────────────────────────────────────────────────────────

/** Agent text must not become markup, links or new lines. Same rules as `render.ts`. */
function text(value: string): string {
  return value
    .replace(/[\p{Cc}\u2028\u2029]+/gu, ' ')
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/[\\`*_[\]|~]/g, '\\$&')
}

const code = (value: string): string =>
  `\`${value.replace(/[\p{Cc}\u2028\u2029]+/gu, ' ').replaceAll('`', "'")}\``

export function renderCodeReviewMarkdown(record: CodeReviewRecord): string {
  const unresolved = new Set(record.unresolvedAnchorFindingIds)
  const model = record.reportedModel ?? record.configuredModel
  const lines = [
    `# ${record.kind === 'code' ? 'Code' : 'Integration'} review ${code(record.id)} of ${code(record.scopeId)}: ${record.approved ? 'approved' : 'changes requested'}`,
    '',
    `- **Pass:** ${code(record.passId)} (${code(record.rubric)})`,
    `- **Reviewer:** ${code(record.reviewerAgentId)} (${code(model)}, family ${code(record.family)})`,
    `- **Authors:** ${record.authorAgentIds.map(code).join(', ')}`,
    ...(record.buildId ? [`- **Build:** ${code(record.buildId)}`] : []),
    `- **Tree:** ${code(record.treeSha)}`
  ]
  if (record.sameFamilyWarning) lines.push('- **Warning:** the reviewer shares a model family with an author.')
  if (record.unsandboxed) lines.push('- This review ran on the machine itself, without a sandbox.')
  if (record.reviewerVerdict && !record.approved) {
    lines.push('- **Note:** the reviewer approved, but blocking findings are open.')
  }
  lines.push('', '## Summary', '', text(record.summary), '', '## Findings', '')
  if (record.findings.length === 0) lines.push('None.', '')
  for (const f of record.findings) {
    const { file, startLine, endLine } = f.anchor
    const range = startLine ? `:${startLine}${endLine && endLine !== startLine ? `-${endLine}` : ''}` : ''
    lines.push(
      `### ${code(f.id)} ${f.severity}: ${text(f.title)}`,
      '',
      `- **Where:** ${code(`${file}${range}`)}${unresolved.has(f.id) ? ' (not found in the reviewed tree)' : ''}`,
      `- **Category:** ${text(f.category)}`,
      ...(f.reopensFindingId ? [`- **Reopens:** ${code(f.reopensFindingId)}`] : []),
      `- **Evidence:** ${text(f.evidence)}`,
      `- **Suggested fix:** ${text(f.suggestedFix)}`,
      ''
    )
  }
  if (record.nonBlockingNotes.length > 0) {
    lines.push('## Notes', '', ...record.nonBlockingNotes.map((n) => `- ${text(n)}`), '')
  }
  return lines.join('\n')
}

// ── Running reviewers ──────────────────────────────────────────────────

export interface CreateReviewInvokerOptions {
  git: HardenedGit
  taskDir: string
  config: EffectiveSmartFlowsConfig
  /** `HookDiscovery.trackedHooksDir` of the run. */
  trackedHooksDir: string | null
  openSession: PhaseSessionOpener
  /**
   * Builds the run-specific registry, normally with `createSandboxedRegistry` and
   * `phase: 'review'`, so CLIs that cannot review are never chosen. The given opener adds the
   * review's context mount, so it must be passed on.
   */
  createRegistry: (openSession: SandboxedProviderOptions['openSession']) => CliAgentRegistry
  onEvent?: (event: SmartFlowsLiveEvent) => void
  /** Provider lock directory, when it is not the default. */
  lockDir?: string
  workRootDir?: string
  /** Display only. */
  activity?: ActivitySink
}

interface Attempt {
  context: SandboxMount
  onOpen: (session: SandboxSession) => void
  workspacePath: string
  unsandboxed: boolean
  outOfMemory: boolean
  /** The sandbox or guest runner failed, as opposed to the agent. */
  broken: string | null
}

interface FinishedReview {
  agentId: string
  slots: number
  payload: CodeReviewPayload
  reportedModel?: string
  workspacePath: string
  unsandboxed: boolean
}

/** Everything one round shares between its reviewers. */
interface Round {
  req: ReviewRequest
  reviewTreeSha: string
  contextFiles: Partial<Record<ContextFileKey, string>>
  buildPrompt: (context: PromptContext) => string
}

function validatePayload(candidate: unknown): StructuredValidationOutcome {
  const parsed = CodeReviewPayloadSchema.safeParse(candidate)
  if (parsed.success) return { ok: true, data: parsed.data }
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`)
  }
}

/** The provider reports a broken guest and a crashed CLI alike; the final frame tells which. */
function watchSession(session: SandboxSession, attempt: Attempt): SandboxSession {
  return {
    id: session.id,
    driverId: session.driverId,
    imageDigest: session.imageDigest,
    unsandboxed: session.unsandboxed,
    workspacePath: session.workspacePath,
    runnerCommand: session.runnerCommand,
    proxyUrl: session.proxyUrl,
    mountPath: (name) => session.mountPath(name),
    close: () => session.close(),
    async exec(cmd, opts = {}) {
      const parser = new GuestFrameParser(() => {})
      try {
        const result = await session.exec(cmd, {
          ...opts,
          onStdout: (chunk) => {
            opts.onStdout?.(chunk)
            parser.push(chunk)
          }
        })
        attempt.outOfMemory = result.status === 'resource-killed'
        if (result.status === 'exited') {
          try {
            const final = parser.finish()
            if (final.t === 'error') attempt.broken = `Guest runner: ${final.message}`
          } catch (err) {
            attempt.broken = `${errorText(err)}: ${result.stderr.trim().slice(-500)}`
          }
        }
        return result
      } catch (err) {
        attempt.broken = errorText(err)
        throw err
      }
    }
  }
}

/** Runs one review pass on one exact tree. Never edits code and never starts a revision. */
export function createReviewInvoker(opts: CreateReviewInvokerOptions): ReviewInvoker {
  const { git, taskDir, config } = opts
  const timeoutMs = Math.round(config.safety.stepTimeoutMinutes * 60_000)
  /** Keyed by tree directory, which is all a provider knows about its attempt. */
  const attempts = new Map<string, Attempt>()

  const registry = opts.createRegistry(async (request) => {
    const attempt = attempts.get(request.treePath)
    if (!attempt) throw new Error(`No review is running in ${request.treePath}`)
    const session = await opts.openSession(
      {
        phase: 'review',
        treePath: request.treePath,
        treeAccess: 'read-only',
        readOnlyMounts: [attempt.context],
        network: { kind: 'allowlist', hosts: request.allowedHosts },
        timeoutMs: request.timeoutMs
      },
      request.signal
    )
    try {
      attempt.workspacePath = session.workspacePath
      attempt.unsandboxed = session.unsandboxed
      attempt.broken = null
      attempt.onOpen(session)
      return { session: watchSession(session, attempt), repository: null }
    } catch (err) {
      await session.close().catch(() => {})
      throw err
    }
  })
  const queue = new RunQueue({ registry, lockDir: opts.lockDir, concurrency: config.concurrency })

  // ── Context ──────────────────────────────────────────────────────────

  const patch = async (from: string, to: string): Promise<string> => {
    const { text: diff, truncated } = await git.patchText(from, to, MAX_DIFF_BYTES)
    return truncated ? `${diff}\n[... the rest of this diff was too large to include ...]\n` : diff
  }

  const prepareRound = async (
    req: ReviewRequest,
    plan: string,
    records: ImplementationRecords
  ): Promise<Round> => {
    const { ctx, item, kind, pass, treeSha } = req
    const { scopeId } = item
    const integration = kind === 'integration'
    const covered = new Set(coveredWaves(config.implementation, ctx.graph, item.wave))
    const subtasks = ctx.graph.subtasks.filter((t) => covered.has(t.wave))
    // Artifact commits of `tasksDir` lie between a wave's start and its tip. They are not code.
    const comparable = async (tree: string): Promise<string> =>
      integration ? git.computeCodeTreeSha(tree, config.tasksDir) : tree
    const target = await comparable(treeSha)
    const diff = await patch(await comparable(req.baseTreeSha), target)
    const diffSinceFirstPass = req.firstPassTreeSha
      ? await patch(await comparable(req.firstPassTreeSha), target)
      : ''

    const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
    const check = records.check.findLast(
      (c) => c.scopeId === scopeId && c.codeTreeSha === req.codeTreeSha
    )
    // A wave review may judge answers to findings of any scope.
    const known = findingsById(records, integration ? undefined : scopeId)
    const ledger = settledEntries(records, scopeId).map((entry) => {
      const finding = known.get(entry.findingId)?.finding
      return { ...entry, severity: finding?.severity, evidence: finding?.evidence, anchor: finding?.anchor }
    })
    const cleaned = integration && cleanupLandedAt(records, scopeId) !== null
    const contextFiles: Round['contextFiles'] = {
      spec: integration
        ? subtasks.map((t) => `# ${t.id}: ${t.title}\n\n${t.specMarkdown}`).join('\n\n')
        : item.specMarkdown,
      plan,
      ...(notes && notes.notes.length > 0 ? { notes: renderNotesMarkdown(notes) } : {}),
      ...(ledger.length > 0 ? { findingsLedger: JSON.stringify(ledger, null, 2) } : {}),
      ...(check ? { checks: JSON.stringify(check, null, 2) } : {}),
      diff,
      ...(diffSinceFirstPass ? { diffSinceFirstPass } : {})
    }

    const shared = {
      passId: pass.id,
      rubricText: loadRubricText(pass.rubric, git.repoRoot),
      findingIdPrefix: findingIdPrefix(req),
      diff,
      diffSinceFirstPass
    }
    const baseTree = await git.treeOf(ctx.baseSha)
    return {
      req,
      reviewTreeSha: await git.restorePaths(treeSha, baseTree, (p) =>
        isRestoredPath(p, opts.trackedHooksDir)
      ),
      contextFiles,
      buildPrompt: (context) =>
        integration
          ? buildIntegrationReviewPrompt({
              ...shared,
              context,
              wave: item.wave,
              final: ctx.graph.subtasks.every((t) => t.wave <= item.wave),
              subtasks,
              ...(cleaned && ledger.length > 0 ? { answeredFindings: ledger } : {})
            })
          : buildCodeReviewPrompt({ ...shared, context, item })
    }
  }

  // ── One reviewer ─────────────────────────────────────────────────────

  const runAgent = async (
    round: Round,
    agentId: string,
    treeDir: string,
    context: SandboxMount
  ): Promise<{ result: CliRunResult; attempt: Attempt }> => {
    const { req } = round
    const agent = config.agents[agentId]!
    if (!(registry.get(agent.provider) instanceof SandboxedProvider)) {
      throw new SandboxUnavailableError(
        `Reviewer '${agentId}' uses '${agent.provider}', which would run outside the sandbox.`,
        'Choose a reviewer whose CLI runs in the sandbox.'
      )
    }
    const agentRunId = `implement-review-${agentId.replace(/[^\w-]/g, '-')}-${randomUUID().slice(0, 6)}`
    const run = { agentRunId, taskSlug: req.ctx.slug, agentId }
    const logFile = path.join(taskDir, '.smartflows', 'logs', `${agentRunId}.jsonl`)
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const appendLog = (entry: Record<string, unknown>): void => {
      try {
        const timestamp = new Date().toISOString()
        fs.appendFileSync(logFile, `${JSON.stringify({ timestamp, ...entry })}\n`, 'utf-8')
      } catch {
        /* best-effort log */
      }
    }

    const cliRequest: CliRunRequest = {
      cwd: treeDir,
      prompt: '',
      model: agent.model,
      effort: agent.effort,
      mode: 'read-only',
      timeoutMs,
      outputMode: 'json',
      jsonSchema: CODE_REVIEW_OUTPUT_JSON_SCHEMA,
      validateOutput: validatePayload,
      signal: req.signal,
      onEvent: (event) => {
        appendLog({ type: 'event', event })
        opts.onEvent?.({ type: 'agent-cli-event', ...run, event })
      }
    }
    const attempt: Attempt = {
      context,
      workspacePath: '',
      unsandboxed: false,
      outOfMemory: false,
      broken: null,
      onOpen: (session) => {
        // Only an open session knows where the context is mounted. The provider reads the
        // prompt after opening, and refuses the empty one if that order ever changes.
        cliRequest.prompt = round.buildPrompt({
          dir: session.mountPath(CONTEXT_MOUNT),
          files: Object.keys(round.contextFiles) as ContextFileKey[]
        })
        appendLog({
          type: 'prompt',
          agentRunId,
          agentId,
          scopeId: req.item.scopeId,
          passId: req.pass.id,
          provider: agent.provider,
          model: agent.model,
          cwd: treeDir,
          prompt: cliRequest.prompt
        })
      }
    }

    const startedAt = new Date()
    opts.onEvent?.({
      type: 'agent-run-started',
      ...run,
      command: 'implement',
      provider: agent.provider,
      model: agent.model,
      startedAt: startedAt.toISOString()
    })
    let result: CliRunResult | null = null
    let problem: string | null = null
    attempts.set(treeDir, attempt)
    opts.activity?.set(req.item.scopeId, 'reviewing', { agentId, agentRunId })
    try {
      result = await queue.enqueue(agent.provider, cliRequest, { runId: agentRunId })
      req.signal.throwIfAborted()
      if (attempt.broken) throw new Error(`The sandbox failed: ${redactAndBound(attempt.broken, 4096)}`)
      problem = result.error?.message ?? null
      return { result, attempt }
    } catch (err) {
      problem = errorText(err)
      throw err
    } finally {
      attempts.delete(treeDir)
      appendLog({ type: 'result', agentId, result, ...(problem ? { errorMessage: problem } : {}) })
      opts.onEvent?.({
        type: 'agent-run-finished',
        ...run,
        ok: problem === null,
        durationMs: result?.durationMs ?? Date.now() - startedAt.getTime(),
        tokensIn: result?.tokensIn,
        tokensOut: result?.tokensOut,
        ...(problem ? { errorMessage: problem } : {})
      })
    }
  }

  /** `unusable` means another agent may take over. */
  const reviewOnce = async (
    round: Round,
    agentId: string,
    slots: number
  ): Promise<FinishedReview | GateFailure | { unusable: string }> => {
    const { item, signal } = round.req
    const { workRootDir } = opts
    const label = `review-${item.scopeId}`
    const inputs = createOwnedDir({ repoRoot: git.repoRoot, label: `${label}-context`, workRootDir })
    let tree: Awaited<ReturnType<typeof materializeTree>> | null = null
    try {
      const hostPath = path.join(inputs.dir, 'files')
      fs.mkdirSync(hostPath, { mode: 0o755 })
      for (const [key, content] of Object.entries(round.contextFiles)) {
        const { file } = CONTEXT_FILES[key as ContextFileKey]
        fs.writeFileSync(path.join(hostPath, file), content, { mode: 0o644 })
      }
      tree = await materializeTree({ git, treeSha: round.reviewTreeSha, label, workRootDir, signal })
      const { result, attempt } = await runAgent(round, agentId, tree.dir, {
        name: CONTEXT_MOUNT,
        hostPath
      })

      if (result.timedOut || attempt.outOfMemory) {
        const limit = result.timedOut
          ? `exceeded ${Math.round(timeoutMs / 1000)}s`
          : 'exceeded the memory limit'
        return failure('resource-limit', `Reviewer '${agentId}' ${limit}.`)
      }
      if (result.error) {
        const why = `${result.error.code}: ${redactAndBound(result.error.message, 4096)}`
        if (result.error.code === 'cancelled') return stopped()
        if (REPLACEABLE.has(result.error.code)) return { unusable: why }
        return failure('agent-unavailable', `Reviewer '${agentId}' gave no review (${why})`)
      }
      return {
        agentId,
        slots,
        payload: result.structuredOutput as CodeReviewPayload,
        reportedModel: result.reportedModel,
        workspacePath: attempt.workspacePath,
        unsandboxed: attempt.unsandboxed
      }
    } finally {
      tree?.cleanup()
      inputs.cleanup()
    }
  }

  const reviewWithFallback = async (
    round: Round,
    assignment: Assignment,
    rules: AuthorRules,
    /** Agents already in this round. Two reviewers must not become one. */
    taken: Set<string>
  ): Promise<FinishedReview | GateFailure> => {
    const tried: string[] = []
    let { agentId } = assignment
    for (;;) {
      const outcome = await reviewOnce(round, agentId, assignment.slots)
      if (!('unusable' in outcome)) return outcome
      tried.push(`'${agentId}' stopped with ${outcome.unusable}`)
      const unavailable = (): GateFailure =>
        failure(
          'agent-unavailable',
          `No reviewer is left for pass '${round.req.pass.id}': ${tried.join('; ')}`
        )
      if (assignment.fixed) return unavailable()

      const detections = await registry.detectAll({ force: true })
      const pick = (avoid: Iterable<string>): string | null => {
        try {
          return resolveCallableAgentId({
            requestedAgentId: assignment.agentId,
            config,
            detections,
            avoidAgentIds: new Set([...rules.forbidden, ...taken, ...avoid]),
            avoidFamily: rules.primaryFamily
          }).agentId
        } catch (err) {
          if (err instanceof AgentUnavailableError) return null
          throw err
        }
      }
      const next = pick(rules.relatives) ?? pick([])
      if (!next) return unavailable()
      taken.add(next)
      agentId = next
    }
  }

  // ── Recording ────────────────────────────────────────────────────────

  interface JudgedReview {
    review: FinishedReview
    findings: Array<{ finding: CodeFinding; resolved: boolean }>
    approved: boolean
  }

  const judge = async (
    review: FinishedReview,
    target: AnchorTarget,
    known: Map<string, KnownFinding>
  ): Promise<JudgedReview> => {
    const findings: JudgedReview['findings'] = []
    for (const raw of review.payload.findings) {
      const { anchor, resolved } = await resolveAnchor(target, raw.anchor, review.workspacePath)
      findings.push({
        resolved,
        finding: {
          id: raw.id,
          category: clean(raw.category, 'other', MAX_LABEL_BYTES),
          severity: raw.severity,
          title: clean(raw.title, 'Untitled finding', MAX_LABEL_BYTES),
          evidence: clean(raw.evidence, 'No evidence given.'),
          suggestedFix: clean(raw.suggestedFix, 'No fix suggested.'),
          ...(raw.reopensFindingId
            ? { reopensFindingId: clean(raw.reopensFindingId, 'unknown', MAX_LABEL_BYTES) }
            : {}),
          anchor
        }
      })
    }
    // Reopening a blocking finding makes that one open again, whatever the new severity.
    const reopensBlocking = (f: CodeFinding): boolean => {
      const old = f.reopensFindingId ? known.get(f.reopensFindingId) : undefined
      return old !== undefined && isBlocking(old.finding)
    }
    return {
      review,
      findings,
      approved:
        review.payload.approved &&
        !findings.some(({ finding }) => isBlocking(finding) || reopensBlocking(finding))
    }
  }

  const record = async (
    req: ReviewRequest,
    rules: AuthorRules,
    roundSize: number,
    { review, findings, approved }: JudgedReview,
    /** Record that already holds the same review, when one reviewer fills several slots. */
    original?: CodeReviewRecord
  ): Promise<{ record: CodeReviewRecord; path: string }> => {
    const { scopeId } = req.item
    const agent = config.agents[review.agentId]!
    const written = await writeImplementationRecordWithId(taskDir, 'review', scopeId, (id) => {
      // The record ID keeps a repeated round from reusing the ID of a settled finding.
      const own = findings.map(({ finding, resolved }, i) => ({
        resolved,
        finding: {
          ...finding,
          id: `${findingIdPrefix(req)}-${original?.id ?? id}-F${String(i + 1).padStart(2, '0')}`
        }
      }))
      return {
        scopeId,
        kind: req.kind,
        runId: req.ctx.runId,
        ...(req.buildId ? { buildId: req.buildId } : {}),
        passId: req.pass.id,
        rubric: req.pass.rubric,
        reviewerAgentId: review.agentId,
        family: agent.family,
        configuredModel: agent.model,
        ...(review.reportedModel ? { reportedModel: redactAndBound(review.reportedModel, 200) } : {}),
        authorAgentIds: req.authorAgentIds,
        sameFamilyWarning: rules.families.has(agent.family),
        treeSha: req.treeSha,
        codeTreeSha: req.codeTreeSha,
        roundSize,
        reviewerVerdict: review.payload.approved,
        approved,
        summary: clean(review.payload.summary, 'No summary given.'),
        findings: own.map((f) => f.finding),
        unresolvedAnchorFindingIds: own.filter((f) => !f.resolved).map((f) => f.finding.id),
        nonBlockingNotes: review.payload.nonBlockingNotes
          .map((n) => redactAndBound(n, MAX_TEXT_BYTES).trim())
          .filter(Boolean),
        ...(review.unsandboxed ? { unsandboxed: true as const } : {})
      }
    })
    writeTextAtomic(
      path.join(taskDir, IMPLEMENTATION_DATA_DIR, written.path.replace(/\.json$/, '.md')),
      renderCodeReviewMarkdown(written.record)
    )
    return written
  }

  // ── One pass ─────────────────────────────────────────────────────────

  const runReviewPass = async (
    req: ReviewRequest,
    written: Array<{ record: CodeReviewRecord; path: string }>
  ): Promise<{ ok: true } | GateFailure> => {
    const { ctx, item, kind, pass, authorAgentIds } = req
    const plan = fs.readFileSync(path.join(taskDir, '02-master-plan.md'), 'utf-8')
    if (sha256Text(plan) !== ctx.masterSha256) {
      return failure('approval-changed', 'The Master Plan changed after this run started.')
    }
    const records = sinceFreshStart(loadImplementationRecords(taskDir), item.scopeId)
    const rules = authorRules(config, records, authorAgentIds)
    const earlier = new Map(
      records.review
        .filter(
          (r) =>
            r.scopeId === item.scopeId &&
            r.kind === kind &&
            r.passId === pass.id &&
            r.codeTreeSha === req.codeTreeSha &&
            (kind !== 'integration' || countsSinceCleanup(records, r))
        )
        .map((r) => [r.reviewerAgentId, r])
    )
    let assignments: Assignment[]
    try {
      assignments = assignReviewers({
        config,
        detections: await registry.detectAll(),
        pass,
        rules,
        authorAgentIds,
        standing: [...earlier.values()].filter((r) => !r.approved).map((r) => r.reviewerAgentId),
        subject: item.scopeId
      })
    } catch (err) {
      if (err instanceof AgentUnavailableError) return failure('agent-unavailable', err.message)
      throw err
    }

    const round = await prepareRound(req, plan, records)
    const taken = new Set(assignments.map((a) => a.agentId))
    // Waits for every reviewer, so nothing still runs when this call ends.
    const settled = await Promise.allSettled(
      assignments.map((a) => reviewWithFallback(round, a, rules, taken))
    )
    const finished: FinishedReview[] = []
    const failures: GateFailure[] = []
    const errors: unknown[] = []
    for (const s of settled) {
      if (s.status === 'rejected') errors.push(s.reason)
      else if ('payload' in s.value) finished.push(s.value)
      else failures.push(s.value)
    }

    const target: AnchorTarget = {
      git,
      entries: await git.listTree(req.treeSha),
      deletedPaths: new Set(
        parseRawDiff(await git.rawDiff(req.baseTreeSha, req.treeSha))
          .filter((e) => e.status === 'D')
          .map((e) => e.path)
      )
    }
    const known = findingsById(records, kind === 'integration' ? undefined : item.scopeId)
    const judged = await Promise.all(finished.map((r) => judge(r, target, known)))
    // Approvals of an unfinished round would add up with those of the next attempt, and hide
    // a reviewer who never answered. A rejection decides the pass on its own.
    const complete = finished.length === assignments.length
    const roundSize = assignments.reduce((sum, a) => sum + a.slots, 0)
    for (const j of judged) {
      if (!complete && j.approved) continue
      const first = await record(req, rules, roundSize, j)
      written.push(first)
      for (let i = 1; i < j.review.slots; i++) {
        written.push(await record(req, rules, roundSize, j, first.record))
      }
    }
    if (errors.length > 0) throw errors[0]

    const rejected = written.filter((w) => !w.record.approved)
    if (rejected.length === 0) return failures[0] ?? { ok: true }
    const reviewers = [...new Set(rejected.map((w) => `'${w.record.reviewerAgentId}'`))]
    return {
      ok: false,
      reason: 'review-blocked',
      message: `Pass '${pass.id}' of ${item.scopeId} was not approved by ${reviewers.join(', ')}.`,
      evidencePaths: rejected.map((w) => w.path),
      repairable: true,
      repairMessage: rejected.map((w) => describeRejection(w.record)).join('\n\n')
    }
  }

  return {
    async review(req) {
      const written: Array<{ record: CodeReviewRecord; path: string }> = []
      let outcome: { ok: true } | GateFailure
      try {
        outcome = req.signal.aborted ? stopped() : await runReviewPass(req, written)
      } catch (err) {
        // Aborting makes git and sandbox calls fail in many ways. None is a defect.
        if (!req.signal.aborted) throw err
        outcome = stopped()
      }
      const records = written.map((w) => w.record)
      if (outcome.ok) return { ok: true, records, recordPaths: written.map((w) => w.path) }
      return {
        ...outcome,
        records,
        openFindings: listOpenCodeFindings(loadImplementationRecords(taskDir), req.item.scopeId)
      }
    }
  }
}

function findingIdPrefix(req: ReviewRequest): string {
  const passId = req.pass.id.replace(/[^\w.-]+/g, '-')
  return [req.item.scopeId, ...(req.buildId ? [req.buildId] : []), passId].join('-')
}

/** Blocking findings reach the builder as `openFindings`, so this holds only the rest. */
function describeRejection(record: CodeReviewRecord): string {
  return [
    `Review ${record.id} (pass ${record.passId}): ${record.summary}`,
    ...record.findings
      .filter((f) => !isBlocking(f))
      .map((f) => `- ${f.severity} ${f.title} (${f.anchor.file}): ${f.suggestedFix}`)
  ].join('\n')
}
