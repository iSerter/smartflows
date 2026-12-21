import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import {
  buildAllowedHostSet,
  createApiAuthMiddleware,
  createHostAndOriginGuard,
  issueSessionCookie
} from './security'

describe('server security: Secure cookie over HTTPS/loopback proxy & Tailscale allowedHosts', () => {
  const token = 'a'.repeat(64)

  function buildApp(extraAllowedHosts: string[] = []) {
    const app = new Hono()
    const allowedHosts = buildAllowedHostSet('127.0.0.1', 4317, extraAllowedHosts)
    app.use('*', createHostAndOriginGuard({ allowedHosts }))
    app.use('/api/*', createApiAuthMiddleware(token))
    app.post('/api/session', (c) => {
      issueSessionCookie(c, token)
      return c.json({ ok: true })
    })
    app.get('/api/ping', (c) => c.json({ ok: true }))
    return app
  }

  it('sets Secure; HttpOnly; SameSite=Strict on direct HTTPS requests', async () => {
    const app = buildApp(['my-box.tailnet.ts.net'])
    const res = await app.request('https://my-box.tailnet.ts.net/api/session', {
      method: 'POST',
      headers: {
        Host: 'my-box.tailnet.ts.net',
        Origin: 'https://my-box.tailnet.ts.net'
      }
    })
    expect(res.status).toBe(200)
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).toContain('Secure')
  })

  it('sets Secure when X-Forwarded-Proto: https comes from loopback peer, and omits it from non-loopback peer', async () => {
    const app = buildApp()
    const loopbackRes = await app.request(
      'http://127.0.0.1:4317/api/session',
      {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4317',
          'X-Forwarded-Proto': 'https'
        }
      },
      { incoming: { socket: { remoteAddress: '127.0.0.1' } } } as any
    )
    expect(loopbackRes.status).toBe(200)
    expect(loopbackRes.headers.get('set-cookie') ?? '').toContain('Secure')

    const nonLoopbackRes = await app.request(
      'http://127.0.0.1:4317/api/session',
      {
        method: 'POST',
        headers: {
          Host: '127.0.0.1:4317',
          'X-Forwarded-Proto': 'https'
        }
      },
      { incoming: { socket: { remoteAddress: '192.168.1.50' } } } as any
    )
    expect(nonLoopbackRes.status).toBe(200)
    expect(nonLoopbackRes.headers.get('set-cookie') ?? '').not.toContain('Secure')
  })

  it('omits Secure on plain HTTP localhost', async () => {
    const app = buildApp()
    const res = await app.request('http://127.0.0.1:4317/api/session', {
      method: 'POST',
      headers: { Host: '127.0.0.1:4317' }
    })
    expect(res.status).toBe(200)
    const cookie = res.headers.get('set-cookie') ?? ''
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('SameSite=Strict')
    expect(cookie).not.toContain('Secure')
  })

  it('allows MagicDNS hosts in allowedHosts and blocks unknown hosts with 403', async () => {
    const app = buildApp(['my-box.tailnet.ts.net'])

    const okRes = await app.request('https://my-box.tailnet.ts.net/api/ping', {
      headers: {
        Host: 'my-box.tailnet.ts.net',
        Authorization: `Bearer ${token}`
      }
    })
    expect(okRes.status).toBe(200)

    const blockedRes = await app.request('https://evil.example/api/ping', {
      headers: {
        Host: 'evil.example',
        Authorization: `Bearer ${token}`
      }
    })
    expect(blockedRes.status).toBe(403)
  })
})
