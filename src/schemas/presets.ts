import {
  EffectiveSmartFlowsConfigSchema,
  ImplementationBuilderSchema,
  ImplementationIntegrationSchema,
  ImplementationSandboxSchema,
  ImplementationSetupSchema,
  RawSmartFlowsConfigSchema,
  type AgentConfig,
  type EffectiveSmartFlowsConfig,
  type Effort,
  type ImplementationConfig,
  type PresetName,
  type RawSmartFlowsConfig
} from './config'
import { DEFAULT_TARGET_SUBTASKS } from './subtaskSizing'
import {
  defaultWorkflowName,
  flattenWorkflow,
  workflowNames,
  type WorkflowChoice
} from './workflowLayers'

export function buildDefaultAgents(effort: Effort = 'medium'): Record<string, AgentConfig> {
  return {
    'claude-opus': {
      provider: 'claude-code',
      model: 'opus',
      family: 'anthropic',
      effort,
      requireSubscriptionAuth: true
    },
    'agy-gemini': {
      provider: 'antigravity',
      model: `gemini-4-neon-${effort}`,
      family: 'google',
      effort,
      requireSubscriptionAuth: true
    },
    codex: {
      provider: 'codex',
      model: 'gpt-5.3-codex',
      family: 'openai',
      effort,
      requireSubscriptionAuth: true
    },
    opencode: {
      provider: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
      family: 'other',
      effort,
      requireSubscriptionAuth: true
    }
  }
}

export const DEFAULT_AGENTS: Record<string, AgentConfig> = buildDefaultAgents('medium')

export const DEFAULT_FALLBACKS: Record<string, string[]> = {
  codex: ['opencode', 'agy-gemini', 'claude-opus'],
  opencode: ['agy-gemini', 'claude-opus', 'codex'],
  'agy-gemini': ['claude-opus', 'opencode', 'codex'],
  'claude-opus': ['agy-gemini', 'opencode', 'codex']
}

function buildImplementationDefaults(
  overrides: Partial<ImplementationConfig> = {}
): ImplementationConfig {
  return {
    enabled: false,
    builder: ImplementationBuilderSchema.parse({}),
    checks: [],
    finalChecks: [],
    worktreeSetupCmd: null,
    setup: ImplementationSetupSchema.parse({}),
    codeReviewPasses: [],
    integrationReviewPasses: [],
    sandbox: ImplementationSandboxSchema.parse({}),
    integration: ImplementationIntegrationSchema.parse({}),
    ...overrides
  }
}

const CODE_REVIEW_PASS = {
  id: 'code-review',
  rubric: 'builtin:code-review',
  reviewers: 'different-family' as const,
  count: 1,
  defaultReviseRounds: 1
}

const INTEGRATION_REVIEW_PASS = {
  id: 'integration-review',
  rubric: 'builtin:integration-review',
  reviewers: 'different-family' as const,
  count: 1,
  defaultReviseRounds: 1
}

const BASE_SHARED = {
  $schema: './schemas/smartflows.schema.json',
  version: 1 as const,
  tasksDir: 'tasks',
  agents: DEFAULT_AGENTS,
  fallbacks: DEFAULT_FALLBACKS,
  implementation: buildImplementationDefaults(),
  concurrency: {
    'claude-code': 2,
    antigravity: 2,
    codex: 1,
    opencode: 1,
    fake: 16
  },
  git: {
    autoCommit: false,
    ignoreIntermediateArtifacts: false
  },
  safety: {
    stepTimeoutMinutes: 20,
    batchPauseAfterMinutes: 90,
    confirmBatchAboveRuns: 10,
    includeWorkingTreeInSnapshots: true
  },
  server: {
    host: '127.0.0.1',
    port: 4317
  },
  github: {
    enabled: false,
    repo: null,
    remote: 'origin',
    baseBranch: null,
    pollIntervalSeconds: 60,
    triggers: {
      label: 'smartflows:plan',
      slashCommand: '/smartflows plan'
    },
    allowedActors: [],
    requireAllowlistedAuthor: true,
    pollerHosts: [],
    maxIntakesPerHour: 4,
    maxConcurrentIssueTasks: 1,
    branchPrefix: 'smartflows/',
    createDraftPr: true,
    workbenchBaseUrl: null,
    preset: null,
    workflow: null,
    workflowLabels: {}
  }
}

