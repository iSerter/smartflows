import { z } from 'zod'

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

export const AgentConfigSchema = z.object({
  provider: CliProviderIdSchema,
  model: z.string().min(1),
  family: ModelFamilySchema,
  effort: EffortSchema.default('medium'),
  requireSubscriptionAuth: z.boolean().default(true)
})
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
})
export type ReviewPassConfig = z.infer<typeof ReviewPassConfigSchema>

export const ClarifySlotSchema = z.object({
  enabled: z.boolean(),
  agent: z.string().min(1)
})

export const SuggestionsSlotSchema = z.object({
  agents: z.array(z.string().min(1)).min(1),
  blind: z.boolean().default(true)
})

export const CrossReviewSlotSchema = z.object({
  reviewsPerSuggestion: z.union([z.number().int().min(0), z.literal('all-peers')]),
  policy: z.enum(['different-family', 'all-peers']).default('different-family'),
  rubric: z.string().min(1).default('builtin:cross-review')
})

export const SynthesisSlotSchema = z.object({
  agent: z.string().min(1),
  decomposerAgent: z.string().min(1),
  allowAutoApproveForSplit: z.boolean().default(false),
  maxAutoRevisionsPerInvocation: z.number().int().min(0).optional()
})

export const PlanningConfigPartialSchema = z.object({
  clarify: ClarifySlotSchema.optional(),
  suggestions: SuggestionsSlotSchema.optional(),
  crossReview: CrossReviewSlotSchema.optional(),
  synthesis: SynthesisSlotSchema.optional(),
  masterReviewPasses: z.array(ReviewPassConfigSchema).optional()
})

export const PlanningConfigSchema = z.object({
  clarify: ClarifySlotSchema,
  suggestions: SuggestionsSlotSchema,
  crossReview: CrossReviewSlotSchema,
  synthesis: SynthesisSlotSchema,
  masterReviewPasses: z.array(ReviewPassConfigSchema)
})
export type PlanningConfig = z.infer<typeof PlanningConfigSchema>

export const ConcurrencyConfigSchema = z.object({
  'claude-code': z.number().int().min(1).default(2),
  antigravity: z.number().int().min(1).default(2),
  codex: z.number().int().min(1).default(1),
  opencode: z.number().int().min(1).default(1),
  fake: z.number().int().min(1).default(16)
})
export type ConcurrencyConfig = z.infer<typeof ConcurrencyConfigSchema>

export const GitConfigSchema = z.object({
  autoCommit: z.boolean().default(false),
  ignoreIntermediateArtifacts: z.boolean().default(false)
})
export type GitConfig = z.infer<typeof GitConfigSchema>

export const SafetyConfigSchema = z.object({
  stepTimeoutMinutes: z.number().min(0.1).default(20),
  batchPauseAfterMinutes: z.number().min(1).default(90),
  confirmBatchAboveRuns: z.number().int().min(1).default(10),
  includeWorkingTreeInSnapshots: z.boolean().default(true)
})
export type SafetyConfig = z.infer<typeof SafetyConfigSchema>

export const ServerConfigSchema = z.object({
  host: z.string().default('127.0.0.1'),
  port: z.number().int().min(1).max(65535).default(4317),
  allowedHosts: z.array(z.string()).optional()
})
export type ServerConfig = z.infer<typeof ServerConfigSchema>

export const GithubTriggersSchema = z.object({
  label: z.string().min(1).nullable(),
  slashCommand: z.string().min(1).nullable()
})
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
  preset: PresetNameSchema.nullable()
})
export type GithubConfig = z.infer<typeof GithubConfigBaseSchema>

export const RawGithubConfigSchema = GithubConfigBaseSchema.partial().extend({
  triggers: GithubTriggersSchema.partial().optional()
})
export type RawGithubConfig = z.infer<typeof RawGithubConfigSchema>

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
  agents: z.record(z.string(), AgentConfigSchema).optional(),
  fallbacks: z.record(z.string(), z.array(z.string())).optional(),
  planning: PlanningConfigPartialSchema.optional(),
  concurrency: ConcurrencyConfigSchema.partial().optional(),
  git: GitConfigSchema.partial().optional(),
  safety: SafetyConfigSchema.partial().optional(),
  server: ServerConfigSchema.partial().optional(),
  github: RawGithubConfigSchema.optional()
})
export type RawSmartFlowsConfig = z.infer<typeof RawSmartFlowsConfigSchema>

export const EffectiveSmartFlowsConfigSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1),
  tasksDir: z.string().min(1),
  preset: PresetNameSchema,
  agents: z.record(z.string(), AgentConfigSchema),
  fallbacks: z.record(z.string(), z.array(z.string())),
  planning: PlanningConfigSchema,
  concurrency: ConcurrencyConfigSchema,
  git: GitConfigSchema,
  safety: SafetyConfigSchema,
  server: ServerConfigSchema,
  github: GithubConfigBaseSchema
})
export type EffectiveSmartFlowsConfig = z.infer<typeof EffectiveSmartFlowsConfigSchema>
