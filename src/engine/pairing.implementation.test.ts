import type { CliProviderId, DetectionResult } from '@iserter/cli-agents'
import { describe, expect, it } from 'vitest'
import type { EffectiveSmartFlowsConfig, ReviewPassConfig } from '../schemas/config'
import { resolveEffectiveConfig } from '../schemas/presets'
import {
  AgentUnavailableError,
  NoReviewerAvailableError,
  resolveCallableAgentId,
  selectMasterPassReviewers,
  selectPassReviewers
} from './pairing'

const FAKE_AGENTS = {
  'claude-a': { provider: 'claude-code', model: 'opus', family: 'anthropic' },
  'claude-b': { provider: 'claude-code', model: 'sonnet', family: 'anthropic' },
  'oc-claude': { provider: 'opencode', model: 'x/claude', family: 'anthropic' },
  gemini: { provider: 'antigravity', model: 'gemini', family: 'google' },
  gpt: { provider: 'codex', model: 'gpt', family: 'openai' }
} as const
type Id = keyof typeof FAKE_AGENTS

function configWith(ids: Id[], fallbacks: Record<string, string[]> = {}): EffectiveSmartFlowsConfig {
  const base = resolveEffectiveConfig({ version: 1 })
  return {
    ...base,
    agents: Object.fromEntries(
      ids.map((id) => [id, { ...FAKE_AGENTS[id], effort: 'medium', requireSubscriptionAuth: true }])
    ),
    fallbacks,
    planning: { ...base.planning, proposals: { agents: [ids[0]!], blind: true } }
  }
}

const missing = (provider: CliProviderId) =>
  ({ [provider]: { installed: false } }) as Partial<Record<CliProviderId, DetectionResult>>

const pass = (overrides: Partial<ReviewPassConfig> = {}): ReviewPassConfig => ({
  id: 'code',
  rubric: 'builtin:code-review',
  reviewers: 'different-family',
  defaultReviseRounds: 1,
  ...overrides
})

const context = { subject: 'task T01', authorRole: 'builder' }
const select = (
  config: EffectiveSmartFlowsConfig,
  authorAgentId: Id,
  extra: Partial<Parameters<typeof selectPassReviewers>[0]> = {}
) =>
  selectPassReviewers({
    pass: pass(),
    authorAgentId,
    authorFamily: FAKE_AGENTS[authorAgentId].family,
    config,
    detections: {},
    context,
    ...extra
  })

describe('selectPassReviewers', () => {
  it('avoids the family of the agent that really built the code', () => {
    const config = configWith(['claude-a', 'gemini', 'gpt'])
    expect(select(config, 'claude-a')[0]).toEqual({
      agentId: 'gemini',
      family: 'google',
      sameFamilyWarning: false
    })
    // claude-a was configured, but the build fell back to gemini
    expect(select(config, 'gemini')[0]!.agentId).toBe('claude-a')
  })

  it('never picks an earlier author of the same tree', () => {
    const config = configWith(['claude-a', 'gemini', 'gpt'])
    const all = (reviewers: ReviewPassConfig['reviewers']) =>
      select(config, 'claude-a', {
        pass: pass({ reviewers, count: 5 }),
        avoidAgentIds: new Set(['gemini'])
      }).map((r) => r.agentId)
    expect(all('different-family')).toEqual(['gpt'])
    expect(all('all-peers')).toEqual(['gpt'])
    expect(all(['gemini', 'claude-a'])).toEqual(['gpt'])
  })

  it('warns when only another CLI of the same family is left', () => {
    const config = configWith(['claude-a', 'claude-b', 'oc-claude'])
    expect(select(config, 'claude-a')).toEqual([
      { agentId: 'oc-claude', family: 'anthropic', sameFamilyWarning: true }
    ])
  })

  it('applies the exclusion to the fallback of an explicit reviewer', () => {
    const config = configWith(['claude-a', 'gemini', 'gpt'], { gemini: ['claude-a', 'gpt'] })
    const reviewers = select(config, 'claude-a', {
      pass: pass({ reviewers: ['gemini', 'gpt'] }),
      detections: missing('antigravity')
    })
    // gemini falls back to gpt, which is already listed and reviews once
    expect(reviewers.map((r) => r.agentId)).toEqual(['gpt'])
  })

  it('throws a typed error when nobody but the authors is callable', () => {
    const config = configWith(['claude-a', 'gemini'])
    for (const reviewers of ['different-family', 'all-peers', ['gemini']] as const) {
      const run = () =>
        select(config, 'claude-a', {
          pass: pass({ reviewers: Array.isArray(reviewers) ? [...reviewers] : (reviewers as 'all-peers') }),
          detections: missing('antigravity')
        })
      expect(run).toThrow(NoReviewerAvailableError)
      expect(run).toThrow(AgentUnavailableError)
    }
    expect(() => select(configWith(['claude-a']), 'claude-a')).toThrow(
      "No callable cross-family reviewer available for task T01 pass 'code' (builder: 'claude-a', family: 'anthropic')."
    )
  })

  it('reports an unknown configured reviewer as a config error, not as unavailable', () => {
    const run = () =>
      select(configWith(['claude-a', 'gemini']), 'claude-a', { pass: pass({ reviewers: ['nope'] }) })
    expect(run).toThrow("Unknown agent 'nope'")
    expect(run).not.toThrow(AgentUnavailableError)
  })
})

