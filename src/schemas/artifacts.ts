import { z } from 'zod'
import { ModelFamilySchema, TargetSubtasksSchema } from './config'
import {
  DesignForkSchema,
  FactCheckItemSchema,
  FindingSchema,
  MustAdoptIdeaSchema
} from './findings'

// ── 00-context.json (100% deterministic code inventory) ────────────────

export const MediaStreamMetadataSchema = z.object({
  codecType: z.string(),
  codecName: z.string().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  pixFmt: z.string().optional(),
  hasAlpha: z.boolean().optional(),
  durationSec: z.number().optional()
})
export type MediaStreamMetadata = z.infer<typeof MediaStreamMetadataSchema>

export const MediaAssetRecordSchema = z.object({
  relativePath: z.string(),
  kind: z.enum(['video', 'image', 'audio', 'other']),
  sizeBytes: z.number().int().nonnegative(),
  durationSec: z.number().optional(),
  width: z.number().int().optional(),
  height: z.number().int().optional(),
  hasAudio: z.boolean().optional(),
  hasAlpha: z.boolean().optional(),
  streams: z.array(MediaStreamMetadataSchema).default([]),
  extractedFrames: z.array(z.string()).default([])
})
export type MediaAssetRecord = z.infer<typeof MediaAssetRecordSchema>

export const PackageManifestSummarySchema = z.object({
  path: z.string(),
  name: z.string().optional(),
  packageManager: z.string().optional(),
  scripts: z.record(z.string(), z.string()).default({}),
  dependencies: z.array(z.string()).default([]),
  devDependencies: z.array(z.string()).default([])
})

export const ContextArtifactSchema = z.object({
  version: z.literal(1).default(1),
  generatedAt: z.string(),
  generatedBy: z.literal('deterministic-code').default('deterministic-code'),
  repoRoot: z.string(),
  headSha: z.string().nullable(),
  branch: z.string().nullable(),
  includeWorkingTree: z.boolean(),
  dirtyPathsApplied: z.array(z.string()).default([]),
  trackedFiles: z.array(z.string()),
  totalTrackedFiles: z.number().int().nonnegative(),
  packageManifests: z.array(PackageManifestSummarySchema).default([]),
  agentInstructionFiles: z.array(z.string()).default([]),
  mediaAssets: z.array(MediaAssetRecordSchema).default([])
})
export type ContextArtifact = z.infer<typeof ContextArtifactSchema>

// ── 00-clarifications.json ─────────────────────────────────────────────

export const ClarificationQuestionSchema = z.object({
  id: z.string().min(1),
  question: z.string().min(1),
  whyCodeCannotAnswer: z.string().min(1),
  options: z.array(z.string().min(1)).min(2),
  defaultOption: z.string().min(1),
  answer: z.string().optional(),
  answeredBy: z.string().optional(),
  answeredAt: z.string().optional()
})
export type ClarificationQuestion = z.infer<typeof ClarificationQuestionSchema>

export const ClarificationsArtifactSchema = z.object({
  version: z.literal(1).default(1),
  generatedAt: z.string(),
  agentId: z.string(),
  briefSha256: z.string(),
  questions: z.array(ClarificationQuestionSchema)
})
export type ClarificationsArtifact = z.infer<typeof ClarificationsArtifactSchema>

// ── 00-notes.json (Human directives / extra-notes) ─────────────────────

export const HumanNoteSchema = z.object({
  id: z.string().min(1), // NOTE-01..ZZ
  createdAt: z.string(),
  author: z.string().default('human'),
  text: z.string().min(1),
  scope: z.enum(['global', 'scoped']).default('global'),
  targetIds: z.array(z.string()).default([])
})
export type HumanNote = z.infer<typeof HumanNoteSchema>

export const NotesArtifactSchema = z.object({
  version: z.literal(1).default(1),
  notes: z.array(HumanNoteSchema).default([])
})
export type NotesArtifact = z.infer<typeof NotesArtifactSchema>

