import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  FakeProvider,
  type CliProviderId,
  type CliRunRequest
} from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadProjectConfig, saveProjectConfig } from '../engine/configLoader'
import { readIndex, type GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { FakeGhTransport } from './ghTransport'
import { IntakeWorker } from './intake'
import { ProjectPoller } from './poller'
import { claimMarker } from './render'
import { GithubStateStore, recordBatch } from './state'
import {
  createPrimaryRepoWithBareRemote,
  makeDirty,
  snapshotPrimaryState
} from './testing/gitFixtures'

const VALID_PLAN_MD = `# Plan

## Problem & Constraints
Clear problem.

## Existing Repo Primitives to Reuse
Reuse core.

## Proposed Architecture & Data Flow
Clean design.

## Edge Cases & Failure Modes
Handled.

## Security & Policy Guardrails
Safe.

## Verification Strategy
Tested.

## Explicit Non-Goals
None.
`

function makeFakeRegistry(): CliAgentRegistry {
  return new CliAgentRegistry({
    'claude-code': new FakeProvider([
      { output: { questions: [] } },
      { output: VALID_PLAN_MD },
      {
        output: {
          summary: 'ok',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      },
      { output: { questions: [] } },
      { output: VALID_PLAN_MD },
      {
        output: {
          summary: 'ok',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      }
    ]),
    antigravity: new FakeProvider([
      { output: VALID_PLAN_MD },
      {
        output: {
          summary: 'ok',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      },
      { output: VALID_PLAN_MD },
      {
        output: {
          summary: 'ok',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      }
    ]),
    codex: new FakeProvider([]),
    opencode: new FakeProvider([]),
    fake: new FakeProvider([])
  })
}

describe('IntakeWorker', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string
  let bare: string
  const coords = { owner: 'acme', name: 'app', fullName: 'acme/app' }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-intake-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
    bare = fixture.bare
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function makeConfig(overrides: Record<string, any> = {}) {
    return resolveEffectiveConfig({
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        ...overrides
      }
    }).github
  }

  async function queueIssue(
    store: GithubStateStore,
    issueNumber: number,
    triggerId: `label:${number}` | `comment:${number}`,
    actor = 'alice',
    nowIso = '2026-12-21T12:00:00.000Z'
  ) {
    await store.update((s) => {
      recordBatch(s, {
        endpoint: triggerId.startsWith('label:') ? 'issueEvents' : 'issueComments',
        nowIso,
        classifications: [
          {
            candidate: {
              triggerId,
              kind: triggerId.startsWith('label:') ? 'label' : 'comment',
              sourceId: parseInt(triggerId.split(':')[1]!, 10),
              issueNumber,
              actor,
              actorType: 'User',
              isPullRequest: false,
              createdAt: nowIso
            },
            outcome: 'queued'
          }
        ]
      })
    })
  }

  it('happy path: claims, provisions worktree, creates fenced brief + provenance, runs plan, leaves dirty primary untouched, and never passes forbidden git flags', async () => {
    makeDirty(primary)
    const before = snapshotPrimaryState(primary)

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', {
      number: 1,
      title: 'Add dark mode',
      body: 'Please add dark mode <!-- hidden -->',
      author: 'alice'
    })

    const parentRepoId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({
      repoRoot: primary,
      homeDir,
      registry: makeFakeRegistry()
    })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 1, 'label:100')

    const recordedGit: string[][] = []
    const spyGit: GitAsyncRunner = (args, opts) => {
      recordedGit.push(args)
      return new Promise((resolve, reject) => {
        execFile('git', args, { cwd: opts.cwd, encoding: 'utf-8' }, (err, stdout, stderr) => {
          if (err) {
            const e = new Error(String(stderr || err.message)) as any
            e.stderr = String(stderr || '')
            reject(e)
            return
          }
          resolve({ stdout: String(stdout), stderr: String(stderr) })
        })
      })
    }

    const alerts: DoctorAlert[] = []
    const tracked: string[] = []
    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig(),
      onAlert: (a) => alerts.push(a),
      countInFlightIssueTasks: async () => 0,
      gitExec: spyGit,
      trackOperation: (slug, action) => {
        tracked.push(`${action} ${slug} starts`)
        return { end: () => void tracked.push('ends') }
      }
    })

    await worker.drain()
    expect(tracked).toEqual(['plan gh-1-add-dark-mode starts'])
    await worker.waitForIdle()
    expect(tracked).toHaveLength(2)

    const rec = store.read().issues['1']!
    expect(rec.stage).toBe('running')
    expect(rec.slug).toBe('gh-1-add-dark-mode')
    expect(rec.claimCommentId).toBeGreaterThan(0)

    const taskDir = engine.getTaskDir(rec.slug!)
    const brief = fs.readFileSync(path.join(taskDir, '00-task-brief.md'), 'utf-8')
    expect(brief).toContain('Untrusted issue content (snapshot)')
    expect(brief).not.toContain('<!-- hidden -->')
    expect(fs.existsSync(path.join(taskDir, 'data', '00-github-intake.json'))).toBe(true)
    expect(fs.existsSync(path.join(taskDir, '01-plan-proposal-01.md'))).toBe(true)

    expect(snapshotPrimaryState(primary)).toEqual(before)
    for (const argv of recordedGit) {
      expect(argv).not.toContain('-B')
      expect(argv).not.toContain('--force')
      expect(argv).not.toContain('--no-verify')
    }
  })

  it('rejects outsider-authored issue silently on GitHub with local info alert', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', {
      number: 2,
      title: 'Outsider issue',
      body: 'Untrusted',
      author: 'mallory'
    })

    const parentRepoId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeFakeRegistry() })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 2, 'label:200')

    const alerts: DoctorAlert[] = []
    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ requireAllowlistedAuthor: true }),
      onAlert: (a) => alerts.push(a),
      countInFlightIssueTasks: async () => 0
    })

    await worker.drain()
    expect(store.read().processedTriggers['label:200']?.outcome).toBe('rejected-author')
    expect(fake.calls.some((c) => c.method === 'POST')).toBe(false)
    expect(alerts.some((a) => a.severity === 'info' && a.id.includes('rejected-author'))).toBe(true)
  })

  it('handles claim tie-breaking: loses to lower authentic claim and ignores forged outsider claim', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 3, title: 'Lost claim', author: 'alice' })
    // Authentic lower claim by alice (the ghLogin)
    fake.addComment('acme/app', {
      id: 10,
      issueNumber: 3,
      actor: 'alice',
      body: `Picked up\n${claimMarker({ issue: 3, instanceId: 'other-host', triggerId: 'label:300' })}`
    })

    // Issue 4 has a FORGED lower claim by mallory -> must be ignored so alice wins
    fake.addIssue('acme/app', { number: 4, title: 'Forged claim', author: 'alice' })
    fake.addComment('acme/app', {
      id: 11,
      issueNumber: 4,
      actor: 'mallory',
      body: `Forged\n${claimMarker({ issue: 4, instanceId: 'evil', triggerId: 'label:400' })}`
    })

    const parentRepoId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeFakeRegistry() })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 3, 'label:300', 'alice', '2026-12-21T12:00:00.000Z')
    await queueIssue(store, 4, 'label:400', 'alice', '2026-12-21T12:00:01.000Z')

    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ maxIntakesPerHour: 10, maxConcurrentIssueTasks: 5 }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })

    await worker.drain()
    await worker.waitForIdle()

    expect(store.read().processedTriggers['label:300']?.outcome).toBe('lost-claim')
    // Loser deleted its own claim; only original #10 remains on issue 3
    expect(fake.getComments('acme/app', 3).map((c) => c.id)).toEqual([10])

    // Issue 4 won despite forged claim
    expect(store.read().issues['4']?.stage).toBe('running')
  })

  it('enforces maxIntakesPerHour with one queued note and resumes after window passes', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 5, title: 'First', author: 'alice' })
    fake.addIssue('acme/app', { number: 6, title: 'Second', author: 'alice' })

    const parentRepoId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeFakeRegistry() })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    let now = Date.parse('2026-12-21T12:00:00.000Z')
    await queueIssue(store, 5, 'label:501', 'alice', new Date(now).toISOString())
    await queueIssue(store, 6, 'label:502', 'alice', new Date(now + 1000).toISOString())

    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ maxIntakesPerHour: 1, maxConcurrentIssueTasks: 2 }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0,
      clock: () => now
    })

    await worker.drain()
    await worker.waitForIdle()

    expect(store.read().issues['5']?.stage).toBe('running')
    expect(store.read().issues['6']?.stage).toBe('queued')
    expect(fake.getComments('acme/app', 6)).toHaveLength(1)

    // Draining again before 60m posts NO duplicate note
    await worker.drain()
    expect(fake.getComments('acme/app', 6)).toHaveLength(1)

    // Advance fake clock 61 minutes -> issue 6 proceeds
    now += 61 * 60_000
    await worker.drain()
    await worker.waitForIdle()
    expect(store.read().issues['6']?.stage).toBe('running')
  })

  it('resumes cleanly after a crash at worktree-ready and handles remote branch slug collisions', async () => {
    // Pre-create remote branch smartflows/gh-7-collision on bare remote
    const tempClone = path.join(tmpDir, 'clone')
    execFileSync('git', ['clone', bare, tempClone], { stdio: 'ignore' })
    execFileSync('git', ['checkout', '-b', 'smartflows/gh-7-collision'], {
      cwd: tempClone,
      stdio: 'ignore'
    })
    execFileSync('git', ['push', 'origin', 'smartflows/gh-7-collision'], {
      cwd: tempClone,
      stdio: 'ignore'
    })

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 7, title: 'Collision', author: 'alice' })

    const parentRepoId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeFakeRegistry() })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 7, 'label:700')

    // Crash right after worktree-ready
    const crashingWorker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig(),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0,
      afterStagePersist: (stage) => {
        if (stage === 'worktree-ready') {
          throw new Error('simulated crash at worktree-ready')
        }
      }
    })
    await expect(crashingWorker.drain()).rejects.toThrow('simulated crash at worktree-ready')
    expect(store.read().issues['7']?.stage).toBe('worktree-ready')
    expect(store.read().issues['7']?.slug).toBe('gh-7-collision-2')

    // New worker resumes and produces exactly 1 task and 1 claim comment
    const resumed = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig(),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })
    await resumed.drain()
    await resumed.waitForIdle()

    expect(store.read().issues['7']?.stage).toBe('running')
    expect(fake.getComments('acme/app', 7)).toHaveLength(1)
    expect(engine.listTaskSlugs()).toContain('gh-7-collision-2')
  })
})

