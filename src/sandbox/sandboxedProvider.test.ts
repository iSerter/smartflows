import { CliAgentRegistry, FakeProvider, type CliEvent, type CliRunRequest } from '@iserter/cli-agents'
import { describe, expect, it, vi } from 'vitest'
import { isAgentCallable } from '../engine/pairing'
import type { AgentConfig } from '../schemas/config'
import { encodeFrame, type GuestFrame, type GuestRequest } from './protocol'
import { SandboxedProvider, createSandboxedRegistry, type SandboxOpenRequest } from './sandboxedProvider'
import {
  SecretPayload,
  type CredentialBridge,
  type CredentialResult,
  type ExecOptions,
  type ExecResult,
  type SandboxSession
} from './types'

const TOKEN = 'sk-super-secret-token-0123456789'

const credentials = (token = TOKEN): CredentialResult => ({
  available: true,
  payload: new SecretPayload(
    JSON.stringify({ files: [], env: { CLAUDE_CODE_OAUTH_TOKEN: token } })
  )
})

const result = (run: Record<string, unknown> = {}): GuestFrame =>
  ({
    t: 'result',
    protocol: 1,
    result: { op: 'agent', run: { exitCode: 0, durationMs: 5, text: 'done', ...run } }
  }) as GuestFrame

type Guest = (request: GuestRequest, opts: ExecOptions) => Promise<Partial<ExecResult> | void>

const reply =
  (...frames: Array<GuestFrame | string>): Guest =>
  async (_req, opts) => {
    for (const f of frames) opts.onStdout?.(Buffer.from(typeof f === 'string' ? f : encodeFrame(f)))
  }

function setup(guests: Guest[], opts: {
  stage?: CredentialResult
  unsandboxed?: boolean
  login?: 'staged' | 'host'
  driverId?: SandboxSession['driverId']
} = {}) {
  const opened: SandboxOpenRequest[] = []
  const requests: GuestRequest[] = []
  const commands: string[][] = []
  const close = vi.fn(async () => {})
  const bridge = {
    stage: vi.fn(async () => opts.stage ?? credentials()),
    restage: vi.fn(async () => credentials('fresh-token-0123456789-abcdef')),
    allowedHosts: () => ['api.anthropic.com']
  } satisfies CredentialBridge
  const onTeardownError = vi.fn()
  const provider = new SandboxedProvider({
    id: 'claude-code',
    hostRegistry: new CliAgentRegistry({ 'claude-code': new FakeProvider() }),
    bridge,
    onTeardownError,
    login: opts.login,
    openSession: async (req) => {
      opened.push(req)
      const session: SandboxSession = {
        id: 's', driverId: opts.driverId ?? 'fake', imageDigest: null, unsandboxed: opts.unsandboxed ?? false,
        workspacePath: '/workspace',
        runnerCommand: ['node', '/opt/runner.mjs'],
        proxyUrl: new SecretPayload('http://sf:proxy-token-0123456789@proxy:3128'),
        mountPath: (n) => `/context/${n}`,
        close,
        exec: async (cmd, execOpts = {}) => {
          commands.push(cmd)
          const request = JSON.parse((execOpts.stdin as SecretPayload).reveal()) as GuestRequest
          requests.push(request)
          const partial = await guests.shift()!(request, execOpts)
          return {
            status: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, durationMs: 1,
            ...partial
          }
        }
      }
      return { session, repository: null }
    }
  })
  return { provider, opened, requests, commands, close, bridge, onTeardownError }
}

function request(overrides: Partial<CliRunRequest> = {}): CliRunRequest & { events: CliEvent[] } {
  const events: CliEvent[] = []
  return {
    cwd: '/host/tree',
    prompt: 'go',
    model: 'opus',
    timeoutMs: 1000,
    signal: new AbortController().signal,
    onEvent: (e) => events.push(e),
    ...overrides,
    events
  }
}

