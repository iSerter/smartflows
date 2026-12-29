import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildId, version } from '../buildInfo'
import { runGlobalInstall, runProjectInit } from '../cli/installer'
import { createSmartFlowsApp, startSmartFlowsServer } from './app'
import { ProjectsRegistry } from './projectsRegistry'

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

  it('enforces atomic brief CAS, preview options, non-default error attribution, clarify error broadcast, and default-repo delete guard', async () => {
    const secondRepo = path.join(tmpDir, 'repo-second')
    fs.mkdirSync(secondRepo, { recursive: true })
    execFileSync('git', ['init'], { cwd: secondRepo, stdio: 'ignore' })

    const registry = new CliAgentRegistry({
      fake: new FakeProvider([]),
      'claude-code': new FakeProvider([]),
      antigravity: new FakeProvider([]),
      codex: new FakeProvider([]),
      opencode: new FakeProvider([])
    })

    const handle = await startSmartFlowsServer({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      registry
    })

    try {
      const base = `http://127.0.0.1:${handle.port}`
      const authHeaders = {
        'X-SmartFlows-Token': handle.bootstrapToken,
        'Content-Type': 'application/json'
      }

      // Register second repo
      const projListRes = await fetch(`${base}/api/projects`, { headers: authHeaders })
      const projList = (await projListRes.json()) as any
      const defaultProjectId: string = projList.defaultProjectId

      const regRes = await fetch(`${base}/api/projects`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ path: secondRepo, name: 'Second Repo' })
      })
      const regJson = (await regRes.json()) as any
      expect(regRes.status).toBe(200)
      const secondProjectId: string = regJson.project.id

      // Refuses deleting startup default repo with 409
      const delDefaultRes = await fetch(`${base}/api/projects/${defaultProjectId}`, {
        method: 'DELETE',
        headers: authHeaders
      })
      expect(delDefaultRes.status).toBe(409)

      // Create task in default repo and test brief CAS
      const createRes = await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          slug: '02-cas-brief',
          briefContent: '# Initial Brief\n'
        })
      })
      expect(createRes.status).toBe(200)
      const created = (await createRes.json()) as any
      const initialSha: string = created.state.currentBriefSha256
      expect(initialSha).toBeTruthy()

      // Stale expectedSha256 -> 409 CAS_CONFLICT with currentSha256
      const stalePut = await fetch(`${base}/api/tasks/02-cas-brief/brief`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          content: '# Stale Attempt\n',
          expectedSha256: 'deadbeef0000'
        })
      })
      expect(stalePut.status).toBe(409)
      const staleJson = (await stalePut.json()) as any
      expect(staleJson.code).toBe('CAS_CONFLICT')
      expect(staleJson.currentSha256).toBe(initialSha)

      // Two concurrent PUTs with same base: exactly one succeeds, one 409
      const [c1, c2] = await Promise.all([
        fetch(`${base}/api/tasks/02-cas-brief/brief`, {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify({
            projectId: defaultProjectId,
            content: '# Winner A\n',
            expectedSha256: initialSha
          })
        }),
        fetch(`${base}/api/tasks/02-cas-brief/brief`, {
          method: 'PUT',
          headers: authHeaders,
          body: JSON.stringify({
            projectId: defaultProjectId,
            content: '# Winner B\n',
            expectedSha256: initialSha
          })
        })
      ])
      const statuses = [c1.status, c2.status].sort()
      expect(statuses).toEqual([200, 409])

      // Omitted expectedSha256 remains backwards compatible -> 200
      const compatPut = await fetch(`${base}/api/tasks/02-cas-brief/brief`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          content: '# Backwards Compat\n'
        })
      })
      expect(compatPut.status).toBe(200)

      // Preview route: _new sentinel, preset override, skipInitialSynthesis
      const prevStdRes = await fetch(`${base}/api/tasks/_new/preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          action: 'plan',
          preset: 'plan-standard'
        })
      })
      expect(prevStdRes.status).toBe(200)
      const prevStd = ((await prevStdRes.json()) as any).preview

      const prevDeepRes = await fetch(`${base}/api/tasks/_new/preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          action: 'plan',
          preset: 'plan-deep'
        })
      })
      expect(prevDeepRes.status).toBe(200)
      const prevDeep = ((await prevDeepRes.json()) as any).preview
      expect(prevDeep.totalPlannedRuns).toBeGreaterThan(prevStd.totalPlannedRuns)

      const prevMasterFullRes = await fetch(`${base}/api/tasks/02-cas-brief/preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ projectId: defaultProjectId, action: 'master' })
      })
      const prevMasterFull = ((await prevMasterFullRes.json()) as any).preview

      const prevMasterSkipRes = await fetch(`${base}/api/tasks/02-cas-brief/preview`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: defaultProjectId,
          action: 'master',
          skipInitialSynthesis: true
        })
      })
      const prevMasterSkip = ((await prevMasterSkipRes.json()) as any).preview
      expect(prevMasterSkip.totalPlannedRuns).toBe(prevMasterFull.totalPlannedRuns - 2)

      // Open SSE stream to verify non-default project error attribution & clarify failure broadcast
      const sseRes = await fetch(`${base}/api/events`, {
        headers: { 'X-SmartFlows-Token': handle.bootstrapToken }
      })
      const reader = sseRes.body!.getReader()
      const decoder = new TextDecoder()
      const receivedEvents: any[] = []
      let pendingRead: ReturnType<typeof reader.read> | null = null
      const readUntil = async (predicate: () => boolean, timeoutMs = 4000): Promise<void> => {
        const deadline = Date.now() + timeoutMs
        let buf = ''
        while (!predicate() && Date.now() < deadline) {
          // A read that is still waiting gets the next event, so it must not be dropped.
          pendingRead ??= reader.read()
          const chunk = await Promise.race([
            pendingRead,
            new Promise<null>((r) => setTimeout(() => r(null), 500))
          ])
          if (!chunk) continue
          pendingRead = null
          if (!chunk.value) break
          buf += decoder.decode(chunk.value, { stream: true })
          const parts = buf.split('\n\n')
          buf = parts.pop() ?? ''
          for (const frame of parts) {
            const dataLine = frame
              .split('\n')
              .find((l) => l.startsWith('data:'))
            if (dataLine) {
              try {
                receivedEvents.push(JSON.parse(dataLine.slice(5).trim()))
              } catch {
                /* ignore */
              }
            }
          }
        }
      }

      // A missing task fails in the answer, not as a live event
      const missingTaskRes = await fetch(`${base}/api/tasks/nonexistent-slug/actions/plan`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ projectId: secondProjectId })
      })
      expect(missingTaskRes.status).toBe(404)
      expect(((await missingTaskRes.json()) as any).code).toBe('TASK_NOT_FOUND')

      // Create task with clarifications in second repo, then fail continuePlan (no fake responses queued -> error)
      await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: secondProjectId,
          slug: '03-clarify-err',
          briefContent: '# Clarify Test\n'
        })
      })
      const clarTaskDir = path.join(secondRepo, 'tasks', '03-clarify-err')
      const manifestPath = path.join(clarTaskDir, 'data', 'manifest.json')
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
      const clarArtifact = {
        version: 1,
        generatedAt: new Date().toISOString(),
        agentId: 'claude-opus',
        briefSha256: manifest.brief.sha256,
        questions: [
          {
            id: 'Q1',
            question: 'Pick a color?',
            whyCodeCannotAnswer: 'Preference',
            options: ['Blue', 'Green'],
            defaultOption: 'Blue'
          }
        ]
      }
      fs.writeFileSync(
        path.join(clarTaskDir, 'data', '00-clarifications.json'),
        JSON.stringify(clarArtifact, null, 2)
      )
      manifest.clarifications = {
        path: 'data/00-clarifications.json',
        sha256: 'abc',
        briefSha256: manifest.brief.sha256
      }
      fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))

      const clarRes = await fetch(`${base}/api/tasks/03-clarify-err/clarify`, {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          projectId: secondProjectId,
          answers: { Q1: 'Blue' },
          continuePlan: true
        })
      })
      expect(clarRes.status).toBe(200)

      await readUntil(() =>
        receivedEvents.some(
          (e) =>
            e.type === 'task-updated' &&
            e.badge === 'ERROR' &&
            e.taskSlug === '03-clarify-err' &&
            e.projectId === secondProjectId
        )
      )
      expect(
        receivedEvents.some(
          (e) =>
            e.type === 'task-updated' &&
            e.badge === 'ERROR' &&
            e.taskSlug === '03-clarify-err' &&
            e.projectId === secondProjectId
        )
      ).toBe(true)

      await reader.cancel().catch(() => {})

      // Delete non-default repo succeeds
      const delSecondRes = await fetch(`${base}/api/projects/${secondProjectId}`, {
        method: 'DELETE',
        headers: authHeaders
      })
      expect(delSecondRes.status).toBe(200)
      const delSecondJson = (await delSecondRes.json()) as any
      expect(delSecondJson.removed).toBe(true)
    } finally {
      await handle.close()
    }
  })

  it('hardens static SPA serving with strict CSP, containment, Cache-Control, MIME types, and 404 on missing assets', async () => {
    const staticDir = path.join(tmpDir, 'static-web')
    fs.mkdirSync(path.join(staticDir, 'assets'), { recursive: true })
    fs.writeFileSync(path.join(staticDir, 'index.html'), '<!doctype html><html><body>SPA</body></html>')
    fs.writeFileSync(path.join(staticDir, 'theme-boot.js'), '/* theme boot */')
    fs.writeFileSync(path.join(staticDir, 'assets', 'app-abc123.js'), 'console.log("ok")')
    fs.writeFileSync(path.join(staticDir, 'assets', 'font.woff2'), Buffer.from('wOF2'))
    // Sibling file with prefix-colliding directory name to verify path.relative containment
    const siblingDir = `${staticDir}-secret`
    fs.mkdirSync(siblingDir, { recursive: true })
    fs.writeFileSync(path.join(siblingDir, 'leak.txt'), 'TOP_SECRET')

    const { app } = createSmartFlowsApp({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 4317,
      homeDir,
      staticWebDir: staticDir
    })
    const hostHdr = { Host: '127.0.0.1:4317' }

    // GET / -> CSP, nosniff, Referrer-Policy, no-cache
    const rootRes = await app.request('http://127.0.0.1:4317/', { headers: hostHdr })
    expect(rootRes.status).toBe(200)
    expect(rootRes.headers.get('content-security-policy')).toContain("script-src 'self'")
    expect(rootRes.headers.get('content-security-policy')).toContain("img-src 'self' data:")
    expect(rootRes.headers.get('x-content-type-options')).toBe('nosniff')
    expect(rootRes.headers.get('referrer-policy')).toBe('no-referrer')
    expect(rootRes.headers.get('cache-control')).toBe('no-cache')

    // /theme-boot.js -> no-cache + JS MIME
    const bootRes = await app.request('http://127.0.0.1:4317/theme-boot.js', { headers: hostHdr })
    expect(bootRes.status).toBe(200)
    expect(bootRes.headers.get('cache-control')).toBe('no-cache')
    expect(bootRes.headers.get('content-type')).toContain('application/javascript')

    // Existing /assets/app-abc123.js -> immutable
    const assetRes = await app.request('http://127.0.0.1:4317/assets/app-abc123.js', {
      headers: hostHdr
    })
    expect(assetRes.status).toBe(200)
    expect(assetRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(assetRes.headers.get('content-type')).toContain('application/javascript')

    // .woff2 MIME type
    const fontRes = await app.request('http://127.0.0.1:4317/assets/font.woff2', {
      headers: hostHdr
    })
    expect(fontRes.status).toBe(200)
    expect(fontRes.headers.get('content-type')).toBe('font/woff2')

    // Missing /assets/old.js -> 404 (not index.html!)
    const missingAsset = await app.request('http://127.0.0.1:4317/assets/old.js', {
      headers: hostHdr
    })
    expect(missingAsset.status).toBe(404)

    // Missing /foo.png -> 404
    const missingExt = await app.request('http://127.0.0.1:4317/foo.png', { headers: hostHdr })
    expect(missingExt.status).toBe(404)

    // Extensionless /deep/route -> SPA index.html fallback
    const spaFallback = await app.request('http://127.0.0.1:4317/deep/route', { headers: hostHdr })
    expect(spaFallback.status).toBe(200)
    expect(await spaFallback.text()).toContain('SPA')

    // Path traversal blocked (percent-encoded and sibling prefix)
    const traversal1 = await app.request('http://127.0.0.1:4317/%2e%2e/static-web-secret/leak.txt', {
      headers: hostHdr
    })
    expect(traversal1.status).toBe(404)
    expect(await traversal1.text()).not.toContain('TOP_SECRET')

    // /api/* responses carry no SPA CSP
    const healthRes = await app.request('http://127.0.0.1:4317/api/health', { headers: hostHdr })
    expect(healthRes.status).toBe(200)
    expect(healthRes.headers.get('content-security-policy')).toBeNull()
    expect(await healthRes.json()).toEqual({ ok: true, service: 'smartflows', version, buildId })
  })

  it('supports synchronous complete, cancel, and reopen task actions over /api/tasks/:slug/actions/:action', async () => {
    const { app, bootstrapToken } = createSmartFlowsApp({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 4317,
      homeDir
    })
    const headers = {
      Host: '127.0.0.1:4317',
      'X-SmartFlows-Token': bootstrapToken,
      'Content-Type': 'application/json'
    }

    const createRes = await app.request('http://127.0.0.1:4317/api/tasks', {
      method: 'POST',
      headers,
      body: JSON.stringify({ slug: '05-close-reopen', briefContent: '# Close Test\n' })
    })
    expect(createRes.status).toBe(200)

    const completeRes = await app.request(
      'http://127.0.0.1:4317/api/tasks/05-close-reopen/actions/complete',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ note: 'Shipped manually' })
      }
    )
    expect(completeRes.status).toBe(200)
    const completeBody = (await completeRes.json()) as any
    expect(completeBody.result.badge).toBe('COMPLETED')
    expect(completeBody.result.resolution.note).toBe('Shipped manually')

    const cancelRes = await app.request(
      'http://127.0.0.1:4317/api/tasks/05-close-reopen/actions/cancel',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ note: 'Dropped' })
      }
    )
    expect(cancelRes.status).toBe(200)
    expect(((await cancelRes.json()) as any).result.badge).toBe('CANCELLED')

    const reopenRes = await app.request(
      'http://127.0.0.1:4317/api/tasks/05-close-reopen/actions/reopen',
      {
        method: 'POST',
        headers,
        body: JSON.stringify({})
      }
    )
    expect(reopenRes.status).toBe(200)
    expect(((await reopenRes.json()) as any).result.badge).toBe('NEW')
  })

  it('lists the path of every invalid config value and keeps the file', async () => {
    const { app, bootstrapToken } = createSmartFlowsApp({ defaultRepoRoot: repoRoot, homeDir })
    const res = await app.request('http://127.0.0.1:4317/api/config', {
      method: 'PUT',
      headers: {
        Host: '127.0.0.1:4317',
        'X-SmartFlows-Token': bootstrapToken,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ config: { version: 1, implementation: { enabled: 'yes' } } })
    })
    expect(res.status).toBe(400)
    const body = (await res.json()) as any
    expect(body.issues).toEqual([{ path: 'implementation.enabled', message: expect.any(String) }])
    expect(body.error).toContain('implementation.enabled: ')
    expect(fs.existsSync(path.join(repoRoot, 'smartflows.json'))).toBe(false)

    fs.writeFileSync(path.join(repoRoot, 'smartflows.json'), '{"version":1,"outdated":{}}')
    const read = await app.request('http://127.0.0.1:4317/api/config', {
      headers: { Host: '127.0.0.1:4317', 'X-SmartFlows-Token': bootstrapToken }
    })
    expect(read.status).toBe(400)
    expect(await read.json()).toEqual({
      ok: false,
      error: "Invalid configuration: Unrecognized key(s) in object: 'outdated'",
      issues: [{ path: '', message: "Unrecognized key(s) in object: 'outdated'" }]
    })
  })

  it('starts and lists the good tasks when another project or task cannot be read', async () => {
    const brokenRepo = path.join(tmpDir, 'broken')
    fs.mkdirSync(brokenRepo)
    execFileSync('git', ['init'], { cwd: brokenRepo, stdio: 'ignore' })
    new ProjectsRegistry(homeDir).register(brokenRepo)
    const brokenConfig = path.join(brokenRepo, 'smartflows.json')
    fs.writeFileSync(brokenConfig, JSON.stringify({ version: 1, planning: { unknownKey: {} } }))

    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { app, bootstrapToken } = createSmartFlowsApp({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 4317,
      homeDir
    })
    expect(errors.mock.calls.flat().join(' ')).toContain('unknownKey')
    errors.mockRestore()

    const headers = {
      Host: '127.0.0.1:4317',
      'X-SmartFlows-Token': bootstrapToken,
      'Content-Type': 'application/json'
    }
    for (const slug of ['good', 'bad']) {
      const res = await app.request('http://127.0.0.1:4317/api/tasks', {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug, briefContent: '# Brief\n' })
      })
      expect(res.status).toBe(200)
    }
    const manifestPath = path.join(repoRoot, 'tasks', 'bad', 'data', 'manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'))
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, masterPlan: { path: 'x.md' } }))

    const list = await app.request('http://127.0.0.1:4317/api/tasks', { headers })
    expect(list.status).toBe(200)
    const body = (await list.json()) as any
    expect(body.tasks.map((t: any) => t.slug)).toEqual(['good'])
    expect(body.unreadable).toEqual([
      { slug: 'bad', error: expect.stringContaining('do not match this version') }
    ])

    expect(() => runProjectInit({ repoRoot: brokenRepo, smartFlowsHomeDir: homeDir })).toThrow('unknownKey')
    expect(
      runProjectInit({ repoRoot: brokenRepo, smartFlowsHomeDir: homeDir, overwrite: true }).createdConfig
    ).toBe(true)
    expect(JSON.parse(fs.readFileSync(brokenConfig, 'utf-8'))).not.toHaveProperty('planning')
  })

  it('tells pages about changes on disk, but not GitHub, and stays silent when pages read', async () => {
    fs.writeFileSync(
      path.join(repoRoot, 'smartflows.json'),
      JSON.stringify({ version: 1, github: { enabled: true, allowedActors: ['octocat'], repo: 'o/r' } })
    )
    const onBroadcast = vi.fn()
    const manager = {
      onBroadcast,
      reconcileAll: async () => {},
      stopAll: async () => {},
      getAutomationAlerts: () => []
    }
    const handle = await startSmartFlowsServer({
      defaultRepoRoot: repoRoot,
      host: '127.0.0.1',
      port: 0,
      homeDir,
      githubManagerFactory: () => manager as never
    })
    const base = `http://127.0.0.1:${handle.port}`
    const headers = {
      Authorization: `Bearer ${handle.bootstrapToken}`,
      'Content-Type': 'application/json'
    }
    try {
      await fetch(`${base}/api/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ slug: '01-watched', briefContent: '# One' })
      })
      expect(onBroadcast).toHaveBeenCalled()

      const events: Array<{ type: string; taskSlug?: string }> = []
      const stream = await fetch(`${base}/api/events`, { headers })
      void (async () => {
        const decoder = new TextDecoder()
        for await (const chunk of stream.body!) {
          for (const [, data] of decoder.decode(chunk).matchAll(/^data: (.*)$/gm)) {
            const event = JSON.parse(data!)
            if (event.type) events.push(event)
          }
        }
      })().catch(() => {})
      const read = async () => {
        for (const url of ['/api/tasks', '/api/tasks/01-watched', '/api/config']) {
          expect((await fetch(`${base}${url}`, { headers })).status).toBe(200)
        }
      }
      const settle = () => new Promise((resolve) => setTimeout(resolve, 1_200))
      await read()
      await settle()
      events.length = 0
      onBroadcast.mockClear()

      for (let i = 0; i < 3; i++) await read()
      const taskDir = path.join(repoRoot, 'tasks', '01-watched')
      fs.mkdirSync(path.join(taskDir, '.smartflows', 'logs'), { recursive: true })
      fs.appendFileSync(path.join(taskDir, '.smartflows', 'logs', 'run.json'), 'x')
      await settle()
      expect(events).toEqual([])

      fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Two')
      await expect
        .poll(() => events, { timeout: 3_000 })
        .toContainEqual(expect.objectContaining({ type: 'task-activity', taskSlug: '01-watched' }))
      fs.appendFileSync(path.join(repoRoot, 'smartflows.json'), '\n')
      await expect
        .poll(() => events, { timeout: 3_000 })
        .toContainEqual(expect.objectContaining({ type: 'project-updated' }))
      expect(onBroadcast).not.toHaveBeenCalled()
    } finally {
      await handle.close()
    }
  })
})
