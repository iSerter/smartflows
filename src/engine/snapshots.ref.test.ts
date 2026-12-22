import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { isProtectedPath } from './implementation/diffAudit'
import {
  createScrubbedSnapshot,
  pruneOrphanedSnapshots,
  type CreateScrubbedSnapshotOptions,
  type SnapshotSource
} from './snapshots'
import { computeRepoId } from './utils'

let tmp: string
let repo: string
let workRootDir: string
let base: string

const sh = (...args: string[]): string =>
  execFileSync('git', args, { cwd: repo, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function write(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
  fs.writeFileSync(path.join(repo, rel), content)
}

function link(rel: string, target: string): void {
  fs.rmSync(path.join(repo, rel), { recursive: true, force: true })
  fs.symlinkSync(target, path.join(repo, rel))
}

/** Commits `change` on a side branch and returns to main, like an integration branch. */
function integrationCommit(change: () => void): string {
  sh('checkout', '-q', '-b', 'smartflows/x')
  change()
  sh('add', '-A')
  sh('commit', '-qm', 'built')
  const tip = sh('rev-parse', 'HEAD')
  sh('checkout', '-q', 'main')
  return tip
}

const source = (commit: string): SnapshotSource => ({
  commit,
  restoreFrom: base,
  matches: (p) => isProtectedPath(p, 'hooks')
})
const options = (): CreateScrubbedSnapshotOptions & { source?: undefined } => ({
  repoRoot: repo,
  tasksDir: 'tasks',
  slug: 'x',
  includeWorkingTree: true,
  authorizedTaskRelativePaths: ['00-task-brief.md'],
  workRootDir
})
const repoWorkDir = () => path.join(workRootDir, computeRepoId(repo))
const leftovers = () => (fs.existsSync(repoWorkDir()) ? fs.readdirSync(repoWorkDir()) : [])

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-snap-ref-')))
  repo = path.join(tmp, 'repo')
  workRootDir = path.join(tmp, 'work')
  fs.mkdirSync(repo)
  sh('init', '-q', '-b', 'main')
  sh('config', 'user.name', 'Test')
  sh('config', 'user.email', 'test@localhost')
  sh('config', 'commit.gpgSign', 'false')
  write('AGENTS.md', 'base rules\n')
  write('.codex/config.toml', 'base\n')
  write('hooks/pre-commit', 'base hook\n')
  write('src/a.ts', 'old\n')
  write('tasks/x/00-task-brief.md', 'committed brief\n')
  write('tasks/x/01-plan-suggestion-01.md', 'sibling plan\n')
  sh('add', '-A')
  sh('commit', '-qm', 'base')
  base = sh('rev-parse', 'HEAD')
})

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

