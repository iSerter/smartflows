import fs from 'node:fs'
import path from 'node:path'
import { loadProjectConfig } from '../engine/configLoader'
import { ACTIVITY_FILE } from '../engine/implementation/activity'
import { indexPath, validateIndex } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'

/**
 * Reports changes that did not go through this server: an IDE, `git`, or a `--direct` run.
 *
 * Reading a status creates and deletes `task.lock`, and agents write logs all the time. So only
 * files on an allowlist count. One wrong file would make every read cause the next one.
 */

export type WatchedChange =
  | { type: 'task'; slug: string }
  /** The task list or `smartflows.json`. */
  | { type: 'project'; configChanged: boolean }

export interface WatchLimits {
  /** A change is reported after this much silence… */
  quietMs: number
  /** …or after this time, if the changes do not stop. */
  maxWaitMs: number
  /** Watching goes on this long after the last client has left. */
  lingerMs: number
}

export type WatchFn = (
  dir: string,
  opts: { recursive: boolean; persistent: boolean },
  listener: (event: string, filename: string | null) => void
) => Pick<fs.FSWatcher, 'close' | 'on'>

export interface ProjectWatcherOptions {
  homeDir: string
  onChange: (projectId: string, change: WatchedChange) => void
  watch?: WatchFn
  clock?: () => number
  limits?: Partial<WatchLimits>
  warn?: (message: string) => void
}

const DEFAULT_LIMITS: WatchLimits = { quietMs: 300, maxWaitMs: 1_000, lingerMs: 60_000 }

const CONFIG_FILE = 'smartflows.json'
const BRIEF_FILE = '00-task-brief.md'
const MANIFEST_FILE = path.join('data', 'manifest.json')
const RUNTIME_DIR = '.smartflows'
/** The only runtime files that say something a page shows. */
const RUNTIME_FILES = new Set(['runtime.json', ACTIVITY_FILE])
const TASK_SUBDIRS = ['data', 'subtasks', RUNTIME_DIR]
/** The platform cannot watch recursively, or has no watchers or file handles left. */
const NO_RECURSION = new Set(['ERR_FEATURE_UNAVAILABLE_ON_PLATFORM', 'ENOSPC', 'EMFILE'])

const splitPath = (rel: string): string[] => rel.split(/[\\/]/).filter(Boolean)

/** Whether a change of this file says something about the task. `parts` starts below the task. */
export function isTaskFile(parts: string[]): boolean {
  if (parts[0] === RUNTIME_DIR) return parts.length === 2 && RUNTIME_FILES.has(parts[1]!)
  return (
    parts.length > 0 && !parts.some((p) => p.startsWith('.')) && /\.(md|json)$/.test(parts.at(-1)!)
  )
}

/** Whether the task list, or the directories to watch, may have changed. */
function isStructural(parts: string[]): boolean {
  if (parts.length === 0) return true
  if (parts.length === 1) return parts[0] === BRIEF_FILE || TASK_SUBDIRS.includes(parts[0]!)
  return path.join(...parts) === MANIFEST_FILE
}

const isInside = (root: string, target: string): boolean => {
  const rel = path.relative(root, target)
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel))
}

/** The real path of a directory, or null if there is none inside `root`. */
function realDirInside(root: string, dir: string): string | null {
  try {
    const real = fs.realpathSync(dir)
    return isInside(fs.realpathSync(root), real) && fs.statSync(real).isDirectory() ? real : null
  } catch {
    return null
  }
}

/** Never above `top`. Null if even that does not exist. */
function nearestExistingDir(top: string, dir: string): string | null {
  for (let at = dir; isInside(top, at); at = path.dirname(at)) {
    const real = realDirInside(top, at)
    if (real) return real
    if (at === top) break
  }
  return null
}

interface Target {
  /** Tells two watchers of the same directory apart. */
  role: string
  dir: string
  recursive: boolean
  /** Receives the path below `dir`. */
  onFile: (parts: string[]) => void
}

