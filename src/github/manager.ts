import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadProjectConfig } from '../engine/configLoader'
import type { GitExecSync } from '../engine/gitPolicy'
import type { MilestoneEvent } from '../engine/implementation/contracts'
import type { HardenedGit } from '../engine/implementation/gitPlumbing'
import {
  readIndex,
  removeTaskWorktree,
  type GitAsyncRunner,
  type RemoveTaskWorktreeResult
} from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import type { SmartFlowsEngine, SmartFlowsLiveEvent } from '../engine/workflows'
import { effectiveGithubEnabled } from '../schemas/githubSafety'
import { BUILTIN_PRESETS } from '../schemas/presets'
import type { DoctorAlert } from '../schemas/wireTypes'
import { workflowNames } from '../schemas/workflowLayers'
import { GhCliTransport } from './ghTransport'
import { IntakeWorker } from './intake'
import { ProjectPoller } from './poller'
import { resolveRepoCoords } from './repoCoords'
import { GithubStateStore, setIssueStage } from './state'
import { GateSyncer, openBuiltRepository, type SyncOutcome } from './sync'
import {
  matchesSlashCommand,
  parseIssueNumberFromUrl,
  type RawGithubComment,
  type RawGithubIssueEvent
} from './triggers'
import type {
  GhTransport,
  GithubProjectStatus,
  PollerState,
  RepoCoords,
  TriggerCandidate,
  TriggerRequest,
  TriggerResponse
} from './types'

export interface ManagedProjectEntry {
  id: string
  path: string
}

export interface GithubPollerManagerOptions {
  homeDir: string
  getEngineForProject: (projectId: string) => { projectId: string; engine: SmartFlowsEngine }
  listProjects: () => ManagedProjectEntry[]
  transportFactory?: () => GhTransport
  hostname?: string
  clock?: () => number
  workbenchDefaultBaseUrl: () => string
  gitAsync?: GitAsyncRunner
  gitSync?: GitExecSync
  trackOperation?: (params: { projectId: string; slug: string; action: string }) => { end(): void }
}

interface ManagedProjectRuntime {
  projectId: string
  engine: SmartFlowsEngine
  repoRoot: string
  parentRepoId: string
  coords: RepoCoords
  transport: GhTransport
  store: GithubStateStore
  worker: IntakeWorker
  syncer: GateSyncer
  poller: ProjectPoller | null
  stateOverride?: PollerState
  reason?: string
}

function normalizeNextLinkPath(nextUrl: string): string {
  try {
    const u = new URL(nextUrl, 'https://api.github.com')
    return `${u.pathname}${u.search}`
  } catch {
    return nextUrl
  }
}

/** Runs git without hooks and filters, but with the worktree's own index for its status. */
function hardenedRemoval(git: HardenedGit, worktreeDir: string): GitAsyncRunner {
  const pointer = fs.readFileSync(path.join(worktreeDir, '.git'), 'utf-8')
  const gitDir = path.resolve(worktreeDir, /^gitdir: (.+)$/m.exec(pointer)?.[1] ?? '')
  return async (args, { signal }) => {
    const res = await git.run(args, { indexFile: path.join(gitDir, 'index'), signal })
    return { stdout: res.stdout.toString('utf-8'), stderr: res.stderr }
  }
}

/** `git worktree remove` runs `git status` inside the worktree, which may hold built code. */
export async function gitForWorktreeRemoval(params: {
  engine: SmartFlowsEngine
  homeDir: string
  slug: string
  gitAsync?: GitAsyncRunner
}): Promise<GitAsyncRunner | undefined> {
  const { engine, homeDir, slug, gitAsync } = params
  const entry = readIndex({
    homeDir,
    parentRepoId: computeRepoId(engine.repoRoot)
  }).entries.find((e) => e.slug === slug)
  // Without its `.git` file, git refuses before it looks at any file.
  if (!entry || !fs.existsSync(path.join(entry.worktreeDir, '.git'))) return gitAsync
  const git = await openBuiltRepository({
    repoRoot: engine.repoRoot,
    branch: entry.branch,
    taskDir: path.join(entry.worktreeDir, engine.getProjectConfig().tasksDir, slug)
  })
  return git ? hardenedRemoval(git, entry.worktreeDir) : gitAsync
}

