import fs from 'node:fs'
import path from 'node:path'
import type { EffectiveSmartFlowsConfig } from '../../schemas/config'
import { applyTaskGitignorePolicy, isRebaseOrMergeInProgress } from '../gitPolicy'
import { withTaskLock } from '../locks'
import type { GateFailure, GateOutcome, LandingLockToken } from './contracts'
import {
  GitCommandError,
  GitSigningError,
  splitNul,
  type GitRunOptions,
  type HardenedGit
} from './gitPlumbing'
import type { ImplementationHookRunner } from './hooks'
import { IntegrationWorktree, branchDiverged, type IntegrationTarget } from './integrationBranch'
import { loadImplementationRecords, redactAndBound } from './records'

const MAX_TIP_MOVES = 5
const GITLINK = '160000'

/**
 * True once the task branch may hold AI-built code. From then on, ordinary git commands
 * in its worktree could run that code. Also true for a landing whose record a crash lost.
 */
export async function hasLandedCode(params: {
  git: HardenedGit
  taskDir: string
  /** Full ref of the task branch. */
  ref: string
}): Promise<boolean> {
  const records = loadImplementationRecords(params.taskDir)
  if (records.landing.length > 0) return true
  if (records.corrupt.some((c) => c.kind === 'landing' || c.kind === 'run')) return true
  const run = records.run[0]
  const tipSha = run && (await params.git.resolveCommit(params.ref))
  if (!run || !tipSha) return false
  return (await params.git.listTrailerCommits(run.baseSha, tipSha)).length > 0
}

// ── Commit ─────────────────────────────────────────────────────────────

export interface CommitTaskArtifactsParams {
  git: HardenedGit
  /** Held by the caller for the whole call. This function never takes the landing lock. */
  token: LandingLockToken
  slug: string
  /** From `resolveIntegrationTarget`, in GitHub mode. */
  target: IntegrationTarget
  config: EffectiveSmartFlowsConfig
  message: string
  hooks: Pick<ImplementationHookRunner, 'runArtifactCommitHooks'>
  signal: AbortSignal
}

export type CommitTaskArtifactsResult =
  /** `commitSha` is the branch tip, also when there was nothing to commit. */
  | { ok: true; committed: boolean; commitSha: string }
  /** `operation` is set when an unfinished rebase or merge is the only problem. */
  | (GateFailure & { operation?: string })

