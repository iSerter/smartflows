import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { addEntry, removeEntry } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import {
  ProjectWatcher,
  isTaskFile,
  type ProjectWatcherOptions,
  type WatchFn
} from './projectWatcher'

const ID = 'p1'
let tmp: string
let repo: string
let homeDir: string
let changes: string[]
let warnings: string[]
let watcher: ProjectWatcher | undefined

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-watch-')))
  repo = path.join(tmp, 'repo')
  homeDir = path.join(tmp, 'home')
  fs.mkdirSync(homeDir)
  put('smartflows.json', '{"version":1}')
  addTask('one')
  changes = []
  warnings = []
})
afterEach(() => {
  watcher?.close()
  watcher = undefined
  vi.useRealTimers()
  fs.rmSync(tmp, { recursive: true, force: true })
})

function put(file: string, text = 'x', root = repo): void {
  const abs = path.join(root, file)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, text)
}
function addTask(slug: string, root = repo, tasksDir = 'tasks'): void {
  put(`${tasksDir}/${slug}/00-task-brief.md`, '# Brief', root)
  put(`${tasksDir}/${slug}/data/manifest.json`, '{}', root)
}

function create(over: Partial<ProjectWatcherOptions> = {}): ProjectWatcher {
  watcher = new ProjectWatcher({
    homeDir,
    onChange: (_id, c) =>
      changes.push(c.type === 'task' ? c.slug : c.configChanged ? 'config' : 'list'),
    warn: (message) => warnings.push(message),
    ...over
  })
  return watcher
}

const settle = (ms = 700) => new Promise((resolve) => setTimeout(resolve, ms))

/** Real files. The first pause lets late events of the setup pass. */
async function watching(over: Partial<ProjectWatcherOptions> = {}): Promise<void> {
  const w = create({ limits: { quietMs: 60, maxWaitMs: 200 }, ...over })
  w.clientJoined()
  w.noteRead(ID, repo)
  await settle()
  changes.length = 0
}
const seen = (change: string) =>
  expect.poll(() => changes, { timeout: 4_000, interval: 20 }).toContain(change)

