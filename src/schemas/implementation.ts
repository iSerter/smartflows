import { z } from 'zod'
import {
  FindingsLedgerEntrySchema,
  ManualWorkSchema,
  SubtaskNodeSchema,
  type SubtaskNode
} from './artifacts'
import { ModelFamilySchema } from './config'
import { CodeLocationAnchorSchema, FindingSchema } from './findings'

/**
 * Write-once implementation records (Phase 3). Browser-safe: no `node:*` imports,
 * so hashing helpers live in `src/engine/implementation/hashing.ts`.
 */

export const PauseReasonSchema = z.enum([
  'checks-failed',
  'scope-violation',
  'protected-path',
  'rebase-conflict',
  'review-blocked',
  'hook-blocked',
  'baseline-red',
  'approval-changed',
  'branch-diverged',
  'sandbox-unavailable',
  'local-consent',
  'agent-unavailable',
  'resource-limit',
  'wave-complete',
  'batch-time-limit',
  'stopped',
  'interrupted'
])
export type PauseReason = z.infer<typeof PauseReasonSchema>

/** SHA-1 or SHA-256 git object name. */
export const GitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/, 'Invalid git SHA')
export const Sha256Schema = z.string().regex(/^[0-9a-f]{64}$/, 'Invalid SHA-256')

/** Record directory name: a subtask ID, `W<N>` for a wave, or `baseline`. */
export const RecordScopeIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/, 'Invalid record scope')

const recordId = (prefix: string, suffix = '') =>
  z.string().regex(new RegExp(`^${prefix}\\d{2,}${suffix}$`), `Invalid ${prefix} record ID`)

const RecordBaseSchema = z.object({
  version: z.literal(1),
  createdAt: z.string().datetime()
})
const Unsandboxed = z.literal(true).optional()

/** `codeTreeSha` is `treeSha` with the whole `tasksDir` removed. */
const TreeBindingShape = { treeSha: GitShaSchema, codeTreeSha: GitShaSchema }

// ── Runs ───────────────────────────────────────────────────────────────

export const ImplementationRunRecordSchema = RecordBaseSchema.extend({
  id: recordId('run-'),
  mode: z.enum(['local', 'github']),
  /** Integration base, recorded once and repeated unchanged by later runs. */
  baseSha: GitShaSchema,
  /** Integration tip when this run started. */
  startTipSha: GitShaSchema,
  branch: z.string().min(1),
  backend: z.string().min(1),
  imageDigest: z.string().min(1).nullable(),
  graphSha256: Sha256Schema,
  masterSha256: Sha256Schema,
  configHash: Sha256Schema,
  selection: z
    .object({
      wave: z.number().int().min(0).optional(),
      subtaskId: z.string().min(1).optional(),
      builder: z.string().min(1).optional(),
      cleanup: z.boolean().optional()
    })
    .default({}),
  unsandboxed: Unsandboxed
})
export type ImplementationRunRecord = z.infer<typeof ImplementationRunRecordSchema>

export const StopReasonSchema = z.object({
  reason: PauseReasonSchema,
  scopeId: RecordScopeIdSchema.optional(),
  message: z.string().min(1),
  /** Paths relative to `data/04-implementation/`. */
  evidencePaths: z.array(z.string().min(1)).default([])
})
export type StopReason = z.infer<typeof StopReasonSchema>

export const ImplementationRunEndRecordSchema = RecordBaseSchema.extend({
  id: recordId('run-', '-end'),
  runId: recordId('run-'),
  outcome: z.enum(['ready-to-merge', 'paused', 'escalated', 'cancelled']),
  /** The first entry is the deterministic primary reason. */
  reasons: z.array(StopReasonSchema).default([]),
  tipSha: GitShaSchema.nullable()
}).refine((r) => r.outcome !== 'paused' || r.reasons.length > 0, {
  message: 'A paused run needs at least one reason',
  path: ['reasons']
})
export type ImplementationRunEndRecord = z.infer<typeof ImplementationRunEndRecordSchema>

// ── Builder report and builds ──────────────────────────────────────────

export const CodeFindingsLedgerEntrySchema = FindingsLedgerEntrySchema
export type CodeFindingsLedgerEntry = z.infer<typeof CodeFindingsLedgerEntrySchema>

export const BuilderEscalationSchema = z.object({
  findingIds: z.array(z.string().min(1)).default([]),
  evidence: z.string().min(1),
  affectedHeadings: z.array(z.string().min(1)).default([]),
  proposedPlanDelta: z.string().min(1)
})
export type BuilderEscalation = z.infer<typeof BuilderEscalationSchema>

