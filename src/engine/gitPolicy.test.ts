import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { resolveEffectiveConfig } from '../schemas/presets'
import {
  applyTaskGitignorePolicy,
  commitTaskDirectory,
  isRebaseOrMergeInProgress,
  maybeAutoCommitTask
} from './gitPolicy'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

describe('gitPolicy commit core and worktree rebase detection', () => {
  let tmpDir: string
  let repoRoot: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-gitpolicy-'))
    repoRoot = path.join(tmpDir, 'repo')
    fs.mkdirSync(repoRoot, { recursive: true })
    git(repoRoot, ['init', '-b', 'main'])
    git(repoRoot, ['config', 'user.email', 'test@smartflows.local'])
    git(repoRoot, ['config', 'user.name', 'SmartFlows Test'])
    fs.writeFileSync(path.join(repoRoot, 'README.md'), 'init\n')
    git(repoRoot, ['add', 'README.md'])
    git(repoRoot, ['commit', '-m', 'init'])
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('keeps maybeAutoCommitTask with autoCommit: false as a complete no-op', () => {
    const cfg = resolveEffectiveConfig({ version: 1 })
    const taskDir = path.join(repoRoot, 'tasks', '01-local')
    fs.mkdirSync(taskDir, { recursive: true })
    fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Brief\n')

    const headBefore = git(repoRoot, ['rev-parse', 'HEAD'])
    const indexBefore = git(repoRoot, ['write-tree'])

    const res = maybeAutoCommitTask({
      repoRoot,
      tasksDir: 'tasks',
      slug: '01-local',
      message: 'should not commit',
      config: cfg
    })

    expect(res.committed).toBe(false)
    expect(git(repoRoot, ['rev-parse', 'HEAD'])).toBe(headBefore)
    expect(git(repoRoot, ['write-tree'])).toBe(indexBefore)
  })

  it('commits strictly tasks/<slug> via --only while keeping other staged files staged', () => {
    const cfg = resolveEffectiveConfig({ version: 1 })
    const taskDir = path.join(repoRoot, 'tasks', 'gh-1-demo')
    fs.mkdirSync(taskDir, { recursive: true })
    fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Issue\n')

    // Stage an unrelated file in the repo
    fs.writeFileSync(path.join(repoRoot, 'unrelated.txt'), 'staged\n')
    git(repoRoot, ['add', 'unrelated.txt'])

    const res1 = commitTaskDirectory({
      repoRoot,
      taskDir,
      slug: 'gh-1-demo',
      message: 'smartflows(gh-1-demo): WORKBENCH_READY',
      config: cfg
    })
    expect(res1.committed).toBe(true)

    const committedFiles = git(repoRoot, ['show', '--name-only', '--pretty=format:', 'HEAD'])
      .split('\n')
      .filter(Boolean)
    expect(committedFiles.every((f) => f.startsWith('tasks/gh-1-demo/'))).toBe(true)
    expect(committedFiles).not.toContain('unrelated.txt')

    // Unrelated file must remain staged
    expect(git(repoRoot, ['status', '--porcelain', '--', 'unrelated.txt'])).toBe('A  unrelated.txt')

    // Second call with no task changes returns no-diff
    const res2 = commitTaskDirectory({
      repoRoot,
      taskDir,
      slug: 'gh-1-demo',
      message: 'repeat',
      config: cfg
    })
    expect(res2.committed).toBe(false)
    expect(res2.skippedReason).toBe('no-diff')
  })

  it('detects rebase-merge in linked worktree git dir without affecting primary repo', () => {
    const wtDir = path.join(tmpDir, 'wt')
    git(repoRoot, ['worktree', 'add', '-b', 'smartflows/gh-2', wtDir, 'main'])

    const wtGitDir = path.resolve(wtDir, git(wtDir, ['rev-parse', '--git-dir']))
    fs.mkdirSync(path.join(wtGitDir, 'rebase-merge'), { recursive: true })

    expect(isRebaseOrMergeInProgress(wtDir)).toBe('rebase')
    expect(isRebaseOrMergeInProgress(repoRoot)).toBeNull()
  })

  it('classifies failing pre-commit hook as hook error and never passes --no-verify', () => {
    const hooksDir = path.join(repoRoot, '.githooks')
    fs.mkdirSync(hooksDir, { recursive: true })
    const hookPath = path.join(hooksDir, 'pre-commit')
    fs.writeFileSync(hookPath, '#!/bin/sh\necho "pre-commit hook failed: lint error" >&2\nexit 1\n', {
      mode: 0o755
    })
    git(repoRoot, ['config', 'core.hooksPath', hooksDir])

    const cfg = resolveEffectiveConfig({ version: 1 })
    const taskDir = path.join(repoRoot, 'tasks', 'gh-3-hook')
    fs.mkdirSync(taskDir, { recursive: true })
    fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Brief\n')

    const recordedArgv: string[][] = []
    const res = commitTaskDirectory({
      repoRoot,
      taskDir,
      slug: 'gh-3-hook',
      message: 'smartflows(gh-3-hook): WORKBENCH_READY',
      config: cfg,
      gitExec: (args, opts) => {
        recordedArgv.push(args)
        return execFileSync('git', args, {
          cwd: opts.cwd,
          encoding: 'utf-8',
          stdio: ['ignore', 'pipe', 'pipe']
        })
      }
    })

    expect(res.committed).toBe(false)
    expect(res.error?.kind).toBe('hook')
    expect(res.error?.stderr).toContain('pre-commit hook failed')
    for (const argv of recordedArgv) {
      expect(argv).not.toContain('--no-verify')
      expect(argv).not.toContain('--force')
      expect(argv).not.toContain('-B')
    }
  })

  it('keeps the standard task ignore file unchanged', () => {
    applyTaskGitignorePolicy(tmpDir, resolveEffectiveConfig({ version: 1 }))
    expect(fs.readFileSync(path.join(tmpDir, '.gitignore'), 'utf-8')).toBe(
      '# Always ignore SmartFlows ephemeral runtime state\n.smartflows/\n'
    )
  })

  it('ignores implementation attempts but keeps durable records in lean PR mode', () => {
    const cfg = resolveEffectiveConfig({ version: 1 })
    const taskDir = path.join(repoRoot, 'tasks', '01-lean')
    applyTaskGitignorePolicy(taskDir, {
      ...cfg,
      git: { ...cfg.git, ignoreIntermediateArtifacts: true }
    })
    const kept = [
      'T01/landing-01.json',
      'W0/gate-01.json',
      'decisions/D01.json',
      'escalations/E01.json',
      'index.json',
      'runs/run-01-end.json',
      'runs/run-01.json'
    ]
    const ignored = [
      'T01/build-01.json',
      'T01/findings-ledger-01.json',
      'T01/review-01.json',
      'T01/review-01.md',
      'W0/check-01.json',
      'baseline/check-01.json'
    ]
    for (const [rel, isIgnored] of [
      ['01-plan-proposal-01.md', true],
      ['01-plan-proposal-01-review-01.md', true],
      ['data/01-plan-proposal-01-review-01.json', true],
      ['subtasks/T01-x.md', false],
      ['02-master-plan.md', false],
      ['02-findings-ledger.md', false],
      ['data/02-findings-ledger.json', false]
    ] as const) {
      // `check-ignore` exits with 1 for a path that is not ignored.
      const run = () => git(repoRoot, ['check-ignore', path.join(taskDir, rel)])
      if (isIgnored) expect(run(), rel).toBeTruthy()
      else expect(run, rel).toThrow()
    }
    const root = path.join(taskDir, 'data/04-implementation')
    for (const rel of [...kept, ...ignored]) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
      fs.writeFileSync(path.join(root, rel), '{}')
    }
    const visible = git(repoRoot, ['ls-files', '-o', '--exclude-standard', '--', root])
      .split('\n')
      .map((f) => f.replace('tasks/01-lean/data/04-implementation/', ''))
    expect(visible.sort()).toEqual([...kept].sort())
  })
})
