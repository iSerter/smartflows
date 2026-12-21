import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

export interface PrimaryRepoFixture {
  primary: string
  bare: string
  cleanup: () => void
}

export interface PrimaryStateSnapshot {
  head: string
  branch: string
  porcelain: string
  indexSha: string
  stashList: string
}

/**
 * Creates a temporary primary git repo on `main` wired to a local bare remote `origin`.
 */
export function createPrimaryRepoWithBareRemote(tmpDir: string): PrimaryRepoFixture {
  const primary = path.join(tmpDir, 'primary')
  const bare = path.join(tmpDir, 'remote.git')
  fs.mkdirSync(primary, { recursive: true })
  fs.mkdirSync(bare, { recursive: true })

  git(bare, ['init', '--bare', '-b', 'main'])
  git(primary, ['init', '-b', 'main'])
  git(primary, ['config', 'user.email', 'test@smartflows.local'])
  git(primary, ['config', 'user.name', 'SmartFlows Test'])
  fs.writeFileSync(path.join(primary, 'README.md'), '# Sample Repo\n', 'utf-8')
  git(primary, ['add', 'README.md'])
  git(primary, ['commit', '-m', 'chore: initial commit'])
  git(primary, ['remote', 'add', 'origin', bare])
  git(primary, ['push', '-u', 'origin', 'main'])

  return {
    primary,
    bare,
    cleanup: () => {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

/**
 * Captures the primary checkout state (HEAD, branch, working-tree porcelain, index tree SHA, stashes).
 */
export function snapshotPrimaryState(primary: string): PrimaryStateSnapshot {
  return {
    head: git(primary, ['rev-parse', 'HEAD']),
    branch: git(primary, ['rev-parse', '--abbrev-ref', 'HEAD']),
    porcelain: git(primary, ['status', '--porcelain']),
    indexSha: git(primary, ['write-tree']),
    stashList: git(primary, ['stash', 'list'])
  }
}

/**
 * Checks out `feature-x` and introduces staged, unstaged, and untracked changes.
 */
export function makeDirty(primary: string): void {
  git(primary, ['checkout', '-b', 'feature-x'])
  fs.writeFileSync(path.join(primary, 'staged.txt'), 'staged content\n', 'utf-8')
  git(primary, ['add', 'staged.txt'])
  fs.writeFileSync(path.join(primary, 'README.md'), '# Modified unstaged\n', 'utf-8')
  fs.writeFileSync(path.join(primary, 'untracked.txt'), 'untracked file\n', 'utf-8')
}