/** Like Linux without a recursive watcher. */
const shallowOnly: WatchFn = (dir, opts, listener) => {
  if (opts.recursive) {
    throw Object.assign(new Error('Not available'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
  }
  return fs.watch(dir, opts, listener)
}

describe('the allowlist', () => {
  it.each([
    ['00-task-brief.md', true],
    ['data/manifest.json', true],
    ['subtasks/T01.md', true],
    ['.smartflows/runtime.json', true],
    ['.smartflows/implement-activity.json', true],
    ['.smartflows/logs/implement-claude-abc123.jsonl', false],
    ['.smartflows/task.lock', false],
    ['.smartflows/logs/run.json', false],
    ['.smartflows/staging/plan.md', false],
    ['.smartflows/.runtime.json.1.a-b.tmp', false],
    ['data/.manifest.json.1.a-b.tmp', false],
    ['.hidden/note.md', false],
    ['screenshot.png', false]
  ])('%s: %s', (file, counts) => expect(isTaskFile(file.split('/'))).toBe(counts))
})

describe.each([
  ['recursive', undefined],
  ['shallow', shallowOnly]
])('real files with %s watchers', (_name, watch) => {
  const start = () => watching(watch ? { watch } : {})

  it('reports the task of a changed file, and nothing for locks and logs', async () => {
    await start()
    put('tasks/one/.smartflows/task.lock')
    put('tasks/one/.smartflows/logs/run.json')
    fs.rmSync(path.join(repo, 'tasks/one/.smartflows/task.lock'))
    put('tasks/one/notes.txt')
    put('unrelated.md')
    await settle()
    expect(changes).toEqual([])

    for (const file of ['00-task-brief.md', 'data/02-decisions.json', '.smartflows/runtime.json']) {
      put(`tasks/one/${file}`, 'changed')
      await seen('one')
      await settle()
      expect(new Set(changes)).toEqual(new Set(['one']))
      changes.length = 0
    }
    expect(warnings).toEqual([])
  })

  it('reports new and removed tasks, and follows a new one', async () => {
    await start()
    addTask('two')
    await seen('list')
    await settle()
    changes.length = 0
    put('tasks/two/data/02-decisions.json')
    await seen('two')
    fs.rmSync(path.join(repo, 'tasks/two'), { recursive: true })
    await seen('list')
  })

  it('follows a tasks directory that appears later, moves or is replaced', async () => {
    fs.rmSync(path.join(repo, 'tasks'), { recursive: true })
    await start()
    addTask('late')
    await seen('list')
    await settle()

    changes.length = 0
    addTask('nested', repo, 'work/plans')
    put('smartflows.json', '{"version":1,"tasksDir":"work/plans"}')
    await seen('config')
    await settle()
    changes.length = 0
    put('work/plans/nested/00-task-brief.md', 'changed')
    await seen('nested')

    fs.rmSync(path.join(repo, 'work/plans'), { recursive: true })
    await seen('list')
    await settle()
    changes.length = 0
    addTask('again', repo, 'work/plans')
    await seen('list')
    await settle()
    changes.length = 0
    put('work/plans/again/00-task-brief.md', 'changed')
    await seen('again')
  })

  it('attaches and detaches worktree tasks', async () => {
    await start()
    const worktreeDir = path.join(tmp, 'worktree')
    put('.git', 'gitdir: elsewhere', worktreeDir)
    addTask('gh-7', worktreeDir)
    const parentRepoId = computeRepoId(repo)
    await addEntry({
      homeDir,
      parentRepoId,
      entry: {
        slug: 'gh-7',
        worktreeDir,
        branch: 'smartflows/gh-7',
        baseBranch: 'main',
        baseSha: 'a'.repeat(40),
        issueNumber: 7,
        createdAt: new Date().toISOString(),
        source: 'github'
      }
    })
    await seen('list')
    await settle()
    changes.length = 0
    put('tasks/gh-7/00-task-brief.md', 'changed', worktreeDir)
    await seen('gh-7')

    changes.length = 0
    await removeEntry({ homeDir, parentRepoId, slug: 'gh-7' })
    await seen('list')
    await settle()
    changes.length = 0
    put('tasks/gh-7/00-task-brief.md', 'again', worktreeDir)
    await settle()
    expect(changes).toEqual([])
  })

  it('does not follow links out of the repository', async () => {
    const outside = path.join(tmp, 'outside')
    addTask('linked', outside)
    fs.symlinkSync(path.join(outside, 'tasks/linked'), path.join(repo, 'tasks/linked'))
    await start()
    put('tasks/linked/00-task-brief.md', 'changed', outside)
    await settle()
    expect(changes).toEqual([])
  })
})

describe('limits and errors with a fake watcher', () => {
  type Fake = EventEmitter & {
    dir: string
    recursive: boolean
    closed: boolean
    close: () => void
    change: (file: string | null) => void
  }
  let fakes: Fake[]
  let refuse: (recursive: boolean) => string | undefined
  const watch: WatchFn = (dir, { recursive, persistent }, listener) => {
    expect(persistent).toBe(false)
    const code = refuse(recursive)
    if (code) throw Object.assign(new Error(code), { code })
    const fake = Object.assign(new EventEmitter(), {
      dir,
      recursive,
      closed: false,
      close: () => void (fake.closed = true),
      change: (file: string | null) => listener('change', file)
    }) as Fake
    fakes.push(fake)
    return fake as unknown as ReturnType<WatchFn>
  }
  const open = () => fakes.filter((f) => !f.closed)
  const tasks = () => open().find((f) => f.dir === path.join(repo, 'tasks'))!

  beforeEach(() => {
    vi.useFakeTimers()
    fakes = []
    refuse = () => undefined
  })

  it('waits for 300 ms of quiet, and 1 second at most', () => {
    const w = create({ watch })
    w.clientJoined()
    w.noteRead(ID, repo)
    tasks().change('one/00-task-brief.md')
    vi.advanceTimersByTime(299)
    expect(changes).toEqual([])
    vi.advanceTimersByTime(1)
    expect(changes).toEqual(['one'])

    for (let i = 0; i < 10; i++) {
      tasks().change('one/00-task-brief.md')
      vi.advanceTimersByTime(100)
    }
    expect(changes).toEqual(['one', 'one'])
    tasks().change(null)
    vi.advanceTimersByTime(5_000)
    expect(changes).toEqual(['one', 'one'])
  })

  it('watches only what was read, while a client is connected and 60 seconds longer', () => {
    const w = create({ watch })
    w.noteRead(ID, repo)
    expect(fakes).toEqual([])
    w.clientJoined()
    w.clientJoined()
    const first = open().length
    expect(first).toBeGreaterThan(0)
    w.noteRead(ID, repo)
    expect(open()).toHaveLength(first)

    w.clientLeft()
    vi.advanceTimersByTime(120_000)
    expect(open()).toHaveLength(first)
    w.clientLeft()
    vi.advanceTimersByTime(59_000)
    w.clientJoined()
    vi.advanceTimersByTime(120_000)
    expect(open()).toHaveLength(first)
    w.clientLeft()
    vi.advanceTimersByTime(60_000)
    expect(open()).toEqual([])

    w.clientJoined()
    expect(open()).toHaveLength(first)
    w.remove(ID)
    expect(open()).toEqual([])
    w.noteRead(ID, repo)
    tasks().change('one/00-task-brief.md')
    w.close()
    expect(open()).toEqual([])
    vi.advanceTimersByTime(5_000)
    expect(changes).toEqual([])
    w.noteRead(ID, repo)
    w.clientJoined()
    expect(open()).toEqual([])
  })

  it.each(['ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', 'ENOSPC', 'EMFILE'])(
    'goes on with shallow watchers after %s, at the start or later',
    (code) => {
      const w = create({ watch })
      refuse = (recursive) => (recursive ? code : undefined)
      w.clientJoined()
      w.noteRead(ID, repo)
      const dirs = () => open().map((f) => path.relative(repo, f.dir))
      expect(dirs()).toEqual(expect.arrayContaining(['', 'tasks', 'tasks/one', 'tasks/one/data']))
      expect(open().some((f) => f.recursive)).toBe(false)

      w.remove(ID)
      refuse = () => undefined
      w.noteRead(ID, repo)
      tasks().emit('error', Object.assign(new Error(code), { code }))
      expect(open().some((f) => f.recursive)).toBe(false)
      expect(dirs()).toContain('tasks/one/data')
      expect(warnings).toEqual([])
    }
  )

  it('warns once and stops when shallow watchers fail too', () => {
    const w = create({ watch })
    refuse = () => 'ENOSPC'
    w.clientJoined()
    w.noteRead(ID, repo)
    expect(warnings).toHaveLength(1)
    expect(open()).toEqual([])
    w.clientLeft()
    vi.advanceTimersByTime(60_000)
    w.clientJoined()
    expect(warnings).toHaveLength(1)
  })

  it('survives any other error of a watcher', () => {
    const w = create({ watch })
    w.clientJoined()
    w.noteRead(ID, repo)
    tasks().emit('error', Object.assign(new Error('Denied'), { code: 'EACCES' }))
    expect(warnings).toHaveLength(1)
  })
})