/** The watchers of one repository. */
class RepositoryWatch {
  private readonly open = new Map<string, { target: Target; close: () => void }>()
  private readonly pending = new Map<string, { since: number; timer: NodeJS.Timeout }>()
  private mode: 'recursive' | 'shallow' | 'off' = 'recursive'
  private tasksDir = 'tasks'
  private taskList: Set<string>
  private configChanged = false
  private closed = false

  constructor(
    private readonly projectId: string,
    private readonly repoRoot: string,
    private readonly opts: Required<Omit<ProjectWatcherOptions, 'limits'>> & {
      limits: WatchLimits
      /** Repositories with a warning. It outlives this watch. */
      warned: Set<string>
    }
  ) {
    this.readTasksDir()
    this.attach(false)
    this.taskList = this.readTaskList()
  }

  close(): void {
    this.closed = true
    for (const { timer } of this.pending.values()) clearTimeout(timer)
    this.pending.clear()
    this.closeAll()
  }

  private closeAll(): void {
    for (const { close } of this.open.values()) close()
    this.open.clear()
  }

  // ── What is there ────────────────────────────────────────────────────

  /** An invalid config keeps the directory that was known before. */
  private readTasksDir(): void {
    try {
      this.tasksDir = loadProjectConfig(this.repoRoot).effective.tasksDir
    } catch {
      /* The page shows the problem. */
    }
  }

  private worktreeTasks(): Array<{ slug: string; dir: string }> {
    const { homeDir } = this.opts
    let entries: ReturnType<typeof validateIndex>['valid']
    try {
      entries = validateIndex({ homeDir, parentRepoId: computeRepoId(this.repoRoot) }).valid
    } catch {
      return []
    }
    return entries.flatMap((entry) => {
      const dir = realDirInside(
        entry.worktreeDir,
        path.join(entry.worktreeDir, this.tasksDir, entry.slug)
      )
      return dir ? [{ slug: entry.slug, dir }] : []
    })
  }

