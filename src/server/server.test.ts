import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runGlobalInstall } from '../cli/installer'
import { createSmartFlowsApp, startSmartFlowsServer } from './app'

describe('smartflows serve Security (DNS Rebinding, CSRF, HttpOnly Cookie Auth) & REST API', () => {
  let tmpDir: string
  let repoRoot: string
  let homeDir: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-server-test-'))
    repoRoot = path.join(tmpDir, 'repo')
    homeDir = path.join(tmpDir, 'home')
    fs.mkdirSync(repoRoot, { recursive: true })
    execFileSync('git', ['init'], { cwd: repoRoot, stdio: 'ignore' })
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it(' enforces 0600 server.token, blocks DNS-rebinding Host headers, blocks cross-origin CSRF, and authenticates via HttpOnly SameSite=Strict cookie', async () => {
    const registry = new CliAgentRegistry({
      fake: new FakeProvider([]),
      'claude-code': new FakeProvider([]),
      antigravity: new FakeProvider([]),
      codex: new FakeProvider([]),
      opencode: new FakeProvider([])
    })

    const { app, bootstrapToken } = createSmartFlowsApp({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 4317,
      homeDir,
      registry
    })

    // 1. Verify ~/.smartflows/server.token is mode 0600
    const tokenMode = fs.statSync(path.join(homeDir, 'server.token')).mode & 0o777
    expect(tokenMode).toBe(0o600)

    // 2. Reject DNS-rebinding Host header even on /api/health
    const dnsRebindRes = await app.request('http://evil.rebind.attacker.com:4317/api/health', {
      headers: { Host: 'evil.rebind.attacker.com:4317' }
    })
    expect(dnsRebindRes.status).toBe(403)

    // 3. Reject cross-origin POST (Browser CSRF protection)
    const csrfRes = await app.request('http://127.0.0.1:4317/api/session', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Origin: 'https://malicious.example.com',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ token: bootstrapToken })
    })
    expect(csrfRes.status).toBe(403)

    // 4. Reject unauthenticated /api/tasks
    const unauthRes = await app.request('http://127.0.0.1:4317/api/tasks', {
      headers: { Host: '127.0.0.1:4317' }
    })
    expect(unauthRes.status).toBe(401)

    // 5. Exchange token at POST /api/session -> receive HttpOnly; SameSite=Strict cookie
    const loginRes = await app.request('http://127.0.0.1:4317/api/session', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Origin: 'http://127.0.0.1:4317',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ token: bootstrapToken })
    })
    expect(loginRes.status).toBe(200)
    const setCookieHeader = loginRes.headers.get('set-cookie') ?? ''
    expect(setCookieHeader).toContain('sf_session=')
    expect(setCookieHeader).toContain('HttpOnly')
    expect(setCookieHeader).toContain('SameSite=Strict')

    const cookiePair = setCookieHeader.split(';')[0]!

    // 6. Create task & read Workbench payload using ONLY the session cookie
    const createRes = await app.request('http://127.0.0.1:4317/api/tasks', {
      method: 'POST',
      headers: {
        Host: '127.0.0.1:4317',
        Origin: 'http://127.0.0.1:4317',
        Cookie: cookiePair,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        slug: '01-ui-task',
        preset: 'plan-standard',
        briefContent: '# UI Created Brief\n'
      })
    })
    expect(createRes.status).toBe(200)

    const detailRes = await app.request('http://127.0.0.1:4317/api/tasks/01-ui-task', {
      headers: {
        Host: '127.0.0.1:4317',
        Cookie: cookiePair
      }
    })
    expect(detailRes.status).toBe(200)
    const detailJson = (await detailRes.json()) as any
    expect(detailJson.ok).toBe(true)
    expect(detailJson.documents.briefMarkdown).toContain('# UI Created Brief')

    // 7. Doctor endpoint returns live status
    const docRes = await app.request('http://127.0.0.1:4317/api/doctor?usage=false', {
      headers: {
        Host: '127.0.0.1:4317',
        Cookie: cookiePair
      }
    })
    expect(docRes.status).toBe(200)
    const docJson = (await docRes.json()) as any
    expect(docJson.report.overallHealthy).toBe(true)
  })

  it('installs global agent skills and initializes project config via runGlobalInstall', () => {
    const fakeUserHome = path.join(tmpDir, 'fake-user-home')
    fs.mkdirSync(fakeUserHome, { recursive: true })

    const res = runGlobalInstall({
      userHomeDir: fakeUserHome,
      smartFlowsHomeDir: homeDir,
      linkLocalBin: false,
      initRepoRoot: repoRoot,
      preset: 'plan-deep',
      leanPr: true
    })

    expect(res.installedSkillPaths).toHaveLength(2)
    for (const sp of res.installedSkillPaths) {
      expect(fs.existsSync(sp)).toBe(true)
      expect(fs.readFileSync(sp, 'utf-8')).toContain('name: smartflows')
    }
    expect(fs.existsSync(path.join(repoRoot, 'smartflows.json'))).toBe(true)
    const cfg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'smartflows.json'), 'utf-8'))
    expect(cfg.preset).toBe('plan-deep')
    expect(cfg.git.ignoreIntermediateArtifacts).toBe(true)
  })

  it('shuts down immediately even with active /api/events SSE streams open', async () => {
    const handle = await startSmartFlowsServer({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 0,
      homeDir
    })

    const sseRes = await fetch(`http://127.0.0.1:${handle.port}/api/events`, {
      headers: { 'X-SmartFlows-Token': handle.bootstrapToken }
    })
    expect(sseRes.status).toBe(200)
    const reader = sseRes.body!.getReader()
    const firstChunk = await reader.read()
    expect(new TextDecoder().decode(firstChunk.value)).toContain('event: connected')

    const started = Date.now()
    await handle.close()
    const elapsedMs = Date.now() - started
    expect(elapsedMs).toBeLessThan(500)
    await reader.cancel().catch(() => {})
  })
})
