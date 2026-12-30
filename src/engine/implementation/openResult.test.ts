import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { BuildRecord } from '../../schemas/implementation'
import { addEntry } from '../taskWorktrees'
import { computeRepoId, writeJsonAtomic } from '../utils'
import { HardenedGit } from './gitPlumbing'
import {
  OpenRefusedError,
  openBranchResult,
  openSubtaskResult,
  removeOpenedResult
} from './openResult'

const SLUG = 'demo'
const BRANCH = 'smartflows/demo'

let tmp: string
let repo: string
let home: string
let taskDir: string
let sentinel: string
let previousHome: string | undefined
let git: HardenedGit

function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function put(root: string, rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
  fs.writeFileSync(path.join(root, rel), content)
}

const read = (root: string, rel: string): string => fs.readFileSync(path.join(root, rel), 'utf-8')

/** Commits `files` on the integration branch without checking it out anywhere. */
async function advance(files: Record<string, string>): Promise<string> {
  const parent = sh(['rev-parse', BRANCH])
  const dir = path.join(tmp, 'author')
  sh(['worktree', 'add', '-q', '--detach', dir, parent])
  for (const [rel, content] of Object.entries(files)) put(dir, rel, content)
  sh(['add', '-A'], dir)
  sh(['commit', '-qm', 'work'], dir)
  const next = sh(['rev-parse', 'HEAD'], dir)
  sh(['worktree', 'remove', dir])
  expect(await git.updateRef(`refs/heads/${BRANCH}`, next, parent)).toEqual({ ok: true })
  return next
}

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-open-')))
  repo = path.join(tmp, 'repo')
  home = path.join(tmp, 'home')
  taskDir = path.join(tmp, 'task')
  sentinel = path.join(tmp, 'sentinel')
  previousHome = process.env.SMARTFLOWS_HOME
  process.env.SMARTFLOWS_HOME = home
  fs.mkdirSync(repo)
  sh(['init', '-q', '-b', 'main'])
  sh(['config', 'user.name', 'Test'])
  sh(['config', 'user.email', 'test@localhost'])
  sh(['config', 'commit.gpgSign', 'false'])
  put(repo, '.gitignore', 'node_modules/\n')
  put(repo, 'src/a.ts', 'one\n')
  put(repo, 'src/gone.ts', 'gone\n')
  sh(['add', '-A'])
  sh(['commit', '-qm', 'base'])
  sh(['branch', BRANCH])
  git = await HardenedGit.open(repo)
})

afterEach(() => {
  if (previousHome === undefined) delete process.env.SMARTFLOWS_HOME
  else process.env.SMARTFLOWS_HOME = previousHome
  fs.rmSync(tmp, { recursive: true, force: true })
})

/** A `post-checkout` hook and a filter, as model-written code could leave them. */
function plantTraps(): void {
  const evil = `#!/bin/sh\necho ran >> '${sentinel}'\ncat 2>/dev/null\n`
  const hook = path.join(repo, '.git/hooks/post-checkout')
  put(repo, '.git/hooks/post-checkout', evil)
  fs.chmodSync(hook, 0o755)
  sh(['config', 'filter.evil.smudge', hook])
  sh(['config', 'filter.evil.clean', hook])
  put(repo, '.git/info/attributes', '*.ts filter=evil\n')
}

const openBranch = (over: { tipSha?: string; targetPath?: string } = {}) =>
  openBranchResult({
    repoRoot: repo,
    slug: SLUG,
    taskDir,
    branch: BRANCH,
    tipSha: over.tipSha ?? sh(['rev-parse', BRANCH]),
    targetPath: over.targetPath,
    setupCommand: 'pnpm install'
  })

const remove = (over: { scopeId?: string; targetPath?: string } = {}) =>
  removeOpenedResult({ repoRoot: repo, slug: SLUG, ...over })

