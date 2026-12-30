import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, type DetectionResult } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PRESET_NAMES, type PresetName } from '../schemas/config'
import { resolveEffectiveConfig } from '../schemas/presets'
import { isClarifyAnsweredForCurrentBrief } from './clarifyGate'
import { computeFinalGateConfigHash, computeGateConfigHash } from './implementation/hashing'
import type { SubtaskNode } from '../schemas/artifacts'
import type { EffectiveSmartFlowsConfig, ImplementationConfig } from '../schemas/config'
import { loadProjectConfig, previewBatchCost, saveProjectConfig } from './configLoader'
import { loadManifest } from './locks'
import { REQUIRED_PLAN_HEADINGS } from '../index'
import { SmartFlowsEngine } from './workflows'

function buildValidPlanMarkdown(title: string): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, idx) => [
      `## ${idx + 1}. ${h}`,
      '',
      `Concrete specification content for **${h}** in ${title}.`,
      ''
    ])
  ].join('\n')
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@smartflows.local'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'SmartFlows Test'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'demo' }))
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const x = 1\n')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
}

const FAKE_AGENTS = {
  'claude-opus': {
    provider: 'fake' as const,
    model: 'claude-opus-fake',
    family: 'anthropic' as const,
    effort: 'medium' as const,
    requireSubscriptionAuth: true
  },
  'agy-gemini': {
    provider: 'fake' as const,
    model: 'gemini-neon-fake',
    family: 'google' as const,
    effort: 'medium' as const,
    requireSubscriptionAuth: true
  },
  codex: {
    provider: 'fake' as const,
    model: 'gpt-5-codex-fake',
    family: 'openai' as const,
    effort: 'medium' as const,
    requireSubscriptionAuth: true
  },
  opencode: {
    provider: 'fake' as const,
    model: 'opencode-fake',
    family: 'other' as const,
    effort: 'medium' as const,
    requireSubscriptionAuth: true
  }
}

function makeFakeProvider(clarifyQuestions: unknown[] = []): FakeProvider {
  const repeat = <T>(n: number, item: T): T[] => Array.from({ length: n }, () => item)
  return new FakeProvider([
    // Clarify
    ...repeat(4, {
      match: { promptIncludes: 'Determine ONLY whether there are critical product' },
      output: { questions: clarifyQuestions }
    }),
    // Plan proposals
    ...repeat(10, {
      match: { promptIncludes: 'authoring Plan Proposal' },
      output: buildValidPlanMarkdown('Plan Proposal')
    }),
    // Proposal cross-reviews
    ...repeat(20, {
      match: { promptIncludes: 'conducting Cross-Review' },
      output: {
        summary: 'Looks good.',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    }),
    // Master Step A (Markdown)
    ...repeat(4, {
      match: { promptIncludes: 'synthesizing the authoritative `02-master-plan.md`' },
      output: buildValidPlanMarkdown('Master Plan'),
      sessionId: 'synth-sess'
    }),
    // Master Step B (JSON ledger + decisions)
    ...repeat(4, {
      match: { promptIncludes: 'produce Step B' },
      output: {
        executiveSummary: 'Unified master plan.',
        entries: [],
        decisions: []
      }
    }),
    // Master review passes (approved on first pass, no revisions)
    ...repeat(8, {
      match: { promptIncludes: 'Master Plan Review' },
      output: {
        approved: true,
        summary: 'Approved.',
        rubricChecks: [],
        spotChecks: [],
        blockingIssues: [],
        nonBlockingNotes: []
      }
    })
  ])
}

let tmpRoot: string
let repoRoot: string
let homeDir: string
let workRootDir: string
let lockDir: string

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-preview-cost-'))
  repoRoot = path.join(tmpRoot, 'repo')
  homeDir = path.join(tmpRoot, 'home')
  workRootDir = path.join(tmpRoot, 'work')
  lockDir = path.join(tmpRoot, 'locks')
  fs.mkdirSync(repoRoot, { recursive: true })
  initGitRepo(repoRoot)
})

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

