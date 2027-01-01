import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  FakeProvider,
  type CliProviderId,
  type CliRunRequest,
  type CliRunResult,
  type DetectionResult
} from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CommandConflictError,
  commitMasterPlanWithCas,
  REQUIRED_PLAN_HEADINGS,
  SmartFlowsEngine,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  isClarifyAnsweredForCurrentBrief,
  loadLiveRuns,
  loadManifest,
  registerInFlightCommand,
  saveManifestUnsafe,
  saveProjectConfig,
  type SmartFlowsLiveEvent
} from '../index'
import { SLUG as IMPL_SLUG, installLandingFixture, repo as implRepo } from './implementation/testing/landingFixture'
import { node, setupEngine } from './implementation/testing/fixtures'

vi.setConfig({ testTimeout: 120_000 })

function buildValidPlanMarkdown(title: string): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, idx) => [
      `## ${idx + 1}. ${h}`,
      '',
      `Specification content for **${h}** in ${title}.`,
      ''
    ])
  ].join('\n')
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@smartflows.local'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'SmartFlows Test'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'workflow-demo', scripts: { test: 'vitest run' } }, null, 2)
  )
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const VERSION = 1;\n')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, stdio: 'ignore' })
}

interface RecordedCall {
  provider: CliProviderId
  model?: string
  effort?: string
  prompt: string
}

