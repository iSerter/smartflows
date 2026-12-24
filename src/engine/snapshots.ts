import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { CliEvent } from '@iserter/cli-agents'
import type { HumanNote } from '../schemas/artifacts'
import { checkoutTreeInto, createOwnedDir } from './implementation/buildTrees'
import { HardenedGit } from './implementation/gitPlumbing'
import { getDirtyWorkingTreePaths } from './inventory'
import { getProcessStartTime, isProcessOwnerAlive } from './processIdentity'
import { renderScopedNotesForRunMarkdown } from './renderers'
import { computeRepoId, getSmartFlowsHomeDir, writeTextAtomic } from './utils'

export interface SnapshotOwnerFile {
  runId: string
  repoRoot: string
  pid: number
  processStartTime: string
  createdAt: string
}

/** Plan against a commit that contains built code instead of the primary checkout. */
export interface SnapshotSource {
  /** Integration tip to materialize. */
  commit: string
  /** The run's base commit, which supplies every protected path. */
  restoreFrom: string
  /**
   * Exact matcher for protected paths, including any tracked hooks directory. It should
   * ignore case, because `claude.md` is `CLAUDE.md` on a default macOS checkout.
   */
  matches: (filePath: string) => boolean
}

export interface CreateScrubbedSnapshotOptions {
  repoRoot: string
  tasksDir: string
  slug: string
  runId?: string
  includeWorkingTree: boolean
  /**
   * Relative paths inside `tasks/<slug>/` authorized to be copied into this
   * snapshot (e.g. `['00-task-brief.md', 'data/00-context.json']`).
   */
  authorizedTaskRelativePaths: string[]
  /**
   * All human notes in `data/00-notes.json` + the subset `inputNoteIds` allowed
   * into this run's rendered `notes-for-run.md` (§3.2 item 3).
   */
  allNotes?: HumanNote[]
  inputNoteIds?: string[]
  /** Work root override for tests (defaults to `~/.smartflows/work`). */
  workRootDir?: string
  /** When set, `includeWorkingTree` is ignored and the call returns a promise. */
  source?: SnapshotSource
}

export interface ScrubbedSnapshotHandle {
  /** Name of the snapshot directory. With `source` it gets a random suffix. */
  runId: string
  snapshotDir: string
  snapshotTaskDir: string
  dirtyPathsApplied: string[]
  cleanup(): void
}

function hasGitHead(repoRoot: string): boolean {
  try {
    execFileSync('git', ['rev-parse', '--verify', 'HEAD'], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 5000
    })
    return true
  } catch {
    return false
  }
}

/**
 * Creates an external `0700` detached snapshot under
 * `~/.smartflows/work/<repoId>/<runId>/`, optionally overlays dirty working-tree
 * edits outside `<tasksDir>`, completely deletes `<snapshot>/<tasksDir>/`, and
 * stages ONLY the authorized inputs + scoped `notes-for-run.md` (§3.2).
 *
 * With `source`, the snapshot is a plain directory made from that commit through
 * hardened git, so nothing a builder committed can run on the host or steer the planner.
 */
export function createScrubbedSnapshot(
  opts: CreateScrubbedSnapshotOptions & { source?: undefined }
): ScrubbedSnapshotHandle
export function createScrubbedSnapshot(
  opts: CreateScrubbedSnapshotOptions & { source: SnapshotSource }
): Promise<ScrubbedSnapshotHandle>
export function createScrubbedSnapshot(
  opts: CreateScrubbedSnapshotOptions
): ScrubbedSnapshotHandle | Promise<ScrubbedSnapshotHandle>
export function createScrubbedSnapshot(
  opts: CreateScrubbedSnapshotOptions
): ScrubbedSnapshotHandle | Promise<ScrubbedSnapshotHandle> {
  return opts.source ? createSnapshotFromSource(opts, opts.source) : createSnapshotFromHead(opts)
}

