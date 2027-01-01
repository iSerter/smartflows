import { describe, expect, it } from 'vitest'
import { PRESET_NAMES, RawSmartFlowsConfigSchema } from './config'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveEffectiveConfig,
  resolveWorkflow
} from './presets'
import { describeWorkflows } from './workflowCatalog'
import {
  choiceFromLegacyPreset,
  defaultWorkflowName,
  flattenWorkflow,
  workflowNames
} from './workflowLayers'

const customPass = (id: string, rubric = 'builtin:security') => ({
  id,
  rubric,
  reviewers: 'different-family' as const,
  count: 1,
  defaultReviseRounds: 1
})

describe('workflowLayers precedence table', () => {
  const projectAgents = {
    'claude-opus': { provider: 'claude-code' as const, model: 'opus', family: 'anthropic' as const, effort: 'low' as const },
    'agy-gemini': { provider: 'antigravity' as const, model: 'gemini', family: 'google' as const, effort: 'low' as const },
    codex: { provider: 'codex' as const, model: 'gpt', family: 'openai' as const, effort: 'low' as const },
    opencode: { provider: 'opencode' as const, model: 'oc', family: 'other' as const, effort: 'low' as const }
  }
  const wfAgents = {
    'claude-opus': { provider: 'claude-code' as const, model: 'opus-wf', family: 'anthropic' as const, effort: 'high' as const },
    'agy-gemini': { provider: 'antigravity' as const, model: 'gemini-wf', family: 'google' as const, effort: 'high' as const }
  }

  const baseProject = {
    version: 1 as const,
    preset: 'plan-standard' as const,
    agents: projectAgents,
    fallbacks: { 'claude-opus': ['codex'] },
    planning: {
      clarify: { enabled: false, agent: 'codex' },
      proposals: { agents: ['codex'], blind: false },
      crossReview: { reviewsPerProposal: 0, policy: 'all-peers' as const, rubric: 'custom:cr' },
      synthesis: { agent: 'codex', decomposerAgent: 'codex', maxAutoRevisionsPerInvocation: 7 },
      masterReviewPasses: [customPass('proj-master')]
    },
    implementation: {
      enabled: true,
      builder: { agent: 'codex', autoRepairRounds: 5 },
      checks: ['pnpm proj-check'],
      worktreeSetupCmd: 'pnpm install',
      setup: { timeoutMinutes: 30 },
      codeReviewPasses: [customPass('proj-code')],
      integrationReviewPasses: [customPass('proj-int')],
      sandbox: { backend: 'docker' as const, cpus: 8 },
      integration: {
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        reviewWaves: 'final' as const
      }
    },
    workflows: {
      minimal: {
        extends: 'plan-deep' as const,
        description: 'Inherits base preset process, takes project facts'
      },
      custom: {
        extends: 'full-factory' as const,
        description: 'Overrides selected workflow slots',
        agents: wfAgents,
        fallbacks: { 'claude-opus': ['agy-gemini'] },
        planning: {
          clarify: { enabled: true, agent: 'agy-gemini' },
          proposals: { agents: ['claude-opus', 'agy-gemini'], blind: true },
          masterReviewPasses: [customPass('wf-master')]
        },
        implementation: {
          enabled: false,
          builder: { agent: 'agy-gemini', autoRepairRounds: 1 },
          checks: ['pnpm wf-check'],
          codeReviewPasses: [customPass('wf-code')],
          integrationReviewPasses: [customPass('wf-int')],
          integration: { reviewWaves: 'final' as const }
        }
      }
    }
  }

  it.each([
    {
      label: 'follows project (default preset): applies all project facts and process slots',
      raw: baseProject,
      choice: null,
      expectation: {
        basePreset: 'plan-standard',
        agentModel: 'opus',
        fallbacks: { 'claude-opus': ['codex'] },
        clarify: { enabled: false, agent: 'codex' },
        proposalsAgents: ['codex'],
        crossReviewRubric: 'custom:cr',
        synthesisAgent: 'codex',
        masterPassIds: ['proj-master'],
        implEnabled: true,
        builderAgent: 'codex',
        checks: ['pnpm proj-check'],
        worktreeSetupCmd: 'pnpm install',
        setupTimeout: 30,
        sandboxCpus: 8,
        codePassIds: ['proj-code'],
        intPassIds: ['proj-int'],
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        reviewWaves: 'final'
      }
    },
    {
      label: 'follows project with named default workflow: project process applies where workflow omits it, workflow wins where set',
      raw: { ...baseProject, defaultWorkflow: 'custom' },
      choice: null,
      expectation: {
        basePreset: 'full-factory',
        agentModel: 'opus-wf',
        fallbacks: { 'claude-opus': ['agy-gemini'] },
        clarify: { enabled: true, agent: 'agy-gemini' },
        proposalsAgents: ['claude-opus', 'agy-gemini'],
        // custom omits crossReview and synthesis, so project's process overrides apply!
        crossReviewRubric: 'custom:cr',
        synthesisAgent: 'codex',
        masterPassIds: ['wf-master'],
        implEnabled: false,
        builderAgent: 'agy-gemini',
        checks: ['pnpm wf-check'],
        worktreeSetupCmd: 'pnpm install',
        setupTimeout: 30,
        sandboxCpus: 8,
        codePassIds: ['wf-code'],
        intPassIds: ['wf-int'],
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        reviewWaves: 'final'
      }
    },
    {
      label: 'names a built-in preset (plan-deep): keeps project facts, ignores project process (no build)',
      raw: baseProject,
      choice: 'plan-deep',
      expectation: {
        basePreset: 'plan-deep',
        agentModel: 'opus',
        fallbacks: { 'claude-opus': ['codex'] },
        clarify: { enabled: true, agent: 'claude-opus' },
        proposalsAgents: ['claude-opus', 'agy-gemini', 'opencode'],
        crossReviewRubric: 'builtin:cross-review',
        synthesisAgent: 'claude-opus',
        masterPassIds: ['sufficiency', 'security'],
        implEnabled: false,
        builderAgent: 'codex',
        checks: ['pnpm proj-check'],
        worktreeSetupCmd: 'pnpm install',
        setupTimeout: 30,
        sandboxCpus: 8,
        codePassIds: [],
        intPassIds: [],
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        // project reviewWaves ('final') is ignored; plan-deep base preset has 'every'
        reviewWaves: 'every'
      }
    },
    {
      label: 'names a custom workflow (minimal): keeps project facts, ignores project process',
      raw: baseProject,
      choice: 'minimal',
      expectation: {
        basePreset: 'plan-deep',
        agentModel: 'opus',
        fallbacks: { 'claude-opus': ['codex'] },
        clarify: { enabled: true, agent: 'claude-opus' },
        proposalsAgents: ['claude-opus', 'agy-gemini', 'opencode'],
        crossReviewRubric: 'builtin:cross-review',
        synthesisAgent: 'claude-opus',
        masterPassIds: ['sufficiency', 'security'],
        implEnabled: false,
        builderAgent: 'codex',
        checks: ['pnpm proj-check'],
        worktreeSetupCmd: 'pnpm install',
        setupTimeout: 30,
        sandboxCpus: 8,
        codePassIds: [],
        intPassIds: [],
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        reviewWaves: 'every'
      }
    },
    {
      label: 'names a custom workflow (custom) even when it is defaultWorkflow: ignores project process slots',
      raw: { ...baseProject, defaultWorkflow: 'custom' },
      choice: 'custom',
      expectation: {
        basePreset: 'full-factory',
        agentModel: 'opus-wf',
        fallbacks: { 'claude-opus': ['agy-gemini'] },
        clarify: { enabled: true, agent: 'agy-gemini' },
        proposalsAgents: ['claude-opus', 'agy-gemini'],
        // Unlike choice: null, project's crossReview and synthesis are ignored here!
        crossReviewRubric: 'builtin:cross-review',
        synthesisAgent: 'claude-opus',
        masterPassIds: ['wf-master'],
        implEnabled: false,
        builderAgent: 'agy-gemini',
        checks: ['pnpm wf-check'],
        worktreeSetupCmd: 'pnpm install',
        setupTimeout: 30,
        sandboxCpus: 8,
        codePassIds: ['wf-code'],
        intPassIds: ['wf-int'],
        branchPrefix: 'proj/',
        hotFiles: ['proj.lock'],
        reviewWaves: 'final'
      }
    }
  ])('$label', ({ raw, choice, expectation }) => {
    const flat = flattenWorkflow(raw, choice, BUILTIN_PRESETS)
    expect('workflows' in flat).toBe(false)
    expect('defaultWorkflow' in flat).toBe(false)

    // Note: when custom overrides agents to only claude-opus + agy-gemini, synthesisAgent 'codex'
    // on choice: null would fail agent ref check if codex isn't in wfAgents.
    const adjustedRaw =
      choice === null && (raw as any).defaultWorkflow === 'custom'
        ? {
            ...raw,
            workflows: {
              ...raw.workflows,
              custom: {
                ...raw.workflows.custom,
                agents: { ...wfAgents, codex: projectAgents.codex }
              }
            }
          }
        : raw

    const resolved = resolveWorkflow(adjustedRaw, choice)
    expect(resolved.basePreset).toBe(expectation.basePreset)
    expect(resolved.config.agents['claude-opus']!.model).toBe(expectation.agentModel)
    expect(resolved.config.fallbacks).toEqual(expectation.fallbacks)
    expect(resolved.config.planning.clarify).toEqual(expectation.clarify)
    expect(resolved.config.planning.proposals.agents).toEqual(expectation.proposalsAgents)
    expect(resolved.config.planning.crossReview.rubric).toBe(expectation.crossReviewRubric)
    expect(resolved.config.planning.synthesis.agent).toBe(expectation.synthesisAgent)
    expect(resolved.config.planning.masterReviewPasses.map((p) => p.id)).toEqual(
      expectation.masterPassIds
    )
    expect(resolved.config.implementation.enabled).toBe(expectation.implEnabled)
    expect(resolved.config.implementation.builder.agent).toBe(expectation.builderAgent)
    expect(resolved.config.implementation.checks).toEqual(expectation.checks)
    expect(resolved.config.implementation.worktreeSetupCmd).toBe(expectation.worktreeSetupCmd)
    expect(resolved.config.implementation.setup.timeoutMinutes).toBe(expectation.setupTimeout)
    expect(resolved.config.implementation.sandbox.cpus).toBe(expectation.sandboxCpus)
    expect(resolved.config.implementation.codeReviewPasses.map((p) => p.id)).toEqual(
      expectation.codePassIds
    )
    expect(resolved.config.implementation.integrationReviewPasses.map((p) => p.id)).toEqual(
      expectation.intPassIds
    )
    expect(resolved.config.implementation.integration.branchPrefix).toBe(expectation.branchPrefix)
    expect(resolved.config.implementation.integration.hotFiles).toEqual(expectation.hotFiles)
    expect(resolved.config.implementation.integration.reviewWaves).toBe(expectation.reviewWaves)
  })

  it('uses base preset agent effort when neither project nor workflow sets agents', () => {
    const raw = { version: 1 as const, preset: 'plan-standard' as const }
    expect(resolveWorkflow(raw, null).config.agents['claude-opus']!.effort).toBe('medium')
    expect(resolveWorkflow(raw, 'plan-deep').config.agents['claude-opus']!.effort).toBe('high')
    expect(resolveWorkflow(raw, 'full-factory').config.agents['claude-opus']!.effort).toBe('high')
    expect(resolveWorkflow(raw, 'quick-build').config.agents['claude-opus']!.effort).toBe('medium')
  })

  it('handles implementation.integration rules for partial project object and default workflow reviewWaves', () => {
    // Follows project: partial integration gets reviewWaves: 'every' (even on quick-build)
    const partialQuick = {
      version: 1 as const,
      preset: 'quick-build' as const,
      implementation: { integration: { branchPrefix: 'sf/' } }
    }
    expect(resolveWorkflow(partialQuick, null).config.implementation.integration.reviewWaves).toBe('every')
    // Naming quick-build: project reviewWaves is never read, base preset 'final' applies
    expect(resolveWorkflow(partialQuick, 'quick-build').config.implementation.integration).toMatchObject({
      branchPrefix: 'sf/',
      reviewWaves: 'final'
    })

    // Default workflow's own reviewWaves is laid over the project's integration object
    const withDefaultWf = {
      version: 1 as const,
      defaultWorkflow: 'fast',
      implementation: { integration: { branchPrefix: 'sf/', reviewWaves: 'every' as const } },
      workflows: {
        fast: {
          extends: 'full-factory' as const,
          implementation: { integration: { reviewWaves: 'final' as const } }
        }
      }
    }
    expect(resolveWorkflow(withDefaultWf, null).config.implementation.integration).toMatchObject({
      branchPrefix: 'sf/',
      reviewWaves: 'final'
    })
  })

  it('leaves a named workflow config unchanged when defaultWorkflow changes', () => {
    const rawA = {
      version: 1 as const,
      preset: 'plan-standard' as const,
      defaultWorkflow: 'plan-standard',
      planning: { clarify: { enabled: false, agent: 'claude-opus' } },
      workflows: {
        bugfix: { extends: 'quick-build' as const, planning: { masterReviewPasses: [] } },
        feature: { extends: 'full-factory' as const }
      }
    }
    const rawB = { ...rawA, defaultWorkflow: 'feature' }
    const rawC = { ...rawA, defaultWorkflow: 'bugfix' }

    const expectedBugfix = resolveWorkflow(rawA, 'bugfix').config
    expect(resolveWorkflow(rawB, 'bugfix').config).toEqual(expectedBugfix)
    expect(resolveWorkflow(rawC, 'bugfix').config).toEqual(expectedBugfix)

    const expectedDeep = resolveWorkflow(rawA, 'plan-deep').config
    expect(resolveWorkflow(rawB, 'plan-deep').config).toEqual(expectedDeep)
    expect(resolveWorkflow(rawC, 'plan-deep').config).toEqual(expectedDeep)
  })

  it('resolves all four presets identically when no new keys exist', () => {
    for (const preset of PRESET_NAMES) {
      expect(resolveEffectiveConfig({ version: 1, preset })).toEqual(BUILTIN_PRESETS[preset])
      expect(resolveWorkflow({ version: 1, preset }, null).config).toEqual(BUILTIN_PRESETS[preset])
    }
  })
})