function createFakeRegistry(params: {
  clarifyQuestions?: Array<{
    id: string
    question: string
    whyCodeCannotAnswer: string
    options: string[]
    defaultOption: string
  }>
  onRun?: (provider: CliProviderId, req: CliRunRequest) => Promise<void> | void
} = {}): { registry: CliAgentRegistry; calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const script = [
    {
      match: { promptIncludes: 'Determine ONLY whether there are critical product' },
      output: { questions: params.clarifyQuestions ?? [] }
    },
    {
      match: { promptIncludes: 'authoring Plan Proposal' },
      output: buildValidPlanMarkdown('Proposal Plan')
    },
    {
      match: { promptIncludes: 'conducting Cross-Review' },
      output: {
        summary: 'Looks clean.',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    },
    {
      match: { promptIncludes: 'synthesizing the authoritative `02-master-plan.md`' },
      output: buildValidPlanMarkdown('Master Plan'),
      sessionId: 'master-sess'
    },
    {
      match: { promptIncludes: 'produce Step B' },
      output: {
        executiveSummary: 'Unified master plan.',
        entries: [],
        decisions: [
          {
            id: 'D1',
            topic: 'Architecture',
            chosenDesign: 'Modular design',
            rejectedAlternatives: [],
            rationale: 'Clean separation',
            sourceIds: []
          }
        ]
      }
    },
    {
      match: { promptIncludes: 'Master Plan Review' },
      output: {
        approved: true,
        summary: 'Approved.',
        rubricChecks: [{ criterion: 'Completeness', passed: true, notes: 'Good' }],
        spotChecks: [],
        blockingIssues: [],
        nonBlockingNotes: []
      }
    },
    {
      match: { promptIncludes: 'Decompose the APPROVED Master Plan' },
      output: {
        subtasks: [
          {
            id: 'T01',
            slug: 't01-work',
            title: 'Implement work',
            wave: 0,
            isSharedContractWave0: false,
            dependsOn: [],
            ownedPaths: ['src/index.ts'],
            verifyCommands: ['pnpm test'],
            specMarkdown: '# T01\nDo the work.'
          }
        ],
        sizeJustification: 'One change.',
        manualWork: []
      }
    }
  ]

  const makeAdapter = (id: CliProviderId, family: string) => ({
    id,
    displayName: `Fake ${id}`,
    defaultFamily: family as any,
    async detect(): Promise<DetectionResult> {
      return {
        installed: true,
        version: '1.0.0-fake',
        authStatus: 'ok',
        authMethod: 'subscription',
        authDetail: 'Fake subscription ready',
        ...(id === 'opencode' ? { opencodeProviders: ['opencode'] } : {})
      }
    },
    async run(req: CliRunRequest): Promise<CliRunResult> {
      calls.push({ provider: id, model: req.model, effort: req.effort, prompt: req.prompt })
      await params.onRun?.(id, req)
      return new FakeProvider(script).run(req)
    }
  })

  const registry = new CliAgentRegistry({
    fake: makeAdapter('fake', 'other') as any,
    'claude-code': makeAdapter('claude-code', 'anthropic') as any,
    antigravity: makeAdapter('antigravity', 'google') as any,
    opencode: makeAdapter('opencode', 'other') as any,
    codex: makeAdapter('codex', 'openai') as any
  })
  return { registry, calls }
}

describe('Engine task workflows, leases, races and missing-workflow state', () => {
  let tmpRoot: string
  let repoDir: string
  let homeDir: string
  let prevHome: string | undefined

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-taskwf-'))
    repoDir = path.join(tmpRoot, 'repo')
    homeDir = path.join(tmpRoot, 'home')
    fs.mkdirSync(repoDir, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })
    initGitRepo(repoDir)
    prevHome = process.env.SMARTFLOWS_HOME
    process.env.SMARTFLOWS_HOME = homeDir
  })

  afterEach(() => {
    if (prevHome === undefined) delete process.env.SMARTFLOWS_HOME
    else process.env.SMARTFLOWS_HOME = prevHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('runs a plan-deep task in a plan-standard project with 3 high-effort planners, all peer reviews and both master passes', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const { registry, calls } = createFakeRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })

    const created = await engine.createTask({
      slug: 'deep-task',
      workflow: 'plan-deep',
      briefContent: '# Deep Task\nNeeds thorough review.\n'
    })
    expect(created.manifest.workflow).toBe('plan-deep')
    expect(created.manifest.preset).toBe('plan-deep')

    const batch = await engine.runPlanBatch({ slug: 'deep-task' })
    expect(batch.pausedAtClarify).toBe(false)
    expect(batch.proposalsCreated).toHaveLength(3)
    // 3 proposals x 2 peers each = 6 peer reviews
    expect(batch.reviewsCreated).toHaveLength(6)

    const proposalCalls = calls.filter((c) => c.prompt.includes('authoring Plan Proposal'))
    expect(proposalCalls).toHaveLength(3)
    expect(proposalCalls.every((c) => c.effort === 'high')).toBe(true)

    const masterRes = await engine.runMaster({ slug: 'deep-task' })
    expect(masterRes.status).toBe('verified')
    const status = await engine.getTaskStatus('deep-task')
    expect(status.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })
    expect(status.state.masterPlanState.passStatuses.map((p) => p.passId)).toEqual([
      'sufficiency',
      'security'
    ])
    expect(status.state.masterPlanState.allPassesVerifiedOnLatestAgentRevision).toBe(true)
  })

  it('runs two tasks with different workflows at the same time and records different agents and passes', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'quick-plan': {
          extends: 'quick-build',
          planning: {
            clarify: { enabled: false, agent: 'claude-opus' },
            proposals: { agents: ['claude-opus', 'agy-gemini'], blind: true },
            masterReviewPasses: [
              {
                id: 'sufficiency',
                rubric: 'builtin:plan-sufficiency',
                reviewers: 'different-family',
                count: 1,
                defaultReviseRounds: 0
              }
            ]
          }
        }
      }
    })
    const { registry } = createFakeRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })

    await engine.createTask({ slug: 'task-deep', workflow: 'plan-deep', briefContent: '# Deep\n' })
    await engine.createTask({ slug: 'task-quick', workflow: 'quick-plan', briefContent: '# Quick\n' })

    const [deepBatch, quickBatch] = await Promise.all([
      engine.runPlanBatch({ slug: 'task-deep' }),
      engine.runPlanBatch({ slug: 'task-quick' })
    ])
    expect(deepBatch.proposalsCreated).toHaveLength(3)
    expect(deepBatch.reviewsCreated).toHaveLength(6)
    expect(quickBatch.proposalsCreated).toHaveLength(2)
    expect(quickBatch.reviewsCreated).toHaveLength(2)

    await Promise.all([
      engine.runMaster({ slug: 'task-deep' }),
      engine.runMaster({ slug: 'task-quick' })
    ])

    const [deepStatus, quickStatus] = await Promise.all([
      engine.getTaskStatus('task-deep'),
      engine.getTaskStatus('task-quick')
    ])
    expect(deepStatus.manifest.proposals.map((p) => p.agentId).sort()).toEqual([
      'agy-gemini',
      'claude-opus',
      'opencode'
    ])
    expect(quickStatus.manifest.proposals.map((p) => p.agentId).sort()).toEqual([
      'agy-gemini',
      'claude-opus'
    ])
    expect(deepStatus.state.masterPlanState.passStatuses.map((p) => p.passId)).toEqual([
      'sufficiency',
      'security'
    ])
    expect(quickStatus.state.masterPlanState.passStatuses.map((p) => p.passId)).toEqual([
      'sufficiency'
    ])
  })

  it('reads old manifests with preset: "plan-deep" (follows project) and preset: "nonsense"', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const { registry } = createFakeRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })

    const makeLegacy = (slug: string, presetValue: string) => {
      const taskDir = path.join(repoDir, 'tasks', slug)
      fs.mkdirSync(path.join(taskDir, 'data'), { recursive: true })
      fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), `# ${slug}\n`)
      fs.writeFileSync(
        path.join(taskDir, 'data', 'manifest.json'),
        JSON.stringify({
          version: 1,
          slug,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          preset: presetValue,
          brief: { path: '00-task-brief.md', sha256: 'abc' },
          proposals: [],
          proposalReviews: [],
          masterReviews: []
        })
      )
    }

    makeLegacy('legacy-deep', 'plan-deep')
    makeLegacy('legacy-nonsense', 'nonsense')

    const s1 = await engine.getTaskStatus('legacy-deep')
    expect(s1.workflow).toEqual({ choice: null, name: 'plan-standard' })
    expect(s1.config.preset).toBe('plan-standard')
    expect(s1.config.planning.proposals.agents).toHaveLength(2)

    const s2 = await engine.getTaskStatus('legacy-nonsense')
    expect(s2.workflow).toEqual({ choice: null, name: 'plan-standard' })
    expect(s2.state.workflowIssue).toBeUndefined()
  })

  it('rejects unknown or unavailable workflows before mkdir, and adopts a folder with only a brief', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'claude-opus': {
          provider: 'claude-code',
          model: 'opus',
          family: 'anthropic',
          effort: 'medium',
          requireSubscriptionAuth: true
        },
        'agy-gemini': {
          provider: 'antigravity',
          model: 'gemini-4-neon-medium',
          family: 'google',
          effort: 'medium',
          requireSubscriptionAuth: true
        }
      }
    })
    const { registry } = createFakeRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })

    await expect(
      engine.createTask({ slug: 'bad-wf', workflow: 'does-not-exist', briefContent: '# X\n' })
    ).rejects.toBeInstanceOf(UnknownWorkflowError)
    expect(fs.existsSync(path.join(repoDir, 'tasks', 'bad-wf'))).toBe(false)

    // plan-deep needs `opencode`, which the project removed -> unavailable, no folder created
    await expect(
      engine.createTask({ slug: 'unavail-wf', workflow: 'plan-deep', briefContent: '# X\n' })
    ).rejects.toBeInstanceOf(WorkflowUnavailableError)
    expect(fs.existsSync(path.join(repoDir, 'tasks', 'unavail-wf'))).toBe(false)

    // Missing briefFilePath also creates no folder
    await expect(
      engine.createTask({ slug: 'no-brief', briefFilePath: 'missing-brief.md' })
    ).rejects.toThrow()
    expect(fs.existsSync(path.join(repoDir, 'tasks', 'no-brief'))).toBe(false)

    // Folder with only a brief can be planned directly (adopted without a stored workflow)
    const briefOnlyDir = path.join(repoDir, 'tasks', 'brief-only')
    fs.mkdirSync(briefOnlyDir, { recursive: true })
    fs.writeFileSync(path.join(briefOnlyDir, '00-task-brief.md'), '# Brief Only\nAdopt me.\n')

    const batch = await engine.runPlanBatch({ slug: 'brief-only' })
    expect(batch.proposalsCreated).toHaveLength(2)
    const manifest = loadManifest(briefOnlyDir)
    expect(manifest.workflow).toBeUndefined()
    expect(manifest.preset).toBe('plan-standard')
  })

  it('ends the plan lease before getTaskStatus and task-updated on both Clarify pause and full completion', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const events: Array<{ event: SmartFlowsLiveEvent; inFlightAtEvent: string[] }> = []
    let taskDir = ''

    const { registry } = createFakeRegistry({
      clarifyQuestions: [
        {
          id: 'Q1',
          question: 'Pick a storage engine?',
          whyCodeCannotAnswer: 'Product choice',
          options: ['SQLite', 'Postgres'],
          defaultOption: 'SQLite'
        }
      ]
    })

    const engine = new SmartFlowsEngine({
      repoRoot: repoDir,
      homeDir,
      registry,
      onEvent: (event) => {
        if (event.type === 'task-updated' && taskDir && fs.existsSync(taskDir)) {
          events.push({
            event,
            inFlightAtEvent: loadLiveRuns(taskDir).map((r) => r.command)
          })
        }
      }
    })

    const created = await engine.createTask({ slug: 'lease-task', briefContent: '# Lease Test\n' })
    taskDir = created.taskDir
    events.length = 0

    // 1. Pause at Clarify Gate
    const paused = await engine.runPlanBatch({ slug: 'lease-task' })
    expect(paused.pausedAtClarify).toBe(true)
    expect(paused.state.badge).toBe('NEEDS_CLARIFICATION')
    expect(paused.state.inFlightRuns).toEqual([])
    expect(loadLiveRuns(taskDir)).toEqual([])
    expect(events.length).toBeGreaterThanOrEqual(1)
    const pauseEvent = events[events.length - 1]!
    expect(pauseEvent.event.type === 'task-updated' && pauseEvent.event.badge).toBe(
      'NEEDS_CLARIFICATION'
    )
    expect(pauseEvent.inFlightAtEvent).toEqual([])
    expect(isClarifyAnsweredForCurrentBrief(taskDir, loadManifest(taskDir))).toBe(false)

    // Answer clarifications -> helper now returns true
    await engine.answerClarifications({ slug: 'lease-task', answers: { Q1: 'SQLite' } })
    expect(isClarifyAnsweredForCurrentBrief(taskDir, loadManifest(taskDir))).toBe(true)
    events.length = 0

    // 2. Complete batch
    const completed = await engine.runPlanBatch({ slug: 'lease-task' })
    expect(completed.pausedAtClarify).toBe(false)
    expect(completed.state.badge).toBe('WORKBENCH_READY')
    expect(completed.state.inFlightRuns).toEqual([])
    expect(loadLiveRuns(taskDir)).toEqual([])
    const completeEvent = events[events.length - 1]!
    expect(completeEvent.event.type === 'task-updated' && completeEvent.event.badge).toBe(
      'WORKBENCH_READY'
    )
    expect(completeEvent.inFlightAtEvent).toEqual([])
  })

  it('catches manifest workflow races: before leasing, during context building, between batch steps, and between approve and split', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' }
      }
    })

    // Race 1: between resolving and leasing (directly via registerInFlightCommand)
    {
      const { registry } = createFakeRegistry()
      const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })
      const { taskDir } = await engine.createTask({ slug: 'race-lease', briefContent: '# R1\n' })
      const resolved = await engine.requireTaskConfig('race-lease')
      expect(resolved.workflow.choice).toBeNull()

      const m = loadManifest(taskDir)
      m.workflow = 'plan-deep'
      saveManifestUnsafe(taskDir, m)

      await expect(
        registerInFlightCommand({
          taskDir,
          command: 'propose',
          expectedWorkflow: resolved.workflow.choice
        })
      ).rejects.toBeInstanceOf(CommandConflictError)
      expect(loadLiveRuns(taskDir)).toEqual([])
    }

    // Race 2: during context building / before first step of batch (simulate by mutating manifest
    // on the first agent run hook or right after plan lease is acquired)
    {
      let mutateBeforePropose = true
      const { registry, calls } = createFakeRegistry({
        onRun: (_provider, req) => {
          if (mutateBeforePropose && req.prompt.includes('Determine ONLY whether')) {
            mutateBeforePropose = false
            const td = path.join(repoDir, 'tasks', 'race-batch-steps')
            const m = loadManifest(td)
            m.workflow = 'plan-deep'
            saveManifestUnsafe(td, m)
          }
        }
      })
      saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
      const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })
      const { taskDir } = await engine.createTask({
        slug: 'race-batch-steps',
        briefContent: '# R2\n'
      })

      await expect(engine.runPlanBatch({ slug: 'race-batch-steps' })).rejects.toBeInstanceOf(
        CommandConflictError
      )
      // Clarify ran, then manifest changed, so propose was refused before any planner ran,
      // and the plan lease was cleaned up.
      expect(calls.filter((c) => c.prompt.includes('authoring Plan Proposal'))).toHaveLength(0)
      expect(loadLiveRuns(taskDir)).toEqual([])
    }

    // Race 3: during context building (before clarify/propose starts)
    {
      saveProjectConfig(repoDir, {
        version: 1,
        preset: 'plan-standard',
        planning: { clarify: { enabled: false, agent: 'claude-opus' } }
      })
      const { registry, calls } = createFakeRegistry()
      let mutated = false
      const engine = new SmartFlowsEngine({
        repoRoot: repoDir,
        homeDir,
        registry,
        onEvent: (ev) => {
          // Mutate manifest right when `plan` lease starts (which is right before buildDeterministicContext)
          if (!mutated && ev.type === 'task-activity' && ev.reason === 'plan started') {
            mutated = true
            const td = path.join(repoDir, 'tasks', 'race-context')
            const m = loadManifest(td)
            m.workflow = 'plan-deep'
            saveManifestUnsafe(td, m)
          }
        }
      })
      const { taskDir } = await engine.createTask({ slug: 'race-context', briefContent: '# R3\n' })
      await expect(engine.runPlanBatch({ slug: 'race-context' })).rejects.toBeInstanceOf(
        CommandConflictError
      )
      expect(calls).toHaveLength(0)
      expect(loadLiveRuns(taskDir)).toEqual([])
    }

    // Race 4: between approve and split
    {
      saveProjectConfig(repoDir, {
        version: 1,
        preset: 'plan-standard',
        planning: { clarify: { enabled: false, agent: 'claude-opus' } }
      })
      const { registry, calls } = createFakeRegistry()
      let mutated = false
      const engine = new SmartFlowsEngine({
        repoRoot: repoDir,
        homeDir,
        registry,
        onEvent: (ev) => {
          if (!mutated && ev.type === 'task-activity' && ev.reason === 'approve completed') {
            mutated = true
            const td = path.join(repoDir, 'tasks', 'race-approve-split')
            const m = loadManifest(td)
            m.workflow = 'plan-deep'
            saveManifestUnsafe(td, m)
          }
        }
      })
      const { taskDir } = await engine.createTask({
        slug: 'race-approve-split',
        briefContent: '# R4\n'
      })
      await engine.runPlanBatch({ slug: 'race-approve-split' })
      await engine.runMaster({ slug: 'race-approve-split' })
      calls.length = 0

      await expect(
        engine.runApprove({ slug: 'race-approve-split', split: true })
      ).rejects.toBeInstanceOf(CommandConflictError)
      // Decomposer never started
      expect(calls.filter((c) => c.prompt.includes('Decompose the APPROVED'))).toHaveLength(0)
      expect(loadLiveRuns(taskDir)).toEqual([])
    }
  })

  it('finishes a running batch with its first configuration while smartflows.json is broken', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const configPath = path.join(repoDir, 'smartflows.json')
    const valid = fs.readFileSync(configPath, 'utf-8')
    let broken = false
    const { registry } = createFakeRegistry({
      onRun: (_provider, req) => {
        if (!broken && req.prompt.includes('Determine ONLY whether')) {
          broken = true
          fs.writeFileSync(configPath, '{ "version": 1, ')
        }
      }
    })
    const engine = new SmartFlowsEngine({
      repoRoot: repoDir,
      homeDir,
      registry,
      onEvent: (ev) => {
        if (ev.type === 'task-activity' && ev.reason === 'plan completed') {
          fs.writeFileSync(configPath, valid)
        }
      }
    })
    await engine.createTask({ slug: 'broken-config', briefContent: '# B\n' })
    const result = await engine.runPlanBatch({ slug: 'broken-config', notes: 'Keep it small' })
    expect(broken).toBe(true)
    expect(result.proposalsCreated).toHaveLength(2)
    expect(result.reviewsCreated).toHaveLength(2)
  })

  it('handles missing workflow with masterReviewPasses: [] (not verified, cannot approve/split)', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' },
        masterReviewPasses: []
      },
      workflows: {
        ephemeral: { extends: 'plan-standard' }
      }
    })
    const { registry } = createFakeRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, homeDir, registry })

    await engine.createTask({ slug: 'empty-passes', workflow: 'ephemeral', briefContent: '# E\n' })
    await engine.runPlanBatch({ slug: 'empty-passes' })
    await engine.runMaster({ slug: 'empty-passes' })

    // Remove the named workflow; fallback project config has masterReviewPasses: []
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' },
        masterReviewPasses: []
      }
    })

    const status = await engine.getTaskStatus('empty-passes')
    expect(status.workflow.issue).toMatchObject({
      name: 'ephemeral',
      canChange: true
    })
    expect(status.state.workflowIssue).toMatchObject({
      name: 'ephemeral',
      canChange: true
    })
    expect(status.state.masterPlanState.allPassesVerifiedOnLatestAgentRevision).toBe(false)
    expect(status.state.canApproveDirectly).toBe(false)
    expect(status.state.canSplit).toBe(false)
    expect(status.state.nextRunStep.action).toBe('pause')
    expect(status.state.badge).not.toBe('MASTER_VERIFIED')
    await expect(engine.requireTaskConfig('empty-passes')).rejects.toBeInstanceOf(
      UnknownWorkflowError
    )
    await expect(engine.runApprove({ slug: 'empty-passes' })).rejects.toBeInstanceOf(
      UnknownWorkflowError
    )

    // Closed tasks keep `done` even when workflow is missing
    await engine.setTaskResolution({ slug: 'empty-passes', status: 'COMPLETED' })
    const closedStatus = await engine.getTaskStatus('empty-passes')
    expect(closedStatus.state.badge).toBe('COMPLETED')
    expect(closedStatus.state.nextRunStep.action).toBe('done')
    expect(closedStatus.state.workflowIssue).toBeUndefined()
    await engine.setTaskResolution({ slug: 'empty-passes', status: 'OPEN' })
    expect((await engine.getTaskStatus('empty-passes')).state.workflowIssue).toBeDefined()
  })
})

