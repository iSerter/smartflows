import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { FakeGhTransport } from './ghTransport'
import { IntakeWorker } from './intake'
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
