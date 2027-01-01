import { execFile as nodeExecFile } from 'node:child_process'
import path from 'node:path'
import { commitTaskDirectory, type GitExecSync } from '../engine/gitPolicy'
import {
  commitTaskArtifacts,
  hasLandedCode,
  pushVerifiedCommit
} from '../engine/implementation/artifactCommit'
import type { GateFailure, LandingLockToken, MilestoneEvent } from '../engine/implementation/contracts'
import { HardenedGit } from '../engine/implementation/gitPlumbing'
import { LandingLockTimeoutError, withLandingLock } from '../engine/implementation/integrationBranch'
import { loadImplementationRecords } from '../engine/implementation/records'
import { readIndex, type GitAsyncRunner } from '../engine/taskWorktrees'
import { sha256FileIfExists, sha256Text } from '../engine/utils'
import type { SmartFlowsEngine } from '../engine/workflows'
import type { GithubConfig } from '../schemas/config'
import type {
  DoctorAlert,
  ImplementationStateWire,
  TaskLifecycleBadge
} from '../schemas/wireTypes'
import {
  buildDeepLink,
  hasStatusMarker,
  pauseReasonText,
  renderGatePing,
  renderPrBody,
  renderPrTitle,
  renderStatusComment
} from './render'
import { setIssueStage, type GithubStateStore } from './state'
import type {
  GhRequest,
  GhResponse,
  GhTransport,
  IssueRecord,
  RepoCoords,
  TaskWorktreeEntry
} from './types'

export const HUMAN_GATE_BADGES = new Set<TaskLifecycleBadge>([
  'NEEDS_CLARIFICATION',
  'WORKBENCH_READY',
  'CONFLICT',
  'MASTER_VERIFIED',
  'IMPLEMENTATION_PAUSED',
  'PLAN_INVALIDATED',
  'READY_TO_MERGE'
])

export const TERMINAL_BADGES = new Set<TaskLifecycleBadge>([
  'APPROVED',
  'COMPLETED',
  'CANCELLED',
  'SPLIT_COMPLETE',
  'READY_TO_MERGE'
])

const API_TIMEOUT_MS = 60_000
const LOCK_TIMEOUT_MS = 60_000
/** For everything except the two hook runs, which have their own configured limit. */
const BASE_TIMEOUT_MS = 10 * 60_000

/** Settles as soon as the parent signal or the time limit aborts, even if `fn` ignores both. */
async function bounded<T>(
  opts: { parent: AbortSignal; ms: number; message: string },
  fn: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  opts.parent.throwIfAborted()
  const limit = new AbortController()
  const timer = setTimeout(() => limit.abort(new Error(opts.message)), opts.ms)
  const signal = AbortSignal.any([opts.parent, limit.signal])
  let onAbort = (): void => {}
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([fn(signal), aborted])
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', onAbort)
  }
}

/**
 * The task's repository when its branch may hold built code, or else null. Ordinary git
 * commands must then stay out of the worktree, because they could run that code.
 */
export async function openBuiltRepository(params: {
  repoRoot: string
  branch: string
  taskDir: string
}): Promise<HardenedGit | null> {
  const { run, landing, corrupt } = loadImplementationRecords(params.taskDir)
  if (run.length + landing.length + corrupt.length === 0) return null
  const git = await HardenedGit.open(params.repoRoot)
  const ref = `refs/heads/${params.branch}`
  return (await hasLandedCode({ git, taskDir: params.taskDir, ref })) ? git : null
}

function defaultGitAsync(
  args: string[],
  opts: { cwd: string; signal?: AbortSignal }
): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    nodeExecFile(
      'git',
      args,
      {
        cwd: opts.cwd,
        signal: opts.signal,
        encoding: 'utf-8',
        timeout: 60_000,
        maxBuffer: 10 * 1024 * 1024
      },
      (err, stdout, stderr) => {
        if (err) {
          const e = new Error(String(stderr || err.message)) as Error & {
            stderr?: string
            stdout?: string
          }
          e.stderr = String(stderr ?? '')
          e.stdout = String(stdout ?? '')
          reject(e)
          return
        }
        resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') })
      }
    )
  })
}

function normalizeNextLinkPath(nextUrl: string): string {
  try {
    const u = new URL(nextUrl, 'https://api.github.com')
    return `${u.pathname}${u.search}`
  } catch {
    return nextUrl
  }
}

function isNonFastForwardError(stderr: string): boolean {
  return /\(non-fast-forward\)|\(fetch first\)|non-fast-forward|Updates were rejected because (?:the remote contains work|the tip of your current branch is behind)/i.test(
    stderr
  )
}