describe('Missing workflow during and after an implementation build', () => {
  installLandingFixture()

  it('keeps stop, details, diff and openArtifactGates working during a live build and after completion, and gates readyToMerge even with masterReviewPasses: []', async () => {
    let deleteDuringBuild = true
    let sawLiveStop = false
    let engineRef: SmartFlowsEngine | undefined

    const saveImplConfig = (withWorkflow: boolean) => {
      saveProjectConfig(implRepo, {
        version: 1,
        preset: 'plan-standard',
        planning: { masterReviewPasses: [] },
        implementation: {
          enabled: true,
          checks: [],
          codeReviewPasses: [],
          integrationReviewPasses: [],
          sandbox: { backend: 'fake' }
        },
        ...(withWorkflow
          ? {
              workflows: {
                custombuild: {
                  extends: 'quick-build',
                  implementation: {
                    enabled: true,
                    checks: [],
                    codeReviewPasses: [],
                    integrationReviewPasses: []
                  }
                }
              }
            }
          : {})
      })
    }

    const t = await setupEngine({
      build: async ({ scopeId, write }) => {
        write(`src/${scopeId}.ts`, `${scopeId}\n`)
        if (deleteDuringBuild && scopeId === 'T01' && engineRef) {
          deleteDuringBuild = false
          // Delete the workflow while the build is live!
          saveImplConfig(false)
          // While live, getTaskStatus, getImplementation, and stopImplementation all keep working
          const liveStatus = await engineRef.getTaskStatus(IMPL_SLUG)
          expect(liveStatus.state.badge).toBe('IMPLEMENTING')
          expect(liveStatus.state.workflowIssue).toMatchObject({
            name: 'custombuild',
            canChange: false
          })
          const liveDetail = await engineRef.getImplementation(IMPL_SLUG)
          expect(liveDetail.state?.running).toBe(true)
          const stopped = await engineRef.stopImplementation(IMPL_SLUG)
          sawLiveStop = stopped.stopping
        }
      }
    })
    engineRef = t.engine
    saveImplConfig(true)

    // Point the task at `custombuild`
    const manifest = loadManifest(t.taskDir)
    manifest.workflow = 'custombuild'
    saveManifestUnsafe(t.taskDir, manifest)

    // Run live build — T01 deletes the workflow and requests stop; T01 finishes cleanly
    const firstRun = await t.engine.runImplement({ slug: IMPL_SLUG })
    expect(sawLiveStop).toBe(true)
    expect(firstRun.outcome).toBe('paused')
    expect(firstRun.state.workflowIssue).toMatchObject({
      name: 'custombuild',
      canChange: false
    })
    expect(firstRun.state.canImplement).toBe(false)

    // Next implement attempt is refused while workflow is missing
    await expect(t.engine.runImplement({ slug: IMPL_SLUG, resume: true })).rejects.toBeInstanceOf(
      UnknownWorkflowError
    )

    // Details, diff and openArtifactGates keep working while workflow is missing
    const detail = await t.engine.getImplementation(IMPL_SLUG)
    expect(detail.state?.started).toBe(true)
    expect(detail.state?.subtasks.find((s) => s.subtaskId === 'T01')?.latestBuildId).toBeDefined()
    const diff = await t.engine.getImplementationDiff(IMPL_SLUG, 'T01')
    expect(diff.diff).toContain('src/T01.ts')
    const gates = await t.engine.openArtifactGates(IMPL_SLUG)
    expect(gates.ok).toBe(true)

    // Restore workflow, finish the build to ready-to-merge, then delete workflow again
    saveImplConfig(true)
    const finished = await t.engine.runImplement({ slug: IMPL_SLUG, resume: true })
    expect(finished.outcome).toBe('ready-to-merge')
    expect(finished.state.badge).toBe('READY_TO_MERGE')
    expect(finished.state.implementation?.readyToMerge).toBe(true)

    // Delete the workflow after completion; fallback config has masterReviewPasses: []
    saveImplConfig(false)
    const afterDelete = await t.engine.getTaskStatus(IMPL_SLUG)
    expect(afterDelete.state.workflowIssue).toMatchObject({
      name: 'custombuild',
      canChange: false
    })
    expect(afterDelete.state.masterPlanState.allPassesVerifiedOnLatestAgentRevision).toBe(false)
    expect(afterDelete.state.implementation?.readyToMerge).toBe(false)
    expect(afterDelete.state.badge).toBe('IMPLEMENTATION_PAUSED')
    expect(afterDelete.state.canApproveDirectly).toBe(false)
    expect(afterDelete.state.canSplit).toBe(false)
    expect(afterDelete.state.canImplement).toBe(false)
    expect(afterDelete.state.nextRunStep.action).toBe('pause')

    // The implementation detail applies the same gate as the task status (#10)
    expect((await t.engine.getImplementation(IMPL_SLUG)).state?.readyToMerge).toBe(false)

    // Details, diff, and openArtifactGates still work after completion with missing workflow
    expect((await t.engine.getImplementation(IMPL_SLUG)).state?.landedSubtaskIds).toHaveLength(4)
    expect((await t.engine.getImplementationDiff(IMPL_SLUG, 'T04')).diff).toContain('src/T04.ts')
    const gatesAfter = await t.engine.openArtifactGates(IMPL_SLUG)
    expect(gatesAfter.ok).toBe(true)
  })
})

