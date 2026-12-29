import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { GitAsyncRunner } from '../taskWorktrees'

/**
 * The only host-side git path that may touch builder-authored content.
 *
 * Every call runs with an explicit git directory, a private index, no hooks, no
 * fsmonitor, no filter drivers and an empty attribute source, so nothing stored in
 * a built tree can start a process on the host.
 */

export const MINIMUM_GIT_VERSION = '2.41'
const DEFAULT_TIMEOUT_MS = 120_000
const DEFAULT_MAX_BYTES = 256 * 1024 * 1024

export class GitCommandError extends Error {
  constructor(
    readonly args: readonly string[],
    readonly exitCode: number | null,
    readonly stderr: string
  ) {
    super(`git ${args[0] ?? ''} failed (${exitCode ?? 'killed'}): ${stderr.trim().slice(0, 2000)}`)
    this.name = 'GitCommandError'
  }
}

/** `commit.gpgSign` is on but no signature could be made. Never falls back to unsigned. */
export class GitSigningError extends Error {
  constructor(readonly stderr: string) {
    super(`git could not sign the commit: ${stderr.trim().slice(0, 1000)}`)
    this.name = 'GitSigningError'
  }
}

export interface GitRunOptions {
  /** Defaults to an empty directory, so relative paths can never reach builder files. */
  cwd?: string
  workTree?: string
  /** Defaults to a fresh index that is deleted after the call. */
  indexFile?: string
  /** Overrides the common git directory, for a linked worktree's own directory. */
  gitDir?: string
  input?: string | Buffer
  env?: Record<string, string>
  signal?: AbortSignal
  timeoutMs?: number
  /** Stops reading (and git) at this size when `truncate` is set; otherwise an error. */
  maxBytes?: number
  truncate?: boolean
  /** Exit codes that are results rather than errors. */
  okCodes?: readonly number[]
}

export interface GitRunResult {
  stdout: Buffer
  stderr: string
  exitCode: number
  truncated: boolean
}

export interface TreeEntry {
  mode: string
  type: 'blob' | 'tree' | 'commit'
  sha: string
}

export type MergeTreeResult =
  | { ok: true; treeSha: string }
  | { ok: false; conflictedPaths: string[] }

export type UpdateRefResult = { ok: true } | { ok: false; currentSha: string | null }

export interface SmartFlowsTrailers {
  /** Subtask ID, or `W<N>` for an integration fix. */
  scopeId: string
  buildId: string
  subtaskSpecSha256: string | null
}

export interface TrailerCommit extends SmartFlowsTrailers {
  commitSha: string
  parentSha: string | null
  treeSha: string
}

let scratchRoot: string | null = null

/** Per-process private directory holding an always-empty folder and short-lived indexes. */
function scratch(): { root: string; empty: string } {
  if (!scratchRoot || !fs.existsSync(scratchRoot)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-git-'))
    fs.mkdirSync(path.join(root, 'empty'), { mode: 0o500 })
    process.once('exit', () => fs.rmSync(root, { recursive: true, force: true }))
    scratchRoot = root
  }
  return { root: scratchRoot, empty: path.join(scratchRoot, 'empty') }
}

/** Host environment without any inherited `GIT_*` setting. */
export function sanitizedGitEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.toUpperCase().startsWith('GIT_')) env[k] = v
  }
  return {
    ...env,
    LC_ALL: 'C',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    ...extra
  }
}

function spawnGit(args: string[], opts: GitRunOptions & { cwd: string }): Promise<GitRunResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd: opts.cwd,
      env: sanitizedGitEnv(opts.env),
      stdio: ['pipe', 'pipe', 'pipe'],
      signal: opts.signal,
      timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS
    })
    const out: Buffer[] = []
    let size = 0
    let stderr = ''
    let truncated = false
    child.stdout.on('data', (chunk: Buffer) => {
      if (truncated) return
      const room = maxBytes - size
      if (chunk.length > room) {
        truncated = true
        out.push(chunk.subarray(0, room))
        child.kill('SIGKILL')
        return
      }
      size += chunk.length
      out.push(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 64 * 1024) stderr += chunk.toString('utf-8')
    })
    child.on('error', reject)
    // git may exit before reading all input; its exit code tells the real story.
    child.stdin.on('error', () => undefined)
    child.on('close', (code) => {
      if (truncated && opts.truncate) {
        resolve({ stdout: Buffer.concat(out), stderr, exitCode: 0, truncated: true })
      } else if (truncated) {
        reject(new GitCommandError(args, null, `output exceeded ${maxBytes} bytes`))
      } else if (code !== null && (code === 0 || opts.okCodes?.includes(code))) {
        resolve({ stdout: Buffer.concat(out), stderr, exitCode: code, truncated: false })
      } else {
        reject(new GitCommandError(args, code, stderr))
      }
    })
    child.stdin.end(opts.input ?? '')
  })
}

