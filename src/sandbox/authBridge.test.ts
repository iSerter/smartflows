import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  allowedHosts,
  createCredentialBridge,
  filterGuestEnv,
  STAGED_CREDENTIALS_STATUS,
  type CredentialBridgeOptions
} from './authBridge'
import { GuestCredentialsSchema } from './protocol'
import type { CredentialRequest, CredentialResult } from './types'

const NOW = Date.parse('2026-01-01T00:00:00Z')
const HOUR = 3_600_000
const SECRET = 'SYNTHETIC-SECRET'

let home: string

beforeEach(() => {
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-auth-')))
})
afterEach(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

function put(rel: string, value: unknown): string {
  const file = path.join(home, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value))
  return file
}

function bridge(opts: CredentialBridgeOptions = {}) {
  return createCredentialBridge({
    homeDir: home,
    env: {},
    platform: 'linux',
    now: () => NOW,
    ...opts
  })
}

function req(provider: CredentialRequest['provider'], model = 'm'): CredentialRequest {
  return { provider, model, stepTimeoutMs: HOUR }
}

function reveal(result: CredentialResult) {
  if (!result.available) throw new Error(`Unavailable: ${result.reason} ${result.detail}`)
  const creds = GuestCredentialsSchema.parse(JSON.parse(result.payload.reveal()))
  return {
    env: creds.env,
    files: Object.fromEntries(
      creds.files.map((f) => [
        f.path,
        JSON.parse(Buffer.from(f.contentBase64, 'base64').toString()) as Record<string, any>
      ])
    )
  }
}

function jwt(expMs: number): string {
  const part = (v: unknown): string => Buffer.from(JSON.stringify(v)).toString('base64url')
  return `${part({ alg: 'none' })}.${part({ exp: expMs / 1000 })}.${SECRET}`
}

const claudeLogin = (expiresAt: number, accessToken = `sk-ant-oat01-${SECRET}`) => ({
  claudeAiOauth: {
    accessToken,
    refreshToken: 'REFRESH',
    expiresAt,
    scopes: ['user:inference'],
    subscriptionType: 'max'
  },
  mcpOAuth: { server: { accessToken: 'MCP' } }
})
const codexLogin = (expMs: number) => ({
  auth_mode: 'chatgpt',
  OPENAI_API_KEY: null,
  tokens: { id_token: 'id', access_token: jwt(expMs), refresh_token: 'REFRESH', account_id: 'acc' },
  last_refresh: '2025-12-01T00:00:00Z'
})
const OPENCODE_AUTH = '.local/share/opencode/auth.json'

it('matches the assumption report', () => {
  const report = JSON.parse(
    fs.readFileSync(path.join(import.meta.dirname, '../../docs/dev-guide/sandbox-assumptions.json'), 'utf-8')
  ) as { rows: { id: string; provider?: string; status: string }[] }
  const rows = report.rows.filter((r) => r.id === 'staged-credentials')
  expect(Object.fromEntries(rows.map((r) => [r.provider, r.status]))).toEqual(STAGED_CREDENTIALS_STATUS)
})