async function createSnapshotFromSource(
  opts: CreateScrubbedSnapshotOptions,
  source: SnapshotSource
): Promise<ScrubbedSnapshotHandle> {
  const git = await HardenedGit.open(opts.repoRoot)
  const treeOf = async (rev: string, role: string): Promise<string> => {
    const commit = await git.resolveCommit(rev)
    if (!commit) {
      throw new Error(`Cannot create planning snapshot: ${role} commit '${rev}' does not exist`)
    }
    return git.treeOf(commit)
  }
  const sourceTree = await treeOf(source.commit, 'source')
  const baseTree = await treeOf(source.restoreFrom, 'restore')
  const restored = await git.restorePaths(sourceTree, baseTree, source.matches)
  const treeSha = await git.computeCodeTreeSha(restored, opts.tasksDir)

  const owned = createOwnedDir({
    repoRoot: opts.repoRoot,
    label: opts.runId ?? 'snapshot',
    workRootDir: opts.workRootDir
  })
  try {
    await checkoutTreeInto(git, treeSha, owned.dir)
    removeNonDirectoryParents(owned.dir, opts.tasksDir)
    return {
      runId: owned.id,
      snapshotDir: owned.dir,
      snapshotTaskDir: stageTaskArtifacts(opts, owned.dir),
      dirtyPathsApplied: [],
      cleanup: () => owned.cleanup()
    }
  } catch (err) {
    owned.cleanup()
    throw err
  }
}

/**
 * Removes a committed file or symlink sitting where a parent of `relDir` belongs, so that
 * staging cannot write through it. Checked on disk because the file system may ignore case.
 */
function removeNonDirectoryParents(rootDir: string, relDir: string): void {
  let current = rootDir
  for (const segment of relDir.split('/').filter((s) => s && s !== '.')) {
    current = path.join(current, segment)
    const st = fs.lstatSync(current, { throwIfNoEntry: false })
    if (!st) return
    if (!st.isDirectory()) {
      fs.unlinkSync(current)
      return
    }
  }
}

function createSnapshotFromHead(opts: CreateScrubbedSnapshotOptions): ScrubbedSnapshotHandle {
  const runId = opts.runId ?? `${Date.now()}-${randomUUID().slice(0, 8)}`
  const repoId = computeRepoId(opts.repoRoot)
  const workBase = opts.workRootDir ?? path.join(getSmartFlowsHomeDir(), 'work')
  const repoWorkDir = path.join(workBase, repoId)
  fs.mkdirSync(repoWorkDir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(repoWorkDir, 0o700)
  } catch {
    /* ignore */
  }

  const snapshotDir = path.join(repoWorkDir, runId)
  let usedGitWorktree = false

  if (hasGitHead(opts.repoRoot)) {
    execFileSync('git', ['worktree', 'add', '--detach', '--force', snapshotDir, 'HEAD'], {
      cwd: opts.repoRoot,
      stdio: ['ignore', 'ignore', 'pipe'],
      timeout: 30_000
    })
    usedGitWorktree = true
  } else {
    // Fallback for brand-new repos with no commits yet
    fs.mkdirSync(snapshotDir, { recursive: true, mode: 0o700 })
    copyDirectoryFiltered(opts.repoRoot, snapshotDir, new Set(['.git', 'node_modules', opts.tasksDir]))
  }

  try {
    fs.chmodSync(snapshotDir, 0o700)
  } catch {
    /* ignore */
  }

  // Record process owner inside `<repoWorkDir>/.owner-<runId>.json` (outside snapshotDir so it stays invisible to repo globs)
  const ownerMetaPath = path.join(repoWorkDir, `.owner-${runId}.json`)
  const ownerMeta: SnapshotOwnerFile = {
    runId,
    repoRoot: opts.repoRoot,
    pid: process.pid,
    processStartTime: getProcessStartTime(process.pid) ?? '',
    createdAt: new Date().toISOString()
  }
  fs.writeFileSync(ownerMetaPath, JSON.stringify(ownerMeta, null, 2), { mode: 0o600 })

  // Overlay dirty working-tree files outside `<tasksDir>` when enabled (§3.2 item 2)
  const dirtyPathsApplied: string[] = []
  if (opts.includeWorkingTree && usedGitWorktree) {
    const dirty = getDirtyWorkingTreePaths(opts.repoRoot, opts.tasksDir)
    for (const rel of dirty) {
      const src = path.join(opts.repoRoot, rel)
      const dst = path.join(snapshotDir, rel)
      if (fs.existsSync(src)) {
        const st = fs.lstatSync(src)
        if (st.isFile() || st.isSymbolicLink()) {
          fs.mkdirSync(path.dirname(dst), { recursive: true })
          fs.cpSync(src, dst, { force: true })
          dirtyPathsApplied.push(rel)
        }
      } else if (fs.existsSync(dst)) {
        fs.rmSync(dst, { recursive: true, force: true })
        dirtyPathsApplied.push(rel)
      }
    }
  }

  const snapshotTaskDir = stageTaskArtifacts(opts, snapshotDir)

  let cleaned = false
  const cleanup = (): void => {
    if (cleaned) return
    cleaned = true
    if (usedGitWorktree) {
      try {
        execFileSync('git', ['worktree', 'remove', '--force', snapshotDir], {
          cwd: opts.repoRoot,
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 15_000
        })
      } catch {
        fs.rmSync(snapshotDir, { recursive: true, force: true })
      }
      try {
        execFileSync('git', ['worktree', 'prune'], {
          cwd: opts.repoRoot,
          stdio: ['ignore', 'ignore', 'ignore'],
          timeout: 10_000
        })
      } catch {
        /* ignore */
      }
    } else {
      fs.rmSync(snapshotDir, { recursive: true, force: true })
    }
    try {
      fs.unlinkSync(ownerMetaPath)
    } catch {
      /* ignore */
    }
  }

  return {
    runId,
    snapshotDir,
    snapshotTaskDir,
    dirtyPathsApplied,
    cleanup
  }
}