describe('Broken config at the end of a run', () => {
  let tmpRoot: string
  let repoDir: string
  let configPath: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-broken-'))
    repoDir = path.join(tmpRoot, 'repo')
    fs.mkdirSync(repoDir, { recursive: true })
    vi.stubEnv('SMARTFLOWS_HOME', path.join(tmpRoot, 'home'))
    initGitRepo(repoDir)
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    configPath = path.join(repoDir, 'smartflows.json')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  /** Breaks the file at the `nth` agent run whose prompt contains `marker`, once armed. */
  async function setup(params: { questions?: boolean } = {}) {
    let armed: { marker: string; nth: number } | undefined
    const { registry } = createFakeRegistry({
      clarifyQuestions: params.questions
        ? [
            {
              id: 'Q1',
              question: 'Which store?',
              whyCodeCannotAnswer: 'Product choice',
              options: ['A', 'B'],
              defaultOption: 'A'
            }
          ]
        : [],
      onRun: (_provider, req) => {
        if (armed && req.prompt.includes(armed.marker) && --armed.nth === 0) {
          fs.writeFileSync(configPath, '{ "version": 1, ')
        }
      }
    })
    const engine = new SmartFlowsEngine({ repoRoot: repoDir, registry })
    await engine.createTask({ slug: 'broken', briefContent: '# B\n' })
    const breakAt = (marker: string, nth = 1) => (armed = { marker, nth })
    const isBroken = () => fs.readFileSync(configPath, 'utf-8') === '{ "version": 1, '
    return { engine, breakAt, isBroken }
  }

  it('returns the results of a planning batch that paused at Clarify', async () => {
    const t = await setup({ questions: true })
    t.breakAt('Determine ONLY whether')
    const result = await t.engine.runPlanBatch({ slug: 'broken' })
    expect(t.isBroken()).toBe(true)
    expect(result.pausedAtClarify).toBe(true)
    expect(result.state.badge).toBe('NEEDS_CLARIFICATION')
  })

  it('returns the results of a finished planning batch, master run and split', async () => {
    const t = await setup()
    const valid = fs.readFileSync(configPath, 'utf-8')

    t.breakAt('conducting Cross-Review', 2)
    const batch = await t.engine.runPlanBatch({ slug: 'broken' })
    expect(t.isBroken()).toBe(true)
    expect(batch.reviewsCreated).toHaveLength(2)
    expect(batch.state.badge).toBe('WORKBENCH_READY')

    fs.writeFileSync(configPath, valid)
    t.breakAt('Master Plan Review')
    const master = await t.engine.runMaster({ slug: 'broken' })
    expect(t.isBroken()).toBe(true)
    expect(master).toMatchObject({ status: 'verified', revision: 1 })

    fs.writeFileSync(configPath, valid)
    await t.engine.runApprove({ slug: 'broken' })
    t.breakAt('Decompose the APPROVED Master Plan')
    const split = await t.engine.runSplit({ slug: 'broken' })
    expect(t.isBroken()).toBe(true)
    expect(split.state.badge).toBe('SPLIT_COMPLETE')
  })

  it('still throws another error', async () => {
    const t = await setup()
    vi.spyOn(t.engine, 'getTaskStatus').mockRejectedValue(new Error('disk gone'))
    await expect(t.engine.runPlanBatch({ slug: 'broken' })).rejects.toThrow('disk gone')
  })
})