describe('Claude Code', () => {
  it('stages only the subscription login on Linux and leaves the source alone', async () => {
    const file = put('.claude/.credentials.json', claudeLogin(NOW + 8 * HOUR))
    put('.claude/settings.json', { secret: 'SETTINGS' })
    const before = { text: fs.readFileSync(file, 'utf-8'), stat: fs.statSync(file).mtimeMs }
    const result = await bridge().stage(req('claude-code'))
    expect(result).toMatchObject({ available: true, unverified: true })
    const { files, env } = reveal(result)
    expect(env).toEqual({})
    expect(Object.keys(files)).toEqual(['.claude/.credentials.json'])
    expect(files['.claude/.credentials.json']).toEqual({
      claudeAiOauth: {
        accessToken: `sk-ant-oat01-${SECRET}`,
        expiresAt: NOW + 8 * HOUR,
        scopes: ['user:inference'],
        subscriptionType: 'max'
      }
    })
    expect({ text: fs.readFileSync(file, 'utf-8'), stat: fs.statSync(file).mtimeMs }).toEqual(before)
  })

  it('uses only the supplied token on macOS', async () => {
    put('.claude/.credentials.json', claudeLogin(NOW + 8 * HOUR))
    const missing = await bridge({ platform: 'darwin' }).stage(req('claude-code'))
    expect(missing).toMatchObject({ available: false, reason: 'missing' })
    expect(!missing.available && missing.remediation).toContain('claude setup-token')

    const env = { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x', ANTHROPIC_API_KEY: SECRET, GH_TOKEN: SECRET }
    const result = await bridge({ platform: 'darwin', env }).stage(req('claude-code'))
    expect(reveal(result)).toEqual({ env: { CLAUDE_CODE_OAUTH_TOKEN: 'sk-ant-oat01-x' }, files: {} })
  })

  it('refuses API keys and other platforms', async () => {
    const env = { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-api03-${SECRET}` }
    expect(await bridge({ platform: 'darwin', env }).stage(req('claude-code'))).toMatchObject({
      reason: 'api-key'
    })
    put('.claude/.credentials.json', claudeLogin(NOW + 8 * HOUR, `sk-ant-api03-${SECRET}`))
    expect(await bridge().stage(req('claude-code'))).toMatchObject({ reason: 'api-key' })
    expect(await bridge({ platform: 'win32' }).stage(req('claude-code'))).toMatchObject({
      reason: 'unsupported'
    })
  })

  it('needs a login that outlasts the step, and restage re-reads it', async () => {
    const b = bridge()
    for (const expiresAt of [NOW - 1, NOW + HOUR / 2, NOW + HOUR]) {
      put('.claude/.credentials.json', claudeLogin(expiresAt))
      expect(await b.stage(req('claude-code'))).toMatchObject({ reason: 'expired' })
    }
    put('.claude/.credentials.json', claudeLogin(NOW + 2 * HOUR))
    expect(await b.restage(req('claude-code'))).toMatchObject({ available: true })
    expect(await b.stage({ ...req('claude-code'), stepTimeoutMs: NaN })).toMatchObject({
      reason: 'expired'
    })
  })
})

describe('Codex', () => {
  it('blanks the refresh token and honours CODEX_HOME', async () => {
    put('custom/auth.json', { ...codexLogin(NOW + 48 * HOUR), extra: 'EXTRA' })
    const result = await bridge({ env: { CODEX_HOME: path.join(home, 'custom') } }).stage(req('codex'))
    const auth = reveal(result).files['.codex/auth.json']!
    expect(auth.tokens).toMatchObject({ refresh_token: '', account_id: 'acc' })
    expect(auth.OPENAI_API_KEY).toBeNull()
    expect(JSON.stringify(auth)).not.toMatch(/REFRESH|EXTRA/)
  })

  it('refuses API keys, short logins and a relative CODEX_HOME', async () => {
    put('.codex/auth.json', { ...codexLogin(NOW + 48 * HOUR), OPENAI_API_KEY: SECRET })
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'api-key' })
    put('.codex/auth.json', { ...codexLogin(NOW + 48 * HOUR), auth_mode: 'apikey' })
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'api-key' })
    put('.codex/auth.json', codexLogin(NOW + HOUR))
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'expired' })
    expect(await bridge({ env: { CODEX_HOME: 'rel' } }).stage(req('codex'))).toMatchObject({
      reason: 'unsafe-file'
    })
  })
})

describe('OpenCode', () => {
  const oauth = { type: 'oauth', refresh: 'REFRESH', access: 'ACCESS', expires: NOW + 5 * HOUR }

  it('copies only the selected subscription entry', async () => {
    put(OPENCODE_AUTH, {
      openai: { ...oauth, accountId: 'acc' },
      'opencode-go': { type: 'api', key: 'GO' },
      'github-copilot': { type: 'oauth', refresh: 'GHO', access: 'GHO', expires: 0 },
      groq: { type: 'api', key: SECRET }
    })
    const staged = async (model: string) =>
      reveal(await bridge().stage(req('opencode', model))).files[OPENCODE_AUTH]
    expect(await staged('openai/gpt')).toEqual({
      openai: { type: 'oauth', refresh: '', access: 'ACCESS', expires: NOW + 5 * HOUR, accountId: 'acc' }
    })
    expect(await staged('opencode-go/x')).toEqual({ 'opencode-go': { type: 'api', key: 'GO' } })
    expect(await staged('github-copilot/x')).toEqual({
      'github-copilot': { type: 'oauth', refresh: 'GHO', access: 'GHO', expires: 0 }
    })
  })

  it('needs no login for built-in free models', async () => {
    const result = await bridge().stage(req('opencode', 'opencode/deepseek-v4.1-flash-free'))
    expect(reveal(result)).toEqual({ env: {}, files: {} })
  })

  it('refuses API keys, unknown providers and unusable logins', async () => {
    put(OPENCODE_AUTH, {
      openai: { type: 'api', key: SECRET },
      anthropic: { ...oauth, expires: 0 },
      opencode: { type: 'api', key: SECRET },
      groq: { type: 'oauth', access: SECRET, refresh: SECRET, expires: NOW * 2 }
    })
    const cases = {
      'openai/gpt': 'api-key',
      'opencode/paid': 'api-key',
      'anthropic/claude': 'expired',
      'opencode-go/x': 'missing',
      'groq/x': 'unsupported',
      '__proto__/x': 'unsupported',
      'no-slash': 'unsupported'
    }
    for (const [model, reason] of Object.entries(cases)) {
      expect(await bridge().stage(req('opencode', model)), model).toMatchObject({ reason })
    }
    put(OPENCODE_AUTH, { 'github-copilot': { ...oauth, enterpriseUrl: 'corp.example' } })
    expect(await bridge().stage(req('opencode', 'github-copilot/x'))).toMatchObject({
      reason: 'unsupported'
    })
  })
})

describe('unsafe and broken files', () => {
  it('rejects links that leave the directory and accepts links inside it', async () => {
    const outside = put('elsewhere/auth.json', codexLogin(NOW + 48 * HOUR))
    fs.mkdirSync(path.join(home, '.codex'))
    const link = path.join(home, '.codex/auth.json')
    fs.symlinkSync(outside, link)
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'unsafe-file' })
    fs.rmSync(link)
    fs.renameSync(outside, path.join(home, '.codex/real.json'))
    fs.symlinkSync('real.json', link)
    expect(await bridge().stage(req('codex'))).toMatchObject({ available: true })
  })

  it('rejects directories and large files, and reports missing ones', async () => {
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'missing' })
    fs.mkdirSync(path.join(home, '.codex/auth.json'), { recursive: true })
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'unsafe-file' })
    fs.rmdirSync(path.join(home, '.codex/auth.json'))
    put('.codex/auth.json', 'x'.repeat(1024 * 1024 + 1))
    expect(await bridge().stage(req('codex'))).toMatchObject({ reason: 'unsafe-file' })
  })

  it('never shows secrets in results or errors', async () => {
    put('.codex/auth.json', `${SECRET} is not JSON`)
    const broken = await bridge().stage(req('codex'))
    expect(broken).toMatchObject({ available: false })
    put('.claude/.credentials.json', claudeLogin(NOW + 8 * HOUR))
    const good = await bridge().stage(req('claude-code'))
    expect(good.available).toBe(true)
    for (const value of [broken, good]) {
      const text = inspect(value, { depth: 9, showHidden: true }) + JSON.stringify(value)
      expect(text).not.toContain(SECRET)
    }
    if (good.available) expect(`${good.payload}`).not.toContain(SECRET)
  })
})

it('keeps Antigravity and the fake provider out of the sandbox', async () => {
  for (const provider of ['antigravity', 'fake'] as const) {
    expect(await bridge().stage(req(provider))).toMatchObject({ reason: 'unsupported' })
    expect(allowedHosts(provider, 'm')).toEqual([])
  }
})

it('limits vendor hosts and leaves out token refresh endpoints', () => {
  expect(allowedHosts('claude-code', 'opus')).toEqual(['api.anthropic.com'])
  expect(allowedHosts('codex', '')).toEqual(['chatgpt.com'])
  expect(allowedHosts('opencode', 'opencode/x-free')).toEqual(['opencode.ai', 'models.opencode.ai'])
  expect(allowedHosts('opencode', 'groq/x')).toEqual([])
})

it('drops every host secret from the guest environment', () => {
  expect(
    filterGuestEnv({
      PATH: '/bin',
      LANG: 'C',
      ANTHROPIC_API_KEY: 'x',
      OPENAI_API_KEY: 'x',
      GH_TOKEN: 'x',
      GITHUB_TOKEN: 'x',
      AWS_SECRET_ACCESS_KEY: 'x',
      SSH_AUTH_SOCK: 'x',
      CLAUDE_CODE_OAUTH_TOKEN: 'x',
      CODEX_HOME: 'x',
      XDG_DATA_HOME: 'x',
      HTTPS_PROXY: 'x'
    })
  ).toEqual({ PATH: '/bin', LANG: 'C' })
})
