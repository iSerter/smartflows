import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { RecordScopeIdSchema, type BuildRecord, type CheckCommandStatus } from '../../schemas/implementation'
import { readIndex as readTaskWorktrees } from '../taskWorktrees'
import {
  computeRepoId,
  getSmartFlowsHomeDir,
  readJsonIfExists,
  sanitizeSlug,
  writeJsonAtomic
} from '../utils'
import { captureTree, removeTree } from './buildTrees'
import { hasCheckpoint } from './candidates'
import { HardenedGit, STANDALONE_RESULT_REF, areEmptyDirectories } from './gitPlumbing'
import { loadImplementationRecords } from './records'

/**
 * Puts the result of a build into a folder a person can run. This is a security
 * boundary: the files are written by a model, so no hook, filter or project command
 * runs here. An index under `<home>/open/<repoId>/` lists the folders made here, and
 * only those are ever updated or removed. Nothing is written into them for that.
 */

/** A request that would overwrite or delete something `open` must leave alone. */
export class OpenRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OpenRefusedError'
  }
}

export interface OpenParams {
  repoRoot: string
  slug: string
  taskDir: string
  /** SmartFlows home. Defaults to `SMARTFLOWS_HOME` or `~/.smartflows`. */
  homeDir?: string
  /** Where to open instead of the folder under the home. */
  targetPath?: string
  /** `implementation.worktreeSetupCmd`. Returned for printing, never run. */
  setupCommand?: string | null
}

export interface OpenFailedCheck {
  command: string
  status: CheckCommandStatus
  exitCode: number | null
}

export interface OpenResult {
  path: string
  /** `task-worktree` is the existing worktree of a GitHub task. */
  kind: 'branch' | 'subtask' | 'task-worktree'
  setupCommand: string | null
  failedChecks: OpenFailedCheck[]
}

const EntrySchema = z.object({
  path: z.string().min(1),
  slug: z.string().min(1),
  kind: z.enum(['branch', 'subtask']),
  scopeId: z.string().optional(),
  buildId: z.string().optional(),
  /** The commit HEAD had when `open` last wrote the folder. */
  head: z.string().min(1),
  /** The content of a standalone copy. */
  treeSha: z.string().optional()
})
type Entry = z.infer<typeof EntrySchema>
const IndexSchema = z.object({ version: z.literal(1), entries: z.array(EntrySchema) })

/** `+` cannot occur in a slug, so these names never collide with a task's folder. */
const INDEX_NAME = '+index.json'

interface OpenArea {
  root: string
  find(target: string): Entry | undefined
  save(entry: Entry): void
  drop(target: string): void
}

function openArea(repoRoot: string, homeDir: string | undefined): OpenArea {
  const root = path.join(homeDir ?? getSmartFlowsHomeDir(), 'open', computeRepoId(repoRoot))
  const file = path.join(root, INDEX_NAME)
  const read = (): Entry[] => readJsonIfExists(file, IndexSchema)?.entries ?? []
  const write = (entries: Entry[]): void => {
    writeJsonAtomic(file, { version: 1, entries }, 0o600)
  }
  return {
    root,
    find: (target) => read().find((e) => e.path === target),
    save: (entry) => write([...read().filter((e) => e.path !== entry.path), entry]),
    drop: (target) => write(read().filter((e) => e.path !== target))
  }
}

/** Absolute, with links in the existing part of the parent resolved. */
function canonical(target: string): string {
  const absolute = path.resolve(target)
  let parent = path.dirname(absolute)
  const rest = [path.basename(absolute)]
  while (!fs.existsSync(parent) && parent !== path.dirname(parent)) {
    rest.unshift(path.basename(parent))
    parent = path.dirname(parent)
  }
  return path.join(fs.realpathSync(parent), ...rest)
}

function targetFor(
  area: OpenArea,
  slug: string,
  scopeId: string | undefined,
  targetPath: string | undefined
): string {
  if (sanitizeSlug(slug) !== slug) throw new Error(`Invalid task slug '${slug}'`)
  if (scopeId !== undefined) RecordScopeIdSchema.parse(scopeId)
  return canonical(targetPath ?? path.join(area.root, scopeId ? `${slug}+${scopeId}` : slug))
}

