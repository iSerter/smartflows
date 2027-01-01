import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildId } from '../buildInfo'
import type { BatchCostPreview } from '../engine/configLoader'
import { createEngine, node, setupEngine, writeConfig } from '../engine/implementation/testing/fixtures'
import { SLUG, installLandingFixture, put, repo, sh, tmp } from '../engine/implementation/testing/landingFixture'
import { loadManifest, saveManifestUnsafe } from '../engine/locks'
import { runCli } from './bin'
import {
  delegateLongAction,
  describeImplementation,
  describeSandbox,
  describeSplit,
  mergeLines,
  nextCommand,
  registerImplementCommands,
  runAction,
  shellQuote,
  withInterrupts,
  type CliContext
} from './implementCommands'

// Many tests run a complete build with fake agents, which is slow on a busy machine.
vi.setConfig({ testTimeout: 120_000 })
installLandingFixture()

type Fixture = Awaited<ReturnType<typeof setupEngine>>

function harness(t: Pick<Fixture, 'engine'>, over: Partial<CliContext> = {}) {
  const out: string[] = []
  const warn: string[] = []
  const confirmed: Array<{ preview: BatchCostPreview; autoYes?: boolean }> = []
  const signals = new EventEmitter()
  const state = { exitCode: 0 }
  const program = new Command().exitOverride().option('--direct', '', false)
  const ctx: CliContext = {
    repoRoot: () => repo,
    direct: () => Boolean(program.opts().direct),
    createEngine: () => t.engine,
    confirm: async (preview, autoYes) => {
      confirmed.push({ preview, autoYes })
    },
    ask: async () => null,
    spawnDetached: () => {
      throw new Error('Must not detach')
    },
    signals,
    out: (l) => out.push(l),
    warn: (l) => warn.push(l),
    setExitCode: (code) => {
      state.exitCode = code
    },
    pollMs: 5,
    ...over
  }
  registerImplementCommands(program, ctx)
  for (const c of program.commands) c.exitOverride().configureOutput({ writeErr: () => {} })
  const run = async (...args: string[]): Promise<number> => {
    state.exitCode = 0
    out.length = 0
    warn.length = 0
    await program.parseAsync(['node', 'smartflows', ...args])
    return state.exitCode
  }
  return { ctx, run, out, warn, confirmed, signals, state, text: () => out.join('\n') }
}

/** A server that records requests. `reply` decides on the answer. */
async function startServer(
  reply: (action: string, body: any, res: http.ServerResponse) => unknown,
  serverBuildId: string = buildId
): Promise<{ requests: Array<{ action: string; body: any }>; close: () => void }> {
  const requests: Array<{ action: string; body: any }> = []
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const action = /\/actions\/([^/]+)$/.exec(req.url ?? '')?.[1]
      if (!action) return void res.end(JSON.stringify({ ok: true, service: 'smartflows', buildId: serverBuildId }))
      const body = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
      requests.push({ action, body })
      const result = reply(action, body, res)
      if (result !== undefined) res.end(JSON.stringify(result))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }
  put('.smartflows/server.token', 'token-1234567890\n', path.join(tmp, 'home'))
  const file = path.join(repo, 'smartflows.json')
  const config = JSON.parse(fs.readFileSync(file, 'utf-8'))
  fs.writeFileSync(file, JSON.stringify({ ...config, server: { host: '127.0.0.1', port } }))
  const close = (): void => {
    server.closeAllConnections()
    server.close()
  }
  closers.push(close)
  return { requests, close }
}

const closers: Array<() => void> = []
beforeEach(() => {
  process.exitCode = undefined
})
afterEach(() => {
  closers.splice(0).forEach((close) => close())
  process.exitCode = undefined
  vi.restoreAllMocks()
})

const own = (id: string): [string, string] => [`src/${id}.ts`, `${id}\n`]