export const BUILTIN_PRESETS: Record<PresetName, EffectiveSmartFlowsConfig> = {
  'plan-standard': {
    ...BASE_SHARED,
    preset: 'plan-standard',
    planning: {
      clarify: { enabled: true, agent: 'claude-opus' },
      proposals: {
        agents: ['claude-opus', 'agy-gemini'],
        blind: true
      },
      crossReview: {
        reviewsPerProposal: 1,
        policy: 'different-family',
        rubric: 'builtin:cross-review'
      },
      synthesis: {
        agent: 'claude-opus',
        decomposerAgent: 'claude-opus',
        allowAutoApproveForSplit: false,
        maxAutoRevisionsPerInvocation: 2,
        targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }
      },
      masterReviewPasses: [
        {
          id: 'sufficiency',
          rubric: 'builtin:plan-sufficiency',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        }
      ]
    }
  },
  'plan-deep': {
    ...BASE_SHARED,
    preset: 'plan-deep',
    agents: buildDefaultAgents('high'),
    planning: {
      clarify: { enabled: true, agent: 'claude-opus' },
      proposals: {
        agents: ['claude-opus', 'agy-gemini', 'opencode'],
        blind: true
      },
      crossReview: {
        reviewsPerProposal: 'all-peers',
        policy: 'all-peers',
        rubric: 'builtin:cross-review'
      },
      synthesis: {
        agent: 'claude-opus',
        decomposerAgent: 'claude-opus',
        allowAutoApproveForSplit: false,
        maxAutoRevisionsPerInvocation: 4,
        targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }
      },
      masterReviewPasses: [
        {
          id: 'sufficiency',
          rubric: 'builtin:plan-sufficiency',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        },
        {
          id: 'security',
          rubric: 'builtin:security',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        }
      ]
    }
  },
  'full-factory': {
    ...BASE_SHARED,
    preset: 'full-factory',
    agents: buildDefaultAgents('high'),
    implementation: buildImplementationDefaults({
      enabled: true,
      codeReviewPasses: [
        CODE_REVIEW_PASS,
        {
          id: 'security',
          rubric: 'builtin:security',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        }
      ],
      integrationReviewPasses: [INTEGRATION_REVIEW_PASS]
    }),
    planning: {
      clarify: { enabled: true, agent: 'claude-opus' },
      proposals: {
        agents: ['claude-opus', 'agy-gemini', 'opencode'],
        blind: true
      },
      crossReview: {
        reviewsPerProposal: 'all-peers',
        policy: 'all-peers',
        rubric: 'builtin:cross-review'
      },
      synthesis: {
        agent: 'claude-opus',
        decomposerAgent: 'claude-opus',
        allowAutoApproveForSplit: false,
        maxAutoRevisionsPerInvocation: 4,
        targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }
      },
      masterReviewPasses: [
        {
          id: 'sufficiency',
          rubric: 'builtin:plan-sufficiency',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        },
        {
          id: 'security',
          rubric: 'builtin:security',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        }
      ]
    }
  },
  'quick-build': {
    ...BASE_SHARED,
    preset: 'quick-build',
    implementation: buildImplementationDefaults({
      enabled: true,
      codeReviewPasses: [CODE_REVIEW_PASS],
      integrationReviewPasses: [INTEGRATION_REVIEW_PASS],
      integration: ImplementationIntegrationSchema.parse({ reviewWaves: 'final' })
    }),
    planning: {
      clarify: { enabled: false, agent: 'claude-opus' },
      proposals: {
        agents: ['claude-opus', 'agy-gemini'],
        blind: true
      },
      crossReview: {
        reviewsPerProposal: 1,
        policy: 'different-family',
        rubric: 'builtin:cross-review'
      },
      synthesis: {
        agent: 'claude-opus',
        decomposerAgent: 'claude-opus',
        allowAutoApproveForSplit: false,
        maxAutoRevisionsPerInvocation: 1,
        targetSubtasks: { ...DEFAULT_TARGET_SUBTASKS }
      },
      masterReviewPasses: [
        {
          id: 'sufficiency',
          rubric: 'builtin:plan-sufficiency',
          reviewers: 'different-family',
          count: 1,
          defaultReviseRounds: 1
        }
      ]
    }
  }
}

export function getPresetTemplate(preset: PresetName = 'plan-standard'): EffectiveSmartFlowsConfig {
  return structuredClone(BUILTIN_PRESETS[preset])
}

