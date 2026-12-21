import { execFile as nodeExecFile } from 'node:child_process'
import path from 'node:path'
import { commitTaskDirectory, type GitExecSync } from '../engine/gitPolicy'
import { readIndex, type GitAsyncRunner } from '../engine/taskWorktrees'
import { sha256FileIfExists, sha256Text } from '../engine/utils'
import type { SmartFlowsEngine } from '../engine/workflows'
import type { GithubConfig } from '../schemas/config'
import type { DoctorAlert, TaskLifecycleBadge } from '../schemas/wireTypes'
import {
  buildDeepLink,
  hasStatusMarker,
  renderGatePing,
  renderPrBody,
  renderPrTitle,
  renderStatusComment
} from './render'
import { setIssueStage, type GithubStateStore } from './state'
import type { GhTransport, IssueRecord, RepoCoords } from './types'

export const HUMAN_GATE_BADGES = new Set<TaskLifecycleBadge>([
  'NEEDS_CLARIFICATION',
  'WORKBENCH_READY',
  'CONFLICT',
  'MASTER_VERIFIED'
])

export const TERMINAL_BADGES = new Set<TaskLifecycleBadge>([
  'APPROVED',
  'COMPLETED',
  'CANCELLED',
  'SPLIT_COMPLETE'
])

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
      suggestions: Array<{ id: string; status?: string; sha256?: string }>
      suggestionReviews: Array<{ id: string; sha256?: string }>
      masterReviews: Array<{ id: string; sha256?: string }>
    }
    state: {
      badge: TaskLifecycleBadge
      unansweredClarificationsCount: number
    }
  },
  taskDir: string
): string {
  const briefSha = sha256FileIfExists(path.join(taskDir, '00-task-brief.md')) ?? ''
  const clarSha = sha256FileIfExists(path.join(taskDir, 'data', '00-clarifications.json')) ?? ''
  const masterSha = sha256FileIfExists(path.join(taskDir, '02-master-plan.md')) ?? ''

  const activeSuggestionIds = status.manifest.suggestions
    .filter((s) => s.status !== 'inactive')
    .map((s) => `${s.id}:${s.sha256 ?? ''}`)
    .sort()
    .join(',')

  const reviewIds = [
    ...status.manifest.suggestionReviews.map((r) => `sr:${r.id}:${r.sha256 ?? ''}`),
    ...status.manifest.masterReviews.map((r) => `mr:${r.id}:${r.sha256 ?? ''}`)
  ]
    .sort()
    .join(',')

  const payload = [
    status.state.badge,
    briefSha,
    clarSha,
    String(status.state.unansweredClarificationsCount),
    activeSuggestionIds,
    reviewIds,
    masterSha
  ].join('|')

  return sha256Text(payload)
}

