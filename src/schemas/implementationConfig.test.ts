import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { EffectiveSmartFlowsConfigSchema, RawSmartFlowsConfigSchema } from './config'
import { resolveEffectiveConfig } from './presets'

const schemaPath = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../schemas/smartflows.schema.json'
)

const pass = (id: string, rubric: string) => ({
  id,
  rubric,
  reviewers: 'different-family',
  count: 1,
  defaultReviseRounds: 1
})
const sufficiency = pass('sufficiency', 'builtin:plan-sufficiency')
const security = pass('security', 'builtin:security')
const synthesis = (rounds: number) => ({
  agent: 'claude-opus',
  decomposerAgent: 'claude-opus',
  allowAutoApproveForSplit: false,
  maxAutoRevisionsPerInvocation: rounds,
  targetSubtasks: { min: 3, max: 10 }
})
const standardReview = {
  reviewsPerProposal: 1,
  policy: 'different-family',
  rubric: 'builtin:cross-review'
}
const deepPlanning = {
  clarify: { enabled: true, agent: 'claude-opus' },
  proposals: { agents: ['claude-opus', 'agy-gemini', 'opencode'], blind: true },
  crossReview: {
    reviewsPerProposal: 'all-peers',
    policy: 'all-peers',
    rubric: 'builtin:cross-review'
  },
  synthesis: synthesis(4),
  masterReviewPasses: [sufficiency, security]
}

