import type {
  AlertsResponseWire,
  ApiErrorCodeWire,
  GithubStatusWire,
  ImplementationEscalationWire,
  ImplementationStateWire,
  LiveRunSummaryWire,
  TaskActivityWire,
  TaskLifecycleBadge,
  TaskOriginWire,
  TaskWorkflowWire,
  UnreadableTaskWire,
  WorkflowCatalogEntryWire,
  WorkflowCatalogKind,
  WorkflowChangePreviewWire,
  WorkflowChangeSnapshotWire,
  WorkflowIssueWire,
  WorkflowPassRefWire,
  WorkflowSummaryWire
} from '../../src/schemas/wireTypes'
import { runBootstrapSession } from './lib/bootstrap'

export type {
  TaskWorkflowWire,
  WorkflowCatalogEntryWire,
  WorkflowCatalogKind,
  WorkflowChangePreviewWire,
  WorkflowChangeSnapshotWire,
  WorkflowIssueWire,
  WorkflowPassRefWire,
  WorkflowSummaryWire
}

export interface ProjectEntry {
  id: string
  name: string
  path: string
  addedAt: string
}

export interface PassVerificationStatusDto {
  passId: string
  rubric: string
  verified: boolean
  verifiedVia: 'exact_sha' | 'provenance' | 'unverified'
  verifiedOnSha256?: string
  latestReviewId?: string
  approved?: boolean
}

export interface EvaluatedTaskStateDto {
  slug: string
  badge: TaskLifecycleBadge
  currentBriefSha256: string | null
  briefChangedSinceManifest: boolean
  staleArtifactIds: string[]
  hasStaleArtifacts: boolean
  activeProposalCount: number
  inactiveProposalCount: number
  proposalReviewCount: number
  unansweredClarificationsCount: number
  inFlightRuns: any[]
  conflict: {
    target: string
    expectedSha256: string
    humanSha256: string
    candidatePath: string
    candidateFindingsLedgerPath?: string
    candidateDecisionsPath?: string
    detectedAt: string
  } | null
  resolution?: {
    status: 'COMPLETED' | 'CANCELLED'
    resolvedBy: string
    resolvedAt: string
    note?: string
  } | null
  masterPlanState: {
    exists: boolean
    diskSha256: string | null
    manifestSha256: string | null
    humanEditedOnDisk: boolean
    lastVerifiedSha256: string | null
    diffSinceLastVerified: string
    headingsCheck: { ok: boolean; missingHeadings: string[]; parsedHeadings: any[] } | null
    findingsLedgerCheck: {
      ok: boolean
      totalRequired: number
      resolvedCount: number
      violations: string[]
    } | null
    passStatuses: PassVerificationStatusDto[]
    allPassesVerifiedOnLatestAgentRevision: boolean
  }
  activeRequiredFindings: any[]
  canApproveDirectly: boolean
  requiresStaleBriefAckForApprove: boolean
  canSplit: boolean
  /** Implementation is enabled, a human approved the plan, and its task graph is current. */
  canImplement?: boolean
  /** Sent when implementation is enabled or implementation records exist. */
  implementation?: ImplementationStateWire
  /** Present when the task names a workflow that is missing or unavailable. */
  workflowIssue?: WorkflowIssueWire
}

export interface TaskSummaryItem {
  slug: string
  manifest: any
  workflow?: TaskWorkflowWire
  state: EvaluatedTaskStateDto
  activity: TaskActivityWire
  origin?: TaskOriginWire
}

export type { UnreadableTaskWire }