export class GithubPollerManager {
  private readonly opts: GithubPollerManagerOptions
  private readonly hostname: string
  private readonly transportFactory: () => GhTransport
  private readonly runtimes = new Map<string, ManagedProjectRuntime>()
  private readonly repoOwners = new Map<string, string>() // owner/repo (lowercase) -> projectId
  private readonly alertsByProject = new Map<string, Map<string, DoctorAlert>>()
  private readonly inactiveStatusByProject = new Map<
    string,
    { state: PollerState; reason?: string; repo?: string }
  >()
  private stopped = false

  constructor(opts: GithubPollerManagerOptions) {
    this.opts = opts
    this.hostname = opts.hostname ?? os.hostname()
    this.transportFactory = opts.transportFactory ?? (() => new GhCliTransport())
  }

  private setAlert(projectId: string, alert: DoctorAlert): void {
    let map = this.alertsByProject.get(projectId)
    if (!map) {
      map = new Map()
      this.alertsByProject.set(projectId, map)
    }
    map.set(alert.id, alert)
  }

  private clearAlert(projectId: string, alertId: string): void {
    this.alertsByProject.get(projectId)?.delete(alertId)
  }

  private async teardownProject(projectId: string): Promise<void> {
    const rt = this.runtimes.get(projectId)
    if (!rt) return
    this.runtimes.delete(projectId)
    const repoKey = rt.coords.fullName.toLowerCase()
    if (this.repoOwners.get(repoKey) === projectId) {
      this.repoOwners.delete(repoKey)
    }
    rt.syncer.stop()
    rt.engine.setMilestoneHandler(undefined)
    rt.engine.setOriginEnricher(undefined)
    await rt.poller?.stop().catch(() => {})
    await rt.worker.stop().catch(() => {})
  }

