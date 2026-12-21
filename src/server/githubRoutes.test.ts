import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ensureTaskWorktree } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import { FakeGhTransport } from '../github/ghTransport'
import { createGithubManagerIfNeeded } from '../github/manager'
import { getGithubStateDir } from '../github/state'
import { createPrimaryRepoWithBareRemote } from '../github/testing/gitFixtures'
import { GhTransportError } from '../github/types'
import { createSmartFlowsApp, startSmartFlowsServer } from './app'

function makeFakeRegistry(): CliAgentRegistry {
  return new CliAgentRegistry({
    'claude-code': new FakeProvider([]),
    antigravity: new FakeProvider([]),
    codex: new FakeProvider([]),
    opencode: new FakeProvider([]),
    fake: new FakeProvider([])
  })
}

describe('Server GitHub & Alerts routes', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-gh-routes-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('is completely inert by default: no manager factory call, no dirs, no transport calls', async () => {
    const managerFactorySpy = vi.fn(createGithubManagerIfNeeded)
    const transportFactorySpy = vi.fn(() => new FakeGhTransport())

    const { app, bootstrapToken, shutdown } = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makeFakeRegistry(),
      githubManagerFactory: managerFactorySpy,
      githubTransportFactory: transportFactorySpy
    })

    expect(managerFactorySpy).not.toHaveBeenCalled()
    expect(transportFactorySpy).not.toHaveBeenCalled()
    expect(fs.existsSync(getGithubStateDir(homeDir))).toBe(false)
    expect(fs.existsSync(path.join(homeDir, 'worktrees'))).toBe(false)

    const statusRes = await app.request('http://127.0.0.1:4317/api/github/status', {
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`
      }
    })
    expect(statusRes.status).toBe(200)
    expect((await statusRes.json() as any).state).toBe('disabled')

    await shutdown()
  })

  it('validates PUT /api/config with 400 issues and reconciles live on valid enable', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    const managerFactorySpy = vi.fn(createGithubManagerIfNeeded)

    const { app, bootstrapToken, shutdown } = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makeFakeRegistry(),
      githubManagerFactory: managerFactorySpy,
      githubTransportFactory: () => fake,
      hostname: 'devbox'
    })

    // Invalid: enabled with empty allowedActors -> 400 with path
    const badRes = await app.request('http://127.0.0.1:4317/api/config', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:4317',
        'X-SmartFlows-Token': bootstrapToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        config: {
          version: 1,
          github: { enabled: true, repo: 'acme/app', allowedActors: [] }
        }
      })
    })
    expect(badRes.status).toBe(400)
    const badBody = (await badRes.json()) as any
    expect(badBody.issues[0]?.path).toBe('github.allowedActors')
    expect(managerFactorySpy).not.toHaveBeenCalled()

    // Valid enable -> constructs manager lazily and enters standby/polling
    const okRes = await app.request('http://127.0.0.1:4317/api/config', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:4317',
        'X-SmartFlows-Token': bootstrapToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        config: {
          version: 1,
          github: {
            enabled: true,
            repo: 'acme/app',
            allowedActors: ['alice'],
            pollerHosts: ['other-box']
          }
        }
      })
    })
    expect(okRes.status).toBe(200)
    expect(managerFactorySpy).toHaveBeenCalledTimes(1)

    const statusRes = await app.request('http://127.0.0.1:4317/api/github/status', {
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`
      }
    })
    expect(statusRes.status).toBe(200)
    expect((await statusRes.json() as any).state).toBe('standby')

    await shutdown()
  })

  it('caches /api/alerts within TTL and bypasses cache on refresh=1', async () => {
    const registry = makeFakeRegistry()
    const detectSpy = vi.spyOn(registry, 'detectAll')
    const now = Date.parse('2026-12-21T12:00:00.000Z')

    const { app, bootstrapToken, shutdown } = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry,
      clock: () => now,
      headlessProbe: async () => ({
        platform: 'darwin',
        isHeadless: false,
        hasDbusSession: false,
        underSystemd: false
      })
    })

    const r1 = await app.request('http://127.0.0.1:4317/api/alerts', {
      headers: { Host: '127.0.0.1:4317', Authorization: `Bearer ${bootstrapToken}` }
    })
    expect(r1.status).toBe(200)
    expect((await r1.json() as any).cached).toBe(false)
    expect(detectSpy).toHaveBeenCalledTimes(1)

    const r2 = await app.request('http://127.0.0.1:4317/api/alerts', {
      headers: { Host: '127.0.0.1:4317', Authorization: `Bearer ${bootstrapToken}` }
    })
    expect(r2.status).toBe(200)
    expect((await r2.json() as any).cached).toBe(true)
    expect(detectSpy).toHaveBeenCalledTimes(1)

    const r3 = await app.request('http://127.0.0.1:4317/api/alerts?refresh=1', {
      headers: { Host: '127.0.0.1:4317', Authorization: `Bearer ${bootstrapToken}` }
    })
    expect(r3.status).toBe(200)
    expect((await r3.json() as any).cached).toBe(false)
    expect(detectSpy).toHaveBeenCalledTimes(2)

    await shutdown()
  })

  it('enforces /api/github/trigger strict schema, auth, host guard, allowlist, and dirty worktree 409', async () => {
    const fake = new FakeGhTransport({ login: 'alice', defaultBranch: 'main' })
    fake.addIssue('acme/app', { number: 30, title: 'Trigger route test', author: 'alice' })
    const goodComment = fake.addComment('acme/app', {
      id: 301,
      issueNumber: 30,
      actor: 'alice',
      body: '/smartflows plan'
    })
    const badComment = fake.addComment('acme/app', {
      id: 302,
      issueNumber: 30,
      actor: 'mallory',
      body: '/smartflows plan'
    })

    const { app, bootstrapToken, shutdown } = createSmartFlowsApp({
      defaultRepoRoot: primary,
      homeDir,
      registry: makeFakeRegistry(),
      githubTransportFactory: () => fake,
      hostname: 'devbox'
    })

    // Enable via PUT /api/config (in standby so poller doesn't auto-run)
    await app.request('http://127.0.0.1:4317/api/config', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        config: {
          version: 1,
          github: {
            enabled: true,
            repo: 'acme/app',
            allowedActors: ['alice'],
            pollerHosts: ['other-box']
          }
        }
      })
    })

    // Unauthenticated -> 401
    const unauth = await app.request('http://127.0.0.1:4317/api/github/trigger', {
      method: 'POST',
      headers: { Host: '127.0.0.1:4317', 'Content-Type': 'application/json' },
      body: JSON.stringify({ issueNumber: 30 })
    })
    expect(unauth.status).toBe(401)

    // Unknown Host -> 403
    const badHost = await app.request('http://evil.example/api/github/trigger', {
      method: 'POST',
      headers: {
        Host: 'evil.example',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ issueNumber: 30 })
    })
    expect(badHost.status).toBe(403)

    // Unknown `actor` key in body -> 400 (.strict())
    const spoofActor = await app.request('http://127.0.0.1:4317/api/github/trigger', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ issueNumber: 30, actor: 'alice' })
    })
    expect(spoofActor.status).toBe(400)

    // Outsider comment -> 403
    const outsider = await app.request('http://127.0.0.1:4317/api/github/trigger', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ issueNumber: 30, commentId: badComment.id, repoRoot: primary })
    })
    expect(outsider.status).toBe(403)

    // No attribution -> 422
    const unattr = await app.request('http://127.0.0.1:4317/api/github/trigger', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ issueNumber: 30, repoRoot: primary })
    })
    expect(unattr.status).toBe(422)

    // Allowlisted comment -> 202
    const ok = await app.request('http://127.0.0.1:4317/api/github/trigger', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ issueNumber: 30, commentId: goodComment.id, repoRoot: primary })
    })
    expect(ok.status).toBe(202)

    // Dirty worktree DELETE -> 409
    const wt = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: computeRepoId(primary),
      slug: 'gh-99-dirty',
      branch: 'smartflows/gh-99-dirty',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 99
    })
    fs.writeFileSync(path.join(wt.worktreeDir, 'untracked.tmp'), 'dirty')

    const delDirty = await app.request('http://127.0.0.1:4317/api/github/tasks/gh-99-dirty', {
      method: 'DELETE',
      headers: {
        Host: '127.0.0.1:4317',
        Authorization: `Bearer ${bootstrapToken}`
      }
    })
    expect(delDirty.status).toBe(409)

    await shutdown()
  })

  it('closes listening server mid-tick in under 1s', async () => {
    fs.writeFileSync(
      path.join(primary, 'smartflows.json'),
      JSON.stringify({
        version: 1,
        github: { enabled: true, repo: 'acme/app', allowedActors: ['alice'] }
      })
    )
    const slowTransport = {
      api: (_req: any, signal?: AbortSignal) =>
        new Promise<any>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new GhTransportError('aborted', 'aborted'))
          })
        }),
      authStatus: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
    }

    const handle = await startSmartFlowsServer({
      defaultRepoRoot: primary,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      registry: makeFakeRegistry(),
      githubTransportFactory: () => slowTransport
    })
    await new Promise((r) => setTimeout(r, 30))

    const t0 = Date.now()
    await handle.close()
    expect(Date.now() - t0).toBeLessThan(1000)
  })
})