export interface FullTaskDetail {
  projectId: string
  config: any
  manifest: any
  workflow?: TaskWorkflowWire
  state: EvaluatedTaskStateDto
  activity: TaskActivityWire
  origin?: TaskOriginWire
  documents: {
    briefMarkdown: string
    masterPlanMarkdown: string | null
    decisionSummaryMarkdown: string | null
    findingsLedgerMarkdown: string | null
    conflictCandidateMarkdown: string | null
    proposals: Array<any & { markdown: string }>
    proposalReviews: Array<any & { markdown: string; data: any }>
    masterReviews: Array<any & { markdown: string; data: any }>
    masterHistory: Array<any & { markdown: string }>
    subtasks: Array<{ path: string; markdown: string }>
  }
  records: {
    findingsLedger: any | null
    decisions: any | null
    notes: { version: number; notes: Array<{ id: string; createdAt: string; author: string; text: string; scope: 'global' | 'scoped'; targetIds: string[] }> } | null
    clarifications: any | null
    context: any | null
    taskGraph: any | null
  }
}

export type PreviewAction =
  | 'plan'
  | 'propose'
  | 'review'
  | 'master'
  | 'split'
  | 'implement'
  | 'check'

export interface BatchCostPreviewDto {
  action: PreviewAction
  totalPlannedRuns: number
  /** Best and worst case, sent for `implement`. */
  minRuns?: number
  /** What the human still has to agree to before a build on this machine. */
  localConsent?: { text: string; recordable: boolean }
  maxRuns?: number
  requiresConfirmation: boolean
  confirmThreshold: number
  byAgent: Record<string, number>
  byProvider: Record<string, number>
  notes: string[]
  /** The remaining fields are only for `implement`. */
  builders?: Array<{
    scopeId: string
    wave: number
    agentId: string
    model: string
    effort?: string
    source: 'default' | 'wave' | 'subtask' | 'override'
    fallbackFor?: string
  }>
  /** Subtask IDs, the first dependency first. */
  longestChain?: string[]
  /** Measured time of one check run, never an estimate of the build. */
  checkDuration?: { checksMs: number; finalChecksMs?: number; recordPath: string }
  place?: { backend: string; branch: string; workDir: string }
  cleanupFindingCount?: number
}

export type ImplementationRecordKindDto =
  | 'run'
  | 'run-end'
  | 'build'
  | 'check'
  | 'review'
  | 'findings-ledger'
  | 'landing'
  | 'gate'
  | 'escalation'
  | 'decision'

export interface ImplementationRecordSummaryDto {
  kind: ImplementationRecordKindDto
  id: string
  scopeId?: string
  /** Relative to `data/04-implementation/`. */
  path: string
  summary: string
}

export interface CodeAnchorDto {
  file: string
  startLine?: number
  endLine?: number
}

export interface CodeFindingsLedgerEntryDto {
  findingId: string
  sourceId: string
  kind: string
  title: string
  resolution: string
  scopeId?: string
  severity?: string
  summaryOfChange?: string
  rationale?: string
  citedFile?: string
  citedTest?: string
  anchor?: CodeAnchorDto
}

export interface OpenCodeFindingDto {
  id: string
  sourceId: string
  scopeId: string
  severity: string
  title: string
  evidence: string
  suggestedFix?: string
  anchor?: CodeAnchorDto
}

export interface ImplementationDetailDto {
  /** Null until implementation records exist. */
  state: ImplementationStateWire | null
  records: ImplementationRecordSummaryDto[]
  findingsLedgerEntries: CodeFindingsLedgerEntryDto[]
  /** Blocking review findings that nobody has answered yet. */
  openFindings: OpenCodeFindingDto[]
  /** Findings that point at a file or line the reviewed code does not have. */
  unresolvedAnchorFindingIds: string[]
  openEscalations: ImplementationEscalationWire[]
}

export interface ImplementationDiffDto {
  subtaskId: string
  diff: string
  /** True when the server cut the diff at its size cap. */
  truncated: boolean
}

export interface ConfigValidationIssue {
  path: string
  message: string
}

export interface ApiError extends Error {
  status?: number
  code?: ApiErrorCodeWire
  currentSha256?: string | null
  issues?: ConfigValidationIssue[]
  validNames?: string[]
  reason?: string
}

export class ConfigValidationError extends Error implements ApiError {
  status = 400
  issues: ConfigValidationIssue[]