describe('implementation config', () => {
  it('leaves planning unchanged for all four presets', () => {
    const planning = (preset: string) => resolveEffectiveConfig({ version: 1, preset }).planning
    expect(planning('plan-standard')).toEqual({
      clarify: { enabled: true, agent: 'claude-opus' },
      proposals: { agents: ['claude-opus', 'agy-gemini'], blind: true },
      crossReview: standardReview,
      synthesis: synthesis(2),
      masterReviewPasses: [sufficiency]
    })
    expect(planning('plan-deep')).toEqual(deepPlanning)
    expect(planning('full-factory')).toEqual(deepPlanning)
    expect(planning('quick-build')).toEqual({
      clarify: { enabled: false, agent: 'claude-opus' },
      proposals: { agents: ['claude-opus', 'agy-gemini'], blind: true },
      crossReview: standardReview,
      synthesis: synthesis(1),
      masterReviewPasses: [sufficiency]
    })
  })

  it('defaults the soft task target and validates its range', () => {
    const slot = { agent: 'claude-opus', decomposerAgent: 'claude-opus' }
    const config = (targetSubtasks?: unknown) => ({
      version: 1,
      planning: { synthesis: { ...slot, ...(targetSubtasks === undefined ? {} : { targetSubtasks }) } }
    })
    const target = (raw: object) => resolveEffectiveConfig(raw).planning.synthesis.targetSubtasks
    expect(target({ version: 1 })).toEqual({ min: 3, max: 10 })
    expect(target(config())).toEqual({ min: 3, max: 10 })
    expect(target(config({ min: 2, max: 5 }))).toEqual({ min: 2, max: 5 })
    expect(target(config({ min: 1, max: 1 }))).toEqual({ min: 1, max: 1 })

    const parse = (t: unknown) => RawSmartFlowsConfigSchema.safeParse(config(t))
    for (const bad of [{ min: 3 }, { max: 3 }, { min: 1.5, max: 3 }, { min: 0, max: 3 }, { min: '1', max: 3 }]) {
      expect(parse(bad).success, JSON.stringify(bad)).toBe(false)
    }
    expect(parse({ min: 8, max: 4 }).error?.issues.map((i) => i.path)).toEqual([
      ['planning', 'synthesis', 'targetSubtasks', 'max']
    ])

    const root = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'))
    expect(root.properties.planning.properties.synthesis.properties.targetSubtasks).toMatchObject({
      required: ['min', 'max'],
      additionalProperties: false,
      default: { min: 3, max: 10 }
    })
  })

  it('is always present, with exact defaults, and disabled for planning presets', () => {
    expect(resolveEffectiveConfig().implementation).toEqual({
      enabled: false,
      builder: { agent: 'claude-opus', perWave: {}, perSubtask: {}, autoRepairRounds: 2 },
      checks: [],
      finalChecks: [],
      worktreeSetupCmd: null,
      setup: {
        timeoutMinutes: 15,
        cacheKeyFiles: ['package.json', 'pnpm-lock.yaml'],
        cachePaths: ['node_modules'],
        lockfileCmd: null
      },
      codeReviewPasses: [],
      integrationReviewPasses: [],
      sandbox: {
        backend: 'local',
        image: null,
        maxConcurrent: 2,
        cpus: 4,
        memoryMb: 8192,
        checkTimeoutMinutes: 20,
        setupAllowedHosts: ['registry.npmjs.org'],
        hookAllowedHosts: []
      },
      integration: {
        branchPrefix: 'smartflows/',
        hotFiles: [
          'package.json',
          '**/package.json',
          'pnpm-lock.yaml',
          'package-lock.json',
          'yarn.lock'
        ],
        reviewWaves: 'every'
      }
    })
    expect(resolveEffectiveConfig({ preset: 'plan-deep' }).implementation.enabled).toBe(false)
  })

  it('enables the factory presets with their review passes', () => {
    const full = resolveEffectiveConfig({ preset: 'full-factory' }).implementation
    expect(full.enabled).toBe(true)
    expect(full.codeReviewPasses.map((p) => p.rubric)).toEqual([
      'builtin:code-review',
      'builtin:security'
    ])
    expect(full.integrationReviewPasses.map((p) => p.rubric)).toEqual(['builtin:integration-review'])
    expect(full.integration.reviewWaves).toBe('every')

    const quick = resolveEffectiveConfig({ preset: 'quick-build' }).implementation
    expect(quick.enabled).toBe(true)
    expect(quick.codeReviewPasses.map((p) => p.rubric)).toEqual(['builtin:code-review'])
    expect(quick.integrationReviewPasses).toHaveLength(1)
    expect(quick.integration.reviewWaves).toBe('final')
  })

  it('replaces only supplied slots and fills them from schema defaults, not the preset', () => {
    const preset = resolveEffectiveConfig({ preset: 'quick-build' }).implementation
    const checksOnly = resolveEffectiveConfig({
      preset: 'quick-build',
      implementation: { checks: ['pnpm test'] }
    }).implementation
    expect(checksOnly).toEqual({ ...preset, checks: ['pnpm test'] })

    const slots = resolveEffectiveConfig({
      preset: 'quick-build',
      implementation: { integration: { branchPrefix: 'sf/' }, codeReviewPasses: [] }
    }).implementation
    expect(slots.integration.branchPrefix).toBe('sf/')
    expect(slots.integration.reviewWaves).toBe('every')
    expect(slots.codeReviewPasses).toEqual([])
    expect(slots.integrationReviewPasses).toEqual(preset.integrationReviewPasses)
  })

  it('accepts finalChecks and multi-and-final, also on a named workflow', () => {
    const raw = RawSmartFlowsConfigSchema.parse({
      implementation: { finalChecks: ['pnpm e2e'], integration: { reviewWaves: 'multi-and-final' } },
      workflows: {
        mine: {
          extends: 'full-factory',
          implementation: { finalChecks: [], integration: { reviewWaves: 'multi-and-final' } }
        }
      }
    })
    const resolved = resolveEffectiveConfig(raw).implementation
    expect(resolved.finalChecks).toEqual(['pnpm e2e'])
    expect(resolved.integration.reviewWaves).toBe('multi-and-final')
  })

  it('checks agent references only when enabled', () => {
    const cases = [
      { builder: { agent: 'ghost' } },
      { builder: { perWave: { '1': 'ghost' } } },
      { builder: { perSubtask: { T01: 'ghost' } } },
      { codeReviewPasses: [{ ...pass('x', 'r'), reviewers: ['ghost'] }] },
      { integrationReviewPasses: [{ ...pass('x', 'r'), reviewers: ['ghost'] }] }
    ]
    for (const impl of cases) {
      expect(() => resolveEffectiveConfig({ implementation: impl })).not.toThrow()
      expect(() => resolveEffectiveConfig({ implementation: { ...impl, enabled: true } })).toThrow(
        /implementation\..*unknown agent 'ghost'/
      )
    }
  })

  it('rejects malformed wave keys and unknown backends', () => {
    const ok = (v: unknown) => RawSmartFlowsConfigSchema.safeParse({ implementation: v }).success
    expect(ok({ builder: { perWave: { first: 'codex' } } })).toBe(false)
    expect(ok({ sandbox: { backend: 'podman' } })).toBe(false)
  })

  it('keeps recursive key parity with smartflows.schema.json', () => {
    const root = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'))
    const deref = (node: any): any =>
      node.$ref
        ? node.$ref
            .slice(2)
            .split('/')
            .reduce((n: any, k: string) => n[k], root)
        : node
    const unwrap = (t: z.ZodTypeAny): z.ZodTypeAny =>
      t instanceof z.ZodOptional || t instanceof z.ZodNullable
        ? unwrap(t.unwrap())
        : t instanceof z.ZodDefault
          ? unwrap(t.removeDefault())
          : t instanceof z.ZodEffects
            ? unwrap(t.innerType())
            : t
    const compared: string[] = []
    const compare = (zodType: z.ZodTypeAny, jsonNode: any, where: string): void => {
      const t = unwrap(zodType)
      const j = deref(jsonNode)
      if (t instanceof z.ZodArray) return compare(t.element, j.items, `${where}[]`)
      if (t instanceof z.ZodRecord) return compare(t.valueSchema, j.additionalProperties, `${where}{}`)
      if (!(t instanceof z.ZodObject)) return
      compared.push(where)
      expect(j.additionalProperties, where).toBe(false)
      expect(t._def.unknownKeys, where).toBe('strict')
      expect(Object.keys(j.properties).sort(), where).toEqual(Object.keys(t.shape).sort())
      for (const [k, v] of Object.entries(t.shape)) {
        compare(v as z.ZodTypeAny, j.properties[k], `${where}.${k}`)
      }
    }
    compare(RawSmartFlowsConfigSchema, root, 'config')
    expect(compared).toContain('config.agents{}')
    expect(compared).toContain('config.planning.synthesis.targetSubtasks')
    expect(compared).toContain('config.workflows{}')
    expect(compared).toContain('config.workflows{}.implementation.integration')
    expect(compared).toHaveLength(36)
    expect(EffectiveSmartFlowsConfigSchema._def.unknownKeys).toBe('strict')
  })
})