describe('selectMasterPassReviewers', () => {
  const master = (
    config: EffectiveSmartFlowsConfig,
    reviewers: ReviewPassConfig['reviewers'],
    detections = {}
  ) =>
    selectMasterPassReviewers({
      pass: pass({ id: 'p1', reviewers }),
      synthesizerAgentId: 'claude-a',
      synthesizerFamily: 'anthropic',
      config,
      detections
    })

  it('keeps its results, including one entry per configured reviewer', () => {
    const config = configWith(['claude-a', 'gemini', 'gpt'])
    expect(master(config, 'different-family')).toEqual(['gemini'])
    expect(master(config, 'all-peers')).toEqual(['gemini', 'gpt'])
    expect(master(config, ['gemini', 'gpt'], missing('antigravity'))).toEqual(['gpt', 'gpt'])
  })

  it('keeps its error messages', () => {
    const config = configWith(['claude-a'])
    expect(() => master(config, 'different-family')).toThrow(
      "No callable cross-family reviewer available for Master Plan pass 'p1' (synthesizer: 'claude-a', family: 'anthropic')."
    )
    expect(() => master(config, 'all-peers')).toThrow(
      "No callable peer reviewer available for Master Plan pass 'p1' (synthesizer: 'claude-a')."
    )
    expect(() => master(config, ['claude-a'])).toThrow(
      "'claude-a' wrote this work, and an agent cannot review its own work."
    )
  })
})

it('resolveCallableAgentId throws the typed error for builders too', () => {
  expect(() =>
    resolveCallableAgentId({
      requestedAgentId: 'claude-a',
      config: configWith(['claude-a']),
      detections: missing('claude-code')
    })
  ).toThrow(AgentUnavailableError)
})

describe('the reason an agent is excluded', () => {
  const config = configWith(['claude-a', 'gemini'])
  const resolve = (extra: Partial<Parameters<typeof resolveCallableAgentId>[0]>) => () =>
    resolveCallableAgentId({
      requestedAgentId: 'gemini',
      config,
      detections: missing('claude-code'),
      ...extra
    })

  it('says that an author cannot review its own work', () => {
    expect(resolve({ authorAgentIds: ['gemini'] })).toThrow(
      "'gemini' wrote this work, and an agent cannot review its own work."
    )
  })

  it('keeps another message for an agent that failed earlier', () => {
    expect(resolve({ avoidAgentIds: new Set(['gemini']) })).toThrow(
      "Agent 'gemini' is unavailable (excluded) and no configured fallback agent is authenticated."
    )
  })

  it('treats every listed author of a pass like the author', () => {
    const three = configWith(['claude-a', 'gemini', 'gpt'])
    const ids = (extra: Partial<Parameters<typeof selectPassReviewers>[0]>) =>
      select(three, 'claude-a', extra).map((r) => r.agentId)
    expect(ids({ authorAgentIds: ['gemini'] })).toEqual(['gpt'])
    const explicit = pass({ reviewers: ['gemini'] })
    expect(() =>
      ids({ pass: explicit, authorAgentIds: ['gemini', 'gpt'] })
    ).toThrow("'gemini' wrote this work")
    expect(() =>
      ids({ pass: explicit, avoidAgentIds: ['gemini', 'gpt'] })
    ).toThrow("Agent 'gemini' is unavailable (excluded)")
  })
})
