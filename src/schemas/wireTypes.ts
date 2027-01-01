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
  | 'IMPLEMENTING'
  | 'IMPLEMENTATION_PAUSED'
  | 'PLAN_INVALIDATED'
  | 'READY_TO_MERGE'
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
  | {
      type: 'implementation-updated'
      projectId: string
      taskSlug: string
      reason: string
      /** Subtask ID or `W<N>` whose records changed, when known. */
      scopeId?: string
    }
  /*
   * The events below only tell the client what to refetch. They never carry state, so a lost
   * or repeated one cannot produce wrong data. `reason` is a short fixed text, never file
   * content or an absolute path.
   */
  | {
      /** A task changed in some way. */
      type: 'task-activity'
      projectId: string
      taskSlug: string
      reason: string
    }
  | {
      /** The config or the set of tasks of a repository changed. */
      type: 'project-updated'
      projectId: string
    }
  | {
      /** A repository was added or removed. */
      type: 'projects-updated'
      projectId: string
    }

/** Work that the server accepted and that has not ended yet. */
export interface TaskOperationWire {
  id: string
  action: string
  startedAt: string
}

export interface TaskActivityWire {
  /** Opaque. Sent back as `expectedActivity`, so that a stale page cannot start work. */
  token: string
  operations: TaskOperationWire[]
}

export type ApiErrorCodeWire =
  | 'PROJECT_NOT_FOUND'
  | 'TASK_NOT_FOUND'
  | 'STALE_ACTIVITY'
  | 'ALREADY_RUNNING'
  | 'COMMAND_CONFLICT'
  | 'CAS_CONFLICT'
  | 'UNKNOWN_WORKFLOW'
  | 'WORKFLOW_CHANGE_STALE_TOKEN'
  | 'WORKFLOW_CHANGE_REFUSED'

export type PauseReasonWire =
  | 'checks-failed'
  | 'scope-violation'
  | 'protected-path'
  | 'rebase-conflict'
  | 'review-blocked'
  | 'hook-blocked'
  | 'baseline-red'
  | 'approval-changed'
  | 'branch-diverged'
  | 'sandbox-unavailable'
  | 'local-consent'
  | 'agent-unavailable'
  | 'resource-limit'
  | 'wave-complete'
  | 'batch-time-limit'
  | 'stopped'
  | 'interrupted'

/** `stale` means a result exists, but for a different tree, graph or config. */
export type GateStatusWire = 'none' | 'passed' | 'failed' | 'stale'

export interface PassBadgeWire {
  passId: string
  rubric: string
  status: 'pending' | 'approved' | 'changes-requested' | 'stale'
  reviewerAgentId?: string
  sameFamilyWarning?: boolean
  openFindingCount: number
}

export interface ImplementationPauseWire {
  reason: PauseReasonWire
  message: string
  scopeId?: string
  /** Paths relative to `data/04-implementation/`. */
  evidencePaths: string[]
}

export interface ImplementationActivityWire {
  phase: 'setup' | 'building' | 'hooks' | 'checking' | 'reviewing' | 'landing'
  agentId?: string
  agentRunId?: string
  startedAt: string
  lastActivityAt?: string
}

export interface FlakyCheckWire {
  scopeId: string
  command: string
  files: string[]
  recordPath: string
}

export interface MinorFindingWire {
  id: string
  sourceId: string
  scopeId: string
  severity: 'MODERATE' | 'MINOR'
  title: string
  evidence: string
  suggestedFix: string
  file: string
  startLine?: number
  endLine?: number
  maybeFixed: boolean
}

export interface ManualWorkWire {
  path: string
  instructions: string
}

export interface CleanupStateWire {
  wave: number
  buildId?: string
  reason: PauseReasonWire
  message: string
  evidencePaths: string[]
}