  constructor(message: string, issues: ConfigValidationIssue[]) {
    super(message)
    this.name = 'ConfigValidationError'
    this.issues = issues
  }
}

let unauthorizedHandler: (() => void) | null = null

export function setUnauthorizedHandler(fn: (() => void) | null): void {
  unauthorizedHandler = fn
}

let projectNotFoundHandler: (() => void) | null = null

export function setProjectNotFoundHandler(fn: (() => void) | null): void {
  projectNotFoundHandler = fn
}

async function apiFetch<T = any>(
  url: string,
  init?: RequestInit & { skipAuthRedirect?: boolean }
): Promise<T> {
  const { skipAuthRedirect, ...fetchInit } = init ?? {}
  const res = await fetch(url, {
    credentials: 'same-origin',
    ...fetchInit,
    headers: {
      ...(fetchInit.body ? { 'Content-Type': 'application/json' } : {}),
      ...(fetchInit.headers ?? {})
    }
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && !skipAuthRedirect && unauthorizedHandler) {
    unauthorizedHandler()
  }
  if (!res.ok || data?.ok === false) {
    if (res.status === 400 && Array.isArray(data?.issues)) {
      throw new ConfigValidationError(
        data?.error ?? 'Configuration validation failed',
        data.issues
      )
    }
    const err = new Error(data?.error ?? `HTTP ${res.status}`) as ApiError
    err.status = res.status
    if (typeof data?.code === 'string') err.code = data.code
    if (err.code === 'PROJECT_NOT_FOUND') projectNotFoundHandler?.()
    if ('currentSha256' in (data ?? {})) err.currentSha256 = data.currentSha256 ?? null
    if (Array.isArray(data?.validNames)) {
      err.validNames = data.validNames.filter((n: unknown): n is string => typeof n === 'string')
      if (
        err.code === 'UNKNOWN_WORKFLOW' &&
        err.validNames &&
        err.validNames.length > 0 &&
        !err.message.includes('Valid workflows:')
      ) {
        err.message = `${err.message} (Valid workflows: ${err.validNames.join(', ')})`
      }
    }
    if (typeof data?.reason === 'string') err.reason = data.reason
    throw err
  }
  return data as T
}

export async function bootstrapSessionFromUrlHash(): Promise<{
  authenticated: boolean
  defaultProjectId?: string
}> {
  return runBootstrapSession({
    getHash: () => window.location.hash,
    replaceHashToRoot: () => {
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${window.location.search}#/`
      )
    },
    loginWithToken,
    getSessionStatus
  })
}

export async function loginWithToken(token: string): Promise<void> {
  await apiFetch('/api/session', {
    method: 'POST',
    body: JSON.stringify({ token }),
    skipAuthRedirect: true
  })
}

export async function getSessionStatus(signal?: AbortSignal): Promise<{
  authenticated: boolean
  defaultProjectId?: string
}> {
  return apiFetch('/api/session/status', { signal, skipAuthRedirect: true })
}

export async function fetchProjects(signal?: AbortSignal): Promise<{
  defaultProjectId: string
  projects: ProjectEntry[]
}> {
  return apiFetch('/api/projects', { signal })
}

export async function registerProject(
  repoPath: string,
  name?: string
): Promise<{ project: ProjectEntry }> {
  return apiFetch('/api/projects', {
    method: 'POST',
    body: JSON.stringify({ path: repoPath, name })
  })
}

export async function removeProject(id: string): Promise<{ removed: boolean }> {
  return apiFetch(`/api/projects/${encodeURIComponent(id)}`, {
    method: 'DELETE'
  })
}