/** Commits `<tasksDir>/<slug>/` of the task worktree, and nothing else, to its branch. */
export async function commitTaskArtifacts(
  params: CommitTaskArtifactsParams
): Promise<CommitTaskArtifactsResult> {
  const { git, token, slug, target, config, signal } = params
  const assertLock = (): void => {
    if (token.slug !== slug || !token.isHeld()) {
      throw new Error(`The landing lock of '${slug}' is not held`)
    }
  }
  assertLock()
  if (!target.worktreeDir) throw new Error(`Task '${slug}' has no worktree`)

  const worktree = await IntegrationWorktree.open(git, target.worktreeDir, config.tasksDir)
  const dir = worktree.dir
  const operation = isRebaseOrMergeInProgress(dir)
  if (operation) {
    const message = `A ${operation} is in progress in ${dir}. Finish or abort it first.`
    return { ...branchDiverged(message), operation }
  }
  const scope = path.posix.join(config.tasksDir, slug)
  const taskDir = path.join(dir, scope)
  const index = await openWorktreeIndex(git, dir, scope)
  if (index.checkedOutRef !== target.ref) {
    return branchDiverged(`${dir} does not have branch '${target.branch}' checked out.`)
  }

  let knownTip = target.tipSha ?? target.baseSha
  for (let attempt = 0; attempt < MAX_TIP_MOVES; attempt++) {
    signal.throwIfAborted()
    const tipSha = await git.resolveCommit(target.ref)
    if (!tipSha) return branchDiverged(`Branch '${target.branch}' was deleted.`)
    if (!(await git.isAncestor(knownTip, tipSha))) {
      return branchDiverged(`The history of branch '${target.branch}' was rewritten.`)
    }
    knownTip = tipSha
    const clean = await worktree.ensureClean(tipSha, target.baseSha)
    if (!clean.ok) return clean

    // Before the task lock, which would otherwise create directories behind a link.
    if (!isRealDirectory(dir, scope)) {
      return outOfScope(`${scope} is not an ordinary directory inside ${dir}.`)
    }
    const captured = await withTaskLock(taskDir, () => {
      applyTaskGitignorePolicy(taskDir, config)
      return captureScope({ git, dir, scope, tipSha, signal })
    })
    if (!captured.ok) return captured
    const tipTreeSha = await git.treeOf(tipSha)
    const problem = await scopeProblem(git, tipTreeSha, captured.treeSha, scope)
    if (problem) return outOfScope(problem)

    /** Leaves a clean status, except for files edited since the capture. */
    const refresh = (treeSha: string): Promise<void> =>
      withTaskLock(taskDir, async () => {
        await index.sync(captured.treeSha)
        if (treeSha === captured.treeSha) return
        try {
          await worktree.fastForward(captured.treeSha, treeSha)
        } catch (err) {
          if (!(err instanceof GitCommandError)) throw err
          // Someone edited a file the hook changed as well. Keep their edit, uncommitted.
          await index.sync(treeSha)
        }
      })

    if (captured.treeSha === tipTreeSha) {
      await refresh(tipTreeSha)
      return { ok: true, committed: false, commitSha: tipSha }
    }

    const hooked = await params.hooks.runArtifactCommitHooks({
      baseTreeSha: tipTreeSha,
      treeSha: captured.treeSha,
      message: params.message,
      signal
    })
    if (!hooked.ok) return hooked
    const { treeSha } = hooked
    if (treeSha !== captured.treeSha) {
      const hookProblem = await scopeProblem(git, tipTreeSha, treeSha, scope)
      if (hookProblem) {
        return failure('hook-blocked', `A commit hook changed more than the task files. ${hookProblem}`)
      }
      if (treeSha === tipTreeSha) {
        await refresh(treeSha)
        return { ok: true, committed: false, commitSha: tipSha }
      }
    }

    let commitSha: string
    try {
      commitSha = await git.commitTree({ treeSha, parentSha: tipSha, message: hooked.message })
    } catch (err) {
      if (!(err instanceof GitSigningError)) throw err
      return failure(
        'hook-blocked',
        `${err.message}\nSmartFlows never creates unsigned commits while commit.gpgSign is on. Unlock your signing key, then sync again.`
      )
    }
    signal.throwIfAborted()
    // The hooks may have taken minutes.
    assertLock()
    const updated = await git.updateRef(target.ref, commitSha, tipSha)
    if (!updated.ok) continue
    await refresh(treeSha)
    return { ok: true, committed: true, commitSha }
  }
  return branchDiverged(`Branch '${target.branch}' kept moving while its task files were committed.`)
}

function failure(reason: GateFailure['reason'], message: string): GateFailure {
  return { ok: false, reason, message, evidencePaths: [], repairable: false }
}

const outOfScope = (message: string): GateFailure => failure('scope-violation', message)

/** Whether every part of `rel` is a directory, so no link leads out of `root`. */
function isRealDirectory(root: string, rel: string): boolean {
  let current = root
  return path.posix.normalize(rel).split('/').every((part) => {
    current = path.join(current, part)
    return part !== '..' && fs.lstatSync(current, { throwIfNoEntry: false })?.isDirectory()
  })
}

/**
 * The tip's tree with `scope` replaced by its files on disk. Like `captureTree`, but limited
 * to one directory while still honouring the ignore rules above it.
 */
async function captureScope(params: {
  git: HardenedGit
  dir: string
  scope: string
  tipSha: string
  signal: AbortSignal
}): Promise<GateOutcome<{ treeSha: string }>> {
  const { git, dir, scope, signal } = params
  return git.withIndex(async (indexFile) => {
    const opts = { indexFile, workTree: dir, signal }
    const list = async (...flags: string[]): Promise<string[]> =>
      splitNul((await git.run(['ls-files', '-z', ...flags, '--', scope], opts)).stdout)

    // check-ignore takes plain paths, and fails when literal pathspecs are on.
    const ignored = await git.run(
      ['--no-literal-pathspecs', 'check-ignore', '-q', '--no-index', '--', scope],
      { ...opts, okCodes: [1] }
    )
    if (ignored.exitCode === 0) {
      return outOfScope(`A git ignore rule hides ${scope}, so its files cannot be committed.`)
    }

    await git.run(['read-tree', params.tipSha], { indexFile, signal })
    const tracked = await list()
    const isKept = (p: string): boolean => {
      if (isRuntimePath(p, scope) || !isRealDirectory(dir, path.posix.dirname(p))) return false
      const st = fs.lstatSync(path.join(dir, p), { throwIfNoEntry: false })
      return Boolean(st?.isFile() || st?.isSymbolicLink())
    }
    const gone = tracked.filter((p) => !isKept(p))
    if (gone.length > 0) {
      await git.run(['update-index', '-z', '--force-remove', '--stdin'], {
        ...opts,
        input: `${gone.join('\0')}\0`
      })
    }

    const added = await list('--others', '--exclude-standard')
    // git lists another repository as one directory instead of its files.
    const nested = added.find((p) => p.endsWith('/'))
    if (nested) return outOfScope(`${nested} is a git repository of its own. Move it elsewhere.`)
    const paths = [...tracked.filter(isKept), ...added]
    if (paths.length > 0) {
      await git.run(['update-index', '-z', '--add', '--remove', '--replace', '--stdin'], {
        ...opts,
        input: `${paths.join('\0')}\0`
      })
    }
    return { ok: true, treeSha: (await git.text(['write-tree'], { indexFile, signal })).trim() }
  })
}