interface RecordedProviderCall {
  provider: CliProviderId
  model?: string
  effort?: string
  prompt: string
}

function makePatternRegistry(): { registry: CliAgentRegistry; calls: RecordedProviderCall[] } {
  const calls: RecordedProviderCall[] = []
  const script = [
    ...Array.from({ length: 12 }, () => ({
      match: { promptIncludes: 'Determine ONLY whether there are critical product' },
      output: { questions: [] }
    })),
    ...Array.from({ length: 12 }, () => ({
      match: { promptIncludes: 'authoring Plan Proposal' },
      output: VALID_PLAN_MD
    })),
    ...Array.from({ length: 12 }, () => ({
      match: { promptIncludes: 'conducting Cross-Review' },
      output: {
        summary: 'ok',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    })),
    ...Array.from({ length: 4 }, () => ({
      match: { promptIncludes: 'synthesizing the authoritative `02-master-plan.md`' },
      output: VALID_PLAN_MD,
      sessionId: 'master-sess'
    })),
    ...Array.from({ length: 4 }, () => ({
      match: { promptIncludes: 'produce Step B' },
      output: {
        executiveSummary: 'Unified master plan.',
        entries: [],
        decisions: [
          {
            id: 'D1',
            topic: 'Architecture',
            chosenDesign: 'Modular',
            rejectedAlternatives: [],
            rationale: 'Clean',
            sourceIds: []
          }
        ]
      }
    })),
    ...Array.from({ length: 8 }, () => ({
      match: { promptIncludes: 'Master Plan Review' },
      output: {
        approved: true,
        summary: 'Approved.',
        rubricChecks: [{ criterion: 'Completeness', passed: true, notes: 'Good' }],
        spotChecks: [],
        blockingIssues: [],
        nonBlockingNotes: []
      }
    }))
  ]

  const wrap = (provider: CliProviderId) => {
    const inner = new FakeProvider(script)
    const origRun = inner.run.bind(inner)
    inner.run = async (req: CliRunRequest) => {
      calls.push({
        provider,
        ...(req.model ? { model: req.model } : {}),
        ...(req.effort ? { effort: req.effort } : {}),
        prompt: req.prompt
      })
      return origRun(req)
    }
    return inner
  }

  return {
    calls,
    registry: new CliAgentRegistry({
      'claude-code': wrap('claude-code'),
      antigravity: wrap('antigravity'),
      codex: wrap('codex'),
      opencode: wrap('opencode'),
      fake: wrap('fake')
    })
  }
}

describe('IntakeWorker workflow selection and queue resilience', () => {
  vi.setConfig({ testTimeout: 120_000 })

  let tmpDir: string
  let homeDir: string
  let primary: string
  const coords = { owner: 'acme', name: 'app', fullName: 'acme/app' }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-intake-wf-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function makeConfig(overrides: Record<string, any> = {}) {
    return resolveEffectiveConfig({
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice', 'bob'],
        maxIntakesPerHour: 20,
        maxConcurrentIssueTasks: 10,
        ...overrides
      }
    }).github
  }

  async function queueIssue(
    store: GithubStateStore,
    issueNumber: number,
    triggerId: `label:${number}` | `comment:${number}`,
    actor = 'alice',
    nowIso = `2026-12-21T12:${String(issueNumber).padStart(2, '0')}:00.000Z`
  ) {
    await store.update((s) => {
      recordBatch(s, {
        endpoint: triggerId.startsWith('label:') ? 'issueEvents' : 'issueComments',
        nowIso,
        classifications: [
          {
            candidate: {
              triggerId,
              kind: triggerId.startsWith('label:') ? 'label' : 'comment',
              sourceId: parseInt(triggerId.split(':')[1]!, 10),
              issueNumber,
              actor,
              actorType: 'User',
              isPullRequest: false,
              createdAt: nowIso
            },
            outcome: 'queued'
          }
        ]
      })
    })
  }

  function readTaskManifest(engine: SmartFlowsEngine, slug: string): Record<string, any> {
    const taskDir = engine.getTaskDir(slug)
    return JSON.parse(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8'))
  }

  it('requests no events when issue carries no mapped label, ignores workflow names in issue text, and ignores prototype keys', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', {
      number: 10,
      title: 'Please use plan-deep workflow',
      body: 'workflow: plan-deep\n/smartflows plan plan-deep',
      author: 'alice',
      labels: ['smartflows:plan', 'constructor', 'toString']
    })

    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 10, 'label:1010')

    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () =>
        makeConfig({
          workflowLabels: { 'workflow:deep': 'plan-deep' }
        }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })

    await worker.drain()
    await worker.waitForIdle()

    expect(fake.calls.some((c) => c.path.includes('/issues/10/events'))).toBe(false)
    const rec = store.read().issues['10']!
    expect(rec.workflow).toBeNull()
    const manifest = readTaskManifest(engine, rec.slug!)
    expect(manifest.workflow).toBeUndefined()
  })

  it('enforces trusted label attribution: allowed user, outsider, bot, removed label, re-applied by outsider, and newest of several labels', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const workflowLabels = {
      'workflow:deep': 'plan-deep',
      'workflow:quick': 'quick-build',
      'workflow:full': 'full-factory'
    }

    // 1. Allowed person (alice) -> plan-deep
    fake.addIssue('acme/app', { number: 11, title: 'Allowed user', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 101, issueNumber: 11, label: 'workflow:deep', actor: 'alice' })

    // 2. Other person (mallory) -> ignored, falls back to null (follow project)
    fake.addIssue('acme/app', { number: 12, title: 'Outsider label', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 102, issueNumber: 12, label: 'workflow:deep', actor: 'mallory' })

    // 3. Bot (even if login is in allowedActors) -> ignored because actor.type !== 'User'
    fake.addIssue('acme/app', { number: 13, title: 'Bot label', author: 'alice' })
    fake.addLabelEvent('acme/app', {
      id: 103,
      issueNumber: 13,
      label: 'workflow:deep',
      actor: 'alice',
      actorType: 'Bot'
    })

    // 4. Removed label (alice added then unlabeled) -> ignored
    fake.addIssue('acme/app', { number: 14, title: 'Removed label', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 104, issueNumber: 14, label: 'workflow:deep', actor: 'alice' })
    fake.addLabelEvent('acme/app', {
      id: 105,
      issueNumber: 14,
      label: 'workflow:deep',
      actor: 'alice',
      event: 'unlabeled'
    })

    // 5. Label applied by alice, removed, then re-applied by mallory -> latest event is mallory -> ignored
    fake.addIssue('acme/app', { number: 15, title: 'Reapplied by outsider', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 106, issueNumber: 15, label: 'workflow:deep', actor: 'alice' })
    fake.addLabelEvent('acme/app', {
      id: 107,
      issueNumber: 15,
      label: 'workflow:deep',
      actor: 'alice',
      event: 'unlabeled'
    })
    fake.addLabelEvent('acme/app', { id: 108, issueNumber: 15, label: 'workflow:deep', actor: 'mallory' })

    // 6. Several labels: alice applies quick (109), bob applies deep (110), mallory applies full (111) -> newest trusted wins (deep)
    fake.addIssue('acme/app', { number: 16, title: 'Several labels', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 109, issueNumber: 16, label: 'workflow:quick', actor: 'alice' })
    fake.addLabelEvent('acme/app', { id: 110, issueNumber: 16, label: 'workflow:deep', actor: 'bob' })
    fake.addLabelEvent('acme/app', { id: 111, issueNumber: 16, label: 'workflow:full', actor: 'mallory' })

    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    for (const n of [11, 12, 13, 14, 15, 16]) {
      await queueIssue(store, n, `label:${1000 + n}`)
    }

    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ workflowLabels }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })

    await worker.drain()
    await worker.waitForIdle()

    expect(readTaskManifest(engine, store.read().issues['11']!.slug!).workflow).toBe('plan-deep')
    expect(readTaskManifest(engine, store.read().issues['12']!.slug!).workflow).toBeUndefined()
    expect(readTaskManifest(engine, store.read().issues['13']!.slug!).workflow).toBeUndefined()
    expect(readTaskManifest(engine, store.read().issues['14']!.slug!).workflow).toBeUndefined()
    expect(readTaskManifest(engine, store.read().issues['15']!.slug!).workflow).toBeUndefined()
    expect(readTaskManifest(engine, store.read().issues['16']!.slug!).workflow).toBe('plan-deep')
  })

  it('does not trigger intake from a mapped workflow label alone without the configured trigger label', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const parentRepoId = computeRepoId(primary)
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    const poller = new ProjectPoller({
      projectId: parentRepoId,
      coords,
      transport: fake,
      store,
      getConfig: () =>
        makeConfig({
          triggers: { label: 'smartflows:plan', slashCommand: null },
          workflowLabels: { 'workflow:deep': 'plan-deep' }
        }),
      onQueued: () => {},
      onAlert: () => {}
    })

    // Cold-start seed
    await poller.tickOnce()

    // Apply only mapped workflow label (no trigger label)
    fake.addIssue('acme/app', { number: 17, title: 'Mapped label only', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 5000, issueNumber: 17, label: 'workflow:deep', actor: 'alice' })

    await poller.tickOnce()
    expect(Object.keys(store.read().issues)).toHaveLength(0)
  })

  it('paginates label events onto a later page, and handles a failed page or too many pages without blocking the next issue', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const workflowLabels = { 'workflow:deep': 'plan-deep' }

    // Issue 20: 105 filler events + workflow:deep by alice on page 2 (event 106)
    fake.addIssue('acme/app', { number: 20, title: 'Later page label', author: 'alice' })
    for (let i = 1; i <= 105; i++) {
      fake.addLabelEvent('acme/app', {
        id: 2000 + i,
        issueNumber: 20,
        label: `noise-${i}`,
        actor: 'alice'
      })
    }
    fake.addLabelEvent('acme/app', {
      id: 2200,
      issueNumber: 20,
      label: 'workflow:deep',
      actor: 'alice'
    })

    // Issue 21: fails on page 2 -> must stay queued with alert and NOT block issue 22
    fake.addIssue('acme/app', { number: 21, title: 'Failed page', author: 'alice' })
    for (let i = 1; i <= 105; i++) {
      fake.addLabelEvent('acme/app', {
        id: 3000 + i,
        issueNumber: 21,
        label: `noise-${i}`,
        actor: 'alice'
      })
    }
    fake.addLabelEvent('acme/app', {
      id: 3200,
      issueNumber: 21,
      label: 'workflow:deep',
      actor: 'alice'
    })

    // Issue 22: clean issue queued after 21 -> must still be taken in
    fake.addIssue('acme/app', { number: 22, title: 'Unblocked after failure', author: 'alice' })

    // Issue 23: exceeds maxEventPages -> treated as incomplete, stays queued, never blocks issue 24
    fake.addIssue('acme/app', { number: 23, title: 'Too many event pages', author: 'alice' })
    for (let i = 1; i <= 205; i++) {
      fake.addLabelEvent('acme/app', {
        id: 3500 + i,
        issueNumber: 23,
        label: `noise-${i}`,
        actor: 'alice'
      })
    }
    fake.addLabelEvent('acme/app', {
      id: 3900,
      issueNumber: 23,
      label: 'workflow:deep',
      actor: 'alice'
    })
    fake.addIssue('acme/app', { number: 24, title: 'Unblocked after too many pages', author: 'alice' })

    const flakyTransport = {
      authStatus: () => fake.authStatus(),
      api: async (req: Parameters<FakeGhTransport['api']>[0], signal?: AbortSignal) => {
        if (req.path.includes('/issues/21/events') && req.path.includes('page=2')) {
          return { status: 500, headers: {}, json: { message: 'server error' } }
        }
        return fake.api(req, signal)
      }
    }

    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    await queueIssue(store, 20, 'label:20001')
    await queueIssue(store, 21, 'label:20002')
    await queueIssue(store, 22, 'label:20003')
    await queueIssue(store, 23, 'label:20004')
    await queueIssue(store, 24, 'label:20005')

    const alerts: DoctorAlert[] = []
    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: flakyTransport,
      store,
      getConfig: () => makeConfig({ workflowLabels }),
      onAlert: (a) => alerts.push(a),
      countInFlightIssueTasks: async () => 0,
      maxEventPages: 2
    })

    await worker.drain()
    await worker.waitForIdle()

    // Issue 20 succeeded with plan-deep from page 2
    expect(store.read().issues['20']?.stage).toBe('running')
    expect(readTaskManifest(engine, store.read().issues['20']!.slug!).workflow).toBe('plan-deep')

    // Issue 21 (failed page 2) and issue 23 (too many pages) stayed queued with alerts and no worktree
    for (const num of [21, 23]) {
      expect(store.read().issues[String(num)]?.stage).toBe('queued')
      expect(store.read().issues[String(num)]?.workflow).toBeUndefined()
      expect(alerts.some((a) => a.id.includes(`-${num}`) && a.title.includes(`#${num}`))).toBe(true)
      const idx = readIndex({ homeDir, parentRepoId })
      expect(idx.entries.some((e) => e.issueNumber === num)).toBe(false)
    }

    // Issues 22 and 24 were NOT blocked
    expect(store.read().issues['22']?.stage).toBe('running')
    expect(store.read().issues['24']?.stage).toBe('running')
  })

  it('queue resilience: unknown, unavailable, and deleted-after-claim workflows alert without worktree, never block the next issue, and recover on restore reusing the claim comment', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    // Helper to write smartflows.json in primary repo
    const writeRawConfig = (raw: Record<string, unknown>) => {
      fs.writeFileSync(path.join(primary, 'smartflows.json'), JSON.stringify(raw, null, 2), 'utf-8')
    }

    // Configure: 'broken-wf' references missing agent (unavailable on resolve), 'ephemeral' exists initially
    writeRawConfig({
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'broken-wf': {
          extends: 'plan-standard',
          planning: {
            proposals: { agents: ['no-such-agent'], blind: true }
          }
        },
        ephemeral: {
          extends: 'plan-standard'
        }
      }
    })

    const workflowLabels = {
      'workflow:unknown': 'does-not-exist',
      'workflow:broken': 'broken-wf',
      'workflow:ephemeral': 'ephemeral'
    }

    // Case 1: unknown workflow on issue 30, valid issue 31 behind it
    fake.addIssue('acme/app', { number: 30, title: 'Unknown wf', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 4001, issueNumber: 30, label: 'workflow:unknown', actor: 'alice' })
    fake.addIssue('acme/app', { number: 31, title: 'Valid after unknown', author: 'alice' })

    // Case 2: unavailable workflow on issue 32, valid issue 33 behind it
    fake.addIssue('acme/app', { number: 32, title: 'Unavailable wf', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 4002, issueNumber: 32, label: 'workflow:broken', actor: 'alice' })
    fake.addIssue('acme/app', { number: 33, title: 'Valid after unavailable', author: 'alice' })

    // Case 3: deleted after claim on issue 34, valid issue 35 behind it
    fake.addIssue('acme/app', { number: 34, title: 'Deleted after claim', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 4003, issueNumber: 34, label: 'workflow:ephemeral', actor: 'alice' })
    fake.addIssue('acme/app', { number: 35, title: 'Valid after deleted', author: 'alice' })

    for (const n of [30, 31, 32, 33, 34, 35]) {
      await queueIssue(store, n, `label:${40000 + n}`)
    }

    const alerts = new Map<string, DoctorAlert>()
    let deletedEphemeral = false
    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ workflowLabels }),
      onAlert: (a) => alerts.set(a.id, a),
      onClearAlert: (id) => alerts.delete(id),
      countInFlightIssueTasks: async () => 0,
      afterStagePersist: (stage, issueNumber) => {
        if (stage === 'claimed' && issueNumber === 34 && !deletedEphemeral) {
          deletedEphemeral = true
          // Delete 'ephemeral' right after issue 34 was claimed
          writeRawConfig({
            version: 1,
            preset: 'plan-standard',
            workflows: {
              'broken-wf': {
                extends: 'plan-standard',
                planning: {
                  proposals: { agents: ['no-such-agent'], blind: true }
                }
              }
            }
          })
        }
      }
    })

    await worker.drain()
    await worker.waitForIdle()

    // All three bad issues stayed/returned queued with alerts, no stored workflow, and no worktree
    for (const [num, expectedName] of [
      [30, 'does-not-exist'],
      [32, 'broken-wf'],
      [34, 'ephemeral']
    ] as const) {
      const rec = store.read().issues[String(num)]!
      expect(rec.stage).toBe('queued')
      expect(rec.workflow).toBeUndefined()
      const alert = alerts.get(`github-workflow-${parentRepoId}-${num}`)
      expect(alert).toBeDefined()
      expect(alert!.title).toContain(`#${num}`)
      expect(alert!.title).toContain(expectedName)
      expect(alert!.detail).toContain('Valid workflows:')
      expect(alert!.detail).toContain('plan-standard')
      expect(readIndex({ homeDir, parentRepoId }).entries.some((e) => e.issueNumber === num)).toBe(
        false
      )
    }

    // Issue 34 already had a claim comment posted before deletion
    const claimId34BeforeRestore = store.read().issues['34']!.claimCommentId
    expect(claimId34BeforeRestore).toBeGreaterThan(0)
    expect(fake.getComments('acme/app', 34)).toHaveLength(1)

    // All three good issues behind them WERE taken in
    expect(store.read().issues['31']?.stage).toBe('running')
    expect(store.read().issues['33']?.stage).toBe('running')
    expect(store.read().issues['35']?.stage).toBe('running')

    // Now restore all three workflows in smartflows.json
    writeRawConfig({
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'does-not-exist': { extends: 'plan-standard' },
        'broken-wf': { extends: 'plan-standard' },
        ephemeral: { extends: 'plan-standard' }
      }
    })

    await worker.drain()
    await worker.waitForIdle()

    // All three previously blocked issues are now taken in and their alerts are cleared
    for (const [num, expectedName] of [
      [30, 'does-not-exist'],
      [32, 'broken-wf'],
      [34, 'ephemeral']
    ] as const) {
      const rec = store.read().issues[String(num)]!
      expect(rec.stage).toBe('running')
      expect(rec.workflow).toBe(expectedName)
      expect(readTaskManifest(engine, rec.slug!).workflow).toBe(expectedName)
      expect(alerts.has(`github-workflow-${parentRepoId}-${num}`)).toBe(false)
    }

    // Issue 34 reused the exact same claim comment (no duplicate posted)
    expect(store.read().issues['34']!.claimCommentId).toBe(claimId34BeforeRestore)
    expect(fake.getComments('acme/app', 34)).toHaveLength(1)
  })

  it('a resumed intake keeps its stored choice (both named and follow-project null)', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 40, title: 'Resume named', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 5001, issueNumber: 40, label: 'workflow:deep', actor: 'alice' })
    fake.addIssue('acme/app', { number: 41, title: 'Resume follow project', author: 'alice' })

    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    // 1. Issue 40 selects 'plan-deep' and crashes after claim
    await queueIssue(store, 40, 'label:50001')
    const crash40 = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ workflowLabels: { 'workflow:deep': 'plan-deep' } }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0,
      afterStagePersist: (stage) => {
        if (stage === 'claimed') throw new Error('crash 40 after claim')
      }
    })
    await expect(crash40.drain()).rejects.toThrow('crash 40 after claim')
    expect(store.read().issues['40']?.stage).toBe('claimed')
    expect(store.read().issues['40']?.workflow).toBe('plan-deep')

    // Change github.workflow and add a newer mapped label before resuming 40
    fake.addLabelEvent('acme/app', { id: 5002, issueNumber: 40, label: 'workflow:quick', actor: 'alice' })
    const eventCallsBefore40Resume = fake.calls.filter((c) => c.path.includes('/events')).length

    const resume40 = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () =>
        makeConfig({
          workflow: 'quick-build',
          workflowLabels: { 'workflow:deep': 'plan-deep', 'workflow:quick': 'quick-build' }
        }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })
    await resume40.drain()
    await resume40.waitForIdle()

    expect(fake.calls.filter((c) => c.path.includes('/events')).length).toBe(eventCallsBefore40Resume)
    expect(readTaskManifest(engine, store.read().issues['40']!.slug!).workflow).toBe('plan-deep')

    // 2. Issue 41 selects null (follow-project) and crashes after claim
    await queueIssue(store, 41, 'label:50002')
    const crash41 = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ workflowLabels: { 'workflow:deep': 'plan-deep' } }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0,
      afterStagePersist: (stage, num) => {
        if (stage === 'claimed' && num === 41) throw new Error('crash 41 after claim')
      }
    })
    await expect(crash41.drain()).rejects.toThrow('crash 41 after claim')
    expect(store.read().issues['41']?.stage).toBe('claimed')
    expect(store.read().issues['41']?.workflow).toBeNull()

    // Change github.workflow and add a mapped label before resuming 41
    fake.addLabelEvent('acme/app', { id: 5003, issueNumber: 41, label: 'workflow:deep', actor: 'alice' })
    const eventCallsBefore41Resume = fake.calls.filter((c) => c.path.includes('/events')).length

    const resume41 = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () =>
        makeConfig({
          workflow: 'quick-build',
          workflowLabels: { 'workflow:deep': 'plan-deep' }
        }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })
    await resume41.drain()
    await resume41.waitForIdle()

    expect(fake.calls.filter((c) => c.path.includes('/events')).length).toBe(eventCallsBefore41Resume)
    expect(readTaskManifest(engine, store.read().issues['41']!.slug!).workflow).toBeUndefined()
  })

  it('github.preset equal to the project default follows the project, while a different preset takes effect', async () => {
    saveProjectConfig(primary, { version: 1, preset: 'plan-standard' })

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 50, title: 'Default preset', author: 'alice' })
    fake.addIssue('acme/app', { number: 51, title: 'Different preset', author: 'alice' })

    const parentRepoId = computeRepoId(primary)
    const { registry } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })

    // 1. github.preset === project default ('plan-standard') -> follows the project (null)
    await queueIssue(store, 50, 'label:60001')
    const workerDefault = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ preset: 'plan-standard' }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })
    await workerDefault.drain()
    await workerDefault.waitForIdle()

    expect(store.read().issues['50']?.workflow).toBeNull()
    expect(readTaskManifest(engine, store.read().issues['50']!.slug!).workflow).toBeUndefined()

    // 2. github.preset !== project default ('plan-deep') -> takes effect
    await queueIssue(store, 51, 'label:60002')
    const workerDeep = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ preset: 'plan-deep' }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })
    await workerDeep.drain()
    await workerDeep.waitForIdle()

    expect(store.read().issues['51']?.workflow).toBe('plan-deep')
    expect(readTaskManifest(engine, store.read().issues['51']!.slug!).workflow).toBe('plan-deep')
  })

  it('plan-deep proof: an issue task in its own worktree runs 3 high-effort planners, 6 peer reviews, and both master passes in a plan-standard project', async () => {
    // Project is plan-standard with clarify disabled at top level (named workflow ignores project process overrides)
    saveProjectConfig(primary, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' }
      }
    })

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 60, title: 'Deep worktree proof', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 7001, issueNumber: 60, label: 'workflow:deep', actor: 'alice' })

    const parentRepoId = computeRepoId(primary)
    const { registry, calls } = makePatternRegistry()
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await queueIssue(store, 60, 'label:70001')

    const worker = new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ workflowLabels: { 'workflow:deep': 'plan-deep' } }),
      onAlert: () => {},
      countInFlightIssueTasks: async () => 0
    })

    await worker.drain()
    await worker.waitForIdle()

    const slug = store.read().issues['60']!.slug!
    const taskDir = engine.getTaskDir(slug)
    // Task lives in its own worktree, not in primary repo's tasks/
    expect(fs.existsSync(path.join(primary, 'tasks', slug))).toBe(false)
    expect(fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))).toBe(true)

    const manifest = readTaskManifest(engine, slug)
    expect(manifest.workflow).toBe('plan-deep')

    // Clarify ran (plan-deep ignores project's clarify: false), 3 high-effort proposals, 6 cross-reviews
    expect(
      calls.filter((c) => c.prompt.includes('Determine ONLY whether there are critical product'))
    ).toHaveLength(1)
    const proposalCalls = calls.filter((c) => c.prompt.includes('authoring Plan Proposal'))
    expect(proposalCalls).toHaveLength(3)
    expect(proposalCalls.every((c) => c.effort === 'high')).toBe(true)
    expect(calls.filter((c) => c.prompt.includes('conducting Cross-Review'))).toHaveLength(6)

    // Master synthesis + both master review passes (sufficiency + security)
    const masterRes = await engine.runMaster({ slug })
    expect(masterRes.status).toBe('verified')
    const status = await engine.getTaskStatus(slug)
    expect(status.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })
    expect(status.state.masterPlanState.passStatuses.map((p) => p.passId)).toEqual([
      'sufficiency',
      'security'
    ])
    expect(status.state.masterPlanState.allPassesVerifiedOnLatestAgentRevision).toBe(true)
  })
})

