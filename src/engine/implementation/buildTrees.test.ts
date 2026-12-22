import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { snapshotPrimaryState } from '../../github/testing/gitFixtures'
import { pruneOrphanedSnapshots } from '../snapshots'
import { computeRepoId } from '../utils'
import { captureTree, createOwnedDir, materializeTree } from './buildTrees'
import { HardenedGit } from './gitPlumbing'

let tmp: string
let repo: string
let workRootDir: string
let git: HardenedGit

function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function put(root: string, rel: string, content: string, mode?: number): void {
  const p = path.join(root, rel)
  fs.mkdirSync(path.dirname(p), { recursive: true })
  fs.writeFileSync(p, content)
  if (mode) fs.chmodSync(p, mode)
}

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-trees-')))
  repo = path.join(tmp, 'repo')
  workRootDir = path.join(tmp, 'work')
  fs.mkdirSync(repo)
  sh(['init', '-q', '-b', 'main'])
  sh(['config', 'user.name', 'Test'])
  sh(['config', 'user.email', 'test@localhost'])
  sh(['config', 'commit.gpgSign', 'false'])
  put(repo, '.gitignore', 'dist/\n*.log\n')
  put(repo, 'src/a.ts', 'one\n')
  put(repo, 'src/crlf.txt', 'a\r\nb\r\n')
  put(repo, 'run.sh', '#!/bin/sh\n', 0o755)
  put(repo, 'kept.log', 'tracked although ignored\n')
  sh(['add', '-A'])
  sh(['add', '-f', 'kept.log'])
  sh(['commit', '-qm', 'base'])
  git = await HardenedGit.open(repo)
})

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

const materialize = async (treeSha: string) =>
  materializeTree({ git, treeSha, label: 'run-01/T01', workRootDir })
const paths = async (tree: string) => [...(await git.listTree(tree)).keys()]

