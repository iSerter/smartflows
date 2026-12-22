import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getProcessStartTime } from '@iserter/cli-agents'
import type { SnapshotOwnerFile } from '../snapshots'
import type { GuestRepository } from '../../sandbox/protocol'
import type { SandboxMount, SandboxSession } from '../../sandbox/types'
import { computeRepoId, getSmartFlowsHomeDir } from '../utils'
import { splitNul, type HardenedGit } from './gitPlumbing'

export interface OwnedDir {
  /** Directory name, unique per handle. */
  id: string
  dir: string
  /** Idempotent. */
  cleanup(): void
}

/**
 * Creates `~/.smartflows/work/<repoId>/<label>-<random>/` with mode 0700. The owner
 * file is written first, so a concurrent `doctor` never sees an unowned directory.
 */
export function createOwnedDir(params: {
  repoRoot: string
  label: string
  /** Work root override for tests. */
  workRootDir?: string
}): OwnedDir {
  const label = params.label.replace(/[^A-Za-z0-9_-]/g, '-').replace(/^-+/, '') || 'work'
  const id = `${label}-${randomUUID().slice(0, 8)}`
  const repoWorkDir = path.join(
    params.workRootDir ?? path.join(getSmartFlowsHomeDir(), 'work'),
    computeRepoId(params.repoRoot)
  )
  fs.mkdirSync(repoWorkDir, { recursive: true, mode: 0o700 })
  const ownerPath = path.join(repoWorkDir, `.owner-${id}.json`)
  const owner: SnapshotOwnerFile = {
    runId: id,
    repoRoot: params.repoRoot,
    pid: process.pid,
    processStartTime: getProcessStartTime(process.pid) ?? '',
    createdAt: new Date().toISOString()
  }
  fs.writeFileSync(ownerPath, JSON.stringify(owner, null, 2), { mode: 0o600, flag: 'wx' })
  const dir = path.join(repoWorkDir, id)
  fs.mkdirSync(dir, { mode: 0o700 })
  fs.chmodSync(dir, 0o700)
  return {
    id,
    dir,
    cleanup() {
      removeTree(dir)
      fs.rmSync(ownerPath, { force: true })
    }
  }
}

/** Deletes a directory even when a builder removed permissions inside it. */
export function removeTree(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
  } catch {
    const unlock = (p: string): void => {
      if (!fs.lstatSync(p).isDirectory()) return
      fs.chmodSync(p, 0o700)
      for (const name of fs.readdirSync(p)) unlock(path.join(p, name))
    }
    unlock(dir)
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2 })
  }
}

/** Writes a git tree into an existing directory. No hooks, filters or `.git` pointer. */
export async function checkoutTreeInto(
  git: HardenedGit,
  treeSha: string,
  dir: string,
  signal?: AbortSignal
): Promise<void> {
  await git.withIndex(async (indexFile) => {
    await git.run(['read-tree', treeSha], { indexFile, signal })
    await git.run(['checkout-index', '--all', '--force'], { indexFile, workTree: dir, signal })
  })
}

/**
 * Materializes a tree in a fresh owned directory. Deliberately not a git worktree: there
 * is no pointer to the real repository and nothing `git worktree prune` could remove.
 */
export async function materializeTree(params: {
  git: HardenedGit
  treeSha: string
  label: string
  workRootDir?: string
  signal?: AbortSignal
}): Promise<OwnedDir> {
  const owned = createOwnedDir({
    repoRoot: params.git.repoRoot,
    label: params.label,
    workRootDir: params.workRootDir
  })
  try {
    await checkoutTreeInto(params.git, params.treeSha, owned.dir, params.signal)
    return owned
  } catch (err) {
    owned.cleanup()
    throw err
  }
}

/**
 * Captures a directory as a git tree, honouring ignore rules for new files.
 *
 * Uses `ls-files` and `update-index` instead of `git add`: the latter may run
 * `git status` inside a nested repository, whose config the builder controls.
 */
export async function captureTree(params: {
  git: HardenedGit
  dir: string
  /** Tree the directory was made from; keeps tracked files that match ignore rules. */
  baseTreeSha: string
  signal?: AbortSignal
}): Promise<string> {
  const { git, dir, signal } = params
  return git.withIndex(async (indexFile) => {
    const opts = { indexFile, workTree: dir, signal }
    await git.run(['read-tree', params.baseTreeSha], { indexFile, signal })

    // Tracked files below a directory that is now a symlink no longer exist in the
    // tree. git would otherwise follow the link and look at files outside of it.
    const linkedDirs = new Map<string, boolean>()
    const isBehindLink = (rel: string): boolean => {
      const parent = path.posix.dirname(rel)
      if (parent === '.') return false
      let known = linkedDirs.get(parent)
      if (known === undefined) {
        const st = fs.lstatSync(path.join(dir, parent), { throwIfNoEntry: false })
        known = isBehindLink(parent) || Boolean(st?.isSymbolicLink())
        linkedDirs.set(parent, known)
      }
      return known
    }
    const tracked = splitNul((await git.run(['ls-files', '-z'], { indexFile, signal })).stdout)
    const gone = tracked.filter(isBehindLink)
    if (gone.length > 0) {
      await git.run(['update-index', '-z', '--force-remove', '--stdin'], {
        ...opts,
        input: `${gone.join('\0')}\0`
      })
    }

    const changed = splitNul(
      (
        await git.run(
          ['ls-files', '-z', '--modified', '--deleted', '--others', '--exclude-standard'],
          opts
        )
      ).stdout
    )
    const paths = [...new Set(changed.map((p) => p.replace(/\/$/, '')))]
    if (paths.length > 0) {
      await git.run(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], {
        ...opts,
        input: `${paths.join('\0')}\0`
      })
    }
    return (await git.text(['write-tree'], { indexFile, signal })).trim()
  })
}

export interface GuestBase {
  mount: SandboxMount
  /** The `repository` field of guest requests sent to `session`. */
  repositoryFor(session: Pick<SandboxSession, 'mountPath'>): GuestRepository
}

/** Exports a tree's objects into `dir`, which must hold nothing else, for the guest repository. */
export async function exportGuestBase(params: {
  git: HardenedGit
  baseTreeSha: string
  dir: string
}): Promise<GuestBase> {
  const name = 'base'
  fs.mkdirSync(params.dir, { recursive: true, mode: 0o700 })
  await params.git.writeTreePack(params.baseTreeSha, path.join(params.dir, 'base.pack'))
  return {
    mount: { name, hostPath: params.dir },
    repositoryFor: (session) => ({
      packPath: path.posix.join(session.mountPath(name), 'base.pack'),
      baseTreeSha: params.baseTreeSha,
      objectFormat: params.git.objectFormat
    })
  }
}
