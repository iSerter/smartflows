import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildId } from '../buildInfo'
import { resolveEffectiveConfig } from '../schemas/presets'
import {
  delegateActionToServer,
  delegateSetWorkflowToServer,
  delegateWorkflowPreviewToServer,
  OUTDATED_SERVER_MESSAGE,
  postToServer,
  probeLocalServer
} from './serverClient'

describe('serverClient postToServer and delegateActionToServer', () => {
  let tmpHome: string
  let server: http.Server | null = null
  let port = 0
  let lastAuthHeader = ''
  let nextStatus = 202
  let nextBody: unknown = { queued: true, deduplicated: false }
  let health: Record<string, unknown> = {}
  let requests: string[] = []

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-client-test-'))
    fs.writeFileSync(path.join(tmpHome, 'server.token'), 'test-secret-token-1234567890abcdef\n', {
      mode: 0o600
    })

    health = { ok: true, service: 'smartflows', buildId }
    requests = []
    server = http.createServer((req, res) => {
      if (req.url !== '/api/health') requests.push(req.url ?? '')
      lastAuthHeader = String(req.headers['authorization'] ?? '')
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(health))
        return
      }
      if (req.url === '/api/projects') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true }))
        return
      }
      res.writeHead(nextStatus, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(nextBody))
    })

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => {
        port = (server!.address() as any).port
        resolve()
      })
    })
  })

  afterEach(async () => {
    delete process.env.SMARTFLOWS_SERVER_URL
    if (server) {
      await new Promise<void>((resolve) => server!.close(() => resolve()))
      server = null
    }
    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it('returns ok on 202 and sends Authorization: Bearer', async () => {
    nextStatus = 202
    nextBody = { queued: true, deduplicated: false }
    const res = await postToServer({
      path: '/api/github/trigger',
      body: { issueNumber: 12 },
      serverUrl: `http://127.0.0.1:${port}`,
      homeDir: tmpHome
    })
    expect(res).toEqual({ kind: 'ok', status: 202, json: { queued: true, deduplicated: false } })
    expect(lastAuthHeader).toBe('Bearer test-secret-token-1234567890abcdef')
  })

  it('returns http-error on 403 with parsed body', async () => {
    nextStatus = 403
    nextBody = { rejected: 'actor' }
    const res = await postToServer({
      path: '/api/github/trigger',
      body: { issueNumber: 12 },
      serverUrl: `http://127.0.0.1:${port}`,
      homeDir: tmpHome
    })
    expect(res).toEqual({ kind: 'http-error', status: 403, json: { rejected: 'actor' } })
  })

  it('returns offline on a closed port and no-token when token file is missing', async () => {
    const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-notoken-'))
    try {
      const noTok = await postToServer({
        path: '/api/github/trigger',
        body: { issueNumber: 1 },
        serverUrl: `http://127.0.0.1:${port}`,
        homeDir: emptyHome
      })
      expect(noTok).toEqual({ kind: 'no-token' })
    } finally {
      fs.rmSync(emptyHome, { recursive: true, force: true })
    }

    const closedRes = await postToServer({
      path: '/api/github/trigger',
      body: { issueNumber: 1 },
      serverUrl: 'http://127.0.0.1:1',
      timeoutMs: 1000,
      homeDir: tmpHome
    })
    expect(closedRes.kind).toBe('offline')
  })

  it('returns the error code of a refused connection', async () => {
    const closed = http.createServer()
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve))
    const closedPort = (closed.address() as any).port
    await new Promise<void>((resolve) => closed.close(() => resolve()))

    const res = await postToServer({
      path: '/api/github/trigger',
      body: {},
      serverUrl: `http://127.0.0.1:${closedPort}`,
      homeDir: tmpHome
    })
    expect(res).toMatchObject({ kind: 'offline', code: 'ECONNREFUSED' })
  })

  it('honors SMARTFLOWS_SERVER_URL env precedence', async () => {
    process.env.SMARTFLOWS_SERVER_URL = `http://127.0.0.1:${port}`
    nextStatus = 202
    nextBody = { queued: true, deduplicated: true }
    const res = await postToServer({
      path: '/api/github/trigger',
      body: { issueNumber: 5 },
      homeDir: tmpHome
    })
    expect(res.kind).toBe('ok')
  })

  it('preserves delegateActionToServer behavior for success and server errors', async () => {
    const cfg = resolveEffectiveConfig({
      version: 1,
      server: { host: '127.0.0.1', port }
    })

    nextStatus = 200
    nextBody = { ok: true, result: { badge: 'WORKBENCH_READY' } }
    const okRes = await delegateActionToServer({
      config: cfg,
      repoRoot: '/tmp/repo',
      slug: '01-task',
      action: 'plan',
      payload: {},
      homeDir: tmpHome
    })
    expect(okRes).toEqual({ delegated: true, data: { badge: 'WORKBENCH_READY' } })

    nextStatus = 400
    nextBody = { ok: false, error: 'conflict in flight' }
    await expect(
      delegateActionToServer({
        config: cfg,
        repoRoot: '/tmp/repo',
        slug: '01-task',
        action: 'plan',
        payload: {},
        homeDir: tmpHome
      })
    ).rejects.toThrow('conflict in flight')
  })

  const config = () => resolveEffectiveConfig({ version: 1, server: { host: '127.0.0.1', port } })
  const target = () => ({ config: config(), repoRoot: '/tmp/repo', slug: '01-task', homeDir: tmpHome })
  const act = (action: string) => delegateActionToServer({ ...target(), action, payload: {} })

  describe.each([
    ['a different', { ok: true, service: 'smartflows', buildId: 'other' }],
    ['no', { ok: true, service: 'smartflows' }]
  ])('a server with %s build ID', (_name, answer) => {
    beforeEach(() => {
      health = answer
      nextStatus = 200
      nextBody = { ok: true, result: {} }
    })

    it('is refused every action that starts or changes work', async () => {
      expect(await probeLocalServer(config())).toBe('outdated')
      for (const action of ['plan', 'approve', 'implement', 'complete', 'reopen', 'allow-local']) {
        await expect(act(action)).rejects.toThrow(OUTDATED_SERVER_MESSAGE)
      }
      await expect(
        delegateWorkflowPreviewToServer({ ...target(), workflow: null })
      ).rejects.toThrow(OUTDATED_SERVER_MESSAGE)
      await expect(
        delegateSetWorkflowToServer({ ...target(), workflow: null, token: 't' })
      ).rejects.toThrow(OUTDATED_SERVER_MESSAGE)
      expect(requests).toEqual([])
    })

    it('leaves stop to the caller', async () => {
      expect(await act('stop-implementation')).toEqual({ delegated: false })
      expect(requests).toEqual([])
    })

    it('still gets cancel, with a warning, and a failure says to restart it', async () => {
      const warn = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect(await act('cancel')).toEqual({ delegated: true, data: {} })
        expect(requests).toContain('/api/tasks/01-task/actions/cancel')
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('from another build'))
        nextStatus = 400
        nextBody = { ok: false, error: 'bad request' }
        await expect(act('cancel')).rejects.toThrow(/bad request.*Restart it/)
      } finally {
        warn.mockRestore()
      }
    })
  })

  it('reaches a matching server with stop, cancel and the workflow helpers', async () => {
    expect(await probeLocalServer(config())).toBe('current')
    nextStatus = 200
    nextBody = { ok: true, result: {}, preview: {}, state: {} }
    expect((await act('stop-implementation')).delegated).toBe(true)
    expect((await act('cancel')).delegated).toBe(true)
    expect((await delegateWorkflowPreviewToServer({ ...target(), workflow: null })).delegated).toBe(true)
    expect((await delegateSetWorkflowToServer({ ...target(), workflow: null, token: 't' })).delegated).toBe(true)
  })
})