describe('SandboxedProvider', () => {
  it('opens the phase for the mode, streams events and closes the session', async () => {
    const t = setup([
      reply({ t: 'event', event: { kind: 'thinking', text: 'hmm' } }, result()),
      reply(result())
    ])
    const req = request({ mode: 'write' })
    expect(await t.provider.run(req)).toMatchObject({ exitCode: 0, text: 'done', configuredModel: 'opus' })
    expect(req.events).toEqual([{ kind: 'thinking', text: 'hmm' }])
    expect(t.opened[0]).toMatchObject({
      phase: 'build', treeAccess: 'read-write', treePath: '/host/tree', allowedHosts: ['api.anthropic.com']
    })
    await t.provider.run(request())
    expect(t.opened[1]).toMatchObject({ phase: 'review', treeAccess: 'read-only' })
    expect(t.close).toHaveBeenCalledTimes(2)
  })

  it('sends secrets over stdin only and removes them from guest output', async () => {
    const t = setup([
      reply(
        { t: 'event', event: { kind: 'tool-result', id: '1', tool: 'sh', ok: true, output: { env: [`T=${TOKEN}`] } } },
        result({ text: `leak ${TOKEN} proxy-token-0123456789` })
      )
    ])
    const req = request()
    const out = await t.provider.run(req)
    expect(JSON.stringify([t.opened, t.commands, out, req.events])).not.toMatch(/super-secret|proxy-token/)
    expect(out.text).toBe('leak [redacted] [redacted]')
    expect(JSON.stringify(t.requests)).toContain(TOKEN)
  })

  it('tells the guest it is not the boundary for an unsandboxed session', async () => {
    const t = setup([reply(result())], { unsandboxed: true })
    await t.provider.run(request({ mode: 'write' }))
    expect(t.requests[0]).toMatchObject({ agent: { mode: 'write', guestIsBoundary: false } })
  })

  it('validates structured output again on the host', async () => {
    const jsonSchema = { type: 'object', required: ['n'], properties: { n: { type: 'number' } } }
    const t = setup([
      reply(result({ structuredOutput: { n: 1 } })),
      reply(result({ structuredOutput: { n: 'x' } })),
      reply(result({ structuredOutput: { n: 1 } }))
    ])
    expect((await t.provider.run(request({ jsonSchema }))).structuredOutput).toEqual({ n: 1 })
    const bad = await t.provider.run(request({ jsonSchema }))
    expect(bad).toMatchObject({ error: { code: 'tool-validation-failed' }, structuredOutput: undefined })
    const refused = await t.provider.run(
      request({ jsonSchema, validateOutput: () => ({ ok: false, errors: ['no'] }) })
    )
    expect(refused.error).toMatchObject({ code: 'tool-validation-failed' })
    expect(t.requests[2]).not.toHaveProperty('agent.validateOutput')
  })

  it('drops events with a hostile shape and rejects malformed or missing results', async () => {
    const t = setup([
      reply(
        { t: 'event', event: { kind: 'message', role: 'assistant', text: { toString: 1 } } } as never,
        { t: 'event', event: { kind: 'made-up' } },
        result()
      ),
      reply('not json\n'),
      reply(result(), result()),
      async () => ({ exitCode: 137, stderr: 'killed' }),
      reply({ t: 'error', protocol: 1, code: 'base-tree-mismatch', message: 'wrong tree' })
    ])
    const req = request()
    expect((await t.provider.run(req)).exitCode).toBe(0)
    expect(req.events).toEqual([])
    for (const text of [/not JSON/, /after its result/, /without a result: killed/, /wrong tree/]) {
      const out = await t.provider.run(request())
      expect(out.error).toMatchObject({ code: 'subprocess-crashed', message: expect.stringMatching(text) })
    }
    expect(t.close).toHaveBeenCalledTimes(5)
  })

  it('keeps provider error codes and never returns an answer with one', async () => {
    const error = { code: 'quota-exceeded', message: 'limit', status: 429 }
    const t = setup([
      reply(result({ exitCode: 1, error, structuredOutput: { a: 1 } })),
      reply(result({ exitCode: 2 }))
    ])
    expect(await t.provider.run(request())).toMatchObject({ error, structuredOutput: undefined })
    expect((await t.provider.run(request())).error?.code).toBe('subprocess-crashed')
    expect(t.bridge.restage).not.toHaveBeenCalled()
  })

  it('restages an expired login exactly once', async () => {
    const expired = reply(result({ exitCode: 1, error: { code: 'provider-not-authenticated', message: 'x' } }))
    const recovered = setup([expired, reply(result())])
    expect((await recovered.provider.run(request())).error).toBeUndefined()
    expect(JSON.stringify(recovered.requests[1])).toContain('fresh-token')

    const lost = setup([expired, expired])
    expect((await lost.provider.run(request())).error?.code).toBe('provider-not-authenticated')
    expect(lost.bridge.restage).toHaveBeenCalledTimes(1)
    expect(lost.close).toHaveBeenCalledTimes(2)
  })

  it('opens nothing without a login', async () => {
    const stage: CredentialResult = {
      available: false, reason: 'missing', detail: 'No login.', remediation: 'Run it.'
    }
    const t = setup([], { stage })
    expect((await t.provider.run(request())).error).toEqual({
      code: 'provider-not-authenticated', message: 'No login. Run it.'
    })
    expect(t.opened).toEqual([])
    expect(await t.provider.detect()).toMatchObject({ authStatus: 'missing', authDetail: 'No login.' })
  })

  it('reports cancellation, timeout and memory kills, and always closes', async () => {
    const untilAborted: Guest = (_r, opts) =>
      new Promise((resolve) => {
        opts.signal!.addEventListener('abort', () => resolve({ status: 'cancelled', exitCode: null }))
      })
    const t = setup([
      untilAborted,
      untilAborted,
      async () => ({ status: 'timed-out', exitCode: null }),
      async () => ({ status: 'resource-killed', exitCode: null })
    ])
    const abort = new AbortController()
    setTimeout(() => abort.abort(), 10)
    expect((await t.provider.run(request({ signal: abort.signal }))).error?.code).toBe('cancelled')
    setTimeout(() => void t.provider.cancel(), 10)
    expect((await t.provider.run(request())).error?.code).toBe('cancelled')
    expect(await t.provider.run(request())).toMatchObject({ timedOut: true, error: { code: 'cancelled' } })
    expect((await t.provider.run(request())).error?.message).toMatch(/memory/)
    expect(t.close).toHaveBeenCalledTimes(4)
  })

  it('returns the result even when the guest cannot be removed', async () => {
    const t = setup([reply(result())])
    t.close.mockRejectedValueOnce(new Error('stuck'))
    expect((await t.provider.run(request())).exitCode).toBe(0)
    expect(t.onTeardownError).toHaveBeenCalledTimes(1)
  })

  it('refuses Codex for reviews only, with the real reason', async () => {
    const openSession = vi.fn(async () => { throw new Error('opened') })
    const bridge = {
      stage: async () => credentials(), restage: async () => credentials(), allowedHosts: () => []
    } satisfies CredentialBridge
    const create = (phase: 'build' | 'review') =>
      new SandboxedProvider({
        id: 'codex', hostRegistry: new CliAgentRegistry({ codex: new FakeProvider() }),
        bridge, openSession, phase
      })
    const agent = { provider: 'codex', model: 'm' } as AgentConfig
    expect(isAgentCallable(agent, { codex: await create('build').detect() }).ok).toBe(true)
    expect(isAgentCallable(agent, { codex: await create('review').detect() })).toMatchObject({
      ok: false, reason: expect.stringContaining('cannot run commands in a sandboxed review')
    })
    expect(await create('review').run(request())).toMatchObject({ error: { code: 'no-provider' } })
    expect(openSession).not.toHaveBeenCalled()
    await expect(create('build').run(request({ mode: 'write' }))).rejects.toThrow('opened')
  })

  it('uses the login of this machine without copying it', async () => {
    const t = setup([reply(result())], { login: 'host', driverId: 'local', unsandboxed: true })
    expect(await t.provider.run(request({ mode: 'write' }))).toMatchObject({ exitCode: 0 })
    expect(await t.provider.detect()).toMatchObject({ installed: true })
    expect(t.bridge.stage).not.toHaveBeenCalled()
    expect(t.opened[0]!.allowedHosts).toEqual([])
    expect(t.requests[0]).toMatchObject({ credentials: { files: [], env: {} } })
  })

  it.each([
    ['host', 'fake'],
    ['staged', 'local']
  ] as const)('never uses a %s login with the %s backend', async (login, driverId) => {
    const t = setup([reply(result())], { login, driverId })
    await expect(t.provider.run(request({ mode: 'write' }))).rejects.toThrow(/does not fit/)
    expect(t.requests).toEqual([])
    expect(t.close).toHaveBeenCalled()
  })

  it('replaces every real provider in the run registry', () => {
    const registry = createSandboxedRegistry({
      hostRegistry: new CliAgentRegistry(),
      bridge: {} as CredentialBridge,
      openSession: async () => { throw new Error('unused') }
    })
    for (const id of ['claude-code', 'antigravity', 'codex', 'opencode'] as const) {
      expect(registry.get(id)).toBeInstanceOf(SandboxedProvider)
      expect(registry.get(id).id).toBe(id)
    }
  })
})