describe('Broken config at the end of a build', () => {
  installLandingFixture()

  it('reports a finished build with its note as finished', async () => {
    const configPath = path.join(implRepo, 'smartflows.json')
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      build: ({ write }) => {
        write('src/T01.ts', 'x\n')
        fs.writeFileSync(configPath, '{')
      }
    })
    const result = await t.engine.runImplement({ slug: IMPL_SLUG, note: 'Keep it small.' })
    expect(fs.readFileSync(configPath, 'utf-8')).toBe('{')
    expect(result.outcome).toBe('ready-to-merge')
    expect(result.state.badge).toBe('READY_TO_MERGE')
    expect(fs.readFileSync(path.join(t.taskDir, '00-notes.md'), 'utf-8')).toContain('Keep it small.')
  })
})

describe('Workflow deleted during a conflict merge', () => {
  installLandingFixture()

  it('fails and keeps the conflict on disk', async () => {
    const save = (withWorkflow: boolean) =>
      saveProjectConfig(implRepo, {
        version: 1,
        ...(withWorkflow ? { workflows: { temp: { extends: 'plan-standard' } } } : {})
      })
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    save(true)
    const manifest = loadManifest(t.taskDir)
    manifest.workflow = 'temp'
    saveManifestUnsafe(t.taskDir, manifest)
    await commitMasterPlanWithCas({
      taskDir: t.taskDir,
      expectedTargetSha256: 'stale',
      briefSha256: 'b',
      newMasterMarkdown: '# Candidate\n',
      ledger: { version: 1, updatedAt: 'now', targetMasterSha256: 'x', entries: [] },
      decisions: {
        version: 1,
        updatedAt: 'now',
        targetMasterSha256: 'x',
        executiveSummary: 'Candidate',
        decisions: []
      },
      agentId: 'claude-opus'
    })
    const before = loadManifest(t.taskDir).conflict

    const addNote = t.engine.addHumanNote.bind(t.engine)
    vi.spyOn(t.engine, 'addHumanNote').mockImplementationOnce(async (params) => {
      const note = await addNote(params)
      save(false)
      return note
    })
    await expect(
      t.engine.resolveConflict({ slug: IMPL_SLUG, strategy: 'merge' })
    ).rejects.toBeInstanceOf(UnknownWorkflowError)
    expect(loadManifest(t.taskDir).conflict).toEqual(before)
  })
})
