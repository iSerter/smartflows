import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, type FakeStep } from '@iserter/cli-agents'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REQUIRED_PLAN_HEADINGS } from '../engine/headings'
import { node, setupEngine } from '../engine/implementation/testing/fixtures'
import { SLUG, installLandingFixture, put, repo } from '../engine/implementation/testing/landingFixture'
import { registerInFlightCommand } from '../engine/locks'
import { createSmartFlowsApp } from './app'

installLandingFixture()
vi.setConfig({ testTimeout: 60_000 })

type Json = Record<string, any>
const PLAN = `# Plan\n\n${REQUIRED_PLAN_HEADINGS.map((h) => `## ${h}\nText.\n`).join('\n')}`
const REVIEW = { summary: 'ok', findings: [], factChecks: [], mustAdoptIdeas: [], designForks: [] }
const QUESTION = {
  id: 'Q1', question: 'Color?', whyCodeCannotAnswer: 'Taste', options: ['Blue', 'Red'], defaultOption: 'Blue'
}

/** Agent runs that wait until the test answers them. */
class HeldRuns {
  readonly open: Array<(step: FakeStep) => void> = []
  total = 0

  registry(): CliAgentRegistry {
    const provider = (): FakeProvider => {
      const fake = new FakeProvider([])
      fake.run = async (req) => {
        this.total++
        const step = await new Promise<FakeStep>((resolve) => {
          this.open.push(resolve)
          const cancel = () => resolve({ error: { code: 'cancelled', message: 'Cancelled' }, exitCode: 130 } as FakeStep)
          if (req.signal.aborted) cancel()
          else req.signal.addEventListener('abort', cancel, { once: true })
        })
        return new FakeProvider([step]).run(req)
      }
      return fake
    }
    return new CliAgentRegistry({
      'claude-code': provider(), antigravity: provider(), codex: provider(), opencode: provider(), fake: provider()
    })
  }

  async answer(n: number, step: FakeStep): Promise<void> {
    await vi.waitFor(() => expect(this.open).toHaveLength(n), { timeout: 15_000 })
    for (const resolve of this.open.splice(0)) resolve(step)
  }
}

const CRASH = { error: { code: 'subprocess-crashed', message: 'agent broke' }, exitCode: 1 } as FakeStep
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setup(over: { clarify?: boolean; startLimitMs?: number; approved?: boolean } = {}) {
  const t = await setupEngine({ subtasks: [node('T01', 0)] })
  const config = JSON.parse(fs.readFileSync(path.join(repo, 'smartflows.json'), 'utf-8'))
  config.preset = 'plan-standard'
  config.planning = { ...config.planning, clarify: { enabled: over.clarify ?? false, agent: 'claude-opus' } }
  put('smartflows.json', JSON.stringify(config))
  // The fixture's context is only a placeholder, which the task route cannot read.
  fs.rmSync(path.join(repo, 'tasks', SLUG, 'data/00-context.json'))
  const agents = new HeldRuns()
  const server = createSmartFlowsApp({
    defaultRepoRoot: repo,
    homeDir: t.homeDir,
    registry: agents.registry(),
    startLimitMs: over.startLimitMs ?? 20_000,
    sandbox: { sandboxRegistry: t.engine.getSandboxRegistry(), credentialBridge: t.engine['credentialBridge'] }
  })
  const headers = { Host: '127.0.0.1:4317', 'X-SmartFlows-Token': server.bootstrapToken }
  const send = async (method: string, url: string, body?: object): Promise<{ status: number; json: Json }> => {
    const res = await server.app.request(`http://127.0.0.1:4317${url}`, {
      method, headers, ...(body ? { body: JSON.stringify(body) } : {})
    })
    return { status: res.status, json: (await res.json()) as Json }
  }
  const events: Json[] = []
  const stream = await server.app.request('http://127.0.0.1:4317/api/events', { headers })
  void (async () => {
    const reader = stream.body!.getReader()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      const frames = (buffer + new TextDecoder().decode(value)).split('\n\n')
      buffer = frames.pop()!
      for (const f of frames) events.push(JSON.parse(f.split('\n').find((l) => l.startsWith('data:'))!.slice(5)))
    }
  })()
  cleanups.push(async () => {
    server.getEngineForProject().engine.cancelAllRuns()
    await server.shutdown()
  })

  const slug = over.approved ? SLUG : 'one'
  if (!over.approved) await send('POST', '/api/tasks', { slug, briefContent: '# One\n' })
  const task = async () => (await send('GET', `/api/tasks/${slug}`)).json
  return {
    ...t, server, agents, events, slug, send, task,
    act: (action: string, body: object = {}) => send('POST', `/api/tasks/${slug}/actions/${action}`, body),
    token: async (): Promise<string> => (await task()).activity.token,
    errors: () => events.filter((e) => e.badge === 'ERROR'),
    idle: () =>
      vi.waitFor(async () => expect((await task()).activity.operations).toEqual([]), { timeout: 15_000 })
  }
}