function badgeReasonText(badge: TaskLifecycleBadge): string {
  switch (badge) {
    case 'NEEDS_CLARIFICATION':
      return 'Planning paused on clarifying questions. Answer them in the Workbench to continue.'
    case 'WORKBENCH_READY':
      return 'Blind plan suggestions and cross-reviews are ready in the Workbench.'
    case 'CONFLICT':
      return 'A concurrent edit conflict on 02-master-plan.md needs resolution in the Workbench.'
    case 'MASTER_VERIFIED':
      return 'Master plan passed headings, ledger, and review passes; ready for human approval.'
    case 'APPROVED':
      return 'Master plan has been approved.'
    case 'SPLIT_COMPLETE':
      return 'Master plan approved and decomposed into execution tasks.'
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

/**
 * Idempotent, coalesced gate syncer (§3.6).
 * NEVER acquires `withTaskLock`; all mutable sync metadata is persisted in `GithubStateStore`.
 */
export class GateSyncer {
  private readonly opts: GateSyncerOptions
  private readonly gitAsync: GitAsyncRunner
  private readonly perSlugActive = new Map<string, Promise<SyncOutcome>>()
  private readonly perSlugRerun = new Set<string>()
  private writeQueue: Promise<unknown> = Promise.resolve()

  constructor(opts: GateSyncerOptions) {
    this.opts = opts
    this.gitAsync = opts.gitAsync ?? defaultGitAsync
  }

  private serializeWrite<T>(fn: () => Promise<T>): Promise<T> {
    const task = this.writeQueue.then(() => fn())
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
    if (this.perSlugActive.size > 0) {
      await Promise.allSettled([...this.perSlugActive.values()])
    }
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
  }): Promise<{ commentId?: number; gone?: boolean }> {
    // 1. Try PATCH if we already know the comment ID
    if (params.existingCommentId) {
      const patchRes = await this.serializeWrite(() =>
        this.opts.transport.api({
          method: 'PATCH',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${params.existingCommentId}`,
          body: { body: params.body }
        })
      )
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
      const listRes = await this.opts.transport.api({ method: 'GET', path: nextPath })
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
          const patchRes = await this.serializeWrite(() =>
            this.opts.transport.api({
              method: 'PATCH',
              path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/comments/${c.id}`,
              body: { body: params.body }
            })
          )
          if (patchRes.status >= 200 && patchRes.status < 300) {
            return { commentId: c.id }
          }
        }
      }
      nextPath = listRes.link?.next ? normalizeNextLinkPath(listRes.link.next) : undefined
      pages += 1
    }

    // 3. No existing status comment found -> POST a new one
    const postRes = await this.serializeWrite(() =>
      this.opts.transport.api({
        method: 'POST',
        path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${params.targetNumber}/comments`,
        body: { body: params.body }
      })
    )
    if (postRes.status === 404 || postRes.status === 410) {
      return { gone: true }
    }
    if (postRes.status >= 200 && postRes.status < 300) {
      const id = (postRes.json as { id?: number } | null)?.id
      return { commentId: typeof id === 'number' ? id : undefined }
    }
    throw new Error(`Failed to post status comment on #${params.targetNumber} (HTTP ${postRes.status})`)
  }

  async syncNow(slug: string, opts?: { force?: boolean }): Promise<SyncOutcome> {
    const found = this.findIssueBySlug(slug)
    if (!found) {
      return { synced: false, skipped: 'not-github-task' }
    }
    const { issueNumber, record } = found

    if (record.stage === 'diverged' && !opts?.force) {
      return { synced: false, skipped: 'diverged' }
    }

    const wtEntry = readIndex({
      homeDir: this.opts.homeDir,
      parentRepoId: this.opts.parentRepoId
    }).entries.find((e) => e.slug === slug)
    if (!wtEntry) {
      return { synced: false, skipped: 'missing-worktree' }
    }

    // 1. Authoritative re-evaluation (never trust event's hard-coded badge)
    const status = await this.opts.parentEngine.getTaskStatus(slug)
    if (status.state.inFlightRuns.length > 0) {
      return { synced: false, skipped: 'in-flight' }
    }

    const badge = status.state.badge
    const isGate = HUMAN_GATE_BADGES.has(badge)
    const isTerminal = TERMINAL_BADGES.has(badge)
    if (!isGate && !isTerminal) {
      return { synced: false, skipped: 'non-gate-badge' }
    }

    // 2. Fingerprint idempotency check
    const fp = computeSyncFingerprint(status, status.taskDir)
    if (!opts?.force && record.lastSyncedFingerprint === fp) {
      return { synced: false, skipped: 'unchanged' }
    }

    const cfg = this.opts.getConfig()
    const stateSnap = this.opts.store.read()
    const ghLogin = stateSnap.ghLogin
    const deepLink = buildDeepLink(this.opts.workbenchBaseUrl(), this.opts.projectId, slug, badge)

    // 3. Commit in the external worktree (hooks enabled, never --no-verify)
    const commitRes = commitTaskDirectory({
      repoRoot: wtEntry.worktreeDir,
      taskDir: status.taskDir,
      slug,
      message: `smartflows(${slug}): ${badge}`,
      config: status.config,
      gitExec: this.opts.gitSync
    })

    if (commitRes.error) {
      const errText = commitRes.error.stderr
      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'push-blocked', { syncError: errText })
      })
      this.opts.onAlert({
        id: `github-push-blocked-${this.opts.projectId}-${slug}`,
        severity: 'critical',
        source: 'automation',
        title: `Git hook blocked commit for '${slug}'`,
        detail: errText,
        remediation:
          'Install dependencies inside the worktree (e.g. pnpm install) or fix the git hook, then click Retry sync in Workbench.'
      })
      if (!record.githubPostingDisabled) {
        const blockedBody = renderStatusComment({
          slug,
          badge,
          reason: badgeReasonText(badge),
          deepLink,
          ...(record.prNumber
            ? { prUrl: `https://github.com/${this.opts.coords.fullName}/pull/${record.prNumber}` }
            : {}),
          variant: 'push-blocked'
        })
        const up = await this.upsertStatusComment({
          targetNumber: issueNumber,
          existingCommentId: record.statusCommentId,
          slug,
          body: blockedBody,
          ghLogin
        }).catch(() => ({ commentId: undefined }))
        if (up.commentId) {
          await this.opts.store.update((s) => {
            const c = s.issues[String(issueNumber)]
            if (c) c.statusCommentId = up.commentId
          })
        }
      }
      return { synced: false, skipped: 'push-blocked' }
    }

    // 4. Push branch to remote (NO --force, pre-push hooks enabled)
    try {
      await this.gitAsync(
        [
          'push',
          '--',
          cfg.remote,
          `refs/heads/${wtEntry.branch}:refs/heads/${wtEntry.branch}`
        ],
        { cwd: wtEntry.worktreeDir }
      )
    } catch (err: any) {
      const stderr = String(err?.stderr ?? err?.message ?? err).trim()
      if (isNonFastForwardError(stderr)) {
        await this.opts.store.update((s) => {
          setIssueStage(s, issueNumber, 'diverged', { syncError: stderr })
        })
        this.opts.onAlert({
          id: `github-diverged-${this.opts.projectId}-${slug}`,
          severity: 'critical',
          source: 'automation',
          title: `Branch '${wtEntry.branch}' diverged from remote`,
          detail: stderr,
          remediation:
            'Reconcile the branch manually; automatic pushing is paused for this task (SmartFlows never force-pushes).'
        })
        if (!record.githubPostingDisabled) {
          const divBody = renderStatusComment({
            slug,
            badge,
            reason: badgeReasonText(badge),
            deepLink,
            variant: 'diverged'
          })
          await this.upsertStatusComment({
            targetNumber: issueNumber,
            existingCommentId: record.statusCommentId,
            slug,
            body: divBody,
            ghLogin
          }).catch(() => {})
        }
        return { synced: false, skipped: 'diverged' }
      }

      await this.opts.store.update((s) => {
        setIssueStage(s, issueNumber, 'push-blocked', { syncError: stderr })
      })
      this.opts.onAlert({
        id: `github-push-blocked-${this.opts.projectId}-${slug}`,
        severity: 'critical',
        source: 'automation',
        title: `Git push blocked for '${slug}'`,
        detail: stderr,
        remediation:
          'Fix the pre-push hook or remote credentials, then click Retry sync in Workbench.'
      })
      return { synced: false, skipped: 'push-blocked' }
    }

    let prNumber = record.prNumber
    let postingDisabled = Boolean(record.githubPostingDisabled)

    // 5. Draft PR (first human gate only, crash-idempotent via GET /pulls?head=...)
    if (cfg.createDraftPr && !prNumber && isGate && !postingDisabled) {
      const headQuery = `${this.opts.coords.owner}:${wtEntry.branch}`
      const existingPrs = await this.opts.transport.api({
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
        const issueRes = await this.opts.transport.api({
          method: 'GET',
          path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}`
        })
        if (issueRes.status >= 200 && issueRes.status < 300) {
          const t = (issueRes.json as { title?: string } | null)?.title
          if (typeof t === 'string' && t.trim()) issueTitle = t
        }
        const prRes = await this.serializeWrite(() =>
          this.opts.transport.api({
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
        )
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
        reason: badgeReasonText(badge),
        deepLink,
        ...(prUrl ? { prUrl } : {})
      })

      const issueUpsert = await this.upsertStatusComment({
        targetNumber: issueNumber,
        existingCommentId: statusCommentId,
        slug,
        body: statusBody,
        ghLogin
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
          ghLogin
        })
        if (prUpsert.commentId) {
          prStatusCommentId = prUpsert.commentId
        }
      }

      // 7. Attention ping only when badge changes into a human gate
      if (!postingDisabled && isGate && lastPingedBadge !== badge) {
        const pingRes = await this.serializeWrite(() =>
          this.opts.transport.api({
            method: 'POST',
            path: `/repos/${this.opts.coords.owner}/${this.opts.coords.name}/issues/${issueNumber}/comments`,
            body: {
              body: renderGatePing({
                slug,
                badge,
                fp8: fp.slice(0, 8),
                deepLink
              })
            }
          })
        )
        if (pingRes.status >= 200 && pingRes.status < 300) {
          lastPingedBadge = badge
        }
      }
    }

    // 8. Advance fingerprint and clear syncError only after every step succeeded
    const nextStage = isTerminal ? 'closed' : 'paused'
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

    this.opts.onClearAlert?.(`github-push-blocked-${this.opts.projectId}-${slug}`)
    this.opts.onClearAlert?.(`github-diverged-${this.opts.projectId}-${slug}`)

    return { synced: true }
  }
}