describe('IntakeWorker existing tasks, close paths and runner', () => {
  vi.setConfig({ testTimeout: 120_000 })

  let tmpDir: string
  let homeDir: string
  let primary: string
  let parentRepoId: string
  let fake: FakeGhTransport
  let engine: SmartFlowsEngine
  let store: GithubStateStore
  let alerts: Map<string, DoctorAlert>
  let calls: Array<{ prompt: string }>
  const coords = { owner: 'acme', name: 'app', fullName: 'acme/app' }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-intake-run-'))
    homeDir = path.join(tmpDir, 'home')
    primary = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos')).primary
    parentRepoId = computeRepoId(primary)
    fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const patterns = makePatternRegistry()
    calls = patterns.calls
    engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: patterns.registry })
    store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    alerts = new Map()
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const config = (overrides: Record<string, unknown> = {}) =>
    resolveEffectiveConfig({
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        maxIntakesPerHour: 20,
        maxConcurrentIssueTasks: 10,
        ...overrides
      }
    }).github

  const makeWorker = (overrides: Partial<ConstructorParameters<typeof IntakeWorker>[0]> = {}) =>
    new IntakeWorker({
      projectId: parentRepoId,
      parentEngine: engine,
      primaryRepoRoot: primary,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: () => config(),
      onAlert: (a) => alerts.set(a.id, a),
      onClearAlert: (id) => alerts.delete(id),
      countInFlightIssueTasks: async () => 0,
      ...overrides
    })

  async function queue(issueNumber: number) {
    await store.update((s) => {
      s.issues[String(issueNumber)] = {
        triggerId: `label:${issueNumber}`,
        actor: 'alice',
        stage: 'queued',
        queuedAt: `2026-12-21T12:${String(issueNumber).padStart(2, '0')}:00.000Z`
      }
    })
  }

  async function queueNew(issueNumber: number) {
    fake.addIssue('acme/app', { number: issueNumber, title: `Issue ${issueNumber}`, author: 'alice' })
    await queue(issueNumber)
  }

  const writeConfig = (raw: unknown) =>
    fs.writeFileSync(path.join(primary, 'smartflows.json'), JSON.stringify(raw), 'utf-8')
  const withWorkflow = { version: 1, workflows: { temp: { extends: 'plan-standard' } } }
  const workflowAlert = (n: number) => `github-workflow-${parentRepoId}-${n}`
  const errorAlert = () => `github-intake-error-${parentRepoId}`
  const record = (n: number) => store.read().issues[String(n)]!
  const staleAlert = (n: number) =>
    alerts.set(workflowAlert(n), {
      id: workflowAlert(n), severity: 'warning', source: 'automation', title: 't', detail: 'd'
    })

  /** Leaves issue 1 with a created task but no `task-created` stage. */
  async function crashAfterCreateTask() {
    writeConfig(withWorkflow)
    await queueNew(1)
    const create = engine.createTask.bind(engine)
    const spy = vi.spyOn(engine, 'createTask').mockImplementationOnce(async (params) => {
      await create(params)
      throw new Error('crash after createTask')
    })
    const worker = makeWorker({ getConfig: () => config({ workflow: 'temp' }) })
    await expect(worker.drain()).rejects.toThrow('crash after createTask')
    spy.mockRestore()
    expect(record(1).stage).toBe('worktree-ready')
  }

  it('does not requeue an existing task whose workflow was removed (#15)', async () => {
    await crashAfterCreateTask()
    writeConfig({ version: 1 })
    const worker = makeWorker()
    await worker.drain()
    await worker.waitForIdle()
    expect(record(1).stage).toBe('running')
    expect(alerts.has(workflowAlert(1))).toBe(false)
  })

  it('repairs a record that was already requeued with its slug (#15)', async () => {
    await crashAfterCreateTask()
    writeConfig({ version: 1 })
    await store.update((s) => {
      const rec = s.issues['1']!
      rec.stage = 'queued'
      delete rec.workflow
    })
    staleAlert(1)
    const create = vi.spyOn(engine, 'createTask')
    const worker = makeWorker({ getConfig: () => config({ workflow: 'temp' }) })
    await worker.drain()
    await worker.waitForIdle()
    expect(record(1).stage).toBe('running')
    expect(alerts.has(workflowAlert(1))).toBe(false)
    expect(create).not.toHaveBeenCalled()
    expect(fake.getComments('acme/app', 1)).toHaveLength(1)
  })

  it('starts no second planning batch for a task with proposals (#15)', async () => {
    await queueNew(1)
    const first = makeWorker()
    await first.drain()
    await first.waitForIdle()
    const proposals = () => calls.filter((c) => c.prompt.includes('authoring Plan Proposal')).length
    const before = proposals()
    expect(before).toBeGreaterThan(0)
    await store.update((s) => void (s.issues['1']!.stage = 'queued'))
    const plan = vi.spyOn(engine, 'runPlanBatch')
    const second = makeWorker()
    await second.drain()
    await second.waitForIdle()
    expect(record(1).stage).toBe('running')
    expect(plan).not.toHaveBeenCalled()
    expect(proposals()).toBe(before)
  })

  it('requeues with an alert when the workflow is removed while the worktree is created (#16)', async () => {
    writeConfig(withWorkflow)
    await queueNew(1)
    await queueNew(2)
    const gitExec: GitAsyncRunner = (args, opts) => {
      if (args[0] === 'worktree' && args[1] === 'add') writeConfig({ version: 1 })
      return new Promise((resolve, reject) => {
        execFile('git', args, { cwd: opts.cwd, encoding: 'utf-8' }, (err, stdout, stderr) =>
          err ? reject(new Error(stderr || err.message)) : resolve({ stdout, stderr })
        )
      })
    }
    // Only issue 1 carries the workflow that disappears.
    fake.addLabelEvent('acme/app', { id: 1, issueNumber: 1, label: 'wf', actor: 'alice' })
    const worker = makeWorker({
      gitExec,
      getConfig: () => config({ workflowLabels: { wf: 'temp' } })
    })
    await worker.drain()
    await worker.waitForIdle()
    expect(record(1)).toMatchObject({ stage: 'queued', slug: 'gh-1-issue-1' })
    expect(record(1).workflow).toBeUndefined()
    expect(alerts.get(workflowAlert(1))).toMatchObject({
      title: "GitHub issue #1 cannot use workflow 'temp'",
      detail: expect.stringContaining('Valid workflows:')
    })
    expect(record(2).stage).toBe('running')
  })

  it.each([
    ['the issue is gone', async () => {}],
    [
      'the issue is a pull request',
      async () => void fake.addIssue('acme/app', { number: 1, title: 'PR', isPullRequest: true })
    ],
    [
      'the author is rejected',
      async () => void fake.addIssue('acme/app', { number: 1, title: 'x', author: 'mallory' })
    ]
  ])('clears the workflow alert when %s (#17)', async (_name, prepare) => {
    await prepare()
    await queue(1)
    staleAlert(1)
    await makeWorker({ getConfig: () => config({ requireAllowlistedAuthor: true }) }).drain()
    expect(record(1).stage).toBe('closed')
    expect(alerts.has(workflowAlert(1))).toBe(false)
  })

  it.each([404, 410, 'lost'] as const)('clears the workflow alert on claim result %s (#17)', async (result) => {
    await queueNew(1)
    if (result === 'lost') {
      fake.addComment('acme/app', {
        id: 10,
        issueNumber: 1,
        actor: 'alice',
        body: claimMarker({ issue: 1, instanceId: 'other', triggerId: 'label:1' })
      })
    }
    // The alert is raised during the pass, after the workflow check cleared older ones.
    const transport = {
      authStatus: () => fake.authStatus(),
      api: async (req: Parameters<FakeGhTransport['api']>[0], signal?: AbortSignal) => {
        if (req.method === 'POST' && req.path.endsWith('/comments')) {
          staleAlert(1)
          if (result !== 'lost') return { status: result, headers: {}, json: {} }
        }
        return fake.api(req, signal)
      }
    }
    await makeWorker({ transport }).drain()
    expect(record(1).stage).toBe('closed')
    expect(record(1).githubPostingDisabled).toBe(result === 'lost' ? undefined : true)
    expect(alerts.has(workflowAlert(1))).toBe(false)
  })

  /** A transport whose issue requests wait until `release` is called. */
  function gatedTransport() {
    let release!: () => void
    const gate = new Promise<void>((resolve) => (release = resolve))
    let active = 0
    const seen = { max: 0, requests: 0 }
    return {
      release,
      seen,
      authStatus: () => fake.authStatus(),
      api: async (req: Parameters<FakeGhTransport['api']>[0], signal?: AbortSignal) => {
        seen.requests++
        seen.max = Math.max(seen.max, ++active)
        try {
          await gate
          return await fake.api(req, signal)
        } finally {
          active--
        }
      }
    }
  }

  /** Counts passes: each pass reads the store once at its start, and an empty queue reads no more. */
  const countReads = () => vi.spyOn(store, 'read')

  it('runs again for a kick that arrives during drain() (#18)', async () => {
    await queueNew(1)
    const transport = gatedTransport()
    const worker = makeWorker({ transport })
    const running = worker.drain()
    await vi.waitFor(() => expect(transport.seen.requests).toBe(1))
    await queueNew(2)
    worker.kick()
    transport.release()
    await running
    await worker.waitForIdle()
    expect(record(2).stage).toBe('running')
  })

  it('keeps a kick that arrives during a failing pass (#18)', async () => {
    await queueNew(1)
    const transport = gatedTransport()
    const worker = makeWorker({ transport })
    fake.failNext(500)
    const running = worker.drain()
    await vi.waitFor(() => expect(transport.seen.requests).toBe(1))
    worker.kick()
    transport.release()
    await expect(running).rejects.toThrow('HTTP 500')
    await worker.waitForIdle()
    expect(record(1).stage).toBe('running')
    expect(alerts.has(errorAlert())).toBe(false)
  })

  it('raises a warning for a failed kicked pass and clears it after a good one (#18)', async () => {
    await queueNew(1)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      const worker = makeWorker()
      fake.failNext(500)
      worker.kick()
      await worker.waitForIdle()
      await new Promise((r) => setImmediate(r))
      expect(alerts.get(errorAlert())).toMatchObject({
        severity: 'warning',
        source: 'automation',
        detail: expect.stringContaining('HTTP 500')
      })
      worker.kick()
      await worker.waitForIdle()
      expect(alerts.has(errorAlert())).toBe(false)
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

  it('keeps the original error when reporting it fails (#18)', async () => {
    await queueNew(1)
    const worker = makeWorker({
      onAlert: () => {
        throw new Error('alert sink broke')
      }
    })
    fake.failNext(500)
    await expect(worker.drain()).rejects.toThrow('HTTP 500')
    await worker.drain()
    await worker.waitForIdle()
    expect(record(1).stage).toBe('running')
  })

  it('only warns when smartflows.json is broken during a kick (#18)', async () => {
    await queueNew(1)
    fs.writeFileSync(path.join(primary, 'smartflows.json'), '{', 'utf-8')
    const worker = makeWorker({
      getConfig: () => loadProjectConfig(primary).effective.github
    })
    worker.kick()
    await worker.waitForIdle()
    expect([...alerts.values()].map((a) => a.severity)).toEqual(['warning'])
  })

  it('never overlaps passes after an aborted drain(signal) with a kick and a waiting drain() (#18)', async () => {
    await queueNew(1)
    const transport = gatedTransport()
    const worker = makeWorker({ transport })
    const ac = new AbortController()
    const first = worker.drain(ac.signal).catch((err: unknown) => err)
    await vi.waitFor(() => expect(transport.seen.requests).toBe(1))
    const second = worker.drain()
    worker.kick()
    ac.abort()
    transport.release()
    expect(await first).toBeInstanceOf(Error)
    await second
    await worker.waitForIdle()
    expect(transport.seen.max).toBe(1)
    expect(record(1).stage).toBe('running')
    expect(alerts.has(errorAlert())).toBe(false)
  })

  it('does nothing more after stop() with a pending rerun (#18)', async () => {
    await queueNew(1)
    const transport = gatedTransport()
    const worker = makeWorker({ transport })
    worker.kick()
    await vi.waitFor(() => expect(transport.seen.requests).toBe(1))
    worker.kick()
    const stopping = worker.stop()
    const reads = countReads()
    transport.release()
    await stopping
    await worker.waitForIdle()
    // The aborted pass ends without reading the queue again.
    expect(reads).not.toHaveBeenCalled()
    expect(transport.seen.requests).toBe(1)
    expect(alerts.has(errorAlert())).toBe(false)
  })
})