describe('accidental duplicates', () => {
  it('starts one run for two simultaneous requests with one token', async () => {
    const t = await setup()
    const expectedActivity = await t.token()
    const body = { agents: ['claude-opus'], expectedActivity }
    const answers = await Promise.all([t.act('propose', body), t.act('propose', body)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(answers.find((a) => a.status === 409)!.json.code).toBe('STALE_ACTIVITY')
    await vi.waitFor(() => expect(t.agents.open).toHaveLength(1))

    // On purpose, from a page that shows the first run.
    expect((await t.act('propose', { ...body, expectedActivity: await t.token() })).status).toBe(200)
    await t.agents.answer(2, { output: PLAN })
    await t.idle()
    expect((await t.task()).manifest.proposals.map((p: Json) => p.id).sort()).toEqual(['P01', 'P02'])
    expect(t.errors()).toEqual([])
  })

  it('refuses a second plan batch without a token, also from the CLI', async () => {
    const t = await setup()
    const answers = await Promise.all([t.act('plan'), t.act('plan'), t.act('plan', { wait: true, repoRoot: repo })]
      .map((p) => Promise.race([p, new Promise<null>((r) => setTimeout(() => r(null), 10_000))])))
    const refused = answers.filter((a) => a?.status === 409)
    expect(refused).toHaveLength(2)
    for (const a of refused) expect(a!.json.code).toBe('ALREADY_RUNNING')
    await vi.waitFor(() => expect(t.agents.total).toBe(2))
  })

  it.each(['review', 'master', 'split', 'implement', 'check', 'resolve-conflict'])(
    'refuses %s with an outdated token and starts nothing', async (action) => {
      const t = await setup({ approved: true })
      const body = { expectedActivity: 'old', ...(action === 'resolve-conflict' ? { strategy: 'merge' } : {}) }
      expect(await t.act(action, body)).toMatchObject({ status: 409, json: { code: 'STALE_ACTIVITY' } })
      expect((await t.task()).activity.operations).toEqual([])
      expect(t.agents.total).toBe(0)
    }
  )
})

describe('visible work', () => {
  it('shows a batch as running from the answer until the end, also between proposals and reviews', async () => {
    const t = await setup()
    expect(await t.act('plan')).toEqual({
      status: 200, json: { ok: true, queued: true, slug: 'one', action: 'plan' }
    })
    const badges = new Set<string>()
    let done = false
    const watching = (async () => {
      while (!done) {
        const { state, activity } = await t.task()
        if (activity.operations.length > 0) badges.add(state.badge)
        // These requests never leave the process, so without this nothing else would run.
        await new Promise((r) => setTimeout(r, 5))
      }
    })()
    expect((await t.task()).activity.operations).toMatchObject([{ action: 'plan' }])
    const { tasks } = (await t.send('GET', '/api/tasks')).json
    expect(tasks.find((x: Json) => x.slug === 'one')).toMatchObject({
      state: { badge: 'RUNNING' }, activity: { operations: [{ action: 'plan' }] }
    })
    await t.agents.answer(2, { output: PLAN })
    await t.agents.answer(2, { output: REVIEW })
    await t.idle()
    done = true
    await watching
    expect([...badges]).toEqual(['RUNNING'])
    expect((await t.task()).state.badge).toBe('WORKBENCH_READY')
    // The engine never reported the decorated badge.
    expect(t.events.filter((e) => e.type === 'task-updated').map((e) => e.badge)).not.toContain('RUNNING')
  })

  it('keeps a cancelled task cancelled while its agents stop', async () => {
    const t = await setup()
    await t.act('plan')
    await vi.waitFor(() => expect(t.agents.open).toHaveLength(2))
    expect((await t.act('cancel')).json.result.badge).toBe('CANCELLED')
    expect((await t.task()).state.badge).toBe('CANCELLED')
    await t.idle()
    expect((await t.task()).state.badge).toBe('CANCELLED')
  })
})

describe('start of queued work', () => {
  it('returns early failures as the answer, without an ERROR event', async () => {
    const t = await setup()
    expect(await t.send('POST', '/api/tasks/nope/actions/plan', {})).toMatchObject({
      status: 404, json: { code: 'TASK_NOT_FOUND' }
    })
    expect((await t.act('nonsense')).status).toBe(400)
    expect(await t.act('master')).toMatchObject({ status: 200 })
    expect(await t.act('master')).toMatchObject({ status: 409, json: { code: 'COMMAND_CONFLICT' } })
    expect((await t.act('split')).status).toBe(400)
    expect((await t.act('propose', { agents: ['nobody'] })).status).toBe(400)
    expect((await t.task()).activity.operations).toMatchObject([{ action: 'master' }])
    expect(t.errors()).toEqual([])
  })

  it('reports a later failure once, when the task is already idle', async () => {
    const t = await setup()
    await t.act('propose', { agents: ['claude-opus'] })
    await t.agents.answer(1, CRASH)
    await vi.waitFor(() => expect(t.errors()).toHaveLength(1))
    const ended = t.events.findIndex((e) => e.reason === 'propose ended')
    expect(ended).toBeGreaterThan(0)
    expect(ended).toBeLessThan(t.events.indexOf(t.errors()[0]!))
    expect((await t.task()).activity.operations).toEqual([])
  })

  it('answers after the time limit when the start is slow', async () => {
    const t = await setup({ startLimitMs: 20 })
    const { engine } = t.server.getEngineForProject()
    const detect = vi.spyOn(engine.registry, 'detectAll').mockImplementation(() => new Promise(() => {}))
    expect(await t.act('propose')).toMatchObject({ status: 200, json: { queued: true } })
    expect((await t.task()).state.badge).toBe('RUNNING')
    detect.mockRestore()
  })

  it('refuses synthesis during a plan batch even with force', async () => {
    const t = await setup()
    await t.act('plan')
    expect((await t.act('master')).json.code).toBe('COMMAND_CONFLICT')
    expect((await t.act('master', { force: true })).json.code).toBe('COMMAND_CONFLICT')
  })

  it('still lets a forced synthesis start during propose', async () => {
    const t = await setup()
    await t.act('propose')
    expect((await t.act('master')).json.code).toBe('COMMAND_CONFLICT')
    expect((await t.act('master', { force: true })).status).toBe(200)
  })

  it('answers an implementation at once, and a refused one with an error', async () => {
    const t = await setup({ approved: true })
    const expectedActivity = await t.token()
    const answers = await Promise.all([t.act('implement', { expectedActivity }), t.act('implement', { expectedActivity })])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect((await t.task()).state.badge).toBe('IMPLEMENTING')
    await t.idle()
    expect((await t.act('implement', { subtaskId: 'T99' })).status).toBe(409)
    expect(t.errors()).toEqual([])
  })
})

describe('clarify and continue', () => {
  it('pauses for questions, checks the token before it saves, and continues once', async () => {
    const t = await setup({ clarify: true })
    await t.act('plan')
    expect((await t.task()).state.badge).toBe('RUNNING')
    await t.agents.answer(1, { output: { questions: [QUESTION] } })
    await t.idle()
    expect((await t.task()).state.badge).toBe('NEEDS_CLARIFICATION')
    expect(t.events.filter((e) => e.type === 'task-updated').at(-1)).toMatchObject({
      badge: 'NEEDS_CLARIFICATION', reason: 'Paused at Clarify Gate'
    })

    const answer = (body: object) =>
      t.send('POST', '/api/tasks/one/clarify', { answers: { Q1: 'Red' }, continuePlan: true, ...body })
    expect((await answer({ expectedActivity: 'old' })).json.code).toBe('STALE_ACTIVITY')
    expect((await t.task()).records.clarifications.questions[0].answer).toBeUndefined()

    const expectedActivity = await t.token()
    const answers = await Promise.all([answer({ expectedActivity }), answer({ expectedActivity })])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(answers.find((a) => a.status === 200)!.json).toMatchObject({
      continued: true, clarifications: { questions: [{ answer: 'Red' }] }
    })
    await t.agents.answer(2, { output: PLAN })
    await t.agents.answer(2, { output: REVIEW })
    await t.idle()
    expect(t.events.filter((e) => e.type === 'task-updated').at(-1)!.badge).toBe('WORKBENCH_READY')
  })
})

describe('approve and split', () => {
  const editPlan = (): void => fs.appendFileSync(path.join(repo, 'tasks', SLUG, '02-master-plan.md'), '\nEdited.\n')

  it('approves in the answer, splits once in the background, and keeps the approval when that fails', async () => {
    const t = await setup({ approved: true })
    editPlan()
    const body = { split: true, expectedActivity: await t.token() }
    const answers = await Promise.all([t.act('approve', body), t.act('approve', body)])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409])
    expect(answers.find((a) => a.status === 200)!.json).toMatchObject({
      queued: true, result: { approvedSha256: expect.any(String), state: { badge: 'APPROVED' } }
    })
    expect(await t.task()).toMatchObject({ state: { badge: 'RUNNING' }, activity: { operations: [{ action: 'split' }] } })
    await t.agents.answer(1, CRASH)
    await vi.waitFor(() => expect(t.errors()).toHaveLength(1))
    expect(t.agents.total).toBe(1)
    expect(await t.task()).toMatchObject({ state: { badge: 'APPROVED' }, activity: { operations: [] } })
  })

  it('returns a refused approval to the sheet and does not split', async () => {
    const t = await setup({ approved: true })
    expect(await t.act('approve', { split: true })).toMatchObject({
      status: 400, json: { error: expect.stringContaining('not verified') }
    })
    const lease = await registerInFlightCommand({ taskDir: path.join(repo, 'tasks', SLUG), command: 'master' })
    expect((await t.act('approve', { split: true })).json.code).toBe('COMMAND_CONFLICT')
    await lease.complete({ status: 'completed' })
    expect((await t.task()).activity.operations).toEqual([])
    expect(t.agents.total).toBe(0)
    expect(t.errors()).toEqual([])
  })
})
