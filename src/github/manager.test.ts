import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveProjectConfig } from '../engine/configLoader'
import { computeRepoId } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { FakeGhTransport } from './ghTransport'
import { createGithubManagerIfNeeded, GithubPollerManager } from './manager'
import { getGithubStateDir } from './state'
import { createPrimaryRepoWithBareRemote } from './testing/gitFixtures'
import { GhTransportError } from './types'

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

function makeRegistry(): CliAgentRegistry {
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
      }
    ]),
    codex: new FakeProvider([]),
    opencode: new FakeProvider([]),
    fake: new FakeProvider([])
  })
}

describe('GithubPollerManager', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-manager-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('is completely inert when all projects have github disabled', () => {
    const projectId = computeRepoId(primary)
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeRegistry() })
    const transportFactory = vi.fn(() => new FakeGhTransport())

    const mgr = createGithubManagerIfNeeded({
      homeDir,
      getEngineForProject: () => ({ projectId, engine }),
      listProjects: () => [{ id: projectId, path: primary }],
      transportFactory,
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })

    expect(mgr).toBeNull()
    expect(transportFactory).not.toHaveBeenCalled()
    expect(fs.existsSync(getGithubStateDir(homeDir))).toBe(false)
  })

  it('supports live reconcile enable -> disable and standby pollerHosts while keeping submitTrigger active', async () => {
    const projectId = computeRepoId(primary)
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeRegistry() })

    saveProjectConfig(primary, {
      version: 1,
      github: {
        enabled: true,
        repo: 'acme/app',
        allowedActors: ['alice'],
        pollerHosts: ['other-box']
      }
    })

    const mgr = new GithubPollerManager({
      homeDir,
      getEngineForProject: () => ({ projectId, engine }),
      listProjects: () => [{ id: projectId, path: primary }],
      transportFactory: () => fake,
      hostname: 'my-laptop',
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })

    await mgr.reconcileProject(projectId)
    expect(mgr.getStatus(projectId).state).toBe('standby')
    // Zero poll calls in standby
    expect(fake.calls).toHaveLength(0)

    // submitTrigger works even in standby
    fake.addIssue('acme/app', { number: 1, title: 'Trigger test', author: 'alice' })
    const goodComment = fake.addComment('acme/app', {
      id: 50,
      issueNumber: 1,
      actor: 'alice',
      body: '/smartflows plan'
    })
    const outsiderComment = fake.addComment('acme/app', {
      id: 51,
      issueNumber: 1,
      actor: 'mallory',
      body: '/smartflows plan'
    })

    const outRes = await mgr.submitTrigger(projectId, {
      issueNumber: 1,
      commentId: outsiderComment.id
    })
    expect(outRes).toEqual({ httpStatus: 403, body: { rejected: 'actor' } })

    // No label events exist yet -> fallback returns 422 unattributable
    const unattrRes = await mgr.submitTrigger(projectId, { issueNumber: 1 })
    expect(unattrRes).toEqual({ httpStatus: 422, body: { rejected: 'unattributable' } })

    const okRes = await mgr.submitTrigger(projectId, {
      issueNumber: 1,
      commentId: goodComment.id
    })
    expect(okRes).toEqual({ httpStatus: 202, body: { queued: true, deduplicated: false } })

    const dupRes = await mgr.submitTrigger(projectId, {
      issueNumber: 1,
      commentId: goodComment.id
    })
    expect(dupRes.httpStatus).toBe(202)
    expect((dupRes.body as any).deduplicated).toBe(true)

    await mgr.waitForProjectIdle(projectId)

    // Live disable tears down runtime
    saveProjectConfig(primary, { version: 1, github: { enabled: false } })
    await mgr.reconcileProject(projectId)
    expect(mgr.getStatus(projectId).state).toBe('disabled')

    await mgr.stopAll()
  })

  it('deduplicates two hosts racing on one FakeGhTransport and alerts on duplicate owner/repo on one host', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const home1 = path.join(tmpDir, 'home1')
    const home2 = path.join(tmpDir, 'home2')

    const fix2 = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos2'))
    const p1 = computeRepoId(primary)
    const p2 = computeRepoId(fix2.primary)

    saveProjectConfig(primary, {
      version: 1,
      github: { enabled: true, repo: 'acme/app', allowedActors: ['alice'] }
    })
    saveProjectConfig(fix2.primary, {
      version: 1,
      github: { enabled: true, repo: 'acme/app', allowedActors: ['alice'] }
    })

    // 1. Duplicate owner/repo on ONE host produces duplicate-repo status + alert on second project
    const engA = new SmartFlowsEngine({ repoRoot: primary, homeDir: home1, registry: makeRegistry() })
    const engB = new SmartFlowsEngine({
      repoRoot: fix2.primary,
      homeDir: home1,
      registry: makeRegistry()
    })
    const singleHost = new GithubPollerManager({
      homeDir: home1,
      getEngineForProject: (id) =>
        id === p1 ? { projectId: p1, engine: engA } : { projectId: p2, engine: engB },
      listProjects: () => [
        { id: p1, path: primary },
        { id: p2, path: fix2.primary }
      ],
      transportFactory: () => fake,
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })
    await singleHost.reconcileAll()
    expect(singleHost.getStatus(p1).state).toBe('polling')
    expect(singleHost.getStatus(p2).state).toBe('duplicate-repo')
    expect(singleHost.getAutomationAlerts(p2).some((a) => a.id.includes('duplicate-repo'))).toBe(true)
    await singleHost.stopAll()

    // 2. Two separate hosts polling same FakeGhTransport: claim protocol yields exactly 1 ingestion
    const h1 = path.join(tmpDir, 'hostA')
    const h2 = path.join(tmpDir, 'hostB')
    const eng1 = new SmartFlowsEngine({ repoRoot: primary, homeDir: h1, registry: makeRegistry() })
    const eng2 = new SmartFlowsEngine({ repoRoot: fix2.primary, homeDir: h2, registry: makeRegistry() })

    const mgr1 = new GithubPollerManager({
      homeDir: h1,
      getEngineForProject: () => ({ projectId: p1, engine: eng1 }),
      listProjects: () => [{ id: p1, path: primary }],
      transportFactory: () => fake,
      hostname: 'host-a',
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })
    const mgr2 = new GithubPollerManager({
      homeDir: h2,
      getEngineForProject: () => ({ projectId: p2, engine: eng2 }),
      listProjects: () => [{ id: p2, path: fix2.primary }],
      transportFactory: () => fake,
      hostname: 'host-b',
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })

    // Seed both via standby or quick reconcile
    await mgr1.reconcileAll()
    await mgr2.reconcileAll()
    await mgr1.tickProjectNow(p1)
    await mgr2.tickProjectNow(p2)

    fake.addIssue('acme/app', { number: 20, title: 'Race issue', author: 'alice' })
    fake.addLabelEvent('acme/app', { id: 888, issueNumber: 20, label: 'smartflows:plan', actor: 'alice' })

    // Both hosts poll and race to ingest
    await Promise.all([mgr1.tickProjectNow(p1), mgr2.tickProjectNow(p2)])
    await Promise.all([mgr1.waitForProjectIdle(p1), mgr2.waitForProjectIdle(p2)])

    const totalTasks = eng1.listTaskSlugs().length + eng2.listTaskSlugs().length
    expect(totalTasks).toBe(1)
    // Loser deleted its claim comment -> only winner's claim remains on issue 20
    const remainingClaims = fake
      .getComments('acme/app', 20)
      .filter((c) => c.body.includes('smartflows:claim'))
    expect(remainingClaims).toHaveLength(1)

    await Promise.all([mgr1.stopAll(), mgr2.stopAll()])
  })

  it('stopAll() aborts mid-tick within 1s and leaves state file valid JSON', async () => {
    const projectId = computeRepoId(primary)
    saveProjectConfig(primary, {
      version: 1,
      github: { enabled: true, repo: 'acme/app', allowedActors: ['alice'] }
    })
    const engine = new SmartFlowsEngine({ repoRoot: primary, homeDir, registry: makeRegistry() })
    const slowTransport = {
      api: (_req: any, signal?: AbortSignal) =>
        new Promise<any>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new GhTransportError('aborted', 'aborted'))
          })
        }),
      authStatus: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
    }

    const mgr = new GithubPollerManager({
      homeDir,
      getEngineForProject: () => ({ projectId, engine }),
      listProjects: () => [{ id: projectId, path: primary }],
      transportFactory: () => slowTransport,
      workbenchDefaultBaseUrl: () => 'http://127.0.0.1:4317'
    })
    await mgr.reconcileAll()
    await new Promise((r) => setTimeout(r, 20))

    const t0 = Date.now()
    await mgr.stopAll()
    expect(Date.now() - t0).toBeLessThan(1000)

    const store = mgr.getProjectStoreForTest(projectId)
    expect(store).toBeDefined()
    expect(store!.read().version).toBe(1)
  })
})