const exists = (target: string): boolean =>
  fs.lstatSync(target, { throwIfNoEntry: false }) !== undefined

/** The entry of an existing folder that may be reused for this request. */
function listedEntry(
  area: OpenArea,
  target: string,
  wanted: Pick<Entry, 'slug' | 'kind' | 'scopeId'>
): Entry {
  const entry = area.find(target)
  if (!entry) {
    throw new OpenRefusedError(
      `${target} already exists and was not made by 'open'. Choose a path that does not exist.`
    )
  }
  if (entry.slug !== wanted.slug || entry.kind !== wanted.kind || entry.scopeId !== wanted.scopeId) {
    throw new OpenRefusedError(
      `${target} holds another result of 'open'. Remove it first, or choose another path.`
    )
  }
  return entry
}

const changedError = (target: string): OpenRefusedError =>
  new OpenRefusedError(
    `${target} has changes, so it was left as it is. Commit them elsewhere or discard them first.`
  )

async function assertCleanWorktree(git: HardenedGit, target: string, entry: Entry): Promise<void> {
  if (!git.worktreeGitDir(target)) {
    throw new OpenRefusedError(`${target} is no longer the worktree that 'open' made.`)
  }
  // A commit or a branch made there counts as a change too.
  if ((await git.detachedHead(target)) !== entry.head || (await git.worktreeHasChanges(target))) {
    throw changedError(target)
  }
}

async function assertUnchangedCopy(target: string, entry: Entry): Promise<void> {
  let unchanged = false
  try {
    if (fs.lstatSync(path.join(target, '.git')).isDirectory()) {
      const copy = await HardenedGit.open(target)
      const treeSha = entry.treeSha!
      const gitlinks = [...(await copy.listTree(treeSha))]
        .filter(([, e]) => e.type === 'commit')
        .map(([p]) => p)
      const refs = await copy.listRefs()
      unchanged =
        (await copy.resolveCommit('HEAD')) === entry.head &&
        refs.join('\n') === ['refs/heads/main', STANDALONE_RESULT_REF].join('\n') &&
        areEmptyDirectories(target, gitlinks) &&
        (await captureTree({ git: copy, dir: target, baseTreeSha: treeSha })) === treeSha
    }
  } catch {
    // What cannot be checked is treated as changed.
  }
  if (!unchanged) throw changedError(target)
}

/** Forgets the registration of a worktree whose folder was deleted by hand. */
async function forgetWorktree(git: HardenedGit, target: string): Promise<void> {
  await git.removeWorktree(target).catch(() => undefined)
}

/**
 * Opens a finished integration branch as a detached worktree, which does not stop
 * later updates of the branch. A clean one moves to the new tip.
 */
export async function openBranchResult(
  params: OpenParams & { branch: string; tipSha: string }
): Promise<OpenResult> {
  const { slug, tipSha } = params
  const result = (target: string, kind: OpenResult['kind'] = 'branch'): OpenResult => ({
    path: target,
    kind,
    setupCommand: params.setupCommand ?? null,
    failedChecks: []
  })
  if (!params.targetPath) {
    const task = readTaskWorktrees({
      homeDir: params.homeDir,
      parentRepoId: computeRepoId(params.repoRoot)
    }).entries.find((e) => e.slug === slug && e.branch === params.branch)
    if (task && fs.existsSync(task.worktreeDir)) return result(task.worktreeDir, 'task-worktree')
  }

  const git = await HardenedGit.open(params.repoRoot)
  if ((await git.resolveCommit(tipSha)) !== tipSha) {
    throw new OpenRefusedError(`Commit ${tipSha} of branch '${params.branch}' does not exist.`)
  }
  const area = openArea(params.repoRoot, params.homeDir)
  const target = targetFor(area, slug, undefined, params.targetPath)
  const entry: Entry = { path: target, slug, kind: 'branch', head: tipSha }

  if (exists(target)) {
    const listed = listedEntry(area, target, entry)
    await assertCleanWorktree(git, target, listed)
    if (listed.head !== tipSha) await git.moveDetachedWorktree(target, listed.head, tipSha)
  } else {
    if (area.find(target)) await forgetWorktree(git, target)
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
    try {
      await git.addDetachedWorktree(target, tipSha)
    } catch (err) {
      // Only a worktree that this call registered is deleted.
      if (git.worktreeGitDir(target)) {
        removeTree(target)
        await forgetWorktree(git, target)
      }
      throw err
    }
  }
  area.save(entry)
  return result(target)
}