function createEngineForPreset(preset: PresetName, clarifyQuestions: unknown[] = []) {
  saveProjectConfig(repoRoot, {
    version: 1,
    preset,
    agents: FAKE_AGENTS
  })
  const fake = makeFakeProvider(clarifyQuestions)
  const registry = new CliAgentRegistry({ fake })
  const startedByAgent: Record<string, number> = {}
  let totalStarts = 0
  const engine = new SmartFlowsEngine({
    repoRoot,
    homeDir,
    registry,
    lockDir,
    workRootDir,
    onEvent: (ev) => {
      if (ev.type === 'agent-run-started') {
        totalStarts += 1
        startedByAgent[ev.agentId] = (startedByAgent[ev.agentId] ?? 0) + 1
      }
    }
  })
  const resetCounts = () => {
    totalStarts = 0
    for (const k of Object.keys(startedByAgent)) delete startedByAgent[k]
  }
  return {
    engine,
    registry,
    getCounts: () => ({ totalStarts, byAgent: { ...startedByAgent } }),
    resetCounts
  }
}

describe('previewBatchCost matches actual engine runs across all four presets', () => {
  for (const preset of PRESET_NAMES) {
    it(`matches plan, master (without revisions), and propose --auto-review for '${preset}'`, async () => {
      const { engine, registry, getCounts, resetCounts } = createEngineForPreset(preset)
      const config = loadProjectConfig(repoRoot).effective
      const detections = await registry.detectAll()

      await engine.createTask({ slug: `task-${preset}`, briefContent: '# Brief\nBuild it.\n' })

      // 1. plan (Clarify asks nothing)
      const planPreview = previewBatchCost({ action: 'plan', config, detections })
      const planRes = await engine.runPlanBatch({ slug: `task-${preset}` })
      expect(planRes.pausedAtClarify).toBe(false)
      expect(getCounts().totalStarts).toBe(planPreview.totalPlannedRuns)
      expect(getCounts().byAgent).toEqual(planPreview.byAgent)

      // 2. master (without revisions)
      resetCounts()
      const masterPreview = previewBatchCost({ action: 'master', config, detections })
      const masterRes = await engine.runMaster({ slug: `task-${preset}` })
      expect(masterRes.status).toBe('verified')
      expect(getCounts().totalStarts).toBe(masterPreview.totalPlannedRuns)
      expect(getCounts().byAgent).toEqual(masterPreview.byAgent)

      // skipInitialSynthesis removes exactly the two synthesis turns
      const masterSkipPreview = previewBatchCost({
        action: 'master',
        config,
        detections,
        skipInitialSynthesis: true
      })
      expect(masterSkipPreview.totalPlannedRuns).toBe(masterPreview.totalPlannedRuns - 2)

      // 3. propose with autoReview: true (both full team and single-agent overflow review)
      resetCounts()
      const proposePreview = previewBatchCost({
        action: 'propose',
        config,
        detections,
        autoReview: true
      })
      await engine.runPropose({ slug: `task-${preset}`, autoReview: true })
      expect(getCounts().totalStarts).toBe(proposePreview.totalPlannedRuns)
      expect(getCounts().byAgent).toEqual(proposePreview.byAgent)

      resetCounts()
      const singleProposePreview = previewBatchCost({
        action: 'propose',
        config,
        detections,
        agents: ['claude-opus'],
        autoReview: true
      })
      await engine.runPropose({
        slug: `task-${preset}`,
        agents: ['claude-opus'],
        autoReview: true
      })
      expect(getCounts().totalStarts).toBe(singleProposePreview.totalPlannedRuns)
      expect(getCounts().byAgent).toEqual(singleProposePreview.byAgent)
    })
  }
})

