import { describe, expect, it } from 'vitest'
import { PRESET_NAMES } from '../../../src/schemas/config'
import { BUILTIN_PRESETS, resolveEffectiveConfig, resolveWorkflow } from '../../../src/schemas/presets'
import {
  DEFAULT_IMPLEMENTATION_CONFIG,
  UNREAD_CONFIG,
  computePreviewEffective,
  computeProjectPreviewEffective,
  configWasSaved,
  editConfigText,
  editTargetSubtasks,
  findAgentReferences,
  getGithubDraft,
  getImplementationDraft,
  hasUnsavedConfig,
  formatRawConfig,
  isImplementationSlotOverridden,
  resetRawSlot,
  resolveConfigOnDisk,
  seeConfigOnDisk,
  setGithubField,
  setImplementationField,
  setImplementationSlot,
  updateRawPreset,
  validateGithubDraft,
  validateRawJson,
  type RawConfigObject
} from './settingsModel'

describe('soft task target', () => {
  it('previews the same target as the server', () => {
    const slot = { agent: 'claude-opus', decomposerAgent: 'claude-opus' }
    const cases: RawConfigObject[] = [
      { version: 1, preset: 'plan-deep' },
      { version: 1, planning: { synthesis: slot } },
      { version: 1, planning: { synthesis: { ...slot, targetSubtasks: { min: 2, max: 5 } } } }
    ]
    for (const raw of cases) {
      const before = structuredClone(raw)
      expect(computePreviewEffective(raw, BUILTIN_PRESETS).planning.synthesis.targetSubtasks).toEqual(
        resolveEffectiveConfig(raw).planning.synthesis.targetSubtasks
      )
      expect(raw).toEqual(before)
    }
  })

  it('edits one bound and moves the other when they cross', () => {
    const current = { min: 3, max: 10 }
    expect(editTargetSubtasks(current, 'min', '5')).toEqual({ min: 5, max: 10 })
    expect(editTargetSubtasks(current, 'max', ' 8 ')).toEqual({ min: 3, max: 8 })
    expect(editTargetSubtasks(current, 'min', '12')).toEqual({ min: 12, max: 12 })
    expect(editTargetSubtasks(current, 'max', '2')).toEqual({ min: 2, max: 2 })
    for (const bad of ['', ' ', '0', '-1', '2.5', '1e2', 'x']) {
      expect(editTargetSubtasks(current, 'max', bad), bad).toBeNull()
    }
    expect(current).toEqual({ min: 3, max: 10 })
  })
})

