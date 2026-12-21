import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveEffectiveConfig } from '../schemas/presets'
import { delegateActionToServer, postToServer } from './serverClient'

describe('serverClient postToServer and delegateActionToServer', () => {
  let tmpHome: string
  let server: http.Server | null = null
  let port = 0
  let lastAuthHeader = ''
  let nextStatus = 202
  let nextBody: unknown = { queued: true, deduplicated: false }

  beforeEach(async () => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-client-test-'))
    fs.writeFileSync(path.join(tmpHome, 'server.token'), 'test-secret-token-1234567890abcdef\n', {
      mode: 0o600
    })

    server = http.createServer((req, res) => {
      lastAuthHeader = String(req.headers['authorization'] ?? '')
      if (req.url === '/api/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, service: 'smartflows' }))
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
})