const isRuntimePath = (p: string, scope: string): boolean =>
  p === `${scope}/.smartflows` || p.startsWith(`${scope}/.smartflows/`)

/** Explains why the change between two trees is not a pure artifact change. */
async function scopeProblem(
  git: HardenedGit,
  fromTree: string,
  toTree: string,
  scope: string
): Promise<string | null> {
  const fields = splitNul(await git.rawDiff(fromTree, toTree))
  for (let i = 0; i < fields.length; i += 2) {
    const [, mode, , , status] = fields[i]!.split(' ')
    const file = fields[i + 1]!
    if (!file.startsWith(`${scope}/`)) return `${file} is outside ${scope}/.`
    if (mode === GITLINK) return `${file} is a submodule.`
    if (status !== 'D' && isRuntimePath(file, scope)) return `${file} is a runtime file.`
  }
  return null
}

/** The worktree's own index. Only entries below `scope` are changed, so other staging survives. */
async function openWorktreeIndex(git: HardenedGit, dir: string, scope: string) {
  // `IntegrationWorktree.open` has verified this pointer.
  const pointer = fs.readFileSync(path.join(dir, '.git'), 'utf-8')
  const gitDir = path.resolve(dir, /^gitdir: (.+)$/m.exec(pointer)![1]!)
  const opts: GitRunOptions = { gitDir, workTree: dir, indexFile: path.join(gitDir, 'index') }
  const head = await git.run(['symbolic-ref', '-q', 'HEAD'], { gitDir, okCodes: [1] })
  return {
    /** Empty for a detached `HEAD`. */
    checkedOutRef: head.stdout.toString('utf-8').trim(),
    async sync(treeSha: string): Promise<void> {
      const inScope = (p: string): boolean => p.startsWith(`${scope}/`)
      const wanted = [...(await git.listTree(treeSha))].filter(([p]) => inScope(p))
      const names = new Set(wanted.map(([p]) => p))
      const current = splitNul((await git.run(['ls-files', '-z', '--', scope], opts)).stdout)
      const zero = '0'.repeat(treeSha.length)
      // Deletions first, so a file can replace a directory of the same name.
      const lines = [
        ...current.filter((p) => !names.has(p)).map((p) => `0 ${zero}\t${p}\0`),
        ...wanted.map(([p, e]) => `${e.mode} ${e.sha}\t${p}\0`)
      ]
      await git.run(['update-index', '-z', '--index-info'], { ...opts, input: lines.join('') })
      await git.run(['update-index', '-q', '--refresh'], { ...opts, okCodes: [1] })
    }
  }
}

// ── Push ───────────────────────────────────────────────────────────────

export interface PushVerifiedCommitParams {
  git: HardenedGit
  hooks: Pick<ImplementationHookRunner, 'runPrePushHooks'>
  /** Full SHA. The branch may move on during the push without changing what is pushed. */
  commitSha: string
  /** Remote name, such as `origin`. */
  remote: string
  branch: string
  baseBranch: string
  signal: AbortSignal
}

export type PushVerifiedCommitResult =
  | { ok: true; commitSha: string }
  | {
      ok: false
      reason: 'base-branch' | 'non-fast-forward' | 'remote-failed'
      message: string
    }
  | {
      ok: false
      reason: 'hook-blocked'
      message: string
      /** Lets a human push the same commit with their own hooks and network. */
      pushCommand: string
    }

/**
 * Settings that carry the user's git authentication or network setup. `HardenedGit` drops
 * every inherited `GIT_*` variable, but a push runs no built code and needs these.
 */