describe('settingsModel', () => {
  it('keeps omitted slots omitted on raw round trip and preset change', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      safety: { confirmBatchAboveRuns: 15 }
    }
    const switched = updateRawPreset(raw, 'plan-deep')
    expect(switched.preset).toBe('plan-deep')
    expect(switched.agents).toBeUndefined()
    expect(switched.planning).toBeUndefined()
    expect(switched.safety?.confirmBatchAboveRuns).toBe(15)

    const cleared = resetRawSlot(switched, 'safety')
    expect(cleared.safety).toBeUndefined()
  })

  it('detects all slots referencing an agent before allowing removal', () => {
    const effective = {
      agents: { 'claude-opus': {}, 'agy-gemini': {} },
      fallbacks: { 'agy-gemini': ['claude-opus'] },
      planning: {
        clarify: { enabled: true, agent: 'claude-opus' },
        proposals: { agents: ['claude-opus', 'agy-gemini'] },
        synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus' },
        masterReviewPasses: [{ id: 'sec', reviewers: ['claude-opus'] }]
      }
    }
    const refs = findAgentReferences('claude-opus', effective)
    expect(refs).toEqual([
      'planning.clarify.agent',
      'planning.proposals.agents',
      'planning.synthesis.agent',
      'planning.synthesis.decomposerAgent',
      'planning.masterReviewPasses[sec].reviewers',
      'fallbacks.agy-gemini'
    ])
  })

  it('blocks JSON-to-visual switching on invalid JSON and reports error details', () => {
    const bad = validateRawJson('{\n  "version": 1,\n  "preset": \n}')
    expect(bad.ok).toBe(false)
    expect(bad.error).toBeTruthy()

    const good = validateRawJson('{"version": 1, "preset": "plan-deep"}')
    expect(good.ok).toBe(true)
    expect(good.value?.preset).toBe('plan-deep')
  })

  it('round-trips raw.github without clobbering unrelated keys and validates enabled actors', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      customKey: 'keep-me'
    }
    const enabled = setGithubField(raw, 'enabled', true)
    expect(enabled.customKey).toBe('keep-me')
    expect(enabled.github?.enabled).toBe(true)

    const draft = getGithubDraft(enabled)
    expect(draft.enabled).toBe(true)
    const issues = validateGithubDraft(draft, PRESET_NAMES)
    expect(issues.some((i) => i.path === 'github.allowedActors')).toBe(true)

    const withActor = setGithubField(enabled, 'allowedActors', ['alice'])
    const withNullSlash = setGithubField(withActor, 'triggers.slashCommand', null)
    const validDraft = getGithubDraft(withNullSlash)
    expect(validDraft.triggers.slashCommand).toBeNull()
    expect(validateGithubDraft(validDraft, PRESET_NAMES)).toEqual([])
  })

  it('matches server resolveWorkflow across configs with workflows and choices', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'feature',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' },
        synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus' }
      },
      implementation: {
        enabled: true,
        checks: ['pnpm typecheck'],
        worktreeSetupCmd: 'pnpm install',
        integration: { branchPrefix: 'proj/', reviewWaves: 'every' }
      },
      workflows: {
        feature: {
          extends: 'full-factory',
          description: 'New features',
          planning: {
            masterReviewPasses: [
              {
                id: 'sec',
                rubric: 'builtin:security',
                reviewers: 'different-family',
                count: 1,
                defaultReviseRounds: 3
              }
            ]
          },
          implementation: {
            integration: { reviewWaves: 'final' }
          }
        },
        bugfix: {
          extends: 'quick-build',
          planning: { masterReviewPasses: [] },
          implementation: { checks: ['pnpm test'] }
        }
      }
    }

    for (const choice of [null, 'feature', 'bugfix', 'plan-deep', 'quick-build', 'full-factory']) {
      expect(computePreviewEffective(raw, BUILTIN_PRESETS, choice), String(choice)).toEqual(
        resolveWorkflow(raw, choice).config
      )
    }

    // Without defaultWorkflow, partial synthesis gets maxAutoRevisionsPerInvocation = Math.max(1, sum)
    const zeroReviseRaw: RawConfigObject = {
      version: 1,
      planning: {
        synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus' },
        masterReviewPasses: []
      }
    }
    expect(computePreviewEffective(zeroReviseRaw, BUILTIN_PRESETS)).toEqual(
      resolveEffectiveConfig(zeroReviseRaw)
    )
    expect(
      computePreviewEffective(zeroReviseRaw, BUILTIN_PRESETS).planning.synthesis
        .maxAutoRevisionsPerInvocation
    ).toBe(1)
  })

  it('mirrors server defaults and whole-slot override results', () => {
    expect(DEFAULT_IMPLEMENTATION_CONFIG).toEqual(BUILTIN_PRESETS['plan-standard'].implementation)

    const raws: RawConfigObject[] = [
      { version: 1, preset: 'full-factory' },
      { version: 1, preset: 'full-factory', implementation: { checks: ['pnpm test'] } },
      { version: 1, preset: 'full-factory', implementation: { sandbox: { cpus: 8 } } },
      { version: 1, preset: 'quick-build', implementation: { integration: {}, codeReviewPasses: [] } }
    ]
    for (const raw of raws) {
      expect(computePreviewEffective(raw, BUILTIN_PRESETS).implementation).toEqual(
        resolveEffectiveConfig(raw).implementation
      )
    }
  })

  it('edits one implementation slot at a time and resets it', () => {
    const raw: RawConfigObject = { version: 1, preset: 'quick-build', customKey: 'keep-me' }
    const preset = BUILTIN_PRESETS['quick-build'].implementation

    const withChecks = setImplementationSlot(raw, 'checks', ['pnpm test'])
    expect(withChecks.implementation).toEqual({ checks: ['pnpm test'] })
    expect(withChecks.customKey).toBe('keep-me')
    expect(raw.implementation).toBeUndefined()
    expect(isImplementationSlotOverridden(withChecks, 'checks')).toBe(true)
    expect(isImplementationSlotOverridden(withChecks, 'sandbox')).toBe(false)

    const noSetup = setImplementationSlot(withChecks, 'worktreeSetupCmd', null)
    expect(isImplementationSlotOverridden(noSetup, 'worktreeSetupCmd')).toBe(true)

    // The preset's other fields survive a one-field edit
    const presetWithCpus = { ...preset, sandbox: { ...preset.sandbox, cpus: 16 } }
    const edited = setImplementationField(raw, 'sandbox', 'memoryMb', 4096, presetWithCpus)
    expect(getImplementationDraft(edited, presetWithCpus).sandbox).toEqual({
      ...presetWithCpus.sandbox,
      memoryMb: 4096
    })

    const both = setImplementationSlot(withChecks, 'enabled', true)
    expect(resetRawSlot(both, 'implementation.checks').implementation).toEqual({ enabled: true })
    expect(resetRawSlot(withChecks, 'implementation.checks').implementation).toBeUndefined()
    expect(resetRawSlot(both, 'implementation').implementation).toBeUndefined()
  })

  it('lists implementation references to an agent only when implementation is enabled', () => {
    const implementation = {
      enabled: true,
      builder: { agent: 'codex', perWave: { '1': 'codex' }, perSubtask: { T03: 'codex', T04: 'x' } },
      codeReviewPasses: [{ id: 'sec', reviewers: ['codex'] }],
      integrationReviewPasses: [{ id: 'int', reviewers: 'different-family' }]
    }
    expect(findAgentReferences('codex', { implementation })).toEqual([
      'implementation.builder.agent',
      'implementation.builder.perWave[1]',
      'implementation.builder.perSubtask[T03]',
      'implementation.codeReviewPasses[sec].reviewers'
    ])
    expect(
      findAgentReferences('codex', { implementation: { ...implementation, enabled: false } })
    ).toEqual([])
  })

  it('finds agent references across workflows that inherit project agents and skips self-contained workflows', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'claude-opus': { provider: 'claude-code', model: 'claude-opus-4-6', family: 'anthropic' },
        'agy-gemini': { provider: 'antigravity', model: 'gemini', family: 'google' },
        'custom-a': { provider: 'opencode', model: 'm', family: 'other' }
      },
      workflows: {
        bugfix: {
          extends: 'quick-build',
          planning: {
            proposals: { agents: ['claude-opus', 'custom-a'] }
          },
          implementation: {
            enabled: true,
            builder: { agent: 'custom-a' }
          }
        },
        isolated: {
          extends: 'plan-standard',
          agents: {
            'custom-a': { provider: 'opencode', model: 'other', family: 'other' },
            'claude-opus': { provider: 'claude-code', model: 'claude-opus-4-6', family: 'anthropic' }
          },
          planning: {
            proposals: { agents: ['custom-a'] }
          }
        }
      }
    }
    const effective = computePreviewEffective(raw, BUILTIN_PRESETS)
    const refs = findAgentReferences('custom-a', effective, raw, BUILTIN_PRESETS)
    expect(refs).toEqual([
      'workflows.bugfix.planning.proposals.agents',
      'workflows.bugfix.implementation.builder.agent'
    ])
  })

  it('computes project preview without defaultWorkflow overrides so project edits never copy workflow values', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'feature',
      planning: {
        proposals: { agents: ['claude-opus'] },
        masterReviewPasses: [
          {
            id: 'proj-pass',
            rubric: 'builtin:security',
            reviewers: 'different-family',
            count: 1,
            defaultReviseRounds: 1
          }
        ]
      },
      workflows: {
        feature: {
          extends: 'full-factory',
          agents: {
            'wf-only': { provider: 'opencode', model: 'm', family: 'other' }
          },
          planning: {
            proposals: { agents: ['wf-only'] },
            masterReviewPasses: []
          },
          implementation: {
            integration: { reviewWaves: 'final' }
          }
        }
      }
    }

    const projectEffective = computeProjectPreviewEffective(raw, BUILTIN_PRESETS)

    // Base preset comes from defaultWorkflow.extends ('full-factory'), not raw.preset
    expect(projectEffective.preset).toBe('full-factory')

    // Planning proposals shows the project's ['claude-opus'], not the workflow's ['wf-only']
    expect(projectEffective.planning.proposals.agents).toEqual(['claude-opus'])
    const editedProposals = {
      ...structuredClone(raw),
      planning: {
        ...raw.planning,
        proposals: {
          ...projectEffective.planning.proposals,
          agents: [...projectEffective.planning.proposals.agents, 'agy-gemini']
        }
      }
    }
    expect(editedProposals.planning.proposals.agents).toEqual(['claude-opus', 'agy-gemini'])

    // Master review passes shows the project's pass, not the workflow's empty list
    expect(projectEffective.planning.masterReviewPasses.map((p: any) => p.id)).toEqual(['proj-pass'])

    // Agents shows the base preset's agents, not the workflow's 'wf-only'
    expect(Object.hasOwn(projectEffective.agents, 'wf-only')).toBe(false)
    expect(Object.hasOwn(projectEffective.agents, 'claude-opus')).toBe(true)

    // Agent removal check for a workflow with its own agents does not flag 'wf-only'
    expect(findAgentReferences('wf-only', projectEffective, raw, BUILTIN_PRESETS)).toEqual([])

    // Editing integration.branchPrefix starts from base preset's reviewWaves ('every'), not workflow's 'final'
    const editedIntegration = setImplementationField(
      raw,
      'integration',
      'branchPrefix',
      'proj/',
      projectEffective.implementation
    )
    expect(editedIntegration.implementation?.integration).toEqual({
      ...BUILTIN_PRESETS['full-factory'].implementation.integration,
      branchPrefix: 'proj/'
    })
    expect(editedIntegration.implementation?.integration?.reviewWaves).toBe('every')
  })
})

