import fs from 'node:fs'
import path from 'node:path'
import { Command } from 'commander'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerImplementCommands, type CliContext } from '../cli/implementCommands'
import type { BatchCostPreview } from '../engine/configLoader'
import { finding, node, setupEngine, writeConfig, type EngineFixtureOptions } from '../engine/implementation/testing/fixtures'
import { SLUG as slug, installLandingFixture, put, repo, sh, tmp } from '../engine/implementation/testing/landingFixture'
import { computeRepoId } from '../engine/utils'
import { SmartFlowsEngine } from '../engine/workflows'
import { createSmartFlowsApp, type CreateSmartFlowsAppOptions } from './app'
import { ProjectsRegistry } from './projectsRegistry'

installLandingFixture()
// Whole runs over real git, which take long on a busy machine.
vi.setConfig({ testTimeout: 90_000 })

type Json = Record<string, any>
const ORIGIN = 'http://127.0.0.1:4317'
const stops: Array<() => Promise<void>> = []

afterEach(async () => {
  for (const stop of stops.splice(0)) await stop()
  vi.restoreAllMocks()
})

function start(t: Awaited<ReturnType<typeof setupEngine>>, over: Partial<CreateSmartFlowsAppOptions> = {}) {
  const server = createSmartFlowsApp({
    defaultRepoRoot: repo,
    homeDir: t.homeDir,
    registry: t.engine.registry,
    sandbox: {
      sandboxRegistry: t.engine.getSandboxRegistry(),
      credentialBridge: t.engine['credentialBridge'],
      // The launcher of the test engine does nothing, so no sleep inhibitor starts.
      keepAwake: t.engine['keepAwake']
    },
    ...over
  })
  stops.push(server.shutdown)
  const headers = {
    Host: '127.0.0.1:4317',
    'X-SmartFlows-Token': server.bootstrapToken,
    'Content-Type': 'application/json'
  }
  const send = async (method: string, url: string, body?: unknown): Promise<{ status: number; json: Json }> => {
    const res = await server.app.request(`${ORIGIN}${url}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) })
    })
    return { status: res.status, json: (await res.json()) as Json }
  }
  return {
    server,
    send,
    get: (rest = '') => send('GET', `/api/tasks/${slug}/implementation${rest}`),
    act: (action: string, body: unknown = {}) => send('POST', `/api/tasks/${slug}/actions/${action}`, body),
    preview: (body: object) => send('POST', `/api/tasks/${slug}/preview`, body),
    /** Reads the live events until one matches, and returns all of them. */
    async listen() {
      const res = await server.app.request(`${ORIGIN}/api/events`, { headers })
      const reader = res.body!.getReader()
      const decoder = new TextDecoder()
      const events: Json[] = []
      let buffer = ''
      const until = async (match: (e: Json) => boolean): Promise<Json> => {
        for (;;) {
          const found = events.find(match)
          if (found) return found
          const { value, done } = await reader.read()
          if (done) throw new Error('The event stream ended')
          const frames = (buffer + decoder.decode(value, { stream: true })).split('\n\n')
          buffer = frames.pop()!
          for (const frame of frames) {
            const data = frame.split('\n').find((l) => l.startsWith('data:'))
            if (data) events.push(JSON.parse(data.slice(5)))
          }
        }
      }
      // The connected frame. Every later event is delivered.
      await until((e) => 'connectedAt' in e)
      return { events, until }
    }
  }
}

async function setup(opts: EngineFixtureOptions = {}) {
  const t = await setupEngine({ subtasks: [node('T01', 0)], ...opts })
  return { ...t, ...start(t) }
}

describe('implement and check', () => {
  it('returns the engine result with wait, and serves records and the diff', async () => {
    const t = await setup({
      review: ({ scopeId, attempt }) => (scopeId === 'T01' && attempt === 1 ? [finding('F-1', 'src/T01.ts')] : []),
      build: ({ attempt, write }) => write('src/T01.ts', `T01 ${attempt}\n`)
    })
    expect((await t.get()).json).toMatchObject({
      ok: true, state: null, records: [], findingsLedgerEntries: [], openEscalations: []
    })
    const { status, json } = await t.act('implement', { wait: true })
    expect(status).toBe(200)
    expect(json).toMatchObject({
      ok: true, result: { outcome: 'ready-to-merge', runId: 'run-01', state: { badge: 'READY_TO_MERGE' } }
    })
    const detail = await t.get()
    expect(detail.json).toMatchObject({
      ok: true, state: { readyToMerge: true }, findingsLedgerEntries: [{ scopeId: 'T01', resolution: 'fixed' }], openEscalations: []
    })
    expect(detail.json.records[0]).toMatchObject({ kind: 'run', id: 'run-01', path: 'runs/run-01.json' })

    // Anything but the subtask ID is ignored.
    expect((await t.get('/diff?subtask=T01&ref=HEAD&path=/etc/passwd')).json).toEqual({
      ok: true, subtaskId: 'T01', diff: expect.stringContaining('+T01 2'), truncated: false
    })
    expect((await t.act('check', { wait: true, subtaskId: 'T01' })).json).toMatchObject({
      ok: true, result: { passed: true, scopeId: 'T01' }
    })
  })

  it('cuts a large diff and says so', async () => {
    const t = await setup({ build: ({ write }) => write('src/T01.ts', 'long line of text\n'.repeat(40_000)) })
    await t.act('implement', { wait: true })
    const { json } = await t.get('/diff?subtask=T01')
    expect(json.truncated).toBe(true)
    expect(json.diff.length).toBeLessThanOrEqual(512 * 1024)
  })

  it('answers at once without wait and reports progress as live events', async () => {
    const t = await setup()
    const live = await t.listen()
    expect(await t.act('implement')).toEqual({
      status: 200, json: { ok: true, queued: true, slug, action: 'implement' }
    })
    await live.until((e) => e.reason === 'Implementation ready-to-merge')
    const progress = live.events.find((e) => e.type === 'implementation-updated')
    expect(progress).toMatchObject({ taskSlug: slug, projectId: t.server.projectsRegistry.list()[0]!.id })
    expect((await t.act('check')).json).toMatchObject({ queued: true, action: 'check' })
    await live.until((e) => e.reason === 'Checks passed')
    expect(live.events.some((e) => e.badge === 'ERROR')).toBe(false)
  })

  it('passes the options without the target to the engine', async () => {
    const t = await setup()
    const run = vi.spyOn(SmartFlowsEngine.prototype, 'runImplement').mockResolvedValue({} as never)
    const options = {
      wave: 0, subtaskId: 'T01', builder: 'claude-opus', sandbox: 'docker', resume: true, fresh: true, note: 'Hi'
    }
    const { id: projectId } = t.server.projectsRegistry.list()[0]!
    // The CLI sends `repoRoot`, the browser `projectId`.
    await t.act('implement', { ...options, wait: true, projectId, repoRoot: repo })
    expect(run.mock.calls).toEqual([[{ ...options, slug, onStarted: expect.any(Function) }]])
  })

  it('refuses in the answer what cannot work', async () => {
    const t = await setup()
    const refused = async (action: string, body: unknown, status: number, error: RegExp) => {
      const res = await t.act(action, body)
      expect(res).toEqual({ status, json: { ok: false, error: expect.stringMatching(error) } })
    }
    await refused('implement', '{"wave":', 400, /not valid JSON/)
    await refused('implement', 'null', 400, /Invalid request/)
    await refused('implement', { wave: '1' }, 400, /wave: /)
    await refused('implement', { sandbox: 'vm' }, 400, /sandbox: /)
    await refused('implement', { wait: 'yes' }, 400, /wait: /)
    await refused('implement', { builder: 'constructor' }, 409, /Unknown agent 'constructor'/)
    await refused('implement', { fresh: true }, 409, /needs a subtask ID/)
    await refused('implement', { subtaskId: 'T99' }, 409, /Unknown subtask 'T99'/)
    await refused('implement', { wave: 7 }, 409, /no wave 7/)
    await refused('check', { wave: 0, subtaskId: 'T01' }, 409, /not both/)
    await refused('check', { wait: true }, 409, /Nothing was built yet/)
    fs.appendFileSync(path.join(t.taskDir, '02-master-plan.md'), 'More.\n')
    await refused('implement', {}, 409, /not approved/)
    writeConfig({ implementation: { enabled: false } })
    await refused('implement', {}, 409, /disabled/)
    await refused('check', {}, 409, /disabled/)
    expect(t.log).toEqual([])
    expect(t.records().run).toEqual([])
  })

  it('refuses unknown fields, which could widen a build to all subtasks', async () => {
    const t = await setup()
    const error = expect.stringContaining("'outdated'")
    for (const [action, body] of [
      ['implement', {}],
      ['check', {}],
      ['ack-protected-paths', { subtaskId: 'T01' }]
    ] as const) {
      expect(await t.act(action, { ...body, wait: true, outdated: 'T01' })).toEqual({
        status: 400, json: { ok: false, error }
      })
    }
    expect(await t.preview({ action: 'implement', outdated: 'T01' })).toEqual({
      status: 400, json: { ok: false, error }
    })
    expect((await t.preview({ action: 'suggest' })).status).toBe(400)
    // The old name of `subtaskId` must not turn into a build of everything.
    for (const action of ['implement', 'check', 'ack-protected-paths']) {
      expect(await t.act(action, { taskId: 'T01', wait: true }), action).toMatchObject({
        status: 400, json: { error: expect.stringContaining("'taskId'") }
      })
    }
    expect((await t.preview({ action: 'implement', taskId: 'T01' })).status).toBe(400)
    // The browser sends its slug along.
    expect((await t.preview({ slug, action: 'implement', subtaskId: 'T01' })).status).toBe(200)
    expect(t.log).toEqual([])
    expect(t.records().run).toEqual([])
  })

  it('does not create a directory for an unknown task', async () => {
    const t = await setup()
    for (const action of ['implement', 'check', 'stop-implementation', 'ack-baseline']) {
      expect((await t.send('POST', `/api/tasks/nope/actions/${action}`, {})).status).toBe(404)
    }
    expect((await t.send('GET', '/api/tasks/nope/implementation')).status).toBe(404)
    expect((await t.send('GET', '/api/tasks/nope/implementation/diff?subtask=T01')).status).toBe(404)
    expect(fs.existsSync(path.join(repo, 'tasks/nope'))).toBe(false)
  })

  it('waits for the consent to build here, and records it on request', async () => {
    const t = await setup()
    const live = await t.listen()
    const implement = () => t.act('implement', { sandbox: 'local', wait: true })
    expect((await implement()).json.result).toMatchObject({
      outcome: 'paused', runId: null, reasons: [{ reason: 'local-consent' }]
    })
    expect(live.events.some((e) => e.badge === 'ERROR')).toBe(false)
    await t.act('implement', { sandbox: 'local' })
    expect((await live.until((e) => e.badge === 'ERROR')).reason).toContain('without a sandbox')
    expect(t.log).toEqual([])

    expect((await t.act('allow-local', { by: 'someone' })).status).toBe(400)
    expect((await t.act('allow-local')).status).toBe(200)
    expect((await implement()).json.result).toMatchObject({ outcome: 'ready-to-merge' })
  })

  it('broadcasts a failure in the background', async () => {
    const t = await setup()
    const live = await t.listen()
    expect((await t.act('check')).json.queued).toBe(true)
    expect(await live.until((e) => e.badge === 'ERROR')).toMatchObject({
      type: 'task-updated', taskSlug: slug, reason: expect.stringContaining('Nothing was built yet')
    })
  })
})

describe('preview place', () => {
  it.each([false, true])('names the folder a build really uses (task worktree: %s)', async (worktree) => {
    const t = await setup({ worktree })
    const { json } = await t.preview({ action: 'implement' })
    const workDir = path.join(t.engine.workRootDir, computeRepoId(repo))
    expect(json.preview.place.workDir).toBe(workDir)
    expect((await t.engine.getTaskStatus(slug)).state.implementation?.workDir).toBe(workDir)

    await t.act('implement', { wait: true })
    expect(fs.readdirSync(t.engine.workRootDir).map((d) => path.join(t.engine.workRootDir, d))).toEqual([workDir])
  })
})

describe('stopping', () => {
  it('stops the run, refuses a second one, and leaves the task open', async () => {
    let during: (() => Promise<void>) | undefined
    const t = await setup({
      build: async ({ write }) => {
        await during?.()
        write('src/T01.ts', 'T01\n')
      }
    })
    expect((await t.act('stop-implementation')).json).toEqual({ ok: true, result: { stopping: false } })
    let second: unknown
    during = async () => {
      second = await t.act('implement')
      expect((await t.act('stop-implementation')).json).toEqual({ ok: true, result: { stopping: true } })
    }
    expect((await t.act('implement', { wait: true })).json.result).toMatchObject({
      outcome: 'paused', reasons: [{ reason: 'stopped' }], state: { badge: 'IMPLEMENTATION_PAUSED' }
    })
    expect(second).toMatchObject({ status: 409, json: { ok: false } })
  })

  it('cancel closes the task and aborts the run', async () => {
    let cancelled: Json = {}
    const t = await setup({
      build: async () => {
        cancelled = (await t.act('cancel', { note: 'Dropped' })).json
      }
    })
    expect((await t.act('implement', { wait: true })).json.result).toMatchObject({
      outcome: 'cancelled', state: { badge: 'CANCELLED' }
    })
    expect(cancelled).toMatchObject({ ok: true, result: { resolution: { status: 'CANCELLED', note: 'Dropped' } } })
    expect(t.records().landing).toEqual([])
  })

  it('shutdown waits until the sandboxes are gone, also for a removed project', async () => {
    let building = (): void => {}
    const started = new Promise<void>((resolve) => (building = resolve))
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      build: ({ signal }) =>
        new Promise<void>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
          building()
        })
    })
    const other = path.join(tmp, 'other')
    fs.mkdirSync(other)
    sh(['init', '-q'], other)
    const s = start(t, { defaultRepoRoot: other })
    const project = (await s.send('POST', '/api/projects', { path: repo })).json.project.id as string
    const run = s.act('implement', { wait: true, projectId: project })
    await started
    expect((await s.send('DELETE', `/api/projects/${project}`)).json.removed).toBe(true)
    expect(t.driver.live.size).toBe(1)
    await s.server.shutdown()
    expect(t.driver.live.size).toBe(0)
    expect((await run).json.result.outcome).toBe('cancelled')
  })
})

describe('human decisions', () => {
  it('dismisses an escalation, and passes fromEscalation on', async () => {
    const t = await setup({
      build: ({ write }) => {
        write('src/T01.ts', 'T01\n')
        return {
          escalation: {
            findingIds: [], evidence: 'The API has no such call.', affectedHeadings: [], proposedPlanDelta: 'Use the other call.'
          }
        }
      }
    })
    await t.act('implement', { wait: true })
    expect((await t.get()).json.openEscalations).toMatchObject([{ id: 'E01' }])

    const master = vi.spyOn(SmartFlowsEngine.prototype, 'runMaster').mockResolvedValue({} as never)
    await t.act('master', { wait: true, fromEscalation: true })
    await t.act('master', { wait: true, fromEscalation: 'yes' })
    await t.act('master', { wait: true })
    expect(master.mock.calls.map(([p]) => p.fromEscalation)).toEqual([true, false, false])

    expect(await t.act('dismiss-escalation', { escalationId: 'E01' })).toMatchObject({
      status: 400, json: { error: expect.stringContaining('rationale') }
    })
    expect(await t.act('dismiss-escalation', { escalationId: 'E01', rationale: 'no' })).toMatchObject({
      status: 400, json: { error: expect.stringContaining('at least 20') }
    })
    const rationale = 'The call exists since version two.'
    expect((await t.act('dismiss-escalation', { escalationId: 'E01', rationale, by: 'human:someone' })).json).toMatchObject({
      ok: true, result: { badge: 'IMPLEMENTATION_PAUSED' }
    })
    expect(t.records().decision).toMatchObject([{ kind: 'dismiss-escalation', rationale }])
    expect(t.records().decision[0]!.by).not.toBe('human:someone')
    expect((await t.get()).json.openEscalations).toEqual([])
  })

  it('accepts protected paths, but only the ones that wait', async () => {
    const t = await setup({
      subtasks: [node('T01', 0, [], { ownedPaths: ['AGENTS.md'] })],
      build: ({ write }) => write('AGENTS.md', 'new rules\n')
    })
    expect((await t.act('implement', { wait: true })).json.result.reasons).toMatchObject([{ reason: 'protected-path' }])
    expect((await t.act('ack-protected-paths', {})).status).toBe(400)
    expect((await t.act('ack-protected-paths', { subtaskId: 'T01', paths: ['CLAUDE.md'] })).status).toBe(409)
    expect((await t.act('ack-protected-paths', { subtaskId: 'T01', paths: ['AGENTS.md'] })).json).toMatchObject({
      ok: true, result: { decision: { kind: 'ack-protected-paths', paths: ['AGENTS.md'] } }
    })
  })

  it('accepts a red baseline', async () => {
    const t = await setup({ implementation: { checks: ['lint'] }, shell: () => 1 })
    expect((await t.act('ack-baseline')).status).toBe(409)
    expect((await t.act('implement', { wait: true })).json.result.reasons).toMatchObject([{ reason: 'baseline-red' }])
    expect((await t.act('ack-baseline')).json).toMatchObject({ ok: true, result: { decision: { kind: 'ack-baseline' } } })
    expect(t.records().decision).toHaveLength(1)
  })
})

describe('reads', () => {
  it('serves a diff only for a subtask ID of the graph', async () => {
    const t = await setup()
    expect((await t.get('/diff')).status).toBe(400)
    expect((await t.get('/diff?task=T01')).status).toBe(400)
    for (const subtask of ['HEAD', 'main', '../T01', '--output=x', sh(['rev-parse', 'HEAD'])]) {
      expect(await t.get(`/diff?subtask=${encodeURIComponent(subtask)}`)).toMatchObject({ status: 404, json: { ok: false } })
    }
    expect((await t.get('/diff?subtask=T01')).json).toEqual({ ok: true, subtaskId: 'T01', diff: '', truncated: false })
  })

  it('keeps every route behind the host, origin and session guards', async () => {
    const t = await setup()
    const token = t.server.bootstrapToken
    const base = `/api/tasks/${slug}`
    const posts = [
      'implement', 'check', 'stop-implementation', 'dismiss-escalation', 'ack-protected-paths', 'ack-baseline'
    ].map((a) => ['POST', `${base}/actions/${a}`] as const)
    const gets = [`${base}/implementation`, `${base}/implementation/diff?subtask=T01`].map((u) => ['GET', u] as const)
    const status = async (method: string, url: string, headers: Record<string, string>) =>
      (await t.server.app.request(`${ORIGIN}${url}`, { method, headers })).status
    for (const [method, url] of [...posts, ...gets]) {
      expect(await status(method, url, { Host: '127.0.0.1:4317' })).toBe(401)
      expect(await status(method, url, { Host: 'evil.example', 'X-SmartFlows-Token': token })).toBe(403)
    }
    for (const [method, url] of posts) {
      const headers = { Host: '127.0.0.1:4317', Origin: 'https://evil.example', 'X-SmartFlows-Token': token }
      expect(await status(method, url, headers)).toBe(403)
    }
    expect(t.log).toEqual([])
  })
})

describe('preview', () => {
  it('counts the work that is left, and none for check', async () => {
    const t = await setup({ subtasks: [node('T01', 0), node('T02', 1, ['T01'])] })
    const all = (await t.preview({ action: 'implement' })).json.preview
    expect(all).toMatchObject({ action: 'implement', minRuns: expect.any(Number), maxRuns: all.totalPlannedRuns })
    await t.act('implement', { wait: true, wave: 0 })
    const rest = (await t.preview({ action: 'implement' })).json.preview
    expect(rest.minRuns).toBeLessThan(all.minRuns)
    expect((await t.preview({ action: 'implement', subtaskId: 'T02' })).json.preview.minRuns).toBeLessThanOrEqual(rest.minRuns)
    expect((await t.preview({ action: 'check' })).json.preview).toMatchObject({ action: 'check', totalPlannedRuns: 0 })
    expect((await t.preview({ action: 'implement', subtaskId: 'T99' })).status).toBe(400)
    expect((await t.preview({ action: 'implement', wave: 'x' })).status).toBe(400)
    expect((await t.preview({ action: 'implement', builder: 'nobody' })).json.error).toContain("Unknown agent 'nobody'")
    writeConfig({ implementation: { enabled: false } })
    expect((await t.preview({ action: 'implement' })).json.preview).toMatchObject({
      totalPlannedRuns: 0, notes: [expect.stringContaining('disabled')]
    })
  })
})

describe('preview of CLI and API', () => {
  /** Runs `implement` up to the confirmation, and returns what it showed. */
  async function cliPreview(t: Awaited<ReturnType<typeof setup>>): Promise<BatchCostPreview> {
    let shown: BatchCostPreview | undefined
    const program = new Command().exitOverride().option('--direct', '', false)
    const ctx: CliContext = {
      repoRoot: () => repo,
      direct: () => true,
      createEngine: () => t.engine,
      confirm: async (preview) => {
        shown = preview
        throw new Error('enough')
      },
      ask: async () => null,
      spawnDetached: () => {
        throw new Error('Must not detach')
      },
      signals: { on: () => {}, off: () => {} },
      out: () => {},
      warn: () => {},
      setExitCode: () => {},
      pollMs: 5
    }
    registerImplementCommands(program, ctx)
    await expect(program.parseAsync(['node', 'smartflows', 'implement', slug])).rejects.toThrow('enough')
    return shown!
  }

  it('is the same, with place, builders, chain and measured check time', async () => {
    const t = await setup({
      subtasks: [node('T01', 0), node('T02', 1, ['T01'])],
      implementation: { checks: ['lint'] }
    })
    const fresh = (await t.preview({ action: 'implement' })).json.preview
    expect(fresh).not.toHaveProperty('checkDuration')
    expect(fresh.longestChain).toEqual(['T01', 'T02'])
    expect(fresh.place).toMatchObject({ branch: `smartflows/${slug}`, workDir: expect.stringContaining('work') })
    expect(fresh.builders.map((b: Json) => [b.scopeId, b.wave, b.source])).toEqual([
      ['T01', 0, 'default'],
      ['T02', 1, 'default']
    ])
    expect(await cliPreview(t)).toEqual(fresh)

    await t.act('implement', { wait: true, wave: 0 })
    const later = (await t.preview({ action: 'implement' })).json.preview
    expect(later.checkDuration).toMatchObject({
      checksMs: expect.any(Number),
      recordPath: expect.stringMatching(/^baseline\/check-/)
    })
    expect(later.builders.map((b: Json) => b.scopeId)).toEqual(['T02'])
    expect(await cliPreview(t)).toEqual(later)
  })
})

describe('safety of a build started from the browser', () => {
  it('names uncommitted files that the build will not contain', async () => {
    const t = await setup()
    put('src/T01.ts', 'my own draft\n')
    put('notes.txt', 'unrelated\n')
    const { notes } = (await t.preview({ action: 'implement' })).json.preview
    const [note] = notes.filter((n: string) => n.includes('uncommitted'))
    expect(note).toContain('src/T01.ts')
    expect(note).not.toContain('notes.txt')
  })

  it('removes a worktree with built code without running its filters, also without GitHub', async () => {
    const t = await setup({ worktree: true })
    await t.act('implement', { wait: true })
    const sentinel = path.join(tmp, 'sentinel')
    sh(['config', 'filter.evil.clean', `touch '${sentinel}'; cat`])
    sh(['config', 'core.fsmonitor', `touch '${sentinel}'; false`])
    put('.git/info/attributes', '* filter=evil\n')
    put('src/T01.ts', 'my edit\n', t.root)
    expect((await t.send('DELETE', `/api/github/tasks/${slug}`)).json).toMatchObject({ ok: false, reason: 'dirty' })
    expect(fs.existsSync(sentinel)).toBe(false)
  })

  it('never falls back to another project', async () => {
    const t = await setup()
    for (const action of ['implement', 'check', 'stop-implementation', 'ack-baseline']) {
      expect(await t.act(action, { projectId: 'gone', wait: true })).toMatchObject({
        status: 404, json: { error: expect.stringContaining("Unknown project 'gone'") }
      })
    }
    expect((await t.get('?projectId=gone')).status).toBe(404)
    expect(t.log).toEqual([])
  })
})

describe('startup', () => {
  it('reaps only for enabled projects, after the app is ready, and survives failures', async () => {
    const t = await setupEngine()
    const project = (name: string, config: object): string => {
      const root = path.join(tmp, name)
      fs.mkdirSync(root)
      sh(['init', '-q'], root)
      put('smartflows.json', JSON.stringify({ version: 1, ...config }), root)
      new ProjectsRegistry(t.homeDir).register(root)
      return root
    }
    project('planning', {})
    const last = project('second', { implementation: { enabled: true } })
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const roots: string[] = []
    let finish = (): void => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    vi.spyOn(SmartFlowsEngine.prototype, 'reapSandboxes').mockImplementation(async function (this: SmartFlowsEngine) {
      roots.push(this.repoRoot)
      if (roots.length === 1) throw new Error('Docker is broken')
      finish()
      return { reaped: [], failures: [], unreadable: [] }
    })
    const s = start(t)
    expect(roots).toEqual([])
    expect((await s.send('GET', '/api/health')).status).toBe(200)
    await finished
    expect(roots.sort()).toEqual([repo, last].sort())
    expect(errors).toHaveBeenCalledTimes(1)
  })
})

describe('clean-up bodies', () => {
  it('accepts `cleanup` in both bodies, refuses it where it cannot work, and stays strict', async () => {
    const t = await setup()
    expect((await t.preview({ action: 'implement', cleanup: true })).status).toBe(200)
    expect((await t.preview({ action: 'implement', cleanUp: true })).status).toBe(400)
    const scoped = await t.act('implement', { cleanup: true, wave: 0 })
    expect(scoped.json.error).toContain('cannot be combined')
    const early = await t.act('implement', { cleanup: true })
    expect(early.json.error).toContain('ready to merge')
    expect(t.log).toEqual([])
  })

  it('refuses a `sandbox` of the other environment at once, also without `wait`', async () => {
    const t = await setup({
      review: ({ scopeId, attempt }) =>
        scopeId === 'T01' && attempt === 1
          ? [{ ...finding('F-1', 'src/T01.ts'), severity: 'MINOR' }]
          : []
    })
    expect((await t.act('implement', { wait: true })).status).toBe(200)
    const body = { cleanup: true, sandbox: 'local' }
    for (const res of [
      await t.preview({ action: 'implement', ...body }),
      await t.act('implement', body)
    ]) {
      expect(res.status).toBe(409)
      expect(res.json.error).toContain("the request selects 'local'")
    }
  })
})