// ── 01-plan-proposal-XX-review-YY.json ───────────────────────────────

export const ProposalReviewArtifactSchema = z.object({
  version: z.literal(1).default(1),
  id: z.string().min(1), // e.g. P01-R01
  createdAt: z.string(),
  targetProposalId: z.string().min(1),
  targetSha256: z.string().min(1),
  siblingProposalIds: z.array(z.string()).default([]),
  briefSha256: z.string().min(1),
  reviewerAgentId: z.string().min(1),
  configuredModel: z.string().min(1),
  reportedModel: z.string().optional(),
  modelSource: z.enum(['reported', 'configured']).default('configured'),
  family: ModelFamilySchema,
  sameFamilyWarning: z.boolean().optional(),
  rubric: z.string().min(1),
  inputNoteIds: z.array(z.string()).default([]),
  summary: z.string().min(1),
  findings: z.array(FindingSchema).default([]),
  factChecks: z.array(FactCheckItemSchema).default([]),
  mustAdoptIdeas: z.array(MustAdoptIdeaSchema).default([]),
  designForks: z.array(DesignForkSchema).default([])
})
export type ProposalReviewArtifact = z.infer<typeof ProposalReviewArtifactSchema>

// ── 02-findings-ledger.json (Target-agnostic Phase 1 + Phase 3 seam #2) ─────────

export const PlanFindingsLedgerResolutionSchema = z.enum([
  'adopted',
  'rejected',
  'superseded_by_human_note'
])

export const CodeFindingsLedgerResolutionSchema = z.enum([
  'fixed',
  'rejected_false_positive',
  'plan_invalidated'
])

export const FindingsLedgerResolutionSchema = z.union([
  PlanFindingsLedgerResolutionSchema,
  CodeFindingsLedgerResolutionSchema
])
export type FindingsLedgerResolution = z.infer<typeof FindingsLedgerResolutionSchema>

export const FindingsLedgerEntrySchema = z.object({
  findingId: z.string().min(1),
  sourceId: z.string().min(1), // e.g. P01-R01 or M-R01
  kind: z.enum([
    'finding',
    'must_adopt',
    'master_blocking',
    'code_finding',
    'integration_finding'
  ]),
  title: z.string().min(1),
  resolution: FindingsLedgerResolutionSchema,
  targetHeading: z.string().optional(),
  summaryOfChange: z.string().optional(),
  rationale: z.string().optional(),
  noteId: z.string().optional(),
  citedFile: z.string().optional(),
  citedTest: z.string().optional()
})
export type FindingsLedgerEntry = z.infer<typeof FindingsLedgerEntrySchema>

export const FindingsLedgerArtifactSchema = z.object({
  version: z.literal(1).default(1),
  updatedAt: z.string(),
  targetMasterSha256: z.string().min(1),
  entries: z.array(FindingsLedgerEntrySchema)
})
export type FindingsLedgerArtifact = z.infer<typeof FindingsLedgerArtifactSchema>

// ── 02-decisions.json ──────────────────────────────────────────────────

export const ArchitecturalDecisionSchema = z.object({
  id: z.string().min(1), // D1..DN
  topic: z.string().min(1),
  chosenDesign: z.string().min(1),
  rejectedAlternatives: z.array(z.string()).default([]),
  rationale: z.string().min(1),
  sourceIds: z.array(z.string()).default([])
})
export type ArchitecturalDecision = z.infer<typeof ArchitecturalDecisionSchema>

export const DecisionsArtifactSchema = z.object({
  version: z.literal(1).default(1),
  updatedAt: z.string(),
  targetMasterSha256: z.string().min(1),
  executiveSummary: z.string().min(1),
  decisions: z.array(ArchitecturalDecisionSchema)
})
export type DecisionsArtifact = z.infer<typeof DecisionsArtifactSchema>

