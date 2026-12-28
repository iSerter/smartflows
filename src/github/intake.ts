import fs from 'node:fs'
import path from 'node:path'
import { loadProjectConfig } from '../engine/configLoader'
import {
  branchExists,
  ensureTaskWorktree,
  readIndex,
  type GitAsyncRunner
} from '../engine/taskWorktrees'
import { writeJsonAtomic } from '../engine/utils'
import type { SmartFlowsEngine } from '../engine/workflows'
import type { GithubConfig } from '../schemas/config'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveWorkflow
} from '../schemas/presets'
import {
  choiceFromLegacyPreset,
  defaultWorkflowName,
  workflowNames,
  type WorkflowChoice
} from '../schemas/workflowLayers'
import type { DoctorAlert } from '../schemas/wireTypes'
import { paginateGhApi } from './ghTransport'
import { renderClaimComment, renderIssueBrief, renderQueuedNote, parseClaimMarker } from './render'
import { resolveDefaultBranch } from './repoCoords'
import { pruneIntakeWindow, setIssueStage, type GithubStateStore } from './state'
import {
  classifyCandidates,
  deriveSlugBase,
  isActorAllowed,
  isAuthorAllowed,
  nextFreeSlug,
  type RawGithubIssueEvent
} from './triggers'
import {
  GhTransportError,
  GithubIntakeProvenanceSchema,
  type GhTransport,
  type IssueRecord,
  type RepoCoords,
  type TriggerCandidate
} from './types'

const ACTIVE_INTAKE_STAGES = new Set([
  'queued',
  'claimed',
  'snapshotted',
  'worktree-ready',
  'task-created'
])

const DEFAULT_MAX_EVENT_PAGES = 50

function extractIssueLabelNames(
  labels: Array<{ name?: string } | string> | undefined
): Set<string> {
  const out = new Set<string>()
  if (!Array.isArray(labels)) return out
  for (const item of labels) {
    const name = typeof item === 'string' ? item : item?.name
    if (typeof name === 'string' && name.length > 0) {
      out.add(name)
    }
  }
  return out
}

export interface IntakeWorkerOptions {
  projectId: string
  parentEngine: SmartFlowsEngine
  primaryRepoRoot: string
  parentRepoId: string
  homeDir: string
  coords: RepoCoords
  transport: GhTransport
  store: GithubStateStore
  getConfig: () => GithubConfig
  onAlert: (alert: DoctorAlert) => void
  onClearAlert?: (alertId: string) => void
  countInFlightIssueTasks: () => Promise<number>
  clock?: () => number
  gitExec?: GitAsyncRunner
  /** Maximum pages to read from `/issues/{n}/events` before treating the read as incomplete. */
  maxEventPages?: number
  /** Shows a planning batch as running from its start until its end. */
  trackOperation?: (slug: string, action: string) => { end(): void }
  /** Test-only hook invoked after a stage is persisted to simulate crash mid-intake. */
  afterStagePersist?: (stage: string, issueNumber: number) => void
}

export class IntakeWorker {
  private readonly opts: IntakeWorkerOptions
  private readonly clock: () => number
  private stopped = false
  private abortController = new AbortController()
  private drainPromise: Promise<void> | null = null
  private rerunRequested = false
  private writeQueue: Promise<unknown> = Promise.resolve()
  private readonly activeRunPromises = new Set<Promise<void>>()

  constructor(opts: IntakeWorkerOptions) {
    this.opts = opts
    this.clock = opts.clock ?? (() => Date.now())
  }