describe('draft of smartflows.json', () => {
  const file = (preset: string): RawConfigObject => ({ version: 1, preset })
  const read = seeConfigOnDisk(UNREAD_CONFIG, file('one'))
  const edited = editConfigText(read, formatRawConfig(file('mine')))

  it('takes the file when it is read, and a changed file when there are no edits', () => {
    expect(read).toMatchObject({ raw: file('one'), changedOnDisk: null })
    const changed = seeConfigOnDisk(read, file('two'))
    expect(changed).toMatchObject({ raw: file('two'), changedOnDisk: null })
    expect(hasUnsavedConfig(changed)).toBe(false)
  })

  it('ignores equal content with a new identity', () => {
    expect(seeConfigOnDisk(read, file('one'))).toBe(read)
    expect(seeConfigOnDisk(edited, file('one'))).toBe(edited)
  })

  it('keeps unsaved edits, even invalid ones, and asks what to do', () => {
    for (const mine of [edited, editConfigText(read, '{ "version": ')]) {
      const asked = seeConfigOnDisk(mine, file('two'))
      expect(asked).toMatchObject({ text: mine.text, changedOnDisk: formatRawConfig(file('two')) })

      const kept = resolveConfigOnDisk(asked, 'keep')
      expect(kept).toMatchObject({ text: mine.text, changedOnDisk: null })
      expect(hasUnsavedConfig(kept)).toBe(true)
      expect(seeConfigOnDisk(kept, file('two'))).toBe(kept)
      // Another change asks again.
      expect(seeConfigOnDisk(kept, file('three')).changedOnDisk).not.toBeNull()

      const reloaded = resolveConfigOnDisk(asked, 'reload')
      expect(reloaded).toMatchObject({ raw: file('two'), changedOnDisk: null })
      expect(hasUnsavedConfig(reloaded)).toBe(false)
    }
  })

  it('stops asking when the change on disk is taken back or equals the edits', () => {
    const asked = seeConfigOnDisk(edited, file('two'))
    expect(seeConfigOnDisk(asked, file('one'))).toMatchObject({ text: edited.text, changedOnDisk: null })
    const same = seeConfigOnDisk(asked, file('mine'))
    expect(same.changedOnDisk).toBeNull()
    expect(hasUnsavedConfig(same)).toBe(false)
  })

  it('makes the own save the new base, before and after the file is read again', () => {
    const saved = configWasSaved(edited, edited.text, file('mine'))
    expect(hasUnsavedConfig(saved)).toBe(false)
    // An answer from before the save must not bring the old content back.
    expect(seeConfigOnDisk(saved, file('one'))).toBe(saved)
    const seen = seeConfigOnDisk(saved, file('mine'))
    expect(seen).toMatchObject({ raw: file('mine'), changedOnDisk: null })
  })

  it('keeps what was typed while saving', () => {
    const typing = editConfigText(edited, formatRawConfig(file('newer')))
    const saved = configWasSaved(typing, edited.text, file('mine'))
    expect(saved.raw).toEqual(file('newer'))
    expect(hasUnsavedConfig(saved)).toBe(true)
  })
})

