import { describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS, resolveEffectiveConfig } from '../../../src/schemas/presets'
import {
  DEFAULT_IMPLEMENTATION_CONFIG,
  computePreviewEffective,
  editTargetSubtasks,
  findAgentReferences,
  getGithubDraft,
  getImplementationDraft,
  isImplementationSlotOverridden,
  resetRawSlot,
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
    const issues = validateGithubDraft(draft)
    expect(issues.some((i) => i.path === 'github.allowedActors')).toBe(true)

    const withActor = setGithubField(enabled, 'allowedActors', ['alice'])
    const withNullSlash = setGithubField(withActor, 'triggers.slashCommand', null)
    const validDraft = getGithubDraft(withNullSlash)
    expect(validDraft.triggers.slashCommand).toBeNull()
    expect(validateGithubDraft(validDraft)).toEqual([])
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
})