  async reconcileProject(projectId: string): Promise<void> {
    if (this.stopped) return

    const proj = this.opts.listProjects().find((p) => p.id === projectId)
    if (!proj) {
      await this.removeProject(projectId)
      return
    }

    const loaded = loadProjectConfig(proj.path)
    const cfg = loaded.effective

    if (!effectiveGithubEnabled(cfg.github, workflowNames(loaded.raw, BUILTIN_PRESETS))) {
      await this.teardownProject(projectId)
      this.inactiveStatusByProject.set(projectId, {
        state: 'disabled',
        ...(loaded.githubRawEnabled && loaded.githubSafetyIssues.length > 0
          ? { reason: 'Disabled due to unsafe github configuration' }
          : {})
      })
      return
    }

    // 1. Resolve repo coordinates
    let coords: RepoCoords
    try {
      coords = resolveRepoCoords({ repoRoot: proj.path, config: cfg })
    } catch (err: any) {
      await this.teardownProject(projectId)
      const msg = err?.message ?? String(err)
      this.inactiveStatusByProject.set(projectId, {
        state: 'disabled',
        reason: msg
      })
      this.setAlert(projectId, {
        id: `github-coords-${projectId}`,
        severity: 'critical',
        source: 'automation',
        title: 'Cannot resolve GitHub repository coordinates',
        detail: msg,
        remediation: 'Set github.repo to "owner/name" in smartflows.json.'
      })
      return
    }
    this.clearAlert(projectId, `github-coords-${projectId}`)

    // 2. Duplicate owner/repo check across projects on one host
    const repoKey = coords.fullName.toLowerCase()
    const currentOwner = this.repoOwners.get(repoKey)
    if (currentOwner && currentOwner !== projectId) {
      await this.teardownProject(projectId)
      this.inactiveStatusByProject.set(projectId, {
        state: 'duplicate-repo',
        repo: coords.fullName,
        reason: `Repository ${coords.fullName} is already polled by project ${currentOwner}`
      })
      this.setAlert(projectId, {
        id: `github-duplicate-repo-${projectId}`,
        severity: 'warning',
        source: 'automation',
        title: `Duplicate GitHub repository '${coords.fullName}' registered on this host`,
        detail: `Only project '${currentOwner}' polls ${coords.fullName}; polling is skipped for '${projectId}'.`
      })
      return
    }
    this.clearAlert(projectId, `github-duplicate-repo-${projectId}`)

    const { engine } = this.opts.getEngineForProject(projectId)
    const parentRepoId = computeRepoId(proj.path)

    // Reuse existing runtime if repo coordinates still match; otherwise rebuild
    let rt = this.runtimes.get(projectId)
    let newlyCreated = false
    if (rt && rt.coords.fullName.toLowerCase() !== repoKey) {
      await this.teardownProject(projectId)
      rt = undefined
    }

    if (!rt) {
      newlyCreated = true
      const transport = this.transportFactory()
      const store = new GithubStateStore({
        homeDir: this.opts.homeDir,
        parentRepoId,
        repo: coords.fullName,
        onWarning: (msg) =>
          this.setAlert(projectId, {
            id: `github-state-warning-${projectId}`,
            severity: 'warning',
            source: 'automation',
            title: 'GitHub state file recovered from corruption',
            detail: msg
          })
      })

      const getGhConfig = () => loadProjectConfig(proj.path).effective.github

      const { trackOperation } = this.opts
      const worker = new IntakeWorker({
        projectId,
        parentEngine: engine,
        primaryRepoRoot: proj.path,
        parentRepoId,
        homeDir: this.opts.homeDir,
        coords,
        transport,
        store,
        getConfig: getGhConfig,
        onAlert: (a) => this.setAlert(projectId, a),
        countInFlightIssueTasks: () => this.countInFlightIssueTasks(projectId),
        clock: this.opts.clock,
        gitExec: this.opts.gitAsync,
        ...(trackOperation
          ? { trackOperation: (slug, action) => trackOperation({ projectId, slug, action }) }
          : {})
      })

      const syncer = new GateSyncer({
        projectId,
        parentEngine: engine,
        parentRepoId,
        homeDir: this.opts.homeDir,
        coords,
        transport,
        store,
        getConfig: getGhConfig,
        onAlert: (a) => this.setAlert(projectId, a),
        onClearAlert: (id) => this.clearAlert(projectId, id),
        workbenchBaseUrl: () => {
          const cur = getGhConfig()
          return cur.workbenchBaseUrl || this.opts.workbenchDefaultBaseUrl()
        },
        gitAsync: this.opts.gitAsync,
        gitSync: this.opts.gitSync
      })

      rt = {
        projectId,
        engine,
        repoRoot: proj.path,
        parentRepoId,
        coords,
        transport,
        store,
        worker,
        syncer,
        poller: null
      }
      this.runtimes.set(projectId, rt)
      this.repoOwners.set(repoKey, projectId)
    }

    this.inactiveStatusByProject.delete(projectId)

    // Register origin enricher so GET /api/tasks and GET /api/tasks/:slug include PR URL & sync state
    const boundRt = rt
    engine.setOriginEnricher((slug) => {
      const state = boundRt.store.read()
      for (const rec of Object.values(state.issues)) {
        if (rec.slug === slug) {
          return {
            ...(rec.prNumber
              ? { prUrl: `https://github.com/${boundRt.coords.fullName}/pull/${rec.prNumber}` }
              : {}),
            syncState: rec.stage,
            ...(rec.syncError ? { syncError: rec.syncError } : {})
          }
        }
      }
      return undefined
    })

    engine.setMilestoneHandler((event) => this.onMilestone(boundRt, event))

    // 4. pollerHosts check
    const hostAllowed =
      cfg.github.pollerHosts.length === 0 ||
      cfg.github.pollerHosts.some(
        (h) => h.trim().toLowerCase() === this.hostname.trim().toLowerCase()
      )

    if (!hostAllowed) {
      if (rt.poller) {
        await rt.poller.stop().catch(() => {})
        rt.poller = null
      }
      rt.stateOverride = 'standby'
      rt.reason = `standby (pollerHosts does not include '${this.hostname}')`
    } else {
      rt.stateOverride = undefined
      rt.reason = undefined
      if (!rt.poller) {
        const getGhConfig = () => loadProjectConfig(proj.path).effective.github
        rt.poller = new ProjectPoller({
          projectId,
          coords: rt.coords,
          transport: rt.transport,
          store: rt.store,
          getConfig: getGhConfig,
          onQueued: () => boundRt.worker.kick(),
          onAlert: (a) => this.setAlert(projectId, a),
          onClearAlert: (id) => this.clearAlert(projectId, id),
          clock: this.opts.clock
        })
        rt.poller.start()
      } else {
        rt.poller.retune()
      }
    }

    // Resume any previously queued/in-progress records after boot or enable
    if (newlyCreated) {
      rt.worker.kick()
    }
  }

  async reconcileAll(): Promise<void> {
    for (const proj of this.opts.listProjects()) {
      try {
        await this.reconcileProject(proj.id)
      } catch (err) {
        console.error(`GitHub automation of ${proj.path} could not start:`, err instanceof Error ? err.message : err)
      }
    }
  }

