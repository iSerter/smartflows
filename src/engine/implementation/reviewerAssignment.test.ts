import { describe, expect, it } from 'vitest'
import type { BuildRecord, LandingRecord } from '../../schemas/implementation'
import { resolveEffectiveConfig } from '../../schemas/presets'
import { NoReviewerAvailableError } from '../pairing'
import { assignReviewers, authorRules, collectLandedAuthors } from './reviewerAssignment'

const config = resolveEffectiveConfig({ version: 1 })
const build = (scopeId: string, n: number, agentId: string, over: object = {}) =>
  ({
    id: `build-0${n}`,
    scopeId,
    agentId,
    family: 'anthropic',
    cause: 'check-repair',
    treeSha: 'a',
    startTreeSha: 'b',
    report: null,
    createdAt: `2026-01-0${n}T00:00:00.000Z`,
    ...over
  }) as BuildRecord
const landing = (scopeId: string, n: number) => ({ scopeId, buildId: `build-0${n}` }) as LandingRecord

describe('collectLandedAuthors', () => {
  it('counts the whole landed chain, but neither discarded nor unlanded work', () => {
    const records = {
      build: [
        build('T01', 1, 'discarded', { cause: 'initial' }),
        build('T01', 2, 'fallback', { cause: 'initial' }),
        build('T01', 3, 'repair'),
        build('T01', 4, 'unlanded'),
        build('W0', 5, 'fixer'),
        build('W0', 6, 'silent', { startTreeSha: 'a' })
      ],
      landing: [landing('T01', 3), landing('W0', 6)]
    }
    expect(collectLandedAuthors(records, ['T01', 'W0', 'T02'])).toEqual(['fixer', 'repair', 'fallback'])
  })
})

describe('assignReviewers', () => {
  const pass = { id: 'p', rubric: 'r', reviewers: 'different-family' as const, count: 1, defaultReviseRounds: 1 }
  const assign = (authorAgentIds: string[], detections = {}) =>
    assignReviewers({
      config,
      detections,
      pass,
      rules: authorRules(config, { build: [] }, authorAgentIds),
      authorAgentIds,
      standing: [],
      subject: 'W0'
    })

  it('never picks an author', () => {
    const chosen = assign(['claude-opus', 'codex']).map((a) => a.agentId)
    expect(chosen).toHaveLength(1)
    expect(['claude-opus', 'codex']).not.toContain(chosen[0])
  })

  it('tells a listed author that is not the primary one why it cannot review', () => {
    expect(() =>
      assignReviewers({
        config: { ...config, fallbacks: { ...config.fallbacks, codex: [] } },
        detections: {},
        pass: { ...pass, reviewers: ['codex'], count: undefined },
        rules: authorRules(config, { build: [] }, ['claude-opus', 'codex']),
        authorAgentIds: ['claude-opus', 'codex'],
        standing: [],
        subject: 'W0'
      })
    ).toThrow("'codex' wrote this work, and an agent cannot review its own work.")
  })

  it('refuses when only authors are left', () => {
    expect(() => assign(Object.keys(config.agents))).toThrow(NoReviewerAvailableError)
  })
})
