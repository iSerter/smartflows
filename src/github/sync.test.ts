import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MilestoneEvent, PauseReason } from '../engine/implementation/contracts'
import { withLandingLock } from '../engine/implementation/integrationBranch'
import { loadImplementationRecords, writeImplementationRecord } from '../engine/implementation/records'
import { node, setupEngine, type EngineFixtureOptions } from '../engine/implementation/testing/fixtures'
import {
  installLandingFixture,
  put,
  repo,
  sh,
  SLUG,
  tmp
} from '../engine/implementation/testing/landingFixture'
import { registerInFlightCommand, withTaskLock } from '../engine/locks'
import { ensureTaskWorktree, type GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId, writeJsonAtomic, writeTextAtomic } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert, ImplementationStateWire } from '../schemas/wireTypes'
import { FakeGhTransport } from './ghTransport'
import { GithubStateStore } from './state'
import { computeSyncFingerprint, GateSyncer, type SyncOutcome } from './sync'
import { createPrimaryRepoWithBareRemote } from './testing/gitFixtures'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

// These tests start many git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

describe('GateSyncer', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string
  let bare: string
  const coords = { owner: 'acme', name: 'app', fullName: 'acme/app' }

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sync-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
    bare = fixture.bare
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function makeConfig() {
    return resolveEffectiveConfig({
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        createDraftPr: true,
        workbenchBaseUrl: 'https://devbox.tail.ts.net'
      }
    }).github
  }

  async function setupWorktreeTask(issueNumber: number, slug: string) {
    const parentRepoId = computeRepoId(primary)
    const entry = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId,
      slug,
      branch: `smartflows/${slug}`,
      remote: 'origin',
      baseBranch: 'main',
      issueNumber
    })

    const registry = new CliAgentRegistry({
      'claude-code': new FakeProvider([]),
      antigravity: new FakeProvider([]),
      codex: new FakeProvider([]),
      opencode: new FakeProvider([]),
      fake: new FakeProvider([])
    })
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry })
    const created = await engine.createTask({
      slug,
      briefContent: '# Brief\n',
      allowIndexedWorktree: true
    })

    // Seed unanswered clarification so badge === NEEDS_CLARIFICATION
    const clarPath = path.join(created.taskDir, 'data', '00-clarifications.json')
    const clarSha = writeJsonAtomic(clarPath, {
      version: 1,
      generatedAt: '2026-12-21T00:00:00Z',
      agentId: 'claude-opus',
      briefSha256: created.manifest.brief.sha256,
      questions: [
        {
          id: 'Q1',
          question: 'Pick mode?',
          whyCodeCannotAnswer: 'Product choice',
          options: ['A', 'B'],
          defaultOption: 'A'
        }
      ]
    })
    const manifestPath = path.join(created.taskDir, 'data', 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
    manifest.clarifications = {
      path: 'data/00-clarifications.json',
      sha256: clarSha,
      briefSha256: created.manifest.brief.sha256
    }
    writeJsonAtomic(manifestPath, manifest)

    const store = new GithubStateStore({ homeDir, parentRepoId, repo: 'acme/app' })
    await store.update((s) => {
      s.ghLogin = 'alice'
      s.issues[String(issueNumber)] = {
        slug,
        triggerId: `label:${issueNumber}`,
        actor: 'alice',
        stage: 'running',
        queuedAt: '2026-12-21T00:00:00Z'
      }
    })

    return { parentRepoId, entry, engine, taskDir: created.taskDir, store }
  }

  it('first gate commits, pushes only tasks/<slug>, opens 1 Draft PR, upserts status, pings once; second gate PATCHes + pings; same-badge artifact pushes with no ping; re-emit is no-op', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 10, title: 'Sync test', author: 'alice' })

    const { parentRepoId, engine, taskDir, store } = await setupWorktreeTask(10, 'gh-10-sync')

    const syncer = new GateSyncer({
      projectId: parentRepoId,
      parentEngine: engine,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: makeConfig,
      onAlert: () => {},
      workbenchBaseUrl: () => 'https://devbox.tail.ts.net'
    })

    // First gate: NEEDS_CLARIFICATION
    const r1 = await syncer.syncNow('gh-10-sync')
    expect(r1).toEqual({ synced: true })

    // Verify bare remote has branch and diff is ONLY under tasks/gh-10-sync/**
    const diffFiles = git(bare, ['diff', '--name-only', 'main..smartflows/gh-10-sync'])
      .split('\n')
      .filter(Boolean)
    expect(diffFiles.length).toBeGreaterThan(0)
    expect(diffFiles.every((f) => f.startsWith('tasks/gh-10-sync/'))).toBe(true)

    // Exactly 1 Draft PR
    const pulls = fake.getPulls('acme/app')
    expect(pulls).toHaveLength(1)
    expect(pulls[0]!.draft).toBe(true)
    expect(pulls[0]!.body).toContain('Refs #10')

    // 1 status comment + 1 ping on issue
    const issueCommentsAfter1 = fake.getComments('acme/app', 10)
    expect(issueCommentsAfter1).toHaveLength(2)
    expect(issueCommentsAfter1[0]!.body).toContain('/clarify')
    expect(issueCommentsAfter1[1]!.body).toContain('Needs your input')

    // No secrets or absolute paths in rendered GitHub payloads
    for (const c of issueCommentsAfter1) {
      expect(c.body).not.toContain('#token=')
      expect(c.body).not.toContain(tmpDir)
      expect(c.body).not.toContain(os.hostname())
    }

    // Re-emit with no changes -> no-op, zero new transport calls
    const callsBeforeNoop = fake.calls.length
    const noop = await syncer.syncNow('gh-10-sync')
    expect(noop).toEqual({ synced: false, skipped: 'unchanged' })
    expect(fake.calls.length).toBe(callsBeforeNoop)

    // Second gate: answer clarifications + add a proposal so badge becomes WORKBENCH_READY
    await engine.answerClarifications({ slug: 'gh-10-sync', answers: { Q1: 'A' } })
    const p01Path = path.join(taskDir, '01-plan-proposal-01.md')
    writeTextAtomic(p01Path, '# P01\n')
    const m = JSON.parse(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8'))
    m.proposals.push({
      id: 'P01',
      agentId: 'claude-opus',
      configuredModel: 'opus',
      family: 'anthropic',
      path: '01-plan-proposal-01.md',
      sha256: '1111',
      briefSha256: m.brief.sha256,
      blind: true,
      createdAt: '2026-12-21T00:00:00Z',
      status: 'active',
      inputNoteIds: []
    })
    writeJsonAtomic(path.join(taskDir, 'data', 'manifest.json'), m)

    const r2 = await syncer.syncNow('gh-10-sync')
    expect(r2).toEqual({ synced: true })
    // Still 1 PR; status comment was PATCHed (so 1 status + 2 pings = 3 comments total)
    expect(fake.getPulls('acme/app')).toHaveLength(1)
    expect(fake.getComments('acme/app', 10)).toHaveLength(3)

    // Same badge (WORKBENCH_READY) with a new review -> pushes & PATCHes with NO new ping
    m.proposalReviews.push({
      id: 'P01-R01',
      targetProposalId: 'P01',
      reviewerAgentId: 'agy-gemini',
      family: 'google',
      rubric: 'builtin:cross-review',
      jsonPath: 'data/01-plan-proposal-01-review-01.json',
      markdownPath: '01-plan-proposal-01-review-01.md',
      sha256: '2222',
      targetSha256: '1111',
      briefSha256: m.brief.sha256,
      createdAt: '2026-12-21T00:00:00Z'
    })
    writeJsonAtomic(path.join(taskDir, 'data', 'manifest.json'), m)

    const r3 = await syncer.syncNow('gh-10-sync')
    expect(r3).toEqual({ synced: true })
    // Still 3 comments (no new ping!)
    expect(fake.getComments('acme/app', 10)).toHaveLength(3)

    // Marker recovery: clear stored statusCommentId and force sync -> PATCHes existing comment
    await store.update((s) => {
      s.issues['10']!.statusCommentId = undefined
    })
    await syncer.syncNow('gh-10-sync', { force: true })
    expect(fake.getComments('acme/app', 10)).toHaveLength(3)
    expect(store.read().issues['10']!.statusCommentId).toBeGreaterThan(0)
  })

  it('skips when runs are in flight, never holds withTaskLock during push, and coalesces rapid enqueues', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 11, title: 'Lock & Queue', author: 'alice' })
    const { parentRepoId, engine, taskDir, store } = await setupWorktreeTask(11, 'gh-11-lock')

    // 1. In-flight run skips sync
    const lease = await registerInFlightCommand({
      taskDir,
      command: 'plan',
      agents: ['claude-opus']
    })

    let concurrentLockSucceeded = false
    let pushCount = 0
    const slowPushGit: GitAsyncRunner = async (args, opts) => {
      if (args[0] === 'push') {
        pushCount += 1
        // Acquire withTaskLock concurrently DURING push -> must succeed immediately!
        await withTaskLock(
          taskDir,
          () => {
            concurrentLockSucceeded = true
          },
          { timeoutMs: 1000 }
        )
        await new Promise((r) => setTimeout(r, 30))
      }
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

    const syncer = new GateSyncer({
      projectId: parentRepoId,
      parentEngine: engine,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: makeConfig,
      onAlert: () => {},
      workbenchBaseUrl: () => 'https://devbox.tail.ts.net',
      gitAsync: slowPushGit
    })

    expect(await syncer.syncNow('gh-11-lock')).toEqual({ synced: false, skipped: 'in-flight' })
    await lease.complete({ status: 'completed' })

    // 2. Rapid double enqueue serializes cleanly into 1 push (second pass sees unchanged fingerprint)
    const [p1, p2] = [syncer.enqueue('gh-11-lock'), syncer.enqueue('gh-11-lock')]
    await Promise.all([p1, p2])
    expect(concurrentLockSucceeded).toBe(true)
    expect(pushCount).toBe(1)
  })

  it('sets push-blocked on failing pre-commit hook and diverged on non-fast-forward push', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 12, title: 'Hooks & Diverged', author: 'alice' })
    const { parentRepoId, entry, engine, store } = await setupWorktreeTask(12, 'gh-12-hooks')

    const hooksDir = path.join(tmpDir, 'shared-hooks')
    fs.mkdirSync(hooksDir, { recursive: true })
    const preCommit = path.join(hooksDir, 'pre-commit')
    fs.writeFileSync(preCommit, '#!/bin/sh\necho "pre-commit hook failed" >&2\nexit 1\n', {
      mode: 0o755
    })
    git(primary, ['config', 'core.hooksPath', hooksDir])

    const recordedSyncArgv: string[][] = []
    const recordedAsyncArgv: string[][] = []
    const alerts: DoctorAlert[] = []

    const syncer = new GateSyncer({
      projectId: parentRepoId,
      parentEngine: engine,
      parentRepoId,
      homeDir,
      coords,
      transport: fake,
      store,
      getConfig: makeConfig,
      onAlert: (a) => alerts.push(a),
      workbenchBaseUrl: () => 'https://devbox.tail.ts.net',
      gitSync: (args, opts) => {
        recordedSyncArgv.push(args)
        return execFileSync('git', args, {
          cwd: opts.cwd,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe']
        })
      },
      gitAsync: (args, opts) => {
        recordedAsyncArgv.push(args)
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
    })

    const blocked = await syncer.syncNow('gh-12-hooks')
    expect(blocked).toEqual({ synced: false, skipped: 'push-blocked' })
    expect(store.read().issues['12']?.stage).toBe('push-blocked')
    expect(alerts.some((a) => a.id.includes('push-blocked'))).toBe(true)
    expect(recordedAsyncArgv).toHaveLength(0)

    // Remove hook, push succeeds
    fs.unlinkSync(preCommit)
    expect(await syncer.syncNow('gh-12-hooks', { force: true })).toEqual({ synced: true })

    // Independently advance remote branch to force non-fast-forward
    const otherClone = path.join(tmpDir, 'other-clone')
    execFileSync('git', ['clone', bare, otherClone], { stdio: 'ignore' })
    git(otherClone, ['config', 'user.email', 'other@smartflows.local'])
    git(otherClone, ['config', 'user.name', 'Other'])
    git(otherClone, ['checkout', 'smartflows/gh-12-hooks'])
    fs.writeFileSync(path.join(otherClone, 'diverge.txt'), 'remote change\n')
    git(otherClone, ['add', 'diverge.txt'])
    git(otherClone, ['commit', '-m', 'remote advance'])
    git(otherClone, ['push', 'origin', 'smartflows/gh-12-hooks'])

    // Make a new local change in task brief so fingerprint changes
    await engine.updateBrief('gh-12-hooks', '# Updated brief\n')
    const divRes = await syncer.syncNow('gh-12-hooks')
    expect(divRes).toEqual({ synced: false, skipped: 'diverged' })
    expect(store.read().issues['12']?.stage).toBe('diverged')
    expect(alerts.some((a) => a.id.includes('diverged'))).toBe(true)

    // Never --no-verify or --force
    for (const argv of [...recordedSyncArgv, ...recordedAsyncArgv]) {
      expect(argv).not.toContain('--no-verify')
      expect(argv).not.toContain('--force')
      expect(argv).not.toContain('-B')
    }
    expect(entry.branch).toBe('smartflows/gh-12-hooks')
  })
})

