import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { FakeGhTransport } from './ghTransport'
import { ProjectPoller } from './poller'
import { GithubStateStore } from './state'
import { GhTransportError } from './types'

describe('ProjectPoller', () => {
  let tmpHome: string
  const coords = { owner: 'acme', name: 'app', fullName: 'acme/app' }

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-poller-'))
  })

  afterEach(() => {
    fs.rmSync(tmpHome, { recursive: true, force: true })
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

  it('seeds on cold start without ingesting history, then gets 304 on idle poll with byte-identical URLs and zero state writes', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    fake.addIssue('acme/app', { number: 1, title: 'Historical' })
    fake.addLabelEvent('acme/app', { id: 50, issueNumber: 1, label: 'smartflows:plan', actor: 'alice' })

    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-1',
      repo: 'acme/app'
    })
    const onQueued = vi.fn()
    const poller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig(),
      onQueued,
      onAlert: () => {}
    })

    // Poll 1: cold start seeds cursor=50, ingests nothing
    await poller.tickOnce()
    expect(onQueued).not.toHaveBeenCalled()
    expect(store.read().issues).toEqual({})
    expect(store.read().endpoints.issueEvents.lastId).toBe(50)

    const updateSpy = vi.spyOn(store, 'update')
    const callsBefore = fake.calls.length

    // Poll 2: idle -> 304, zero state writes, identical URLs
    await poller.tickOnce()
    expect(updateSpy).not.toHaveBeenCalled()

    const poll1EventPath = fake.calls.find((c) => c.path.includes('/issues/events'))?.path
    const poll2EventCall = fake.calls
      .slice(callsBefore)
      .find((c) => c.path.includes('/issues/events'))
    expect(poll2EventCall?.path).toBe(poll1EventPath)
    expect(poll2EventCall?.etag).toBeTruthy()
  })

  it('queues allowlisted triggers and silently records outsider triggers with zero GitHub writes', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-2',
      repo: 'acme/app'
    })
    const onQueued = vi.fn()
    const poller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig(),
      onQueued,
      onAlert: () => {}
    })

    await poller.tickOnce() // seed

    fake.addIssue('acme/app', { number: 10, title: 'Valid' })
    fake.addIssue('acme/app', { number: 11, title: 'Outsider' })
    fake.addLabelEvent('acme/app', { id: 101, issueNumber: 10, label: 'smartflows:plan', actor: 'alice' })
    fake.addLabelEvent('acme/app', { id: 102, issueNumber: 11, label: 'smartflows:plan', actor: 'mallory' })

    await poller.tickOnce()
    expect(onQueued).toHaveBeenCalledTimes(1)
    const state = store.read()
    expect(state.issues['10']?.stage).toBe('queued')
    expect(state.issues['11']).toBeUndefined()
    expect(state.processedTriggers['label:102']?.outcome).toBe('rejected-actor')
    // Zero POST/PATCH/DELETE calls
    expect(fake.calls.some((c) => c.method !== 'GET')).toBe(false)
  })

  it('paginates across 3 pages back to cursor and alerts on >10-page poll gap', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-3',
      repo: 'acme/app'
    })
    const alerts: DoctorAlert[] = []
    const poller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: (a) => alerts.push(a)
    })

    fake.addIssue('acme/app', { number: 1, title: 'Seed' })
    fake.addLabelEvent('acme/app', { id: 10, issueNumber: 1, label: 'other', actor: 'alice' })
    await poller.tickOnce() // seed at 10

    // Add 250 events (3 pages of 100), with the triggering label on oldest new event #11
    fake.addIssue('acme/app', { number: 2, title: 'Deep' })
    fake.addLabelEvent('acme/app', { id: 11, issueNumber: 2, label: 'smartflows:plan', actor: 'alice' })
    for (let i = 12; i <= 260; i++) {
      fake.addLabelEvent('acme/app', { id: i, issueNumber: 1, label: 'other', actor: 'alice' })
    }

    await poller.tickOnce()
    expect(store.read().issues['2']?.stage).toBe('queued')
    expect(alerts.some((a) => a.id.includes('poll-gap'))).toBe(false)

    // Now add 1050 events (>10 pages) to trigger poll-gap alert
    for (let i = 261; i <= 1310; i++) {
      fake.addLabelEvent('acme/app', { id: i, issueNumber: 1, label: 'other', actor: 'alice' })
    }
    await poller.tickOnce()
    expect(alerts.some((a) => a.id.includes('poll-gap') && a.severity === 'warning')).toBe(true)
  })

  it('is lossless across a simulated crash before atomic commit', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-4',
      repo: 'acme/app'
    })

    const poller1 = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: () => {}
    })
    await poller1.tickOnce() // seed

    fake.addIssue('acme/app', { number: 5, title: 'Crash test' })
    fake.addLabelEvent('acme/app', { id: 500, issueNumber: 5, label: 'smartflows:plan', actor: 'alice' })

    const crashingPoller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: () => {},
      beforeCommit: () => {
        throw new Error('simulated crash before commit')
      }
    })
    await crashingPoller.tickOnce()
    // Cursor and issues unchanged after crash
    expect(store.read().issues['5']).toBeUndefined()
    expect(store.read().endpoints.issueEvents.lastId).toBe(0)

    // Restarted poller re-fetches and ingests exactly once
    const restarted = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: () => {}
    })
    await restarted.tickOnce()
    expect(store.read().issues['5']?.stage).toBe('queued')
    expect(store.read().endpoints.issueEvents.lastId).toBe(500)
  })

  it('backs off on 429 retry-after preserving ETag and on parse errors without treating them as 304', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-5',
      repo: 'acme/app'
    })
    let now = Date.parse('2026-12-21T12:00:00.000Z')
    const poller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: fake,
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: () => {},
      clock: () => now
    })

    await poller.tickOnce()
    const savedEtag = store.read().endpoints.issueEvents.etag
    expect(savedEtag).toBeTruthy()

    fake.failNext(429, { 'retry-after': '120', 'x-ratelimit-remaining': '0' })
    const delayMs = await poller.tickOnce()
    expect(delayMs).toBeGreaterThanOrEqual(120_000)
    expect(poller.status().state).toBe('backoff')
    expect(store.read().endpoints.issueEvents.etag).toBe(savedEtag)

    // Unparseable transport error causes backoff and never behaves like 304
    const brokenPoller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: {
        api: async () => {
          throw new GhTransportError('parse', 'corrupt stdout')
        },
        authStatus: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
      },
      store,
      getConfig: () => makeConfig({ triggers: { label: 'smartflows:plan', slashCommand: null } }),
      onQueued: () => {},
      onAlert: () => {},
      clock: () => now
    })
    const errDelay = await brokenPoller.tickOnce()
    expect(errDelay).toBeGreaterThanOrEqual(30_000)
    expect(brokenPoller.status().state).toBe('backoff')
  })

  it('aborts an in-flight tick cleanly on stop()', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-6',
      repo: 'acme/app'
    })
    let sawAbort = false
    const slowTransport = {
      api: (_req: any, signal?: AbortSignal) =>
        new Promise<any>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            sawAbort = true
            reject(new GhTransportError('aborted', 'aborted'))
          })
        }),
      authStatus: async () => ({ installed: true, ok: true, account: 'alice', detail: 'ok' })
    }
    const poller = new ProjectPoller({
      projectId: 'p1',
      coords,
      transport: slowTransport,
      store,
      getConfig: () => makeConfig(),
      onQueued: () => {},
      onAlert: () => {}
    })

    poller.start()
    await new Promise((r) => setTimeout(r, 20))
    const t0 = Date.now()
    await poller.stop()
    expect(Date.now() - t0).toBeLessThan(1000)
    expect(sawAbort).toBe(true)
  })
})