describe('build trees', () => {
  it('round-trips a tree byte for byte in a private, owned directory', async () => {
    const base = await git.treeOf('HEAD')
    const tree = await materialize(base)
    expect(fs.statSync(tree.dir).mode & 0o777).toBe(0o700)
    expect(fs.existsSync(path.join(tree.dir, '.git'))).toBe(false)
    expect(fs.readFileSync(path.join(tree.dir, 'src/crlf.txt'), 'utf-8')).toBe('a\r\nb\r\n')
    expect(fs.statSync(path.join(tree.dir, 'run.sh')).mode & 0o100).toBeTruthy()
    expect(await captureTree({ git, dir: tree.dir, baseTreeSha: base })).toBe(base)

    const owner = path.join(workRootDir, computeRepoId(repo), `.owner-${tree.id}.json`)
    expect(JSON.parse(fs.readFileSync(owner, 'utf-8'))).toMatchObject({ runId: tree.id, pid: process.pid })
    expect(pruneOrphanedSnapshots(repo, workRootDir).removedDirs).toEqual([])
    expect(sh(['worktree', 'list']).split('\n')).toHaveLength(1)

    tree.cleanup()
    tree.cleanup()
    expect(fs.existsSync(tree.dir)).toBe(false)
    expect(fs.existsSync(owner)).toBe(false)
  })

  it('captures edits, deletions, mode changes and new files but not ignored ones', async () => {
    const base = await git.treeOf('HEAD')
    const tree = await materialize(base)
    put(tree.dir, 'src/a.ts', 'two\n')
    put(tree.dir, 'src/new file\nwith newline.ts', 'x\n')
    put(tree.dir, 'dist/out.js', 'ignored\n')
    put(tree.dir, 'kept.log', 'edited\n')
    fs.rmSync(path.join(tree.dir, 'src/crlf.txt'))
    fs.chmodSync(path.join(tree.dir, 'run.sh'), 0o644)
    const captured = await captureTree({ git, dir: tree.dir, baseTreeSha: base })
    expect(await paths(captured)).toEqual([
      '.gitignore', 'kept.log', 'run.sh', 'src/a.ts', 'src/new file\nwith newline.ts'
    ])
    const entries = await git.listTree(captured)
    expect(entries.get('run.sh')!.mode).toBe('100644')
    expect((await git.readBlob(entries.get('kept.log')!.sha)).toString()).toBe('edited\n')
  })

  it('ignores a guest .git and records nested repositories as gitlinks', async () => {
    const base = await git.treeOf('HEAD')
    const tree = await materialize(base)
    sh(['init', '-q'], tree.dir)
    expect(await captureTree({ git, dir: tree.dir, baseTreeSha: base })).toBe(base)

    const nested = path.join(tree.dir, 'vendor')
    put(nested, 'x', 'x')
    sh(['init', '-q'], nested)
    sh(['add', '-A'], nested)
    sh(['-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'x'], nested)
    const captured = await captureTree({ git, dir: tree.dir, baseTreeSha: base })
    expect((await git.listTree(captured)).get('vendor')!.mode).toBe('160000')
  })

  it('never follows a symlink that replaces a tracked directory', async () => {
    const outside = path.join(tmp, 'outside')
    put(outside, 'a.ts', 'host secret\n')
    put(outside, 'crlf.txt', 'host secret\n')
    const base = await git.treeOf('HEAD')
    const tree = await materialize(base)
    fs.rmSync(path.join(tree.dir, 'src'), { recursive: true })
    fs.symlinkSync(outside, path.join(tree.dir, 'src'))
    const captured = await captureTree({ git, dir: tree.dir, baseTreeSha: base })
    const entries = await git.listTree(captured)
    expect(entries.get('src')!.mode).toBe('120000')
    expect([...entries.keys()].some((p) => p.startsWith('src/'))).toBe(false)
    tree.cleanup()
    expect(fs.readFileSync(path.join(outside, 'a.ts'), 'utf-8')).toBe('host secret\n')
  })

  it('never runs hostile hooks, filters, fsmonitor or nested repository config', async () => {
    const sentinel = path.join(tmp, 'sentinel')
    const evil = path.join(tmp, 'evil.sh')
    put(tmp, 'evil.sh', `#!/bin/sh\necho "$0 $@" >> '${sentinel}'\ncat 2>/dev/null\n`, 0o755)
    for (const hook of ['post-checkout', 'pre-commit', 'reference-transaction', 'post-index-change']) {
      fs.copyFileSync(evil, path.join(repo, '.git/hooks', hook))
      fs.chmodSync(path.join(repo, '.git/hooks', hook), 0o755)
    }
    sh(['config', 'core.fsmonitor', evil])
    sh(['config', 'filter.evil.clean', evil])
    sh(['config', 'filter.evil.smudge', evil])
    sh(['config', 'filter.evil.required', 'true'])
    sh(['config', 'diff.evil.textconv', evil])
    sh(['config', 'merge.evil.driver', evil])
    fs.mkdirSync(path.join(repo, '.git/info'), { recursive: true })
    put(repo, '.git/info/attributes', '*.ts filter=evil\n')
    fs.rmSync(sentinel, { force: true })

    const g = await HardenedGit.open(repo)
    const base = await g.treeOf('HEAD')
    const tree = await materializeTree({ git: g, treeSha: base, label: 'x', workRootDir })
    put(tree.dir, '.gitattributes', '* filter=evil diff=evil merge=evil\n')
    put(tree.dir, 'src/a.ts', 'two\n')
    // A nested repository with its own fsmonitor, at a path the index knows as a gitlink.
    const nested = path.join(tree.dir, 'sub')
    put(nested, 'f', 'f')
    sh(['init', '-q'], nested)
    sh(['add', '-A'], nested)
    sh(['-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'x'], nested)
    const withLink = await captureTree({ git: g, dir: tree.dir, baseTreeSha: base })
    sh(['config', 'core.fsmonitor', evil], nested)
    put(nested, 'f', 'dirty')
    const captured = await captureTree({ git: g, dir: tree.dir, baseTreeSha: withLink })

    const again = await materializeTree({ git: g, treeSha: captured, label: 'y', workRootDir })
    expect(fs.readFileSync(path.join(again.dir, 'src/a.ts'), 'utf-8')).toBe('two\n')
    await g.patchText(base, captured, 1_000_000)
    await g.stablePatchId(base, captured)
    const head = sh(['rev-parse', '--verify', 'main'])
    const ref = HardenedGit.checkpointRef('x', 'T01', 'build-01')
    const theirs = await g.createCheckpoint({ ref, treeSha: captured, baseCommitSha: head })
    await g.mergeTreeWrite(head, theirs)
    await g.updateRef('refs/heads/smartflows/x', theirs, null)
    expect(fs.existsSync(sentinel) ? fs.readFileSync(sentinel, 'utf-8') : '').toBe('')

    // The traps are live: plain git springs them.
    sh(['add', '-A'], repo)
    sh(['checkout', '-q', '-b', 'plain'])
    const sprung = fs.readFileSync(sentinel, 'utf-8')
    expect(sprung).toContain('post-checkout')
    expect(sprung).toContain('evil.sh')
  })

  it('leaves the primary checkout alone and rebuilds a pruned tree from its checkpoint', async () => {
    put(repo, 'src/a.ts', 'unstaged\n')
    sh(['stash'])
    put(repo, 'src/a.ts', 'dirty\n')
    put(repo, 'staged.ts', 's\n')
    sh(['add', 'staged.ts'])
    const before = snapshotPrimaryState(repo)

    const head = (await git.resolveCommit('HEAD'))!
    const base = await git.treeOf(head)
    const tree = await materialize(base)
    expect(fs.readFileSync(path.join(tree.dir, 'src/a.ts'), 'utf-8')).toBe('one\n')
    put(tree.dir, 'src/built.ts', 'built\n')
    const captured = await captureTree({ git, dir: tree.dir, baseTreeSha: base })
    const ref = HardenedGit.checkpointRef('x', 'T01', 'build-01')
    await git.createCheckpoint({ ref, treeSha: captured, baseCommitSha: head })

    const owner = path.join(workRootDir, computeRepoId(repo), `.owner-${tree.id}.json`)
    const meta = JSON.parse(fs.readFileSync(owner, 'utf-8'))
    fs.writeFileSync(owner, JSON.stringify({ ...meta, processStartTime: 'long ago' }))
    expect(pruneOrphanedSnapshots(repo, workRootDir).removedDirs).toEqual([tree.dir])

    const again = await materialize(await git.treeOf((await git.listCheckpoints('x')).get(ref)!))
    expect(fs.readFileSync(path.join(again.dir, 'src/built.ts'), 'utf-8')).toBe('built\n')
    expect(snapshotPrimaryState(repo)).toEqual(before)
    expect(fs.readFileSync(path.join(repo, 'src/a.ts'), 'utf-8')).toBe('dirty\n')
  })

  it('cleans up directories whose permissions were removed', () => {
    const owned = createOwnedDir({ repoRoot: repo, label: '../../odd label', workRootDir })
    expect(path.dirname(owned.dir)).toBe(path.join(workRootDir, computeRepoId(repo)))
    put(owned.dir, 'locked/deep/file', 'x')
    fs.chmodSync(path.join(owned.dir, 'locked/deep'), 0o000)
    owned.cleanup()
    expect(fs.existsSync(owned.dir)).toBe(false)
  })
})
