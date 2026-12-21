import { execFile as nodeExecFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import {
  TaskWorktreeIndexSchema,
  type TaskWorktreeEntry,
  type TaskWorktreeIndex
} from '../github/types'
import { getSmartFlowsHomeDir, readJsonIfExists, sanitizeSlug, writeJsonAtomic } from './utils'

export type GitAsyncRunner = (
  args: string[],
  opts: { cwd: string; signal?: AbortSignal }
) => Promise<{ stdout: string; stderr: string }>

function defaultGitAsync(
  args: string[],
  opts: { cwd: string; signal?: AbortSignal }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        signal: opts.signal,
        encoding: 'utf-8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          const wrapped = new Error(
            `git ${args.join(' ')} failed: ${String(stderr ?? '').trim() || err.message}`
          ) as Error & { stderr?: string; stdout?: string }
          wrapped.stderr = String(stderr ?? '')
          wrapped.stdout = String(stdout ?? '')
          reject(wrapped)
          return
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      }
    )
  })
}

const indexMutexes = new Map<string, Promise<unknown>>()

function withIndexMutex<T>(key: string, fn: () => Promise<T> | T): Promise<T> {
  const prev = indexMutexes.get(key) ?? Promise.resolve()
  const next = prev.then(() => fn())
  indexMutexes.set(
    key,
    next.catch(() => undefined)
  )
  return next
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    /* ignore */
  }
}

export function getWorktreesRoot(homeDir: string | undefined, parentRepoId: string): string {
  const base = homeDir ?? getSmartFlowsHomeDir()
  return path.join(base, 'worktrees', parentRepoId)
}

export function indexPath(homeDir: string | undefined, parentRepoId: string): string {
  return path.join(getWorktreesRoot(homeDir, parentRepoId), 'index.json')
}

/**
 * Cheap read of `<home>/worktrees/<parentRepoId>/index.json`.
 * Never creates any directories or files when absent.
 */
export function readIndex(params: {
  homeDir?: string
  parentRepoId: string
}): TaskWorktreeIndex {
  const p = indexPath(params.homeDir, params.parentRepoId)
  if (!fs.existsSync(p)) {
    return { version: 1, entries: [] }
  }
  return readJsonIfExists(p, TaskWorktreeIndexSchema) ?? { version: 1, entries: [] }
}

export function addEntry(params: {
  homeDir?: string
  parentRepoId: string
  entry: TaskWorktreeEntry
}): Promise<TaskWorktreeIndex> {
  const p = indexPath(params.homeDir, params.parentRepoId)
  return withIndexMutex(p, () => {
    const current = readIndex(params)
    const filtered = current.entries.filter((e) => e.slug !== params.entry.slug)
    const next: TaskWorktreeIndex = {
      version: 1,
      entries: [...filtered, params.entry]
    }
    ensurePrivateDir(getWorktreesRoot(params.homeDir, params.parentRepoId))
    writeJsonAtomic(p, next, 0o600)
    try {
      fs.chmodSync(p, 0o600)
    } catch {
      /* ignore */
    }
    return next
  })
}

export function removeEntry(params: {
  homeDir?: string
  parentRepoId: string
  slug: string
}): Promise<TaskWorktreeIndex> {
  const p = indexPath(params.homeDir, params.parentRepoId)
  return withIndexMutex(p, () => {
    if (!fs.existsSync(p)) {
      return { version: 1, entries: [] }
    }
    const current = readIndex(params)
    const next: TaskWorktreeIndex = {
      version: 1,
      entries: current.entries.filter((e) => e.slug !== params.slug)
    }
    writeJsonAtomic(p, next, 0o600)
    try {
      fs.chmodSync(p, 0o600)
    } catch {
      /* ignore */
    }
    return next
  })
}

export function validateIndex(params: {
  homeDir?: string
  parentRepoId: string
}): { valid: TaskWorktreeEntry[]; missing: TaskWorktreeEntry[] } {
  const index = readIndex(params)
  const valid: TaskWorktreeEntry[] = []
  const missing: TaskWorktreeEntry[] = []
  for (const entry of index.entries) {
    const hasDir = fs.existsSync(entry.worktreeDir)
    const hasGitFile = hasDir && fs.existsSync(path.join(entry.worktreeDir, '.git'))
    if (hasDir && hasGitFile) {
      valid.push(entry)
    } else {
      missing.push(entry)
    }
  }
  return { valid, missing }
}

/**
 * Checks whether `<branch>` exists locally or on `<remote>` (via remote-tracking ref or `ls-remote`).
 */
export async function branchExists(params: {
  primaryRepoRoot: string
  remote: string
  branch: string
  signal?: AbortSignal
  gitExec?: GitAsyncRunner
}): Promise<boolean> {
  const runGit = params.gitExec ?? defaultGitAsync

  // 1. Local ref
  try {
    await runGit(['show-ref', '--verify', '--quiet', `refs/heads/${params.branch}`], {
      cwd: params.primaryRepoRoot,
      signal: params.signal
    })
    return true
  } catch {
    /* not local */
  }

  // 2. Remote-tracking ref
  try {
    await runGit(
      ['show-ref', '--verify', '--quiet', `refs/remotes/${params.remote}/${params.branch}`],
      {
        cwd: params.primaryRepoRoot,
        signal: params.signal
      }
    )
    return true
  } catch {
    /* not in remote-tracking refs */
  }

  // 3. Remote heads via ls-remote (best-effort)
  try {
    const res = await runGit(['ls-remote', '--heads', '--', params.remote, params.branch], {
      cwd: params.primaryRepoRoot,
      signal: params.signal
    })
    return res.stdout.trim().length > 0
  } catch {
    return false
  }
}