describe('implement', () => {
  it('shows the cost, asks, builds and prints merge commands without merging', async () => {
    const t = await setupEngine()
    put('src/T01.ts', 'my draft\n')
    const h = harness(t)
    const head = sh(['rev-parse', 'HEAD'])
    expect(await h.run('--direct', 'implement', SLUG)).toBe(0)
    expect(h.confirmed).toMatchObject([{ preview: { action: 'implement' }, autoYes: false }])
    const { minRuns, maxRuns } = h.confirmed[0]!.preview
    expect(minRuns).toBeLessThan(maxRuns!)
    expect(h.warn.join('\n')).toContain(`at least ${minRuns}, at worst ${maxRuns}`)
    expect(h.warn.join('\n')).toMatch(/Uncommitted changes .* src\/T01\.ts/)
    expect(h.text()).toContain('Ready to merge: smartflows/demo')
    expect(h.text()).toContain(`git -C '${repo}' merge --no-ff -m 'Merge smartflows/demo' '${t.tip()}'`)
    expect(sh(['rev-parse', 'HEAD'])).toBe(head)

    // Nothing is left, so nothing is asked.
    h.confirmed.length = 0
    expect(await h.run('--direct', 'implement', SLUG, '--resume')).toBe(0)
    expect(h.confirmed).toEqual([])
  })

  it('points to the pull request for a GitHub task', async () => {
    const t = await setupEngine({ worktree: true, subtasks: [node('T01', 0)] })
    const h = harness(t)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(0)
    expect(h.text()).toContain(`cd '${repo}' && gh pr merge 'smartflows/demo' --merge`)
    expect(h.text()).not.toContain('git -C')
  })

  it('refuses invalid combinations before it asks', async () => {
    const t = await setupEngine()
    const h = harness(t)
    const refuse = (message: RegExp, ...args: string[]) =>
      expect(h.run('--direct', 'implement', SLUG, ...args)).rejects.toThrow(message)
    await refuse(/--fresh needs --subtask/, '--fresh')
    await refuse(/not both/, '--fresh', '--resume', '--subtask', 'T01')
    await refuse(/Invalid --wave '1x'/, '--wave', '1x')
    await refuse(/Invalid --wave '-1'/, '--wave', '-1')
    await refuse(/no wave 9/, '--wave', '9')
    await refuse(/Unknown subtask 'T99'/, '--subtask', 'T99')
    await refuse(/depends on T02, T03/, '--subtask', 'T04')
    await refuse(/belongs to wave 0/, '--subtask', 'T01', '--wave', '1')
    await refuse(/Unknown agent 'nobody'/, '--builder', 'nobody')
    await refuse(/Invalid --sandbox 'vmware'/, '--sandbox', 'vmware')
    const manifest = loadManifest(t.taskDir)
    manifest.approval!.status = 'APPROVED_AUTO'
    saveManifestUnsafe(t.taskDir, manifest)
    await refuse(/A human has to approve/)
    expect(h.confirmed).toEqual([])
    expect(t.log).toEqual([])
  })

  it('starts nothing when the batch is not confirmed, also with --detach', async () => {
    const t = await setupEngine()
    const h = harness(t, {
      confirm: async () => {
        throw new Error('Pass --yes')
      }
    })
    await expect(h.run('--direct', 'implement', SLUG)).rejects.toThrow('Pass --yes')
    await expect(h.run('implement', SLUG, '--detach')).rejects.toThrow('Pass --yes')
    expect(t.log).toEqual([])
    expect(t.records().run).toEqual([])
  })

  it('exits 42 with the reason and the fix when the sandbox is unavailable', async () => {
    const t = await setupEngine()
    const h = harness(t)
    expect(await h.run('--direct', 'implement', SLUG, '--sandbox', 'docker')).toBe(42)
    expect(h.text()).toContain('Paused (sandbox-unavailable)')
    expect(h.text()).toContain('doctor')
    expect(h.confirmed).toEqual([])
  })

  it('never takes --yes as the consent to build on this machine', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    const args = ['--direct', 'implement', SLUG, '--sandbox', 'local', '--yes']
    const h = harness(t)
    expect(await h.run(...args)).toBe(42)
    expect(h.text()).toMatch(/Paused \(local-consent\)[\s\S]*allow-local demo/)
    expect(await harness(t, { ask: async () => false }).run(...args)).toBe(42)
    expect(t.log).toEqual([])
    expect(h.confirmed).toEqual([])

    const asked: string[] = []
    const yes = harness(t, { ask: async (q) => asked.push(q) > 0 })
    expect(await yes.run(...args)).toBe(0)
    expect(asked).toEqual([expect.stringMatching(/without a sandbox[\s\S]*Build on this machine\?$/)])
  })

  it('records the consent with allow-local', async () => {
    const t = await setupEngine({ implementation: { sandbox: { backend: 'local' } } })
    const h = harness(t)
    expect(await h.run('--direct', 'allow-local', SLUG)).toBe(0)
    expect(t.engine.getMissingLocalConsent(SLUG)).toBeNull()
  })

  it('prints evidence and a next command that solves the pause', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0, [], { ownedPaths: ['AGENTS.md'] })],
      build: ({ write }) => write('AGENTS.md', 'new rules\n')
    })
    const h = harness(t)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(42)
    expect(h.text()).toMatch(/Paused \(protected-path, T01\)/)
    const file = /Evidence: (.+)/.exec(h.text())![1]!
    expect(fs.existsSync(file)).toBe(true)
    expect(h.text()).toContain(`ack-protected-paths ${SLUG} --subtask T01`)

    // The engine shut down with the command, so a new one answers.
    const status = await t.engine.getTaskStatus(SLUG)
    expect(status.state.badge).toBe('IMPLEMENTATION_PAUSED')
    await expect(
      h.run('--direct', 'ack-protected-paths', SLUG, '--subtask', 'T01', '--path', 'CLAUDE.md')
    ).rejects.toThrow(/Not among them/)
    expect(await h.run('--direct', 'ack-protected-paths', SLUG, '--subtask', 'T01')).toBe(0)
    expect(h.text()).toContain('Accepted for T01: AGENTS.md')
  })

  it('exits 42 for an invalidated plan, and asks nothing while it is open', async () => {
    const t = await setupEngine({
      build: ({ scopeId, write }) => {
        write(...own(scopeId))
        return {
          escalation: {
            findingIds: [], evidence: 'The API \u001b[31mdoes not exist.', affectedHeadings: [], proposedPlanDelta: 'Use another.'
          }
        }
      }
    })
    const h = harness(t)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(42)
    expect(h.text()).toContain('Plan invalidated (E01, raised by T01)')
    expect(h.text()).not.toContain('\u001b')
    expect(h.text()).toContain(`master ${SLUG} --from-escalation`)
    expect(fs.existsSync(/Evidence: (.+)/.exec(h.text())![1]!)).toBe(true)

    h.confirmed.length = 0
    expect(await h.run('--direct', 'implement', SLUG, '--resume')).toBe(42)
    expect(h.confirmed).toEqual([])
    await expect(
      h.run('--direct', 'dismiss-escalation', SLUG, 'E01', '--rationale', 'short')
    ).rejects.toThrow(/at least 20/)
    expect(
      await h.run('--direct', 'dismiss-escalation', SLUG, 'E01', '--rationale', 'The API exists since version 2.')
    ).toBe(0)
    expect((await t.engine.getTaskStatus(SLUG)).state.badge).toBe('IMPLEMENTATION_PAUSED')
  })
})