describe('computeSyncFingerprint', () => {
  let dir: string
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-fp-'))
    writeTextAtomic(path.join(dir, '00-task-brief.md'), '# Brief\n')
    writeTextAtomic(path.join(dir, 'data', '00-clarifications.json'), '{}\n')
    writeTextAtomic(path.join(dir, '02-master-plan.md'), '# Plan\n')
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  // The IDs are plain text here. They stay as they were when the hashes below were pinned.
  const manifest = {
    proposals: [
      { id: 'S02', sha256: 'b' },
      { id: 'S01', status: 'active', sha256: 'a' },
      { id: 'S03', status: 'inactive' }
    ],
    proposalReviews: [{ id: 'S01-R01', sha256: 'c' }],
    masterReviews: [{ id: 'M01', sha256: 'd' }]
  }
  const started = {
    started: true,
    running: false,
    tipSha: 'a'.repeat(40),
    waves: [{ wave: 0, status: 'open' }],
    pause: { reason: 'checks-failed', scopeId: 'T01', message: 'x', evidencePaths: [] },
    openEscalations: []
  } as unknown as ImplementationStateWire
  const fingerprint = (
    implementation?: ImplementationStateWire,
    badge: 'SPLIT_COMPLETE' | 'IMPLEMENTATION_PAUSED' = 'SPLIT_COMPLETE',
    taskDir = dir
  ) =>
    computeSyncFingerprint(
      { manifest, state: { badge, unansweredClarificationsCount: 2, implementation } },
      taskDir
    )

  it('is unchanged for tasks that were never built', () => {
    // Computed with the code from before implementation existed. Never update these.
    const legacy = 'dafc52dc5a31043d2e957a794823851bc23225afb7d6f9ab078458c1dc533ad0'
    expect(fingerprint()).toBe(legacy)
    expect(fingerprint({ ...started, started: false })).toBe(legacy)
    expect(fingerprint(undefined, 'SPLIT_COMPLETE', path.join(dir, 'missing'))).toBe(
      'c5836ab24b0dcf8a4016a7d83492e3530477b32ce1d640e606048186d678dcf5'
    )
  })

  it('changes with the tip, wave status, pause reason and escalations only', () => {
    const paused = (over: Partial<ImplementationStateWire> = {}) =>
      fingerprint({ ...started, ...over }, 'IMPLEMENTATION_PAUSED')
    const variants = [
      paused(),
      paused({ tipSha: 'b'.repeat(40) }),
      paused({ waves: [{ ...started.waves[0]!, status: 'passed' }] }),
      paused({ pause: { ...started.pause!, reason: 'stopped' } }),
      paused({ openEscalations: [{ id: 'E01' } as never] })
    ]
    expect(new Set(variants).size).toBe(variants.length)
    expect(paused({ running: true, warnings: ['w'] })).toBe(paused())
  })
})