export const BuilderReportSchema = z.object({
  summary: z.string().min(1),
  testsAdded: z.array(z.string().min(1)).default([]),
  findingsLedgerEntries: z.array(CodeFindingsLedgerEntrySchema).default([]),
  noChangeReason: z.string().min(1).optional(),
  escalation: BuilderEscalationSchema.optional()
})
export type BuilderReport = z.infer<typeof BuilderReportSchema>

export const DiffAuditResultSchema = z.object({
  ok: z.boolean(),
  forbidden: z.array(z.string()),
  /** Every protected path touched, acknowledged or not. */
  protected: z.array(z.string()),
  unacknowledgedProtected: z.array(z.string()),
  owned: z.array(z.string()),
  hot: z.array(z.string()),
  outOfScope: z.array(z.string()),
  reason: z.enum(['scope-violation', 'protected-path']).nullable(),
  repairMessage: z.string().nullable()
})
export type DiffAuditResult = z.infer<typeof DiffAuditResultSchema>

export const BuildCauseSchema = z.enum([
  'initial',
  'resume',
  'scope-repair',
  'hook-repair',
  'check-repair',
  'review-revision',
  'findings-ledger-retry',
  'integration-fix',
  /** Engine-made candidates: no agent ran, but the captured tree changed. */
  'hook-reformat',
  'lockfile-refresh'
])
export type BuildCause = z.infer<typeof BuildCauseSchema>

export const BuildRecordSchema = RecordBaseSchema.extend({
  id: recordId('build-'),
  scopeId: RecordScopeIdSchema,
  runId: recordId('run-'),
  cause: BuildCauseSchema,
  /**
   * Review pass in progress when this build was made. Approvals of earlier passes
   * survive it; this pass and later ones must run again.
   */
  passId: z.string().min(1).optional(),
  status: z.enum(['completed', 'failed', 'timed-out']),
  requestedAgentId: z.string().min(1),
  /** The agent that actually produced the code, after any fallback. */
  agentId: z.string().min(1),
  family: ModelFamilySchema,
  configuredModel: z.string().min(1),
  reportedModel: z.string().optional(),
  /** Integration commit this subtask was started from. */
  baseCommitSha: GitShaSchema,
  baseTreeSha: GitShaSchema,
  /** Tree this attempt started from (differs from the base after the first build). */
  startTreeSha: GitShaSchema,
  ...TreeBindingShape,
  checkpointRef: z.string().startsWith('refs/smartflows/'),
  subtaskSpecSha256: Sha256Schema.nullable(),
  audit: DiffAuditResultSchema.nullable(),
  report: BuilderReportSchema.nullable(),
  /** Findings this build was asked to clean up. */
  cleanupFindingIds: z.array(z.string().min(1)).optional(),
  errorMessage: z.string().optional(),
  unsandboxed: Unsandboxed
})
export type BuildRecord = z.infer<typeof BuildRecordSchema>

// ── Checks ─────────────────────────────────────────────────────────────

export const CheckCommandStatusSchema = z.enum(['passed', 'failed', 'timed-out', 'resource-killed'])
export type CheckCommandStatus = z.infer<typeof CheckCommandStatusSchema>

export const CheckCommandResultSchema = z.object({
  command: z.string().min(1),
  status: CheckCommandStatusSchema,
  exitCode: z.number().int().nullable(),
  durationMs: z.number().nonnegative(),
  outputTail: z.string(),
  failureFingerprint: z.string().min(1).optional()
})
export type CheckCommandResult = z.infer<typeof CheckCommandResultSchema>

export const CheckRecordSchema = RecordBaseSchema.extend({
  id: recordId('check-'),
  scopeId: RecordScopeIdSchema,
  kind: z.enum(['subtask', 'wave', 'baseline', 'manual']),
  runId: recordId('run-').optional(),
  buildId: recordId('build-').optional(),
  ...TreeBindingShape,
  graphSha256: Sha256Schema,
  configHash: Sha256Schema,
  imageDigest: z.string().min(1).nullable(),
  audit: DiffAuditResultSchema.nullable().default(null),
  results: z.array(CheckCommandResultSchema),
  passed: z.boolean(),
  /** Normalized failure identity, used to detect the same failure twice in a row. */
  failureFingerprint: z.string().min(1).nullable(),
  /** Bound to the final gate hash: it covers `finalChecks`. */
  final: z.boolean().optional(),
  /** Passed commands taken over from other records and copied into `results`. */
  reused: z
    .array(
      z.object({
        scopeId: RecordScopeIdSchema,
        checkId: recordId('check-'),
        commands: z.array(z.string().min(1))
      })
    )
    .optional(),
  /** Commands that failed once and passed when repeated. */
  flaky: z
    .array(
      z.object({
        command: z.string().min(1),
        files: z.array(z.string().min(1)),
        firstResult: CheckCommandResultSchema
      })
    )
    .optional(),
  unsandboxed: Unsandboxed
}).refine((r) => !r.passed || r.results.every((x) => x.status === 'passed'), {
  message: 'A passing check record cannot contain an unsuccessful command',
  path: ['passed']
})
export type CheckRecord = z.infer<typeof CheckRecordSchema>