const REMOTE_ENV =
  /^GIT_(?:SSH(?:_COMMAND|_VARIANT)?|ASKPASS|SSL_\w+|PROXY_\w+|HTTP_\w+|CONFIG_(?:GLOBAL|SYSTEM|NOSYSTEM|COUNT|KEY_\d+|VALUE_\d+))$/

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** For text around URLs. The `://` keeps ordinary e-mail addresses. */
const cleanOutput = (text: string): string =>
  redactAndBound(text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/\s'"]*@/gi, '$1')).trim()

/** Runs `pre-push` for one exact commit, then pushes that commit and nothing else. */
export async function pushVerifiedCommit(
  params: PushVerifiedCommitParams
): Promise<PushVerifiedCommitResult> {
  const { git, commitSha, remote, branch, signal } = params
  if (!(await git.isValidBranchName(branch))) throw new Error(`Invalid branch name '${branch}'`)
  if (!remote || remote.startsWith('-')) throw new Error(`Invalid remote name '${remote}'`)
  if ((await git.resolveCommit(commitSha)) !== commitSha) {
    throw new Error(`'${commitSha}' is not the full SHA of a commit`)
  }
  if (branch === params.baseBranch.replace(/^refs\/heads\//, '')) {
    return {
      ok: false,
      reason: 'base-branch',
      message: `SmartFlows never pushes to the base branch '${branch}'.`
    }
  }

  const ref = `refs/heads/${branch}`
  const refspec = `${commitSha}:${ref}`
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k, v]) => v !== undefined && REMOTE_ENV.test(k))
  ) as Record<string, string>
  // A helper or ssh command with a relative path must not be looked up in a working tree.
  const opts: GitRunOptions = { cwd: git.gitDir, env, signal }
  const push = async (...flags: string[]) => {
    try {
      return await git.run(
        [
          // Full SHAs in the report, which name the remote's current commit.
          '-c', 'core.abbrev=no',
          'push', '--porcelain', '--no-follow-tags', '--recurse-submodules=no', ...flags,
          '--', remote, refspec
        ],
        { ...opts, okCodes: [1, 128] }
      )
    } catch (err) {
      // Only a timeout is left here; an abort is not a git error.
      if (!(err instanceof GitCommandError)) throw err
      return { stdout: Buffer.alloc(0), stderr: 'git push did not finish in time', exitCode: 1 }
    }
  }
  const rejected = (res: { stdout: Buffer; stderr: string }): PushVerifiedCommitResult => {
    const report = res.stdout.toString('utf-8')
    if (/^!\t.*\[rejected\] \((?:non-fast-forward|fetch first)\)$/m.test(report)) {
      return {
        ok: false,
        reason: 'non-fast-forward',
        message: `Branch '${branch}' on '${remote}' has commits that are not in ${commitSha}. SmartFlows never force-pushes.`
      }
    }
    const refused = report.split('\n').filter((l) => l.startsWith('!'))
    return {
      ok: false,
      reason: 'remote-failed',
      message: cleanOutput([...refused, res.stderr].join('\n')) || `Pushing to '${remote}' failed.`
    }
  }

  const urls = await git.run(['remote', 'get-url', '--push', '--all', remote], {
    ...opts,
    okCodes: [2, 128]
  })
  if (urls.exitCode !== 0) return rejected(urls)

  // Reads the remote's state through the exact path and login of the real push.
  const preview = await push('--dry-run')
  if (preview.exitCode !== 0) return rejected(preview)
  // One section per push URL, in the order of `get-url`.
  const states = preview.stdout.toString('utf-8').split(/^To .*\n/m).slice(1)
  for (const [i, remoteUrl] of urls.stdout.toString('utf-8').trimEnd().split('\n').entries()) {
    const state = states[i] ?? ''
    if (state.startsWith('=')) continue
    const hooked = await params.hooks.runPrePushHooks({
      commitSha,
      remote,
      remoteUrl,
      ref,
      remoteSha: /\t([0-9a-f]{40,64})\.\.[0-9a-f]+/.exec(state)?.[1] ?? null,
      signal
    })
    if (!hooked.ok) {
      return {
        ok: false,
        reason: 'hook-blocked',
        message: cleanOutput(hooked.message),
        pushCommand: ['git', '-C', shellQuote(git.repoRoot), 'push', '--', shellQuote(remote), shellQuote(refspec)].join(' ')
      }
    }
  }
  if (states.every((s) => s.startsWith('='))) return { ok: true, commitSha }

  const pushed = await push()
  return pushed.exitCode === 0 ? { ok: true, commitSha } : rejected(pushed)
}