/** The failed commands of the newest check of exactly this build's content. */
function failedChecksOf(taskDir: string, build: BuildRecord): OpenFailedCheck[] {
  const check = loadImplementationRecords(taskDir).check.findLast(
    (c) => c.scopeId === build.scopeId && c.kind !== 'baseline' && c.treeSha === build.treeSha
  )
  return (check?.results ?? [])
    .filter((r) => r.status !== 'passed')
    .map(({ command, status, exitCode }) => ({ command, status, exitCode }))
}

/**
 * Opens a paused subtask as a repository of its own: the build's base is the only
 * commit, and the build's changes are uncommitted edits.
 */
export async function openSubtaskResult(
  params: OpenParams & { build: BuildRecord }
): Promise<OpenResult> {
  const { slug, build } = params
  const scopeId = build.scopeId
  const git = await HardenedGit.open(params.repoRoot)
  if (!(await hasCheckpoint(git, build))) {
    throw new OpenRefusedError(
      `Checkpoint ${build.checkpointRef} of ${scopeId} is missing or was changed, so the build cannot be restored.`
    )
  }
  const area = openArea(params.repoRoot, params.homeDir)
  const target = targetFor(area, slug, scopeId, params.targetPath)
  const wanted = { slug, kind: 'subtask' as const, scopeId }
  const result: OpenResult = {
    path: target,
    kind: 'subtask',
    setupCommand: params.setupCommand ?? null,
    failedChecks: failedChecksOf(params.taskDir, build)
  }

  if (exists(target)) {
    const listed = listedEntry(area, target, wanted)
    await assertUnchangedCopy(target, listed)
    if (listed.buildId === build.id && listed.treeSha === build.treeSha) return result
    removeTree(target)
  }

  fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 })
  // Fails if the folder appeared meanwhile, so the cleanup below only removes our own.
  fs.mkdirSync(target, { mode: 0o700 })
  try {
    const copy = await HardenedGit.initStandalone(target, git.objectFormat)
    await copy.importTree(git, build.baseTreeSha)
    await copy.importTree(git, build.treeSha)
    const head = await copy.checkoutAsEdits(build.baseTreeSha, build.treeSha)
    area.save({ ...wanted, path: target, buildId: build.id, head, treeSha: build.treeSha })
  } catch (err) {
    removeTree(target)
    throw err
  }
  return result
}

/** Removes a folder that `open` made, unless it has changes. Never forces anything. */
export async function removeOpenedResult(params: {
  repoRoot: string
  slug: string
  homeDir?: string
  /** Selects the copy of a paused subtask when no path is given. */
  scopeId?: string
  targetPath?: string
}): Promise<{ path: string }> {
  const area = openArea(params.repoRoot, params.homeDir)
  const target = targetFor(area, params.slug, params.scopeId, params.targetPath)
  const entry = area.find(target)
  if (!entry || entry.slug !== params.slug) {
    throw new OpenRefusedError(
      `${target} was not made by 'open' for task '${params.slug}', so it was not removed.`
    )
  }
  const git = await HardenedGit.open(params.repoRoot)
  if (!exists(target)) {
    if (entry.kind === 'branch') await forgetWorktree(git, target)
  } else if (entry.kind === 'branch') {
    await assertCleanWorktree(git, target, entry)
    try {
      await git.removeWorktree(target)
    } catch (err) {
      throw new OpenRefusedError(`git did not remove ${target}: ${(err as Error).message}`)
    }
  } else {
    await assertUnchangedCopy(target, entry)
    removeTree(target)
  }
  area.drop(target)
  return { path: target }
}