export async function fetchTasks(
  projectId?: string,
  signal?: AbortSignal
): Promise<{ projectId: string; tasks: TaskSummaryItem[]; unreadable: UnreadableTaskWire[] }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/tasks${qs}`, { signal })
}

export async function createTaskApi(params: {
  projectId?: string
  slug: string
  workflow?: string | null
  preset?: string | null
  briefContent?: string
}): Promise<{
  slug: string
  manifest: any
  workflow?: TaskWorkflowWire
  state: EvaluatedTaskStateDto
  activity: TaskActivityWire
}> {
  return apiFetch('/api/tasks', {
    method: 'POST',
    body: JSON.stringify(params)
  })
}

export async function fetchTaskDetail(
  slug: string,
  projectId?: string,
  signal?: AbortSignal
): Promise<FullTaskDetail> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/tasks/${encodeURIComponent(slug)}${qs}`, { signal })
}

export async function saveTaskBrief(
  slug: string,
  content: string,
  projectId?: string,
  expectedSha256?: string
): Promise<{ briefSha256: string }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(slug)}/brief`, {
    method: 'PUT',
    body: JSON.stringify({
      projectId,
      content,
      ...(expectedSha256 ? { expectedSha256 } : {})
    })
  })
}

export async function saveTaskMasterPlan(params: {
  slug: string
  content: string
  expectedSha256?: string
  projectId?: string
}): Promise<{ sha256: string; revision: number }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/master-plan`, {
    method: 'PUT',
    body: JSON.stringify(params)
  })
}

export async function addTaskNote(params: {
  slug: string
  projectId?: string
  text: string
  scope?: 'global' | 'scoped'
}): Promise<{ note: { id: string; createdAt: string; author: string; text: string; scope: 'global' | 'scoped'; targetIds: string[] } }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/notes`, {
    method: 'POST',
    body: JSON.stringify({
      projectId: params.projectId,
      text: params.text,
      scope: params.scope ?? 'global'
    })
  })
}

export async function submitClarificationsApi(params: {
  slug: string
  answers: Record<string, string>
  continuePlan?: boolean
  projectId?: string
  expectedActivity?: string
}): Promise<{ continued: boolean }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/clarify`, {
    method: 'POST',
    body: JSON.stringify(params)
  })
}

export async function previewBatchApi(
  params: {
    slug: string
    projectId?: string
    action: PreviewAction
    agents?: string[]
    reviewsPerPlan?: number | 'all-peers'
    autoReview?: boolean
    workflow?: string | null
    preset?: string | null
    skipInitialSynthesis?: boolean
    /** `implement` and `check` only. */
    wave?: number
    subtaskId?: string
    builder?: string
    cleanup?: boolean
  },
  signal?: AbortSignal
): Promise<{ preview: BatchCostPreviewDto }> {
  const effectiveSlug = params.slug.trim() || '_new'
  return apiFetch(`/api/tasks/${encodeURIComponent(effectiveSlug)}/preview`, {
    method: 'POST',
    body: JSON.stringify(params),
    signal
  })
}

export async function previewTaskWorkflowApi(
  params: {
    slug: string
    workflow: string | null
    projectId?: string
  },
  signal?: AbortSignal
): Promise<{ preview: WorkflowChangePreviewWire }> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/workflow/preview`, {
    method: 'POST',
    body: JSON.stringify({
      ...(params.projectId ? { projectId: params.projectId } : {}),
      workflow: params.workflow
    }),
    signal
  })
}

export async function setTaskWorkflowApi(params: {
  slug: string
  workflow: string | null
  token: string
  projectId?: string
  expectedActivity?: string
}): Promise<{
  state: EvaluatedTaskStateDto
  activity: TaskActivityWire
}> {
  return apiFetch(`/api/tasks/${encodeURIComponent(params.slug)}/actions/set-workflow`, {
    method: 'POST',
    body: JSON.stringify({
      ...(params.projectId ? { projectId: params.projectId } : {}),
      workflow: params.workflow,
      token: params.token,
      ...(params.expectedActivity ? { expectedActivity: params.expectedActivity } : {})
    })
  })
}

export async function triggerTaskAction(params: {
  slug: string
  action: string
  payload?: Record<string, unknown>
  projectId?: string
  expectedActivity?: string
}): Promise<any> {
  return apiFetch(
    `/api/tasks/${encodeURIComponent(params.slug)}/actions/${encodeURIComponent(params.action)}`,
    {
      method: 'POST',
      body: JSON.stringify({
        ...(params.payload ?? {}),
        projectId: params.projectId,
        expectedActivity: params.expectedActivity
      })
    }
  )
}

export async function fetchImplementation(
  slug: string,
  projectId?: string,
  signal?: AbortSignal
): Promise<ImplementationDetailDto> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/tasks/${encodeURIComponent(slug)}/implementation${qs}`, { signal })
}

