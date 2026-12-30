import { z } from 'zod'
import { DEFAULT_TARGET_SUBTASKS } from './subtaskSizing'

export const CliProviderIdSchema = z.enum([
  'claude-code',
  'antigravity',
  'codex',
  'opencode',
  'fake'
])

export const ModelFamilySchema = z.enum([
  'anthropic',
  'google',
  'openai',
  'other'
])

export const EffortSchema = z.enum(['low', 'medium', 'high'])
export type Effort = z.infer<typeof EffortSchema>

export const PresetNameSchema = z.enum([
  'plan-standard',
  'plan-deep',
  'full-factory',
  'quick-build'
])
export type PresetName = z.infer<typeof PresetNameSchema>

export const PRESET_NAMES = PresetNameSchema.options

export const WORKFLOW_NAME_RE = /^[a-z0-9][a-z0-9-]{0,39}$/

const RESERVED_WORKFLOW_NAMES = new Set<string>([
  ...PRESET_NAMES,
  'constructor',
  'prototype'
])

export const WorkflowNameSchema = z
  .string()
  .regex(WORKFLOW_NAME_RE, 'Workflow name must match ^[a-z0-9][a-z0-9-]{0,39}$')
  .refine((name) => !RESERVED_WORKFLOW_NAMES.has(name), {
    message: 'Workflow name cannot be a built-in preset name, "constructor", or "prototype"'
  })

export const AgentConfigSchema = z.object({
  provider: CliProviderIdSchema,
  model: z.string().min(1),
  family: ModelFamilySchema,
  effort: EffortSchema.default('medium'),
  requireSubscriptionAuth: z.boolean().default(true)
}).strict()
export type AgentConfig = z.infer<typeof AgentConfigSchema>

export const ReviewersSelectorSchema = z.union([
  z.enum(['different-family', 'all-peers']),
  z.array(z.string().min(1)).min(1)
])
export type ReviewersSelector = z.infer<typeof ReviewersSelectorSchema>

export const ReviewPassConfigSchema = z.object({
  id: z.string().min(1),
  rubric: z.string().min(1),
  reviewers: ReviewersSelectorSchema,
  count: z.number().int().min(1).optional(),
  defaultReviseRounds: z.number().int().min(0)
}).strict()
export type ReviewPassConfig = z.infer<typeof ReviewPassConfigSchema>

/** Forward-ordered implementation factory slots (Phase 3). */
export const SANDBOX_BACKENDS = [
  'local',
  'auto',
  'docker',
  'tart',
  'bwrap',
  'relayrunner',
  'fake'
] as const
/** `unsafe-local` is the former name of `local` and stays valid in existing files. */
export const SandboxBackendSchema = z
  .enum([...SANDBOX_BACKENDS, 'unsafe-local'])
  .transform((backend) => (backend === 'unsafe-local' ? 'local' : backend))
export type SandboxBackend = z.infer<typeof SandboxBackendSchema>

export const ImplementationBuilderSchema = z.object({
  agent: z.string().min(1).default('claude-opus'),
  /** Keys are decimal wave numbers, values are agent IDs. */
  perWave: z.record(z.string().regex(/^(0|[1-9]\d*)$/), z.string().min(1)).default({}),
  /** Keys are subtask IDs, values are agent IDs. */
  perSubtask: z.record(z.string().min(1), z.string().min(1)).default({}),
  autoRepairRounds: z.number().int().min(0).default(2)
}).strict()
export type ImplementationBuilderConfig = z.infer<typeof ImplementationBuilderSchema>

export const ImplementationSetupSchema = z.object({
  timeoutMinutes: z.number().min(0.1).default(15),
  cacheKeyFiles: z.array(z.string().min(1)).default(['package.json', 'pnpm-lock.yaml']),
  cachePaths: z.array(z.string().min(1)).default(['node_modules']),
  lockfileCmd: z.string().min(1).nullable().default(null)
}).strict()
export type ImplementationSetupConfig = z.infer<typeof ImplementationSetupSchema>

export const ImplementationSandboxSchema = z.object({
  backend: SandboxBackendSchema.default('local'),
  image: z.string().min(1).nullable().default(null),
  maxConcurrent: z.number().int().min(1).default(2),
  cpus: z.number().int().min(1).default(4),
  memoryMb: z.number().int().min(256).default(8192),
  checkTimeoutMinutes: z.number().min(0.1).default(20),
  setupAllowedHosts: z.array(z.string().min(1)).default(['registry.npmjs.org']),
  hookAllowedHosts: z.array(z.string().min(1)).default([]),
  /** Deprecated and without effect. Still accepted, so that existing files stay valid. */
  allowUnsafeLocal: z
    .boolean()
    .optional()
    .transform(() => undefined)
}).strict()
export type ImplementationSandboxConfig = z.infer<typeof ImplementationSandboxSchema>

