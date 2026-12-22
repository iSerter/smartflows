import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { describe, expect, it, vi } from 'vitest'
import { SandboxUnavailableError } from '../../sandbox/drivers/unavailable'
import { fakeShellResult } from '../../sandbox/drivers/fake'
import { SandboxTeardownError } from '../../sandbox/types'
import type { GateFailure } from './contracts'
import { DependencySetupError } from './setup'
import {
  REPORT, answer, failed, primaryCheckout, setupBuilder, type GuestAgent
} from './testing/builderFixture'
import { SLUG, installLandingFixture, put, sh, taskDir } from './testing/landingFixture'

installLandingFixture()

const partial =
  (outcome: ReturnType<GuestAgent>): GuestAgent =>
  ({ write }) => {
    write('src/partial.ts', 'partial\n')
    return outcome
  }

describe('createBuilderInvoker failures', () => {
  it.each([
    ['a timeout seen by the host', { status: 'timed-out' as const }, 'timed-out', /exceeded 1200s/],
    ['a timeout seen by the guest', answer({ exitCode: 143, timedOut: true }), 'timed-out', /exceeded/],
    ['a memory kill', { status: 'resource-killed' as const }, 'failed', /memory limit/]
  ])('keeps partial work after %s but does not complete the attempt', async (_name, end, status, text) => {
    const t = await setupBuilder([partial(end)])
    const outcome = await t.build()
    expect(outcome).toMatchObject({
      ok: false,
      reason: 'resource-limit',
      repairable: false,
      message: expect.stringMatching(text),
      evidencePaths: ['T01/build-01.json']
    })
    const [record] = t.records().build
    expect(record).toMatchObject({ status, report: null, errorMessage: expect.stringMatching(text) })
    expect(t.show(record!.checkpointRef, 'src/partial.ts')).toBe('partial')
    expect(t.driver.live.size).toBe(0)
    expect(t.leftovers()).toEqual([])
  })

  it.each([
    ['prose', { structuredOutput: undefined, text: 'All done!' }],
    ['a wrong shape', { structuredOutput: { summary: 'x' } }],
    ['a report that is empty once cleaned', { structuredOutput: { ...REPORT, summary: '\u001b[31m' } }]
  ])('returns a typed failure for %s instead of a report', async (_name, run) => {
    const t = await setupBuilder([partial(answer(run))])
    expect(await t.build()).toMatchObject({
      ok: false,
      reason: 'agent-unavailable',
      message: expect.stringContaining('tool-validation-failed'),
      evidencePaths: ['T01/build-01.json']
    })
    expect(t.records().build).toMatchObject([{ status: 'failed', report: null }])
    expect(t.calls).toHaveLength(1)
  })

  it('removes credentials from the stored report', async () => {
    const token = `ghp_${'a'.repeat(36)}`
    const t = await setupBuilder([
      () => answer({ structuredOutput: { ...REPORT, summary: `Used ${token}`, testsAdded: [token] } })
    ])
    await t.build()
    const file = fs.readFileSync(path.join(taskDir, 'data/04-implementation/T01/build-01.json'), 'utf-8')
    expect(file).not.toContain(token)
    expect(file).toContain('Used [REDACTED]')
  })

  it('stops at once when the user aborts, without a record or checkpoint', async () => {
    const abort = new AbortController()
    const t = await setupBuilder([
      async ({ write, opts }) => {
        write('src/partial.ts', 'partial\n')
        abort.abort()
        await new Promise((resolve) => opts.signal.addEventListener('abort', resolve, { once: true }))
        return answer()
      }
    ])
    const before = primaryCheckout()
    const stopped = { ok: false, reason: 'stopped', repairable: false }
    expect(await t.build({ signal: abort.signal })).toMatchObject(stopped)
    expect(await t.build({ signal: abort.signal })).toMatchObject(stopped)
    expect(t.calls).toHaveLength(1)
    expect(t.records().build).toEqual([])
    expect((await t.git.listCheckpoints(SLUG)).size).toBe(0)
    expect(t.driver.live.size).toBe(0)
    expect(t.leftovers()).toEqual([])
    expect(primaryCheckout()).toEqual(before)
  })

  it('stops when the abort arrives during setup', async () => {
    const abort = new AbortController()
    const t = await setupBuilder([], {
      options: {
        provisionDependencies: async ({ signal }) => {
          abort.abort()
          signal.throwIfAborted()
        }
      }
    })
    expect(await t.build({ signal: abort.signal })).toMatchObject({ ok: false, reason: 'stopped' })
    expect(t.driver.specs).toEqual([])
    expect(t.leftovers()).toEqual([])
  })

  it('reports agent-unavailable when every agent ran out', async () => {
    const t = await setupBuilder([partial(failed('quota-exceeded', 'weekly limit'))], {
      config: { fallbacks: { 'claude-opus': [] } }
    })
    expect(await t.build()).toMatchObject({
      ok: false,
      reason: 'agent-unavailable',
      message: expect.stringMatching(/'claude-opus' stopped with quota-exceeded: weekly limit/),
      evidencePaths: []
    })
    expect(t.records().build).toEqual([])
    expect(t.leftovers()).toEqual([])
  })

  it('reports agent-unavailable without a sandbox when no login can be bridged', async () => {
    const t = await setupBuilder([])
    t.bridge.stage.mockResolvedValue({
      available: false, reason: 'missing', detail: 'No login.', remediation: 'Log in.'
    })
    expect(await t.build()).toMatchObject({ ok: false, reason: 'agent-unavailable' })
    expect(t.driver.specs).toEqual([])
  })

  it('records a crashed CLI as a failed attempt', async () => {
    const t = await setupBuilder([partial(answer({ exitCode: 2 }))])
    expect(await t.build()).toMatchObject({
      ok: false, reason: 'agent-unavailable', message: expect.stringContaining('subprocess-crashed')
    })
    expect(t.records().build).toMatchObject([{ status: 'failed' }])
  })

  it.each<[string, GuestAgent, RegExp]>([
    ['ends without a result', () => ({ exitCode: 1, stderr: 'boom' }), /without a result: boom/],
    ['answers another operation', () => ({ frames: [fakeShellResult()] }), /different operation/],
    [
      'reports an internal error',
      () => ({ frames: [{ t: 'error', protocol: 1, code: 'internal', message: 'disk full' }] }),
      /disk full/
    ],
    ['cannot be reached', () => { throw new Error('daemon is gone') }, /daemon is gone/]
  ])('rejects when the guest %s', async (_name, agent, text) => {
    const t = await setupBuilder([agent])
    await expect(t.build()).rejects.toThrow(text)
    expect(t.records().build).toEqual([])
    expect(t.driver.live.size).toBe(0)
    expect(t.leftovers()).toEqual([])
    expect(t.events.at(-1)).toMatchObject({ type: 'agent-run-finished', ok: false })
  })

  it('rejects when the session cannot open', async () => {
    const t = await setupBuilder([], {
      driver: { onOpen: () => { throw new SandboxUnavailableError('No image.', 'Build it.') } }
    })
    await expect(t.build()).rejects.toThrow(SandboxUnavailableError)
    expect(t.records().build).toEqual([])
    expect(t.leftovers()).toEqual([])
  })

  it('does not capture a tree that a surviving guest could still change', async () => {
    const t = await setupBuilder([partial(answer())], { driver: { failTeardowns: 1 } })
    await expect(t.build()).rejects.toThrow(SandboxTeardownError)
    expect(t.audit).not.toHaveBeenCalled()
    expect(t.records().build).toEqual([])
  })

  it('refuses a provider that runs outside the sandbox', async () => {
    const provider = new FakeProvider([{ output: REPORT }])
    const t = await setupBuilder([], {
      options: { createRegistry: () => new CliAgentRegistry({ 'claude-code': provider }) }
    })
    // The default providers would look for real CLIs on this machine.
    vi.spyOn(CliAgentRegistry.prototype, 'detectAll').mockResolvedValue({} as never)
    try {
      await expect(t.build()).rejects.toThrow(/outside the sandbox/)
    } finally {
      vi.restoreAllMocks()
    }
    expect(provider.calls).toEqual([])
    expect(t.leftovers()).toEqual([])
  })

  it('installs dependencies before its own session and starts without them only for a repair', async () => {
    const live: number[] = []
    const setupFailure: GateFailure = {
      ok: false, reason: 'checks-failed', message: 'install failed', evidencePaths: [], repairable: true
    }
    let broken: GateFailure | null = null
    const t: Awaited<ReturnType<typeof setupBuilder>> = await setupBuilder(
      [
        ({ file }) => answer({ exitCode: fs.existsSync(file('node_modules/x')) ? 0 : 9 }),
        ({ agent, context }) => {
          expect(agent.prompt).toContain('install failed')
          expect(context('prior-failures.md')).toBeDefined()
          return answer()
        }
      ],
      {
        options: {
          provisionDependencies: async ({ dir, treeSha }) => {
            expect(treeSha).toBe(t.baseTreeSha)
            live.push(t.driver.live.size)
            if (broken) {
              const result = {
                command: 'pnpm i', status: 'failed' as const, exitCode: 1, durationMs: 1, outputTail: ''
              }
              throw new DependencySetupError(broken, result, { imageDigest: null, unsandboxed: false })
            }
            put('node_modules/x', 'x', dir)
          }
        }
      }
    )
    expect(await t.build()).toMatchObject({ ok: true })
    // Broken by an earlier attempt: only the next builder can repair it, so it starts anyway.
    broken = setupFailure
    expect(await t.build({ cause: 'check-repair', feedback: 'Fix it' })).toMatchObject({ ok: true })
    broken = { ...setupFailure, repairable: false }
    expect(await t.build()).toEqual(broken)
    expect(live).toEqual([0, 0, 0])
    expect(t.leftovers()).toEqual([])
  })

  it('refuses a plan that changed after approval', async () => {
    const t = await setupBuilder([])
    put('02-master-plan.md', '# Another plan\n', taskDir)
    expect(await t.build()).toMatchObject({ ok: false, reason: 'approval-changed' })
    expect(t.driver.specs).toEqual([])
    expect(sh(['for-each-ref', 'refs/smartflows'])).toBe('')
  })
})