describe('interrupts', () => {
  it('stops cleanly on the first and removes sandboxes on the second', async () => {
    let onBuild: () => Promise<void> = async () => {}
    const t = await setupEngine({
      build: async ({ scopeId, write, signal }) => {
        write(...own(scopeId))
        await onBuild()
        if (signal.aborted) throw new Error('aborted')
      }
    })
    const h = harness(t)
    const stop = vi.spyOn(t.engine, 'stopImplementation')
    const shutdown = vi.spyOn(t.engine, 'shutdown')
    onBuild = async () => {
      h.signals.emit('SIGINT')
      await stop.mock.results[0]!.value
      expect(shutdown).not.toHaveBeenCalled()
    }
    expect(await h.run('--direct', 'implement', SLUG)).toBe(42)
    expect(h.text()).toMatch(/Paused \(stopped/)
    expect(t.records().build).toHaveLength(1)
    expect(shutdown).toHaveBeenCalledTimes(1)
    expect(h.signals.listenerCount('SIGINT') + h.signals.listenerCount('SIGTERM')).toBe(0)
  })

  it('aborts on the second interrupt and leaves no sandbox', async () => {
    let onBuild: (signal: AbortSignal) => Promise<void> = async () => {}
    const t = await setupEngine({ build: ({ signal }) => onBuild(signal) })
    const h = harness(t)
    onBuild = async (signal) => {
      const aborted = new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
      h.signals.emit('SIGTERM')
      h.signals.emit('SIGINT')
      await aborted
    }
    expect(await h.run('--direct', 'implement', SLUG)).toBe(42)
    expect(h.text()).toContain('Cancelled')
    expect(t.driver.live.size).toBe(0)
    expect((await t.engine.getTaskStatus(SLUG)).state.inFlightRuns).toEqual([])
  })

  it('treats "nothing to stop" as the second interrupt, and gives up when cleanup fails', async () => {
    const signals = new EventEmitter()
    const second = vi.fn(async () => {
      throw new Error('Not cleaned up')
    })
    const work = withInterrupts(signals, { first: async () => false, second }, () => new Promise(() => {}))
    signals.emit('SIGINT')
    await expect(work).rejects.toThrow('Not cleaned up')
    expect(second).toHaveBeenCalledTimes(1)
    expect(signals.listenerCount('SIGINT')).toBe(0)
  })
})

describe('delegation', () => {
  it('sends the fields of the server API and reports the final result', async () => {
    const t = await setupEngine()
    const server = await startServer(() => ({
      ok: true,
      result: {
        outcome: 'ready-to-merge', reasons: [], escalations: [], warnings: [], runId: 'run-01',
        branch: 'smartflows/demo', baseSha: 'a'.repeat(40), tipSha: 'b'.repeat(40), unsandboxed: false
      }
    }))
    const h = harness(t)
    const code = await h.run(
      'implement', SLUG, '--wave', '0', '--subtask', 'T01', '--builder', 'claude-opus',
      '--sandbox', 'fake', '--resume', '--note', 'Be brief.'
    )
    expect(code).toBe(0)
    expect(server.requests).toEqual([
      {
        action: 'implement',
        body: {
          wave: 0, subtaskId: 'T01', builder: 'claude-opus', sandbox: 'fake', resume: true, fresh: false,
          note: 'Be brief.', repoRoot: repo, wait: true
        }
      }
    ])
    expect(h.text()).toContain('b'.repeat(40))
    expect(t.log).toEqual([])
  })

  it('maps every pause to 42 and a refusal to an error', async () => {
    const t = await setupEngine()
    let answer: unknown
    await startServer(() => answer)
    const h = harness(t)
    const base = { reasons: [], escalations: [], warnings: [], branch: null, tipSha: null }
    for (const over of [
      { outcome: 'paused', reasons: [{ reason: 'checks-failed', scopeId: 'T01', message: 'Red.', evidencePaths: ['T01/check-01.json'] }] },
      { outcome: 'escalated', escalations: [{ id: 'E01', scopeId: 'T01', evidence: 'Wrong.' }] },
      { outcome: 'cancelled' }
    ]) {
      answer = { ok: true, result: { ...base, ...over } }
      expect(await h.run('implement', SLUG)).toBe(42)
      expect(h.text()).toContain('Next: ')
    }
    answer = { ok: false, error: 'Another command is running.' }
    await expect(h.run('implement', SLUG)).rejects.toThrow('Another command is running.')
  })

  it('never falls back to a second run after the server took the request', async () => {
    const t = await setupEngine()
    await startServer((_action, _body, res) => {
      res.destroy()
    })
    await expect(harness(t).run('implement', SLUG)).rejects.toThrow(/may still run there/)
    expect(t.log).toEqual([])
  })

  it('runs here when no server is online', async () => {
    const t = await setupEngine()
    const server = await startServer(() => ({ ok: true }))
    server.close()
    expect(
      await delegateLongAction({
        config: t.engine.getProjectConfig(), repoRoot: repo, slug: SLUG, action: 'implement', payload: {}
      })
    ).toEqual({ delegated: false })
  })

  it('refuses a server with another or no build ID, and only that one', async () => {
    const t = await setupEngine()
    const send = () =>
      delegateLongAction({
        config: t.engine.getProjectConfig(), repoRoot: repo, slug: SLUG, action: 'implement', payload: {}
      })
    const current = await startServer(() => ({ ok: true, result: 'done' }))
    expect(await send()).toEqual({ delegated: true, data: 'done' })
    current.close()
    for (const id of ['other', null]) {
      const server = await startServer(() => ({ ok: true, result: 'done' }), id as never)
      await expect(send()).rejects.toThrow(/from another build/)
      await expect(harness(t).run('check', SLUG)).rejects.toThrow(/from another build/)
      expect(server.requests).toEqual([])
      server.close()
    }
  })

  it('writes the stop request itself when the server was rebuilt during the run', async () => {
    const t = await setupEngine()
    const h = harness(t)
    const stop = vi.spyOn(t.engine, 'stopImplementation').mockResolvedValue({ stopping: true } as never)
    let health = buildId
    const requests: string[] = []
    const server = http.createServer((req, res) => {
      const action = /\/actions\/([^/]+)$/.exec(req.url ?? '')?.[1]
      req.resume()
      if (!action) return void res.end(JSON.stringify({ ok: true, service: 'smartflows', buildId: health }))
      requests.push(action)
      health = 'rebuilt'
      h.signals.emit('SIGINT')
      setTimeout(() => h.signals.emit('SIGINT'), 100)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    closers.push(() => {
      server.closeAllConnections()
      server.close()
    })
    put('.smartflows/server.token', 'token-1234567890\n', path.join(tmp, 'home'))
    writeConfig({})
    const file = path.join(repo, 'smartflows.json')
    const config = JSON.parse(fs.readFileSync(file, 'utf-8'))
    const { port } = server.address() as { port: number }
    fs.writeFileSync(file, JSON.stringify({ ...config, server: { host: '127.0.0.1', port } }))
    expect(await h.run('implement', SLUG)).toBe(130)
    expect(requests).toEqual(['implement'])
    expect(stop).toHaveBeenCalledWith(SLUG)
    expect(h.warn.join('\n')).toContain('stops the run after its current step')
  })

  it('asks the server to stop first, then only lets go', async () => {
    const t = await setupEngine()
    const h = harness(t)
    const server = await startServer((action) => {
      if (action === 'implement') {
        h.signals.emit('SIGINT')
        return undefined
      }
      setImmediate(() => h.signals.emit('SIGINT'))
      return { ok: true, result: { stopping: true } }
    })
    expect(await h.run('implement', SLUG)).toBe(130)
    expect(server.requests.map((r) => r.action)).toEqual(['implement', 'stop-implementation'])
    expect(h.warn.join('\n')).toContain('The server goes on')
    expect(t.log).toEqual([])
  })

  it('delegates checks and decisions', async () => {
    const t = await setupEngine()
    const state = { decision: { kind: 'ack-protected-paths', paths: ['AGENTS.md'] }, stopping: true }
    const check = { passed: false, scopeId: 'W0', source: 'integration-tip', commands: ['lint'], message: 'Red.', recordPath: null }
    const server = await startServer((action) => ({ ok: true, result: action === 'check' ? check : state }))
    const h = harness(t)
    expect(await h.run('check', SLUG, '--wave', '0')).toBe(1)
    await h.run('stop', SLUG)
    await h.run('ack-protected-paths', SLUG, '--subtask', 'T01', '--path', 'AGENTS.md')
    await h.run('ack-baseline', SLUG)
    await h.run('dismiss-escalation', SLUG, 'E01', '--rationale', 'why')
    const target = { repoRoot: repo, wait: true }
    expect(server.requests).toEqual([
      { action: 'check', body: { wave: 0, ...target } },
      { action: 'stop-implementation', body: target },
      { action: 'ack-protected-paths', body: { subtaskId: 'T01', paths: ['AGENTS.md'], ...target } },
      { action: 'ack-baseline', body: target },
      { action: 'dismiss-escalation', body: { escalationId: 'E01', rationale: 'why', ...target } }
    ])
  })
})

describe('--detach', () => {
  const child = () => Object.assign(new EventEmitter(), { pid: 4242 })

  it('returns once the background run is recorded', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    let background: Promise<unknown> | undefined
    const h = harness(t, {
      spawnDetached: () => {
        background = t.engine.runImplement({ slug: SLUG })
        return child() as never
      }
    })
    expect(await h.run('implement', SLUG, '--detach', '--yes')).toBe(0)
    expect(h.confirmed).toMatchObject([{ autoYes: true }])
    expect(JSON.parse(h.text())).toMatchObject({ detached: true, pid: 4242, slug: SLUG })
    expect(t.records().run).toHaveLength(1)
    await background
  })

  it('waits for a new run record, not for the one of an earlier run', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0), node('T02', 1, ['T01'])] })
    await t.engine.runImplement({ slug: SLUG, wave: 0 })
    let background: Promise<unknown> | undefined
    const h = harness(t, {
      spawnDetached: () => {
        setTimeout(() => {
          background = t.engine.runImplement({ slug: SLUG })
        }, 100)
        return child() as never
      }
    })
    expect(await h.run('implement', SLUG, '--detach', '--yes')).toBe(0)
    expect(t.records().run).toHaveLength(2)
    await background
  })

  it('passes on the exit code and log of a run that ends at once', async () => {
    const t = await setupEngine()
    const h = harness(t, {
      spawnDetached: (logFile) => {
        fs.writeFileSync(logFile, 'Paused (agent-unavailable): no login')
        const c = child()
        setImmediate(() => c.emit('exit', 42))
        return c as never
      }
    })
    expect(await h.run('implement', SLUG, '--detach')).toBe(42)
    expect(h.text()).toContain('agent-unavailable')
  })
})