// ── Reviews and the code findings ledger ────────────────────────────────────────

export const CodeFindingSchema = FindingSchema.extend({ anchor: CodeLocationAnchorSchema })
export type CodeFinding = z.infer<typeof CodeFindingSchema>

/** What the reviewing agent returns, before the engine computes approval. */
export const CodeReviewPayloadSchema = z.object({
  approved: z.boolean(),
  summary: z.string().min(1),
  findings: z.array(CodeFindingSchema).default([]),
  nonBlockingNotes: z.array(z.string()).default([])
})
export type CodeReviewPayload = z.infer<typeof CodeReviewPayloadSchema>

export const CodeReviewRecordSchema = RecordBaseSchema.extend({
  id: recordId('review-'),
  scopeId: RecordScopeIdSchema,
  kind: z.enum(['code', 'integration']),
  runId: recordId('run-'),
  /** Absent for an integration review of a tip no fix attempt has touched. */
  buildId: recordId('build-').optional(),
  passId: z.string().min(1),
  rubric: z.string().min(1),
  reviewerAgentId: z.string().min(1),
  family: ModelFamilySchema,
  configuredModel: z.string().min(1),
  reportedModel: z.string().optional(),
  authorAgentIds: z.array(z.string().min(1)).min(1),
  sameFamilyWarning: z.boolean().default(false),
  ...TreeBindingShape,
  /** Reviewers assigned to this round, so a partly finished round never looks approved. */
  roundSize: z.number().int().min(1).optional(),
  reviewerVerdict: z.boolean(),
  /** Engine-computed: reviewer verdict and zero open BLOCKER/MAJOR findings. */
  approved: z.boolean(),
  summary: z.string().min(1),
  findings: z.array(CodeFindingSchema).default([]),
  unresolvedAnchorFindingIds: z.array(z.string()).default([]),
  nonBlockingNotes: z.array(z.string()).default([]),
  unsandboxed: Unsandboxed
}).refine((r) => !r.approved || r.reviewerVerdict, {
  message: 'A review cannot be approved against the reviewer verdict',
  path: ['approved']
})
export type CodeReviewRecord = z.infer<typeof CodeReviewRecordSchema>

export const CodeFindingsLedgerArtifactSchema = RecordBaseSchema.extend({
  id: recordId('findings-ledger-'),
  scopeId: RecordScopeIdSchema,
  buildId: recordId('build-'),
  ...TreeBindingShape,
  entries: z.array(CodeFindingsLedgerEntrySchema)
})
export type CodeFindingsLedgerArtifact = z.infer<typeof CodeFindingsLedgerArtifactSchema>

// ── Landings and wave gates ────────────────────────────────────────────

export const LandingRecordSchema = RecordBaseSchema.extend({
  id: recordId('landing-'),
  scopeId: RecordScopeIdSchema,
  kind: z.enum(['subtask', 'integration-fix']),
  runId: recordId('run-'),
  buildId: recordId('build-'),
  parentSha: GitShaSchema,
  commitSha: GitShaSchema,
  ...TreeBindingShape,
  /** Null for a no-op landing, which has no patch. */
  patchId: GitShaSchema.nullable(),
  /** Null only for integration fixes, which have no subtask node. */
  subtaskSpecSha256: Sha256Schema.nullable(),
  rebased: z.boolean().default(false),
  reviewCarriedOver: z.boolean().default(false),
  hotFiles: z.array(z.string()).default([]),
  /** True when rebuilt from commit trailers after a crash. */
  recovered: z.boolean().default(false),
  /** The tree equalled the tip, so no commit was created. */
  noOp: z.boolean().optional(),
  unsandboxed: Unsandboxed
}).refine((r) => r.kind !== 'subtask' || r.subtaskSpecSha256 !== null, {
  message: 'A subtask landing needs its spec hash',
  path: ['subtaskSpecSha256']
})
export type LandingRecord = z.infer<typeof LandingRecordSchema>

export const WaveGateRecordSchema = RecordBaseSchema.extend({
  id: recordId('gate-'),
  scopeId: z.string().regex(/^W\d+$/),
  wave: z.number().int().min(0),
  runId: recordId('run-'),
  tipSha: GitShaSchema,
  ...TreeBindingShape,
  graphSha256: Sha256Schema,
  configHash: Sha256Schema,
  /** Subtasks of this wave when the gate ran. The gate is stale if the set changes. */
  subtaskIds: z.array(z.string().min(1)),
  checkId: recordId('check-').nullable(),
  reviewIds: z.array(recordId('review-')).default([]),
  /** Pass IDs approved by this gate. Empty when `reviewWaves: 'final'` skips them. */
  approvedPassIds: z.array(z.string().min(1)).default([]),
  final: z.boolean(),
  passed: z.boolean(),
  unsandboxed: Unsandboxed
})
export type WaveGateRecord = z.infer<typeof WaveGateRecordSchema>

