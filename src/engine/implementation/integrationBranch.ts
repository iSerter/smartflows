import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getProcessStartTime, isProcessOwnerAlive } from '@iserter/cli-agents'
import { z } from 'zod'
import type { ImplementationRunRecord } from '../../schemas/implementation'
import { isRebaseOrMergeInProgress } from '../gitPolicy'
import { withTaskLock } from '../locks'
import type { GateFailure, GateOutcome, LandingLockToken } from './contracts'
import { splitNul, type HardenedGit } from './gitPlumbing'
import type { ImplementationRecords } from './records'

// ── Landing mutex ──────────────────────────────────────────────────────

const LockSchema = z.object({
  pid: z.number().int(),
  processStartTime: z.string(),
  nonce: z.string(),
  acquiredAt: z.string()
})

export class LandingLockTimeoutError extends Error {
  constructor(slug: string) {
    super(`Another SmartFlows process is still updating the branch of '${slug}'`)
    this.name = 'LandingLockTimeoutError'
  }
}

export interface LandingLockOptions {
  taskDir: string
  slug: string
  signal?: AbortSignal
  /** Default: wait until the signal aborts, because a holder may be running checks. */
  timeoutMs?: number
  pollMs?: number
}

/**
 * Cross-process mutex for everything that moves the integration branch. Lock order:
 * this one first, `task.lock` second. Never take it while holding `task.lock`.
 */
export async function withLandingLock<T>(
  opts: LandingLockOptions,
  fn: (token: LandingLockToken) => Promise<T>
): Promise<T> {
  const dir = path.join(opts.taskDir, '.smartflows')
  const lockPath = path.join(dir, 'landing.lock')
  const nonce = randomUUID()
  const deadline = opts.timeoutMs === undefined ? Infinity : Date.now() + opts.timeoutMs
  fs.mkdirSync(dir, { recursive: true })

  const tmpPath = path.join(dir, `.landing-${nonce}.tmp`)
  const owner: z.infer<typeof LockSchema> = {
    pid: process.pid,
    processStartTime: getProcessStartTime(process.pid) ?? '',
    nonce,
    acquiredAt: new Date().toISOString()
  }
  fs.writeFileSync(tmpPath, JSON.stringify(owner), { mode: 0o600, flag: 'wx' })
  try {
    while (true) {
      opts.signal?.throwIfAborted()
      try {
        // The file appears complete or not at all, so a reader never sees half a lock.
        fs.linkSync(tmpPath, lockPath)
        break
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      }
      if (await removeDeadLock(opts.taskDir, lockPath)) continue
      if (Date.now() >= deadline) throw new LandingLockTimeoutError(opts.slug)
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 100))
    }
  } finally {
    fs.rmSync(tmpPath, { force: true })
  }

  const isHeld = (): boolean => readLock(lockPath)?.nonce === nonce
  try {
    return await fn({ slug: opts.slug, isHeld })
  } finally {
    if (isHeld()) fs.rmSync(lockPath, { force: true })
  }
}

function readLock(lockPath: string): z.infer<typeof LockSchema> | null {
  try {
    return LockSchema.parse(JSON.parse(fs.readFileSync(lockPath, 'utf-8')))
  } catch {
    return null
  }
}

/** Under `task.lock`, so two waiters cannot remove a lock that a third just acquired. */
async function removeDeadLock(taskDir: string, lockPath: string): Promise<boolean> {
  const seen = readLock(lockPath)
  if (seen && isProcessOwnerAlive(seen.pid, seen.processStartTime)) return false
  return withTaskLock(taskDir, () => {
    if (!fs.existsSync(lockPath)) return true
    const current = readLock(lockPath)
    if (current && isProcessOwnerAlive(current.pid, current.processStartTime)) return false
    fs.rmSync(lockPath, { force: true })
    return true
  })
}