describe('check, stop and run', () => {
  it('exits 0 only for passing checks and shows the evidence of failed ones', async () => {
    let red = false
    const t = await setupEngine({ subtasks: [node('T01', 0)], shell: () => (red ? 1 : 0) })
    const shutdown = vi.spyOn(t.engine, 'shutdown').mockResolvedValue(true)
    const h = harness(t)
    await expect(h.run('--direct', 'check', SLUG)).rejects.toThrow(/Nothing was built yet/)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(0)
    expect(await h.run('--direct', 'check', SLUG, '--subtask', 'T01')).toBe(0)
    expect(h.text()).toContain('PASSED')
    red = true
    expect(await h.run('--direct', 'check', SLUG, '--subtask', 'T01')).toBe(1)
    expect(h.text()).toContain('FAILED')
    expect(fs.existsSync(/Evidence: (.+)/.exec(h.text())![1]!)).toBe(true)
    expect(shutdown).toHaveBeenCalledTimes(4)
    await expect(h.run('--direct', 'check', SLUG, '--wave', '0', '--subtask', 'T01')).rejects.toThrow(/not both/)
  })

  it('says so when there is nothing to stop, and creates nothing for an unknown task', async () => {
    const t = await setupEngine()
    const h = harness(t)
    expect(await h.run('--direct', 'stop', SLUG)).toBe(0)
    expect(h.text()).toContain('No implementation')
    await expect(h.run('--direct', 'stop', 'unknown')).rejects.toThrow(/does not exist/)
    expect(fs.existsSync(path.join(repo, 'tasks', 'unknown'))).toBe(false)
  })

  it('stops directly when the server is from another build', async () => {
    const t = await setupEngine()
    const server = await startServer(() => ({ ok: true, result: { stopping: true } }), 'other')
    const stop = vi.spyOn(t.engine, 'stopImplementation')
    const h = harness(t)
    expect(await h.run('stop', SLUG)).toBe(0)
    expect(stop).toHaveBeenCalledWith(SLUG)
    expect(server.requests).toEqual([])
  })

  it('confirms before `run` builds, and builds only then', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    const refused = harness(t, {
      confirm: async () => {
        throw new Error('Pass --yes')
      }
    })
    await expect(runAction(refused.ctx, SLUG, {}, () => {})).rejects.toThrow('Pass --yes')
    await expect(runAction(refused.ctx, SLUG, { detach: true }, () => {})).rejects.toThrow('Pass --yes')
    expect(t.log).toEqual([])
    const h = harness(t)
    await runAction(h.ctx, SLUG, { yes: true }, () => {})
    expect(h.confirmed).toMatchObject([{ preview: { action: 'implement' }, autoYes: true }])
    expect(h.state.exitCode).toBe(0)
    expect(h.text()).toContain('[READY_TO_MERGE]')
    expect(h.text()).toContain('merge --no-ff')
  })
})