export function computeSyncFingerprint(
  status: {
    manifest: {
      proposals: Array<{ id: string; status?: string; sha256?: string }>
      proposalReviews: Array<{ id: string; sha256?: string }>
      masterReviews: Array<{ id: string; sha256?: string }>
    }
    state: {
      badge: TaskLifecycleBadge
      unansweredClarificationsCount: number
      implementation?: ImplementationStateWire
    }
  },
  taskDir: string
): string {
  const briefSha = sha256FileIfExists(path.join(taskDir, '00-task-brief.md')) ?? ''
  const clarSha = sha256FileIfExists(path.join(taskDir, 'data', '00-clarifications.json')) ?? ''
  const masterSha = sha256FileIfExists(path.join(taskDir, '02-master-plan.md')) ?? ''

  const activeProposalIds = status.manifest.proposals
    .filter((s) => s.status !== 'inactive')
    .map((s) => `${s.id}:${s.sha256 ?? ''}`)
    .sort()
    .join(',')

  const reviewIds = [
    ...status.manifest.proposalReviews.map((r) => `sr:${r.id}:${r.sha256 ?? ''}`),
    ...status.manifest.masterReviews.map((r) => `mr:${r.id}:${r.sha256 ?? ''}`)
  ]
    .sort()
    .join(',')

  const payload = [
    status.state.badge,
    briefSha,
    clarSha,
    String(status.state.unansweredClarificationsCount),
    activeProposalIds,
    reviewIds,
    masterSha,
    // Nothing is added before the first run, so tasks synced by older versions do not re-post.
    ...implementationDigest(status.state.badge, status.state.implementation)
  ].join('|')

  return sha256Text(payload)
}

function implementationDigest(
  badge: TaskLifecycleBadge,
  state: ImplementationStateWire | undefined
): string[] {
  if (!state?.started) return []
  return [
    JSON.stringify([
      state.tipSha ?? null,
      state.waves.map((w) => [w.wave, w.status]),
      badge === 'IMPLEMENTATION_PAUSED' ? pauseKey(state) : null,
      state.openEscalations.map((e) => e.id).sort()
    ])
  ]
}

const pauseKey = (state: ImplementationStateWire | undefined): string =>
  [state?.pause?.reason ?? '', state?.pause?.scopeId ?? ''].join(':')

/** What the last ping was about. The same badge can ask for a different decision later. */
function pingKey(badge: TaskLifecycleBadge, state: ImplementationStateWire | undefined): string {
  if (badge === 'IMPLEMENTATION_PAUSED') return `${badge}:${pauseKey(state)}`
  if (badge === 'PLAN_INVALIDATED') {
    return `${badge}:${(state?.openEscalations ?? []).map((e) => e.id).sort().join(',')}`
  }
  return badge
}

function badgeReasonText(
  badge: TaskLifecycleBadge,
  state?: ImplementationStateWire,
  event?: MilestoneEvent
): string {
  switch (badge) {
    case 'IMPLEMENTING':
      return event?.wave === undefined
        ? 'Building is in progress.'
        : `Wave ${event.wave} is complete. The run continues.`
    case 'IMPLEMENTATION_PAUSED':
      return pauseReasonText(state)
    case 'PLAN_INVALIDATED':
      return 'Building stopped because the plan needs a decision. Revise the plan or dismiss the escalation in the Workbench.'
    case 'READY_TO_MERGE':
      return 'All waves are built, checked and reviewed. Look at the draft pull request and merge it when you agree.'
    case 'NEEDS_CLARIFICATION':
      return 'Planning paused on clarifying questions. Answer them in the Workbench to continue.'
    case 'WORKBENCH_READY':
      return 'Blind plan proposals and cross-reviews are ready in the Workbench.'
    case 'CONFLICT':
      return 'A concurrent edit conflict on 02-master-plan.md needs resolution in the Workbench.'
    case 'MASTER_VERIFIED':
      return 'Master plan passed headings, findings ledger, and review passes; ready for human approval.'
    case 'APPROVED':
      return 'Master plan has been approved.'
    case 'SPLIT_COMPLETE':
      return 'Master plan approved and decomposed into execution subtasks.'
    case 'COMPLETED':
      return 'Task marked completed in SmartFlows.'
    case 'CANCELLED':
      return 'Task cancelled in SmartFlows.'
    default:
      return `Task updated (${badge}).`
  }
}