export function splitNul(buf: Buffer): string[] {
  return buf.toString('utf-8').split('\0').filter((s) => s !== '')
}

const TRAILER_LINE = /^\s*SmartFlows-(?:Subtask|Build|Spec)\s*:.*$/gim

/** Built into git itself, so they need not exist in the object store. */
const EMPTY_TREES = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
}

export class HardenedGit {
  private filterOverrides: string[] = []
  private emptyTree = ''

  private constructor(
    readonly repoRoot: string,
    /** Common git directory, shared by all linked worktrees. */
    readonly gitDir: string,
    readonly objectFormat: 'sha1' | 'sha256'
  ) {}

  static async open(repoRoot: string): Promise<HardenedGit> {
    const { stdout: probe } = await spawnGit(
      ['rev-parse', '--path-format=absolute', '--git-common-dir', '--show-object-format'],
      { cwd: repoRoot }
    )
    // Split from the end, because a path may contain a line break.
    const [, gitDir, format] = /^([\s\S]*)\n(\w+)\n$/.exec(probe.toString('utf-8')) ?? []
    if (!gitDir || (format !== 'sha1' && format !== 'sha256')) {
      throw new Error(`Cannot read the git repository at ${repoRoot}`)
    }
    const git = new HardenedGit(repoRoot, gitDir, format)
    git.emptyTree = EMPTY_TREES[format]
    // `info/attributes` can still name a configured filter, so switch each one off.
    const { stdout } = await git.run(
      ['config', '-z', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|smudge|process)$'],
      { okCodes: [1] }
    )
    const drivers = new Set(splitNul(stdout).map((k) => k.replace(/\.[^.]+$/, '')))
    for (const driver of drivers) {
      for (const [key, value] of [
        ['clean', ''],
        ['smudge', ''],
        ['process', ''],
        ['required', 'false']
      ]) {
        git.filterOverrides.push('-c', `${driver}.${key}=${value}`)
      }
    }
    return git
  }

  get emptyTreeSha(): string {
    return this.emptyTree
  }

  async run(args: string[], opts: GitRunOptions = {}): Promise<GitRunResult> {
    const { root, empty } = scratch()
    const ownIndex = opts.indexFile ? null : path.join(root, `index-${randomUUID()}`)
    const full = [...this.hardeningArgs(opts), ...args]
    try {
      return await spawnGit(full, {
        ...opts,
        cwd: opts.cwd ?? opts.workTree ?? empty,
        env: { ...opts.env, GIT_INDEX_FILE: opts.indexFile ?? ownIndex! }
      })
    } catch (err) {
      // Report the caller's arguments, not the hardening prefix.
      if (err instanceof GitCommandError) throw new GitCommandError(args, err.exitCode, err.stderr)
      throw err
    } finally {
      if (ownIndex) fs.rmSync(ownIndex, { force: true })
    }
  }

  /** Global options that must precede every git command touching built content. */
  private hardeningArgs(opts: Pick<GitRunOptions, 'gitDir' | 'workTree'>): string[] {
    const { empty } = scratch()
    const settings: Record<string, string> = {
      'core.hooksPath': empty,
      'core.fsmonitor': 'false',
      'core.untrackedCache': 'false',
      'core.splitIndex': 'false',
      'core.sparseCheckout': 'false',
      'core.attributesFile': os.devNull,
      // Bytes must survive a round trip between tree and directory unchanged.
      'core.autocrlf': 'false',
      'core.eol': 'lf',
      'core.symlinks': 'true',
      'submodule.recurse': 'false',
      'gc.auto': '0',
      'maintenance.auto': 'false'
    }
    return [
      `--git-dir=${opts.gitDir ?? this.gitDir}`,
      ...(opts.workTree ? [`--work-tree=${opts.workTree}`] : []),
      ...(this.emptyTree ? [`--attr-source=${this.emptyTree}`] : []),
      '--literal-pathspecs',
      ...Object.entries(settings).flatMap(([k, v]) => ['-c', `${k}=${v}`]),
      ...this.filterOverrides
    ]
  }