describe('start text', () => {
  it('shows place, runs, builders and chain before the consent, also without a terminal', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0), node('T02', 1, ['T01'])] })
    const lines: string[] = []
    const h = harness(t, { out: (l) => lines.push(l), warn: (l) => lines.push(l) })
    expect(await h.run('--direct', 'implement', SLUG, '--sandbox', 'local', '--yes')).toBe(42)
    const text = lines.join('\n')
    const order = [
      /on this machine/, /Branch: smartflows\/demo · copies under /, /Runs: at least \d+, at worst \d+/,
      /T01 \(wave 0\): \S+ \(.+\) · default/, /Longest dependency chain: T01 → T02/, /Paused \(local-consent\)/
    ].map((pattern) => text.search(pattern))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(t.log).toEqual([])

    const asked: number[] = []
    const prompted = harness(t, {
      warn: (l) => lines.push(l),
      ask: async () => {
        asked.push(lines.length)
        return false
      }
    })
    lines.length = 0
    await prompted.run('--direct', 'implement', SLUG, '--sandbox', 'local')
    expect(lines.slice(0, asked[0]).join('\n')).toContain('Longest dependency chain')
  })
})

describe('status text', () => {
  const ref = { repoRoot: process.cwd(), slug: SLUG, taskDir: '/tmp/task' }
  const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString()

  it('shows activity, silence, builder, folder, flaky checks and the verified commit', () => {
    const activity = (lastActivityAt: string) => ({
      phase: 'building', agentId: 'opus', agentRunId: 'r1', startedAt: ago(20), lastActivityAt
    })
    const subtask = (subtaskId: string, last: string) => ({
      subtaskId, status: 'in-progress', activity: activity(last)
    })
    const state = {
      implementation: {
        started: true,
        readyToMerge: false,
        branch: 'smartflows/demo',
        landedSubtaskIds: [],
        subtasks: [subtask('T01', ago(1)), subtask('T02', ago(6))],
        waves: [{
          wave: 0, status: 'open', subtaskIds: ['T01', 'T02'],
          flakyChecks: [{ scopeId: 'W0', command: 'pnpm test\u001b[2J', files: ['a.test.ts'], recordPath: 'checks/c.json' }]
        }],
        openEscalations: [],
        pause: null,
        warnings: [],
        activeBuilder: 'opus',
        workDir: '/home/work/abc',
        lastVerifiedCommitSha: 'f'.repeat(40)
      }
    }
    const text = describeImplementation(ref, state as never).join('\n')
    expect(text).toMatch(/T01: building · opus · for 20m \d+s · last output 1m \d+s ago/)
    expect(text).toMatch(/No output from T02 for 6m/)
    expect(text).not.toMatch(/No output from T01/)
    expect(text).toContain('may be thinking, or the machine may have slept')
    expect(text).toContain('Builder: opus')
    expect(text).toContain('copies under /home/work/abc')
    expect(text).toContain('Flaky check in W0: `pnpm test[2J`')
    expect(text).toContain(`can still be merged: ${'f'.repeat(40)}`)
    const ready = { implementation: { ...state.implementation, readyToMerge: true } }
    expect(describeImplementation(ref, ready as never).join('\n')).not.toContain('can still be merged')
  })

  it('lists the chain and the manual work, without control codes', () => {
    const manualWork = [{ path: '.claude/x\u001b[31m', instructions: 'Add it.\nThen check.' }]
    const split = describeSplit({
      subtasks: [{ id: 'T01', dependsOn: [] }, { id: 'T02', dependsOn: ['T01'] }],
      manualWork
    }).join('\n')
    expect(split).toContain('Longest dependency chain: T01 → T02 (2 of 2 subtask(s))')
    expect(split).toContain('.claude/x[31m: Add it.\n    Then check.')
    const merge = mergeLines({ repoRoot: '/r', branch: 'b', sha: 's', github: false, manualWork })
    expect(merge.join('\n')).toContain('To be done by hand')
  })
})