export class UnknownWorkflowError extends Error {
  readonly workflowName: string
  readonly validNames: string[]

  constructor(workflowName: string, validNames: string[]) {
    super(`Unknown workflow '${workflowName}'. Valid workflows: ${validNames.join(', ')}`)
    this.name = 'UnknownWorkflowError'
    this.workflowName = workflowName
    this.validNames = [...validNames]
  }
}

export class WorkflowUnavailableError extends Error {
  readonly workflowName: string
  readonly reason: string
  readonly path?: string

  constructor(workflowName: string, reason: string, path?: string) {
    super(`Workflow '${workflowName}' is unavailable: ${reason}`)
    this.name = 'WorkflowUnavailableError'
    this.workflowName = workflowName
    this.reason = reason
    if (path !== undefined) this.path = path
  }
}

export interface ResolvedWorkflow {
  choice: WorkflowChoice
  name: string
  basePreset: PresetName
  config: EffectiveSmartFlowsConfig
}

class AgentReferenceError extends Error {
  readonly path: string

  constructor(where: string, id: string, known: Set<string>) {
    super(`Config error: ${where} references unknown agent '${id}'. Defined agents: ${[...known].join(', ')}`)
    this.name = 'AgentReferenceError'
    this.path = where
  }
}

/**
 * Resolves a project `smartflows.json` plus a task's workflow choice (`null` to
 * follow the project, or a named preset / project workflow) into an effective
 * configuration.
 */
export function resolveWorkflow(
  rawInput?: unknown,
  choice: WorkflowChoice = null
): ResolvedWorkflow {
  const raw: RawSmartFlowsConfig = RawSmartFlowsConfigSchema.parse(rawInput ?? { version: 1 })
  const validNames = workflowNames(raw, BUILTIN_PRESETS)
  const name = choice === null ? defaultWorkflowName(raw) : choice

  const isPreset = Object.hasOwn(BUILTIN_PRESETS, name)
  const isCustom = Boolean(raw.workflows && Object.hasOwn(raw.workflows, name))
  if (!isPreset && !isCustom) {
    throw new UnknownWorkflowError(name, validNames)
  }

  const basePreset: PresetName = isCustom ? raw.workflows![name]!.extends : (name as PresetName)
  const flattened = flattenWorkflow(raw, choice, BUILTIN_PRESETS)
  const flatRaw: RawSmartFlowsConfig = RawSmartFlowsConfigSchema.parse(flattened)

  try {
    const config = resolvePlainRawConfig(flatRaw, basePreset)
    return { choice, name, basePreset, config }
  } catch (err) {
    if (err instanceof AgentReferenceError) {
      throw new WorkflowUnavailableError(name, err.message, err.path)
    }
    if (err instanceof WorkflowUnavailableError || err instanceof UnknownWorkflowError) {
      throw err
    }
    throw new WorkflowUnavailableError(name, err instanceof Error ? err.message : String(err))
  }
}

/**
 * Resolves user `smartflows.json` over its chosen preset template (or `defaultWorkflow`).
 *
 * Enforces §4.1 Unambiguous Slot Override Rule:
 * Any top-level slot specified under `planning` (`clarify`, `proposals`,
 * `crossReview`, `synthesis`, `masterReviewPasses`) replaces that preset slot
 * as a whole — arrays replace cleanly and are never implicitly merged.
 */
export function resolveEffectiveConfig(rawInput?: unknown): EffectiveSmartFlowsConfig {
  return resolveWorkflow(rawInput, null).config
}