/** Replaces `<snapshot>/<tasksDir>/` with only the authorized inputs of this task. */
function stageTaskArtifacts(opts: CreateScrubbedSnapshotOptions, snapshotDir: string): string {
  // CRITICAL (§3.2 item 3): Delete the entire `<snapshot>/<tasksDir>/` directory
  // so no committed earlier rounds or sibling tasks ever leak into `--blind` runs!
  const snapshotTasksRoot = path.join(snapshotDir, opts.tasksDir)
  fs.rmSync(snapshotTasksRoot, { recursive: true, force: true })

  // Stage ONLY authorized task artifacts into `<snapshot>/<tasksDir>/<slug>/`
  const sourceTaskDir = path.join(opts.repoRoot, opts.tasksDir, opts.slug)
  const snapshotTaskDir = path.join(snapshotTasksRoot, opts.slug)
  fs.mkdirSync(snapshotTaskDir, { recursive: true, mode: 0o700 })

  for (const rel of opts.authorizedTaskRelativePaths) {
    const cleanRel = rel.replace(/^\/+/, '')
    if (cleanRel.split('/').includes('..')) continue
    const src = path.join(sourceTaskDir, cleanRel)
    if (!fs.existsSync(src)) continue
    const dst = path.join(snapshotTaskDir, cleanRel)
    fs.mkdirSync(path.dirname(dst), { recursive: true })
    fs.cpSync(src, dst, { recursive: true, force: true })
  }

  // Always copy deterministic extracted `.smartflows/assets/` if present so planners can view video frames
  const sourceAssets = path.join(sourceTaskDir, '.smartflows', 'assets')
  if (fs.existsSync(sourceAssets)) {
    const dstAssets = path.join(snapshotTaskDir, '.smartflows', 'assets')
    fs.mkdirSync(path.dirname(dstAssets), { recursive: true })
    fs.cpSync(sourceAssets, dstAssets, { recursive: true, force: true })
  }

  // Render scoped `notes-for-run.md` containing ONLY `inputNoteIds` (never full `00-notes.md`)
  if (opts.allNotes && opts.inputNoteIds && opts.inputNoteIds.length > 0) {
    const scopedMd = renderScopedNotesForRunMarkdown(opts.allNotes, opts.inputNoteIds)
    if (scopedMd.trim()) {
      writeTextAtomic(path.join(snapshotTaskDir, 'notes-for-run.md'), scopedMd)
    }
  }

  return snapshotTaskDir
}

function copyDirectoryFiltered(srcDir: string, dstDir: string, skipTopNames: Set<string>): void {
  const entries = fs.readdirSync(srcDir, { withFileTypes: true })
  for (const ent of entries) {
    if (skipTopNames.has(ent.name)) continue
    const src = path.join(srcDir, ent.name)
    const dst = path.join(dstDir, ent.name)
    fs.cpSync(src, dst, { recursive: true, force: true })
  }
}

/**
 * Post-run Cooperative Blindness Read Audit (§3.2 item 4):
 * Scans `cli-agents` `tool-call` events for any file/directory path resolving
 * outside `snapshotDir`.
 */
