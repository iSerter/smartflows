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
import type {
  AgentConfig,
  EffectiveSmartFlowsConfig,
  ReviewPassConfig
} from '../../schemas/config'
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
import type { PassBadgeWire } from '../../schemas/wireTypes'
import {
  computeActiveCodeFindings,
  verifyFindingsLedger,
  type FindingsLedgerVerificationViolation
} from '../findingsLedgerVerifier'
import {
  AgentUnavailableError,
  NoReviewerAvailableError,
  isAgentCallable,
  resolveCallableAgentId,
  selectPassReviewers
} from '../pairing'
import { renderNotesMarkdown } from '../renderers'
import { loadRubricText } from '../rubrics'
import { readJsonIfExists, sha256Text, writeTextAtomic } from '../utils'
import type { SmartFlowsLiveEvent } from '../workflows'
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
  redactAndBound,
  sinceFreshStart,
  writeImplementationRecordWithId,
  type ImplementationRecords
} from './records'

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
  'build' | 'review' | 'findings-ledger' | 'escalation' | 'decision'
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

function findingsById(records: ReviewRecords, scopeId: string): Map<string, KnownFinding> {
  return new Map(
    records.review
      .filter((r) => r.scopeId === scopeId)
      .flatMap((review) => review.findings.map((finding) => [finding.id, { finding, review }]))
  )
}