// ── 02-master-plan-review-YY.json ──────────────────────────────────────

export const RubricCheckItemSchema = z.object({
  criterion: z.string().min(1),
  passed: z.boolean(),
  notes: z.string().min(1)
})

export const AdoptionSpotCheckSchema = z.object({
  findingId: z.string().min(1),
  targetHeading: z.string().min(1),
  verifiedInSubstance: z.boolean(),
  notes: z.string().min(1)
})

export const MasterReviewArtifactSchema = z.object({
  version: z.literal(1).default(1),
  id: z.string().min(1), // M-R01..M-RMM
  createdAt: z.string(),
  passId: z.string().optional(),
  rubric: z.string().min(1),
  reviewerAgentId: z.string().min(1),
  configuredModel: z.string().min(1),
  reportedModel: z.string().optional(),
  modelSource: z.enum(['reported', 'configured']).default('configured'),
  family: ModelFamilySchema,
  briefSha256: z.string().min(1),
  targetSha256: z.string().min(1),
  diffSincePass1Sha256: z.string().optional(),
  inputNoteIds: z.array(z.string()).default([]),
  approved: z.boolean(),
  summary: z.string().min(1),
  rubricChecks: z.array(RubricCheckItemSchema).default([]),
  spotChecks: z.array(AdoptionSpotCheckSchema).default([]),
  blockingIssues: z.array(FindingSchema).default([]),
  nonBlockingNotes: z.array(z.string()).default([])
})
export type MasterReviewArtifact = z.infer<typeof MasterReviewArtifactSchema>

// ── 03-task-graph.json ─────────────────────────────────────────────────

/** The ID becomes part of a file name, so its format also keeps agent text out of paths. */
export const SubtaskIdSchema = z.string().regex(/^T\d{2,}$/, 'must be T and at least two digits, such as T01')

export const SubtaskNodeSchema = z.object({
  id: SubtaskIdSchema,
  slug: z.string().min(1),
  title: z.string().min(1),
  wave: z.number().int().min(0),
  isSharedContractWave0: z.boolean().default(false),
  dependsOn: z.array(z.string()).default([]),
  ownedPaths: z.array(z.string()).min(1),
  verifyCommands: z.array(z.string()).min(1),
  specMarkdown: z.string().min(1)
})
export type SubtaskNode = z.infer<typeof SubtaskNodeSchema>

/** A change that a human makes, because no builder may (such as agent settings). */
export const ManualWorkSchema = z.object({
  path: z.string().min(1),
  instructions: z.string().min(1)
})
export type ManualWork = z.infer<typeof ManualWorkSchema>

export const TaskGraphArtifactSchema = z.object({
  version: z.literal(1).default(1),
  generatedAt: z.string(),
  decomposerAgentId: z.string(),
  approvedMasterSha256: z.string().min(1),
  autoSerializedOverlaps: z
    .array(
      z.object({
        earlierSubtaskId: z.string(),
        laterSubtaskId: z.string(),
        overlappingPaths: z.array(z.string())
      })
    )
    .default([]),
  manualWork: z.array(ManualWorkSchema).optional(),
  /** Absent in graphs made before sizing targets existed. */
  sizing: z
    .object({
      targetSubtasks: TargetSubtasksSchema,
      /** Saved only when the graph exceeds the target. */
      justification: z.string().optional()
    })
    .optional(),
  subtasks: z.array(SubtaskNodeSchema).min(1)
})
export type TaskGraphArtifact = z.infer<typeof TaskGraphArtifactSchema>

// ── data/manifest.json (Pure artifact-and-hash registry — NO step cursor)