export function auditOutsideSnapshotReads(
  events: CliEvent[],
  snapshotDir: string
): { blindnessViolated: boolean; outsideReads: string[] } {
  let canonicalSnap = path.resolve(snapshotDir)
  try {
    canonicalSnap = fs.realpathSync(canonicalSnap)
  } catch {
    /* ignore */
  }
  const rawSnap = path.resolve(snapshotDir)

  const outside = new Set<string>()

  const checkCandidatePath = (candidate: string): void => {
    const trimmed = candidate.trim()
    if (!trimmed) return
    // Ignore URLs or bare glob patterns like `**/*.ts` that don't traverse upwards or start at `/`
    if (/^[a-z]+:\/\//i.test(trimmed)) return
    if (!path.isAbsolute(trimmed) && !trimmed.includes('..') && !trimmed.startsWith('~')) {
      return
    }
    const expanded = trimmed.startsWith('~/')
      ? path.join(process.env.HOME ?? '/', trimmed.slice(2))
      : trimmed
    let resolved = path.resolve(rawSnap, expanded)
    try {
      if (fs.existsSync(resolved)) {
        resolved = fs.realpathSync(resolved)
      }
    } catch {
      /* ignore */
    }

    const insideCanonical =
      resolved === canonicalSnap || resolved.startsWith(`${canonicalSnap}${path.sep}`)
    const insideRaw =
      resolved === rawSnap || resolved.startsWith(`${rawSnap}${path.sep}`)

    // Ignore harmless CLI prompt temp file read by `agy -p "Please read ... /tmp/cli-agents-agy-.../prompt.txt"`
    if (path.basename(resolved) === 'prompt.txt' && resolved.includes('cli-agents-agy-')) {
      return
    }

    if (!insideCanonical && !insideRaw) {
      outside.add(trimmed)
    }
  }

  const PATH_KEYS = new Set([
    'path',
    'file_path',
    'filePath',
    'Path',
    'SearchPath',
    'SearchDirectory',
    'directory',
    'dir',
    'target_file',
    'notebook_path'
  ])

  for (const ev of events) {
    if (ev.kind !== 'tool-call') continue
    if (!ev.input || typeof ev.input !== 'object') continue
    const walkObj = (obj: unknown): void => {
      if (!obj || typeof obj !== 'object') return
      if (Array.isArray(obj)) {
        for (const item of obj) walkObj(item)
        return
      }
      for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
        if (PATH_KEYS.has(k) && typeof v === 'string') {
          checkCandidatePath(v)
        } else if (PATH_KEYS.has(k) && Array.isArray(v)) {
          for (const elem of v) {
            if (typeof elem === 'string') checkCandidatePath(elem)
          }
        } else if (typeof v === 'object' && v !== null) {
          walkObj(v)
        }
      }
    }
    walkObj(ev.input)
  }

  return {
    blindnessViolated: outside.size > 0,
    outsideReads: [...outside]
  }
}

/**
 * Prunes orphaned external snapshots whose owning process is dead and runs
 * `git worktree prune` (`smartflows doctor` & `smartflows serve` boot).
 */
export function pruneOrphanedSnapshots(
  repoRoot: string,
  workRootDir?: string
): { removedDirs: string[] } {
  const repoId = computeRepoId(repoRoot)
  const workBase = workRootDir ?? path.join(getSmartFlowsHomeDir(), 'work')
  const repoWorkDir = path.join(workBase, repoId)
  const removedDirs: string[] = []

  if (fs.existsSync(repoWorkDir)) {
    for (const ent of fs.readdirSync(repoWorkDir, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith('.')) continue
      const runId = ent.name
      const dirPath = path.join(repoWorkDir, runId)
      const ownerPath = path.join(repoWorkDir, `.owner-${runId}.json`)

      let alive = false
      if (fs.existsSync(ownerPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(ownerPath, 'utf-8')) as SnapshotOwnerFile
          alive = isProcessOwnerAlive(meta.pid, meta.processStartTime)
        } catch {
          alive = false
        }
      }

      if (!alive) {
        fs.rmSync(dirPath, { recursive: true, force: true })
        try {
          fs.unlinkSync(ownerPath)
        } catch {
          /* ignore */
        }
        removedDirs.push(dirPath)
      }
    }
  }

  try {
    execFileSync('git', ['worktree', 'prune'], {
      cwd: repoRoot,
      stdio: ['ignore', 'ignore', 'ignore'],
      timeout: 10_000
    })
  } catch {
    /* ignore non-git dirs */
  }

  return { removedDirs }
}