/**
 * Provisions a dedicated external worktree under `~/.smartflows/worktrees/<parentRepoId>/<slug>`
 * on branch `<branch>` based on `<remote>/<baseBranch>`.
 * Never mutates the primary checkout; never uses `-B` or `--force`.
 */
export async function ensureTaskWorktree(params: {
  primaryRepoRoot: string
  homeDir?: string
  parentRepoId: string
  slug: string
  branch: string
  remote: string
  baseBranch: string
  issueNumber: number
  signal?: AbortSignal
  gitExec?: GitAsyncRunner
}): Promise<TaskWorktreeEntry> {
  const runGit = params.gitExec ?? defaultGitAsync
  const cleanSlug = sanitizeSlug(params.slug)

  // 1. Validate branch ref format
  await runGit(['check-ref-format', '--branch', params.branch], {
    cwd: params.primaryRepoRoot,
    signal: params.signal
  })

  // 2. Fetch remote base branch (updates remote-tracking refs only; primary tree untouched)
  await runGit(['fetch', '--', params.remote, params.baseBranch], {
    cwd: params.primaryRepoRoot,
    signal: params.signal
  })

  // 3. Resolve base SHA
  const { stdout: baseShaRaw } = await runGit(
    ['rev-parse', '--verify', `${params.remote}/${params.baseBranch}`],
    {
      cwd: params.primaryRepoRoot,
      signal: params.signal
    }
  )
  const baseSha = baseShaRaw.trim()

  const root = getWorktreesRoot(params.homeDir, params.parentRepoId)
  const worktreeDir = path.join(root, cleanSlug)

  // 4. Idempotent resume if already registered on the expected branch
  if (fs.existsSync(worktreeDir) && fs.existsSync(path.join(worktreeDir, '.git'))) {
    try {
      const { stdout: currentBranchRaw } = await runGit(['rev-parse', '--abbrev-ref', 'HEAD'], {
        cwd: worktreeDir,
        signal: params.signal
      })
      if (currentBranchRaw.trim() === params.branch) {
        const existing = readIndex({ homeDir: params.homeDir, parentRepoId: params.parentRepoId })
          .entries.find((e) => e.slug === cleanSlug)
        if (existing) return existing
        const entry: TaskWorktreeEntry = {
          slug: cleanSlug,
          worktreeDir,
          branch: params.branch,
          baseBranch: params.baseBranch,
          baseSha,
          issueNumber: params.issueNumber,
          createdAt: new Date().toISOString(),
          source: 'github'
        }
        await addEntry({ homeDir: params.homeDir, parentRepoId: params.parentRepoId, entry })
        return entry
      }
    } catch {
      /* fall through to worktree add which will safely refuse */
    }
  }

  ensurePrivateDir(root)

  // 5. Create worktree with `-b` (NEVER `-B`, NEVER `--force`)
  await runGit(
    ['worktree', 'add', '-b', params.branch, worktreeDir, `${params.remote}/${params.baseBranch}`],
    {
      cwd: params.primaryRepoRoot,
      signal: params.signal
    }
  )

  const entry: TaskWorktreeEntry = {
    slug: cleanSlug,
    worktreeDir,
    branch: params.branch,
    baseBranch: params.baseBranch,
    baseSha,
    issueNumber: params.issueNumber,
    createdAt: new Date().toISOString(),
    source: 'github'
  }
  await addEntry({ homeDir: params.homeDir, parentRepoId: params.parentRepoId, entry })
  return entry
}

export type RemoveTaskWorktreeResult =
  | { ok: true; removed: boolean }
  | { ok: false; reason: 'dirty' | 'git-error'; detail: string }

/**
 * Removes a task worktree without `--force` (refuses when dirty).
 * Removes the index entry and prunes worktree metadata, never deleting the branch.
 */
export async function removeTaskWorktree(params: {
  primaryRepoRoot: string
  homeDir?: string
  parentRepoId: string
  slug: string
  signal?: AbortSignal
  gitExec?: GitAsyncRunner
}): Promise<RemoveTaskWorktreeResult> {
  const runGit = params.gitExec ?? defaultGitAsync
  const cleanSlug = sanitizeSlug(params.slug)
  const index = readIndex({ homeDir: params.homeDir, parentRepoId: params.parentRepoId })
  const entry = index.entries.find((e) => e.slug === cleanSlug)
  if (!entry) {
    return { ok: true, removed: false }
  }

  if (fs.existsSync(entry.worktreeDir)) {
    try {
      await runGit(['worktree', 'remove', '--', entry.worktreeDir], {
        cwd: params.primaryRepoRoot,
        signal: params.signal
      })
    } catch (err: any) {
      const detail = String(err?.stderr ?? err?.message ?? err).trim()
      if (/contains modified or untracked files|dirty|submodules/i.test(detail)) {
        return {
          ok: false,
          reason: 'dirty',
          detail: `Worktree '${cleanSlug}' has uncommitted or untracked changes and was not removed. Clean or commit them first.`
        }
      }
      return {
        ok: false,
        reason: 'git-error',
        detail
      }
    }
  }

  await removeEntry({ homeDir: params.homeDir, parentRepoId: params.parentRepoId, slug: cleanSlug })
  try {
    await runGit(['worktree', 'prune'], {
      cwd: params.primaryRepoRoot,
      signal: params.signal
    })
  } catch {
    /* ignore */
  }
  return { ok: true, removed: true }
}