// ── Escalations and human decisions ────────────────────────────────────

export const EscalationRecordSchema = RecordBaseSchema.extend({
  id: recordId('E'),
  scopeId: RecordScopeIdSchema,
  findingIds: z.array(z.string().min(1)).default([]),
  evidence: z.string().min(1),
  affectedHeadings: z
    .array(z.object({ heading: z.string().min(1), resolved: z.boolean() }))
    .default([]),
  proposedPlanDelta: z.string().min(1),
  masterSha256: Sha256Schema,
  source: z.object({
    kind: z.enum(['build', 'findings-ledger']),
    recordPath: z.string().min(1)
  })
})
export type EscalationRecord = z.infer<typeof EscalationRecordSchema>

const DecisionBaseSchema = RecordBaseSchema.extend({
  id: recordId('D'),
  by: z.string().min(1)
})

export const DecisionRecordSchema = z.discriminatedUnion('kind', [
  DecisionBaseSchema.extend({
    kind: z.literal('ack-protected-paths'),
    subtaskId: z.string().min(1),
    paths: z.array(z.string().min(1)).min(1)
  }),
  DecisionBaseSchema.extend({
    kind: z.literal('ack-baseline'),
    codeTreeSha: GitShaSchema,
    checkPath: z.string().min(1)
  }),
  DecisionBaseSchema.extend({
    kind: z.literal('dismiss-escalation'),
    escalationId: recordId('E'),
    rationale: z.string().refine((s) => s.trim().length >= 20, {
      message: 'Rationale needs at least 20 characters'
    }),
    reopenedFindingIds: z.array(z.string().min(1)).default([])
  })
])
export type DecisionRecord = z.infer<typeof DecisionRecordSchema>

// ── Index ──────────────────────────────────────────────────────────────

export const ImplementationRecordKindSchema = z.enum([
  'run',
  'run-end',
  'build',
  'check',
  'review',
  'findings-ledger',
  'landing',
  'gate',
  'escalation',
  'decision'
])
export type ImplementationRecordKind = z.infer<typeof ImplementationRecordKindSchema>

export const IMPLEMENTATION_RECORD_SCHEMAS = {
  run: ImplementationRunRecordSchema,
  'run-end': ImplementationRunEndRecordSchema,
  build: BuildRecordSchema,
  check: CheckRecordSchema,
  review: CodeReviewRecordSchema,
  'findings-ledger': CodeFindingsLedgerArtifactSchema,
  landing: LandingRecordSchema,
  gate: WaveGateRecordSchema,
  escalation: EscalationRecordSchema,
  decision: DecisionRecordSchema
} as const satisfies Record<ImplementationRecordKind, z.ZodTypeAny>

export type ImplementationRecordOf<K extends ImplementationRecordKind> = z.infer<
  (typeof IMPLEMENTATION_RECORD_SCHEMAS)[K]
>

/** Rebuildable: the record files themselves are authoritative. */
export const ImplementationIndexSchema = z.object({
  version: z.literal(1),
  records: z.array(
    z.object({
      kind: ImplementationRecordKindSchema,
      id: z.string().min(1),
      scopeId: RecordScopeIdSchema.optional(),
      /** Relative to `data/04-implementation/`. */
      path: z.string().min(1),
      sha256: Sha256Schema
    })
  )
})
export type ImplementationIndex = z.infer<typeof ImplementationIndexSchema>

// ── Amend-mode split ───────────────────────────────────────────────────

export const AmendSplitPayloadSchema = z.object({
  changed: z.array(SubtaskNodeSchema).default([]),
  added: z.array(SubtaskNodeSchema).default([]),
  removedIds: z.array(z.string().min(1)).default([]),
  unchangedIds: z.array(z.string().min(1)).default([]),
  sizeJustification: z.string().optional(),
  manualWork: z.array(ManualWorkSchema).default([])
})
export type AmendSplitPayload = z.infer<typeof AmendSplitPayloadSchema>

/**
 * Canonical input for `subtaskSpecSha256`. Excludes `wave` and `dependsOn`, which graph
 * normalization may change without altering the work.
 */
export function buildSubtaskSpecHashInput(
  node: Pick<SubtaskNode, 'id' | 'slug' | 'title' | 'specMarkdown' | 'ownedPaths' | 'verifyCommands'>
): string {
  return JSON.stringify([
    node.id,
    node.slug,
    node.title,
    node.specMarkdown,
    node.ownedPaths,
    node.verifyCommands
  ])
}
