import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { EffectiveSmartFlowsConfig } from '../schemas/config'
import { writeTextAtomic } from './utils'

const TASK_LOCAL_GITIGNORE_STANDARD = `# Always ignore SmartFlows ephemeral runtime state
.smartflows/
`

const TASK_LOCAL_GITIGNORE_LEAN_PR = `# Lean feature PR mode (git.ignoreIntermediateArtifacts = true)
.smartflows/
01-plan-proposal-*.md
02-master-plan-review-*.md
data/01-plan-proposal-*-review-*.json
data/02-master-plan-review-*.json
data/02-master-plan-history/
data/04-implementation/*/build-*.json
data/04-implementation/*/check-*.json
data/04-implementation/*/review-*.json
data/04-implementation/*/review-*.md
data/04-implementation/*/findings-ledger-*.json
`

/**
 * Applies `git.ignoreIntermediateArtifacts` inside `tasks/<slug>/.gitignore` (§5.3).
 */
export function applyTaskGitignorePolicy(
  taskDir: string,
  config: EffectiveSmartFlowsConfig
): void {
  const content = config.git.ignoreIntermediateArtifacts
    ? TASK_LOCAL_GITIGNORE_LEAN_PR
    : TASK_LOCAL_GITIGNORE_STANDARD
  writeTextAtomic(path.join(taskDir, '.gitignore'), content)
}

/**
 * Resolves the real git dir via `git rev-parse --git-dir` (handles linked worktrees
 * whose `.git` is a file) and checks rebase/merge/cherry-pick/revert sentinels.
 */
export function isRebaseOrMergeInProgress(repoRoot: string): string | null {
  try {
    const gitDirRaw = execFileSync('git', ['rev-parse', '--git-dir'], {
      cwd: repoRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
    const gitDir = path.resolve(repoRoot, gitDirRaw)
    const sentinels: Array<[string, string]> = [
      ['MERGE_HEAD', 'merge'],
      ['CHERRY_PICK_HEAD', 'cherry-pick'],
      ['REVERT_HEAD', 'revert'],
      ['rebase-merge', 'rebase'],
      ['rebase-apply', 'rebase']
    ]
    for (const [file, label] of sentinels) {
      if (fs.existsSync(path.join(gitDir, file))) return label
    }
    return null
  } catch {
    return null
  }
}

export interface CommitTaskDirectoryResult {
  committed: boolean
  skippedReason?: 'no-diff' | 'rebase-in-progress'
  rebaseLabel?: string
  error?: {
    kind: 'hook' | 'git'
    stderr: string
  }
}

export type GitExecSync = (
  args: string[],
  opts: { cwd: string }
) => string

function defaultGitExecSync(args: string[], opts: { cwd: string }): string {
  return execFileSync('git', args, {
    cwd: opts.cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

function classifyGitCommitError(stderr: string): 'hook' | 'git' {
  if (
    /hook|pre-commit|commit-msg|husky|lint-staged|pre-push/i.test(stderr)
  ) {
    return 'hook'
  }
  return 'git'
}

/**
 * Core scoped commit helper for a single task directory (`--only -- <relTaskPath>`).
 * - Checks worktree-aware rebase/merge sentinels.
 * - Applies `applyTaskGitignorePolicy`.
 * - Stages and commits strictly `<relTaskPath>` with repository hooks enabled.
 * - Never passes `--no-verify`, `--force`, or `-B`.
 */
export function commitTaskDirectory(params: {
  repoRoot: string
  taskDir: string
  slug: string
  message: string
  config: EffectiveSmartFlowsConfig
  gitExec?: GitExecSync
}): CommitTaskDirectoryResult {
  const inProgress = isRebaseOrMergeInProgress(params.repoRoot)
  if (inProgress) {
    return {
      committed: false,
      skippedReason: 'rebase-in-progress',
      rebaseLabel: inProgress
    }
  }

  applyTaskGitignorePolicy(params.taskDir, params.config)

  const relRaw = path.relative(params.repoRoot, params.taskDir)
  const relTaskPath = relRaw.split(path.sep).join('/').replace(/\/+$/, '')
  if (!relTaskPath || relTaskPath.startsWith('..') || path.isAbsolute(relTaskPath)) {
    return {
      committed: false,
      error: {
        kind: 'git',
        stderr: `Task directory '${params.taskDir}' is outside repo root '${params.repoRoot}'`
      }
    }
  }

  const runGit = params.gitExec ?? defaultGitExecSync

  try {
    runGit(['add', '--', relTaskPath], { cwd: params.repoRoot })
    const status = runGit(['status', '--porcelain', '--', relTaskPath], {
      cwd: params.repoRoot
    }).trim()

    if (!status) {
      return { committed: false, skippedReason: 'no-diff' }
    }

    runGit(['commit', '--only', '-m', params.message, '--', relTaskPath], {
      cwd: params.repoRoot
    })
    return { committed: true }
  } catch (err: any) {
    const stderr = [
      err?.stderr ? String(err.stderr).trim() : '',
      err?.stdout ? String(err.stdout).trim() : ''
    ]
      .filter(Boolean)
      .join('\n') || (err?.message ?? 'unknown git error')
    return {
      committed: false,
      error: {
        kind: classifyGitCommitError(stderr),
        stderr
      }
    }
  }
}

/**
 * Honors `git.autoCommit` (`false` locally by default — §5.3).
 * When explicitly enabled:
 * - Refuses to commit during an active rebase, merge, or cherry-pick.
 * - Stages & commits strictly `<tasksDir>/<slug>` (`git commit --only -- <tasksDir>/<slug>`).
 * - Runs normal repository git hooks (never `--no-verify`) and surfaces hook output.
 */
export function maybeAutoCommitTask(params: {
  repoRoot: string
  tasksDir: string
  slug: string
  message: string
  config: EffectiveSmartFlowsConfig
}): { committed: boolean; skippedReason?: string } {
  if (!params.config.git.autoCommit) {
    return { committed: false, skippedReason: 'git.autoCommit is false' }
  }

  const taskDir = path.join(params.repoRoot, params.tasksDir, params.slug)
  const res = commitTaskDirectory({
    repoRoot: params.repoRoot,
    taskDir,
    slug: params.slug,
    message: params.message,
    config: params.config
  })

  if (res.skippedReason === 'rebase-in-progress') {
    throw new Error(
      `Refusing automatic git commit because a git ${res.rebaseLabel ?? 'rebase'} is currently in progress.`
    )
  }
  if (res.error) {
    throw new Error(`Auto-commit failed (hooks or git error): ${res.error.stderr}`)
  }
  if (res.skippedReason === 'no-diff') {
    return { committed: false, skippedReason: 'no changes in task directory' }
  }
  return { committed: res.committed }
}
