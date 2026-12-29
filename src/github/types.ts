import { z } from 'zod'

// ── Transport (§3.3) ────────────────────────────────────────────────────

export type GhMethod = 'GET' | 'POST' | 'PATCH' | 'DELETE'

export interface GhRequest {
  method: GhMethod
  path: string
  etag?: string
  body?: unknown
}

export interface GhResponse {
  status: number
  etag?: string
  headers: Record<string, string>
  json: unknown
  link?: Record<string, string>
}

export interface GhAuthStatus {
  installed: boolean
  ok: boolean
  account?: string
  detail: string
}

export interface GhTransport {
  api(req: GhRequest, signal?: AbortSignal): Promise<GhResponse>
  authStatus(): Promise<GhAuthStatus>
}

export type GhTransportErrorKind = 'spawn' | 'parse' | 'aborted'

export class GhTransportError extends Error {
  readonly kind: GhTransportErrorKind

  constructor(kind: GhTransportErrorKind, message: string) {
    super(message)
    this.name = 'GhTransportError'
    this.kind = kind
  }
}

// ── Repo Coordinates ────────────────────────────────────────────────────

export interface RepoCoords {
  owner: string
  name: string
  fullName: string
}

// ── Host-Local Mutable State (§3.4) ─────────────────────────────────────

export const IssueStageSchema = z.enum([
  'queued',
  'claimed',
  'snapshotted',
  'worktree-ready',
  'task-created',
  'running',
  'paused',
  'push-blocked',
  'diverged',
  'closed'
])
export type IssueStage = z.infer<typeof IssueStageSchema>

export const TriggerOutcomeSchema = z.enum([
  'queued',
  'ingested',
  'rejected-actor',
  'rejected-author',
  'not-a-trigger',
  'duplicate-issue',
  'lost-claim'
])
export type TriggerOutcome = z.infer<typeof TriggerOutcomeSchema>

export const EndpointCursorSchema = z.object({
  etag: z.string().optional(),
  lastId: z.number().int().nonnegative().optional(),
  seededAt: z.string().optional()
})
export type EndpointCursor = z.infer<typeof EndpointCursorSchema>

export const IssueRecordSchema = z.object({
  slug: z.string().optional(),
  triggerId: z.string().min(1),
  actor: z.string().min(1),
  stage: IssueStageSchema,
  queuedAt: z.string().min(1),
  workflow: z.string().min(1).nullable().optional(),
  queuedNoteCommentId: z.number().int().positive().optional(),
  claimCommentId: z.number().int().positive().optional(),
  prNumber: z.number().int().positive().optional(),
  statusCommentId: z.number().int().positive().optional(),
  prStatusCommentId: z.number().int().positive().optional(),
  lastSyncedFingerprint: z.string().optional(),
  lastPingedBadge: z.string().optional(),
  syncError: z.string().optional(),
  githubPostingDisabled: z.boolean().optional()
})
export type IssueRecord = z.infer<typeof IssueRecordSchema>

export const ProcessedTriggerEntrySchema = z.object({
  at: z.string().min(1),
  outcome: TriggerOutcomeSchema
})
export type ProcessedTriggerEntry = z.infer<typeof ProcessedTriggerEntrySchema>

export const GithubStateSchema = z.object({
  version: z.literal(1),
  repo: z.string().min(1),
  instanceId: z.string().min(1),
  ghLogin: z.string().optional(),
  defaultBranch: z.string().optional(),
  endpoints: z.object({
    issueEvents: EndpointCursorSchema,
    issueComments: EndpointCursorSchema
  }),
  processedTriggers: z.record(z.string(), ProcessedTriggerEntrySchema),
  intakeTimestamps: z.array(z.string()),
  issues: z.record(z.string(), IssueRecordSchema)
})
export type GithubState = z.infer<typeof GithubStateSchema>

export const PROCESSED_TRIGGERS_CAP = 5000

// ── Triggers ────────────────────────────────────────────────────────────

export interface TriggerCandidate {
  triggerId: `label:${number}` | `comment:${number}`
  kind: 'label' | 'comment'
  sourceId: number
  issueNumber: number
  actor: string
  actorType: string
  isPullRequest: boolean
  createdAt: string
}

export interface TriggerClassification {
  candidate: TriggerCandidate
  outcome: TriggerOutcome
}

// ── Persistent Worktree Index (§3.2) ────────────────────────────────────

export const TaskWorktreeEntrySchema = z.object({
  slug: z.string().min(1),
  worktreeDir: z.string().min(1),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
  baseSha: z.string().min(1),
  issueNumber: z.number().int().positive(),
  createdAt: z.string().min(1),
  source: z.literal('github')
})
export type TaskWorktreeEntry = z.infer<typeof TaskWorktreeEntrySchema>

export const TaskWorktreeIndexSchema = z.object({
  version: z.literal(1),
  entries: z.array(TaskWorktreeEntrySchema)
})
export type TaskWorktreeIndex = z.infer<typeof TaskWorktreeIndexSchema>

// ── Immutable Committed Provenance (§3.5) ───────────────────────────────
// MUST NEVER contain host-local paths, hostnames, tokens, or mutable sync IDs.

export const GithubIntakeProvenanceSchema = z.object({
  repo: z.string().min(1),
  issueNumber: z.number().int().positive(),
  issueUrl: z.string().url(),
  triggerId: z.string().min(1),
  actor: z.string().min(1),
  author: z.string().min(1),
  capturedAt: z.string().min(1),
  titleSha256: z.string().min(1),
  bodySha256: z.string().min(1),
  baseBranch: z.string().min(1),
  baseSha: z.string().min(1)
})
export type GithubIntakeProvenance = z.infer<typeof GithubIntakeProvenanceSchema>

// ── Poller Status (§3.4 / §3.8) ─────────────────────────────────────────

export type PollerState =
  | 'disabled'
  | 'standby'
  | 'polling'
  | 'backoff'
  | 'auth-error'
  | 'duplicate-repo'

export interface GithubProjectStatus {
  projectId: string
  state: PollerState
  reason?: string
  repo?: string
  hostname?: string
  lastPollAt?: string
  nextPollAt?: string
  queuedCount: number
  backoffUntil?: string
}

// ── Trigger API & CLI Exit Codes (§3.7) ─────────────────────────────────

export const TriggerRequestSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    repoRoot: z.string().min(1).optional(),
    issueNumber: z.number().int().positive(),
    commentId: z.number().int().positive().optional(),
    eventId: z.number().int().positive().optional(),
    triggerId: z.string().min(1).optional()
  })
  .strict()
export type TriggerRequest = z.infer<typeof TriggerRequestSchema>

export type TriggerResponse =
  | { queued: true; slug?: string; deduplicated: boolean }
  | { rejected: 'actor' | 'author' | 'disabled' | 'unattributable' }

export const TRIGGER_EXIT = {
  OK: 0,
  ERROR: 1,
  OFFLINE: 2,
  REJECTED: 3
} as const
export type TriggerExitCode = (typeof TRIGGER_EXIT)[keyof typeof TRIGGER_EXIT]