export const ProposalManifestRecordSchema = z.object({
  id: z.string().min(1), // P01..PNN
  path: z.string().min(1),
  sha256: z.string().min(1),
  briefSha256: z.string().min(1),
  createdAt: z.string(),
  agentId: z.string().min(1),
  configuredModel: z.string().min(1),
  reportedModel: z.string().optional(),
  modelSource: z.enum(['reported', 'configured']).default('configured'),
  family: ModelFamilySchema,
  status: z.enum(['active', 'inactive']).default('active'),
  blind: z.boolean(),
  blindnessViolated: z.boolean().default(false),
  outsideReads: z.array(z.string()).default([]),
  inputNoteIds: z.array(z.string()).default([]),
  basedOnIds: z.array(z.string()).default([])
})
export type ProposalManifestRecord = z.infer<typeof ProposalManifestRecordSchema>

export const ProposalReviewManifestRecordSchema = z.object({
  id: z.string().min(1), // P01-R01
  jsonPath: z.string().min(1),
  markdownPath: z.string().min(1),
  sha256: z.string().min(1),
  targetProposalId: z.string().min(1),
  targetSha256: z.string().min(1),
  briefSha256: z.string().min(1),
  createdAt: z.string(),
  reviewerAgentId: z.string().min(1),
  family: ModelFamilySchema,
  sameFamilyWarning: z.boolean().optional(),
  rubric: z.string().min(1)
})
export type ProposalReviewManifestRecord = z.infer<typeof ProposalReviewManifestRecordSchema>

export const RevisionCauseSchema = z.object({
  passId: z.string().min(1),
  reviewId: z.string().min(1)
})
export type RevisionCause = z.infer<typeof RevisionCauseSchema>

export const MasterHistoryEntrySchema = z.object({
  revision: z.number().int().min(1),
  sha256: z.string().min(1),
  briefSha256: z.string().min(1),
  historyPath: z.string().min(1),
  createdAt: z.string(),
  author: z.enum(['agent', 'human']),
  agentId: z.string().optional(),
  revisionCause: RevisionCauseSchema.optional(),
  inputNoteIds: z.array(z.string()).default([])
})
export type MasterHistoryEntry = z.infer<typeof MasterHistoryEntrySchema>

export const MasterPlanManifestRecordSchema = z.object({
  path: z.string().min(1),
  sha256: z.string().min(1),
  briefSha256: z.string().min(1),
  revision: z.number().int().min(1),
  updatedAt: z.string(),
  lastAuthor: z.enum(['agent', 'human']),
  agentId: z.string().optional(),
  revisionCause: RevisionCauseSchema.optional(),
  findingsLedgerPath: z.string().min(1),
  decisionsPath: z.string().min(1),
  history: z.array(MasterHistoryEntrySchema).default([])
})
export type MasterPlanManifestRecord = z.infer<typeof MasterPlanManifestRecordSchema>

export const MasterReviewManifestRecordSchema = z.object({
  id: z.string().min(1), // M-R01
  passId: z.string().optional(),
  rubric: z.string().min(1),
  jsonPath: z.string().min(1),
  markdownPath: z.string().min(1),
  sha256: z.string().min(1),
  targetSha256: z.string().min(1),
  briefSha256: z.string().min(1),
  reviewerAgentId: z.string().min(1),
  family: ModelFamilySchema,
  approved: z.boolean(),
  createdAt: z.string()
})
export type MasterReviewManifestRecord = z.infer<typeof MasterReviewManifestRecordSchema>

/**
 * Approval provenance (§5.2 seam #4): distinguishes human `"APPROVED"` from
 * machine `"APPROVED_AUTO"` (`--approve-if-clean`).
 */
export const ApprovalRecordSchema = z.object({
  status: z.enum(['APPROVED', 'APPROVED_AUTO']),
  approvedBy: z.string().min(1),
  approvedAt: z.string(),
  approvedSha256: z.string().min(1),
  passesVerifiedOnSha256: z.string().optional(),
  staleBriefAcknowledged: z.boolean().optional()
})
export type ApprovalRecord = z.infer<typeof ApprovalRecordSchema>