  private serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.writeQueue.then(() => fn())
    this.writeQueue = task.catch(() => undefined)
    return task
  }

  kick(): void {
    if (this.stopped) return
    if (this.drainPromise) {
      this.rerunRequested = true
      return
    }
    this.drainPromise = this.drainLoop().finally(() => {
      this.drainPromise = null
    })
  }

  async waitForIdle(): Promise<void> {
    while (this.drainPromise || this.activeRunPromises.size > 0) {
      if (this.drainPromise) {
        await this.drainPromise.catch(() => {})
      }
      if (this.activeRunPromises.size > 0) {
        await Promise.allSettled([...this.activeRunPromises])
      }
    }
  }

  async stop(): Promise<void> {
    this.stopped = true
    if (!this.abortController.signal.aborted) {
      this.abortController.abort()
    }
    if (this.drainPromise) {
      await this.drainPromise.catch(() => {})
    }
  }

  private async drainLoop(): Promise<void> {
    do {
      this.rerunRequested = false
      await this.drainOnce(this.abortController.signal)
    } while (this.rerunRequested && !this.stopped)
  }

  /**
   * Shared entry point used by `/api/github/trigger` (via manager).
   * Enforces the exact same allowlist, dedupe, queue, caps, and claim pipeline as the poller.
   */
  async submitExternalTrigger(
    candidate: TriggerCandidate
  ): Promise<
    | { queued: true; slug?: string; deduplicated: boolean }
    | { rejected: 'actor' | 'author' | 'disabled' }
  > {
    const cfg = this.opts.getConfig()
    if (!cfg.enabled) {
      return { rejected: 'disabled' }
    }

    const nowIso = new Date(this.clock()).toISOString()
    let outcome:
      | { queued: true; slug?: string; deduplicated: boolean }
      | { rejected: 'actor' | 'author' | 'disabled' } = {
      queued: true,
      deduplicated: true
    }

    await this.opts.store.update((s) => {
      const existingByTrigger = s.processedTriggers[candidate.triggerId]
      if (existingByTrigger) {
        if (existingByTrigger.outcome === 'rejected-actor') {
          outcome = { rejected: 'actor' }
        } else if (existingByTrigger.outcome === 'rejected-author') {
          outcome = { rejected: 'author' }
        } else {
          const existingIssue = s.issues[String(candidate.issueNumber)]
          outcome = {
            queued: true,
            ...(existingIssue?.slug ? { slug: existingIssue.slug } : {}),
            deduplicated: true
          }
        }
        return
      }

      const classified = classifyCandidates([candidate], s, cfg)
      const first = classified[0]
      if (!first) {
        const existingIssue = s.issues[String(candidate.issueNumber)]
        outcome = {
          queued: true,
          ...(existingIssue?.slug ? { slug: existingIssue.slug } : {}),
          deduplicated: true
        }
        return
      }

      s.processedTriggers[candidate.triggerId] = { at: nowIso, outcome: first.outcome }

      if (first.outcome === 'rejected-actor' || first.outcome === 'not-a-trigger') {
        outcome = { rejected: 'actor' }
        return
      }

      if (first.outcome === 'duplicate-issue') {
        const existingIssue = s.issues[String(candidate.issueNumber)]
        outcome = {
          queued: true,
          ...(existingIssue?.slug ? { slug: existingIssue.slug } : {}),
          deduplicated: true
        }
        return
      }

      s.issues[String(candidate.issueNumber)] = {
        triggerId: candidate.triggerId,
        actor: candidate.actor,
        stage: 'queued',
        queuedAt: nowIso
      }
      outcome = { queued: true, deduplicated: false }
    })

    if ('queued' in outcome && !outcome.deduplicated) {
      this.kick()
    }
    return outcome
  }

  async drain(signal?: AbortSignal): Promise<void> {
    if (this.stopped || signal?.aborted) return
    if (this.drainPromise) {
      await this.drainPromise.catch(() => {})
      if (this.stopped || signal?.aborted) return
    }
    const run = this.drainOnce(signal)
    const tracked = run.catch(() => {}).finally(() => {
      if (this.drainPromise === tracked) {
        this.drainPromise = null
      }
    })
    this.drainPromise = tracked
    await run
  }

  private async drainOnce(signal?: AbortSignal): Promise<void> {
    if (this.stopped || signal?.aborted) return

    const initialState = this.opts.store.read()
    const pendingEntries = Object.entries(initialState.issues)
      .filter(([, rec]) => ACTIVE_INTAKE_STAGES.has(rec.stage))
      .sort((a, b) => a[1].queuedAt.localeCompare(b[1].queuedAt))

    for (const [issueKey] of pendingEntries) {
      if (this.stopped || signal?.aborted) break
      const issueNumber = parseInt(issueKey, 10)
      if (!Number.isFinite(issueNumber)) continue

      const blockedByCap = await this.processOne(issueNumber, signal)
      if (blockedByCap) {
        // Stop draining remaining queued records until a slot/hour window opens
        break
      }
    }
  }

  private workflowAlertId(issueNumber: number): string {
    return `github-workflow-${this.opts.projectId}-${issueNumber}`
  }

  private checkWorkflowChoice(
    choice: WorkflowChoice
  ): { ok: true } | { ok: false; name: string; reason: string; validNames: string[] } {
    const loaded = loadProjectConfig(this.opts.parentEngine.configRoot)
    const validNames = workflowNames(loaded.raw, BUILTIN_PRESETS)
    try {
      resolveWorkflow(loaded.raw, choice)
      return { ok: true }
    } catch (err) {
      if (err instanceof UnknownWorkflowError) {
        return {
          ok: false,
          name: err.workflowName,
          reason: `Unknown workflow '${err.workflowName}'`,
          validNames: err.validNames
        }
      }
      if (err instanceof WorkflowUnavailableError) {
        return {
          ok: false,
          name: err.workflowName,
          reason: err.reason,
          validNames
        }
      }
      const name = choice ?? defaultWorkflowName(loaded.raw)
      return {
        ok: false,
        name,
        reason: err instanceof Error ? err.message : String(err),
        validNames
      }
    }
  }

  private async selectWorkflowForIssue(
    issueNumber: number,
    issueLabels: Array<{ name?: string } | string> | undefined,
    cfg: GithubConfig,
    signal?: AbortSignal
  ): Promise<{ ok: true; choice: WorkflowChoice } | { ok: false; reason: string }> {
    const currentLabels = extractIssueLabelNames(issueLabels)
    const activeMappedLabels = new Set<string>()
    for (const label of currentLabels) {
      if (Object.hasOwn(cfg.workflowLabels, label)) {
        activeMappedLabels.add(label)
      }
    }

    if (activeMappedLabels.size > 0) {
      let eventsRes
      try {
        eventsRes = await paginateGhApi<RawGithubIssueEvent>(
          this.opts.transport,
          `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/events?per_page=100`,
          {
            maxPages: this.opts.maxEventPages ?? DEFAULT_MAX_EVENT_PAGES,
            signal
          }
        )
      } catch (err) {
        if (signal?.aborted || (err instanceof GhTransportError && err.kind === 'aborted')) {
          throw err
        }
        return {
          ok: false,
          reason: err instanceof Error ? err.message : String(err)
        }
      }

      if (!eventsRes.ok) {
        const detail =
          eventsRes.reason === 'too-many-pages'
            ? `more than ${eventsRes.pages} pages of events`
            : eventsRes.reason === 'http-error'
              ? `HTTP ${eventsRes.status}`
              : 'unexpected response format'
        return { ok: false, reason: detail }
      }

      // GitHub returns oldest events first; record the latest `labeled` event per active mapped label.
      const latestByLabel = new Map<string, { ev: RawGithubIssueEvent; order: number }>()
      for (let i = 0; i < eventsRes.items.length; i++) {
        const ev = eventsRes.items[i]!
        if (ev.event !== 'labeled') continue
        const labelName = ev.label?.name
        if (!labelName || !activeMappedLabels.has(labelName)) continue
        latestByLabel.set(labelName, { ev, order: i })
      }

      let winner: { label: string; order: number } | undefined
      for (const [labelName, entry] of latestByLabel) {
        const actor = entry.ev.actor
        if (actor?.type !== 'User' || !actor.login || !isActorAllowed(actor.login, cfg)) {
          continue
        }
        if (!winner || entry.order > winner.order) {
          winner = { label: labelName, order: entry.order }
        }
      }

      if (winner && Object.hasOwn(cfg.workflowLabels, winner.label)) {
        return { ok: true, choice: cfg.workflowLabels[winner.label]! }
      }
    }

    if (cfg.workflow) {
      return { ok: true, choice: cfg.workflow }
    }
    if (cfg.preset) {
      const raw = loadProjectConfig(this.opts.parentEngine.configRoot).raw
      return { ok: true, choice: choiceFromLegacyPreset(raw, cfg.preset) }
    }
    return { ok: true, choice: null }
  }

  private async requeueWithWorkflowAlert(
    issueNumber: number,
    alert: Omit<DoctorAlert, 'id' | 'severity' | 'source'>
  ): Promise<false> {
    await this.opts.store.update((s) => {
      const cur = s.issues[String(issueNumber)]
      if (cur) {
        cur.stage = 'queued'
        delete cur.workflow
      }
    })
    this.opts.onAlert({
      id: this.workflowAlertId(issueNumber),
      severity: 'warning',
      source: 'automation',
      ...alert
    })
    return false
  }

  /**
   * Processes one issue record through stages 0..7.
   * Returns `true` if halted due to hourly or concurrency cap.
   */
  private async processOne(issueNumber: number, signal?: AbortSignal): Promise<boolean> {
    const cfg = this.opts.getConfig()
    const nowMs = this.clock()
    const nowIso = new Date(nowMs).toISOString()

    const state0 = this.opts.store.read()
    let rec: IssueRecord | undefined = state0.issues[String(issueNumber)]
    if (!rec || !ACTIVE_INTAKE_STAGES.has(rec.stage)) {
      return false
    }

    // ── Stage 0: Rate & concurrency caps (checked while queued) ────────
    if (rec.stage === 'queued') {
      const pruned = structuredClone(state0)
      pruneIntakeWindow(pruned, nowMs)
      const hourlyCount = pruned.intakeTimestamps.length
      const inFlightCount = await this.opts.countInFlightIssueTasks()
      if (
        hourlyCount >= cfg.maxIntakesPerHour ||
        inFlightCount >= cfg.maxConcurrentIssueTasks
      ) {
        if (!rec.queuedNoteCommentId && !rec.githubPostingDisabled) {
          const noteRes = await this.serializeWrite(() =>
            this.opts.transport.api(
              {
                method: 'POST',
                path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/comments`,
                body: { body: renderQueuedNote({ issueNumber, slug: rec?.slug }) }
              },
              signal
            )
          )
          if (noteRes.status === 201 || noteRes.status === 200) {
            const commentId = (noteRes.json as { id?: number } | null)?.id
            if (typeof commentId === 'number') {
              await this.opts.store.update((s) => {
                const cur = s.issues[String(issueNumber)]
                if (cur) cur.queuedNoteCommentId = commentId
              })
            }
          }
        }
        return true
      }
    }

    // ── Stage 1: Fetch issue & author allowlist check ──────────────────
    const issueRes = await this.opts.transport.api(
      {
        method: 'GET',
        path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}`
      },
      signal
    )

    if (issueRes.status === 404 || issueRes.status === 410) {
      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'closed', { githubPostingDisabled: true })
      })
      this.opts.onAlert({
        id: `github-issue-gone-${this.opts.projectId}-${issueNumber}`,
        severity: 'warning',
        source: 'automation',
        title: `GitHub issue #${issueNumber} is no longer accessible (HTTP ${issueRes.status})`,
        detail: `Stopped GitHub intake/posting for issue #${issueNumber} in ${this.opts.coords.fullName}.`
      })
      return false
    }

    if (issueRes.status < 200 || issueRes.status >= 300) {
      throw new Error(`Failed to fetch issue #${issueNumber} (HTTP ${issueRes.status})`)
    }

    const issue = issueRes.json as {
      number: number
      title: string
      body?: string | null
      html_url: string
      user?: { login?: string; type?: string }
      labels?: Array<{ name?: string } | string>
      pull_request?: unknown
    }

    if (issue.pull_request) {
      await this.opts.store.update((s) => {
        const cur = s.issues[String(issueNumber)]
        if (cur) {
          s.processedTriggers[cur.triggerId] = { at: nowIso, outcome: 'not-a-trigger' }
          cur.stage = 'closed'
        }
      })
      return false
    }

    const authorLogin = issue.user?.login ?? ''
    if (!isAuthorAllowed(authorLogin, cfg)) {
      await this.opts.store.update((s) => {
        const cur = s.issues[String(issueNumber)]
        if (cur) {
          s.processedTriggers[cur.triggerId] = { at: nowIso, outcome: 'rejected-author' }
          cur.stage = 'closed'
        }
      })
      this.opts.onAlert({
        id: `github-rejected-author-${this.opts.projectId}-${issueNumber}`,
        severity: 'info',
        source: 'automation',
        title: `Ignored issue #${issueNumber}: author @${authorLogin || 'unknown'} is not in allowedActors`,
        detail: `github.requireAllowlistedAuthor is enabled, so issue #${issueNumber} triggered by @${rec.actor} was skipped without posting to GitHub.`
      })
      return false
    }

    // ── Stage 1.5: Workflow selection & validation ─────────────────────
    if (rec.workflow === undefined) {
      const selected = await this.selectWorkflowForIssue(issueNumber, issue.labels, cfg, signal)
      if (!selected.ok) {
        return this.requeueWithWorkflowAlert(issueNumber, {
          title: `Could not read label events for GitHub issue #${issueNumber}`,
          detail: `Workflow selection for issue #${issueNumber} could not read all label events (${selected.reason}). The issue remains queued.`
        })
      }
      const checked = this.checkWorkflowChoice(selected.choice)
      if (!checked.ok) {
        return this.requeueWithWorkflowAlert(issueNumber, {
          title: `GitHub issue #${issueNumber} cannot use workflow '${checked.name}'`,
          detail: `${checked.reason}. Valid workflows: ${checked.validNames.join(', ')}.`
        })
      }
      await this.opts.store.update((s) => {
        const cur = s.issues[String(issueNumber)]
        if (cur) cur.workflow = selected.choice
      })
      this.opts.onClearAlert?.(this.workflowAlertId(issueNumber))
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    // ── Stage 2: Multi-host claim protocol ─────────────────────────────
    if (rec.stage === 'queued') {
      let ghLogin = this.opts.store.read().ghLogin
      if (!ghLogin) {
        const me = await this.opts.transport.api({ method: 'GET', path: '/user' }, signal)
        if (me.status >= 200 && me.status < 300) {
          const login = (me.json as { login?: string } | null)?.login
          if (login) {
            ghLogin = login
            await this.opts.store.update((s) => {
              s.ghLogin = login
            })
          }
        }
      }

      const stForClaim = this.opts.store.read()
      const curRec = stForClaim.issues[String(issueNumber)]!
      let myClaimId = curRec.claimCommentId

      if (!myClaimId) {
        const claimRes = await this.serializeWrite(() =>
          this.opts.transport.api(
            {
              method: 'POST',
              path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/comments`,
              body: {
                body: renderClaimComment({
                  issue: issueNumber,
                  instanceId: stForClaim.instanceId,
                  triggerId: curRec.triggerId
                })
              }
            },
            signal
          )
        )
        if (claimRes.status === 404 || claimRes.status === 410) {
          await this.opts.store.update((s) => {
            setIssueStage(s, issueNumber, 'closed', { githubPostingDisabled: true })
          })
          return false
        }
        if (claimRes.status < 200 || claimRes.status >= 300) {
          throw new Error(`Failed to post claim comment on #${issueNumber} (HTTP ${claimRes.status})`)
        }
        const cid = (claimRes.json as { id?: number } | null)?.id
        if (typeof cid !== 'number') {
          throw new Error(`Claim comment response on #${issueNumber} missing comment id`)
        }
        myClaimId = cid
        await this.opts.store.update((s) => {
          const c = s.issues[String(issueNumber)]
          if (c) c.claimCommentId = cid
        })
      }

      // Paginate issue comments and pick lowest claim ID authored by authenticated ghLogin
      const commentsRes = await paginateGhApi<{
        id?: number
        body?: string
        user?: { login?: string }
      }>(
        this.opts.transport,
        `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/comments?per_page=100`,
        { maxPages: 20, signal }
      )
      const validClaims: number[] = []
      for (const comment of commentsRes.items) {
        if (typeof comment.id !== 'number' || !comment.body) continue
        if (ghLogin && comment.user?.login?.toLowerCase() !== ghLogin.toLowerCase()) continue
        const parsed = parseClaimMarker(comment.body)
        if (parsed && parsed.issue === issueNumber) {
          validClaims.push(comment.id)
        }
      }

      const winnerId = validClaims.length > 0 ? Math.min(...validClaims) : myClaimId
      if (winnerId !== myClaimId) {
        await this.serializeWrite(() =>
          this.opts.transport.api(
            {
              method: 'DELETE',
              path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${myClaimId}`
            },
            signal
          )
        ).catch(() => {})

        await this.opts.store.update((s) => {
          const c = s.issues[String(issueNumber)]
          if (c) {
            s.processedTriggers[c.triggerId] = { at: nowIso, outcome: 'lost-claim' }
            c.stage = 'closed'
          }
        })
        return false
      }

      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'claimed')
      })
      this.opts.afterStagePersist?.('claimed', issueNumber)
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    // ── Stage 3: Snapshot issue + optional triggering comment ──────────
    // Note: on crash resume from snapshotted/worktree-ready, re-fetches at intake time.
    let triggerCommentBody: string | undefined
    if (rec.triggerId.startsWith('comment:')) {
      const commentId = rec.triggerId.slice('comment:'.length)
      const cRes = await this.opts.transport.api(
        {
          method: 'GET',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${commentId}`
        },
        signal
      )
      if (cRes.status >= 200 && cRes.status < 300) {
        const rawBody = (cRes.json as { body?: string } | null)?.body
        if (typeof rawBody === 'string') triggerCommentBody = rawBody
      }
    }

    const brief = renderIssueBrief({
      title: issue.title ?? `Issue #${issueNumber}`,
      issueUrl: issue.html_url,
      actor: rec.actor,
      capturedAt: nowIso,
      body: issue.body ?? '',
      triggerComment: triggerCommentBody
    })

    if (rec.stage === 'claimed') {
      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'snapshotted')
      })
      this.opts.afterStagePersist?.('snapshotted', issueNumber)
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    // ── Stage 4 & 5: Allocate collision-free slug/branch & worktree ────
    const parentConfig = this.opts.parentEngine.getProjectConfig()
    let slug = rec.slug
    if (!slug) {
      const baseSlug = deriveSlugBase(issueNumber, issue.title ?? '')
      const existingIndexSlugs = new Set(
        readIndex({ homeDir: this.opts.homeDir, parentRepoId: this.opts.parentRepoId }).entries.map(
          (e) => e.slug
        )
      )
      const isTakenLocal = (candidate: string): boolean => {
        if (existingIndexSlugs.has(candidate)) return true
        const primaryTaskDir = path.join(
          this.opts.primaryRepoRoot,
          parentConfig.tasksDir,
          candidate
        )
        return fs.existsSync(primaryTaskDir)
      }

      // Check local tasks, index, AND local/remote branches
      const tried = new Set<string>()
      while (true) {
        const candidate = nextFreeSlug(baseSlug, (s) => tried.has(s) || isTakenLocal(s))
        const candidateBranch = `${cfg.branchPrefix}${candidate}`
        const takenBranch = await branchExists({
          primaryRepoRoot: this.opts.primaryRepoRoot,
          remote: cfg.remote,
          branch: candidateBranch,
          signal,
          gitExec: this.opts.gitExec
        })
        if (!takenBranch) {
          slug = candidate
          break
        }
        tried.add(candidate)
      }

      await this.opts.store.update((s) => {
        const c = s.issues[String(issueNumber)]
        if (c) c.slug = slug
      })
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    const branch = `${cfg.branchPrefix}${slug}`
    let baseBranch = cfg.baseBranch ?? this.opts.store.read().defaultBranch
    if (!baseBranch) {
      baseBranch = await resolveDefaultBranch(this.opts.transport, this.opts.coords, signal)
      await this.opts.store.update((s) => {
        s.defaultBranch = baseBranch!
      })
    }

    if (rec.stage !== 'task-created') {
      const checkedBeforeWorktree = this.checkWorkflowChoice(rec.workflow ?? null)
      if (!checkedBeforeWorktree.ok) {
        return this.requeueWithWorkflowAlert(issueNumber, {
          title: `GitHub issue #${issueNumber} cannot use workflow '${checkedBeforeWorktree.name}'`,
          detail: `${checkedBeforeWorktree.reason}. Valid workflows: ${checkedBeforeWorktree.validNames.join(', ')}.`
        })
      }
      this.opts.onClearAlert?.(this.workflowAlertId(issueNumber))
    }

    const wtEntry = await ensureTaskWorktree({
      primaryRepoRoot: this.opts.primaryRepoRoot,
      homeDir: this.opts.homeDir,
      parentRepoId: this.opts.parentRepoId,
      slug,
      branch,
      remote: cfg.remote,
      baseBranch,
      issueNumber,
      signal,
      gitExec: this.opts.gitExec
    })

    if (rec.stage === 'snapshotted') {
      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'worktree-ready', { slug })
      })
      this.opts.afterStagePersist?.('worktree-ready', issueNumber)
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    // ── Stage 6: Create task via parent facade & write provenance ──────
    const wtTaskDir = path.join(wtEntry.worktreeDir, parentConfig.tasksDir, slug)
    const manifestPath = path.join(wtTaskDir, 'data', 'manifest.json')

    if (!fs.existsSync(manifestPath)) {
      await this.opts.parentEngine.createTask({
        slug,
        workflow: rec.workflow ?? null,
        briefContent: brief.markdown,
        allowIndexedWorktree: true
      })
    }

    const provenancePath = path.join(wtTaskDir, 'data', '00-github-intake.json')
    if (!fs.existsSync(provenancePath)) {
      const provenance = GithubIntakeProvenanceSchema.parse({
        repo: this.opts.coords.fullName,
        issueNumber,
        issueUrl: issue.html_url,
        triggerId: rec.triggerId,
        actor: rec.actor,
        author: authorLogin || rec.actor,
        capturedAt: nowIso,
        titleSha256: brief.titleSha256,
        bodySha256: brief.bodySha256,
        baseBranch: wtEntry.baseBranch,
        baseSha: wtEntry.baseSha
      })
      writeJsonAtomic(provenancePath, provenance)
    }

    if (rec.stage === 'worktree-ready') {
      await this.opts.store.update((s) => {
        pruneIntakeWindow(s, nowMs)
        s.intakeTimestamps.push(nowIso)
        const c = s.issues[String(issueNumber)]
        if (c) {
          s.processedTriggers[c.triggerId] = { at: nowIso, outcome: 'ingested' }
          c.stage = 'task-created'
        }
      })
      this.opts.afterStagePersist?.('task-created', issueNumber)
      rec = this.opts.store.read().issues[String(issueNumber)]!
    }

    // ── Stage 7: Launch planning batch outside store mutex ─────────────
    if (rec.stage === 'task-created') {
      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'running')
      })
      this.opts.afterStagePersist?.('running', issueNumber)

      const operation = this.opts.trackOperation?.(slug, 'plan')
      const runPromise = this.opts.parentEngine
        .runPlanBatch({
          slug,
          includeWorkingTree: false
        })
        .then(() => undefined)
        .catch((err) => {
          this.opts.onAlert({
            id: `github-run-error-${this.opts.projectId}-${slug}`,
            severity: 'warning',
            source: 'automation',
            title: `Planning run failed for GitHub task '${slug}'`,
            detail: err instanceof Error ? err.message : String(err)
          })
        })
        .finally(() => {
          operation?.end()
          this.activeRunPromises.delete(runPromise)
          this.kick()
        })

      this.activeRunPromises.add(runPromise)
    }

    return false
  }
}

export { GhTransportError }