describe('workflowLayers helpers and schema guards', () => {
  it('choiceFromLegacyPreset returns null when equal to current default, otherwise the name', () => {
    expect(choiceFromLegacyPreset({ version: 1 }, null)).toBeNull()
    expect(choiceFromLegacyPreset({ version: 1 }, undefined)).toBeNull()
    expect(choiceFromLegacyPreset({ version: 1 }, 'plan-standard')).toBeNull()
    expect(choiceFromLegacyPreset({ version: 1 }, 'plan-deep')).toBe('plan-deep')
    expect(
      choiceFromLegacyPreset({ version: 1, preset: 'quick-build' }, 'quick-build')
    ).toBeNull()
    expect(
      choiceFromLegacyPreset({ version: 1, preset: 'quick-build' }, 'plan-standard')
    ).toBe('plan-standard')
    expect(
      choiceFromLegacyPreset(
        { version: 1, preset: 'plan-standard', defaultWorkflow: 'bugfix' },
        'bugfix'
      )
    ).toBeNull()
    expect(
      choiceFromLegacyPreset(
        { version: 1, preset: 'plan-standard', defaultWorkflow: 'bugfix' },
        'plan-standard'
      )
    ).toBe('plan-standard')
  })

  it('defaultWorkflowName and workflowNames work with Object.hasOwn safety', () => {
    const raw = {
      version: 1 as const,
      preset: 'plan-deep' as const,
      workflows: { bugfix: { extends: 'quick-build' as const } }
    }
    expect(defaultWorkflowName(raw)).toBe('plan-deep')
    expect(defaultWorkflowName({ ...raw, defaultWorkflow: 'bugfix' })).toBe('bugfix')
    expect(workflowNames(raw, BUILTIN_PRESETS)).toEqual(['bugfix', ...PRESET_NAMES])

    // Prototype properties are never treated as valid workflows
    expect(() => resolveWorkflow(raw, 'toString')).toThrow(UnknownWorkflowError)
    expect(() => resolveWorkflow(raw, 'constructor')).toThrow(UnknownWorkflowError)
    expect(() => resolveWorkflow(raw, 'prototype')).toThrow(UnknownWorkflowError)
  })

  it('refuses reserved and malformed workflow names in RawSmartFlowsConfigSchema', () => {
    const badNames = [
      'constructor',
      'prototype',
      'plan-deep',
      'plan-standard',
      'full-factory',
      'quick-build',
      'UpperCase',
      'has_underscore',
      '-leading-hyphen',
      'a'.repeat(41)
    ]
    for (const name of badNames) {
      const json = JSON.parse(`{"version":1,"workflows":{"${name}":{"extends":"plan-standard"}}}`)
      expect(RawSmartFlowsConfigSchema.safeParse(json).success, name).toBe(false)
    }

    const validJson = JSON.parse(
      `{"version":1,"workflows":{"${'a'.repeat(40)}":{"extends":"plan-standard"},"bug-fix-2":{"extends":"quick-build"}}}`
    )
    expect(RawSmartFlowsConfigSchema.safeParse(validJson).success).toBe(true)
  })

  it('refuses project-only keys and partial integration inside workflows', () => {
    const rejected: Array<[string, object]> = [
      ['tasksDir', { extends: 'plan-standard', tasksDir: 'other' }],
      ['server', { extends: 'plan-standard', server: { port: 9999 } }],
      ['concurrency', { extends: 'plan-standard', concurrency: { codex: 2 } }],
      ['git', { extends: 'plan-standard', git: { autoCommit: true } }],
      ['safety', { extends: 'plan-standard', safety: { stepTimeoutMinutes: 10 } }],
      ['github', { extends: 'plan-standard', github: { enabled: true } }],
      ['implementation.sandbox', { extends: 'full-factory', implementation: { sandbox: { backend: 'local' } } }],
      ['implementation.setup', { extends: 'full-factory', implementation: { setup: { timeoutMinutes: 5 } } }],
      ['implementation.worktreeSetupCmd', { extends: 'full-factory', implementation: { worktreeSetupCmd: 'true' } }],
      ['implementation.integration.branchPrefix', { extends: 'full-factory', implementation: { integration: { branchPrefix: 'x/', reviewWaves: 'every' } } }],
      ['implementation.integration.hotFiles', { extends: 'full-factory', implementation: { integration: { hotFiles: ['a'], reviewWaves: 'every' } } }],
      ['empty implementation.integration', { extends: 'full-factory', implementation: { integration: {} } }],
      ['missing extends', { description: 'no extends' }]
    ]
    for (const [label, wf] of rejected) {
      const res = RawSmartFlowsConfigSchema.safeParse({ version: 1, workflows: { mywf: wf } })
      expect(res.success, label).toBe(false)
    }
  })

  it('throws UnknownWorkflowError with validNames and WorkflowUnavailableError with name and reason', () => {
    try {
      resolveWorkflow({ version: 1, workflows: { bugfix: { extends: 'quick-build' } } }, 'ghost')
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(UnknownWorkflowError)
      expect((err as UnknownWorkflowError).validNames).toEqual(['bugfix', ...PRESET_NAMES])
    }

    try {
      resolveWorkflow(
        {
          version: 1,
          workflows: {
            broken: {
              extends: 'plan-standard',
              planning: { proposals: { agents: ['missing-agent'] } }
            }
          }
        },
        'broken'
      )
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(WorkflowUnavailableError)
      const wfErr = err as WorkflowUnavailableError
      expect(wfErr.workflowName).toBe('broken')
      expect(wfErr.reason).toContain("unknown agent 'missing-agent'")
      expect(wfErr.path).toBe('planning.proposals.agents')
    }
  })
})