  async removeProject(projectId: string): Promise<void> {
    await this.teardownProject(projectId)
    this.alertsByProject.delete(projectId)
    this.inactiveStatusByProject.delete(projectId)
  }

  /** Awaited by a live run. A rejection becomes a warning of that run and never fails it. */
  private async onMilestone(rt: ManagedProjectRuntime, event: MilestoneEvent): Promise<void> {
    if (this.stopped || this.runtimes.get(rt.projectId) !== rt) return
    // The settings may have changed since the last reconcile.
    const loaded = loadProjectConfig(rt.repoRoot)
    if (!effectiveGithubEnabled(loaded.effective.github, workflowNames(loaded.raw, BUILTIN_PRESETS))) return
    let outcome: SyncOutcome
    try {
      outcome = await rt.syncer.syncMilestone(event)
    } catch (err) {
      this.reportSyncError(rt, event.slug, err)
      throw err
    }
    if (outcome.skipped === 'push-blocked' || outcome.skipped === 'diverged') {
      throw new Error(
        `The branch of '${event.slug}' was not pushed to GitHub (${outcome.skipped}). See the alerts in the Workbench.`
      )
    }
  }

  private reportSyncError(rt: ManagedProjectRuntime, slug: string, err: unknown): void {
    if (this.stopped || this.runtimes.get(rt.projectId) !== rt) return
    this.setAlert(rt.projectId, {
      id: `github-sync-error-${rt.projectId}-${slug}`,
      severity: 'warning',
      source: 'automation',
      title: `GitHub gate sync failed for '${slug}'`,
      detail: err instanceof Error ? err.message : String(err)
    })
  }

  onBroadcast(event: SmartFlowsLiveEvent & { projectId: string }): void {
    if (this.stopped) return
    const rt = this.runtimes.get(event.projectId)
    if (!rt) return

    if (event.type === 'task-updated') {
      const idx = readIndex({ homeDir: this.opts.homeDir, parentRepoId: rt.parentRepoId })
      if (idx.entries.some((e) => e.slug === event.taskSlug)) {
        void rt.syncer
          .enqueue(event.taskSlug)
          .catch((err) => this.reportSyncError(rt, event.taskSlug, err))
      }
      rt.worker.kick()
    } else if (event.type === 'agent-run-finished') {
      rt.worker.kick()
    }
  }

  async countInFlightIssueTasks(projectId: string): Promise<number> {
    const rt = this.runtimes.get(projectId)
    if (!rt) return 0
    const idx = readIndex({ homeDir: this.opts.homeDir, parentRepoId: rt.parentRepoId })
    if (idx.entries.length === 0) return 0
    const { engine } = rt
    let count = 0
    for (const entry of idx.entries) {
      try {
        const st = await engine.getTaskStatus(entry.slug)
        if (st.state.inFlightRuns.length > 0) count += 1
      } catch {
        /* task dir may not exist yet */
      }
    }
    return count
  }