  private primaryTasks(): Array<{ slug: string; dir: string }> {
    const root = realDirInside(this.repoRoot, path.resolve(this.repoRoot, this.tasksDir))
    if (!root) return []
    try {
      return fs
        .readdirSync(root, { withFileTypes: true })
        // A link is not a directory here, so nothing outside is followed.
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => ({ slug: d.name, dir: path.join(root, d.name) }))
    } catch {
      return []
    }
  }

  private readTaskList(): Set<string> {
    const list = new Set<string>()
    for (const { slug, dir } of [...this.primaryTasks(), ...this.worktreeTasks()]) {
      if (fs.existsSync(path.join(dir, MANIFEST_FILE))) list.add(slug)
    }
    return list
  }

  private targets(): Target[] {
    const root = fs.realpathSync(this.repoRoot)
    const tasksPath = path.resolve(root, this.tasksDir)
    const tasksRoot = realDirInside(root, tasksPath)
    const targets: Target[] = []

    targets.push({
      role: 'root',
      dir: root,
      recursive: false,
      onFile: ([name]) => {
        if (name === CONFIG_FILE) {
          this.configChanged = true
          this.schedule(null)
        } else if (name === splitPath(this.tasksDir)[0]) {
          this.schedule(null)
        }
      }
    })
    // Tells when a missing or nested tasks directory appears or goes away.
    const parent = nearestExistingDir(root, path.dirname(tasksPath))
    if (parent && parent !== root) {
      targets.push({
        role: 'parent',
        dir: parent,
        recursive: false,
        onFile: () => this.schedule(null)
      })
    }

    const wholeTask = (slug: string, dir: string, recursive: boolean): Target[] => [
      { role: `task:${slug}`, dir, recursive, onFile: (parts) => this.onTaskPath(slug, parts) },
      ...(recursive
        ? []
        : TASK_SUBDIRS.flatMap((name) => {
            const sub = realDirInside(dir, path.join(dir, name))
            return sub
              ? [{
                  role: `task:${slug}`,
                  dir: sub,
                  recursive: false,
                  onFile: (parts: string[]) => this.onTaskPath(slug, [name, ...parts])
                }]
              : []
          }))
    ]
    if (tasksRoot) {
      // With the whole repository as tasks directory, a recursive watcher would see every build.
      const recursive = this.mode === 'recursive' && tasksRoot !== root
      targets.push({
        role: 'tasks',
        dir: tasksRoot,
        recursive,
        onFile: ([slug, ...rest]) => {
          if (slug && !slug.startsWith('.')) this.onTaskPath(slug, rest)
        }
      })
      if (!recursive) {
        for (const { slug, dir } of this.primaryTasks()) targets.push(...wholeTask(slug, dir, false))
      }
    }
    for (const { slug, dir } of this.worktreeTasks()) {
      targets.push(...wholeTask(slug, dir, this.mode === 'recursive'))
    }

    // `<home>/worktrees/<repoId>/index.json`, or the nearest directory where it will appear.
    const { homeDir } = this.opts
    const indexFile = indexPath(homeDir, computeRepoId(this.repoRoot))
    const indexDir = nearestExistingDir(homeDir, path.dirname(indexFile))
    if (indexDir) {
      const next = path.relative(indexDir, path.join(fs.realpathSync(homeDir), path.relative(homeDir, indexFile)))
      targets.push({
        role: 'index',
        dir: indexDir,
        recursive: false,
        onFile: ([name]) => {
          if (name === splitPath(next)[0]) this.schedule(null)
        }
      })
    }
    return targets
  }

  // ── Watching ─────────────────────────────────────────────────────────

  /** Opens what is missing and closes what is gone. */
  private attach(replay: boolean): void {
    if (this.closed || this.mode === 'off') return
    const wanted = new Map<string, Target>()
    try {
      for (const target of this.targets()) {
        // A directory that was replaced is another one, although its path is the same.
        const { dev, ino } = fs.statSync(target.dir)
        wanted.set([target.role, target.dir, dev, ino, target.recursive].join('|'), target)
      }
    } catch (err) {
      // Something disappeared meanwhile. Its own event leads back here.
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') this.warnOnce(err)
      return
    }
    for (const [key, { close }] of this.open) {
      if (wanted.has(key)) continue
      this.open.delete(key)
      close()
    }
    for (const [key, target] of wanted) {
      if (this.open.has(key)) continue
      const before: string = this.mode
      this.openOne(key, target)
      // Another mode has already opened everything it needs.
      if (this.mode !== before) return
      if (replay && this.open.has(key)) this.replay(target)
    }
  }

  private openOne(key: string, target: Target): void {
    try {
      const watcher = this.opts.watch(
        target.dir,
        { recursive: target.recursive, persistent: false },
        (_event, filename) => {
          if (filename && this.open.has(key)) target.onFile(splitPath(filename))
        }
      )
      this.open.set(key, { target, close: () => watcher.close() })
      watcher.on('error', (err: Error) => {
        if (!this.open.delete(key)) return
        watcher.close()
        this.onWatchError(err)
      })
    } catch (err) {
      this.onWatchError(err)
    }
  }

  /** Files that were written before their new directory was watched. */
  private replay(target: Target): void {
    try {
      for (const name of fs.readdirSync(target.dir)) target.onFile([name])
    } catch {
      /* It is gone again. */
    }
  }

  private onWatchError(err: unknown): void {
    if (this.closed || this.mode === 'off') return
    const code = (err as NodeJS.ErrnoException).code ?? ''
    if (code === 'ENOENT') return this.schedule(null)
    if (!NO_RECURSION.has(code)) return this.warnOnce(err)
    this.closeAll()
    if (this.mode === 'recursive') {
      this.mode = 'shallow'
      this.attach(false)
    } else {
      this.mode = 'off'
      this.warnOnce(err)
    }
  }

  private warnOnce(err: unknown): void {
    const { warned } = this.opts
    if (warned.has(this.projectId)) return
    warned.add(this.projectId)
    const reason = err instanceof Error ? err.message : String(err)
    this.opts.warn(
      `Changes on disk in ${this.repoRoot} may only show after the page gets focus: ${reason}`
    )
  }

  // ── Reporting ────────────────────────────────────────────────────────

  private onTaskPath(slug: string, parts: string[]): void {
    if (isTaskFile(parts)) this.schedule(slug)
    if (isStructural(parts)) this.schedule(null)
  }

  /** `null` stands for the repository itself. */
  private schedule(slug: string | null): void {
    if (this.closed || this.mode === 'off') return
    const key = slug ?? ''
    const now = this.opts.clock()
    const { quietMs, maxWaitMs } = this.opts.limits
    const since = this.pending.get(key)?.since ?? now
    clearTimeout(this.pending.get(key)?.timer)
    const wait = Math.max(0, Math.min(quietMs, since + maxWaitMs - now))
    const timer = setTimeout(() => {
      this.pending.delete(key)
      if (slug === null) this.checkProject()
      else this.reportTask(slug)
    }, wait)
    timer.unref()
    this.pending.set(key, { since, timer })
  }

  private reportTask(slug: string): void {
    // Also reports a task that was just removed, so that an open page notices.
    const isTask =
      this.taskList.has(slug) ||
      [...this.primaryTasks(), ...this.worktreeTasks()].some(
        (t) =>
          t.slug === slug &&
          [MANIFEST_FILE, BRIEF_FILE].some((file) => fs.existsSync(path.join(t.dir, file)))
      )
    if (isTask) this.opts.onChange(this.projectId, { type: 'task', slug })
  }

  private checkProject(): void {
    const { configChanged } = this
    this.configChanged = false
    if (configChanged) this.readTasksDir()
    this.attach(true)
    const before = this.taskList
    this.taskList = this.readTaskList()
    const sameList =
      before.size === this.taskList.size && [...before].every((slug) => this.taskList.has(slug))
    if (configChanged || !sameList) {
      this.opts.onChange(this.projectId, { type: 'project', configChanged })
    }
  }
}

