import { describe, expect, it } from 'vitest'
import {
  findAgentReferences,
  getGithubDraft,
  resetRawSlot,
  setGithubField,
  updateRawPreset,
  validateGithubDraft,
  validateRawJson,
  type RawConfigObject
} from './settingsModel'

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
        suggestions: { agents: ['claude-opus', 'agy-gemini'] },
        synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus' },
        masterReviewPasses: [{ id: 'sec', reviewers: ['claude-opus'] }]
      }
    }
    const refs = findAgentReferences('claude-opus', effective)
    expect(refs).toEqual([
      'planning.clarify.agent',
      'planning.suggestions.agents',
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
})
