import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { installLandingFixture, put, repo, sh, tmp } from '../engine/implementation/testing/landingFixture'
import { ensureTaskWorktree } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import { createSmartFlowsApp } from './app'

installLandingFixture()

type Json = Record<string, any>
let server: ReturnType<typeof createSmartFlowsApp>
let homeDir: string

beforeEach(() => {
  homeDir = path.join(tmp, 'server-home')
  server = createSmartFlowsApp({ defaultRepoRoot: repo, homeDir })
})
afterEach(() => server.shutdown())

const headers = () => ({ Host: '127.0.0.1:4317', 'X-SmartFlows-Token': server.bootstrapToken })

async function send(method: string, url: string, body?: unknown): Promise<{ status: number; json: Json }> {
  const res = await server.app.request(`http://127.0.0.1:4317${url}`, {
    method,
    headers: headers(),
    ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) })
  })
  return { status: res.status, json: (await res.json()) as Json }
}

/** Names of the live events that the given work causes. */
async function eventsOf(work: () => Promise<unknown>): Promise<string[]> {
  const res = await server.app.request('http://127.0.0.1:4317/api/events', { headers: headers() })
  const reader = res.body!.getReader()
  await reader.read()
  await work()
  await server.shutdown()
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return [...text.matchAll(/^event: (.+)$/gm)].map((m) => m[1]!)
    text += new TextDecoder().decode(value)
  }
}

const createTask = (slug = 'one') => send('POST', '/api/tasks', { slug, briefContent: '# One\n' })

describe('an unknown project', () => {
  const task = '/api/tasks/one'
  const reads = [
    '/api/doctor', '/api/config', '/api/tasks', task, `${task}/implementation`,
    `${task}/implementation/diff?subtask=T01`, '/api/runs', '/api/alerts', '/api/github/status'
  ]
  const writes: Array<[string, string, object]> = [
    ['PUT', '/api/config', { config: { version: 1 } }],
    ['POST', '/api/tasks', { slug: 'two' }],
    ['PUT', `${task}/brief`, { content: 'x' }],
    ['PUT', `${task}/master-plan`, { content: 'x' }],
    ['POST', `${task}/notes`, { text: 'x' }],
    ['POST', `${task}/clarify`, { answers: {} }],
    ['POST', `${task}/preview`, { action: 'plan' }],
    ['POST', `${task}/workflow/preview`, { workflow: 'plan-deep' }],
    ['POST', `${task}/actions/set-workflow`, { workflow: 'plan-deep', token: 'tok' }],
    ['POST', '/api/github/tasks/one/sync', {}],
    ['DELETE', '/api/github/tasks/one', {}],
    ...[
      'plan', 'propose', 'review', 'master', 'approve', 'split', 'archive-proposal', 'restore-proposal',
      'resolve-conflict', 'complete', 'cancel', 'reopen', 'implement', 'check', 'stop-implementation',
      'ack-baseline'
    ].map((a): [string, string, object] => ['POST', `${task}/actions/${a}`, {}]),
    ['POST', `${task}/actions/dismiss-escalation`, { escalationId: 'E1', rationale: 'x' }],
    ['POST', `${task}/actions/ack-protected-paths`, { subtaskId: 'T01' }]
  ]
  const refused = { status: 404, json: { ok: false, code: 'PROJECT_NOT_FOUND', error: "Unknown project 'gone'." } }

  it.each(reads)('is refused by GET %s', async (url) => {
    expect(await send('GET', `${url}${url.includes('?') ? '&' : '?'}projectId=gone`)).toEqual(refused)
  })

  it.each(writes)('is refused by %s %s, and nothing changes', async (method, url, body) => {
    await createTask()
    const before = sh(['status', '--porcelain', '-uall'])
    const brief = fs.readFileSync(path.join(repo, 'tasks/one/00-task-brief.md'), 'utf-8')
    expect(await send(method, `${url}?projectId=gone`, { ...body, projectId: 'gone' })).toEqual(refused)
    expect(sh(['status', '--porcelain', '-uall'])).toBe(before)
    expect(fs.readFileSync(path.join(repo, 'tasks/one/00-task-brief.md'), 'utf-8')).toBe(brief)
  })
})