/** The newest answer to each finding, without those that no longer count. */
function settledEntries(records: ReviewRecords, scopeId: string): CodeFindingsLedgerEntry[] {
  const answers = new Map<string, { entry: CodeFindingsLedgerEntry; at: number }>()
  for (const ledger of records['findings-ledger']) {
    if (ledger.scopeId !== scopeId) continue
    for (const entry of ledger.entries) {
      answers.set(entry.findingId, { entry, at: Date.parse(ledger.createdAt) })
    }
  }
  for (const review of records.review) {
    if (review.scopeId !== scopeId) continue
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

function requiredFindings(records: ReviewRecords, scopeId: string) {
  return computeActiveCodeFindings({
    reviews: records.review.filter((r) => r.scopeId === scopeId),
    dismissedFindingIds: collectDismissedFindingIds(records, scopeId)
  }).required
}

/** BLOCKER and MAJOR findings of a scope that still need a findings ledger entry, for the builder. */
export function listOpenCodeFindings(all: ReviewRecords, scopeId: string): PromptFinding[] {
  const records = sinceFreshStart(all, scopeId)
  const settled = new Set(settledEntries(records, scopeId).map((e) => e.findingId))
  const known = findingsById(records, scopeId)
  return requiredFindings(records, scopeId)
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

/** Checks that every blocking finding is answered, and records the findings ledger only if so. */
export async function verifyCodeFindingsLedger(input: VerifyCodeFindingsLedgerInput): Promise<CodeFindingsLedgerOutcome> {
  const { git, taskDir, scopeId } = input
  const records = sinceFreshStart(loadImplementationRecords(taskDir), scopeId)
  const known = findingsById(records, scopeId)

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
  const entries = [
    ...settledEntries(records, scopeId).filter((e) => !answered.has(e.findingId)),
    ...fresh
  ]

  const deleted = parseRawDiff(await git.rawDiff(input.baseTreeSha, input.treeSha))
    .filter((e) => e.status === 'D')
    .map((e) => e.path)
  const { ok, violations } = verifyFindingsLedger({
    entries,
    requiredFindings: requiredFindings(records, scopeId),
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

// ── Choosing reviewers ─────────────────────────────────────────────────

interface Assignment {
  agentId: string
  /** Configured reviewers this agent stands for. More than one after shared fallbacks. */
  slots: number
  /** Only this agent can withdraw its earlier rejection of the same tree. */
  fixed: boolean
}

interface AuthorRules {
  primaryId: string
  primaryFamily: AgentConfig['family']
  families: Set<AgentConfig['family']>
  /** Authors, and agents of an author's family that use the same CLI. */
  forbidden: Set<string>
  /** Every agent of any author's family. */
  relatives: Set<string>
}

function authorRules(
  config: EffectiveSmartFlowsConfig,
  records: ImplementationRecords,
  authorAgentIds: string[]
): AuthorRules {
  const authors = authorAgentIds.map((id) => {
    // The build says what really ran, even if the configuration changed since.
    const family =
      records.build.findLast((b) => b.agentId === id)?.family ?? config.agents[id]?.family
    if (!family) throw new Error(`The model family of author '${id}' is unknown`)
    return { id, family, provider: config.agents[id]?.provider }
  })
  const primary = authors[0]
  if (!primary) throw new Error('A review needs at least one author')
  const agents = Object.entries(config.agents)
  const idsWhere = (test: (agent: AgentConfig, author: (typeof authors)[number]) => boolean) =>
    agents.filter(([, agent]) => authors.some((a) => test(agent, a))).map(([id]) => id)
  return {
    primaryId: primary.id,
    primaryFamily: primary.family,
    families: new Set(authors.map((a) => a.family)),
    forbidden: new Set([
      ...authorAgentIds,
      ...idsWhere(
        (agent, a) => agent.family === a.family && (!a.provider || agent.provider === a.provider)
      )
    ]),
    relatives: new Set(idsWhere((agent, a) => agent.family === a.family))
  }
}

/** Throws `NoReviewerAvailableError` when the round cannot be filled as configured. */
function assignReviewers(params: {
  config: EffectiveSmartFlowsConfig
  detections: Detections
  pass: ReviewPassConfig
  rules: AuthorRules
  authorAgentIds: string[]
  /** Reviewers whose rejection of this exact tree still stands. */
  standing: string[]
  subject: string
}): Assignment[] {
  const { config, detections, pass, rules, standing } = params
  const authors = new Set(params.authorAgentIds)
  const select = (
    reviewers: ReviewPassConfig['reviewers'],
    count: number | undefined,
    avoid: Iterable<string>
  ): string[] =>
    selectPassReviewers({
      pass: { ...pass, reviewers, count },
      authorAgentId: rules.primaryId,
      authorFamily: rules.primaryFamily,
      config,
      detections,
      context: { subject: params.subject, authorRole: 'builder' },
      avoidAgentIds: [...authors, ...avoid]
    }).map((r) => r.agentId)
  /** First result among ever weaker rules. */
  const selectFirst = (
    reviewers: ReviewPassConfig['reviewers'],
    count: number | undefined,
    tiers: Array<Iterable<string>>
  ): string[] => {
    for (const [i, avoid] of tiers.entries()) {
      try {
        return select(reviewers, count, avoid)
      } catch (err) {
        if (!(err instanceof NoReviewerAvailableError) || i === tiers.length - 1) throw err
      }
    }
    return []
  }

  for (const id of standing) {
    const agent = config.agents[id]
    if (!agent || authors.has(id) || !isAgentCallable(agent, detections).ok) {
      throw new NoReviewerAvailableError(
        pass.id,
        `Reviewer '${id}' rejected this exact tree in pass '${pass.id}' and cannot be asked again.`
      )
    }
  }

  const chosen: string[] = []
  if (Array.isArray(pass.reviewers)) {
    const listed = pass.reviewers
    for (const id of listed) {
      // The person's own choice wins over the family rule. Its fallback has to follow it.
      const except = (ids: Iterable<string>): string[] => [...ids].filter((x) => x !== id)
      const taken = except([...chosen, ...listed])
      chosen.push(
        ...selectFirst([id], undefined, [
          [...except(rules.relatives), ...except(rules.forbidden), ...taken],
          [...except(rules.forbidden), ...taken],
          except(rules.forbidden)
        ])
      )
    }
  } else if (pass.reviewers === 'all-peers') {
    chosen.push(...select('all-peers', undefined, rules.forbidden))
  } else {
    const count = pass.count ?? 1
    chosen.push(...standing)
    while (chosen.length < count) {
      chosen.push(
        ...selectFirst('different-family', count - chosen.length, [
          [...rules.relatives, ...chosen],
          [...rules.forbidden, ...chosen]
        ])
      )
    }
  }

  const extra = standing.filter((id) => !chosen.includes(id))
  return [...new Set([...chosen, ...extra])].map((agentId) => ({
    agentId,
    // One shared fallback reviews once, but the round needs a record per listed reviewer.
    slots: Math.max(1, chosen.filter((id) => id === agentId).length),
    fixed: standing.includes(agentId)
  }))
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
    const subtasks = ctx.graph.subtasks.filter((t) => t.wave === item.wave)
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
    const known = findingsById(records, scopeId)
    const ledger = settledEntries(records, scopeId).map((entry) => {
      const finding = known.get(entry.findingId)?.finding
      return { ...entry, severity: finding?.severity, evidence: finding?.evidence, anchor: finding?.anchor }
    })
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
              subtasks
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
            r.codeTreeSha === req.codeTreeSha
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
    const known = findingsById(records, item.scopeId)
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
