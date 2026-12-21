import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPrimaryRepoWithBareRemote,
  makeDirty,
  snapshotPrimaryState
} from '../github/testing/gitFixtures'
import {
  branchExists,
  ensureTaskWorktree,
  getWorktreesRoot,
  indexPath,
  readIndex,
  removeTaskWorktree,
  validateIndex,
  type GitAsyncRunner
} from './taskWorktrees'

describe('taskWorktrees', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-wt-test-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('readIndex on a fresh home creates no directories', () => {
    const idx = readIndex({ homeDir, parentRepoId: 'repo-1' })
    expect(idx).toEqual({ version: 1, entries: [] })
    expect(fs.existsSync(getWorktreesRoot(homeDir, 'repo-1'))).toBe(false)
  })

  it('provisions a worktree with 0700/0600 permissions while leaving dirty primary checkout untouched', async () => {
    makeDirty(primary)
    const before = snapshotPrimaryState(primary)

    const recordedArgv: string[][] = []
    const spyGit: GitAsyncRunner = (args, opts) => {
      recordedArgv.push(args)
      return new Promise((resolve, reject) => {
        execFile('git', args, { cwd: opts.cwd, encoding: 'utf-8' }, (err, stdout, stderr) => {
          if (err) {
            const e = new Error(String(stderr || err.message)) as any
            e.stderr = String(stderr || '')
            reject(e)
            return
          }
          resolve({ stdout: String(stdout), stderr: String(stderr) })
        })
      })
    }

    const entry = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-1',
      slug: 'gh-42-feature',
      branch: 'smartflows/gh-42-feature',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 42,
      gitExec: spyGit
    })

    expect(entry.branch).toBe('smartflows/gh-42-feature')
    expect(fs.existsSync(path.join(entry.worktreeDir, '.git'))).toBe(true)

    const dirMode = fs.statSync(getWorktreesRoot(homeDir, 'repo-1')).mode & 0o777
    const idxMode = fs.statSync(indexPath(homeDir, 'repo-1')).mode & 0o777
    expect(dirMode).toBe(0o700)
    expect(idxMode).toBe(0o600)

    // Primary checkout untouched
    expect(snapshotPrimaryState(primary)).toEqual(before)

    // Argv never uses -B or --force
    for (const argv of recordedArgv) {
      expect(argv).not.toContain('-B')
      expect(argv).not.toContain('--force')
    }

    // Calling ensureTaskWorktree twice is idempotent
    const entry2 = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-1',
      slug: 'gh-42-feature',
      branch: 'smartflows/gh-42-feature',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 42
    })
    expect(entry2.worktreeDir).toBe(entry.worktreeDir)

    // Existing branch on a different slug fails cleanly without resetting
    expect(
      await branchExists({
        primaryRepoRoot: primary,
        remote: 'origin',
        branch: 'smartflows/gh-42-feature'
      })
    ).toBe(true)
    await expect(
      ensureTaskWorktree({
        primaryRepoRoot: primary,
        homeDir,
        parentRepoId: 'repo-1',
        slug: 'gh-42-other',
        branch: 'smartflows/gh-42-feature',
        remote: 'origin',
        baseBranch: 'main',
        issueNumber: 42
      })
    ).rejects.toThrow()
  })

  it('reports manually deleted worktree dirs in validateIndex and refuses dirty removal', async () => {
    const entry = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-2',
      slug: 'gh-7-clean',
      branch: 'smartflows/gh-7-clean',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 7
    })

    // Dirty worktree refuses removal
    fs.writeFileSync(path.join(entry.worktreeDir, 'dirty.txt'), 'uncommitted')
    const dirtyRes = await removeTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-2',
      slug: 'gh-7-clean'
    })
    expect(dirtyRes.ok).toBe(false)
    if (!dirtyRes.ok) {
      expect(dirtyRes.reason).toBe('dirty')
    }

    // Clean worktree removes cleanly and preserves branch
    fs.unlinkSync(path.join(entry.worktreeDir, 'dirty.txt'))
    const cleanRes = await removeTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-2',
      slug: 'gh-7-clean'
    })
    expect(cleanRes).toEqual({ ok: true, removed: true })
    expect(fs.existsSync(entry.worktreeDir)).toBe(false)
    expect(
      await branchExists({
        primaryRepoRoot: primary,
        remote: 'origin',
        branch: 'smartflows/gh-7-clean'
      })
    ).toBe(true)

    // Manually deleted worktree appears in missing[]
    const e2 = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId: 'repo-2',
      slug: 'gh-8-deleted',
      branch: 'smartflows/gh-8-deleted',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 8
    })
    fs.rmSync(e2.worktreeDir, { recursive: true, force: true })
    const validated = validateIndex({ homeDir, parentRepoId: 'repo-2' })
    expect(validated.valid).toHaveLength(0)
    expect(validated.missing.map((m) => m.slug)).toEqual(['gh-8-deleted'])
  })
})