describe('open', () => {
  it('opens paused work and the finished branch, and leaves `implement --resume` working', async () => {
    let red = true
    const built: string[][] = []
    // Green for the baseline, which runs before the first build.
    const t: Fixture = await setupEngine({
      subtasks: [node('T01', 0)],
      shell: () => (red && built[0]!.some((l) => l.startsWith('build:')) ? 1 : 0)
    })
    built.push(t.log)
    // Each direct run ends with a shutdown, and this test runs several on one engine.
    vi.spyOn(t.engine, 'shutdown').mockResolvedValue(true)
    const h = harness(t)
    await expect(h.run('open', SLUG)).rejects.toThrow(/no integration branch yet/)
    await expect(h.run('open', SLUG, '--subtask', 'T01')).rejects.toThrow(/Nothing was built/)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(42)
    red = false
    expect(h.text()).toContain(`open ${SLUG} --subtask T01`)

    expect(await h.run('open', SLUG, '--subtask', 'T01')).toBe(0)
    expect(h.text()).toContain('A model wrote this code')
    const copy = /uncommitted changes: (.+)/.exec(h.text())![1]!
    expect(fs.existsSync(path.join(copy, 'src/T01.ts'))).toBe(true)
    expect(await h.run('open', SLUG, '--subtask', 'T01', '--remove')).toBe(0)
    expect(fs.existsSync(copy)).toBe(false)
    await h.run('open', SLUG, '--subtask', 'T01')

    const code = await h.run('--direct', 'implement', SLUG, '--resume')
    expect(code).toBe(0)
    expect(h.text()).toContain(`To try it first: smartflows -C`)
    const target = path.join(tmp, 'opened')
    expect(await h.run('open', SLUG, '--path', target)).toBe(0)
    expect(h.text()).toContain('Opened the integration branch')
    expect(fs.existsSync(path.join(target, 'src/T01.ts'))).toBe(true)
    expect(await h.run('--direct', 'implement', SLUG, '--resume')).toBe(0)
    expect(await h.run('open', SLUG, '--path', target, '--remove')).toBe(0)
    expect(fs.existsSync(target)).toBe(false)
  })

  it('prints the existing worktree of a GitHub task', async () => {
    const t = await setupEngine({ worktree: true, subtasks: [node('T01', 0)] })
    const h = harness(t)
    // Before the first build there is no run record, but the worktree is already there.
    expect(await h.run('open', SLUG)).toBe(0)
    expect(h.text()).toContain(`already has a worktree: ${t.root}`)
    expect(await h.run('--direct', 'implement', SLUG)).toBe(0)
    expect(await h.run('open', SLUG)).toBe(0)
    expect(h.text()).toContain(`already has a worktree: ${t.root}`)
  })
})

