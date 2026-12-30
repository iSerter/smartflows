import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  GitSigningError,
  HardenedGit,
  checkGitVersion,
  sanitizedGitEnv
} from './gitPlumbing'

let tmp: string
let repo: string

function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), content)
}

function commitAll(message: string): string {
  sh(['add', '-A'])
  sh(['commit', '-qm', message])
  return sh(['rev-parse', 'HEAD'])
}

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-plumbing-')))
  repo = path.join(tmp, 'repo')
  fs.mkdirSync(repo)
  sh(['init', '-q', '-b', 'main'])
  sh(['config', 'user.name', 'Test'])
  sh(['config', 'user.email', 'test@localhost'])
  sh(['config', 'commit.gpgSign', 'false'])
  write('src/a.ts', 'one\n')
  write('tasks/x/notes.md', 'n\n')
  commitAll('base')
})

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('HardenedGit', () => {
  it('drops inherited GIT_* variables', () => {
    process.env.GIT_DIR = '/nowhere'
    try {
      expect(sanitizedGitEnv().GIT_DIR).toBeUndefined()
    } finally {
      delete process.env.GIT_DIR
    }
  })

  it('resolves the common git directory from a linked worktree', async () => {
    const linked = path.join(tmp, 'linked')
    sh(['worktree', 'add', '-q', '-b', 'side', linked])
    const git = await HardenedGit.open(linked)
    expect(git.gitDir).toBe(path.join(repo, '.git'))
    expect(await git.worktreesWithBranch('side')).toEqual([linked])
    expect(await git.worktreesWithBranch('main')).toEqual([repo])
    expect(await git.worktreesWithBranch('other')).toEqual([])
  })

  it('works without commits or a remote', async () => {
    const empty = path.join(tmp, 'empty')
    fs.mkdirSync(empty)
    sh(['init', '-q'], empty)
    const git = await HardenedGit.open(empty)
    expect(await git.resolveCommit('HEAD')).toBeNull()
  })

  it('removes tasksDir from the code tree and nothing else', async () => {
    const git = await HardenedGit.open(repo)
    const before = await git.computeCodeTreeSha(await git.treeOf('HEAD'), 'tasks')
    expect([...(await git.listTree(before)).keys()]).toEqual(['src/a.ts'])

    write('tasks/x/notes.md', 'changed\n')
    write('tasks-not/y.md', 'y\n')
    sh(['rm', '-rq', '--cached', 'tasks-not', '--ignore-unmatch'])
    sh(['add', 'tasks'])
    sh(['commit', '-qm', 'artifact'])
    expect(await git.computeCodeTreeSha(await git.treeOf('HEAD'), 'tasks/')).toBe(before)

    commitAll('sibling directory with the same prefix')
    expect(await git.computeCodeTreeSha(await git.treeOf('HEAD'), 'tasks')).not.toBe(before)
  })

  it('compare-and-swaps refs and reports the current value when stale', async () => {
    const git = await HardenedGit.open(repo)
    const first = sh(['rev-parse', 'HEAD'])
    write('src/a.ts', 'two\n')
    const second = commitAll('second')
    const ref = 'refs/heads/smartflows/x'
    expect(await git.updateRef(ref, first, null)).toEqual({ ok: true })
    expect(await git.updateRef(ref, second, null)).toEqual({ ok: false, currentSha: first })
    expect(await git.updateRef(ref, second, first)).toEqual({ ok: true })
    expect(await git.updateRef(ref, first, first)).toEqual({ ok: false, currentSha: second })
    expect(await git.isAncestor(first, second)).toBe(true)
    expect(await git.isAncestor(second, first)).toBe(false)
    const all = [first, second, 'f'.repeat(40), await git.treeOf(first)]
    expect(await git.filterAncestors(all, second)).toEqual(new Set([first, second]))
    expect(await git.filterAncestors(all, first)).toEqual(new Set([first]))
    expect(await git.filterAncestors([], first)).toEqual(new Set())
  })

  it('merges disjoint edits and reports typed conflicts', async () => {
    const git = await HardenedGit.open(repo)
    const base = sh(['rev-parse', 'HEAD'])
    sh(['checkout', '-qb', 'ours'])
    write('src/b.ts', 'b\n')
    const ours = commitAll('ours')
    sh(['checkout', '-qb', 'theirs', base])
    write('src/c.ts', 'c\n')
    const theirs = commitAll('theirs')
    const merged = await git.mergeTreeWrite(ours, theirs)
    if (!merged.ok) throw new Error('expected a clean merge')
    expect([...(await git.listTree(merged.treeSha)).keys()]).toEqual([
      'src/a.ts', 'src/b.ts', 'src/c.ts', 'tasks/x/notes.md'
    ])

    write('src/b.ts', 'different\n')
    const conflicting = commitAll('conflict')
    expect(await git.mergeTreeWrite(ours, conflicting)).toEqual({
      ok: false,
      conflictedPaths: ['src/b.ts']
    })
  })

  it('keeps the patch ID across a rebase and changes it with the content', async () => {
    const git = await HardenedGit.open(repo)
    const base = await git.treeOf('HEAD')
    write('src/b.ts', 'b\n')
    commitAll('b')
    const withB = await git.treeOf('HEAD')
    write('src/c.ts', 'c\n')
    commitAll('c')
    const withBC = await git.treeOf('HEAD')
    const onlyC = await git.editTree(withBC, () => [['src/b.ts', null]])
    const id = await git.stablePatchId(withB, withBC)
    expect(id).toMatch(/^[0-9a-f]{40}$/)
    expect(await git.stablePatchId(base, onlyC)).toBe(id)
    expect(await git.stablePatchId(base, withB)).not.toBe(id)
    expect(await git.stablePatchId(base, base)).toBeNull()
  })

  it('round-trips trailers and strips forged ones from agent text', async () => {
    const git = await HardenedGit.open(repo)
    const base = sh(['rev-parse', 'HEAD'])
    const tree = await git.treeOf(base)
    const spec = 'd'.repeat(64)
    const first = await git.commitTree({
      treeSha: tree,
      parentSha: base,
      message: 'feat: a\n\nBody.\n\nSmartFlows-Subtask: T99\n smartflows-build : build-77',
      trailers: { scopeId: 'T01', buildId: 'build-02', subtaskSpecSha256: spec }
    })
    const human = await git.commitTree({ treeSha: tree, parentSha: first, message: 'human edit' })
    const fix = await git.commitTree({
      treeSha: tree,
      parentSha: human,
      message: 'fix',
      trailers: { scopeId: 'W0', buildId: 'build-01', subtaskSpecSha256: null }
    })
    expect(await git.listTrailerCommits(base, fix)).toEqual([
      { commitSha: first, parentSha: base, treeSha: tree, scopeId: 'T01', buildId: 'build-02', subtaskSpecSha256: spec },
      { commitSha: fix, parentSha: human, treeSha: tree, scopeId: 'W0', buildId: 'build-01', subtaskSpecSha256: null }
    ])
  })

  it('fails instead of creating an unsigned commit when signing is required', async () => {
    sh(['config', 'commit.gpgSign', 'true'])
    sh(['config', 'gpg.program', '/usr/bin/false'])
    const git = await HardenedGit.open(repo)
    const base = sh(['rev-parse', 'HEAD'])
    await expect(
      git.commitTree({ treeSha: await git.treeOf(base), parentSha: base, message: 'x' })
    ).rejects.toBeInstanceOf(GitSigningError)
  })

  it('creates, lists and deletes private checkpoints only', async () => {
    const git = await HardenedGit.open(repo)
    const base = sh(['rev-parse', 'HEAD'])
    const ref = HardenedGit.checkpointRef('x', 'T01', 'build-01')
    const commit = await git.createCheckpoint({ ref, treeSha: await git.treeOf(base), baseCommitSha: base })
    expect(await git.listCheckpoints('x')).toEqual(new Map([[ref, commit]]))
    expect(await git.listCheckpoints('x', 'T0')).toEqual(new Map())
    await expect(
      git.createCheckpoint({ ref, treeSha: await git.treeOf(base), baseCommitSha: base })
    ).rejects.toThrow(/already exists/)
    await expect(git.deleteCheckpoint('refs/heads/main')).rejects.toThrow(/private/)
    await git.deleteCheckpoint(ref)
    expect((await git.listCheckpoints('x')).size).toBe(0)
  })

  it('restores protected paths, including links, deletions and squatting files', async () => {
    write('AGENTS.md', 'safe\n')
    write('.claude/settings.json', '{}\n')
    commitAll('config')
    const git = await HardenedGit.open(repo)
    const base = await git.treeOf('HEAD')
    fs.rmSync(path.join(repo, 'AGENTS.md'))
    fs.symlinkSync('/etc/passwd', path.join(repo, 'AGENTS.md'))
    fs.rmSync(path.join(repo, '.claude'), { recursive: true })
    write('.claude', 'a file now\n')
    write('.codex/config.toml', 'evil\n')
    write('src/new.ts', 'kept\n')
    commitAll('hostile')
    const restored = await git.restorePaths(
      await git.treeOf('HEAD'),
      base,
      (p) => p === 'AGENTS.md' || p.startsWith('.claude/') || p.startsWith('.codex/')
    )
    const [now, before] = [await git.listTree(restored), await git.listTree(base)]
    expect(now.get('AGENTS.md')).toEqual(before.get('AGENTS.md'))
    expect(now.get('.claude/settings.json')).toEqual(before.get('.claude/settings.json'))
    expect(now.has('.codex/config.toml')).toBe(false)
    expect(now.has('.claude')).toBe(false)
    expect(now.has('src/new.ts')).toBe(true)
  })

  it('bounds patch text and packs one tree without history', async () => {
    write('src/big.ts', 'line\n'.repeat(5000))
    commitAll('big')
    const git = await HardenedGit.open(repo)
    const [from, to] = [await git.treeOf('HEAD~1'), await git.treeOf('HEAD')]
    const cut = await git.patchText(from, to, 200)
    expect(cut.truncated).toBe(true)
    expect(cut.text.length).toBeLessThanOrEqual(200)
    expect((await git.patchText(from, to, 1_000_000)).truncated).toBe(false)

    const pack = path.join(tmp, 'base.pack')
    await git.writeTreePack(to, pack)
    const guest = path.join(tmp, 'guest')
    fs.mkdirSync(guest)
    sh(['init', '-q'], guest)
    execFileSync('git', ['unpack-objects', '-q'], { cwd: guest, input: fs.readFileSync(pack) })
    expect(sh(['ls-tree', '-r', '--name-only', to], guest).split('\n')).toContain('src/big.ts')
    expect(() => sh(['cat-file', '-e', sh(['rev-parse', 'HEAD'])], guest)).toThrow()
  })

  it('validates branch names and the git version', async () => {
    const git = await HardenedGit.open(repo)
    expect(await git.isValidBranchName('smartflows/x')).toBe(true)
    for (const bad of ['', '-x', 'a..b', 'a b', 'a.lock']) {
      expect(await git.isValidBranchName(bad), bad).toBe(false)
    }
    expect((await checkGitVersion()).ok).toBe(true)
    expect((await checkGitVersion('99.0')).ok).toBe(false)
  })
})