export async function fetchImplementationDiff(
  slug: string,
  subtaskId: string,
  projectId?: string,
  signal?: AbortSignal
): Promise<ImplementationDiffDto> {
  const params = new URLSearchParams({ subtask: subtaskId })
  if (projectId) params.set('projectId', projectId)
  return apiFetch(
    `/api/tasks/${encodeURIComponent(slug)}/implementation/diff?${params.toString()}`,
    { signal }
  )
}

export async function fetchLiveRuns(
  projectId?: string,
  signal?: AbortSignal
): Promise<{ runs: LiveRunSummaryWire[] }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/runs${qs}`, { signal })
}

export async function cancelLiveRun(agentRunId: string): Promise<{ cancelled: boolean }> {
  return apiFetch(`/api/runs/${encodeURIComponent(agentRunId)}/cancel`, {
    method: 'POST'
  })
}

export async function fetchDoctor(
  projectId?: string,
  signalOrOpts?: AbortSignal | { signal?: AbortSignal; usage?: boolean }
): Promise<{ report: any }> {
  const signal =
    signalOrOpts && 'aborted' in signalOrOpts ? signalOrOpts : signalOrOpts?.signal
  const usage =
    signalOrOpts && !('aborted' in signalOrOpts) ? signalOrOpts.usage : undefined
  const params = new URLSearchParams()
  if (projectId) params.set('projectId', projectId)
  if (usage === false) params.set('usage', 'false')
  const qs = params.toString() ? `?${params.toString()}` : ''
  return apiFetch(`/api/doctor${qs}`, { signal })
}

export async function fetchAlerts(
  projectId?: string,
  opts?: { refresh?: boolean; signal?: AbortSignal }
): Promise<AlertsResponseWire> {
  const params = new URLSearchParams()
  if (projectId) params.set('projectId', projectId)
  if (opts?.refresh) params.set('refresh', '1')
  const qs = params.toString() ? `?${params.toString()}` : ''
  return apiFetch(`/api/alerts${qs}`, { signal: opts?.signal })
}

export async function fetchGithubStatus(
  projectId?: string,
  signal?: AbortSignal
): Promise<GithubStatusWire> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/github/status${qs}`, { signal })
}

export async function retryGithubSync(
  projectId: string,
  slug: string
): Promise<{ ok: boolean; queued?: boolean }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/github/tasks/${encodeURIComponent(slug)}/sync${qs}`, {
    method: 'POST'
  })
}

export async function removeGithubTask(
  projectId: string,
  slug: string
): Promise<{ ok: boolean; removed?: boolean }> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/github/tasks/${encodeURIComponent(slug)}${qs}`, {
    method: 'DELETE'
  })
}

export async function fetchConfig(
  projectId?: string,
  signal?: AbortSignal
): Promise<{
  projectId: string
  configPath: string
  existsOnDisk: boolean
  raw: any
  effective: any
  workflows: WorkflowCatalogEntryWire[]
}> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/config${qs}`, { signal })
}

export async function saveConfigApi(
  config: unknown,
  projectId?: string
): Promise<{
  configPath?: string
  raw: any
  effective: any
  workflows: WorkflowCatalogEntryWire[]
}> {
  const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
  return apiFetch(`/api/config${qs}`, {
    method: 'PUT',
    body: JSON.stringify({ config })
  })
}

export async function fetchPresets(
  signal?: AbortSignal
): Promise<{ presets: Record<string, any> }> {
  return apiFetch('/api/presets', { signal })
}