export const ConflictRecordSchema = z.object({
  target: z.string().min(1),
  expectedSha256: z.string().min(1),
  humanSha256: z.string().min(1),
  candidatePath: z.string().min(1),
  candidateFindingsLedgerPath: z.string().optional(),
  candidateDecisionsPath: z.string().optional(),
  detectedAt: z.string()
})
export type ConflictRecord = z.infer<typeof ConflictRecordSchema>

export const TaskResolutionRecordSchema = z.object({
  status: z.enum(['COMPLETED', 'CANCELLED']),
  resolvedBy: z.string().min(1),
  resolvedAt: z.string(),
  note: z.string().optional()
})
export type TaskResolutionRecord = z.infer<typeof TaskResolutionRecordSchema>

export const TaskManifestSchema = z.object({
  version: z.literal(1).default(1),
  slug: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
  workflow: z.string().min(1).optional(),
  preset: z.string().optional(),
  brief: z.object({
    path: z.string().min(1),
    sha256: z.string().min(1)
  }),
  context: z
    .object({
      path: z.string().min(1),
      sha256: z.string().min(1),
      headSha: z.string().nullable()
    })
    .optional(),
  clarifications: z
    .object({
      path: z.string().min(1),
      sha256: z.string().min(1),
      briefSha256: z.string().min(1)
    })
    .optional(),
  proposals: z.array(ProposalManifestRecordSchema).default([]),
  proposalReviews: z.array(ProposalReviewManifestRecordSchema).default([]),
  masterPlan: MasterPlanManifestRecordSchema.optional(),
  masterReviews: z.array(MasterReviewManifestRecordSchema).default([]),
  approval: ApprovalRecordSchema.optional(),
  conflict: ConflictRecordSchema.optional(),
  resolution: TaskResolutionRecordSchema.optional(),
  taskGraph: z
    .object({
      path: z.string().min(1),
      sha256: z.string().min(1),
      approvedMasterSha256: z.string().min(1),
      renderedSubtaskPaths: z.array(z.string())
    })
    .optional(),
  /** Pointer only: write-once records under `data/04-implementation/` are authoritative. */
  implementation: z
    .object({
      indexPath: z.string().min(1),
      sha256: z.string().min(1)
    })
    .optional()
})
export type TaskManifest = z.infer<typeof TaskManifestSchema>

// ── .smartflows/runtime.json ───────────────────────────────────────────

export const CommandKindSchema = z.enum([
  'plan',
  'clarify',
  'propose',
  'review-proposal',
  'review-master',
  'master',
  'approve',
  'split',
  'implement',
  'check'
])
export type CommandKind = z.infer<typeof CommandKindSchema>

export const InFlightRunRecordSchema = z.object({
  runId: z.string().min(1),
  command: CommandKindSchema,
  targetId: z.string().optional(),
  agents: z.array(z.string()).default([]),
  inputs: z.array(z.object({ path: z.string(), sha256: z.string() })).default([]),
  outputs: z.array(z.string()).default([]),
  pid: z.number().int(),
  processStartTime: z.string(),
  startedAt: z.string()
})
export type InFlightRunRecord = z.infer<typeof InFlightRunRecordSchema>

export const RunHistoryEntrySchema = z.object({
  runId: z.string(),
  command: CommandKindSchema,
  agents: z.array(z.string()).default([]),
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number().nonnegative(),
  status: z.enum(['completed', 'failed', 'cancelled', 'interrupted', 'conflict']),
  /** Process that ran the command. Absent in older history. */
  pid: z.number().int().optional(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  errorMessage: z.string().optional()
})

export const RuntimeStateSchema = z.object({
  version: z.literal(1).default(1),
  inFlight: z.array(InFlightRunRecordSchema).default([]),
  history: z.array(RunHistoryEntrySchema).default([])
})
export type RuntimeState = z.infer<typeof RuntimeStateSchema>