export interface ImplementationSubtaskStateWire {
  subtaskId: string
  title: string
  wave: number
  status: 'blocked' | 'ready' | 'in-progress' | 'paused' | 'escalated' | 'landed'
  latestBuildId?: string
  builderAgentId?: string
  checkpointTreeSha?: string
  audit: GateStatusWire
  checks: GateStatusWire
  passes: PassBadgeWire[]
  pause?: ImplementationPauseWire
  /** Protected paths waiting for a human acknowledgement. */
  unacknowledgedProtectedPaths: string[]
  landedCommitSha?: string
  unsandboxed: boolean
  flakyChecks?: FlakyCheckWire[]
  activity?: ImplementationActivityWire
}

export interface ImplementationWaveStateWire {
  wave: number
  /** `gate-pending`: every subtask landed, wave checks or reviews still to pass. */
  status: 'blocked' | 'open' | 'gate-pending' | 'passed'
  subtaskIds: string[]
  checks: GateStatusWire
  passes: PassBadgeWire[]
  unacknowledgedProtectedPaths?: string[]
  flakyChecks?: FlakyCheckWire[]
  activity?: ImplementationActivityWire
}

export interface ImplementationEscalationWire {
  id: string
  scopeId: string
  findingIds: string[]
  evidence: string
  affectedHeadings: Array<{ heading: string; resolved: boolean }>
  proposedPlanDelta: string
  createdAt: string
}

export interface ImplementationStateWire {
  /** False until the first run record exists. */
  started: boolean
  running: boolean
  readyToMerge: boolean
  latestRunId?: string
  branch?: string
  baseSha?: string
  tipSha?: string
  backend?: string
  /** Lowest wave that has not passed its gate; null when all have. */
  currentWave: number | null
  waves: ImplementationWaveStateWire[]
  subtasks: ImplementationSubtaskStateWire[]
  readySubtaskIds: string[]
  landedSubtaskIds: string[]
  /** Null while running, before the first run, and when ready to merge. */
  pause: ImplementationPauseWire | null
  openEscalations: ImplementationEscalationWire[]
  warnings: string[]
  /** Agent ID of the builder at work. */
  activeBuilder?: string
  minorFindings?: MinorFindingWire[]
  manualWork?: ManualWorkWire[]
  cleanup?: CleanupStateWire
  /** Tip of the newest passed final gate. */
  lastVerifiedCommitSha?: string
  /** Local path, added only for the CLI and the local UI. */
  workDir?: string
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
  lastActivityAt?: string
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

/** A task whose files this version cannot read. */
export interface UnreadableTaskWire {
  slug: string
  error: string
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

export interface WorkflowSummaryWire {
  clarify: boolean
  planners: string[]
  reviewsPerProposal: number | 'all-peers'
  masterReviewPasses: string[]
  codeReviewPasses: string[]
  integrationReviewPasses: string[]
  builds: boolean
}

export type WorkflowCatalogKind = 'project-default' | 'workflow' | 'preset'

export interface WorkflowCatalogEntryWire {
  choice: string | null
  name: string
  kind: WorkflowCatalogKind
  description?: string
  basePreset: string
  isDefault: boolean
  available: boolean
  unavailableReason?: string
  summary?: WorkflowSummaryWire
  /** Set only on the entry named like the project's default when its full config differs from following the project. */
  differsFromProject?: boolean
}

export interface WorkflowIssueWire {
  name: string
  reason: string
  validNames: string[]
  canChange: boolean
}

export interface TaskWorkflowWire {
  choice: string | null
  name: string
  issue?: WorkflowIssueWire
}

export interface WorkflowPassRefWire {
  id: string
  rubric: string
}

export interface WorkflowChangeSnapshotWire {
  choice: string | null
  name: string
  badge: TaskLifecycleBadge
  nextRunStep: string
  canSplit: boolean
  canImplement: boolean
}

export interface WorkflowChangePreviewWire {
  token: string
  from: WorkflowChangeSnapshotWire
  to: WorkflowChangeSnapshotWire
  passesBecomingOpen: WorkflowPassRefWire[]
  passesStayingVerified: WorkflowPassRefWire[]
  passesDisappearing: WorkflowPassRefWire[]
  approvalWithdrawn: boolean
  notes: string[]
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