  async text(args: string[], opts?: GitRunOptions): Promise<string> {
    return (await this.run(args, opts)).stdout.toString('utf-8')
  }

  /**
   * Command line that runs one hook from `hooksPath` on the host. The other protections
   * stay on and are inherited by git calls the hook makes itself.
   */
  hookCommand(params: {
    hooksPath: string
    hook: string
    args?: string[]
    stdinFile?: string
    gitDir: string
    indexFile: string
  }): { argv: string[]; env: Record<string, string> } {
    return {
      argv: [
        'git',
        ...this.hardeningArgs({ gitDir: params.gitDir }),
        // Hooks may use ordinary pathspecs such as `*.ts`.
        '--no-literal-pathspecs',
        '-c',
        `core.hooksPath=${params.hooksPath}`,
        'hook',
        'run',
        '--ignore-missing',
        ...(params.stdinFile ? [`--to-stdin=${params.stdinFile}`] : []),
        params.hook,
        ...(params.args ? ['--', ...params.args] : [])
      ],
      env: sanitizedGitEnv({ GIT_INDEX_FILE: params.indexFile, GIT_EDITOR: ':' })
    }
  }

  /** Adapter for code written against the injectable `GitAsyncRunner`. */
  asRunner(): GitAsyncRunner {
    return async (args, { cwd, signal }) => {
      const res = await this.run(args, { cwd, signal })
      return { stdout: res.stdout.toString('utf-8'), stderr: res.stderr }
    }
  }

  /** Runs several commands against one private index. */
  async withIndex<T>(fn: (indexFile: string) => Promise<T>): Promise<T> {
    const indexFile = path.join(scratch().root, `index-${randomUUID()}`)
    try {
      return await fn(indexFile)
    } finally {
      fs.rmSync(indexFile, { force: true })
      fs.rmSync(`${indexFile}.lock`, { force: true })
    }
  }

  // ── Refs and commits ─────────────────────────────────────────────────

  /** Resolves a full ref, SHA or `HEAD` to a commit, or null when it does not exist. */
  async resolveCommit(rev: string): Promise<string | null> {
    if (rev.startsWith('-')) throw new Error(`Invalid revision '${rev}'`)
    const res = await this.run(
      ['rev-parse', '--verify', '--quiet', '--end-of-options', `${rev}^{commit}`],
      { okCodes: [1, 128] }
    )
    return res.exitCode === 0 ? res.stdout.toString('utf-8').trim() : null
  }

  async treeOf(commitSha: string): Promise<string> {
    return (
      await this.text(['rev-parse', '--verify', '--end-of-options', `${commitSha}^{tree}`])
    ).trim()
  }

  /** Those of `shas` that are `tip` or an ancestor of it. Two processes for any number. */
  async filterAncestors(shas: string[], tip: string): Promise<Set<string>> {
    if (shas.length === 0) return new Set()
    const { stdout } = await this.run(['cat-file', '--batch-check=%(objecttype) %(objectname)'], {
      input: shas.map((sha) => `${sha}\n`).join('')
    })
    const existing = shas.filter((sha) => stdout.includes(`commit ${sha}\n`))
    if (existing.length === 0) return new Set()
    // Lists every commit that the tip does not contain, including the given ones.
    const missing = await this.text(['rev-list', '--stdin'], {
      input: [...existing, `^${tip}`].map((l) => `${l}\n`).join('')
    })
    const outside = new Set(missing.split('\n'))
    return new Set(existing.filter((sha) => !outside.has(sha)))
  }

  async isAncestor(ancestor: string, descendant: string): Promise<boolean> {
    const res = await this.run(['merge-base', '--is-ancestor', ancestor, descendant], {
      okCodes: [1, 128]
    })
    return res.exitCode === 0
  }