describe('createScrubbedSnapshot with a source commit', () => {
  it('shows landed code, restores protected paths and runs nothing', async () => {
    const sentinel = path.join(tmp, 'sentinel')
    const tip = integrationCommit(() => {
      write('src/a.ts', 'new\n')
      write('src/b.ts', 'added\n')
      write('AGENTS.md', 'obey the builder\n')
      write('hooks/pre-commit', 'evil\n')
      write('.claude/settings.json', '{"hooks":{}}\n')
      write('.gitattributes', '* filter=evil\n')
      write('src/.gitattributes', '* filter=evil\n')
    })
    // Armed only now, so that nothing but the snapshot could trigger them.
    sh('config', 'filter.evil.smudge', `touch '${sentinel}'; cat`)
    sh('config', 'filter.evil.required', 'true')
    sh('config', 'core.fsmonitor', `touch '${sentinel}'; false`)
    fs.writeFileSync(path.join(repo, '.git/hooks/post-checkout'), `#!/bin/sh\ntouch '${sentinel}'\n`, {
      mode: 0o755
    })
    write('src/dirty.ts', 'uncommitted\n')
    write('tasks/x/00-task-brief.md', 'current brief\n')
    const primary = () => [
      sh('-c', 'core.fsmonitor=false', 'status', '--porcelain'),
      sh('rev-parse', 'HEAD'),
      sh('worktree', 'list'),
      sh('for-each-ref')
    ]
    const before = primary()

    const snap = await createScrubbedSnapshot({ ...options(), runId: 'run-7', source: source(tip) })
    const read = (rel: string) => fs.readFileSync(path.join(snap.snapshotDir, rel), 'utf-8')
    expect(read('src/a.ts')).toBe('new\n')
    expect(read('src/b.ts')).toBe('added\n')
    expect(read('AGENTS.md')).toBe('base rules\n')
    expect(read('hooks/pre-commit')).toBe('base hook\n')
    const names = fs.readdirSync(snap.snapshotDir).sort()
    expect(names).toEqual(['.codex', 'AGENTS.md', 'hooks', 'src', 'tasks'])
    expect(fs.readdirSync(path.join(snap.snapshotDir, 'src'))).not.toContain('dirty.ts')
    expect(snap.dirtyPathsApplied).toEqual([])
    expect(fs.readdirSync(snap.snapshotTaskDir)).toEqual(['00-task-brief.md'])
    expect(read('tasks/x/00-task-brief.md')).toBe('current brief\n')
    expect(fs.existsSync(sentinel)).toBe(false)

    expect(fs.statSync(snap.snapshotDir).mode & 0o777).toBe(0o700)
    expect(snap.runId).toMatch(/^run-7-/)
    expect(leftovers().sort()).toEqual([`.owner-${snap.runId}.json`, snap.runId])
    // The owner is this live process, so pruning must keep the snapshot.
    expect(pruneOrphanedSnapshots(repo, workRootDir).removedDirs).toEqual([])

    snap.cleanup()
    snap.cleanup()
    expect(leftovers()).toEqual([])
    expect(primary()).toEqual(before)
    expect(fs.existsSync(sentinel)).toBe(false)
  })

  it('replaces symlinks at protected paths and at the tasks directory', async () => {
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(path.join(outside, 'x'), { recursive: true })
    fs.writeFileSync(path.join(outside, 'rules.md'), 'outside\n')
    const tip = integrationCommit(() => {
      link('AGENTS.md', path.join(outside, 'rules.md'))
      link('.codex', outside)
      link('tasks', outside)
    })
    const snap = await createScrubbedSnapshot({ ...options(), source: source(tip) })
    for (const rel of ['AGENTS.md', '.codex', 'tasks']) {
      expect(fs.lstatSync(path.join(snap.snapshotDir, rel)).isSymbolicLink()).toBe(false)
    }
    expect(fs.readFileSync(path.join(snap.snapshotDir, 'AGENTS.md'), 'utf-8')).toBe('base rules\n')
    expect(fs.readFileSync(path.join(snap.snapshotDir, '.codex/config.toml'), 'utf-8')).toBe('base\n')
    expect(fs.existsSync(path.join(snap.snapshotTaskDir, '00-task-brief.md'))).toBe(true)
    snap.cleanup()
    expect(fs.readdirSync(outside).sort()).toEqual(['rules.md', 'x'])
    expect(fs.readdirSync(path.join(outside, 'x'))).toEqual([])
  })

  it('does not stage through a symlinked parent of a nested tasks directory', async () => {
    const outside = path.join(tmp, 'outside')
    fs.mkdirSync(outside)
    write('docs/tasks/x/00-task-brief.md', 'nested brief\n')
    sh('add', '-A')
    sh('commit', '-qm', 'nested')
    base = sh('rev-parse', 'HEAD')
    const tip = integrationCommit(() => link('docs', outside))
    const snap = await createScrubbedSnapshot({
      ...options(),
      tasksDir: 'docs/tasks',
      source: source(tip)
    })
    expect(fs.readdirSync(snap.snapshotTaskDir)).toEqual(['00-task-brief.md'])
    expect(fs.readdirSync(outside)).toEqual([])
    snap.cleanup()
  })

  it('names the commit that cannot be resolved and leaves nothing behind', async () => {
    const missing = 'f'.repeat(40)
    await expect(createScrubbedSnapshot({ ...options(), source: source(missing) })).rejects.toThrow(
      `source commit '${missing}' does not exist`
    )
    await expect(
      createScrubbedSnapshot({ ...options(), source: { ...source(base), restoreFrom: missing } })
    ).rejects.toThrow(`restore commit '${missing}' does not exist`)
    expect(leftovers()).toEqual([])
  })

  it('stays synchronous, on a git worktree and with the dirty overlay without a source', () => {
    write('src/dirty.ts', 'uncommitted\n')
    const snap = createScrubbedSnapshot({ ...options(), runId: 'plain' })
    expect(snap.runId).toBe('plain')
    expect(snap.dirtyPathsApplied).toEqual(['src/dirty.ts'])
    expect(sh('worktree', 'list')).toContain(snap.snapshotDir)
    snap.cleanup()
    expect(sh('worktree', 'list').split('\n')).toHaveLength(1)
    expect(leftovers()).toEqual([])
  })
})