describe('describeWorkflows catalog', () => {
  it('lists follow-project, then project workflows, then built-in presets, without throwing on broken entries', () => {
    const raw = {
      version: 1 as const,
      preset: 'plan-standard' as const,
      defaultWorkflow: 'good',
      agents: {
        'claude-opus': { provider: 'claude-code' as const, model: 'opus', family: 'anthropic' as const },
        'agy-gemini': { provider: 'antigravity' as const, model: 'gemini', family: 'google' as const }
      },
      workflows: {
        good: {
          extends: 'quick-build' as const,
          description: 'Fast local build',
          planning: { masterReviewPasses: [] }
        },
        broken: {
          extends: 'plan-standard' as const,
          description: 'Uses missing agent',
          planning: { proposals: { agents: ['ghost'] } }
        }
      }
    }

    const catalog = describeWorkflows(raw)
    expect(catalog.map((e) => [e.kind, e.choice, e.name, e.isDefault, e.available])).toEqual([
      ['project-default', null, 'good', true, true],
      ['workflow', 'good', 'good', true, true],
      ['workflow', 'broken', 'broken', false, false],
      ['preset', 'plan-standard', 'plan-standard', false, true],
      // plan-deep and full-factory need opencode which was removed from project agents
      ['preset', 'plan-deep', 'plan-deep', false, false],
      ['preset', 'full-factory', 'full-factory', false, false],
      ['preset', 'quick-build', 'quick-build', false, true]
    ])

    const follow = catalog[0]!
    expect(follow.basePreset).toBe('quick-build')
    expect(follow.summary).toEqual({
      clarify: false,
      planners: ['claude-opus', 'agy-gemini'],
      reviewsPerProposal: 1,
      masterReviewPasses: [],
      codeReviewPasses: ['code-review'],
      integrationReviewPasses: ['integration-review'],
      builds: true
    })

    const broken = catalog.find((e) => e.choice === 'broken')!
    expect(broken.available).toBe(false)
    expect(broken.unavailableReason).toContain("unknown agent 'ghost'")
    expect(broken.summary).toBeUndefined()
  })
})