export const ImplementationIntegrationSchema = z.object({
  branchPrefix: z.string().min(1).default('smartflows/'),
  hotFiles: z
    .array(z.string().min(1))
    .default(['package.json', '**/package.json', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']),
  reviewWaves: z.enum(['every', 'final', 'multi-and-final']).default('every')
}).strict()
export type ImplementationIntegrationConfig = z.infer<typeof ImplementationIntegrationSchema>

export const ImplementationConfigSchema = z.object({
  enabled: z.boolean(),
  builder: ImplementationBuilderSchema,
  checks: z.array(z.string().min(1)),
  /** Slow checks that run only on the integrated result of the last wave. */
  finalChecks: z.array(z.string().min(1)).default([]),
  worktreeSetupCmd: z.string().min(1).nullable(),
  setup: ImplementationSetupSchema,
  codeReviewPasses: z.array(ReviewPassConfigSchema),
  integrationReviewPasses: z.array(ReviewPassConfigSchema),
  sandbox: ImplementationSandboxSchema,
  integration: ImplementationIntegrationSchema
}).strict()
export type ImplementationConfig = z.infer<typeof ImplementationConfigSchema>

/**
 * Every slot is optional. A supplied slot replaces the preset slot as a whole and
 * its missing fields take the schema defaults above, never preset values.
 */
export const RawImplementationConfigSchema = ImplementationConfigSchema.partial()
export type RawImplementationConfig = z.infer<typeof RawImplementationConfigSchema>

export const ClarifySlotSchema = z.object({
  enabled: z.boolean(),
  agent: z.string().min(1)
}).strict()

export const ProposalsSlotSchema = z.object({
  agents: z.array(z.string().min(1)).min(1),
  blind: z.boolean().default(true)
}).strict()

export const CrossReviewSlotSchema = z.object({
  reviewsPerProposal: z.union([z.number().int().min(0), z.literal('all-peers')]),
  policy: z.enum(['different-family', 'all-peers']).default('different-family'),
  rubric: z.string().min(1).default('builtin:cross-review')
}).strict()

/** Soft number of subtasks to aim for in a split. Exceeding it never fails anything. */
export const TargetSubtasksSchema = z
  .object({
    min: z.number().int().min(1),
    max: z.number().int().min(1)
  })
  .strict()
  .refine((t) => t.min <= t.max, {
    message: 'max must be greater than or equal to min',
    path: ['max']
  })

export const SynthesisSlotSchema = z.object({
  agent: z.string().min(1),
  decomposerAgent: z.string().min(1),
  allowAutoApproveForSplit: z.boolean().default(false),
  maxAutoRevisionsPerInvocation: z.number().int().min(0).optional(),
  targetSubtasks: TargetSubtasksSchema.default(() => ({ ...DEFAULT_TARGET_SUBTASKS }))
}).strict()

export const PlanningConfigPartialSchema = z.object({
  clarify: ClarifySlotSchema.optional(),
  proposals: ProposalsSlotSchema.optional(),
  crossReview: CrossReviewSlotSchema.optional(),
  synthesis: SynthesisSlotSchema.optional(),
  masterReviewPasses: z.array(ReviewPassConfigSchema).optional()
}).strict()

export const PlanningConfigSchema = z.object({
  clarify: ClarifySlotSchema,
  proposals: ProposalsSlotSchema,
  crossReview: CrossReviewSlotSchema,
  synthesis: SynthesisSlotSchema,
  masterReviewPasses: z.array(ReviewPassConfigSchema)
}).strict()
export type PlanningConfig = z.infer<typeof PlanningConfigSchema>

export const ConcurrencyConfigSchema = z.object({
  'claude-code': z.number().int().min(1).default(2),
  antigravity: z.number().int().min(1).default(2),
  codex: z.number().int().min(1).default(1),
  opencode: z.number().int().min(1).default(1),
  fake: z.number().int().min(1).default(16)
}).strict()
export type ConcurrencyConfig = z.infer<typeof ConcurrencyConfigSchema>

export const GitConfigSchema = z.object({
  autoCommit: z.boolean().default(false),
  ignoreIntermediateArtifacts: z.boolean().default(false)
}).strict()
export type GitConfig = z.infer<typeof GitConfigSchema>

export const SafetyConfigSchema = z.object({
  stepTimeoutMinutes: z.number().min(0.1).default(20),
  batchPauseAfterMinutes: z.number().min(1).default(90),
  confirmBatchAboveRuns: z.number().int().min(1).default(10),
  includeWorkingTreeInSnapshots: z.boolean().default(true)
}).strict()
export type SafetyConfig = z.infer<typeof SafetyConfigSchema>

export const ServerConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(4317),
  allowedHosts: z.array(z.string()).optional()
}).strict()
export type ServerConfig = z.infer<typeof ServerConfigSchema>

