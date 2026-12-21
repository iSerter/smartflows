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
01-plan-suggestion-*.md
02-master-plan-review-*.md
data/01-plan-suggestion-*-review-*.json
data/02-master-plan-review-*.json
data/02-master-plan-history/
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

function isRebaseOrMergeInProgress(repoRoot: string): string | null {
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

  const inProgress = isRebaseOrMergeInProgress(params.repoRoot)
  if (inProgress) {
    throw new Error(
      `Refusing automatic git commit because a git ${inProgress} is currently in progress.`
    )
  }

  const relTaskPath = path.posix.join(
    params.tasksDir.replace(/\\/g, '/').replace(/\/+$/, ''),
    params.slug
  )

  try {
    execFileSync('git', ['add', '--', relTaskPath], {
      cwd: params.repoRoot,
      stdio: ['ignore', 'pipe', 'pipe']
    })

    const status = execFileSync('git', ['status', '--porcelain', '--', relTaskPath], {
      cwd: params.repoRoot,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()

    if (!status) {
      return { committed: false, skippedReason: 'no changes in task directory' }
    }

    execFileSync('git', ['commit', '--only', '-m', params.message, '--', relTaskPath], {
      cwd: params.repoRoot,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { committed: true }
  } catch (err: any) {
    const stderr = err?.stderr ? String(err.stderr).trim() : err?.message ?? 'unknown git error'
    throw new Error(`Auto-commit failed (hooks or git error): ${stderr}`)
  }
}