export interface GateSyncerOptions {
  projectId: string
  parentEngine: SmartFlowsEngine
  parentRepoId: string
  homeDir: string
  coords: RepoCoords
  transport: GhTransport
  store: GithubStateStore
  getConfig: () => GithubConfig
  onAlert: (alert: DoctorAlert) => void
  onClearAlert?: (alertId: string) => void
  workbenchBaseUrl: () => string
  gitAsync?: GitAsyncRunner
  gitSync?: GitExecSync
  /** Limit for one whole sync. Default: 10 minutes plus the limits of two hook runs. */
  timeoutMs?: number
  /** Limit for waiting until nobody else updates the branch. */
  lockTimeoutMs?: number
}

export interface SyncOutcome {
  synced: boolean
  skipped?:
    | 'not-github-task'
    | 'in-flight'
    | 'non-gate-badge'
    | 'unchanged'
    | 'diverged'
    | 'push-blocked'
    | 'missing-worktree'
}

type TaskStatus = Awaited<ReturnType<SmartFlowsEngine['getTaskStatus']>>

interface SyncRequest {
  slug: string
  force?: boolean
  event?: MilestoneEvent
}

/** Everything one sync works with, read while the landing lock is held. */
interface SyncContext {
  slug: string
  event?: MilestoneEvent
  issueNumber: number
  record: IssueRecord
  worktree: TaskWorktreeEntry
  status: TaskStatus
  badge: TaskLifecycleBadge
  /** Undefined before the first run. */
  implementation?: ImplementationStateWire
  fingerprint: string
  deepLink: string
  signal: AbortSignal
}

const fingerprintOf = (ctx: Pick<SyncContext, 'status' | 'badge' | 'implementation'>): string =>
  computeSyncFingerprint(
    {
      manifest: ctx.status.manifest,
      state: {
        badge: ctx.badge,
        unansweredClarificationsCount: ctx.status.state.unansweredClarificationsCount,
        implementation: ctx.implementation
      }
    },
    ctx.status.taskDir
  )

/** The pause that status will show after this run, from the record the run has just written. */
function recordedPause(taskDir: string, event: MilestoneEvent): ImplementationStateWire['pause'] {
  const end = loadImplementationRecords(taskDir)['run-end'].findLast((e) => e.runId === event.runId)
  if (end?.reasons[0]) return end.reasons[0]
  return event.pauseReason
    ? { reason: event.pauseReason, message: event.message, evidencePaths: [] }
    : null
}

type BranchUpdate = { ok: true; tipSha?: string } | { ok: false; outcome: SyncOutcome }

const BADGE_AFTER: Record<MilestoneEvent['kind'], TaskLifecycleBadge> = {
  'wave-complete': 'IMPLEMENTING',
  paused: 'IMPLEMENTATION_PAUSED',
  escalated: 'PLAN_INVALIDATED',
  'ready-to-merge': 'READY_TO_MERGE'
}

/**
 * Idempotent, coalesced gate syncer (§3.6).
 *
 * Every sync holds the task's landing lock, which also serializes syncs with each other and
 * with landings. At a wave boundary the calling run already holds it and passes its token,
 * so a milestone never waits for `enqueue`: a queued sync may itself be waiting for that lock.
 *
 * Never call this while holding `task.lock`: status reads and the artifact commit take it
 * briefly. It is never held during hooks, pushes or API calls. All mutable sync metadata is
 * persisted in `GithubStateStore`.
 */
export class GateSyncer {
  private readonly opts: GateSyncerOptions
  private readonly gitAsync: GitAsyncRunner
  private readonly perSlugActive = new Map<string, Promise<SyncOutcome>>()
  private readonly perSlugRerun = new Set<string>()
  private readonly activeMilestones = new Set<Promise<SyncOutcome>>()
  private readonly stopped = new AbortController()
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(opts: GateSyncerOptions) {
    this.opts = opts
    this.gitAsync = opts.gitAsync ?? defaultGitAsync
  }

  /** Aborts running syncs and refuses new ones. */
  stop(): void {
    this.stopped.abort(new Error('GitHub sync was stopped'))
  }

  private api(parent: AbortSignal, req: GhRequest): Promise<GhResponse> {
    const message = `GitHub did not answer within ${API_TIMEOUT_MS / 1000} seconds`
    return bounded({ parent, ms: API_TIMEOUT_MS, message }, (signal) =>
      this.opts.transport.api(req, signal)
    )
  }

