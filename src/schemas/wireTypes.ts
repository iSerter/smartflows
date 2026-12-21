/**
 * Zero-import wire types shared between Node server/engine and the browser bundle.
 * MUST NOT import any `node:*` modules, Zod, or Node-coupled engine modules.
 */

export type TaskLifecycleBadge =
  | 'NEW'
  | 'RUNNING'
  | 'NEEDS_CLARIFICATION'
  | 'CONFLICT'
  | 'WORKBENCH_READY'
  | 'MASTER_NEEDS_REVISION'
  | 'MASTER_VERIFIED'
  | 'HUMAN_EDITED_DIFF_READY'
  | 'APPROVED'
  | 'SPLIT_COMPLETE'
  | 'COMPLETED'
  | 'CANCELLED'

export interface WireCliEvent {
  kind: string
  [k: string]: unknown
}

export type LiveEventWire =
  | {
      type: 'agent-run-started'
      projectId: string
      agentRunId: string
      taskSlug: string
      command: string
      agentId: string
      provider: string
      model: string
      startedAt: string
    }
  | {
      type: 'agent-cli-event'
      projectId: string
      agentRunId: string
      taskSlug: string
      agentId: string
      event: WireCliEvent
    }
  | {
      type: 'agent-run-finished'
      projectId: string
      agentRunId: string
      taskSlug: string
      agentId: string
      ok: boolean
      durationMs: number
      tokensIn?: number
      tokensOut?: number
      errorMessage?: string
    }
  | {
      type: 'task-updated'
      projectId: string
      taskSlug: string
      badge: string
      reason: string
    }

export interface LiveRunSummaryWire {
  agentRunId: string
  projectId: string
  taskSlug: string
  command: string
  agentId: string
  provider: string
  model: string
  startedAt: string
  finishedAt?: string
  status: 'running' | 'completed' | 'failed'
  durationMs?: number
  tokensIn?: number
  tokensOut?: number
  errorMessage?: string
  recentEvents: WireCliEvent[]
}

export type DoctorAlertSeverity = 'critical' | 'warning' | 'info'
export type DoctorAlertSource = 'agent' | 'github' | 'server' | 'automation'

export interface DoctorAlert {
  id: string
  severity: DoctorAlertSeverity
  source: DoctorAlertSource
  title: string
  detail: string
  remediation?: string
  expiresAt?: string
}

export interface AlertsResponseWire {
  alerts: DoctorAlert[]
  generatedAt: string
  cached: boolean
}

export type IssueStageWire =
  | 'queued'
  | 'claimed'
  | 'snapshotted'
  | 'worktree-ready'
  | 'task-created'
  | 'running'
  | 'paused'
  | 'push-blocked'
  | 'diverged'
  | 'closed'

export interface TaskOriginWire {
  kind: 'github'
  issueNumber: number
  issueUrl: string
  prUrl?: string
  branch: string
  syncState?: IssueStageWire
  syncError?: string
}

export type GithubPollerStateWire =
  | 'disabled'
  | 'standby'
  | 'polling'
  | 'backoff'
  | 'auth-error'
  | 'duplicate-repo'

export interface GithubStatusWire {
  projectId: string
  state: GithubPollerStateWire
  reason?: string
  repo?: string
  hostname?: string
  lastPollAt?: string
  nextPollAt?: string
  queuedCount: number
  backoffUntil?: string
}

export function alertSeverityRank(sev: DoctorAlertSeverity): number {
  switch (sev) {
    case 'critical':
      return 0
    case 'warning':
      return 1
    case 'info':
      return 2
  }
}