  /** Compare-and-swap. `oldSha: null` means the ref must not exist yet. */
  async updateRef(ref: string, newSha: string, oldSha: string | null): Promise<UpdateRefResult> {
    const zero = '0'.repeat(newSha.length)
    try {
      await this.run(['update-ref', '--no-deref', ref, newSha, oldSha ?? zero])
      return { ok: true }
    } catch (err) {
      const currentSha = await this.resolveCommit(ref)
      if (currentSha === oldSha) throw err
      return { ok: false, currentSha }
    }
  }

  async isValidBranchName(branch: string): Promise<boolean> {
    if (!branch || branch.startsWith('-')) return false
    const res = await this.run(['check-ref-format', `refs/heads/${branch}`], { okCodes: [1] })
    return res.exitCode === 0
  }

  /** Worktree directories (the primary checkout included) that have `branch` checked out. */
  async worktreesWithBranch(branch: string): Promise<string[]> {
    const found: string[] = []
    let dir = ''
    for (const line of splitNul((await this.run(['worktree', 'list', '--porcelain', '-z'])).stdout)) {
      if (line.startsWith('worktree ')) dir = line.slice('worktree '.length)
      else if (line === `branch refs/heads/${branch}`) found.push(dir)
    }
    return found
  }

  // ── Detached worktrees ───────────────────────────────────────────────

  /**
   * The git directory of the linked worktree at `dir`, or null when `dir` is not one of
   * this repository's. Both pointers must agree, because a `.git` file is easy to edit.
   */
  worktreeGitDir(dir: string): string | null {
    try {
      const pointer = path.join(dir, '.git')
      if (!fs.lstatSync(pointer).isFile()) return null
      const target = /^gitdir: (.+)$/m.exec(fs.readFileSync(pointer, 'utf-8'))?.[1]
      if (!target) return null
      const gitDir = fs.realpathSync(path.resolve(dir, target))
      if (path.dirname(gitDir) !== path.join(fs.realpathSync(this.gitDir), 'worktrees')) return null
      const back = fs.readFileSync(path.join(gitDir, 'gitdir'), 'utf-8').replace(/\n$/, '')
      return fs.realpathSync(path.resolve(gitDir, back)) === fs.realpathSync(pointer) ? gitDir : null
    } catch {
      return null
    }
  }

  private worktreeOptions(dir: string): { gitDir: string; workTree: string; indexFile: string } {
    const gitDir = this.worktreeGitDir(dir)
    if (!gitDir) throw new Error(`${dir} is not a worktree of this repository`)
    return { gitDir, workTree: dir, indexFile: path.join(gitDir, 'index') }
  }

  /**
   * Creates a detached worktree at the missing path `dir`. git itself checks nothing
   * out, so no `post-checkout` hook can run and the files go through the hardened path.
   */
  async addDetachedWorktree(dir: string, commitSha: string): Promise<void> {
    await this.run(['worktree', 'add', '--quiet', '--detach', '--no-checkout', '--', dir, commitSha])
    const opts = this.worktreeOptions(dir)
    await this.run(['read-tree', commitSha], opts)
    await this.run(['checkout-index', '--all', '--force'], opts)
    await this.run(['update-index', '-q', '--refresh'], { ...opts, okCodes: [1] })
  }

  /** Moves a clean detached worktree from one commit to another. */
  async moveDetachedWorktree(dir: string, fromSha: string, toSha: string): Promise<void> {
    const opts = this.worktreeOptions(dir)
    await this.run(['read-tree', '-m', '-u', await this.treeOf(fromSha), await this.treeOf(toSha)], opts)
    await this.run(['update-index', '-q', '--refresh'], { ...opts, okCodes: [1] })
    await this.run(['update-ref', '--no-deref', 'HEAD', toSha, fromSha], opts)
  }

  /** The commit of a worktree with a detached HEAD, or null when it is on a branch. */
  async detachedHead(dir: string): Promise<string | null> {
    const opts = this.worktreeOptions(dir)
    const branch = await this.run(['symbolic-ref', '--quiet', 'HEAD'], { ...opts, okCodes: [1] })
    if (branch.exitCode === 0) return null
    return (await this.text(['rev-parse', '--verify', 'HEAD^{commit}'], opts)).trim()
  }