/** Runs the wave gate, then its milestone callback, before anyone else can land. */
export async function withWaveBoundary<T>(
  opts: LandingLockOptions,
  gate: (token: LandingLockToken) => Promise<T>,
  onBoundary: (result: T, token: LandingLockToken) => Promise<void>
): Promise<T> {
  return withLandingLock(opts, async (token) => {
    const result = await gate(token)
    await onBoundary(result, token)
    return result
  })
}

// ── Target resolution ──────────────────────────────────────────────────

export interface IntegrationTarget {
  mode: ImplementationRunRecord['mode']
  branch: string
  ref: string
  /** Recorded once, by the first run. */
  baseSha: string
  /** Null until the first run creates a local branch. */
  tipSha: string | null
  /** The SmartFlows-owned worktree that has the branch checked out, in GitHub mode. */
  worktreeDir: string | null
}

export function branchDiverged(message: string): GateFailure {
  return { ok: false, reason: 'branch-diverged', message, evidencePaths: [], repairable: false }
}

/**
 * Finds the integration branch and its base without changing anything. Throws for a
 * repository that cannot be used at all; returns a failure when a human must decide.
 */
export async function resolveIntegrationTarget(params: {
  git: HardenedGit
  slug: string
  branchPrefix: string
  records: ImplementationRecords
  /** Entry of the GitHub worktree index for this slug, if there is one. */
  worktree: { branch: string; worktreeDir: string } | null
}): Promise<GateOutcome<{ target: IntegrationTarget }>> {
  const { git, records, worktree } = params
  const mode = worktree ? 'github' : 'local'
  const branch = worktree?.branch ?? `${params.branchPrefix}${params.slug}`
  if (!(await git.isValidBranchName(branch))) throw new Error(`Invalid branch name '${branch}'`)
  const ref = `refs/heads/${branch}`
  const tipSha = await git.resolveCommit(ref)
  const firstRun = records.run.find((r) => r.branch === branch)

  if (!firstRun && records.run.length > 0) {
    const other = records.run.at(-1)!.branch
    return branchDiverged(
      `This task was built on branch '${other}', but its branch is now '${branch}'. Restore the earlier setting.`
    )
  }
  if (mode === 'github' && !tipSha) {
    return branchDiverged(`The task branch '${branch}' does not exist.`)
  }
  if (mode === 'local') {
    if (tipSha && !firstRun) {
      return branchDiverged(
        `Branch '${branch}' already exists, but no build of this task created it. Rename or delete it first.`
      )
    }
    const holders = await git.worktreesWithBranch(branch)
    if (holders.length > 0) {
      return branchDiverged(
        `Branch '${branch}' is checked out in ${holders.join(', ')}. Switch that checkout to another branch first.`
      )
    }
  }

  const baseSha = firstRun?.baseSha ?? tipSha ?? (await git.resolveCommit('HEAD'))
  if (!baseSha) throw new Error('The repository has no commits yet. Create a first commit.')

  if (tipSha && !(await git.isAncestor(baseSha, tipSha))) {
    return branchDiverged(`Branch '${branch}' no longer contains its starting commit ${baseSha}.`)
  }
  const lastLanding = records.landing.reduce<(typeof records.landing)[number] | undefined>(
    (last, l) => (!last || Date.parse(l.createdAt) >= Date.parse(last.createdAt) ? l : last),
    undefined
  )
  if (lastLanding && (!tipSha || !(await git.isAncestor(lastLanding.commitSha, tipSha)))) {
    return branchDiverged(
      `Branch '${branch}' no longer contains the landed commit ${lastLanding.commitSha}. Its history was rewritten.`
    )
  }
  const worktreeDir = worktree?.worktreeDir ?? null
  return { ok: true, target: { mode, branch, ref, baseSha, tipSha, worktreeDir } }
}

/** Creates the local branch. Write the run record first, so the branch is accounted for. */
export async function ensureIntegrationBranch(
  git: HardenedGit,
  target: IntegrationTarget
): Promise<GateOutcome<{ tipSha: string }>> {
  if (target.tipSha) return { ok: true, tipSha: target.tipSha }
  const res = await git.updateRef(target.ref, target.baseSha, null)
  return res.ok
    ? { ok: true, tipSha: target.baseSha }
    : branchDiverged(`Branch '${target.branch}' was created by someone else at the same time.`)
}