describe('previewBatchCost fallbacks, missing agents/reviewers, and skipClarify', () => {
  it('counts the fallback agent when the primary agent is unavailable in detections', () => {
    const config = resolveEffectiveConfig({ version: 1, preset: 'plan-standard' })
    const missing: DetectionResult = { installed: false, authStatus: 'missing' }
    const ok: DetectionResult = { installed: true, authStatus: 'ok', authMethod: 'oauth' }
    const detections = {
      'claude-code': missing,
      antigravity: ok,
      opencode: ok,
      codex: ok
    }

    const plan = previewBatchCost({ action: 'plan', config, detections })
    // claude-opus falls back to agy-gemini; neither claude-opus nor claude-code should be counted
    expect(plan.byAgent['claude-opus']).toBeUndefined()
    expect(plan.byProvider['claude-code']).toBeUndefined()
    expect(plan.byAgent['agy-gemini']).toBeGreaterThan(0)

    const master = previewBatchCost({ action: 'master', config, detections })
    expect(master.byAgent['claude-opus']).toBeUndefined()
    expect(master.byAgent['agy-gemini']).toBe(2)
    expect(master.byAgent['codex']).toBe(1)
  })

  it('turns missing reviewers and unavailable agents into notes without throwing', () => {
    const singleAgentConfig = resolveEffectiveConfig({
      version: 1,
      agents: {
        only: { provider: 'claude-code', model: 'opus', family: 'anthropic' }
      },
      planning: {
        clarify: { enabled: true, agent: 'only' },
        proposals: { agents: ['only'], blind: true },
        crossReview: { reviewsPerProposal: 1, policy: 'different-family', rubric: 'builtin:cross-review' },
        synthesis: { agent: 'only', decomposerAgent: 'only' },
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
    })

    // Missing peer reviewer in plan
    const planNoReviewer = previewBatchCost({ action: 'plan', config: singleAgentConfig })
    expect(planNoReviewer.totalPlannedRuns).toBe(2) // clarify + 1 proposal, 0 reviews
    expect(planNoReviewer.notes.some((n) => /No callable peer reviewer/i.test(n))).toBe(true)

    // Missing peer reviewer in propose --auto-review
    const proposeNoReviewer = previewBatchCost({
      action: 'propose',
      config: singleAgentConfig,
      autoReview: true
    })
    expect(proposeNoReviewer.totalPlannedRuns).toBe(1)
    expect(proposeNoReviewer.notes.some((n) => /No callable peer reviewer/i.test(n))).toBe(true)

    // Missing reviewer in master (NoReviewerAvailableError -> note)
    const masterNoReviewer = previewBatchCost({ action: 'master', config: singleAgentConfig })
    expect(masterNoReviewer.totalPlannedRuns).toBe(2) // synthesis only
    expect(masterNoReviewer.notes.some((n) => /No callable cross-family reviewer/i.test(n))).toBe(true)

    // Unavailable agent with no fallback (AgentUnavailableError -> note)
    const unavailableDetections = {
      'claude-code': { installed: false, authStatus: 'missing' as const }
    }
    const planUnavailable = previewBatchCost({
      action: 'plan',
      config: singleAgentConfig,
      detections: unavailableDetections
    })
    expect(planUnavailable.totalPlannedRuns).toBe(0)
    expect(planUnavailable.notes.some((n) => /unavailable/i.test(n))).toBe(true)

    const masterUnavailable = previewBatchCost({
      action: 'master',
      config: singleAgentConfig,
      detections: unavailableDetections
    })
    expect(masterUnavailable.totalPlannedRuns).toBe(0)
    expect(masterUnavailable.notes.some((n) => /unavailable/i.test(n))).toBe(true)
  })

  it('skips Clarify after answers for the current brief and counts it again after the brief changes', async () => {
    const { engine, registry, getCounts, resetCounts } = createEngineForPreset('plan-standard', [
      {
        id: 'Q1',
        question: 'Which storage?',
        whyCodeCannotAnswer: 'Product choice',
        options: ['SQLite', 'JSON'],
        defaultOption: 'JSON'
      }
    ])
    const config = loadProjectConfig(repoRoot).effective
    const detections = await registry.detectAll()
    const { taskDir } = await engine.createTask({
      slug: 'clarify-skip',
      briefContent: '# Brief v1\nInitial brief.\n'
    })

    // Before Clarify: not answered -> Clarify is counted (5 runs)
    const skipBefore = isClarifyAnsweredForCurrentBrief(taskDir, loadManifest(taskDir))
    expect(skipBefore).toBe(false)
    expect(previewBatchCost({ action: 'plan', config, detections, skipClarify: skipBefore }).totalPlannedRuns).toBe(5)

    // First plan batch pauses at Clarify Gate
    const paused = await engine.runPlanBatch({ slug: 'clarify-skip' })
    expect(paused.pausedAtClarify).toBe(true)

    // Answer the clarification question
    await engine.answerClarifications({ slug: 'clarify-skip', answers: { Q1: 'JSON' } })

    // After answers for current brief: Clarify is skipped (4 runs) and matches actual runPlanBatch
    const skipAfterAnswers = isClarifyAnsweredForCurrentBrief(taskDir, loadManifest(taskDir))
    expect(skipAfterAnswers).toBe(true)
    const previewAfterAnswers = previewBatchCost({
      action: 'plan',
      config,
      detections,
      skipClarify: skipAfterAnswers
    })
    expect(previewAfterAnswers.totalPlannedRuns).toBe(4)

    resetCounts()
    const resumed = await engine.runPlanBatch({ slug: 'clarify-skip' })
    expect(resumed.pausedAtClarify).toBe(false)
    expect(getCounts().totalStarts).toBe(previewAfterAnswers.totalPlannedRuns)
    expect(getCounts().byAgent).toEqual(previewAfterAnswers.byAgent)

    // Brief changes -> Clarify is needed and counted again (5 runs)
    await engine.updateBrief('clarify-skip', '# Brief v2\nChanged requirements.\n')
    const skipAfterBriefChange = isClarifyAnsweredForCurrentBrief(taskDir, loadManifest(taskDir))
    expect(skipAfterBriefChange).toBe(false)
    expect(
      previewBatchCost({ action: 'plan', config, detections, skipClarify: skipAfterBriefChange })
        .totalPlannedRuns
    ).toBe(5)
  })
})

describe('implement preview', () => {
  const agent = (family: 'anthropic' | 'openai' | 'google') => ({
    provider: 'fake' as const, model: `${family}-model`, family, effort: 'high' as const
  })

  function implementConfig(over: Partial<ImplementationConfig> = {}): EffectiveSmartFlowsConfig {
    const config = resolveEffectiveConfig({ version: 1 })
    const impl = config.implementation
    return {
      ...config,
      agents: {
        a: { ...agent('anthropic'), requireSubscriptionAuth: true },
        b: { ...agent('openai'), requireSubscriptionAuth: true },
        c: { ...agent('google'), requireSubscriptionAuth: true }
      },
      implementation: {
        ...impl,
        enabled: true,
        builder: { ...impl.builder, agent: 'a', perWave: { '0': 'b' }, perSubtask: {} },
        codeReviewPasses: [],
        integrationReviewPasses: [
          { id: 'integration', rubric: 'builtin:integration-review', reviewers: ['b'], defaultReviseRounds: 0 }
        ],
        sandbox: { ...impl.sandbox, backend: 'local' },
        ...over
      }
    }
  }

  const sub = (id: string, wave: number, dependsOn: string[] = []): SubtaskNode =>
    ({ id, wave, dependsOn }) as SubtaskNode
  const graph = { subtasks: [sub('T01', 0), sub('T02', 1, ['T01']), sub('T03', 1), sub('T04', 2, ['T02'])] }
  const preview = (over: Partial<Parameters<typeof previewBatchCost>[0]> = {}) =>
    previewBatchCost({ action: 'implement', config: implementConfig(), graph, ...over })

  it('counts the integration passes of reviewed waves, and never by an author of a covered wave', () => {
    // `b` builds wave 0, so it may review a later wave only when wave 0 had its own review.
    for (const [reviewWaves, reviewed, byB] of [
      // Every wave is reviewed, and `b` may take waves 1 and 2.
      ['every', 3, 2],
      // One review that covers everything, which includes the work of `b`.
      ['final', 1, 0],
      // Wave 1 covers wave 0, and wave 2 stands alone.
      ['multi-and-final', 2, 1]
    ] as const) {
      const integration = { ...implementConfig().implementation.integration, reviewWaves }
      const result = preview({ config: implementConfig({ integration }) })
      const unreviewed = preview({ config: implementConfig({ integration, integrationReviewPasses: [] }) })
      // One run for each of the four subtasks, and one for each reviewed wave.
      expect(result.minRuns, reviewWaves).toBe(4 + reviewed)
      expect((result.byAgent.b ?? 0) - (unreviewed.byAgent.b ?? 0), reviewWaves).toBe(byB)
    }
  })

  it('does not count the wave fixer as an author before it has landed a fix', () => {
    // `b` would fix a wave, but `a` builds everything, so `b` may review.
    const builder = implementConfig().implementation.builder
    const config = implementConfig({
      builder: { ...builder, agent: 'b', perWave: {}, perSubtask: { T01: 'a', T02: 'a', T03: 'a', T04: 'a' } }
    })
    expect(preview({ config }).byAgent.b).toBe(3)
  })

  it('counts the repairs that red final checks cause on the last wave', () => {
    const config = (finalChecks: string[]) =>
      implementConfig({ checks: [], finalChecks, integrationReviewPasses: [] })
    const without = preview({ config: config([]) })
    const withFinal = preview({ config: config(['e2e']) })
    expect(withFinal.minRuns).toBe(without.minRuns)
    expect(withFinal.maxRuns! - without.maxRuns!).toBe(
      config([]).implementation.builder.autoRepairRounds
    )
  })

  it('names builders with their source and fallback, and the longest chain', () => {
    const builder = implementConfig().implementation.builder
    const config = implementConfig({
      builder: { ...builder, perWave: { '1': 'b' }, perSubtask: { T03: 'c' } }
    })
    const result = preview({ config })
    expect(result.builders!.map((b) => [b.scopeId, b.agentId, b.source])).toEqual([
      ['T01', 'a', 'default'], ['T02', 'b', 'wave'], ['T03', 'c', 'subtask'], ['T04', 'a', 'default']
    ])
    expect(result.builders![0]).toMatchObject({ model: 'anthropic-model', effort: 'high' })
    expect(result.builders![0]).not.toHaveProperty('fallbackFor')
    expect(preview({ builder: 'c' }).builders!.every((b) => b.source === 'override')).toBe(true)
    expect(result.longestChain).toEqual(['T01', 'T02', 'T04'])
    expect(result).not.toHaveProperty('place')

    const sandboxed = implementConfig({ sandbox: { ...config.implementation.sandbox, backend: 'docker' } })
    sandboxed.agents.a = { ...sandboxed.agents.a!, provider: 'antigravity', fallback: 'c' } as never
    expect(preview({ config: sandboxed }).builders!.at(-1)).toMatchObject({ agentId: expect.not.stringMatching(/^a$/), fallbackFor: 'a' })
  })

  it('reports the check time of the newest matching baselines, and nothing without them', () => {
    const config = implementConfig({ checks: ['lint'], finalChecks: ['e2e'] })
    const check = (command: string, durationMs: number, over: object = {}) => ({
      id: 'check-001', scopeId: 'baseline', unsandboxed: true,
      configHash: computeGateConfigHash(config.implementation),
      results: [{ command, durationMs }],
      ...over
    })
    const records = (...list: object[]) => ({ build: [], landing: [], check: list }) as never
    const final = check('e2e', 700, {
      id: 'check-003', final: true, configHash: computeFinalGateConfigHash(config.implementation)
    })

    expect(preview({ config })).not.toHaveProperty('checkDuration')
    const measured = preview({
      config,
      records: records(
        check('lint', 100),
        check('lint', 200, { id: 'check-002' }),
        final,
        check('lint', 999, { id: 'check-004', configHash: 'other' }),
        check('lint', 999, { id: 'check-005', unsandboxed: undefined }),
        check('lint', 999, { id: 'check-006', scopeId: 'T01' })
      )
    }).checkDuration
    expect(measured).toEqual({ checksMs: 200, finalChecksMs: 700, recordPath: expect.stringContaining('002') })
    expect(preview({ config, records: records(check('lint', 100)) }).checkDuration).not.toHaveProperty('finalChecksMs')
  })
})