  /**
   * Re-derives actor and trigger strictly from GitHub (never trusting caller-supplied fields).
   * `pollerHosts` does NOT block this path; claim comments guard against multi-host races.
   */
  async submitTrigger(
    projectId: string,
    req: TriggerRequest
  ): Promise<{ httpStatus: 202 | 403 | 422; body: TriggerResponse }> {
    const rt = this.runtimes.get(projectId)
    if (!rt) {
      return { httpStatus: 403, body: { rejected: 'disabled' } }
    }

    const loaded = loadProjectConfig(rt.repoRoot)
    const cfg = loaded.effective.github
    if (!effectiveGithubEnabled(cfg, workflowNames(loaded.raw, BUILTIN_PRESETS))) {
      return { httpStatus: 403, body: { rejected: 'disabled' } }
    }

    let candidate: TriggerCandidate | null = null

    if (req.commentId !== undefined) {
      if (!cfg.triggers.slashCommand) {
        return { httpStatus: 403, body: { rejected: 'disabled' } }
      }
      const res = await rt.transport.api({
        method: 'GET',
        path: `/repos/${rt.coords.owner}/${rt.coords.name}/issues/comments/${req.commentId}`
      })
      if (res.status < 200 || res.status >= 300 || !res.json) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      const comment = res.json as RawGithubComment
      const commentIssueNum = parseIssueNumberFromUrl(comment.issue_url)
      if (
        commentIssueNum !== req.issueNumber ||
        !comment.body ||
        !matchesSlashCommand(comment.body, cfg.triggers.slashCommand) ||
        !comment.user?.login
      ) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      candidate = {
        triggerId: `comment:${comment.id}`,
        kind: 'comment',
        sourceId: comment.id,
        issueNumber: req.issueNumber,
        actor: comment.user.login,
        actorType: comment.user.type ?? 'Unknown',
        isPullRequest: Boolean(comment.html_url && comment.html_url.includes('/pull/')),
        createdAt: comment.created_at ?? new Date().toISOString()
      }
    } else if (req.eventId !== undefined) {
      if (!cfg.triggers.label) {
        return { httpStatus: 403, body: { rejected: 'disabled' } }
      }
      const res = await rt.transport.api({
        method: 'GET',
        path: `/repos/${rt.coords.owner}/${rt.coords.name}/issues/events/${req.eventId}`
      })
      if (res.status < 200 || res.status >= 300 || !res.json) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      const ev = res.json as RawGithubIssueEvent
      if (
        ev.event !== 'labeled' ||
        ev.label?.name !== cfg.triggers.label ||
        ev.issue?.number !== req.issueNumber ||
        !ev.actor?.login
      ) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      candidate = {
        triggerId: `label:${ev.id}`,
        kind: 'label',
        sourceId: ev.id,
        issueNumber: req.issueNumber,
        actor: ev.actor.login,
        actorType: ev.actor.type ?? 'Unknown',
        isPullRequest: Boolean(ev.issue?.pull_request),
        createdAt: ev.created_at ?? new Date().toISOString()
      }
    } else {
      // Fallback: paginate /issues/{n}/events and pick most recent matching `labeled` event
      if (!cfg.triggers.label) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      const matching: RawGithubIssueEvent[] = []
      let nextPath: string | undefined =
        `/repos/${rt.coords.owner}/${rt.coords.name}/issues/${req.issueNumber}/events?per_page=100`
      let pages = 0
      while (nextPath && pages < 10) {
        const res = await rt.transport.api({ method: 'GET', path: nextPath })
        if (res.status < 200 || res.status >= 300 || !Array.isArray(res.json)) break
        for (const ev of res.json as RawGithubIssueEvent[]) {
          if (
            ev.event === 'labeled' &&
            ev.label?.name === cfg.triggers.label &&
            ev.actor?.login
          ) {
            matching.push(ev)
          }
        }
        nextPath = res.link?.next ? normalizeNextLinkPath(res.link.next) : undefined
        pages += 1
      }
      if (matching.length === 0) {
        return { httpStatus: 422, body: { rejected: 'unattributable' } }
      }
      matching.sort((a, b) => b.id - a.id)
      const latest = matching[0]!
      candidate = {
        triggerId: `label:${latest.id}`,
        kind: 'label',
        sourceId: latest.id,
        issueNumber: req.issueNumber,
        actor: latest.actor!.login!,
        actorType: latest.actor?.type ?? 'Unknown',
        isPullRequest: Boolean(latest.issue?.pull_request),
        createdAt: latest.created_at ?? new Date().toISOString()
      }
    }

    const submitRes = await rt.worker.submitExternalTrigger(candidate)
    if ('rejected' in submitRes) {
      return { httpStatus: 403, body: submitRes }
    }
    return { httpStatus: 202, body: submitRes }
  }

  async retrySync(projectId: string, slug: string): Promise<SyncOutcome> {
    const rt = this.runtimes.get(projectId)
    if (!rt) {
      return { synced: false, skipped: 'not-github-task' }
    }
    return rt.syncer.enqueue(slug, { force: true })
  }

  async removeTask(projectId: string, slug: string): Promise<RemoveTaskWorktreeResult> {
    const proj = this.opts.listProjects().find((p) => p.id === projectId)
    if (!proj) {
      return { ok: true, removed: false }
    }
    const parentRepoId = computeRepoId(proj.path)
    const res = await removeTaskWorktree({
      primaryRepoRoot: proj.path,
      homeDir: this.opts.homeDir,
      parentRepoId,
      slug,
      gitExec: await gitForWorktreeRemoval({
        engine: this.opts.getEngineForProject(projectId).engine,
        homeDir: this.opts.homeDir,
        slug,
        gitAsync: this.opts.gitAsync
      })
    })

    if (!res.ok) {
      this.setAlert(projectId, {
        id: `github-worktree-dirty-${projectId}-${slug}`,
        severity: 'warning',
        source: 'automation',
        title: `Could not remove worktree '${slug}'`,
        detail: res.detail
      })
      return res
    }

    this.clearAlert(projectId, `github-worktree-dirty-${projectId}-${slug}`)
    const rt = this.runtimes.get(projectId)
    if (rt) {
      await rt.store.update((s) => {
        for (const [issueKey, rec] of Object.entries(s.issues)) {
          if (rec.slug === slug) {
            setIssueStage(s, issueKey, 'closed')
          }
        }
      })
    }
    return res
  }

