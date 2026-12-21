import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { registerInFlightCommand, withTaskLock } from '../engine/locks'
import { ensureTaskWorktree, type GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId, writeJsonAtomic, writeTextAtomic } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { FakeGhTransport } from './ghTransport'
import { GithubStateStore } from './state'
import { GateSyncer } from './sync'
import { createPrimaryRepoWithBareRemote } from './testing/gitFixtures'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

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

    // Second gate: answer clarifications + add a suggestion so badge becomes WORKBENCH_READY
    await engine.answerClarifications({ slug: 'gh-10-sync', answers: { Q1: 'A' } })
    const s01Path = path.join(taskDir, '01-plan-suggestion-01.md')
    writeTextAtomic(s01Path, '# S01\n')
    const m = JSON.parse(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8'))
    m.suggestions.push({
      id: 'S01',
      agentId: 'claude-opus',
      configuredModel: 'opus',
      family: 'anthropic',
      path: '01-plan-suggestion-01.md',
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
    m.suggestionReviews.push({
      id: 'S01-R01',
      targetSuggestionId: 'S01',
      reviewerAgentId: 'agy-gemini',
      family: 'google',
      rubric: 'builtin:cross-review',
      jsonPath: 'data/01-plan-suggestion-01-review-01.json',
      markdownPath: '01-plan-suggestion-01-review-01.md',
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
