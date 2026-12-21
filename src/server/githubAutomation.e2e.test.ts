import { execFile, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runTriggerCommand } from '../cli/trigger'
import { saveProjectConfig } from '../engine/configLoader'
import type { GitExecSync } from '../engine/gitPolicy'
import { ensureTaskWorktree, readIndex, type GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import { FakeGhTransport } from '../github/ghTransport'
import { createGithubManagerIfNeeded } from '../github/manager'
import { getGithubStateDir } from '../github/state'
import {
  createPrimaryRepoWithBareRemote,
  makeDirty,
  snapshotPrimaryState
} from '../github/testing/gitFixtures'
import { GhTransportError, TRIGGER_EXIT } from '../github/types'
import { createSmartFlowsApp, startSmartFlowsServer } from './app'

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

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

function makePlanRegistry(opts?: { clarifyFirst?: boolean; repeatCount?: number }): CliAgentRegistry {
  const n = opts?.repeatCount ?? 2
  const claudeSteps: Array<{ match?: { promptIncludes?: string }; output: unknown }> = []
  const agySteps: Array<{ match?: { promptIncludes?: string }; output: unknown }> = []

  for (let i = 0; i < n; i++) {
    if (opts?.clarifyFirst && i === 0) {
      claudeSteps.push({
        match: { promptIncludes: 'Determine ONLY whether there are critical product' },
        output: {
          questions: [
            {
              id: 'Q1',
              question: 'Target persistence?',
              whyCodeCannotAnswer: 'Product choice',
              options: ['Local file', 'In-memory'],
              defaultOption: 'Local file'
            }
          ]
        }
      })
    } else {
      claudeSteps.push({
        match: { promptIncludes: 'Determine ONLY whether there are critical product' },
        output: { questions: [] }
      })
    }
    claudeSteps.push({
      match: { promptIncludes: 'authoring Plan Suggestion' },
      output: VALID_PLAN_MD
    })
    claudeSteps.push({
      match: { promptIncludes: 'Cross-Review' },
      output: {
        summary: 'Solid plan',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    })
    agySteps.push({
      match: { promptIncludes: 'authoring Plan Suggestion' },
      output: VALID_PLAN_MD
    })
    agySteps.push({
      match: { promptIncludes: 'Cross-Review' },
      output: {
        summary: 'Solid plan',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    })
  }
  // Extra review steps for follow-up review tests
  for (let i = 0; i < 4; i++) {
    agySteps.push({
      output: {
        summary: 'Follow-up review',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    })
  }

  return new CliAgentRegistry({
    'claude-code': new FakeProvider(claudeSteps),
    antigravity: new FakeProvider(agySteps),
    codex: new FakeProvider([]),
    opencode: new FakeProvider([]),
    fake: new FakeProvider([])
  })
}

async function waitUntil(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 10_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await new Promise((r) => setTimeout(r, 40))
  }
  throw new Error('Timed out waiting for condition')
}

describe('GitHub Automation End-to-End (M4A + M4B 14-scenario verification matrix)', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string
  let bare: string
  let recordedGitArgv: string[][]
  let spyGitAsync: GitAsyncRunner
  let spyGitSync: GitExecSync

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-e2e-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
    bare = fixture.bare
    recordedGitArgv = []

    spyGitAsync = (args, opts) => {
      recordedGitArgv.push(args)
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
    spyGitSync = (args, opts) => {
      recordedGitArgv.push(args)
      return execFileSync('git', args, {
        cwd: opts.cwd,
        encoding: 'utf-8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
    }
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function assertGlobalInvariants(fake: FakeGhTransport, token?: string): void {
    for (const argv of recordedGitArgv) {
      expect(argv).not.toContain('--no-verify')
      expect(argv).not.toContain('--force')
      expect(argv).not.toContain('-B')
    }
    for (const call of fake.calls) {
      expect(call.path).not.toContain('--cache')
      expect(call.path).not.toContain('auth token')
      if (call.body) {
        const serialized = JSON.stringify(call.body)
        expect(serialized).not.toContain('#token=')
        expect(serialized).not.toContain(homeDir)
        expect(serialized).not.toContain(os.hostname())
        if (token) expect(serialized).not.toContain(token)
      }
    }
  }

  it('covers scenarios 1, 2, 3, 4, 6, 12: ETag idle, dirty-checkout safety, single-project UI, HTTP gate sync, restart dedupe, and worktree removal', async () => {
    makeDirty(primary)
    const primaryBefore = snapshotPrimaryState(primary)

    saveProjectConfig(primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        createDraftPr: true,
        workbenchBaseUrl: 'https://devbox.tail.ts.net'
      }
    })
    const primaryAfterConfig = snapshotPrimaryState(primary)

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const parentId = computeRepoId(primary)

    const created = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makePlanRegistry({ clarifyFirst: true, repeatCount: 2 }),
      githubTransportFactory: () => fake,
      gitAsync: spyGitAsync,
      gitSync: spyGitSync,
      hostname: 'devbox'
    })

    // Record initial projects.json bytes (scenario 3: never mutated with child projects)
    const projectsJsonPath = path.join(homeDir, 'projects.json')
    const projectsJsonBefore = fs.readFileSync(projectsJsonPath, 'utf-8')

    // Wait for boot reconcile & cold-start seed
    await waitUntil(() => {
      const mgr = created.getGithubManager()
      const store = mgr?.getProjectStoreForTest(parentId)
      return store?.read().endpoints.issueEvents.seededAt !== undefined
    })

    // Scenario 1: Idle poll returns 304, byte-identical URL, state file mtime unchanged
    const mgr = created.getGithubManager()!
    const stateFile = mgr.getProjectStoreForTest(parentId)!.filePath
    const mtimeBeforeIdle = fs.statSync(stateFile).mtimeMs
    const firstEventUrl = fake.calls.find((c) => c.path.includes('/issues/events'))?.path
    const callOffset = fake.calls.length
    await mgr.tickProjectNow(parentId)
    const secondEventCall = fake.calls.slice(callOffset).find((c) => c.path.includes('/issues/events'))
    expect(secondEventCall?.path).toBe(firstEventUrl)
    expect(secondEventCall?.etag).toBeTruthy()
    expect(fs.statSync(stateFile).mtimeMs).toBe(mtimeBeforeIdle)

    // Scenario 2: Allowlisted label triggers full intake -> Clarify Gate -> Draft PR
    fake.addIssue('acme/app', {
      number: 42,
      title: 'Implement OAuth flow',
      body: 'Need OAuth support.',
      author: 'alice'
    })
    fake.addLabelEvent('acme/app', {
      id: 1001,
      issueNumber: 42,
      label: 'smartflows:plan',
      actor: 'alice'
    })

    await mgr.tickProjectNow(parentId)
    await waitUntil(async () => {
      await mgr.waitForProjectIdle(parentId)
      return fake.getPulls('acme/app').length === 1 && fake.getComments('acme/app', 42).length >= 3
    })

    const slug = 'gh-42-implement-oauth-flow'
    // Primary checkout completely untouched!
    expect(snapshotPrimaryState(primary)).toEqual(primaryAfterConfig)
    expect(snapshotPrimaryState(primary).head).toBe(primaryBefore.head)
    expect(snapshotPrimaryState(primary).branch).toBe('feature-x')

    // Bare remote has branch and diff is strictly under tasks/<slug>/**
    const remoteDiff = git(bare, ['diff', '--name-only', `main..smartflows/${slug}`])
      .split('\n')
      .filter(Boolean)
    expect(remoteDiff.length).toBeGreaterThan(0)
    expect(remoteDiff.every((f) => f.startsWith(`tasks/${slug}/`))).toBe(true)

    // Exactly 1 Draft PR opened at first gate
    expect(fake.getPulls('acme/app')).toHaveLength(1)
    expect(fake.getPulls('acme/app')[0]!.draft).toBe(true)

    // Scenario 3: Single-project UI model
    const tasksRes = await created.app.request(
      `http://127.0.0.1:4317/api/tasks?projectId=${parentId}`,
      {
        headers: {
          Host: '127.0.0.1:4317',
          Authorization: `Bearer ${created.bootstrapToken}`
        }
      }
    )
    expect(tasksRes.status).toBe(200)
    const tasksBody = (await tasksRes.json()) as any
    const wtTask = tasksBody.tasks.find((t: any) => t.slug === slug)
    expect(wtTask).toBeDefined()
    expect(wtTask.origin.issueNumber).toBe(42)
    expect(wtTask.origin.prUrl).toContain('/pull/')
    expect(fs.readFileSync(projectsJsonPath, 'utf-8')).toBe(projectsJsonBefore)

    // Scenario 6: Answer clarifications via HTTP -> WORKBENCH_READY PATCHes status + pings
    const commentsAtGate1 = fake.getComments('acme/app', 42).length
    const clarRes = await created.app.request(
      `http://127.0.0.1:4317/api/tasks/${slug}/clarify`,
      {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4317',
          Authorization: `Bearer ${created.bootstrapToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          projectId: parentId,
          answers: { Q1: 'Local file' },
          continuePlan: true
        })
      }
    )
    expect(clarRes.status).toBe(200)

    await waitUntil(async () => {
      await mgr.waitForProjectIdle(parentId)
      const st = await created.getEngineForProject(parentId).engine.getTaskStatus(slug)
      const rec = mgr.getProjectStoreForTest(parentId)?.read().issues['42']
      return st.state.badge === 'WORKBENCH_READY' && rec?.lastPingedBadge === 'WORKBENCH_READY'
    })

    // Badge changed -> 1 new ping (status was PATCHed, not duplicated)
    const commentsAtGate2 = fake.getComments('acme/app', 42).length
    expect(commentsAtGate2).toBe(commentsAtGate1 + 1)

    // Same-badge follow-up review via HTTP action -> routes to delegate, pushes with NO new ping
    const revRes = await created.app.request(
      `http://127.0.0.1:4317/api/tasks/${slug}/actions/review`,
      {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4317',
          Authorization: `Bearer ${created.bootstrapToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          projectId: parentId,
          target: 'S01',
          agents: ['agy-gemini'],
          wait: true
        })
      }
    )
    expect(revRes.status).toBe(200)
    await mgr.waitForProjectIdle(parentId)
    expect(fake.getComments('acme/app', 42).length).toBe(commentsAtGate2)

    // Scenario 4: Restart app on same homeDir & replay -> no duplicate task/comments
    await created.shutdown()
    const restarted = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubTransportFactory: () => fake,
      gitAsync: spyGitAsync,
      gitSync: spyGitSync,
      hostname: 'devbox'
    })
    const mgr2 = restarted.getGithubManager()!
    await waitUntil(() => mgr2.getStatus(parentId).state === 'polling')
    await mgr2.tickProjectNow(parentId)
    await mgr2.waitForProjectIdle(parentId)
    expect(restarted.getEngineForProject(parentId).engine.listTaskSlugs()).toEqual([slug])
    expect(fake.getComments('acme/app', 42).length).toBe(commentsAtGate2)

    // Scenario 12: Dirty worktree DELETE -> 409; clean DELETE -> 200 & preserves remote branch/PR
    const wtDir = readIndex({ homeDir, parentRepoId: parentId }).entries[0]!.worktreeDir
    fs.writeFileSync(path.join(wtDir, 'dirty.tmp'), 'dirty')
    const dirtyDel = await restarted.app.request(
      `http://127.0.0.1:4317/api/github/tasks/${slug}?projectId=${parentId}`,
      {
        method: 'DELETE',
        headers: {
          Host: '127.0.0.1:4317',
          Authorization: `Bearer ${restarted.bootstrapToken}`
        }
      }
    )
    expect(dirtyDel.status).toBe(409)

    fs.unlinkSync(path.join(wtDir, 'dirty.tmp'))
    const cleanDel = await restarted.app.request(
      `http://127.0.0.1:4317/api/github/tasks/${slug}?projectId=${parentId}`,
      {
        method: 'DELETE',
        headers: {
          Host: '127.0.0.1:4317',
          Authorization: `Bearer ${restarted.bootstrapToken}`
        }
      }
    )
    expect(cleanDel.status).toBe(200)
    expect(fs.existsSync(wtDir)).toBe(false)
    expect(readIndex({ homeDir, parentRepoId: parentId }).entries).toHaveLength(0)
    // Remote branch & PR still exist
    expect(git(bare, ['branch', '--list', `smartflows/${slug}`])).toContain(slug)
    expect(fake.getPulls('acme/app')).toHaveLength(1)

    await restarted.shutdown()
    assertGlobalInvariants(fake, created.bootstrapToken)
  })

  it('covers scenarios 5 & 7: outsider/author allowlist + hook failure push-blocked & retry sync', async () => {
    saveProjectConfig(primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        requireAllowlistedAuthor: true,
        workbenchBaseUrl: 'https://devbox.tail.ts.net'
      }
    })

    // Install failing pre-commit hook via core.hooksPath
    const hooksDir = path.join(tmpDir, 'hooks')
    fs.mkdirSync(hooksDir, { recursive: true })
    const hookFile = path.join(hooksDir, 'pre-commit')
    fs.writeFileSync(hookFile, '#!/bin/sh\necho "pre-commit hook failed" >&2\nexit 1\n', {
      mode: 0o755
    })
    git(primary, ['config', 'core.hooksPath', hooksDir])

    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const parentId = computeRepoId(primary)
    const appObj = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubTransportFactory: () => fake,
      gitAsync: spyGitAsync,
      gitSync: spyGitSync,
      headlessProbe: async () => ({
        platform: 'darwin',
        isHeadless: false,
        hasDbusSession: false,
        underSystemd: false
      }),
      ghAuthProbe: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
    })

    const mgr = appObj.getGithubManager()!
    await waitUntil(() => mgr.getProjectStoreForTest(parentId)?.read().endpoints.issueEvents.seededAt !== undefined)

    // Scenario 5a: Outsider label -> 0 GitHub writes, no task
    fake.addIssue('acme/app', { number: 50, title: 'Outsider', author: 'mallory' })
    fake.addLabelEvent('acme/app', { id: 500, issueNumber: 50, label: 'smartflows:plan', actor: 'mallory' })

    // Scenario 5b: Outsider-authored issue labeled by allowlisted actor -> rejected-author + alert
    fake.addIssue('acme/app', { number: 51, title: 'Untrusted Author', author: 'mallory' })
    fake.addLabelEvent('acme/app', { id: 501, issueNumber: 51, label: 'smartflows:plan', actor: 'alice' })

    // Scenario 7: Valid issue hits pre-commit hook -> push-blocked
    fake.addIssue('acme/app', { number: 52, title: 'Hook Blocked', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 502, issueNumber: 52, label: 'smartflows:plan', actor: 'alice' })

    await mgr.tickProjectNow(parentId)
    await waitUntil(async () => {
      await mgr.waitForProjectIdle(parentId)
      const st = mgr.getProjectStoreForTest(parentId)!.read()
      return (
        st.processedTriggers['label:501']?.outcome === 'rejected-author' &&
        st.issues['52']?.stage === 'push-blocked'
      )
    })

    // Zero writes on issues 50 & 51
    expect(fake.getComments('acme/app', 50)).toHaveLength(0)
    expect(fake.getComments('acme/app', 51)).toHaveLength(0)
    // No push yet for issue 52
    expect(fake.getPulls('acme/app')).toHaveLength(0)

    const alertsRes = await appObj.app.request(
      `http://127.0.0.1:4317/api/alerts?projectId=${parentId}`,
      {
        headers: { Host: '127.0.0.1:4317', Authorization: `Bearer ${appObj.bootstrapToken}` }
      }
    )
    const alertsBody = (await alertsRes.json()) as any
    expect(alertsBody.alerts.some((a: any) => a.id.includes('rejected-author'))).toBe(true)
    expect(alertsBody.alerts.some((a: any) => a.id.includes('push-blocked'))).toBe(true)

    // Remove hook and retry sync via HTTP -> pushes & opens Draft PR
    fs.unlinkSync(hookFile)
    const retryRes = await appObj.app.request(
      `http://127.0.0.1:4317/api/github/tasks/gh-52-hook-blocked/sync?projectId=${parentId}`,
      {
        method: 'POST',
        headers: { Host: '127.0.0.1:4317', Authorization: `Bearer ${appObj.bootstrapToken}` }
      }
    )
    expect(retryRes.status).toBe(202)
    await mgr.waitForProjectIdle(parentId)
    expect(fake.getPulls('acme/app')).toHaveLength(1)

    await appObj.shutdown()
    assertGlobalInvariants(fake, appObj.bootstrapToken)
  })

  it('covers scenarios 8 & 9: multi-host claim/standby and hourly caps with fake clock', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const home1 = path.join(tmpDir, 'h1')
    const home2 = path.join(tmpDir, 'h2')
    const fix2 = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos2'))

    let now = Date.parse('2026-12-21T12:00:00.000Z')

    // Host 1 has pollerHosts=['host-1'], maxIntakesPerHour=4, maxConcurrentIssueTasks=4
    saveProjectConfig(primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        pollerHosts: ['host-1'],
        maxIntakesPerHour: 4,
        maxConcurrentIssueTasks: 4
      }
    })
    // Host 2 is NOT in pollerHosts -> standby (0 poll calls)
    saveProjectConfig(fix2.primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        pollerHosts: ['host-1']
      }
    })

    const app1 = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir: home1,
      registry: makePlanRegistry({ repeatCount: 6 }),
      githubTransportFactory: () => fake,
      hostname: 'host-1',
      clock: () => now
    })
    const app2 = createSmartFlowsApp({
      defaultRepoRoot: fix2.primary,
      homeDir: home2,
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubTransportFactory: () => fake,
      hostname: 'host-2',
      clock: () => now
    })

    const p1 = computeRepoId(primary)
    const p2 = computeRepoId(fix2.primary)
    const mgr1 = app1.getGithubManager()!
    const mgr2 = app2.getGithubManager()!

    await waitUntil(() => mgr1.getProjectStoreForTest(p1)?.read().endpoints.issueEvents.seededAt !== undefined)
    expect(mgr2.getStatus(p2).state).toBe('standby')

    // Burst 6 issues
    for (let i = 1; i <= 6; i++) {
      fake.addIssue('acme/app', { number: i, title: `Burst ${i}`, author: 'alice' })
      fake.addLabelEvent('acme/app', { id: 2000 + i, issueNumber: i, label: 'smartflows:plan', actor: 'alice' })
    }

    await mgr1.tickProjectNow(p1)
    await waitUntil(async () => {
      await mgr1.waitForProjectIdle(p1)
      const issues = Object.values(mgr1.getProjectStoreForTest(p1)!.read().issues)
      const ingested = issues.filter((r) => r.stage !== 'queued').length
      const queued = issues.filter((r) => r.stage === 'queued').length
      return ingested === 4 && queued === 2
    })

    // Issue 5 received exactly 1 queued note
    expect(fake.getComments('acme/app', 5).filter((c) => c.body.includes('Queued'))).toHaveLength(1)

    // Advance clock 61 min -> remaining 2 proceed
    now += 61 * 60_000
    await mgr1.tickProjectNow(p1)
    await waitUntil(async () => {
      await mgr1.waitForProjectIdle(p1)
      const issues = Object.values(mgr1.getProjectStoreForTest(p1)!.read().issues)
      return issues.every((r) => r.stage !== 'queued')
    })

    await Promise.all([app1.shutdown(), app2.shutdown()])
    assertGlobalInvariants(fake)
  })

  it('covers scenarios 10, 11, 13, 14: live CLI trigger exit codes, disabled-is-inert, boot snapshot pruning, and SIGTERM < 1s', async () => {
    // Scenario 11: Disabled is completely inert
    const spyFactory = vi.fn(createGithubManagerIfNeeded)
    const disabledApp = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir: path.join(tmpDir, 'disabled-home'),
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubManagerFactory: spyFactory
    })
    expect(spyFactory).not.toHaveBeenCalled()
    expect(fs.existsSync(getGithubStateDir(path.join(tmpDir, 'disabled-home')))).toBe(false)
    await disabledApp.shutdown()

    // Scenario 13: Boot prunes orphaned work/<worktreeRepoId>/<runId> while leaving ~/.smartflows/worktrees/ intact
    const parentId = computeRepoId(primary)
    const wtEntry = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: parentId,
      slug: 'gh-88-orphan',
      branch: 'smartflows/gh-88-orphan',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 88
    })
    const wtRepoId = computeRepoId(wtEntry.worktreeDir)
    const orphanDir = path.join(homeDir, 'work', wtRepoId, 'dead-run-1')
    fs.mkdirSync(orphanDir, { recursive: true })
    fs.writeFileSync(
      path.join(homeDir, 'work', wtRepoId, '.owner-dead-run-1.json'),
      JSON.stringify({ runId: 'dead-run-1', repoRoot: wtEntry.worktreeDir, pid: 999999, processStartTime: '', createdAt: '2026-01-01T00:00:00Z' })
    )

    // Enable GitHub in standby for Scenario 10 (live CLI trigger)
    saveProjectConfig(primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        pollerHosts: ['other-box']
      }
    })
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 77, title: 'CLI Trigger', author: 'alice' })
    const goodComment = fake.addComment('acme/app', {
      id: 771,
      issueNumber: 77,
      actor: 'alice',
      body: '/smartflows plan'
    })
    const badComment = fake.addComment('acme/app', {
      id: 772,
      issueNumber: 77,
      actor: 'mallory',
      body: '/smartflows plan'
    })

    const running = await startSmartFlowsServer({
      defaultRepoRoot: primary,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubTransportFactory: () => fake,
      hostname: 'devbox'
    })

    // Orphan snapshot was pruned at boot, while persistent worktree survived!
    expect(fs.existsSync(orphanDir)).toBe(false)
    expect(fs.existsSync(wtEntry.worktreeDir)).toBe(true)

    const serverUrl = `http://127.0.0.1:${running.port}`
    await waitUntil(() => running.getGithubManager()?.getStatus(parentId).state === 'standby')

    // Scenario 10: CLI trigger exit codes against live server
    expect(
      await runTriggerCommand({
        issue: 77,
        commentId: badComment.id,
        repo: primary,
        serverUrl,
        homeDir,
        stdout: () => {},
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.REJECTED)

    expect(
      await runTriggerCommand({
        issue: 77,
        repo: primary,
        serverUrl,
        homeDir,
        stdout: () => {},
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.REJECTED)

    expect(
      await runTriggerCommand({
        issue: 77,
        commentId: goodComment.id,
        repo: primary,
        serverUrl,
        homeDir,
        stdout: () => {},
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.OK)

    // Duplicate -> exit 0
    expect(
      await runTriggerCommand({
        issue: 77,
        commentId: goodComment.id,
        repo: primary,
        serverUrl,
        homeDir,
        stdout: () => {},
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.OK)

    await running.getGithubManager()?.waitForProjectIdle(parentId)
    await running.close()

    // Stopped server -> exit 2
    expect(
      await runTriggerCommand({
        issue: 77,
        commentId: goodComment.id,
        repo: primary,
        serverUrl,
        homeDir,
        stdout: () => {},
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.OFFLINE)

    // Scenario 14: SIGTERM / close() mid-tick resolves in < 1s and state file stays valid JSON
    saveProjectConfig(primary, {
      version: 1,
      github: { enabled: true, repo: 'acme/app', allowedActors: ['alice'] }
    })
    const hangingTransport = {
      api: (_req: any, signal?: AbortSignal) =>
        new Promise<any>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new GhTransportError('aborted', 'aborted'))
          })
        }),
      authStatus: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
    }
    const srv2 = await startSmartFlowsServer({
      defaultRepoRoot: primary,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      registry: makePlanRegistry({ repeatCount: 1 }),
      githubTransportFactory: () => hangingTransport
    })
    await new Promise((r) => setTimeout(r, 30))
    const t0 = Date.now()
    await srv2.close()
    expect(Date.now() - t0).toBeLessThan(1000)

    const statePath = path.join(getGithubStateDir(homeDir), `${parentId}.json`)
    if (fs.existsSync(statePath)) {
      expect(() => JSON.parse(fs.readFileSync(statePath, 'utf-8'))).not.toThrow()
    }
    assertGlobalInvariants(fake, running.bootstrapToken)
  })
})