describe('status codes', () => {
  it('tells a missing task from a damaged one', async () => {
    await createTask()
    expect(await send('GET', '/api/tasks/nope')).toMatchObject({ status: 404, json: { code: 'TASK_NOT_FOUND' } })
    for (const content of ['{', '{"version":1}']) {
      put('tasks/one/data/manifest.json', content)
      const { status, json } = await send('GET', '/api/tasks/one')
      expect(status).toBe(500)
      expect(json).not.toHaveProperty('code')
      expect((await send('POST', '/api/tasks/one/actions/complete', {})).status).toBe(500)
    }
  })

  it('refuses a write to a missing task without creating its directory', async () => {
    const calls: Array<[string, string, object]> = [
      ['PUT', 'brief', { content: 'x' }], ['PUT', 'master-plan', { content: 'x' }], ['POST', 'notes', { text: 'x' }],
      ['POST', 'clarify', { answers: {} }], ['POST', 'actions/approve', {}], ['POST', 'actions/complete', {}],
      ['POST', 'actions/plan', { wait: true }]
    ]
    for (const [method, rest, body] of calls) {
      expect(await send(method, `/api/tasks/nope/${rest}`, body), rest).toMatchObject({
        status: 404, json: { code: 'TASK_NOT_FOUND' }
      })
    }
    expect(fs.existsSync(path.join(repo, 'tasks/nope'))).toBe(false)
  })

  it('answers 409 for a master plan only when the file changed', async () => {
    await createTask()
    const save = (body: object) => send('PUT', '/api/tasks/one/master-plan', body)
    expect((await save({ content: 'v1' })).status).toBe(200)
    expect(await save({ content: 'v2', expectedSha256: 'deadbeef' })).toMatchObject({
      status: 409, json: { code: 'CAS_CONFLICT', currentSha256: expect.any(String) }
    })
    expect((await save({})).status).toBe(400)
    put('tasks/one/data/manifest.json', '{')
    expect((await save({ content: 'v2' })).status).toBe(500)
  })

  it('refuses invalid bodies and changes nothing', async () => {
    await createTask()
    for (const body of ['', '{', '{}', '{"content":1}']) {
      expect((await send('PUT', '/api/tasks/one/brief', body)).status, body).toBe(400)
    }
    expect(fs.readFileSync(path.join(repo, 'tasks/one/00-task-brief.md'), 'utf-8')).toBe('# One\n')
    expect((await send('PUT', '/api/config', '')).status).toBe(400)
    expect((await send('POST', '/api/tasks/one/actions/approve', {})).status).toBe(400)
  })

  it('still registers a repository that the CLI names by path', async () => {
    const other = path.join(tmp, 'cli-repo')
    fs.mkdirSync(other)
    sh(['init', '-q'], other)
    const reply = await send('POST', '/api/tasks/nope/actions/complete', { repoRoot: other })
    expect(reply).toMatchObject({ status: 404, json: { code: 'TASK_NOT_FOUND' } })
    expect((await send('GET', `/api/tasks?projectId=${computeRepoId(other)}`)).status).toBe(200)
    expect((await send('POST', '/api/tasks/nope/actions/complete', { repoRoot: `${other}-gone` })).status).toBe(400)
  })
})

describe('change events', () => {
  it('announces repositories only when the list changes', async () => {
    const other = path.join(tmp, 'other')
    fs.mkdirSync(other)
    const events = await eventsOf(async () => {
      const { json } = await send('POST', '/api/projects', { path: other })
      await send('POST', '/api/projects', { path: other })
      await send('DELETE', `/api/projects/${json.project.id}`)
      await send('DELETE', `/api/projects/${json.project.id}`)
    })
    expect(events).toEqual(['projects-updated', 'projects-updated'])
  })

  it('announces a saved config, but not a refused one', async () => {
    const events = await eventsOf(async () => {
      expect((await send('PUT', '/api/config', { config: { version: 1 } })).status).toBe(200)
      expect((await send('PUT', '/api/config', { config: { version: 1, nope: 1 } })).status).toBe(400)
    })
    expect(events).toEqual(['project-updated'])
  })

  it('announces a new task', async () => {
    expect(await eventsOf(createTask)).toEqual(['task-updated', 'project-updated'])
  })

  it('announces a removed worktree once', async () => {
    const remote = path.join(tmp, 'events-remote.git')
    sh(['init', '-q', '--bare', '-b', 'main', remote])
    sh(['remote', 'add', 'origin', remote])
    sh(['push', '-q', 'origin', 'HEAD:main'])
    await ensureTaskWorktree({
      primaryRepoRoot: repo, homeDir, parentRepoId: computeRepoId(repo), slug: 'gh-1', branch: 'smartflows/gh-1',
      remote: 'origin', baseBranch: 'main', issueNumber: 1
    })
    const events = await eventsOf(async () => {
      expect((await send('DELETE', '/api/github/tasks/gh-1')).json).toEqual({ ok: true, removed: true })
      await send('DELETE', '/api/github/tasks/gh-1')
    })
    expect(events).toEqual(['project-updated'])
  })
})
