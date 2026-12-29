import type { SandboxSession, SandboxSpec } from '../../sandbox/types'
import type { TaskGraphArtifact, SubtaskNode } from '../../schemas/artifacts'
import type { ReviewPassConfig } from '../../schemas/config'
import type {
  BuildCause,
  BuildRecord,
  CheckCommandResult,
  CheckRecord,
  CodeFinding,
  CodeReviewRecord,
  DiffAuditResult,
  LandingRecord,
  PauseReason
} from '../../schemas/implementation'
import type {
  ImplementationStateWire,
  ImplementationSubtaskStateWire,
  ImplementationWaveStateWire
} from '../../schemas/wireTypes'

export type { DiffAuditResult, PauseReason }

/** Derived state is plain data, so the engine and the browser share one shape. */
export type ImplementationState = ImplementationStateWire
export type ImplementationSubtaskState = ImplementationSubtaskStateWire
export type ImplementationWaveState = ImplementationWaveStateWire

/** Changing these needs exact ownership and a recorded human acknowledgement. */
export const PROTECTED_PATH_GLOBS: readonly string[] = [
  '.github/workflows/**',
  '.husky/**',
  '.claude/**',
  '.codex/**',
  '.mcp.json',
  'opencode.json',
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.gitattributes',
  'smartflows.json'
]

/** Project files that can change what a coding-agent CLI may do. */
export const AGENT_SETTINGS_GLOBS: readonly string[] = [
  '**/.claude/**',
  '**/.codex/**',
  '**/.opencode/**',
  '**/.gemini/**',
  '**/.agents/**',
  '.mcp.json',
  'opencode.json',
  'opencode.jsonc'
]

/**
 * Files restored from the base in review trees, so a builder cannot steer its reviewer.
 * Wider than the audit list, because CLIs also load nested instruction files.
 */
export const REVIEW_RESTORED_PATH_GLOBS: readonly string[] = [
  ...PROTECTED_PATH_GLOBS,
  '**/AGENTS.md',
  '**/CLAUDE.md',
  '**/CLAUDE.local.md',
  '**/GEMINI.md',
  '**/.claude/**',
  '**/.codex/**',
  '**/.agents/**',
  '**/.opencode/**',
  '**/.gemini/**',
  'opencode.jsonc'
]

export interface ImplementOptions {
  slug: string
  wave?: number
  subtaskId?: string
  /** Agent ID overriding every configured builder. */
  builder?: string
  /** Fix the open minor findings of a task that is ready to merge. */
  cleanup?: boolean
  /** Sandbox backend override. */
  sandbox?: string
  resume?: boolean
  fresh?: boolean
  note?: string
}

export interface CheckOptions {
  slug: string
  wave?: number
  subtaskId?: string
  sandbox?: string
}

/** Git observations gathered by the caller, so state evaluation stays pure. */
export interface GitFacts {
  branch: string
  /** Null when the integration branch does not exist yet. */
  tipSha: string | null
  tipTreeSha: string | null
  tipCodeTreeSha: string | null
  /** Recorded commits that are ancestors of (or equal to) the tip. */
  ancestorShas: ReadonlySet<string>
}

/** One captured tree, kept alive by its checkpoint ref. */
export interface CandidateTree {
  scopeId: string
  buildId: string
  checkpointRef: string
  baseCommitSha: string
  baseTreeSha: string
  treeSha: string
  codeTreeSha: string
}

export interface GateFailure {
  ok: false
  reason: PauseReason
  message: string
  /** Record paths relative to `data/04-implementation/`. */
  evidencePaths: string[]
  /** False when another builder round cannot help (timeouts, missing network, …). */
  repairable: boolean
  /** Deterministic text for the builder, when repairable. */
  repairMessage?: string
  fingerprint?: string
  /** Failed command to its fingerprint. */
  fingerprints?: Record<string, string>
}

export type GateOutcome<T = object> = ({ ok: true } & T) | GateFailure

/** The unit of work moving through the gates: a graph subtask or a wave fix attempt. */
export interface WorkItem {
  scopeId: string
  kind: 'subtask' | 'integration-fix'
  wave: number
  title: string
  specMarkdown: string
  /** For integration fixes, the union of the wave's owned paths. */
  ownedPaths: string[]
  verifyCommands: string[]
  subtaskSpecSha256: string | null
  node: SubtaskNode | null
}

export interface RunContext {
  slug: string
  runId: string
  graph: TaskGraphArtifact
  graphSha256: string
  masterSha256: string
  configHash: string
  baseSha: string
  branch: string
  /** The run works on this machine and not in a sandbox. */
  unsandboxed: boolean
  signal: AbortSignal
}

/** The parts of a sandbox spec a phase decides. The run supplies the rest. */
export type PhaseSessionRequest = Pick<
  SandboxSpec,
  'phase' | 'treePath' | 'treeAccess' | 'readOnlyMounts' | 'network' | 'timeoutMs'
>