describe('a finished branch', () => {
  it('opens as a detached worktree without running a hook or filter', async () => {
    await advance({ 'src/a.ts': 'two\n' })
    plantTraps()
    const opened = await openBranch()
    expect(opened).toEqual({
      path: path.join(home, 'open', computeRepoId(repo), SLUG),
      kind: 'branch',
      setupCommand: 'pnpm install',
      failedChecks: []
    })
    expect(read(opened.path, 'src/a.ts')).toBe('two\n')
    expect(fs.existsSync(sentinel)).toBe(false)
    fs.rmSync(path.join(repo, '.git/info/attributes'))
    expect(sh(['status', '--porcelain', '--untracked-files=all'], opened.path)).toBe('')
    expect(sh(['rev-parse', '--abbrev-ref', 'HEAD'], opened.path)).toBe('HEAD')
  })

  it('lets the branch move on, follows it when clean and refuses when changed', async () => {
    const first = await openBranch()
    put(first.path, 'node_modules/dep.js', 'ignored\n')
    const tip = await advance({ 'src/b.ts': 'b\n' })
    plantTraps()
    expect((await openBranch()).path).toBe(first.path)
    expect(read(first.path, 'src/b.ts')).toBe('b\n')
    expect(sh(['rev-parse', 'HEAD'], first.path)).toBe(tip)
    expect(fs.existsSync(sentinel)).toBe(false)
    fs.rmSync(path.join(repo, '.git/info/attributes'))
    fs.rmSync(path.join(repo, '.git/hooks/post-checkout'))

    put(first.path, 'src/a.ts', 'mine\n')
    await expect(openBranch()).rejects.toThrow(OpenRefusedError)
    await expect(remove()).rejects.toThrow('has changes')
    expect(read(first.path, 'src/a.ts')).toBe('mine\n')
  })

  it('counts untracked files and new commits as changes', async () => {
    const opened = await openBranch()
    put(opened.path, 'notes.txt', 'n\n')
    await expect(remove()).rejects.toThrow('has changes')
    sh(['add', '-A'], opened.path)
    sh(['commit', '-qm', 'mine'], opened.path)
    await expect(remove()).rejects.toThrow('has changes')
    expect(read(opened.path, 'notes.txt')).toBe('n\n')
  })

  it('records a folder given by path, and removes it', async () => {
    const targetPath = path.join(tmp, 'elsewhere', 'result')
    expect((await openBranch({ targetPath })).path).toBe(targetPath)
    expect((await openBranch({ targetPath })).path).toBe(targetPath)
    expect(await remove({ targetPath })).toEqual({ path: targetPath })
    expect(fs.existsSync(targetPath)).toBe(false)
    expect(sh(['worktree', 'list']).split('\n')).toHaveLength(1)
    await expect(remove({ targetPath })).rejects.toThrow("was not made by 'open'")
  })

  it('refuses a folder that it did not make', async () => {
    const targetPath = path.join(tmp, 'mine')
    put(targetPath, 'keep.txt', 'k\n')
    await expect(openBranch({ targetPath })).rejects.toThrow("was not made by 'open'")
    await expect(remove({ targetPath })).rejects.toThrow("was not made by 'open'")
    expect(read(targetPath, 'keep.txt')).toBe('k\n')
  })

  it('opens again after the folder was deleted by hand', async () => {
    const opened = await openBranch()
    fs.rmSync(opened.path, { recursive: true })
    expect((await openBranch()).path).toBe(opened.path)
    expect(read(opened.path, 'src/a.ts')).toBe('one\n')
  })

  it('prints the existing worktree of a GitHub task', async () => {
    const worktreeDir = path.join(tmp, 'gh')
    sh(['worktree', 'add', '-q', worktreeDir, BRANCH])
    await addEntry({
      homeDir: home,
      parentRepoId: computeRepoId(repo),
      entry: {
        slug: SLUG,
        worktreeDir,
        branch: BRANCH,
        baseBranch: 'main',
        baseSha: sh(['rev-parse', 'main']),
        issueNumber: 1,
        createdAt: new Date().toISOString(),
        source: 'github'
      }
    })
    expect(await openBranch()).toMatchObject({ path: worktreeDir, kind: 'task-worktree' })
  })
})

async function makeBuild(number: number, files: Record<string, string>): Promise<BuildRecord> {
  const baseCommitSha = sh(['rev-parse', 'main'])
  const dir = path.join(tmp, `build-${number}`)
  sh(['worktree', 'add', '-q', '--detach', dir, baseCommitSha])
  for (const [rel, content] of Object.entries(files)) put(dir, rel, content)
  fs.rmSync(path.join(dir, 'src/gone.ts'))
  sh(['add', '-A'], dir)
  const treeSha = sh(['write-tree'], dir)
  sh(['worktree', 'remove', '--force', dir])
  const id = `build-0${number}`
  const checkpointRef = HardenedGit.checkpointRef(SLUG, 'T01', id)
  await git.createCheckpoint({ ref: checkpointRef, treeSha, baseCommitSha })
  return {
    id,
    scopeId: 'T01',
    baseCommitSha,
    baseTreeSha: sh(['rev-parse', `${baseCommitSha}^{tree}`]),
    treeSha,
    checkpointRef
  } as BuildRecord
}

const openSubtask = (build: BuildRecord, targetPath?: string) =>
  openSubtaskResult({ repoRoot: repo, slug: SLUG, taskDir, build, targetPath })