/** Watches the repositories that a connected page has read. */
export class ProjectWatcher {
  private readonly opts: ConstructorParameters<typeof RepositoryWatch>[2]
  /** Every repository that was read, with its root. */
  private readonly wanted = new Map<string, string>()
  private readonly watches = new Map<string, RepositoryWatch>()
  private clients = 0
  private linger: NodeJS.Timeout | undefined
  private closed = false

  constructor(opts: ProjectWatcherOptions) {
    this.opts = {
      watch: (dir, watchOpts, listener) => fs.watch(dir, watchOpts, listener),
      clock: Date.now,
      warn: (message) => console.error(message),
      ...opts,
      limits: { ...DEFAULT_LIMITS, ...opts.limits },
      warned: new Set()
    }
  }

  /** Call this before reading, so that no change falls between the two. */
  noteRead(projectId: string, repoRoot: string): void {
    if (this.closed) return
    this.wanted.set(projectId, repoRoot)
    if (this.clients > 0) this.start(projectId, repoRoot)
  }

  clientJoined(): void {
    if (this.closed) return
    this.clients++
    clearTimeout(this.linger)
    for (const [projectId, repoRoot] of this.wanted) this.start(projectId, repoRoot)
  }

  clientLeft(): void {
    if (this.closed || --this.clients > 0) return
    this.linger = setTimeout(() => this.stopAll(), this.opts.limits.lingerMs)
    this.linger.unref()
  }

  remove(projectId: string): void {
    this.wanted.delete(projectId)
    this.watches.get(projectId)?.close()
    this.watches.delete(projectId)
  }

  close(): void {
    this.closed = true
    clearTimeout(this.linger)
    this.stopAll()
  }

  private start(projectId: string, repoRoot: string): void {
    if (this.watches.has(projectId)) return
    this.watches.set(projectId, new RepositoryWatch(projectId, repoRoot, this.opts))
  }

  private stopAll(): void {
    for (const watch of this.watches.values()) watch.close()
    this.watches.clear()
  }
}