  getStatus(projectId: string): GithubProjectStatus {
    const rt = this.runtimes.get(projectId)
    if (!rt) {
      const inactive = this.inactiveStatusByProject.get(projectId)
      return {
        projectId,
        state: inactive?.state ?? 'disabled',
        ...(inactive?.reason ? { reason: inactive.reason } : {}),
        ...(inactive?.repo ? { repo: inactive.repo } : {}),
        hostname: this.hostname,
        queuedCount: 0
      }
    }

    const st = rt.store.read()
    const queuedCount = Object.values(st.issues).filter((r) => r.stage === 'queued').length
    const pollerSnap = rt.poller?.status()

    return {
      projectId,
      state: rt.stateOverride ?? pollerSnap?.state ?? 'polling',
      ...(rt.reason ? { reason: rt.reason } : pollerSnap?.lastError ? { reason: pollerSnap.lastError } : {}),
      repo: rt.coords.fullName,
      hostname: this.hostname,
      ...(pollerSnap?.lastPollAt ? { lastPollAt: pollerSnap.lastPollAt } : {}),
      ...(pollerSnap?.nextPollAt ? { nextPollAt: pollerSnap.nextPollAt } : {}),
      ...(pollerSnap?.backoffUntil ? { backoffUntil: pollerSnap.backoffUntil } : {}),
      queuedCount
    }
  }

  getAutomationAlerts(projectId: string): DoctorAlert[] {
    const alerts = [...(this.alertsByProject.get(projectId)?.values() ?? [])]
    try {
      const { engine } = this.opts.getEngineForProject(projectId)
      for (const warn of engine.getWorktreeIndexWarnings()) {
        alerts.push({
          id: `github-missing-worktree-${projectId}-${warn.slice(0, 24)}`,
          severity: 'warning',
          source: 'automation',
          title: 'Missing external worktree pruned from index',
          detail: warn
        })
      }
    } catch {
      /* ignore */
    }
    return alerts
  }

  /**
   * Test / deterministic driver helpers.
   */
  async tickProjectNow(projectId: string): Promise<void> {
    const rt = this.runtimes.get(projectId)
    if (!rt?.poller) return
    await rt.poller.tickOnce()
  }

  async waitForProjectIdle(projectId: string): Promise<void> {
    const rt = this.runtimes.get(projectId)
    if (!rt) return
    await rt.worker.waitForIdle()
    await rt.syncer.waitForAll()
  }

  getProjectStoreForTest(projectId: string): GithubStateStore | undefined {
    return this.runtimes.get(projectId)?.store
  }

  async stopAll(): Promise<void> {
    this.stopped = true
    const runtimes = [...this.runtimes.values()]
    for (const rt of runtimes) {
      rt.syncer.stop()
      rt.engine.setMilestoneHandler(undefined)
    }
    await Promise.allSettled(
      runtimes.map(async (rt) => {
        await rt.poller?.stop()
        await rt.worker.stop()
      })
    )
    // Wait up to 5s for in-progress state writes to flush cleanly
    const flushAll = Promise.allSettled(runtimes.map((rt) => rt.store.flush()))
    await Promise.race([
      flushAll,
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, 5000)
        t.unref?.()
      })
    ])
  }
}

/**
 * Lazy factory used by `smartflows serve`.
 * Returns `null` when zero registered projects have `effectiveGithubEnabled`,
 * ensuring a disabled setup allocates no manager, no timers, and no directories.
 */
export function createGithubManagerIfNeeded(
  opts: GithubPollerManagerOptions,
  forceCreate = false
): GithubPollerManager | null {
  if (!forceCreate) {
    const anyEnabled = opts.listProjects().some((p) => {
      try {
        const loaded = loadProjectConfig(p.path)
        return effectiveGithubEnabled(loaded.effective.github, workflowNames(loaded.raw, BUILTIN_PRESETS))
      } catch {
        return false
      }
    })
    if (!anyEnabled) return null
  }
  return new GithubPollerManager(opts)
}