describe('GateSyncer.syncMilestone', () => {
  installLandingFixture()

  const branch = `smartflows/${SLUG}`
  const status = (body: string) => body.includes('smartflows:status')

  async function setup(
    opts: EngineFixtureOptions & {
      syncer?: { timeoutMs?: number; lockTimeoutMs?: number }
      /** Stands in for a `pre-push` hook in the sandbox. */
      prePush?: () => number
    } = {}
  ) {
    const t = await setupEngine({
      worktree: true,
      subtasks: [node('T01', 0), node('T02', 1, ['T01'])],
      shell: (command) => (command.includes('pre-push') ? (opts.prePush?.() ?? 0) : 0),
      ...opts
    })
    const remote = path.join(tmp, 'remote.git')
    sh(['init', '-q', '--bare', '-b', 'main', remote])
    sh(['remote', 'add', 'origin', remote])
    sh(['push', '-q', 'origin', 'main'])

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 7, title: 'Build it', author: 'alice' })
    const parentRepoId = computeRepoId(repo)
    const store = new GithubStateStore({ homeDir: t.homeDir, parentRepoId, repo: 'acme/app' })
    await store.update((s) => {
      s.ghLogin = 'alice'
      s.issues['7'] = {
        slug: SLUG, triggerId: 'label:7', actor: 'alice', stage: 'running', queuedAt: '2026-12-21T00:00:00Z'
      }
    })
    const alerts: DoctorAlert[] = []
    const cleared: string[] = []
    /** Ordinary git commands that sync ran in the worktree. */
    const plainGit: string[][] = []
    const syncer = new GateSyncer({
      projectId: parentRepoId,
      parentEngine: t.engine,
      parentRepoId,
      homeDir: t.homeDir,
      coords: { owner: 'acme', name: 'app', fullName: 'acme/app' },
      transport: fake,
      store,
      getConfig: () =>
        resolveEffectiveConfig({
          version: 1,
          github: { enabled: true, allowedActors: ['alice'], createDraftPr: true }
        }).github,
      onAlert: (a) => alerts.push(a),
      onClearAlert: (id) => cleared.push(id),
      workbenchBaseUrl: () => 'https://devbox.tail.ts.net',
      gitSync: (args, { cwd }) => {
        plainGit.push(args)
        return sh(args, cwd)
      },
      gitAsync: async (args, { cwd }) => {
        plainGit.push(args)
        return { stdout: sh(args, cwd), stderr: '' }
      },
      ...opts.syncer
    })
    const outcomes: Array<[MilestoneEvent['kind'], SyncOutcome]> = []
    t.engine.setMilestoneHandler(async (event) => {
      outcomes.push([event.kind, await syncer.syncMilestone(event)])
    })
    const comments = () => fake.getComments('acme/app', 7).map((c) => c.body)
    return {
      ...t, fake, store, syncer, alerts, cleared, parentRepoId, plainGit, outcomes, comments,
      record: () => store.read().issues['7']!,
      statusComments: () => comments().filter(status),
      pings: () => comments().filter((b) => !status(b)),
      /** Writes of the status comment on the issue. */
      updates: () =>
        fake.calls.filter(
          (c) =>
            (c.method === 'POST' && c.path.endsWith('/issues/7/comments') && status(JSON.stringify(c.body))) ||
            (c.method === 'PATCH' && c.path.endsWith(`/comments/${store.read().issues['7']!.statusCommentId}`))
        ).length,
      remoteTip: () => sh(['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`], remote)
    }
  }
  type Setup = Awaited<ReturnType<typeof setup>>

  /** Records a run that is still live, without building anything. */
  async function startRun(t: Setup) {
    const lease = await registerInFlightCommand({ taskDir: t.taskDir, command: 'implement' })
    const { manifest } = await t.engine.getTaskStatus(SLUG)
    const baseSha = sh(['rev-parse', 'main'])
    const { record: run } = await writeImplementationRecord(t.taskDir, 'run', {
      mode: 'github', baseSha, startTipSha: t.tip(), branch, backend: 'fake', imageDigest: null,
      graphSha256: manifest.taskGraph!.sha256,
      masterSha256: manifest.masterPlan!.sha256,
      configHash: 'c'.repeat(64),
      selection: {}
    })
    const event = (over: Partial<MilestoneEvent>): MilestoneEvent => ({
      kind: 'wave-complete', slug: SLUG, runId: run.id, leaseRunId: lease.runId,
      escalationIds: [], tipSha: t.tip(), message: 'm', ...over
    })
    const pause = async (reason: PauseReason, scopeId = 'T01') => {
      const message = `raw output in ${t.root}`
      await writeImplementationRecord(t.taskDir, 'run-end', {
        runId: run.id, outcome: 'paused', tipSha: t.tip(),
        reasons: [{ reason, scopeId, message, evidencePaths: [] }]
      })
      const outcome = await t.syncer.syncMilestone(event({ kind: 'paused', pauseReason: reason, message }))
      await lease.complete({ status: 'completed' })
      return outcome
    }
    return { lease, event, pause }
  }

  it('posts one update per milestone, resumes after its own commits, and runs no plain git once code landed', async () => {
    const t = await setup()
    const sentinel = path.join(tmp, 'sentinel')
    const bait = `touch '${sentinel}'; cat`
    sh(['config', 'filter.evil.clean', bait])
    sh(['config', 'filter.evil.smudge', bait])
    sh(['config', 'core.fsmonitor', `touch '${sentinel}'; false`])
    put('.git/info/attributes', '* filter=evil\n')
    for (const hook of ['pre-commit', 'pre-push', 'post-commit']) {
      put(`.git/hooks/${hook}`, `#!/bin/sh\ntouch '${sentinel}'\n`)
      fs.chmodSync(path.join(repo, '.git/hooks', hook), 0o755)
    }
    fs.rmSync(sentinel, { force: true })

    expect(await t.engine.runImplement({ slug: SLUG, wave: 0 })).toMatchObject({ outcome: 'paused', warnings: [] })
    expect(t.outcomes).toEqual([
      ['wave-complete', { synced: true }],
      ['paused', { synced: true }]
    ])
    expect(t.updates()).toBe(2)
    expect(t.statusComments()).toHaveLength(1)
    expect(t.statusComments()[0]).toContain('1 of 2 subtasks landed, 1 of 2 waves complete')
    expect(t.pings()).toHaveLength(1)
    expect(t.record().stage).toBe('paused')
    expect(t.remoteTip()).toBe(t.tip())
    const workflowAlert = `github-workflow-${t.parentRepoId}-7`
    expect(t.cleared).not.toContain(workflowAlert)
    expect(sh(['log', '--format=%s', '-1', branch])).toBe(`smartflows(${SLUG}): IMPLEMENTATION_PAUSED`)

    // What the server does when the run's lease is gone.
    const calls = t.fake.calls.length
    expect(await t.syncer.enqueue(SLUG)).toEqual({ synced: false, skipped: 'unchanged' })
    expect(t.fake.calls).toHaveLength(calls)

    expect(await t.engine.runImplement({ slug: SLUG })).toMatchObject({ outcome: 'ready-to-merge', warnings: [] })
    expect(t.outcomes.slice(2)).toEqual([
      ['wave-complete', { synced: true }],
      ['ready-to-merge', { synced: true }]
    ])
    expect(t.builds()).toEqual(['T01', 'T02'])
    expect(t.updates()).toBe(4)
    expect(t.statusComments()).toHaveLength(1)
    expect(t.statusComments()[0]).toContain('READY_TO_MERGE')
    expect(t.pings()).toHaveLength(2)
    expect(t.record().stage).toBe('closed')
    expect(t.cleared).toContain(workflowAlert)
    expect(await t.syncer.enqueue(SLUG)).toEqual({ synced: false, skipped: 'unchanged' })

    expect(t.remoteTip()).toBe(t.tip())
    expect(t.fake.getPulls('acme/app')).toMatchObject([{ draft: true }])
    expect(t.plainGit).toEqual([])
    expect(fs.existsSync(sentinel)).toBe(false)
    expect(t.log).toContain('hooks')
    expect(JSON.stringify(t.fake.calls)).not.toContain(tmp)
    // The bait works.
    put('src/T01.ts', 'edited\n', t.root)
    sh(['status'], t.root)
    expect(fs.existsSync(sentinel)).toBe(true)
  })

  it('pings again for another reason or subtask, but not for the same pause', async () => {
    const t = await setup()
    const next = async (reason: PauseReason, scopeId?: string) => {
      const outcome = await (await startRun(t)).pause(reason, scopeId)
      expect(await t.syncer.syncNow(SLUG)).toEqual({ synced: false, skipped: 'unchanged' })
      return outcome
    }
    expect(await next('checks-failed')).toEqual({ synced: true })
    expect(t.pings()).toHaveLength(1)
    expect(t.pings()[0]).toContain('The checks do not pass. Affected: `T01` `Subtask T01`.')
    expect(await next('checks-failed')).toEqual({ synced: false, skipped: 'unchanged' })
    expect(t.pings()).toHaveLength(1)
    expect(await next('review-blocked')).toEqual({ synced: true })
    expect(t.pings()).toHaveLength(2)
    expect(await next('review-blocked', 'T02')).toEqual({ synced: true })
    expect(t.pings()).toHaveLength(3)
    // Nothing has landed yet, so the ordinary commit and push are still in use.
    expect(t.plainGit.map(([command]) => command)).toContain('push')
    expect(JSON.stringify(t.fake.calls)).not.toContain('raw output')
  })

  it('pings for an escalation, and only updates the comment for a wave', async () => {
    const t = await setup()
    const { event } = await startRun(t)
    expect(await t.syncer.syncMilestone(event({ wave: 0 }))).toEqual({ synced: true })
    expect(await t.syncer.syncMilestone(event({ wave: 0 }))).toEqual({ synced: false, skipped: 'unchanged' })
    expect(t.statusComments()[0]).toContain('Wave 0 is complete.')
    expect(t.pings()).toEqual([])
    expect(t.record().stage).toBe('running')

    const { manifest } = await t.engine.getTaskStatus(SLUG)
    await writeImplementationRecord(t.taskDir, 'escalation', {
      scopeId: 'T01', masterSha256: manifest.masterPlan!.sha256, findingIds: [],
      evidence: 'Ask @bob about #12\n/smartflows plan', affectedHeadings: [], proposedPlanDelta: 'd',
      source: { kind: 'build', recordPath: 'T01/build-01.json' }
    })
    const escalated = event({ kind: 'escalated', escalationIds: ['E01'] })
    expect(await t.syncer.syncMilestone(escalated)).toEqual({ synced: true })
    expect(t.pings()).toHaveLength(1)
    expect(t.statusComments()[0]).toContain('PLAN_INVALIDATED')
    expect(t.statusComments()[0]).toContain('`E01`')
    expect(t.statusComments()[0]).not.toMatch(/@bob|#12|^\/smartflows/m)
  })

  it('ignores only the lease of the calling run', async () => {
    const t = await setup()
    const { event, lease } = await startRun(t)
    const inFlight = { synced: false, skipped: 'in-flight' }
    expect(await t.syncer.syncNow(SLUG)).toEqual(inFlight)
    expect(await t.syncer.syncMilestone(event({ leaseRunId: 'another' }))).toEqual(inFlight)
    const other = await registerInFlightCommand({ taskDir: t.taskDir, command: 'propose' })
    expect(await t.syncer.syncMilestone(event({}))).toEqual(inFlight)
    // A lease ID alone is not enough: only `implement` reports milestones.
    expect(await t.syncer.syncMilestone(event({ leaseRunId: other.runId }))).toEqual(inFlight)
    expect(t.fake.calls).toEqual([])
    await other.complete({ status: 'completed' })
    expect(await t.syncer.syncMilestone(event({}))).toEqual({ synced: true })
    await lease.complete({ status: 'completed' })
  })

  it('cannot deadlock when a queued sync waits for the lock that a wave boundary holds', async () => {
    const t = await setup()
    let queued: Promise<SyncOutcome> | undefined
    await withLandingLock({ taskDir: t.taskDir, slug: SLUG }, async (landingLock) => {
      queued = t.syncer.enqueue(SLUG)
      // It has decided to sync, and now waits for the lock.
      await vi.waitFor(() =>
        expect(fs.readdirSync(path.join(t.taskDir, '.smartflows')).some((f) => f.startsWith('.landing-'))).toBe(true)
      , { timeout: 30_000 })
      const { event } = await startRun(t)
      expect(await t.syncer.syncMilestone(event({ wave: 0, landingLock }))).toEqual({ synced: true })
      expect(landingLock.isHeld()).toBe(true)
      expect(t.updates()).toBe(1)
    })
    // The run started during the wait, so the queued sync leaves the task to it.
    expect(await queued).toEqual({ synced: false, skipped: 'in-flight' })
    expect(t.updates()).toBe(1)
  })

  it('refuses a lock token that is no longer held', async () => {
    const t = await setup()
    const { event } = await startRun(t)
    const landingLock = await withLandingLock({ taskDir: t.taskDir, slug: SLUG }, async (token) => token)
    await expect(t.syncer.syncMilestone(event({ landingLock }))).rejects.toThrow('is not held')
    expect(t.fake.calls).toEqual([])
  })

  it('gives up when the lock stays taken', async () => {
    const t = await setup({ syncer: { lockTimeoutMs: 0 } })
    const { event } = await startRun(t)
    await withLandingLock({ taskDir: t.taskDir, slug: SLUG }, async () => {
      await expect(t.syncer.syncMilestone(event({}))).rejects.toThrow('still updating the branch')
    })
    expect(t.fake.calls).toEqual([])
  })

  it('gives up in time when GitHub hangs, and releases the lock', async () => {
    const t = await setup({ syncer: { timeoutMs: 3000 } })
    const { event } = await startRun(t)
    vi.spyOn(t.fake, 'api').mockImplementation(() => new Promise(() => {}))
    await expect(t.syncer.syncMilestone(event({}))).rejects.toThrow('did not finish within')
    await withLandingLock({ taskDir: t.taskDir, slug: SLUG, timeoutMs: 10_000 }, async () => {})
    t.syncer.stop()
    await expect(t.syncer.syncMilestone(event({}))).rejects.toThrow('was stopped')
  })

  it('reports a blocked pre-push hook with a command to copy, and recovers on retry', async () => {
    let exitCode = 1
    const t = await setup({ subtasks: [node('T01', 0)], prePush: () => exitCode })
    put('.git/hooks/pre-push', '#!/bin/sh\nexit 0\n')
    fs.chmodSync(path.join(repo, '.git/hooks/pre-push'), 0o755)
    expect(await t.engine.runImplement({ slug: SLUG })).toMatchObject({ outcome: 'ready-to-merge' })
    const blocked = { synced: false, skipped: 'push-blocked' }
    expect(t.outcomes.map(([, outcome]) => outcome)).toEqual([blocked, blocked])
    const command = `git -C '${repo}' push -- 'origin' '${t.tip()}:refs/heads/${branch}'`
    expect(t.record()).toMatchObject({ stage: 'push-blocked', syncError: expect.stringContaining(command) })
    expect(t.alerts.at(-1)).toMatchObject({ detail: expect.stringContaining(command) })
    expect(t.statusComments()).toHaveLength(1)
    expect(t.statusComments()[0]).toContain('blocked by a local git hook')
    expect(t.pings()).toEqual([])
    expect(t.remoteTip()).toBe('')

    // The run updated its summary file after the milestone. This commits it, but cannot push.
    expect(await t.syncer.enqueue(SLUG, { force: true })).toEqual(blocked)
    exitCode = 0
    const tip = t.tip()
    expect(await t.syncer.enqueue(SLUG, { force: true })).toEqual({ synced: true })
    // The commit was already made. Only the push was missing.
    expect(t.tip()).toBe(tip)
    expect(t.remoteTip()).toBe(tip)
    expect(t.record()).toMatchObject({ stage: 'closed' })
    expect(t.record().syncError).toBeUndefined()
    expect(t.pings()).toHaveLength(1)
    expect(JSON.stringify(t.fake.calls)).not.toContain(tmp)
    expect(t.plainGit).toEqual([])
  })

  it('turns a missing sandbox, an unfinished merge and foreign remote commits into the right stage', async () => {
    const t = await setup({ subtasks: [node('T01', 0)] })
    t.engine.setMilestoneHandler(undefined)
    await t.engine.runImplement({ slug: SLUG })
    expect(loadImplementationRecords(t.taskDir).landing).toHaveLength(1)

    const open = t.engine.openArtifactGates.bind(t.engine)
    const gates = vi.spyOn(t.engine, 'openArtifactGates').mockImplementation(async (slug) => {
      const res = await open(slug)
      if (!res.ok) return res
      const unavailable = () => Promise.reject(new Error('Docker is not running. Start Docker.'))
      return { ...res, hooks: { ...res.hooks, runArtifactCommitHooks: unavailable } }
    })
    expect(await t.syncer.syncNow(SLUG)).toEqual({ synced: false, skipped: 'push-blocked' })
    expect(t.record()).toMatchObject({ stage: 'push-blocked', syncError: 'Docker is not running. Start Docker.' })
    expect(t.statusComments()[0]).not.toContain('Docker')
    gates.mockRestore()

    const mergeHead = path.join(repo, '.git/worktrees', SLUG, 'MERGE_HEAD')
    fs.writeFileSync(mergeHead, `${t.tip()}\n`)
    expect(await t.syncer.syncNow(SLUG)).toEqual({ synced: false, skipped: 'push-blocked' })
    expect(t.record().syncError).toContain('A merge is in progress')
    fs.rmSync(mergeHead)

    const clone = path.join(tmp, 'clone')
    sh(['clone', '-q', path.join(tmp, 'remote.git'), clone])
    sh(['-c', 'user.name=C', '-c', 'user.email=c@x', 'commit', '-q', '--allow-empty', '-m', 'c'], clone)
    sh(['push', '-q', 'origin', `HEAD:refs/heads/${branch}`], clone)
    expect(await t.syncer.syncNow(SLUG)).toEqual({ synced: false, skipped: 'diverged' })
    expect(await t.syncer.syncNow(SLUG)).toEqual({ synced: false, skipped: 'diverged' })
    expect(t.record().stage).toBe('diverged')
    expect(t.plainGit).toEqual([])
  })
})