  /** Staged, unstaged or untracked changes. Never starts git inside a nested repository. */
  async worktreeHasChanges(dir: string): Promise<boolean> {
    const opts = this.worktreeOptions(dir)
    await this.run(['update-index', '-q', '--refresh'], { ...opts, okCodes: [1] })
    for (const args of [
      ['diff-index', '-z', '--cached', '--name-only', 'HEAD'],
      ['diff-files', '-z', '--name-only', '--ignore-submodules=all'],
      ['ls-files', '-z', '--others', '--exclude-standard']
    ]) {
      if ((await this.run(args, opts)).stdout.length > 0) return true
    }
    const staged = splitNul((await this.run(['ls-files', '-z', '--stage'], opts)).stdout)
    const gitlinks = staged
      .filter((line) => line.startsWith('160000 '))
      .map((line) => line.slice(line.indexOf('\t') + 1))
    return !areEmptyDirectories(dir, gitlinks)
  }

  /**
   * Removes a worktree without `--force`. Also forgets one whose directory is gone.
   * git checks for changes itself, which needs the worktree's own index.
   */
  async removeWorktree(dir: string): Promise<void> {
    const gitDir = this.worktreeGitDir(dir)
    await this.run(['worktree', 'remove', '--', dir], {
      ...(gitDir ? { indexFile: path.join(gitDir, 'index') } : {})
    })
  }

  // ── Standalone copies ────────────────────────────────────────────────

  /** A new repository without templates, hooks or any link to another one. */
  static async initStandalone(dir: string, objectFormat: 'sha1' | 'sha256'): Promise<HardenedGit> {
    const { empty } = scratch()
    await spawnGit(
      [
        '-c', `core.hooksPath=${empty}`,
        'init', '--quiet', '--template=', `--object-format=${objectFormat}`,
        '--initial-branch=main', '--', dir
      ],
      { cwd: empty }
    )
    const git = await HardenedGit.open(dir)
    // Keeps the files equal to the objects for the user's own git commands as well.
    await git.run(['config', 'core.autocrlf', 'false'])
    await git.run(['config', 'core.eol', 'lf'])
    return git
  }

  /** Copies the objects of one tree, without history, from another repository. */
  async importTree(from: HardenedGit, treeSha: string): Promise<void> {
    const pack = path.join(scratch().root, `pack-${randomUUID()}`)
    try {
      await from.writeTreePack(treeSha, pack)
      await this.run(['unpack-objects', '-q'], { input: fs.readFileSync(pack) })
    } finally {
      fs.rmSync(pack, { force: true })
    }
  }

  /**
   * Makes `baseTreeSha` the first commit and `treeSha` the uncommitted content of the
   * empty standalone repository at `repoRoot`. New files are marked with intent-to-add,
   * so that `git diff` shows them.
   */
  async checkoutAsEdits(baseTreeSha: string, treeSha: string): Promise<string> {
    const identity = { NAME: 'SmartFlows', EMAIL: 'smartflows@localhost' }
    const commit = (
      await this.text(['commit-tree', baseTreeSha, '-m', 'smartflows: base of the build'], {
        env: {
          GIT_AUTHOR_NAME: identity.NAME,
          GIT_AUTHOR_EMAIL: identity.EMAIL,
          GIT_COMMITTER_NAME: identity.NAME,
          GIT_COMMITTER_EMAIL: identity.EMAIL
        }
      })
    ).trim()
    await this.run(['update-ref', 'HEAD', commit])
    // Keeps the build's objects through a `git gc`, so that changes can still be detected.
    await this.run(['update-ref', STANDALONE_RESULT_REF, treeSha])

    const opts = { workTree: this.repoRoot, indexFile: path.join(this.gitDir, 'index') }
    await this.withIndex(async (indexFile) => {
      await this.run(['read-tree', treeSha], { indexFile })
      await this.run(['checkout-index', '--all', '--force'], { indexFile, workTree: this.repoRoot })
    })
    await this.run(['read-tree', baseTreeSha], opts)
    await this.run(['update-index', '-q', '--refresh'], { ...opts, okCodes: [1] })

    const base = await this.listTree(baseTreeSha)
    const added = [...(await this.listTree(treeSha))]
      .filter(([p, entry]) => entry.type === 'blob' && !base.has(p))
      .map(([p]) => p)
    if (added.length > 0) {
      await this.run(
        ['add', '--intent-to-add', '--force', '--pathspec-from-file=-', '--pathspec-file-nul'],
        { ...opts, input: `${added.join('\0')}\0` }
      )
    }
    return commit
  }