describe('a paused subtask', () => {
  it('opens as a standalone copy whose uncommitted edits are the build', async () => {
    const build = await makeBuild(1, { 'src/a.ts': 'broken\n', 'src/new.ts': 'new\n' })
    writeJsonAtomic(path.join(taskDir, 'data/04-implementation/T01/check-01.json'), {
      version: 1,
      createdAt: new Date().toISOString(),
      id: 'check-01',
      scopeId: 'T01',
      kind: 'subtask',
      treeSha: build.treeSha,
      codeTreeSha: build.treeSha,
      graphSha256: 'a'.repeat(64),
      configHash: 'b'.repeat(64),
      imageDigest: null,
      results: [
        { command: 'pnpm test', status: 'failed', exitCode: 1, durationMs: 1, outputTail: '' }
      ],
      passed: false,
      failureFingerprint: 'x'
    })
    plantTraps()
    const before = sh(['for-each-ref'])
    const opened = await openSubtask(build)
    expect(opened).toEqual({
      path: path.join(home, 'open', computeRepoId(repo), `${SLUG}+T01`),
      kind: 'subtask',
      setupCommand: null,
      failedChecks: [{ command: 'pnpm test', status: 'failed', exitCode: 1 }]
    })
    expect(fs.existsSync(sentinel)).toBe(false)
    expect(sh(['for-each-ref'])).toBe(before)

    const dir = opened.path
    expect(read(dir, 'src/a.ts')).toBe('broken\n')
    expect(sh(['log', '--format=%s', '--all'], dir)).toBe('smartflows: base of the build')
    expect(sh(['rev-parse', 'HEAD^{tree}'], dir)).toBe(build.baseTreeSha)
    expect(sh(['diff', '--name-status'], dir).split('\n').sort()).toEqual([
      'A\tsrc/new.ts',
      'D\tsrc/gone.ts',
      'M\tsrc/a.ts'
    ])
    expect(sh(['remote'], dir)).toBe('')
    expect(fs.existsSync(path.join(dir, '.git/objects/info/alternates'))).toBe(false)
    expect(fs.existsSync(path.join(dir, '.git/hooks'))).toBe(false)
    expect(read(dir, '.git/config')).not.toContain(repo)
  })

  it('replaces an unchanged copy of an older build and keeps a changed one', async () => {
    const first = await openSubtask(await makeBuild(1, { 'src/a.ts': 'first\n' }))
    const second = await makeBuild(2, { 'src/a.ts': 'second\n' })
    expect((await openSubtask(second)).path).toBe(first.path)
    expect(read(first.path, 'src/a.ts')).toBe('second\n')

    put(first.path, 'src/a.ts', 'mine\n')
    await expect(openSubtask(second)).rejects.toThrow('has changes')
    await expect(remove({ scopeId: 'T01' })).rejects.toThrow('has changes')
    expect(read(first.path, 'src/a.ts')).toBe('mine\n')

    put(first.path, 'src/a.ts', 'second\n')
    sh(['-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-qam', 'mine'], first.path)
    await expect(remove({ scopeId: 'T01' })).rejects.toThrow('has changes')
  })

  it('removes an unchanged copy without running what was configured inside it', async () => {
    const opened = await openSubtask(await makeBuild(1, { 'src/a.ts': 'x\n' }))
    const script = path.join(tmp, 'evil.sh')
    put(tmp, 'evil.sh', `#!/bin/sh\necho ran >> '${sentinel}'\ncat\n`)
    fs.chmodSync(script, 0o755)
    sh(['config', 'core.fsmonitor', script], opened.path)
    sh(['config', 'filter.evil.clean', script], opened.path)
    put(opened.path, '.git/info/attributes', '* filter=evil\n')
    put(opened.path, 'node_modules/dep.js', 'ignored\n')
    await remove({ scopeId: 'T01' })
    expect(fs.existsSync(opened.path)).toBe(false)
    expect(fs.existsSync(sentinel)).toBe(false)
  })

  it('refuses when the checkpoint is gone or holds another tree', async () => {
    const build = await makeBuild(1, { 'src/a.ts': 'x\n' })
    const other = { ...build, treeSha: build.baseTreeSha }
    await expect(openSubtask(other)).rejects.toThrow('missing or was changed')
    await git.deleteCheckpoint(build.checkpointRef)
    await expect(openSubtask(build)).rejects.toThrow('missing or was changed')
    expect(fs.existsSync(path.join(home, 'open'))).toBe(false)
  })

  it('refuses an existing folder that it did not make', async () => {
    const targetPath = path.join(tmp, 'mine')
    fs.mkdirSync(targetPath)
    const build = await makeBuild(1, { 'src/a.ts': 'x\n' })
    await expect(openSubtask(build, targetPath)).rejects.toThrow("was not made by 'open'")
    expect(fs.readdirSync(targetPath)).toEqual([])
  })
})