export const GithubTriggersSchema = z.object({
  label: z.string().min(1).nullable(),
  slashCommand: z.string().min(1).nullable()
}).strict()
export type GithubTriggersConfig = z.infer<typeof GithubTriggersSchema>

/**
 * Plain `z.object` (no `superRefine` / `ZodEffects`) so `.partial()` works in Zod 3.
 * Runtime & save-time safety invariants live in `src/schemas/githubSafety.ts`.
 */
export const GithubConfigBaseSchema = z.object({
  enabled: z.boolean(),
  repo: z.string().min(1).nullable(),
  remote: z.string().min(1),
  baseBranch: z.string().min(1).nullable(),
  pollIntervalSeconds: z.number().int().min(30),
  triggers: GithubTriggersSchema,
  allowedActors: z.array(z.string().min(1)),
  requireAllowlistedAuthor: z.boolean(),
  pollerHosts: z.array(z.string().min(1)),
  maxIntakesPerHour: z.number().int().min(1),
  maxConcurrentIssueTasks: z.number().int().min(1),
  branchPrefix: z.string().min(1),
  createDraftPr: z.boolean(),
  workbenchBaseUrl: z.string().min(1).nullable(),
  preset: PresetNameSchema.nullable(),
  workflow: z.string().min(1).nullable(),
  workflowLabels: z.record(z.string().min(1), z.string().min(1))
}).strict()
export type GithubConfig = z.infer<typeof GithubConfigBaseSchema>

export const RawGithubConfigSchema = GithubConfigBaseSchema.partial().extend({
  triggers: GithubTriggersSchema.partial().optional()
})
export type RawGithubConfig = z.infer<typeof RawGithubConfigSchema>

export const WorkflowImplementationIntegrationSchema = z.object({
  reviewWaves: z.enum(['every', 'final', 'multi-and-final'])
}).strict()
export type WorkflowImplementationIntegrationConfig = z.infer<
  typeof WorkflowImplementationIntegrationSchema
>

export const WorkflowImplementationConfigSchema = z.object({
  enabled: z.boolean().optional(),
  builder: ImplementationBuilderSchema.optional(),
  checks: z.array(z.string().min(1)).optional(),
  finalChecks: z.array(z.string().min(1)).optional(),
  codeReviewPasses: z.array(ReviewPassConfigSchema).optional(),
  integrationReviewPasses: z.array(ReviewPassConfigSchema).optional(),
  integration: WorkflowImplementationIntegrationSchema.optional()
}).strict()
export type WorkflowImplementationConfig = z.infer<typeof WorkflowImplementationConfigSchema>

export const WorkflowConfigSchema = z.object({
  extends: PresetNameSchema,
  description: z.string().optional(),
  agents: z.record(z.string(), AgentConfigSchema).optional(),
  fallbacks: z.record(z.string(), z.array(z.string())).optional(),
  planning: PlanningConfigPartialSchema.optional(),
  implementation: WorkflowImplementationConfigSchema.optional()
}).strict()
export type WorkflowConfig = z.infer<typeof WorkflowConfigSchema>

/**
 * User-authored `smartflows.json` input schema. Any omitted top-level slot falls
 * back to the selected `preset` template; any provided `planning.<slot>` replaces
 * that preset slot as a whole (§4.1 unambiguous slot-override rule).
 */
export const RawSmartFlowsConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1).default(1),
  tasksDir: z.string().min(1).optional(),
  preset: PresetNameSchema.optional(),
  defaultWorkflow: z.string().min(1).optional(),
  workflows: z.record(WorkflowNameSchema, WorkflowConfigSchema).optional(),
  agents: z.record(z.string(), AgentConfigSchema).optional(),
  fallbacks: z.record(z.string(), z.array(z.string())).optional(),
  planning: PlanningConfigPartialSchema.optional(),
  implementation: RawImplementationConfigSchema.optional(),
  concurrency: ConcurrencyConfigSchema.partial().optional(),
  git: GitConfigSchema.partial().optional(),
  safety: SafetyConfigSchema.partial().optional(),
  server: ServerConfigSchema.partial().optional(),
  github: RawGithubConfigSchema.optional()
}).strict()
export type RawSmartFlowsConfig = z.infer<typeof RawSmartFlowsConfigSchema>

export const EffectiveSmartFlowsConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1),
  tasksDir: z.string().min(1),
  preset: PresetNameSchema,
  agents: z.record(z.string(), AgentConfigSchema),
  fallbacks: z.record(z.string(), z.array(z.string())),
  planning: PlanningConfigSchema,
  implementation: ImplementationConfigSchema,
  concurrency: ConcurrencyConfigSchema,
  git: GitConfigSchema,
  safety: SafetyConfigSchema,
  server: ServerConfigSchema,
  github: GithubConfigBaseSchema
}).strict()
export type EffectiveSmartFlowsConfig = z.infer<typeof EffectiveSmartFlowsConfigSchema>