function resolvePlainRawConfig(
  raw: RawSmartFlowsConfig,
  presetName: PresetName
): EffectiveSmartFlowsConfig {
  const preset = getPresetTemplate(presetName)

  const agents = raw.agents ? structuredClone(raw.agents) : preset.agents
  const fallbacks = raw.fallbacks ? structuredClone(raw.fallbacks) : preset.fallbacks

  const masterReviewPasses =
    raw.planning?.masterReviewPasses !== undefined
      ? structuredClone(raw.planning.masterReviewPasses)
      : preset.planning.masterReviewPasses

  const sumReviseRounds = masterReviewPasses.reduce((acc, p) => acc + p.defaultReviseRounds, 0)
  const synthesisBase =
    raw.planning?.synthesis !== undefined
      ? structuredClone(raw.planning.synthesis)
      : preset.planning.synthesis

  const synthesis = {
    ...synthesisBase,
    maxAutoRevisionsPerInvocation:
      synthesisBase.maxAutoRevisionsPerInvocation ?? Math.max(1, sumReviseRounds)
  }

  const effective: EffectiveSmartFlowsConfig = {
    ...(raw.$schema ? { $schema: raw.$schema } : preset.$schema ? { $schema: preset.$schema } : {}),
    version: 1,
    tasksDir: raw.tasksDir ?? preset.tasksDir,
    preset: presetName,
    agents,
    fallbacks,
    planning: {
      clarify:
        raw.planning?.clarify !== undefined
          ? structuredClone(raw.planning.clarify)
          : preset.planning.clarify,
      proposals:
        raw.planning?.proposals !== undefined
          ? structuredClone(raw.planning.proposals)
          : preset.planning.proposals,
      crossReview:
        raw.planning?.crossReview !== undefined
          ? structuredClone(raw.planning.crossReview)
          : preset.planning.crossReview,
      synthesis,
      masterReviewPasses
    },
    // Whole-slot replacement: parsed raw slots already carry schema defaults.
    implementation: {
      ...preset.implementation,
      ...definedSlots(raw.implementation)
    },
    concurrency: {
      ...preset.concurrency,
      ...(raw.concurrency ?? {})
    },
    git: {
      ...preset.git,
      ...(raw.git ?? {})
    },
    safety: {
      ...preset.safety,
      ...(raw.safety ?? {})
    },
    server: {
      ...preset.server,
      ...(raw.server ?? {})
    },
    github: {
      ...preset.github,
      ...(raw.github ?? {}),
      workflow:
        raw.github && 'workflow' in raw.github
          ? raw.github.workflow ?? null
          : preset.github.workflow,
      workflowLabels:
        raw.github?.workflowLabels !== undefined
          ? structuredClone(raw.github.workflowLabels)
          : structuredClone(preset.github.workflowLabels),
      triggers: {
        label:
          raw.github?.triggers && 'label' in raw.github.triggers
            ? raw.github.triggers.label ?? null
            : preset.github.triggers.label,
        slashCommand:
          raw.github?.triggers && 'slashCommand' in raw.github.triggers
            ? raw.github.triggers.slashCommand ?? null
            : preset.github.triggers.slashCommand
      }
    }
  }

  const parsed = EffectiveSmartFlowsConfigSchema.parse(effective)
  validateAgentReferences(parsed)
  return parsed
}

function definedSlots<T extends object>(slots: T | undefined): Partial<T> {
  return Object.fromEntries(
    Object.entries(structuredClone(slots ?? {})).filter(([, v]) => v !== undefined)
  ) as Partial<T>
}

function validateAgentReferences(cfg: EffectiveSmartFlowsConfig): void {
  const known = new Set(Object.keys(cfg.agents))
  const check = (id: string, where: string): void => {
    if (!known.has(id)) {
      throw new AgentReferenceError(where, id, known)
    }
  }

  if (cfg.planning.clarify.enabled) {
    check(cfg.planning.clarify.agent, 'planning.clarify.agent')
  }
  for (const a of cfg.planning.proposals.agents) {
    check(a, 'planning.proposals.agents')
  }
  check(cfg.planning.synthesis.agent, 'planning.synthesis.agent')
  check(cfg.planning.synthesis.decomposerAgent, 'planning.synthesis.decomposerAgent')

  for (const pass of cfg.planning.masterReviewPasses) {
    if (Array.isArray(pass.reviewers)) {
      for (const r of pass.reviewers) {
        check(r, `planning.masterReviewPasses[${pass.id}].reviewers`)
      }
    }
  }

  const impl = cfg.implementation
  if (!impl.enabled) return
  check(impl.builder.agent, 'implementation.builder.agent')
  for (const [wave, id] of Object.entries(impl.builder.perWave)) {
    check(id, `implementation.builder.perWave[${wave}]`)
  }
  for (const [subtaskId, id] of Object.entries(impl.builder.perSubtask)) {
    check(id, `implementation.builder.perSubtask[${subtaskId}]`)
  }
  for (const slot of ['codeReviewPasses', 'integrationReviewPasses'] as const) {
    for (const pass of impl[slot]) {
      if (!Array.isArray(pass.reviewers)) continue
      for (const r of pass.reviewers) check(r, `implementation.${slot}[${pass.id}].reviewers`)
    }
  }
}