/**
 * Opens a session on the selected backend with the configured image and resources.
 * Rejects when the sandbox itself fails, which callers let through: it is never a gate
 * failure that a builder could repair. The caller must close the session.
 */
export type PhaseSessionOpener = (
  request: PhaseSessionRequest,
  signal: AbortSignal
) => Promise<SandboxSession>

/** Adds the dependency cache (such as `node_modules`) to a materialized tree. */
export type DependencyProvisioner = (input: {
  dir: string
  treeSha: string
  signal: AbortSignal
}) => Promise<void>

export interface HookRunResult {
  /** Differs from the input when a hook changed files; audit and capture again. */
  treeSha: string
  treeChanged: boolean
  message: string
  output: string
}

export interface HookRunner {
  runCommitHooks(input: {
    baseTreeSha: string
    treeSha: string
    message: string
    signal: AbortSignal
  }): Promise<GateOutcome<HookRunResult>>
}

export interface CheckRunner {
  run(input: {
    ctx: RunContext
    scopeId: string
    kind: CheckRecord['kind']
    buildId?: string
    treeSha: string
    codeTreeSha: string
    commands: string[]
    audit?: DiffAuditResult | null
    /** Hash to record instead of `ctx.configHash`. */
    configHash?: string
    /** Marks a record that covers `finalChecks`. */
    final?: boolean
    /** Paths the scope changed, which decide whether a failing test may be repeated. */
    changedPaths?: string[]
    /** Passed results from other records. Only commands without one are executed. */
    reuse?: Array<{ scopeId: string; checkId: string; results: CheckCommandResult[] }>
    signal: AbortSignal
  }): Promise<GateOutcome<{ record: CheckRecord; recordPath: string }>>
}

export interface BuildRequest {
  ctx: RunContext
  item: WorkItem
  cause: BuildCause
  passId?: string
  /** Explicit `--builder`, which wins over configuration. */
  builderOverride?: string
  baseCommitSha: string
  baseTreeSha: string
  startTreeSha: string
  /** Repair or revision instructions; empty for a first build. */
  feedback?: string
  openFindings: CodeFinding[]
  /** Findings of a clean-up, which the findings ledger must answer. */
  cleanupFindingIds?: string[]
  signal: AbortSignal
  /** Runs on the captured tree so the write-once build record includes its audit. */
  audit(candidateTreeSha: string): Promise<DiffAuditResult>
}

export interface BuilderInvoker {
  build(
    req: BuildRequest
  ): Promise<GateOutcome<{ record: BuildRecord; recordPath: string; noChange: boolean }>>
}

export interface ReviewRequest {
  ctx: RunContext
  item: WorkItem
  kind: CodeReviewRecord['kind']
  pass: ReviewPassConfig
  /** Every agent that authored code in the reviewed tree, most recent first. */
  authorAgentIds: string[]
  buildId?: string
  /** Diff base: the subtask base, or the wave's start commit tree. */
  baseTreeSha: string
  treeSha: string
  codeTreeSha: string
  /** Tree approved by the first pass, for passes after it. */
  firstPassTreeSha?: string
  signal: AbortSignal
}

export interface ReviewInvoker {
  /** `ok: true` means the pass is approved. Records exist in both cases. */
  review(
    req: ReviewRequest
  ): Promise<
    | { ok: true; records: CodeReviewRecord[]; recordPaths: string[] }
    | (GateFailure & { records: CodeReviewRecord[]; openFindings: CodeFinding[] })
  >
}

export interface LandingGates {
  /** Audit, hooks and checks on a rebased tree. May return a hook-reformatted tree. */
  recheck(input: {
    baseTreeSha: string
    treeSha: string
    setupChanged: boolean
  }): Promise<GateOutcome<{ treeSha: string }>>
  /** Runs the last review pass again when the patch itself changed. */
  rereview(input: { baseTreeSha: string; treeSha: string }): Promise<GateOutcome>
}

export interface LandingRequest {
  ctx: RunContext
  item: WorkItem
  build: BuildRecord
  candidate: CandidateTree
  message: string
  gates: LandingGates
}

export interface Lander {
  land(req: LandingRequest): Promise<GateOutcome<{ record: LandingRecord; recordPath: string }>>
}

/** Proof that the caller already holds the per-slug landing mutex. */
export interface LandingLockToken {
  readonly slug: string
  isHeld(): boolean
}

export type MilestoneKind = 'wave-complete' | 'paused' | 'escalated' | 'ready-to-merge'

export interface MilestoneEvent {
  kind: MilestoneKind
  slug: string
  runId: string
  /** Lease ID of the calling `implement` command, the only one sync may ignore. */
  leaseRunId: string
  wave?: number
  pauseReason?: PauseReason
  escalationIds: string[]
  tipSha: string | null
  message: string
  /** Present at a wave boundary, where the landing mutex is already held. */
  landingLock?: LandingLockToken
}

export type OnMilestone = (event: MilestoneEvent) => Promise<void>