  /** All refs of a repository, sorted by name. */
  async listRefs(): Promise<string[]> {
    return (await this.text(['for-each-ref', '--format=%(refname)'])).split('\n').filter(Boolean)
  }

  // ── Trees and diffs ──────────────────────────────────────────────────

  async listTree(treeSha: string): Promise<Map<string, TreeEntry>> {
    const entries = new Map<string, TreeEntry>()
    for (const line of splitNul((await this.run(['ls-tree', '-r', '-z', '--full-tree', treeSha])).stdout)) {
      const tab = line.indexOf('\t')
      const [mode, type, sha] = line.slice(0, tab).split(' ')
      entries.set(line.slice(tab + 1), { mode: mode!, type: type as TreeEntry['type'], sha: sha! })
    }
    return entries
  }

  async readBlob(blobSha: string, maxBytes = 16 * 1024 * 1024): Promise<Buffer> {
    return (await this.run(['cat-file', 'blob', blobSha], { maxBytes })).stdout
  }

  /** The tree with `tasksDir` removed, so artifact commits do not invalidate gates. */
  async computeCodeTreeSha(treeSha: string, tasksDir: string): Promise<string> {
    const prefix = `${tasksDir.replace(/^\.\//, '').replace(/\/+$/, '')}/`
    return this.editTree(treeSha, (paths) =>
      [...paths.keys()].filter((p) => p.startsWith(prefix)).map((p) => [p, null])
    )
  }

  /**
   * Applies path edits to a tree without a working directory. `null` deletes a path.
   */
  async editTree(
    treeSha: string,
    edits: (entries: Map<string, TreeEntry>) => Array<[string, TreeEntry | null]>
  ): Promise<string> {
    const list = edits(await this.listTree(treeSha))
    if (list.length === 0) return treeSha
    return this.withIndex(async (indexFile) => {
      await this.run(['read-tree', treeSha], { indexFile })
      const zero = '0'.repeat(treeSha.length)
      // Deletions first, so a file can replace a directory of the same name.
      const lines = [...list]
        .sort((a, b) => Number(a[1] !== null) - Number(b[1] !== null))
        .map(([p, e]) => (e ? `${e.mode} ${e.sha}\t${p}\0` : `0 ${zero}\t${p}\0`))
      await this.run(['update-index', '-z', '--index-info'], { indexFile, input: lines.join('') })
      return (await this.text(['write-tree'], { indexFile })).trim()
    })
  }

  /**
   * Replaces every matching path with its version in `fromTree`, deleting those that
   * do not exist there. Used to undo builder changes to protected agent config.
   */
  async restorePaths(
    treeSha: string,
    fromTree: string,
    matches: (filePath: string) => boolean
  ): Promise<string> {
    const from = await this.listTree(fromTree)
    return this.editTree(treeSha, (current) => {
      const edits: Array<[string, TreeEntry | null]> = []
      const wanted = [...from].filter(([p]) => matches(p))
      for (const p of current.keys()) {
        // A file squatting on a parent directory of a restored path must go too.
        const blocks = wanted.some(([w]) => w.startsWith(`${p}/`) || p.startsWith(`${w}/`))
        if ((matches(p) && !from.has(p)) || blocks) edits.push([p, null])
      }
      for (const [p, entry] of wanted) {
        const now = current.get(p)
        if (now?.sha !== entry.sha || now.mode !== entry.mode) edits.push([p, entry])
      }
      return edits
    })
  }

  async rawDiff(fromTree: string, toTree: string): Promise<Buffer> {
    return (
      await this.run([
        'diff-tree', '-r', '--raw', '-z', '--no-renames', '--no-abbrev',
        '--no-ext-diff', '--no-textconv', fromTree, toTree
      ])
    ).stdout
  }