it('previews a config whose review passes are not a usable list while it is edited', () => {
  for (const passes of [null, 'x', {}, [null]]) {
    const raw = { version: 1, planning: { masterReviewPasses: passes } } as unknown as RawConfigObject
    for (const preview of [computePreviewEffective, computeProjectPreviewEffective]) {
      expect(Array.isArray(preview(raw, BUILTIN_PRESETS).planning.masterReviewPasses)).toBe(true)
    }
  }
})

describe('findAgentReferences in project scope', () => {
  const agent = { provider: 'opencode', model: 'm', family: 'other' }
  const known = { provider: 'claude-code', model: 'm', family: 'anthropic' }
  const agents = { x: agent, y: agent, a: known }
  const planning = {
    clarify: { enabled: false, agent: 'a' },
    proposals: { agents: ['a'] },
    synthesis: { agent: 'a', decomposerAgent: 'a' },
    masterReviewPasses: []
  }
  const presets = {
    'plan-standard': { agents, planning, fallbacks: {} },
    base: {
      agents,
      planning: { ...planning, synthesis: { agent: 'y', decomposerAgent: 'a' } },
      fallbacks: {}
    }
  }
  const refs = (id: string, raw: RawConfigObject) =>
    findAgentReferences(id, computeProjectPreviewEffective(raw, presets), raw, presets)

  it('ignores project and preset slots that the default workflow overrides', () => {
    const raw: RawConfigObject = {
      version: 1,
      defaultWorkflow: 'feature',
      planning: { proposals: { agents: ['x'] } },
      workflows: {
        feature: {
          extends: 'base',
          planning: { proposals: { agents: ['a'] }, synthesis: planning.synthesis }
        }
      }
    }
    expect(refs('x', raw)).toEqual([])
    expect(refs('y', raw)).toEqual([])
  })

  it('blocks a reviewer when the default workflow turns on implementation', () => {
    const pass = { id: 'r', rubric: 'builtin:code-review', reviewers: ['x'], defaultReviseRounds: 1 }
    const raw: RawConfigObject = {
      version: 1,
      defaultWorkflow: 'feature',
      implementation: { builder: { agent: 'a' }, codeReviewPasses: [pass] },
      workflows: { feature: { extends: 'plan-standard', implementation: { enabled: true } } }
    }
    expect(refs('x', raw)).toEqual(['implementation.codeReviewPasses[r].reviewers'])
  })

  it('checks only the project fallbacks when the default workflow has its own agents', () => {
    const raw: RawConfigObject = {
      version: 1,
      defaultWorkflow: 'feature',
      planning: { proposals: { agents: ['x'] } },
      fallbacks: { a: ['x'] },
      workflows: { feature: { extends: 'base', agents } }
    }
    expect(refs('x', raw)).toEqual(['fallbacks.a'])
  })

  it('names each place once, where the slot is set', () => {
    const raw: RawConfigObject = {
      version: 1,
      defaultWorkflow: 'feature',
      planning: { proposals: { agents: ['y'] } },
      implementation: { enabled: true, builder: { agent: 'y' } },
      fallbacks: { a: ['y'] },
      workflows: { feature: { extends: 'base' }, other: { extends: 'plan-standard' } }
    }
    expect(refs('y', raw)).toEqual([
      'planning.proposals.agents',
      'workflows.feature.planning.synthesis.agent',
      'implementation.builder.agent',
      'fallbacks.a'
    ])
  })

  it('uses plain paths for a preset slot without a named default workflow', () => {
    for (const raw of [
      { version: 1, preset: 'base' },
      { version: 1, defaultWorkflow: 'base' }
    ] as RawConfigObject[]) {
      expect(refs('y', raw)).toEqual(['planning.synthesis.agent'])
    }
  })
})

describe('preset lookup', () => {
  const standard = computePreviewEffective({ version: 1 }, BUILTIN_PRESETS)

  it('uses plan-standard for a name that is not a preset', () => {
    const raws = [
      { version: 1, defaultWorkflow: 'w', workflows: { w: { extends: 'constructor' } } },
      { version: 1, defaultWorkflow: 'w', workflows: { w: { extends: null } } },
      { version: 1, preset: 'toString' },
      { version: 1, preset: null }
    ] as unknown as RawConfigObject[]
    for (const raw of raws) {
      for (const preview of [computePreviewEffective, computeProjectPreviewEffective]) {
        expect(preview(raw, BUILTIN_PRESETS)).toEqual(standard)
      }
    }
  })

  it('does not break on a default workflow or preset that is not a string', () => {
    for (const value of [5, {}, { toString: 1 }, null]) {
      for (const key of ['defaultWorkflow', 'preset']) {
        const raw = { version: 1, [key]: value, workflows: {} } as unknown as RawConfigObject
        for (const preview of [computePreviewEffective, computeProjectPreviewEffective]) {
          expect(preview(raw, BUILTIN_PRESETS)).toEqual(standard)
        }
      }
    }
  })
})