describe('describeWorkflows differsFromProject', () => {
  const synthesisOverride = { planning: { synthesis: { agent: 'agy-gemini', decomposerAgent: 'claude-opus' } } }
  const defaults = [
    {
      label: 'named workflow',
      raw: {
        version: 1 as const,
        defaultWorkflow: 'mine',
        workflows: { mine: { extends: 'plan-standard' as const } }
      },
      name: 'mine'
    },
    {
      label: 'built-in preset',
      raw: { version: 1 as const, preset: 'plan-deep' as const },
      name: 'plan-deep'
    }
  ]

  it.each(defaults)('flags only the default $label entry when its full config differs', ({ raw, name }) => {
    const catalog = describeWorkflows({ ...raw, ...synthesisOverride })
    const follow = catalog.find((e) => e.choice === null)!
    const named = catalog.find((e) => e.choice === name)!

    // The difference is invisible in the summaries
    expect(named.summary).toEqual(follow.summary)
    expect(named.differsFromProject).toBe(true)
    expect(catalog.filter((e) => 'differsFromProject' in e)).toEqual([named])
  })

  it.each(defaults)('omits the key when the default $label equals following the project', ({ raw }) => {
    for (const entry of describeWorkflows(raw)) {
      expect('differsFromProject' in entry).toBe(false)
    }
  })

  it('neither throws nor flags when the default workflow is broken', () => {
    const catalog = describeWorkflows({
      version: 1,
      defaultWorkflow: 'broken',
      ...synthesisOverride,
      workflows: {
        broken: { extends: 'plan-standard', planning: { proposals: { agents: ['ghost'] } } }
      }
    })
    expect(catalog.find((e) => e.choice === 'broken')!.available).toBe(false)
    for (const entry of catalog) {
      expect('differsFromProject' in entry).toBe(false)
    }
  })
})

describe('flattenWorkflow finalChecks', () => {
  const raw = {
    version: 1 as const,
    implementation: { finalChecks: ['pnpm e2e'] },
    workflows: {
      own: { extends: 'full-factory', implementation: { finalChecks: ['pnpm wf-e2e'] } },
      plain: { extends: 'full-factory' }
    }
  }

  it.each([
    [null, ['pnpm e2e']],
    ['plain', ['pnpm e2e']],
    ['own', ['pnpm wf-e2e']]
  ])('layers it like checks for the choice %s', (choice, expected) => {
    expect(flattenWorkflow(raw, choice, BUILTIN_PRESETS).implementation?.finalChecks).toEqual(expected)
  })
})