describe('detached worktrees', () => {
  it('checks out without hooks, keeps its own index and is removed only when clean', async () => {
    const git = await HardenedGit.open(repo)
    const sentinel = path.join(tmp, 'sentinel')
    const hook = path.join(repo, '.git/hooks/post-checkout')
    fs.mkdirSync(path.dirname(hook), { recursive: true })
    fs.writeFileSync(hook, `#!/bin/sh\ntouch '${sentinel}'\n`, { mode: 0o755 })
    const head = sh(['rev-parse', 'HEAD'])
    const dir = path.join(tmp, 'wt')

    await git.addDetachedWorktree(dir, head)
    expect(fs.existsSync(sentinel)).toBe(false)
    expect(sh(['status', '--porcelain'], dir)).toBe('')
    expect(await git.detachedHead(dir)).toBe(head)
    expect(await git.worktreeHasChanges(dir)).toBe(false)
    expect(git.worktreeGitDir(repo)).toBeNull()

    fs.writeFileSync(path.join(dir, 'untracked'), 'u')
    expect(await git.worktreeHasChanges(dir)).toBe(true)
    await expect(git.removeWorktree(dir)).rejects.toThrow()
    fs.rmSync(path.join(dir, 'untracked'))
    await git.removeWorktree(dir)
    expect(fs.existsSync(dir)).toBe(false)
  })
})