  private write(signal: AbortSignal, req: GhRequest): Promise<GhResponse> {
    const task = this.writeQueue.then(() => this.api(signal, req))
    this.writeQueue = task.catch(() => undefined)
    return task
  }

  /**
   * Coalesced per-slug sync queue: while a sync is running, at most one pending rerun is kept.
   */
  enqueue(slug: string, opts?: { force?: boolean }): Promise<SyncOutcome> {
    const active = this.perSlugActive.get(slug)
    if (active) {
      this.perSlugRerun.add(slug)
      return active
    }

    const runner = (async (): Promise<SyncOutcome> => {
      let lastOutcome: SyncOutcome = { synced: false }
      let firstPass = true
      while (true) {
        this.perSlugRerun.delete(slug)
        lastOutcome = await this.syncNow(slug, { force: firstPass ? opts?.force : false })
        firstPass = false
        if (!this.perSlugRerun.has(slug)) break
      }
      return lastOutcome
    })().finally(() => {
      this.perSlugActive.delete(slug)
    })

    this.perSlugActive.set(slug, runner)
    return runner
  }

  async waitForAll(): Promise<void> {
    const active = [...this.perSlugActive.values(), ...this.activeMilestones]
    if (active.length > 0) await Promise.allSettled(active)
  }

  private findIssueBySlug(slug: string): { issueNumber: number; record: IssueRecord } | null {
    const state = this.opts.store.read()
    for (const [k, rec] of Object.entries(state.issues)) {
      if (rec.slug === slug) {
        const num = parseInt(k, 10)
        if (Number.isFinite(num)) return { issueNumber: num, record: rec }
      }
    }
    return null
  }