describe('text', () => {
  it('quotes every value of the merge commands for a POSIX shell', () => {
    const repoRoot = `/tmp/it's $(touch x) \`y\` "z"\n&& ls`
    const branch = `smartflows/a'b;c`
    for (const value of [repoRoot, branch, '', '-n']) {
      const printed = execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(value)}`], { encoding: 'utf-8' })
      expect(printed).toBe(value)
    }
    const local = mergeLines({ repoRoot, branch, sha: 'c'.repeat(40), github: false }).join('\n')
    const script = local.slice(local.indexOf('git -C'))
    const args = execFileSync('/bin/sh', ['-c', `git() { printf '%s\\0' "$@"; }; ${script}`], { encoding: 'utf-8' })
    expect(args.split('\0').slice(0, -1)).toEqual([
      '-C', repoRoot, 'merge', '--no-ff', '-m', `Merge ${branch}`, 'c'.repeat(40)
    ])
    const github = mergeLines({ repoRoot, branch, sha: 'c'.repeat(40), github: true }).join('\n')
    expect(github).toContain(`gh pr merge ${shellQuote(branch)} --merge`)
    expect(github).not.toContain('git -C')
  })

  it('lists the workflows that cannot build', () => {
    const lines = describeSandbox({
      enabled: true,
      configuredBackend: 'local',
      selected: 'local',
      workflowAgentProblems: [{ workflow: 'one', detail: 'No builder.' }],
      tried: ['local'],
      backends: [],
      git: { ok: true, version: '2.50.0', minimum: '2.40.0' },
      logins: [],
      disk: { dependencyCacheBytes: 0, buildTreeBytes: 0 },
      reaped: [],
      teardownFailures: [],
      unreadableOwnerRecords: []
    })
    expect(lines).toContain("  ✖ Workflow 'one': No builder.")
  })

  it('shows sandbox readiness for doctor', () => {
    const lines = describeSandbox({
      enabled: true,
      configuredBackend: 'auto',
      selected: null,
      detail: 'docker: The image is missing.',
      remediation: 'Run `smartflows sandbox build`.',
      tried: ['docker'],
      backends: [{ driverId: 'docker', status: 'unavailable', image: 'missing', available: false, version: '29.0.0' }],
      git: { ok: true, version: '2.50.0', minimum: '2.40.0' },
      logins: [{ provider: 'codex', agentIds: ['codex'], available: false, detail: 'No login.', remediation: 'Log in.' }],
      disk: { dependencyCacheBytes: 3 * 1024 * 1024, buildTreeBytes: null },
      reaped: [],
      teardownFailures: [],
      unreadableOwnerRecords: []
    }).join('\n')
    expect(lines).toContain('none ready')
    expect(lines).toContain('Run `smartflows sandbox build`.')
    expect(lines).toMatch(/docker +unavailable — v29\.0\.0 · image missing/)
    expect(lines).toContain('✖ codex — No login. Log in.')
    expect(lines).toContain('dependency caches 3.0 MB, build trees unknown')
  })

  it('suggests only commands that exist', async () => {
    const t = await setupEngine()
    const { ctx } = harness(t)
    const program = new Command()
    registerImplementCommands(program, ctx)
    const known = [...program.commands.map((c) => c.name()), 'doctor', 'approve', 'reopen', 'sandbox', 'master', 'status']
    const ref = { repoRoot: process.cwd(), slug: SLUG, taskDir: t.taskDir }
    const { PauseReasonSchema } = await import('../schemas/implementation')
    for (const reason of PauseReasonSchema.options) {
      const next = nextCommand(ref, { reason, scopeId: 'T01', message: 'x' })
      expect(known).toContain(next.split(' ')[1])
    }
    const next = (reason: string, message = 'x', state?: object): string =>
      nextCommand(ref, { reason, scopeId: 'T01', message } as never, state as never)
    expect(next('sandbox-unavailable', "docker: The sandbox image 'smartflows-sandbox:1' is missing."))
      .toBe('smartflows sandbox build --backend docker')
    expect(next('sandbox-unavailable', "tart: The Tart image 'smartflows-sandbox-1' is missing."))
      .toBe('smartflows sandbox build --backend tart')
    expect(next('rebase-conflict', 'Run it with --fresh')).toBe(`smartflows implement ${SLUG} --subtask T01 --fresh`)
    expect(next('approval-changed', 'x', { resolution: { status: 'CANCELLED' } })).toBe(`smartflows reopen ${SLUG}`)
    expect(nextCommand({ ...ref, repoRoot: '/my repo' }, { reason: 'stopped', message: 'x' }))
      .toBe(`smartflows -C '/my repo' implement ${SLUG} --resume`)
  })
})

describe('bin', () => {
  const cli = async (...args: string[]): Promise<{ code: unknown; text: string }> => {
    const lines: string[] = []
    const log = vi.spyOn(console, 'log').mockImplementation((l) => void lines.push(String(l)))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.exitCode = undefined
    try {
      await runCli(['node', 'smartflows', '-C', repo, ...args])
      return { code: process.exitCode, text: lines.join('\n') }
    } finally {
      log.mockRestore()
    }
  }

  it('waits with 0 for a ready branch and 42 for a pause, and shows progress', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0), node('T02', 1, ['T01'])] })
    await t.engine.runImplement({ slug: SLUG, wave: 0 })
    const paused = await cli('wait', SLUG)
    expect(paused.code).toBe(42)
    expect(paused.text).toContain('Paused (wave-complete, W0)')
    const status = await cli('status', SLUG)
    expect(status.text).toContain('Implementation: 1 of 2 subtask(s) landed')
    expect(status.text).toContain('Wave 0 [passed] T01:landed')
    expect(status.text).toContain(`implement ${SLUG} --resume`)
    await t.engine.runImplement({ slug: SLUG })
    const ready = await cli('wait', SLUG)
    expect(ready.code).toBeUndefined()
    expect(ready.text).toContain('[READY_TO_MERGE]')
  })

  it('warns in doctor about a server from another build, without calling it unhealthy', async () => {
    await setupEngine()
    const { SmartFlowsEngine } = await import('../engine/workflows')
    vi.spyOn(SmartFlowsEngine.prototype, 'doctor').mockImplementation(
      async () => ({ overallHealthy: true, warnings: [] }) as never
    )
    const doctor = async (id: string) => {
      const server = await startServer(() => ({}), id)
      const report = JSON.parse((await cli('doctor', '--json')).text)
      server.close()
      return report
    }
    expect(await doctor(buildId)).toEqual({ overallHealthy: true, warnings: [] })
    const outdated = await doctor('other')
    expect(outdated.overallHealthy).toBe(true)
    expect(outdated.warnings).toEqual([expect.stringContaining('another build')])
  })

  it('passes --from-escalation to the server', async () => {
    await setupEngine()
    const server = await startServer(() => ({ ok: true, result: {} }))
    await cli('master', SLUG, '--from-escalation', '--yes')
    expect(server.requests).toMatchObject([{ action: 'master', body: { fromEscalation: true } }])
  })

  it('needs --yes for a large batch without a terminal', async () => {
    // The production registry has no fake driver, so `select` is the only thing replaced.
    const t = await setupEngine()
    const { SmartFlowsEngine } = await import('../engine/workflows')
    vi.spyOn(SmartFlowsEngine.prototype, 'getSandboxRegistry').mockReturnValue(t.engine.getSandboxRegistry())
    const file = path.join(repo, 'smartflows.json')
    const config = JSON.parse(fs.readFileSync(file, 'utf-8'))
    fs.writeFileSync(file, JSON.stringify({ ...config, safety: { confirmBatchAboveRuns: 1 } }))
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    try {
      for (const args of [['implement', SLUG], ['implement', SLUG, '--detach'], ['run', SLUG]]) {
        await expect(cli(...args)).rejects.toThrow(/Pass --yes to confirm in non-interactive mode/)
      }
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else delete (process.stdin as { isTTY?: boolean }).isTTY
    }
    expect(t.records().run).toEqual([])
    expect(t.log).toEqual([])
  })

  it('refuses when implementation is disabled', async () => {
    await setupEngine()
    writeConfig({ implementation: { enabled: false } })
    await expect(cli('implement', SLUG)).rejects.toThrow(/`implementation.enabled`/)
  })
})

describe('clean-up', () => {
  const minor = {
    id: 'F-1', category: 'style', severity: 'MINOR' as const, title: 'Small thing',
    evidence: 'e', suggestedFix: 'f', anchor: { kind: 'code_location' as const, file: 'src/T01.ts' }
  }

  it('lists findings, and exits 0 with --cleanup as the next command when it stops early', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0, [], { ownedPaths: ['src/T01.ts', 'AGENTS.md'] })],
      build: ({ scopeId, write }) =>
        void write(scopeId === 'T01' ? 'src/T01.ts' : 'AGENTS.md', `${scopeId}\n`),
      review: ({ scopeId, attempt }) => (scopeId === 'T01' && attempt === 1 ? [minor] : [])
    })
    // Every command shuts its engine down.
    const h = harness(t, { createEngine: () => createEngine(t.driver).engine })
    expect(await h.run('--direct', 'implement', SLUG)).toBe(0)
    expect(h.text()).toContain('MINOR src/T01.ts: Small thing')
    expect(h.text()).toContain(`implement ${SLUG} --cleanup`)

    h.confirmed.length = 0
    expect(await h.run('--direct', 'implement', SLUG, '--cleanup', '--yes')).toBe(0)
    expect(h.confirmed).toMatchObject([{ preview: { cleanupFindingCount: 1 }, autoYes: true }])
    expect(h.text()).toContain('Ready to merge')
    expect(h.text()).toContain('⚠ The clean-up stopped (protected-path, W0)')
    expect(h.text()).toMatch(
      /Next: .*ack-protected-paths demo --subtask W0\nThen: .*implement demo --cleanup/
    )
    expect(t.records().decision).toEqual([])

    expect(await h.run('--direct', 'ack-protected-paths', SLUG, '--subtask', 'W0')).toBe(0)
    expect(h.text().trim().split('\n').at(-1)).toMatch(
      /^Next: .*implement demo --cleanup --sandbox \w+$/
    )

    await expect(
      h.run('--direct', 'implement', SLUG, '--cleanup', '--sandbox', 'local')
    ).rejects.toThrow(/add --sandbox/)
    expect(t.records().decision.map((d) => d.kind)).toEqual(['ack-protected-paths'])
  })

  it('refuses a clean-up with a scope', async () => {
    const t = await setupEngine()
    const h = harness(t)
    await expect(h.run('--direct', 'implement', SLUG, '--cleanup', '--wave', '0')).rejects.toThrow(
      /cannot be combined/
    )
    await expect(h.run('--direct', 'implement', SLUG, '--cleanup')).rejects.toThrow(/ready to merge/)
  })

  it('names --resume after the acknowledgement of a normal wave fix', () => {
    const ref = { repoRoot: repo, slug: SLUG, taskDir: repo }
    const reason = { reason: 'protected-path' as const, scopeId: 'W1', message: 'm' }
    expect(nextCommand(ref, reason)).toContain('ack-protected-paths demo --subtask W1')
    const state = {
      implementation: {
        started: true,
        readyToMerge: false,
        openEscalations: [],
        subtasks: [],
        pause: { ...reason, evidencePaths: [] }
      }
    } as never
    expect(describeImplementation(ref, state, 'pause').join('\n')).toMatch(
      /Next: .*ack-protected-paths demo --subtask W1\nThen: .*implement demo --resume/
    )
  })
})
