import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { Context, MiddlewareHandler } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { getSmartFlowsHomeDir } from '../engine/utils'

export const SESSION_COOKIE_NAME = 'sf_session'

/**
 * Loads or generates `~/.smartflows/server.token` with mode `0600` (§6.3).
 */
export function ensureServerBootstrapToken(homeDir = getSmartFlowsHomeDir()): string {
  fs.mkdirSync(homeDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(homeDir, 0o700)
  } catch {
    /* ignore */
  }
  const tokenPath = path.join(homeDir, 'server.token')
  if (fs.existsSync(tokenPath)) {
    const existing = fs.readFileSync(tokenPath, 'utf-8').trim()
    if (existing.length >= 32) {
      try {
        fs.chmodSync(tokenPath, 0o600)
      } catch {
        /* ignore */
      }
      return existing
    }
  }
  const fresh = randomBytes(32).toString('hex')
  fs.writeFileSync(tokenPath, `${fresh}\n`, { encoding: 'utf-8', mode: 0o600 })
  try {
    fs.chmodSync(tokenPath, 0o600)
  } catch {
    /* ignore */
  }
  return fresh
}

export function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) return false
  return timingSafeEqual(bufA, bufB)
}

export function signSessionCookieValue(bootstrapToken: string, issuedAtSec = Math.floor(Date.now() / 1000)): string {
  const payload = `v1.${issuedAtSec}`
  const sig = createHmac('sha256', bootstrapToken).update(payload).digest('hex')
  return `${payload}.${sig}`
}

export function verifySessionCookieValue(cookieVal: string | undefined, bootstrapToken: string): boolean {
  if (!cookieVal) return false
  const parts = cookieVal.split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return false
  const payload = `${parts[0]}.${parts[1]}`
  const expectedSig = createHmac('sha256', bootstrapToken).update(payload).digest('hex')
  return constantTimeEquals(parts[2]!, expectedSig)
}

export function buildAllowedHostSet(
  host: string,
  port: number,
  extraAllowedHosts: string[] = []
): Set<string> {
  const set = new Set<string>([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`,
    '127.0.0.1',
    'localhost',
    '[::1]'
  ])
  if (host && host !== '0.0.0.0') {
    set.add(`${host}:${port}`)
    set.add(host)
  }
  for (const extra of extraAllowedHosts) {
    const trimmed = extra.trim().toLowerCase()
    if (!trimmed) continue
    set.add(trimmed)
    if (!trimmed.includes(':')) {
      set.add(`${trimmed}:${port}`)
    }
  }
  return set
}

/**
 * Enforces DNS-rebinding (`Host`) and browser CSRF (`Origin`) protection across
 * every HTTP request (§6.3 / R7).
 */
export function createHostAndOriginGuard(params: {
  allowedHosts: Set<string>
}): MiddlewareHandler {
  const { allowedHosts } = params
  const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE'])

  return async (c, next) => {
    const hostHeader = (c.req.header('host') ?? '').trim().toLowerCase()
    if (!hostHeader || !allowedHosts.has(hostHeader)) {
      return c.json(
        {
          ok: false,
          error: `Rejected Host header '${hostHeader || '(empty)'}' (DNS-rebinding protection).`
        },
        403
      )
    }

    if (MUTATING_METHODS.has(c.req.method.toUpperCase())) {
      const origin = c.req.header('origin')
      if (origin) {
        let originHost = ''
        try {
          const parsed = new URL(origin)
          originHost = parsed.host.toLowerCase()
        } catch {
          return c.json({ ok: false, error: 'Malformed Origin header.' }, 403)
        }
        if (!allowedHosts.has(originHost)) {
          return c.json(
            {
              ok: false,
              error: `Cross-origin request from '${origin}' blocked (CSRF protection).`
            },
            403
          )
        }
      } else {
        // Non-browser callers (e.g. CLI delegation) have no Origin header, OR same-origin
        // requests missing Origin; if Sec-Fetch-Site says cross-site, reject!
        const fetchSite = (c.req.header('sec-fetch-site') ?? '').toLowerCase()
        if (fetchSite === 'cross-site') {
          return c.json({ ok: false, error: 'Cross-site request blocked.' }, 403)
        }
      }
    }

    return next()
  }
}

/**
 * Authenticates `/api/*` endpoints via either:
 * 1. `HttpOnly; SameSite=Strict` session cookie (`sf_session`) — used by Web UI & native `EventSource` SSE.
 * 2. `X-SmartFlows-Token` header — used by local CLI delegation (never accepted on cross-origin browser requests).
 */
export function createApiAuthMiddleware(bootstrapToken: string): MiddlewareHandler {
  return async (c, next) => {
    const pathname = new URL(c.req.url).pathname
    if (pathname === '/api/health' || pathname === '/api/session') {
      return next()
    }

    if (isRequestAuthenticated(c, bootstrapToken)) {
      return next()
    }

    return c.json(
      {
        ok: false,
        error: 'Authentication required. Exchange ~/.smartflows/server.token at POST /api/session.'
      },
      401
    )
  }
}

export function isRequestAuthenticated(c: Context, bootstrapToken: string): boolean {
  const cookieVal = getCookie(c, SESSION_COOKIE_NAME)
  if (verifySessionCookieValue(cookieVal, bootstrapToken)) {
    return true
  }
  const headerToken = c.req.header('x-smartflows-token')
  if (headerToken && constantTimeEquals(headerToken.trim(), bootstrapToken)) {
    return true
  }
  const authHeader = c.req.header('authorization')
  if (authHeader) {
    const m = /^Bearer\s+(.+)$/i.exec(authHeader.trim())
    if (m && constantTimeEquals(m[1]!.trim(), bootstrapToken)) {
      return true
    }
  }
  return false
}

const LOOPBACK_REMOTE_ADDRESSES = new Set([
  '127.0.0.1',
  '::1',
  '::ffff:127.0.0.1'
])

/**
 * Returns true when the request arrived directly over HTTPS, or via a local
 * loopback reverse proxy (such as `tailscale serve`) forwarding `X-Forwarded-Proto: https`.
 */
export function isSecureRequest(c: Context): boolean {
  try {
    if (new URL(c.req.url).protocol === 'https:') {
      return true
    }
  } catch {
    /* ignore malformed url */
  }
  const forwardedProto = (c.req.header('x-forwarded-proto') ?? '').split(',')[0]?.trim().toLowerCase()
  if (forwardedProto === 'https') {
    const remoteAddress = (c.env as any)?.incoming?.socket?.remoteAddress
    if (typeof remoteAddress === 'string' && LOOPBACK_REMOTE_ADDRESSES.has(remoteAddress)) {
      return true
    }
  }
  return false
}

export function issueSessionCookie(c: Context, bootstrapToken: string): void {
  const signed = signSessionCookieValue(bootstrapToken)
  setCookie(c, SESSION_COOKIE_NAME, signed, {
    httpOnly: true,
    sameSite: 'Strict',
    secure: isSecureRequest(c),
    path: '/',
    maxAge: 30 * 24 * 3600
  })
}