  async patchText(
    fromTree: string,
    toTree: string,
    maxBytes: number
  ): Promise<{ text: string; truncated: boolean }> {
    const res = await this.run(
      ['diff-tree', '-r', '-p', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color', fromTree, toTree],
      { maxBytes, truncate: true }
    )
    // Drop a partial multi-byte character left by the cut.
    const text = res.stdout.toString('utf-8')
    return { text: res.truncated ? text.replace(/\uFFFD+$/, '') : text, truncated: res.truncated }
  }

  /** Null when the trees are equal, because an empty patch has no ID. */
  async stablePatchId(fromTree: string, toTree: string): Promise<string | null> {
    const patch = await this.run([
      'diff-tree', '-r', '-p', '--no-renames', '--full-index', '--binary',
      '--no-ext-diff', '--no-textconv', '--no-color', fromTree, toTree
    ])
    if (patch.stdout.length === 0) return null
    const out = await this.text(['patch-id', '--stable'], { input: patch.stdout })
    return out.split(' ')[0] || null
  }

  /** Three-way merge of two commits without a working tree. Never auto-resolves. */
  async mergeTreeWrite(oursCommit: string, theirsCommit: string): Promise<MergeTreeResult> {
    const res = await this.run(
      ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', oursCommit, theirsCommit],
      { okCodes: [1] }
    )
    const [treeSha, ...conflicted] = splitNul(res.stdout)
    if (res.exitCode === 0) return { ok: true, treeSha: treeSha! }
    return { ok: false, conflictedPaths: [...new Set(conflicted)].sort() }
  }

  /** Every object of one tree, for the synthetic guest repository. Contains no history. */
  async writeTreePack(treeSha: string, outFile: string): Promise<void> {
    const ids = new Set([treeSha])
    for (const line of splitNul(
      (await this.run(['ls-tree', '-r', '-t', '-z', '--full-tree', treeSha])).stdout
    )) {
      const [, type, sha] = line.slice(0, line.indexOf('\t')).split(' ')
      if (type !== 'commit') ids.add(sha!)
    }
    const pack = await this.run(['pack-objects', '--stdout', '-q'], {
      input: `${[...ids].join('\n')}\n`,
      maxBytes: 2 * 1024 * 1024 * 1024 - 1
    })
    fs.writeFileSync(outFile, pack.stdout, { mode: 0o600 })
  }

  // ── Landing commits and checkpoints ──────────────────────────────────

  /**
   * Creates (does not land) a commit under the user's own identity and signing policy.
   */
  async commitTree(params: {
    treeSha: string
    parentSha: string
    message: string
    trailers?: SmartFlowsTrailers
  }): Promise<string> {
    // Agent-written text must not be able to forge recovery trailers.
    const body = params.message.replace(TRAILER_LINE, '').trim() || 'smartflows: update'
    const t = params.trailers
    const message = t
      ? `${body}\n\n${[
          // A scope ID: `W<N>` for a wave fix. `TRAILER_LINE` and `listTrailerCommits` use the same keys.
          `SmartFlows-Subtask: ${t.scopeId}`,
          `SmartFlows-Build: ${t.buildId}`,
          ...(t.subtaskSpecSha256 ? [`SmartFlows-Spec: ${t.subtaskSpecSha256}`] : [])
        ].join('\n')}\n`
      : `${body}\n`
    const sign =
      (
        await this.text(['config', '--type=bool', '--default', 'false', '--get', 'commit.gpgSign'])
      ).trim() === 'true'
    try {
      return (
        await this.text(
          ['commit-tree', params.treeSha, '-p', params.parentSha, ...(sign ? ['-S'] : []), '-F', '-'],
          { input: message }
        )
      ).trim()
    } catch (err) {
      if (sign && err instanceof GitCommandError) throw new GitSigningError(err.stderr)
      throw err
    }
  }

  /** First-parent commits in `base..tip` that carry SmartFlows trailers, oldest first. */
  async listTrailerCommits(baseSha: string, tipSha: string): Promise<TrailerCommit[]> {
    const trailer = (key: string) => `%(trailers:key=SmartFlows-${key},valueonly,separator=%x2C)`
    const format = ['%H', '%P', '%T', trailer('Subtask'), trailer('Build'), trailer('Spec')].join('%x1f')
    const out = await this.run([
      'log', '--first-parent', '--reverse', '-z', `--format=${format}`, `${baseSha}..${tipSha}`
    ])
    const commits: TrailerCommit[] = []
    for (const line of splitNul(out.stdout)) {
      const [commitSha, parents, treeSha, scopeId, buildId, spec] = line
        .split('\x1f')
        .map((s) => s.trim())
      if (!scopeId || !buildId || scopeId.includes(',') || buildId.includes(',')) continue
      commits.push({
        commitSha: commitSha!,
        parentSha: parents!.split(' ')[0] || null,
        treeSha: treeSha!,
        scopeId,
        buildId,
        subtaskSpecSha256: spec || null
      })
    }
    return commits
  }

  static checkpointRef(slug: string, scopeId: string, buildId: string): string {
    return `refs/smartflows/${slug}/${scopeId}/${buildId}`
  }

  /**
   * Keeps an attempt's objects alive through a private ref. It points at an unsigned
   * commit whose parent is the subtask base, which is also what landing merges.
   */
  async createCheckpoint(params: {
    ref: string
    treeSha: string
    baseCommitSha: string
  }): Promise<string> {
    if (!params.ref.startsWith('refs/smartflows/')) throw new Error(`Not a private ref: ${params.ref}`)
    const identity = { NAME: 'SmartFlows', EMAIL: 'smartflows@localhost' }
    const commit = (
      await this.text(
        ['commit-tree', params.treeSha, '-p', params.baseCommitSha, '-m', 'smartflows checkpoint'],
        {
          env: {
            GIT_AUTHOR_NAME: identity.NAME,
            GIT_AUTHOR_EMAIL: identity.EMAIL,
            GIT_COMMITTER_NAME: identity.NAME,
            GIT_COMMITTER_EMAIL: identity.EMAIL
          }
        }
      )
    ).trim()
    const res = await this.updateRef(params.ref, commit, null)
    if (!res.ok) throw new Error(`Checkpoint ${params.ref} already exists`)
    return commit
  }

  /** Checkpoint refs of a slug (optionally one scope), mapped to their commits. */
  async listCheckpoints(slug: string, scopeId?: string): Promise<Map<string, string>> {
    const prefix = `refs/smartflows/${slug}/${scopeId ? `${scopeId}/` : ''}`
    const out = await this.text(['for-each-ref', '--format=%(refname) %(objectname)', prefix])
    return new Map(
      out
        .split('\n')
        .filter(Boolean)
        .map((l) => l.split(' ') as [string, string])
    )
  }

  async deleteCheckpoint(ref: string): Promise<void> {
    if (!ref.startsWith('refs/smartflows/')) throw new Error(`Not a private ref: ${ref}`)
    await this.run(['update-ref', '--no-deref', '-d', ref])
  }
}

export const STANDALONE_RESULT_REF = 'refs/smartflows/result'

/**
 * True when every path below `root` is an empty directory. git does not look into the
 * directory of a gitlink, so files a person put there would otherwise go unnoticed.
 */
export function areEmptyDirectories(root: string, relPaths: string[]): boolean {
  return relPaths.every((rel) => {
    const abs = path.join(root, rel)
    const stat = fs.lstatSync(abs, { throwIfNoEntry: false })
    return Boolean(stat?.isDirectory()) && fs.readdirSync(abs).length === 0
  })
}

export interface GitVersionCheck {
  ok: boolean
  version: string | null
  minimum: string
}

export async function checkGitVersion(minimum = MINIMUM_GIT_VERSION): Promise<GitVersionCheck> {
  try {
    const out = (await spawnGit(['--version'], { cwd: scratch().empty })).stdout.toString('utf-8')
    const version = /(\d+)\.(\d+)(?:\.\d+)*/.exec(out)
    if (!version) return { ok: false, version: null, minimum }
    const [major, minor] = [Number(version[1]), Number(version[2])]
    const [minMajor = 0, minMinor = 0] = minimum.split('.').map(Number)
    return {
      ok: major > minMajor || (major === minMajor && minor >= minMinor),
      version: version[0],
      minimum
    }
  } catch {
    return { ok: false, version: null, minimum }
  }
}