  private async upsertStatusComment(params: {
    targetNumber: number
    existingCommentId?: number
    slug: string
    body: string
    ghLogin?: string
    signal: AbortSignal
  }): Promise<{ commentId?: number; gone?: boolean }> {
    // 1. Try PATCH if we already know the comment ID
    if (params.existingCommentId) {
      const patchRes = await this.write(params.signal, {
        method: 'PATCH',
        path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${params.existingCommentId}`,
        body: { body: params.body }
      })
      if (patchRes.status >= 200 && patchRes.status < 300) {
        return { commentId: params.existingCommentId }
      }
      // Fall through to recovery scan on 404; bubble 410 as gone
      if (patchRes.status === 410) {
        return { gone: true }
      }
    }

    // 2. Recover existing comment by marker scan authored by authenticated ghLogin
    let nextPath: string | undefined =
      `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${params.targetNumber}/comments?per_page=100`
    let pages = 0
    while (nextPath && pages < 20) {
      const listRes = await this.api(params.signal, { method: 'GET', path: nextPath })
      if (listRes.status === 404 || listRes.status === 410) {
        return { gone: true }
      }
      if (listRes.status < 200 || listRes.status >= 300 || !Array.isArray(listRes.json)) {
        break
      }
      for (const c of listRes.json as Array<{
        id?: number
        body?: string
        user?: { login?: string }
      }>) {
        if (typeof c.id !== 'number' || !c.body) continue
        if (params.ghLogin && c.user?.login?.toLowerCase() !== params.ghLogin.toLowerCase()) {
          continue
        }
        if (hasStatusMarker(c.body, params.slug)) {
          const patchRes = await this.write(params.signal, {
            method: 'PATCH',
            path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${c.id}`,
            body: { body: params.body }
          })
          if (patchRes.status >= 200 && patchRes.status < 300) {
            return { commentId: c.id }
          }
        }
      }
      nextPath = listRes.link?.next ? normalizeNextLinkPath(listRes.link.next) : undefined
      pages += 1
    }

    // 3. No existing status comment found -> POST a new one
    const postRes = await this.write(params.signal, {
      method: 'POST',
      path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${params.targetNumber}/comments`,
      body: { body: params.body }
    })
    if (postRes.status === 404 || postRes.status === 410) {
      return { gone: true }
    }
    if (postRes.status >= 200 && postRes.status < 300) {
      const id = (postRes.json as { id?: number } | null)?.id
      return { commentId: typeof id === 'number' ? id : undefined }
    }
    throw new Error(`Failed to post status comment on #${params.targetNumber} (HTTP ${postRes.status})`)
  }

  syncNow(slug: string, opts?: { force?: boolean }): Promise<SyncOutcome> {
    return this.sync({ slug, force: opts?.force })
  }

  /**
   * Posts one milestone of a live `implement` run, ignoring that run's own lease. Rejects
   * when GitHub could not be updated. The caller may be holding the landing lock.
   */
  async syncMilestone(event: MilestoneEvent): Promise<SyncOutcome> {
    const work = this.sync({ slug: event.slug, event })
    this.activeMilestones.add(work)
    try {
      return await work
    } finally {
      this.activeMilestones.delete(work)
    }
  }

  private async sync(req: SyncRequest): Promise<SyncOutcome> {
    const { slug, event } = req
    // Most tasks of a project do not come from GitHub.
    if (!this.findIssueBySlug(slug)) return { synced: false, skipped: 'not-github-task' }
    const { checkTimeoutMinutes } = this.opts.parentEngine.getProjectConfig().implementation.sandbox
    const ms = this.opts.timeoutMs ?? BASE_TIMEOUT_MS + 2 * checkTimeoutMinutes * 60_000
    const message = `The GitHub update of '${slug}' did not finish within ${Math.ceil(ms / 60_000)} minute(s)`
    return bounded({ parent: this.stopped.signal, ms, message }, async (signal) => {
      const first = await this.evaluate(req, signal)
      if ('skipped' in first) return first
      if (event?.landingLock) return this.perform(first, event.landingLock)
      try {
        return await withLandingLock(
          {
            taskDir: first.status.taskDir,
            slug,
            signal,
            timeoutMs: this.opts.lockTimeoutMs ?? LOCK_TIMEOUT_MS
          },
          async (token) => {
            // A run may have started, or another sync may have finished, during the wait.
            const current = await this.evaluate(req, signal)
            return 'skipped' in current ? current : this.perform(current, token)
          }
        )
      } catch (err) {
        if (!(err instanceof LandingLockTimeoutError)) throw err
        const current = await this.evaluate(req, signal)
        if ('skipped' in current) return current
        throw err
      }
    })
  }

  /** Decides whether there is anything to post. Changes nothing. */
  private async evaluate(
    req: SyncRequest,
    signal: AbortSignal
  ): Promise<SyncContext | (SyncOutcome & { skipped: string })> {
    const { slug, force, event } = req
    const found = this.findIssueBySlug(slug)
    if (!found) {
      return { synced: false, skipped: 'not-github-task' }
    }
    const { issueNumber, record } = found

    if (record.stage === 'diverged' && !force) {
      return { synced: false, skipped: 'diverged' }
    }

    const worktree = readIndex({
      homeDir: this.opts.homeDir,
      parentRepoId: this.opts.parentRepoId
    }).entries.find((e) => e.slug === slug)
    if (!worktree) {
      return { synced: false, skipped: 'missing-worktree' }
    }

    // Authoritative re-evaluation (never trust event's hard-coded badge)
    const status = await this.opts.parentEngine.getTaskStatus(slug)
    const isCaller = (r: { runId: string; command: string }): boolean =>
      r.command === 'implement' && r.runId === event?.leaseRunId
    if (status.state.inFlightRuns.some((r) => !isCaller(r))) {
      return { synced: false, skipped: 'in-flight' }
    }

    let { badge } = status.state
    let implementation = status.state.implementation?.started
      ? status.state.implementation
      : undefined
    if (event && implementation && badge === 'IMPLEMENTING') {
      // Describe the task as it will be once this run is over, so that the ordinary sync
      // that follows the run finds nothing new.
      badge = BADGE_AFTER[event.kind]
      implementation = {
        ...implementation,
        running: badge === 'IMPLEMENTING',
        pause: event.kind === 'paused' ? recordedPause(status.taskDir, event) : null
      }
    }
    if (
      !HUMAN_GATE_BADGES.has(badge) &&
      !TERMINAL_BADGES.has(badge) &&
      !(event && badge === 'IMPLEMENTING')
    ) {
      return { synced: false, skipped: 'non-gate-badge' }
    }

    const ctx: SyncContext = {
      slug,
      event,
      issueNumber,
      record,
      worktree,
      status,
      badge,
      implementation,
      fingerprint: '',
      deepLink: buildDeepLink(this.opts.workbenchBaseUrl(), this.opts.projectId, slug, badge),
      signal
    }
    ctx.fingerprint = fingerprintOf(ctx)
    if (!force && record.lastSyncedFingerprint === ctx.fingerprint) {
      return { synced: false, skipped: 'unchanged' }
    }
    return ctx
  }

  /** Commits and pushes with the ordinary git commands, which run the repository's hooks. */
  private async updatePlannedBranch(ctx: SyncContext): Promise<BranchUpdate> {
    const { slug, worktree, status, signal } = ctx
    // Hooks enabled, never --no-verify
    const commitRes = commitTaskDirectory({
      repoRoot: worktree.worktreeDir,
      taskDir: status.taskDir,
      slug,
      message: `smartflows(${slug}): ${ctx.badge}`,
      config: status.config,
      gitExec: this.opts.gitSync
    })

    if (commitRes.error) {
      return this.block(ctx, {
        title: `Git hook blocked commit for '${slug}'`,
        detail: commitRes.error.stderr,
        remediation:
          'Install dependencies inside the worktree (e.g. pnpm install) or fix the git hook, then click Retry sync in Workbench.',
        comment: 'push-blocked'
      })
    }

    // The commit has moved the tip, which is part of the fingerprint after the first run.
    const tipSha = ctx.implementation
      ? (await this.opts.parentEngine.getTaskStatus(slug)).state.implementation?.tipSha
      : undefined

    // NO --force, pre-push hooks enabled
    try {
      await this.gitAsync(
        [
          'push',
          '--',
          this.opts.getConfig().remote,
          `refs/heads/${worktree.branch}:refs/heads/${worktree.branch}`
        ],
        { cwd: worktree.worktreeDir, signal }
      )
    } catch (err: any) {
      signal.throwIfAborted()
      const stderr = String(err?.stderr ?? err?.message ?? err).trim()
      if (isNonFastForwardError(stderr)) return this.blockDiverged(ctx, stderr)
      return this.block(ctx, {
        title: `Git push blocked for '${slug}'`,
        detail: stderr,
        remediation:
          'Fix the pre-push hook or remote credentials, then click Retry sync in Workbench.'
      })
    }
    return { ok: true, tipSha }
  }

  /**
   * Commits and pushes a branch that may hold built code. No ordinary git command may run
   * in its worktree, because hooks, filters or settings of that code could run on the host.
   */
  private async updateBuiltBranch(ctx: SyncContext, token: LandingLockToken): Promise<BranchUpdate> {
    const { slug, worktree, status, signal } = ctx
    const blocked = {
      title: `Could not update the branch of '${slug}'`,
      remediation: 'Fix the cause, then click Retry sync in Workbench.',
      comment: 'branch-blocked' as const
    }
    const onFailure = (failure: GateFailure & { operation?: string }): Promise<BranchUpdate> => {
      const detail = failure.message
      if (failure.reason === 'hook-blocked') {
        const title = `Git hook blocked commit for '${slug}'`
        return this.block(ctx, { ...blocked, title, detail, comment: 'push-blocked' })
      }
      // An unfinished rebase or merge ends without a retry, so later syncs may try again.
      const diverged = failure.reason === 'branch-diverged' && !failure.operation
      return this.block(ctx, { ...blocked, detail, diverged })
    }

    try {
      const gates = await this.opts.parentEngine.openArtifactGates(slug)
      if (!gates.ok) return await onFailure(gates)
      const { git, target, hooks } = gates
      const committed = await commitTaskArtifacts({
        git,
        token,
        slug,
        target,
        config: status.config,
        message: `smartflows(${slug}): ${ctx.badge}`,
        hooks,
        signal
      })
      if (!committed.ok) return await onFailure(committed)

      const { commitSha } = committed
      const pushed = await pushVerifiedCommit({
        git,
        hooks,
        commitSha,
        remote: this.opts.getConfig().remote,
        branch: worktree.branch,
        baseBranch: worktree.baseBranch,
        signal
      })
      if (pushed.ok) return { ok: true, tipSha: commitSha }
      if (pushed.reason === 'non-fast-forward') return await this.blockDiverged(ctx, pushed.message)
      return await this.block(ctx, {
        ...blocked,
        title: `Git push blocked for '${slug}'`,
        detail:
          pushed.reason === 'hook-blocked'
            ? `${pushed.message}\n\nTo push this commit yourself, run:\n${pushed.pushCommand}`
            : pushed.message,
        comment: pushed.reason === 'hook-blocked' ? 'push-blocked' : 'branch-blocked'
      })
    } catch (err) {
      signal.throwIfAborted()
      // Mostly a missing sandbox for the hooks, whose message says how to get one.
      const detail = err instanceof Error ? err.message : String(err)
      return this.block(ctx, { ...blocked, detail })
    }
  }

  private blockDiverged(ctx: SyncContext, detail: string): Promise<BranchUpdate> {
    return this.block(ctx, {
      diverged: true,
      title: `Branch '${ctx.worktree.branch}' diverged from remote`,
      detail,
      remediation:
        'Reconcile the branch manually; automatic pushing is paused for this task (SmartFlows never force-pushes).',
      comment: 'diverged'
    })
  }

  /** Records why the branch could not be updated. `detail` stays on this machine. */
  private async block(
    ctx: SyncContext,
    problem: {
      diverged?: boolean
      title: string
      detail: string
      remediation: string
      /** Also say so in the status comment. */
      comment?: 'push-blocked' | 'diverged' | 'branch-blocked'
    }
  ): Promise<BranchUpdate> {
    const { slug, issueNumber, record, signal } = ctx
    signal.throwIfAborted()
    const stage = problem.diverged ? 'diverged' : 'push-blocked'
    await this.opts.store.update((s) => {
      setIssueStage(s, issueNumber, stage, { syncError: problem.detail })
    })
    this.opts.onAlert({
      id: `github-${stage}-${this.opts.projectId}-${slug}`,
      severity: 'critical',
      source: 'automation',
      title: problem.title,
      detail: problem.detail,
      remediation: problem.remediation
    })
    if (problem.comment && !record.githubPostingDisabled) {
      const body = renderStatusComment({
        slug,
        badge: ctx.badge,
        reason: badgeReasonText(ctx.badge, ctx.implementation, ctx.event),
        deepLink: ctx.deepLink,
        ...(record.prNumber
          ? { prUrl: `https://github.com/${this.opts.coords.fullName}/pull/${record.prNumber}` }
          : {}),
        implementation: ctx.implementation,
        variant: problem.comment
      })
      const up = await this.upsertStatusComment({
        targetNumber: issueNumber,
        existingCommentId: record.statusCommentId,
        slug,
        body,
        ghLogin: this.opts.store.read().ghLogin,
        signal
      }).catch(() => ({ commentId: undefined }))
      if (up.commentId) {
        await this.opts.store.update((s) => {
          const c = s.issues[String(issueNumber)]
          if (c) c.statusCommentId = up.commentId
        })
      }
    }
    return { ok: false, outcome: { synced: false, skipped: stage } }
  }

  /** Commits, pushes and posts. The caller holds the landing lock that `token` stands for. */
  private async perform(ctx: SyncContext, token: LandingLockToken): Promise<SyncOutcome> {
    const { slug, issueNumber, record, worktree: wtEntry, badge, implementation, deepLink, signal } = ctx
    if (token.slug !== slug || !token.isHeld()) {
      throw new Error(`The landing lock of '${slug}' is not held`)
    }
    const isGate = HUMAN_GATE_BADGES.has(badge)
    const isTerminal = TERMINAL_BADGES.has(badge)
    const cfg = this.opts.getConfig()
    const ghLogin = this.opts.store.read().ghLogin

    // Nobody can land while the lock is held, so the answer stays true for this sync.
    const built = await openBuiltRepository({
      repoRoot: this.opts.parentEngine.repoRoot,
      branch: wtEntry.branch,
      taskDir: ctx.status.taskDir
    })
    const branch = built
      ? await this.updateBuiltBranch(ctx, token)
      : await this.updatePlannedBranch(ctx)
    if (!branch.ok) return branch.outcome
    // Our own commit must not look like news to the next sync.
    const fp =
      implementation && branch.tipSha
        ? fingerprintOf({ ...ctx, implementation: { ...implementation, tipSha: branch.tipSha } })
        : ctx.fingerprint
    const reason = badgeReasonText(badge, implementation, ctx.event)

    let prNumber = record.prNumber
    let postingDisabled = Boolean(record.githubPostingDisabled)

    // 5. Draft PR (first human gate only, crash-idempotent via GET /pulls?head=...)
    if (cfg.createDraftPr && !prNumber && isGate && !postingDisabled) {
      const headQuery = `${this.opts.coords.owner}:${wtEntry.branch}`
      const existingPrs = await this.api(signal, {
        method: 'GET',
        path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/pulls?head=${encodeURIComponent(headQuery)}&state=all`
      })
      if (existingPrs.status === 404 || existingPrs.status === 410) {
        postingDisabled = true
      } else if (
        existingPrs.status >= 200 &&
        existingPrs.status < 300 &&
        Array.isArray(existingPrs.json) &&
        existingPrs.json.length > 0
      ) {
        const num = (existingPrs.json[0] as { number?: number })?.number
        if (typeof num === 'number') prNumber = num
      } else {
        // Read issue title for PR title
        let issueTitle = slug
        const issueRes = await this.api(signal, {
          method: 'GET',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}`
        })
        if (issueRes.status >= 200 && issueRes.status < 300) {
          const t = (issueRes.json as { title?: string } | null)?.title
          if (typeof t === 'string' && t.trim()) issueTitle = t
        }
        const prRes = await this.write(signal, {
          method: 'POST',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/pulls`,
          body: {
            draft: true,
            head: wtEntry.branch,
            base: wtEntry.baseBranch,
            title: renderPrTitle(issueTitle),
            body: renderPrBody({ issueNumber, slug, deepLink })
          }
        })
        if (prRes.status === 404 || prRes.status === 410) {
          postingDisabled = true
        } else if (prRes.status >= 200 && prRes.status < 300) {
          const num = (prRes.json as { number?: number } | null)?.number
          if (typeof num === 'number') prNumber = num
        } else {
          throw new Error(`Failed to create Draft PR for '${slug}' (HTTP ${prRes.status})`)
        }
      }

      if (prNumber) {
        await this.opts.store.update((s) => {
          const c = s.issues[String(issueNumber)]
          if (c) c.prNumber = prNumber
        })
      }
    }

    const prUrl = prNumber
      ? `https://github.com/${this.opts.coords.fullName}/pull/${prNumber}`
      : undefined

    // 6. Status comment upsert on issue (and on PR if present)
    let statusCommentId = record.statusCommentId
    let prStatusCommentId = record.prStatusCommentId
    let lastPingedBadge = record.lastPingedBadge

    if (!postingDisabled) {
      const statusBody = renderStatusComment({
        slug,
        badge,
        reason,
        deepLink,
        ...(prUrl ? { prUrl } : {}),
        implementation
      })

      const issueUpsert = await this.upsertStatusComment({
        targetNumber: issueNumber,
        existingCommentId: statusCommentId,
        slug,
        body: statusBody,
        ghLogin,
        signal
      })
      if (issueUpsert.gone) {
        postingDisabled = true
        this.opts.onAlert({
          id: `github-issue-gone-${this.opts.projectId}-${issueNumber}`,
          severity: 'warning',
          source: 'automation',
          title: `GitHub issue #${issueNumber} is gone; stopped posting updates`,
          detail: `Planning continues locally for '${slug}'.`
        })
      } else if (issueUpsert.commentId) {
        statusCommentId = issueUpsert.commentId
      }

      if (!postingDisabled && prNumber) {
        const prUpsert = await this.upsertStatusComment({
          targetNumber: prNumber,
          existingCommentId: prStatusCommentId,
          slug,
          body: statusBody,
          ghLogin,
          signal
        })
        if (prUpsert.commentId) {
          prStatusCommentId = prUpsert.commentId
        }
      }

      // 7. Attention ping only when a human gate asks for something new
      const ping = pingKey(badge, implementation)
      if (!postingDisabled && isGate && lastPingedBadge !== ping) {
        const pingRes = await this.write(signal, {
          method: 'POST',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/comments`,
          body: {
            body: renderGatePing({
              slug,
              badge,
              fp8: fp.slice(0, 8),
              deepLink,
              ...(implementation ? { reason } : {})
            })
          }
        })
        if (pingRes.status >= 200 && pingRes.status < 300) {
          lastPingedBadge = ping
        }
      }
    }

    // 8. Advance fingerprint and clear syncError only after every step succeeded
    const nextStage = isTerminal ? 'closed' : isGate ? 'paused' : 'running'
    signal.throwIfAborted()
    await this.opts.store.update((s) => {
      const c = s.issues[String(issueNumber)]
      if (!c) return
      c.stage = nextStage
      c.lastSyncedFingerprint = fp
      c.syncError = undefined
      if (prNumber) c.prNumber = prNumber
      if (statusCommentId) c.statusCommentId = statusCommentId
      if (prStatusCommentId) c.prStatusCommentId = prStatusCommentId
      if (lastPingedBadge) c.lastPingedBadge = lastPingedBadge
      if (postingDisabled) c.githubPostingDisabled = true
    })

    if (nextStage === 'closed') {
      this.opts.onClearAlert?.(`github-workflow-${this.opts.projectId}-${issueNumber}`)
    }
    this.opts.onClearAlert?.(`github-push-blocked-${this.opts.projectId}-${slug}`)
    this.opts.onClearAlert?.(`github-diverged-${this.opts.projectId}-${slug}`)
    this.opts.onClearAlert?.(`github-sync-error-${this.opts.projectId}-${slug}`)

    return { synced: true }
  }
}