// ── GitHub worktree ────────────────────────────────────────────────────

/**
 * Hardened access to the SmartFlows-owned worktree of a GitHub task. It holds built
 * files, so ordinary git commands in it could run their filters or hooks.
 */
export class IntegrationWorktree {
  private constructor(
    private readonly git: HardenedGit,
    readonly dir: string,
    private readonly gitDir: string,
    private readonly tasksPrefix: string
  ) {}

  static async open(git: HardenedGit, dir: string, tasksDir: string): Promise<IntegrationWorktree> {
    const pointer = fs.readFileSync(path.join(dir, '.git'), 'utf-8')
    const gitDir = path.resolve(dir, /^gitdir: (.+)$/m.exec(pointer)?.[1] ?? '')
    const registered = path.join(fs.realpathSync(git.gitDir), 'worktrees')
    if (path.dirname(fs.realpathSync(gitDir)) !== registered) {
      throw new Error(`${dir} is not a worktree of this repository`)
    }
    const prefix = `${tasksDir.replace(/^\.\//, '').replace(/\/+$/, '')}/`
    return new IntegrationWorktree(git, dir, gitDir, prefix)
  }

  private get opts() {
    return {
      gitDir: this.gitDir,
      workTree: this.dir,
      indexFile: path.join(this.gitDir, 'index')
    }
  }

  private outsideTasks(list: Buffer): string[] {
    return splitNul(list).filter((p) => !p.startsWith(this.tasksPrefix))
  }

  /**
   * Makes the worktree match `tipSha`, or explains why it must not be touched. Also
   * finishes a fast-forward that a crash interrupted after the branch had moved.
   */
  async ensureClean(tipSha: string, baseSha: string): Promise<GateOutcome> {
    const { git } = this
    const operation = isRebaseOrMergeInProgress(this.dir)
    if (operation) {
      return branchDiverged(`A ${operation} is in progress in ${this.dir}. Finish or abort it first.`)
    }
    await git.run(['update-index', '-q', '--refresh'], { ...this.opts, okCodes: [1] })
    const dirty = [
      ...this.outsideTasks((await git.run(['diff-files', '-z', '--name-only'], this.opts)).stdout),
      ...this.outsideTasks(
        (await git.run(['ls-files', '-z', '--others', '--exclude-standard'], this.opts)).stdout
      )
    ]
    const staged = async (rev: string): Promise<string[]> =>
      this.outsideTasks(
        (await git.run(['diff-index', '-z', '--cached', '--name-only', rev], this.opts)).stdout
      )
    let changed = await staged(tipSha)
    if (changed.length > 0 && dirty.length === 0) {
      const log = await git.text(['rev-list', '--first-parent', `${baseSha}..${tipSha}`])
      for (const sha of [...log.split('\n').filter(Boolean), baseSha]) {
        if (sha === tipSha || (await staged(sha)).length > 0) continue
        await this.fastForward(sha, tipSha)
        changed = await staged(tipSha)
        break
      }
    }
    const paths = [...new Set([...dirty, ...changed])]
    if (paths.length === 0) return { ok: true }
    return branchDiverged(
      `${this.dir} has uncommitted changes outside ${this.tasksPrefix}: ${paths.slice(0, 10).join(', ')}. Commit or remove them first.`
    )
  }

  /** Updates files and index after the branch moved. Task artifacts keep local edits. */
  async fastForward(fromSha: string, toSha: string): Promise<void> {
    const [from, to] = [await this.git.treeOf(fromSha), await this.git.treeOf(toSha)]
    await this.git.run(['read-tree', '-m', '-u', from, to], this.opts)
    await this.git.run(['update-index', '-q', '--refresh'], { ...this.opts, okCodes: [1] })
  }
}
