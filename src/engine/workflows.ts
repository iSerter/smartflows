import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  RunQueue,
  type CliEvent,
  type CliProviderId,
  type CliRunRequest,
  type CliRunResult,
  type DetectionResult
} from '@iserter/cli-agents'
import { z, type ZodType } from 'zod'
import {
  ClarificationsArtifactSchema,
  DecisionsArtifactSchema,
  FindingsLedgerArtifactSchema,
  FindingsLedgerEntrySchema,
  MasterReviewArtifactSchema,
  NotesArtifactSchema,
  ProposalReviewArtifactSchema,
  TaskGraphArtifactSchema,
  SubtaskNodeSchema,
  ManualWorkSchema,
  type ClarificationsArtifact,
  type DecisionsArtifact,
  type HumanNote,
  type FindingsLedgerArtifact,
  type MasterReviewArtifact,
  type NotesArtifact,
  type RevisionCause,
  type ProposalManifestRecord,
  type ProposalReviewArtifact,
  type TaskGraphArtifact,
  type TaskManifest
} from '../schemas/artifacts'
import {
  GithubIntakeProvenanceSchema,
  type TaskWorktreeEntry,
  type TaskWorktreeIndex
} from '../github/types'
import type {
  AgentConfig,
  EffectiveSmartFlowsConfig,
  SandboxBackend
} from '../schemas/config'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveWorkflow
} from '../schemas/presets'
import { workflowNames, type WorkflowChoice } from '../schemas/workflowLayers'
import type {
  TaskOriginWire,
  TaskWorkflowWire,
  UnreadableTaskWire,
  WorkflowChangePreviewWire,
  WorkflowIssueWire
} from '../schemas/wireTypes'
import { describeReadError } from '../schemas/zodIssues'
import {
  AMEND_SPLIT_OUTPUT_JSON_SCHEMA,
  CLARIFY_OUTPUT_JSON_SCHEMA,
  MASTER_REVIEW_OUTPUT_JSON_SCHEMA,
  PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA,
  SYNTHESIS_STEP_B_OUTPUT_JSON_SCHEMA,
  TASK_GRAPH_OUTPUT_JSON_SCHEMA
} from '../schemas/jsonSchemas'
import { createDefaultSandboxRegistry } from '../sandbox/createRegistry'
import type { ReapReport, SandboxRegistry } from '../sandbox/registry'
import type { CredentialBridge } from '../sandbox/types'
import { AmendSplitPayloadSchema, type DecisionRecord } from '../schemas/implementation'
import { isClarifyAnsweredForCurrentBrief } from './clarifyGate'
import { loadProjectConfig, runDoctor, type DoctorReport } from './configLoader'
import { applyTaskGitignorePolicy, maybeAutoCommitTask } from './gitPolicy'
import { findAgentSettingsPaths } from './implementation/agentSettingsPaths'
import { AmendSplitError, applyAmendSplit } from './implementation/amendSplit'
import type {
  CheckOptions,
  GateOutcome,
  ImplementOptions,
  OnMilestone
} from './implementation/contracts'
import { dismissEscalation, renderEscalationNote } from './implementation/escalation'
import {
  findMissingLocalConsent,
  recordLocalConsent,
  type MissingLocalConsent
} from './implementation/localConsent'
import { requireApprovedGraph } from './implementation/preflight'
import { loadImplementationRecords, writeStopRequest } from './implementation/records'
import {
  acknowledgeBaseline,
  acknowledgeProtectedPaths,
  checkTask,
  collectLandedSubtaskIds,
  describeRecords,
  findPlanningSource,
  hasRecords,
  implementTask,
  lastSandboxBackend,
  openArtifactGates,
  readImplementationDiff,
  readImplementationState,
  type ArtifactGates,
  type CheckResult,
  type ImplementationDetail,
  type ImplementationDiff,
  type ImplementationEnv,
  type ImplementResult
} from './implementation/service'
import { overlayActivity } from './implementation/activity'
import type { ImplementationState } from './implementation/contracts'
import { parseMarkdownHeadings, validateRequiredPlanHeadings } from './headings'
import { buildDeterministicContext } from './inventory'
import {
  computeActiveRequiredFindings,
  mergeCarriedForwardFindingsLedgerEntries,
  verifyFindingsLedger
} from './findingsLedgerVerifier'
import {
  CommandConflictError,
  assertNoLiveMaster,
  assertSameConflict,
  commitMasterPlanWithCas,
  loadManifest,
  loadLiveRuns,
  reapStaleInFlightRuns,
  registerInFlightCommand,
  type ConflictIdentity,
  saveManifestUnsafe,
  withTaskLock,
  type RegisteredRunLease
} from './locks'
import {
  assignCrossReviewers,
  resolveCallableAgentId,
  selectMasterPassReviewers
} from './pairing'
import {
  renderClarificationsMarkdown,
  renderMasterReviewMarkdown,
  renderNotesMarkdown,
  renderSubtaskFiles,
  renderProposalReviewMarkdown
} from './renderers'
import {
  buildAmendSplitPrompt,
  buildClarifyPrompt,
  buildMasterReviewPrompt,
  buildPlanProposalPrompt,
  buildSplitTaskGraphPrompt,
  buildProposalReviewPrompt,
  buildSynthesisStepAPrompt,
  buildSynthesisStepBPrompt,
  loadRubricText
} from './rubrics'
import {
  auditOutsideSnapshotReads,
  createScrubbedSnapshot,
  type CreateScrubbedSnapshotOptions,
  type ScrubbedSnapshotHandle
} from './snapshots'
import { evaluatePassProvenance, evaluateTaskState,
  gateReadyToMerge, type EvaluatedTaskState } from './state'
import { WorkflowChangeRefusedError, computeWorkflowChange } from './workflowChange'
import { validateAndNormalizeTaskGraph } from './taskGraph'
import { indexPath as getWorktreeIndexPath, readIndex, removeEntry, validateIndex } from './taskWorktrees'
import {
  computeRepoId,
  computeUnifiedDiff,
  formatNoteId,
  formatProposalId,
  getSmartFlowsHomeDir,
  pad2,
  parseProposalNumber,
  readJsonFile,
  readJsonIfExists,
  sanitizeSlug,
  sha256File,
  sha256FileIfExists,
  sha256Text,
  writeJsonAtomic,
  writeTextAtomic
} from './utils'

export type SmartFlowsLiveEvent =
  | {
      type: 'agent-run-started'
      agentRunId: string
      taskSlug: string
      command: string
      agentId: string
      provider: CliProviderId
      model: string
      startedAt: string
    }
  | {
      type: 'agent-cli-event'
      agentRunId: string
      taskSlug: string
      agentId: string
      event: CliEvent
    }
  | {
      type: 'agent-run-finished'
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
      taskSlug: string
      badge: string
      reason: string
    }
  | {
      type: 'implementation-updated'
      taskSlug: string
      reason: string
      scopeId?: string
    }
  /** Something about the task changed. Says nothing about its state, and never syncs to GitHub. */
  | {
      type: 'task-activity'
      taskSlug: string
      reason: string
    }
  | { type: 'project-updated' }
  | { type: 'projects-updated' }

/**
 * Remarks that did not block the approved plan: notes, and `MODERATE` or `MINOR` findings.
 * Reviews of other versions of the plan do not count.
 */
function collectPlanReviewNotes(
  taskDir: string,
  reviews: ReadonlyArray<{ jsonPath: string; targetSha256: string }>,
  approvedSha256: string
): string[] {
  return reviews
    .filter((r) => r.targetSha256 === approvedSha256)
    .flatMap((r) => {
      const review = readJsonIfExists(path.join(taskDir, r.jsonPath), MasterReviewArtifactSchema)
      if (!review) return []
      const findings = review.blockingIssues
        .filter((f) => f.severity === 'MODERATE' || f.severity === 'MINOR')
        .map((f) => `${review.id} ${f.severity}: ${f.title}. ${f.evidence} Suggested: ${f.suggestedFix}`)
      return [...findings, ...review.nonBlockingNotes.map((n) => `${review.id} note: ${n}`)]
    })
}

export class CasConflictError extends Error {
  readonly code = 'CAS_CONFLICT' as const
  readonly currentSha256: string | null

  constructor(message: string, currentSha256: string | null) {
    super(message)
    this.name = 'CasConflictError'
    this.currentSha256 = currentSha256
  }
}

/** Neither the manifest nor the brief exists. Any other read failure is a different error. */
export class TaskNotFoundError extends Error {
  readonly code = 'TASK_NOT_FOUND' as const

  constructor(slug: string, taskDir: string) {
    super(`Task '${slug}' does not exist at ${taskDir}`)
    this.name = 'TaskNotFoundError'
  }
}

export class WorktreeSlugConflictError extends Error {
  readonly code = 'WORKTREE_SLUG_CONFLICT' as const

  constructor(slug: string) {
    super(
      `Task slug '${slug}' is already reserved by a GitHub worktree task in the worktree index.`
    )
    this.name = 'WorktreeSlugConflictError'
  }
}

/** For callers that answer a request as soon as the work has really started. */
export interface StartHook {
  /** Called once, when the first lease of the work is registered. */
  onStarted?: () => void
}

export type TaskOriginEnricher = (
  slug: string,
  entry: TaskWorktreeEntry
) => Partial<TaskOriginWire> | undefined

export type ResolvedTaskLocation =
  | {
      kind: 'primary'
      engine: SmartFlowsEngine
      taskDir: string
    }
  | {
      kind: 'worktree'
      engine: SmartFlowsEngine
      taskDir: string
      entry: TaskWorktreeEntry
    }

export interface SmartFlowsEngineOptions {
  repoRoot: string
  /** Optional parent repo root from which live `smartflows.json` is loaded (used by worktree delegates). */
  configRoot?: string
  /** Optional home dir override for `~/.smartflows` worktrees/locks/work (useful in tests). */
  homeDir?: string
  registry?: CliAgentRegistry
  lockDir?: string
  workRootDir?: string
  /** How a build keeps the machine awake. Tests inject a launcher. */
  keepAwake?: ImplementationEnv['keepAwake']
  onEvent?: (event: SmartFlowsLiveEvent) => void
  /** Internal flag marking a per-worktree delegate engine (never resolves nested delegates). */
  isWorktreeDelegate?: boolean
  /** Default: the production backends, created on first use. */
  sandboxRegistry?: SandboxRegistry
  credentialBridge?: CredentialBridge
}

/** What a delegate shares with the engine that created it. */
interface DelegateLink {
  branch: string
  sandboxFor: (config: EffectiveSmartFlowsConfig) => SandboxRegistry
  onMilestone: OnMilestone
}

function unwrapOuterMarkdownFence(rawText: string): string {
  const trimmed = rawText.trim()
  const match = /^```(?:markdown|md)\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed)
  return match ? match[1]!.trim() + '\n' : trimmed + '\n'
}

export class SmartFlowsEngine {
  readonly repoRoot: string
  readonly configRoot: string
  readonly homeDir: string
  readonly parentRepoId: string
  readonly registry: CliAgentRegistry
  readonly lockDir: string
  readonly workRootDir: string
  private readonly isWorktreeDelegate: boolean
  private readonly onEvent?: (event: SmartFlowsLiveEvent) => void
  private readonly keepAwake?: SmartFlowsEngineOptions['keepAwake']
  private readonly activeAborts = new Map<string, AbortController>()
  private readonly activeAbortsBySlug = new Map<string, Set<string>>()
  private readonly delegates = new Map<string, SmartFlowsEngine>()
  private cachedIndexMtimeMs: number | null = null
  private cachedIndex: TaskWorktreeIndex | null = null
  private worktreeIndexWarnings: string[] = []
  private originEnricher?: TaskOriginEnricher
  private readonly credentialBridge?: CredentialBridge
  private readonly link?: DelegateLink
  private readonly injectedSandbox?: SandboxRegistry
  /** One per image and slot limit, because both can change while a server runs. */
  private readonly sandboxes = new Map<string, SandboxRegistry>()
  private readonly activeSandboxWork = new Set<Promise<unknown>>()
  private milestoneHandler?: OnMilestone

  constructor(opts: SmartFlowsEngineOptions, link?: DelegateLink) {
    this.repoRoot = path.resolve(opts.repoRoot)
    this.configRoot = path.resolve(opts.configRoot ?? opts.repoRoot)
    this.homeDir = opts.homeDir ?? getSmartFlowsHomeDir()
    this.parentRepoId = computeRepoId(this.repoRoot)
    this.registry = opts.registry ?? new CliAgentRegistry()
    this.lockDir = opts.lockDir ?? path.join(this.homeDir, 'locks')
    this.workRootDir = opts.workRootDir ?? path.join(this.homeDir, 'work')
    this.onEvent = opts.onEvent
    this.keepAwake = opts.keepAwake
    this.isWorktreeDelegate = Boolean(opts.isWorktreeDelegate)
    this.injectedSandbox = opts.sandboxRegistry
    this.credentialBridge = opts.credentialBridge
    this.link = link
  }

  /** Awaited at each implementation milestone, also for tasks in GitHub worktrees. */
  setMilestoneHandler(handler: OnMilestone | undefined): void {
    this.milestoneHandler = handler
  }

  /** The long-lived registry, so every run of this engine shares its slots. */
  getSandboxRegistry(config = this.getProjectConfig()): SandboxRegistry {
    if (this.link) return this.link.sandboxFor(config)
    if (this.injectedSandbox) return this.injectedSandbox
    const { image, maxConcurrent } = config.implementation.sandbox
    const key = JSON.stringify([image, maxConcurrent])
    let registry = this.sandboxes.get(key)
    if (!registry) {
      registry = createDefaultSandboxRegistry({
        config: config.implementation.sandbox,
        homeDir: this.homeDir
      })
      this.sandboxes.set(key, registry)
    }
    return registry
  }

  /** Removes sandboxes whose owning process is dead. */
  reapSandboxes(): Promise<ReapReport> {
    return this.getSandboxRegistry().reapOrphans()
  }

  /**
   * Aborts everything and waits until sandboxes are gone, at most `timeoutMs`. Returns
   * false when some may be left, which the next start removes. The engine is done after this.
   */
  async shutdown(timeoutMs = 10_000): Promise<boolean> {
    const engines = [this, ...this.delegates.values()]
    this.cancelAllRuns()
    const registries = [...this.sandboxes.values()]
    if (this.injectedSandbox) registries.push(this.injectedSandbox)
    const work = Promise.allSettled([
      ...registries.map((r) => r.closeAll()),
      ...engines.flatMap((e) => [...e.activeSandboxWork])
    ]).then((results) =>
      results.slice(0, registries.length).every((result) => result.status === 'fulfilled')
    )
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<boolean>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs)
    })
    try {
      return await Promise.race([work, timeout])
    } finally {
      clearTimeout(timer)
    }
  }

  setOriginEnricher(enricher: TaskOriginEnricher | undefined): void {
    this.originEnricher = enricher
  }

  getWorktreeIndexWarnings(): string[] {
    return [...this.worktreeIndexWarnings]
  }

  getProjectConfig(): EffectiveSmartFlowsConfig {
    return loadProjectConfig(this.configRoot).effective
  }

  private async resolveTaskConfigInternal(slug: string): Promise<{
    taskDir: string
    config: EffectiveSmartFlowsConfig
    workflow: TaskWorkflowWire
    issue?: WorkflowIssueWire
    error?: UnknownWorkflowError | WorkflowUnavailableError
  }> {
    const loaded = loadProjectConfig(this.configRoot)
    const projectConfig = loaded.effective
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, projectConfig)
      if (loc.kind === 'worktree') {
        return loc.engine.resolveTaskConfigInternal(cleanSlug)
      }
    }
    const taskDir = await this.requireTask(cleanSlug, projectConfig)
    const manifest = loadManifest(taskDir)
    const choice: WorkflowChoice = manifest.workflow ?? null
    try {
      const resolved = resolveWorkflow(loaded.raw, choice)
      return {
        taskDir,
        config: resolved.config,
        workflow: { choice: resolved.choice, name: resolved.name }
      }
    } catch (err) {
      if (err instanceof UnknownWorkflowError || err instanceof WorkflowUnavailableError) {
        const canChange = !hasRecords(loadImplementationRecords(taskDir))
        const validNames = workflowNames(loaded.raw, BUILTIN_PRESETS)
        const name = err.workflowName
        const hint = canChange
          ? `Change the task's workflow or restore '${name}' in smartflows.json.`
          : `Implementation has already started, so restore '${name}' in smartflows.json.`
        const issue: WorkflowIssueWire = {
          name,
          reason: `${err.message} ${hint}`,
          validNames,
          canChange
        }
        const workflow: TaskWorkflowWire = { choice, name, issue }
        return {
          taskDir,
          config: projectConfig,
          workflow,
          issue,
          error: err
        }
      }
      throw err
    }
  }

  async getTaskConfig(slug: string): Promise<{
    config: EffectiveSmartFlowsConfig
    workflow: TaskWorkflowWire
    issue?: WorkflowIssueWire
  }> {
    const res = await this.resolveTaskConfigInternal(slug)
    return {
      config: res.config,
      workflow: res.workflow,
      ...(res.issue ? { issue: res.issue } : {})
    }
  }

  async requireTaskConfig(slug: string): Promise<{
    config: EffectiveSmartFlowsConfig
    workflow: TaskWorkflowWire
  }> {
    const res = await this.resolveTaskConfigInternal(slug)
    if (res.error) throw res.error
    return {
      config: res.config,
      workflow: res.workflow
    }
  }

  async previewTaskWorkflow(
    slug: string,
    choice: WorkflowChoice
  ): Promise<WorkflowChangePreviewWire> {
    const loaded = loadProjectConfig(this.configRoot)
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, loaded.effective)
      if (loc.kind === 'worktree') {
        return loc.engine.previewTaskWorkflow(cleanSlug, choice)
      }
    }
    const taskDir = await this.requireTask(cleanSlug, loaded.effective)
    await reapStaleInFlightRuns(taskDir)
    const manifest = loadManifest(taskDir)
    const liveRuns = loadLiveRuns(taskDir)
    return computeWorkflowChange({
      taskDir,
      manifest,
      rawConfig: loaded.raw,
      toChoice: choice,
      liveRuns
    }).preview
  }

  async setTaskWorkflow(params: {
    slug: string
    workflow: WorkflowChoice
    token: string
  }): Promise<EvaluatedTaskState> {
    const initialConfig = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, initialConfig)
      if (loc.kind === 'worktree') {
        return loc.engine.setTaskWorkflow({ ...params, slug: cleanSlug })
      }
    }
    const taskDir = await this.requireTask(cleanSlug, initialConfig)
    await reapStaleInFlightRuns(taskDir)

    let nextConfig!: EffectiveSmartFlowsConfig
    let nextState!: EvaluatedTaskState
    let changeReason!: string

    await withTaskLock(taskDir, () => {
      const loaded = loadProjectConfig(this.configRoot)
      const manifest = loadManifest(taskDir)
      const liveRuns = loadLiveRuns(taskDir)
      const computed = computeWorkflowChange({
        taskDir,
        manifest,
        rawConfig: loaded.raw,
        toChoice: params.workflow,
        liveRuns
      })

      if (computed.preview.token !== params.token) {
        throw new WorkflowChangeRefusedError(
          'WORKFLOW_CHANGE_STALE_TOKEN',
          'Workflow change preview is stale because the task or configuration changed. Preview again before applying.'
        )
      }

      if (params.workflow === null) {
        manifest.workflow = undefined
      } else {
        manifest.workflow = params.workflow
      }
      manifest.preset = computed.toBasePreset
      if (computed.preview.approvalWithdrawn) {
        manifest.approval = undefined
      }
      saveManifestUnsafe(taskDir, manifest)

      nextConfig = computed.toConfig
      nextState = computed.toState
      const label =
        params.workflow === null
          ? `follow project (${computed.preview.to.name})`
          : computed.preview.to.name
      changeReason = computed.preview.approvalWithdrawn
        ? `Changed workflow to ${label} (approval withdrawn)`
        : `Changed workflow to ${label}`
    })

    this.emitTaskUpdated(cleanSlug, nextState.badge, changeReason)

    this.autoCommitTask({
      repoRoot: this.repoRoot,
      tasksDir: nextConfig.tasksDir,
      slug: cleanSlug,
      message: `chore(smartflows): set task ${cleanSlug} workflow`,
      config: nextConfig
    })

    return nextState
  }

  private readCachedWorktreeIndex(): TaskWorktreeIndex {
    if (this.isWorktreeDelegate) {
      return { version: 1, entries: [] }
    }
    const idxPath = getWorktreeIndexPath(this.homeDir, this.parentRepoId)
    if (!fs.existsSync(idxPath)) {
      this.cachedIndexMtimeMs = null
      this.cachedIndex = null
      return { version: 1, entries: [] }
    }
    try {
      const mtime = fs.statSync(idxPath).mtimeMs
      if (this.cachedIndex && this.cachedIndexMtimeMs === mtime) {
        return this.cachedIndex
      }
      const idx = readIndex({ homeDir: this.homeDir, parentRepoId: this.parentRepoId })
      this.cachedIndexMtimeMs = mtime
      this.cachedIndex = idx
      return idx
    } catch {
      return { version: 1, entries: [] }
    }
  }

  private getOrCreateDelegate(entry: TaskWorktreeEntry): SmartFlowsEngine {
    const existing = this.delegates.get(entry.slug)
    if (
      existing &&
      existing.repoRoot === path.resolve(entry.worktreeDir) &&
      existing.link?.branch === entry.branch
    ) {
      return existing
    }
    const delegate = new SmartFlowsEngine(
      {
        repoRoot: entry.worktreeDir,
        configRoot: this.configRoot,
        homeDir: this.homeDir,
        registry: this.registry,
        lockDir: this.lockDir,
        workRootDir: this.workRootDir,
        onEvent: this.onEvent,
        keepAwake: this.keepAwake,
        isWorktreeDelegate: true,
        credentialBridge: this.credentialBridge
      },
      {
        branch: entry.branch,
        sandboxFor: (config) => this.getSandboxRegistry(config),
        onMilestone: async (event) => this.milestoneHandler?.(event)
      }
    )
    this.delegates.set(entry.slug, delegate)
    return delegate
  }

  resolveTaskLocation(slug: string, config = this.getProjectConfig()): ResolvedTaskLocation {
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const idx = this.readCachedWorktreeIndex()
      const entry = idx.entries.find((e) => e.slug === cleanSlug)
      if (entry && fs.existsSync(entry.worktreeDir) && fs.existsSync(path.join(entry.worktreeDir, '.git'))) {
        const delegate = this.getOrCreateDelegate(entry)
        return {
          kind: 'worktree',
          engine: delegate,
          taskDir: delegate.getTaskDir(cleanSlug, config),
          entry
        }
      }
    }
    return {
      kind: 'primary',
      engine: this,
      taskDir: path.join(this.repoRoot, config.tasksDir, cleanSlug)
    }
  }

  getTaskDir(slug: string, config = this.getProjectConfig()): string {
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, config)
      if (loc.kind === 'worktree') {
        return loc.taskDir
      }
    }
    return path.join(this.repoRoot, config.tasksDir, cleanSlug)
  }

  cancelAgentRun(agentRunId: string): boolean {
    const ac = this.activeAborts.get(agentRunId)
    if (ac) {
      ac.abort()
      return true
    }
    for (const del of this.delegates.values()) {
      if (del.cancelAgentRun(agentRunId)) return true
    }
    return false
  }

  cancelTaskRuns(slug: string): number {
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug)
      if (loc.kind === 'worktree') {
        return loc.engine.cancelTaskRuns(cleanSlug)
      }
    }
    const ids = this.activeAbortsBySlug.get(cleanSlug)
    if (!ids || ids.size === 0) return 0
    let count = 0
    for (const id of [...ids]) {
      const ac = this.activeAborts.get(id)
      if (ac) {
        ac.abort()
        count += 1
      }
    }
    return count
  }

  cancelAllRuns(): void {
    for (const ac of this.activeAborts.values()) {
      ac.abort()
    }
    this.activeAborts.clear()
    this.activeAbortsBySlug.clear()
    for (const del of this.delegates.values()) {
      del.cancelAllRuns()
    }
  }

  async doctor(opts?: { includeUsageProbe?: boolean }): Promise<DoctorReport> {
    return runDoctor({
      repoRoot: this.configRoot,
      registry: this.registry,
      workRootDir: this.workRootDir,
      homeDir: this.homeDir,
      includeUsageProbe: opts?.includeUsageProbe,
      sandboxRegistry: this.getSandboxRegistry(),
      credentialBridge: this.credentialBridge
    })
  }

  listTaskSlugs(): string[] {
    const config = this.getProjectConfig()
    const slugs = new Set<string>()
    const root = path.join(this.repoRoot, config.tasksDir)
    if (fs.existsSync(root)) {
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (
          d.isDirectory() &&
          !d.name.startsWith('.') &&
          fs.existsSync(path.join(root, d.name, 'data', 'manifest.json'))
        ) {
          slugs.add(d.name)
        }
      }
    }

    if (!this.isWorktreeDelegate) {
      const idxPath = getWorktreeIndexPath(this.homeDir, this.parentRepoId)
      if (fs.existsSync(idxPath)) {
        const { valid, missing } = validateIndex({
          homeDir: this.homeDir,
          parentRepoId: this.parentRepoId
        })
        if (missing.length > 0) {
          for (const m of missing) {
            this.delegates.delete(m.slug)
            const msg = `GitHub worktree for task '${m.slug}' is missing on disk and was pruned from the index.`
            if (!this.worktreeIndexWarnings.includes(msg)) {
              this.worktreeIndexWarnings.push(msg)
            }
            void removeEntry({
              homeDir: this.homeDir,
              parentRepoId: this.parentRepoId,
              slug: m.slug
            }).catch(() => {})
          }
          this.cachedIndex = null
          this.cachedIndexMtimeMs = null
        }
        for (const entry of valid) {
          const wtTaskDir = path.join(entry.worktreeDir, config.tasksDir, entry.slug)
          if (
            fs.existsSync(path.join(wtTaskDir, 'data', 'manifest.json')) ||
            fs.existsSync(path.join(wtTaskDir, '00-task-brief.md'))
          ) {
            slugs.add(entry.slug)
          }
        }
      }
    }

    return [...slugs].sort()
  }

  /** Status of every task. A task whose files cannot be read is reported and does not hide the others. */
  async listTaskStatuses() {
    const statuses: Array<{ slug: string } & Awaited<ReturnType<SmartFlowsEngine['getTaskStatus']>>> = []
    const unreadable: UnreadableTaskWire[] = []
    const results = await Promise.all(
      this.listTaskSlugs().map(async (slug) => {
        try {
          return { slug, status: await this.getTaskStatus(slug) }
        } catch (err) {
          return { slug, error: describeReadError(err) }
        }
      })
    )
    for (const r of results) {
      if (r.status) statuses.push({ slug: r.slug, ...r.status })
      else unreadable.push({ slug: r.slug, error: r.error })
    }
    return { statuses, unreadable }
  }

  async getTaskStatus(slug: string): Promise<{
    manifest: TaskManifest
    state: EvaluatedTaskState
    config: EffectiveSmartFlowsConfig
    workflow: TaskWorkflowWire
    taskDir: string
    origin?: TaskOriginWire
  }> {
    const projectConfig = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, projectConfig)
      if (loc.kind === 'worktree') {
        const inner = await loc.engine.getTaskStatus(cleanSlug)
        const prov = readJsonIfExists(
          path.join(inner.taskDir, 'data', '00-github-intake.json'),
          GithubIntakeProvenanceSchema
        )
        const enriched = this.originEnricher?.(cleanSlug, loc.entry)
        const origin: TaskOriginWire = {
          kind: 'github',
          issueNumber: prov?.issueNumber ?? loc.entry.issueNumber,
          issueUrl: prov?.issueUrl ?? '',
          branch: loc.entry.branch,
          ...(enriched ?? {})
        }
        return { ...inner, origin }
      }
    }
    return this.evaluateTask(cleanSlug, await this.resolveTaskConfigInternal(cleanSlug))
  }

  /** The state of a task that this engine owns, under an already resolved configuration. */
  private async evaluateTask(
    slug: string,
    resolved: {
      taskDir: string
      config: EffectiveSmartFlowsConfig
      workflow: TaskWorkflowWire
      issue?: WorkflowIssueWire
    }
  ): Promise<{
    manifest: TaskManifest
    state: EvaluatedTaskState
    config: EffectiveSmartFlowsConfig
    workflow: TaskWorkflowWire
    taskDir: string
  }> {
    const { taskDir, config, workflow, issue } = resolved
    await reapStaleInFlightRuns(taskDir)
    const manifest = loadManifest(taskDir)
    const implementation = await readImplementationState(
      this.implementationEnv(slug, config),
      manifest,
      loadLiveRuns(taskDir)
    )
    const state = evaluateTaskState({
      taskDir,
      manifest,
      config,
      implementation: implementation?.state,
      workflowIssue: issue
    })
    // Added after the evaluation, so that nothing is decided from it.
    if (state.implementation) {
      state.implementation = this.withActivity(state.implementation, taskDir)
    }
    return { manifest, state, config, workflow, taskDir }
  }

  /**
   * The status that follows finished work. A `smartflows.json` that broke during the run must not
   * turn that work into a failure, so the configuration of the run describes it then.
   * Never use it to start work.
   */
  private async statusAfterRun(
    slug: string,
    used: { config: EffectiveSmartFlowsConfig; workflow: TaskWorkflowWire }
  ) {
    try {
      return await this.getTaskStatus(slug)
    } catch (err) {
      try {
        loadProjectConfig(this.configRoot)
      } catch {
        const taskDir = this.getTaskDir(slug, used.config)
        return this.evaluateTask(slug, { ...used, taskDir })
      }
      throw err
    }
  }

  /**
   * Returns the directory of an existing task, and adopts a folder that only has a brief.
   * Every write calls this before its first lock, because the lock creates the directory.
   */
  async requireTask(slug: string, config = this.getProjectConfig()): Promise<string> {
    const cleanSlug = sanitizeSlug(slug)
    const taskDir = this.getTaskDir(cleanSlug, config)
    if (!fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))) {
      if (!fs.existsSync(path.join(taskDir, '00-task-brief.md'))) {
        throw new TaskNotFoundError(cleanSlug, taskDir)
      }
      await this.adoptExistingTaskFolder(cleanSlug, config)
    }
    return taskDir
  }

  private async adoptExistingTaskFolder(
    slug: string,
    config: EffectiveSmartFlowsConfig
  ): Promise<TaskManifest> {
    const taskDir = this.getTaskDir(slug, config)
    const briefAbs = path.join(taskDir, '00-task-brief.md')
    const now = new Date().toISOString()
    const briefSha = sha256File(briefAbs)
    const masterAbs = path.join(taskDir, '02-master-plan.md')
    const masterSha = sha256FileIfExists(masterAbs)

    const manifest: TaskManifest = {
      version: 1,
      slug,
      createdAt: now,
      updatedAt: now,
      preset: config.preset,
      brief: { path: '00-task-brief.md', sha256: briefSha },
      proposals: [],
      proposalReviews: [],
      masterReviews: []
    }

    if (masterSha) {
      const ledgerRel = 'data/02-findings-ledger.json'
      const decisionsRel = 'data/02-decisions.json'
      const histRel = 'data/02-master-plan-history/v01.md'
      writeTextAtomic(path.join(taskDir, histRel), fs.readFileSync(masterAbs, 'utf-8'))
      if (!fs.existsSync(path.join(taskDir, ledgerRel))) {
        writeJsonAtomic(path.join(taskDir, ledgerRel), {
          version: 1,
          updatedAt: now,
          targetMasterSha256: masterSha,
          entries: []
        })
      }
      if (!fs.existsSync(path.join(taskDir, decisionsRel))) {
        writeJsonAtomic(path.join(taskDir, decisionsRel), {
          version: 1,
          updatedAt: now,
          targetMasterSha256: masterSha,
          executiveSummary: 'Adopted pre-existing master plan.',
          decisions: []
        })
      }
      manifest.masterPlan = {
        path: '02-master-plan.md',
        sha256: masterSha,
        briefSha256: briefSha,
        revision: 1,
        updatedAt: now,
        lastAuthor: 'human',
        findingsLedgerPath: ledgerRel,
        decisionsPath: decisionsRel,
        history: [
          {
            revision: 1,
            sha256: masterSha,
            briefSha256: briefSha,
            historyPath: histRel,
            createdAt: now,
            author: 'human',
            inputNoteIds: []
          }
        ]
      }
    }

    fs.mkdirSync(path.join(taskDir, 'data'), { recursive: true })
    fs.mkdirSync(path.join(taskDir, '.smartflows', 'staging'), { recursive: true })
    fs.mkdirSync(path.join(taskDir, '.smartflows', 'logs'), { recursive: true })
    applyTaskGitignorePolicy(taskDir, config)
    writeJsonAtomic(path.join(taskDir, 'data', 'manifest.json'), manifest)
    return manifest
  }

  /**
   * `smartflows new <slug>` — creates `tasks/<slug>/00-task-brief.md`, `data/manifest.json`,
   * `data/00-notes.json`, and gitignored `.smartflows/` folders.
   */
  async createTask(params: {
    slug: string
    workflow?: WorkflowChoice
    briefContent?: string
    briefFilePath?: string
    /** Internal option used by GitHub IntakeWorker after `ensureTaskWorktree`. */
    allowIndexedWorktree?: boolean
  }): Promise<{ slug: string; taskDir: string; manifest: TaskManifest }> {
    const loaded = loadProjectConfig(this.configRoot)
    const projectConfig = loaded.effective
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, projectConfig)
      if (loc.kind === 'worktree') {
        if (params.allowIndexedWorktree) {
          return loc.engine.createTask({
            slug,
            workflow: params.workflow,
            briefContent: params.briefContent,
            briefFilePath: params.briefFilePath
          })
        }
        throw new WorktreeSlugConflictError(slug)
      }
    }
    const taskDir = path.join(this.repoRoot, projectConfig.tasksDir, slug)
    const manifestPath = path.join(taskDir, 'data', 'manifest.json')
    if (fs.existsSync(manifestPath)) {
      throw new Error(`Task '${slug}' already exists at ${taskDir}`)
    }

    const workflowChoice: WorkflowChoice = params.workflow ?? null
    const resolved = resolveWorkflow(loaded.raw, workflowChoice)

    const briefAbs = path.join(taskDir, '00-task-brief.md')
    let briefText: string
    if (params.briefFilePath) {
      briefText = fs.readFileSync(path.resolve(this.repoRoot, params.briefFilePath), 'utf-8')
    } else if (params.briefContent !== undefined) {
      briefText = params.briefContent
    } else if (fs.existsSync(briefAbs)) {
      briefText = fs.readFileSync(briefAbs, 'utf-8')
    } else {
      briefText = `# Task Brief: ${slug}\n\nDescribe the problem, goals, constraints, and acceptance criteria here.\n`
    }

    fs.mkdirSync(path.join(taskDir, 'data'), { recursive: true })
    fs.mkdirSync(path.join(taskDir, '.smartflows', 'staging'), { recursive: true })
    fs.mkdirSync(path.join(taskDir, '.smartflows', 'logs'), { recursive: true })
    fs.mkdirSync(path.join(taskDir, '.smartflows', 'assets'), { recursive: true })

    writeTextAtomic(briefAbs, briefText)
    const briefSha = sha256Text(briefText)
    const now = new Date().toISOString()

    const notesInit: NotesArtifact = { version: 1, notes: [] }
    writeJsonAtomic(path.join(taskDir, 'data', '00-notes.json'), notesInit)
    writeTextAtomic(path.join(taskDir, '00-notes.md'), renderNotesMarkdown(notesInit))

    const manifest: TaskManifest = {
      version: 1,
      slug,
      createdAt: now,
      updatedAt: now,
      preset: resolved.basePreset,
      ...(workflowChoice !== null ? { workflow: workflowChoice } : {}),
      brief: {
        path: '00-task-brief.md',
        sha256: briefSha
      },
      proposals: [],
      proposalReviews: [],
      masterReviews: []
    }

    applyTaskGitignorePolicy(taskDir, resolved.config)
    writeJsonAtomic(manifestPath, manifest)
    this.emitTaskUpdated(slug, 'NEW', 'Task created')
    return { slug, taskDir, manifest }
  }

  /**
   * Appends a human extra-note / revision directive (`NOTE-01..ZZ`) inside `task.lock`.
   */
  async addHumanNote(params: {
    slug: string
    text: string
    author?: string
    scope?: 'global' | 'scoped'
    targetIds?: string[]
  }, config = this.getProjectConfig()): Promise<HumanNote> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, config)
      if (loc.kind === 'worktree') return loc.engine.addHumanNote(params, config)
    }
    const taskDir = await this.requireTask(slug, config)

    const added = await withTaskLock(taskDir, () => {
      const notesPath = path.join(taskDir, 'data', '00-notes.json')
      const current: NotesArtifact =
        readJsonIfExists(notesPath, NotesArtifactSchema) ?? { version: 1, notes: [] }
      const nextId = formatNoteId(current.notes.length + 1)
      const note: HumanNote = {
        id: nextId,
        createdAt: new Date().toISOString(),
        author: params.author ?? 'human',
        text: params.text.trim(),
        scope: params.scope ?? 'global',
        targetIds: params.targetIds ?? []
      }
      current.notes.push(note)
      writeJsonAtomic(notesPath, current)
      writeTextAtomic(path.join(taskDir, '00-notes.md'), renderNotesMarkdown(current))
      return note
    })
    this.emitTaskActivity(slug, 'Note added')
    return added
  }

  /**
   * Updates `00-task-brief.md` (recording new `brief.sha256` so `evaluateTaskState`
   * flags older artifacts `staleBrief: true`). Supports optional CAS `expectedSha256`
   * checked atomically inside `withTaskLock`.
   */
  async updateBrief(
    slug: string,
    newBriefMarkdown: string,
    opts?: { expectedSha256?: string }
  ): Promise<{ briefSha256: string }> {
    const config = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, config)
      if (loc.kind === 'worktree') return loc.engine.updateBrief(cleanSlug, newBriefMarkdown, opts)
    }
    const taskDir = await this.requireTask(cleanSlug, config)
    return withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      const briefAbs = path.join(taskDir, manifest.brief.path)
      const diskSha = sha256FileIfExists(briefAbs)
      if (opts?.expectedSha256 && diskSha && diskSha !== opts.expectedSha256) {
        throw new CasConflictError(
          `CAS conflict: ${manifest.brief.path} changed on disk (expected ${opts.expectedSha256.slice(0, 8)}, found ${diskSha.slice(0, 8)}). Reload before saving.`,
          diskSha
        )
      }
      writeTextAtomic(briefAbs, newBriefMarkdown)
      const sha = sha256Text(newBriefMarkdown)
      manifest.brief.sha256 = sha
      saveManifestUnsafe(taskDir, manifest)
      this.emitTaskUpdated(cleanSlug, 'WORKBENCH_READY', 'Task brief updated')
      return { briefSha256: sha }
    })
  }

  /**
   * Saves a direct Web UI edit to `02-master-plan.md` with CAS `expectedSha256` protection.
   */
  async saveHumanMasterPlanEdit(params: {
    slug: string
    content: string
    expectedSha256?: string
  }): Promise<{ sha256: string; revision: number }> {
    const config = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, config)
      if (loc.kind === 'worktree') return loc.engine.saveHumanMasterPlanEdit(params)
    }
    const taskDir = await this.requireTask(cleanSlug, config)
    return withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      const masterAbs = path.join(taskDir, '02-master-plan.md')
      const diskSha = sha256FileIfExists(masterAbs)
      if (params.expectedSha256 && diskSha && diskSha !== params.expectedSha256) {
        throw new CasConflictError(
          `CAS conflict: 02-master-plan.md changed on disk (expected ${params.expectedSha256.slice(0, 8)}, found ${diskSha.slice(0, 8)}). Reload before saving.`,
          diskSha
        )
      }
      writeTextAtomic(masterAbs, params.content)
      const newSha = sha256Text(params.content)
      const nextRev = (manifest.masterPlan?.revision ?? 0) + 1
      const now = new Date().toISOString()
      const histRel = `data/02-master-plan-history/v${pad2(nextRev)}.md`
      writeTextAtomic(path.join(taskDir, histRel), params.content)

      const briefSha = sha256FileIfExists(path.join(taskDir, manifest.brief.path)) ?? manifest.brief.sha256
      manifest.masterPlan = {
        path: '02-master-plan.md',
        sha256: newSha,
        briefSha256: briefSha,
        revision: nextRev,
        updatedAt: now,
        lastAuthor: 'human',
        findingsLedgerPath: manifest.masterPlan?.findingsLedgerPath ?? 'data/02-findings-ledger.json',
        decisionsPath: manifest.masterPlan?.decisionsPath ?? 'data/02-decisions.json',
        history: [
          ...(manifest.masterPlan?.history ?? []),
          {
            revision: nextRev,
            sha256: newSha,
            briefSha256: briefSha,
            historyPath: histRel,
            createdAt: now,
            author: 'human',
            inputNoteIds: []
          }
        ]
      }
      saveManifestUnsafe(taskDir, manifest)
      this.emitTaskUpdated(cleanSlug, 'HUMAN_EDITED_DIFF_READY', 'Human edited 02-master-plan.md')
      return { sha256: newSha, revision: nextRev }
    })
  }

  /**
   * `smartflows plan <slug>` — Deterministic inventory (`00-context.json` + `ffmpeg` frames)
   * -> conditional Clarify Gate (`pausedAtClarify: true` if questions > 0)
   * -> parallel blind Plan Proposals -> configured Cross-Reviews -> pause at Workbench.
   */
  async runPlanBatch(params: {
    slug: string
    agents?: string[]
    reviewsPerPlan?: number | 'all-peers'
    includeWorkingTree?: boolean
    skipClarify?: boolean
    notes?: string
  } & StartHook): Promise<{
    pausedAtClarify: boolean
    clarifications?: ClarificationsArtifact
    proposalsCreated: string[]
    reviewsCreated: string[]
    state: EvaluatedTaskState
  }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug)
      if (loc.kind === 'worktree') {
        return loc.engine.runPlanBatch({ ...params, includeWorkingTree: false })
      }
    }
    const resolved = await this.requireTaskConfig(slug)
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)
    const includeWorkingTree = this.isWorktreeDelegate
      ? false
      : (params.includeWorkingTree ?? config.safety.includeWorkingTreeInSnapshots)

    const planLease = await this.startCommand(slug, {
      taskDir,
      command: 'plan',
      expectedWorkflow: workflow.choice
    })

    try {
      // 1. Deterministic Context Inventory (100% TypeScript code + ffprobe/ffmpeg)
      const context = await buildDeterministicContext({
        repoRoot: this.repoRoot,
        taskDir,
        tasksDir: config.tasksDir,
        includeWorkingTree
      })
      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const ctxSha = writeJsonAtomic(path.join(taskDir, 'data', '00-context.json'), context)
        const liveBriefSha = sha256File(path.join(taskDir, manifest.brief.path))
        manifest.brief.sha256 = liveBriefSha
        manifest.context = {
          path: 'data/00-context.json',
          sha256: ctxSha,
          headSha: context.headSha
        }
        saveManifestUnsafe(taskDir, manifest)
      })

      let scopedNoteId: string | undefined
      if (params.notes && params.notes.trim()) {
        const note = await this.addHumanNote({
          slug,
          text: params.notes,
          scope: 'scoped'
        }, config)
        scopedNoteId = note.id
      }

      // 2. Conditional Clarify Gate (§3.1 step 1)
      const manifestSnap = loadManifest(taskDir)
      const alreadyAnsweredForBrief = isClarifyAnsweredForCurrentBrief(taskDir, manifestSnap)

      const clarified =
        config.planning.clarify.enabled && !params.skipClarify && !alreadyAnsweredForBrief
      if (clarified) {
        const clarifyArtifact = await this.executeClarifyCheck({
          slug,
          taskDir,
          config,
          workflowChoice: workflow.choice,
          includeWorkingTree,
          onStarted: params.onStarted
        })
        if (clarifyArtifact.questions.length > 0) {
          await planLease.complete({ status: 'completed' })
          const { state } = await this.statusAfterRun(slug, resolved)
          this.emitTaskUpdated(slug, state.badge, 'Paused at Clarify Gate')
          return {
            pausedAtClarify: true,
            clarifications: clarifyArtifact,
            proposalsCreated: [],
            reviewsCreated: [],
            state
          }
        }
      }

      // 3. Blind Initial Plan Proposals
      const proposeOutcome = await this.runPropose(
        {
          slug,
          agents: params.agents ?? config.planning.proposals.agents,
          blind: config.planning.proposals.blind,
          includeWorkingTree,
          noteIds: scopedNoteId ? [scopedNoteId] : undefined,
          autoReview: false,
          onStarted: clarified ? undefined : params.onStarted
        },
        resolved
      )

      // 4. Configured Cross-Reviews across the newly created proposals
      const reviewsPerPlan =
        params.reviewsPerPlan ?? config.planning.crossReview.reviewsPerProposal
      const reviewsCreated = await this.runCrossReviewsForProposals({
        slug,
        taskDir,
        config,
        workflowChoice: workflow.choice,
        proposalIds: proposeOutcome.createdProposalIds,
        reviewsPerProposal: reviewsPerPlan,
        policy: config.planning.crossReview.policy,
        rubric: config.planning.crossReview.rubric,
        includeWorkingTree,
        noteIds: scopedNoteId ? [scopedNoteId] : undefined
      })

      this.autoCommitTask({
        repoRoot: this.repoRoot,
        tasksDir: config.tasksDir,
        slug,
        message: `smartflows(${slug}): initial plan proposals and cross-reviews`,
        config
      })

      await planLease.complete({ status: 'completed' })
      const { state } = await this.statusAfterRun(slug, resolved)
      this.emitTaskUpdated(slug, state.badge, 'Plan batch completed; Workbench ready')
      return {
        pausedAtClarify: false,
        proposalsCreated: proposeOutcome.createdProposalIds,
        reviewsCreated,
        state
      }
    } catch (err: any) {
      await planLease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    }
  }

  private async executeClarifyCheck(params: {
    slug: string
    taskDir: string
    config: EffectiveSmartFlowsConfig
    workflowChoice: WorkflowChoice
    includeWorkingTree: boolean
    onStarted?: () => void
  }): Promise<ClarificationsArtifact> {
    const { slug, taskDir, config, workflowChoice, includeWorkingTree, onStarted } = params
    const detections = await this.registry.detectAll()
    const resolved = resolveCallableAgentId({
      requestedAgentId: config.planning.clarify.agent,
      config,
      detections
    })

    const lease = await this.startCommand(slug, {
      taskDir,
      command: 'clarify',
      agents: [resolved.agentId],
      expectedWorkflow: workflowChoice
    }, onStarted)

    const snapshot = await this.createPlanningSnapshot({
      config,
      repoRoot: this.repoRoot,
      tasksDir: config.tasksDir,
      slug,
      includeWorkingTree,
      authorizedTaskRelativePaths: ['00-task-brief.md', 'data/00-context.json'],
      workRootDir: this.workRootDir
    }).catch(async (err) => {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    })

    try {
      const prompt = buildClarifyPrompt(slug, config.tasksDir)
      const ClarifyPayloadSchema = ClarificationsArtifactSchema.pick({ questions: true })
      const { result } = await this.invokeCliAgent({
        taskSlug: slug,
        taskDir,
        command: 'clarify',
        agentId: resolved.agentId,
        cwd: snapshot.snapshotDir,
        prompt,
        jsonSchema: CLARIFY_OUTPUT_JSON_SCHEMA,
        zodSchema: ClarifyPayloadSchema,
        config
      })

      if (result.error) {
        throw new Error(`Clarify agent '${resolved.agentId}' failed: ${result.error.message}`)
      }

      const payload = ClarifyPayloadSchema.parse(result.structuredOutput)
      const briefSha = sha256File(path.join(taskDir, '00-task-brief.md'))
      const artifact: ClarificationsArtifact = {
        version: 1,
        generatedAt: new Date().toISOString(),
        agentId: resolved.agentId,
        briefSha256: briefSha,
        questions: payload.questions
      }

      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const sha = writeJsonAtomic(
          path.join(taskDir, 'data', '00-clarifications.json'),
          artifact
        )
        writeTextAtomic(
          path.join(taskDir, '00-clarifications.md'),
          renderClarificationsMarkdown(artifact)
        )
        manifest.clarifications = {
          path: 'data/00-clarifications.json',
          sha256: sha,
          briefSha256: briefSha
        }
        saveManifestUnsafe(taskDir, manifest)
      })

      await lease.complete({
        status: 'completed',
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut
      })
      return artifact
    } catch (err: any) {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    } finally {
      snapshot.cleanup()
    }
  }

  /**
   * Records human answers to `00-clarifications.json` and renders `00-clarifications.md`.
   */
  async answerClarifications(params: {
    slug: string
    answers: Record<string, string>
    answeredBy?: string
  }): Promise<ClarificationsArtifact> {
    const config = this.getProjectConfig()
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, config)
      if (loc.kind === 'worktree') return loc.engine.answerClarifications(params)
    }
    const taskDir = await this.requireTask(slug, config)

    const updated = await withTaskLock(taskDir, () => {
      const clarPath = path.join(taskDir, 'data', '00-clarifications.json')
      const clar = readJsonIfExists(clarPath, ClarificationsArtifactSchema)
      if (!clar) {
        throw new Error(`No clarifications file found for task '${slug}'`)
      }
      const now = new Date().toISOString()
      for (const q of clar.questions) {
        const provided = params.answers[q.id]
        if (provided !== undefined && provided.trim()) {
          q.answer = provided.trim()
          q.answeredBy = params.answeredBy ?? 'human'
          q.answeredAt = now
        } else if (!q.answer) {
          q.answer = q.defaultOption
          q.answeredBy = params.answeredBy ?? 'human (default)'
          q.answeredAt = now
        }
      }
      const sha = writeJsonAtomic(clarPath, clar)
      writeTextAtomic(
        path.join(taskDir, '00-clarifications.md'),
        renderClarificationsMarkdown(clar)
      )
      const manifest = loadManifest(taskDir)
      manifest.clarifications = {
        path: 'data/00-clarifications.json',
        sha256: sha,
        briefSha256: clar.briefSha256
      }
      saveManifestUnsafe(taskDir, manifest)
      return clar
    })

    this.emitTaskUpdated(slug, 'WORKBENCH_READY', 'Clarifications answered')
    return updated
  }

  /**
   * `smartflows propose <slug>` — Spawns 1..N planning agents in `mode: 'read-only'`
   * inside scrubbed external snapshots, validates all 7 required `##` headings
   * (with 1 automatic heading-repair retry), buffers in `.smartflows/staging/`,
   * and atomically materializes `01-plan-proposal-XX.md` only after all finish!
   */
  async runPropose(
    params: {
      slug: string
      agents?: string[]
      blind?: boolean
      notes?: string
      noteIds?: string[]
      autoReview?: boolean
      includeWorkingTree?: boolean
    } & StartHook,
    preResolved?: { config: EffectiveSmartFlowsConfig; workflow: TaskWorkflowWire }
  ): Promise<{ createdProposalIds: string[]; createdReviewIds: string[] }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, preResolved?.config)
      if (loc.kind === 'worktree') {
        return loc.engine.runPropose({ ...params, includeWorkingTree: false }, preResolved)
      }
    }
    const resolved = preResolved ?? (await this.requireTaskConfig(slug))
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)
    const includeWorkingTree = this.isWorktreeDelegate
      ? false
      : (params.includeWorkingTree ?? config.safety.includeWorkingTreeInSnapshots)
    const blind = params.blind ?? false

    // Ensure 00-context.json exists
    if (!fs.existsSync(path.join(taskDir, 'data', '00-context.json'))) {
      const ctx = await buildDeterministicContext({
        repoRoot: this.repoRoot,
        taskDir,
        tasksDir: config.tasksDir,
        includeWorkingTree
      })
      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const ctxSha = writeJsonAtomic(path.join(taskDir, 'data', '00-context.json'), ctx)
        manifest.context = { path: 'data/00-context.json', sha256: ctxSha, headSha: ctx.headSha }
        saveManifestUnsafe(taskDir, manifest)
      })
    }

    const detections = await this.registry.detectAll()
    const requestedAgents = params.agents ?? config.planning.proposals.agents
    const resolvedAgents = requestedAgents.map((id) =>
      resolveCallableAgentId({ requestedAgentId: id, config, detections })
    )

    const inputNoteIds: string[] = [...(params.noteIds ?? [])]
    if (params.notes && params.notes.trim()) {
      const note = await this.addHumanNote({
        slug,
        text: params.notes,
        scope: blind ? 'scoped' : 'global'
      }, config)
      inputNoteIds.push(note.id)
    }

    // Allocate sequential proposal IDs (`P01..PNN`) inside short `task.lock`
    const allocated = await withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      const briefSha = sha256File(path.join(taskDir, manifest.brief.path))
      manifest.brief.sha256 = briefSha
      saveManifestUnsafe(taskDir, manifest)

      // Also counts the files of runs in flight. Otherwise two of them would share one ID.
      const reserved = loadLiveRuns(taskDir).flatMap((r) =>
        r.outputs.map((file) => Number(/^01-plan-proposal-(\d+)\.md$/.exec(file)?.[1] ?? 0))
      )
      const maxNum = Math.max(
        0,
        ...reserved,
        ...manifest.proposals.map((s) => parseProposalNumber(s.id))
      )
      const allNotes =
        readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)?.notes ??
        []

      // Authorized inputs for blind vs informed runs (§3.2 item 3)
      const authorizedPaths = ['00-task-brief.md', 'data/00-context.json']
      if (fs.existsSync(path.join(taskDir, '00-clarifications.md'))) {
        authorizedPaths.push('00-clarifications.md', 'data/00-clarifications.json')
      }
      const basedOnIds: string[] = []
      if (!blind) {
        for (const s of manifest.proposals.filter((x) => x.status === 'active')) {
          authorizedPaths.push(s.path)
          basedOnIds.push(s.id)
        }
        for (const sr of manifest.proposalReviews) {
          authorizedPaths.push(sr.markdownPath, sr.jsonPath)
          basedOnIds.push(sr.id)
        }
        if (manifest.masterPlan && fs.existsSync(path.join(taskDir, manifest.masterPlan.path))) {
          authorizedPaths.push(
            manifest.masterPlan.path,
            manifest.masterPlan.findingsLedgerPath,
            manifest.masterPlan.decisionsPath
          )
        }
      }

      // For informed runs without explicit noteIds, include all global notes
      const effectiveNoteIds =
        !blind && inputNoteIds.length === 0
          ? allNotes.filter((n) => n.scope === 'global').map((n) => n.id)
          : inputNoteIds

      return {
        briefSha,
        allNotes,
        authorizedPaths,
        basedOnIds,
        effectiveNoteIds,
        slots: resolvedAgents.map((ra, idx) => {
          const num = maxNum + idx + 1
          const proposalId = formatProposalId(num)
          return {
            proposalId,
            relPath: `01-plan-proposal-${pad2(num)}.md`,
            stagingPath: path.join(
              taskDir,
              '.smartflows',
              'staging',
              `01-plan-proposal-${pad2(num)}.md`
            ),
            agentId: ra.agentId,
            agentCfg: ra.agent
          }
        })
      }
    })

    const lease = await this.startCommand(slug, {
      taskDir,
      command: 'propose',
      agents: allocated.slots.map((s) => s.agentId),
      inputs: [{ path: '00-task-brief.md', sha256: allocated.briefSha }],
      outputs: allocated.slots.map((s) => s.relPath),
      expectedWorkflow: workflow.choice
    }, params.onStarted)

    let totalIn = 0
    let totalOut = 0

    try {
      // Spawn all planners concurrently in separate scrubbed external snapshots
      const stagedResults = await Promise.all(
        allocated.slots.map(async (slot) => {
          const snapshot = await this.createPlanningSnapshot({
            config,
            repoRoot: this.repoRoot,
            tasksDir: config.tasksDir,
            slug,
            includeWorkingTree,
            authorizedTaskRelativePaths: allocated.authorizedPaths,
            allNotes: allocated.allNotes,
            inputNoteIds: allocated.effectiveNoteIds,
            workRootDir: this.workRootDir
          })

          try {
            const hasClarifications = fs.existsSync(
              path.join(snapshot.snapshotTaskDir, '00-clarifications.md')
            )
            const hasScopedNotes = fs.existsSync(
              path.join(snapshot.snapshotTaskDir, 'notes-for-run.md')
            )

            const prompt1 = buildPlanProposalPrompt({
              slug,
              tasksDir: config.tasksDir,
              proposalId: slot.proposalId,
              blind,
              hasScopedNotes,
              hasClarifications
            })

            let call = await this.invokeCliAgent({
              taskSlug: slug,
              taskDir,
              command: `propose:${slot.proposalId}`,
              agentId: slot.agentId,
              cwd: snapshot.snapshotDir,
              prompt: prompt1,
              config
            })
            totalIn += call.result.tokensIn ?? 0
            totalOut += call.result.tokensOut ?? 0

            if (call.result.error || !call.result.text?.trim()) {
              throw new Error(
                `Planner '${slot.agentId}' (${slot.proposalId}) failed: ${call.result.error?.message ?? 'Empty markdown response'}`
              )
            }

            let markdown = unwrapOuterMarkdownFence(call.result.text)
            let headingCheck = validateRequiredPlanHeadings(markdown)
            let allEvents = [...call.events]

            // Retry once if required `##` headings are missing (§3.1 step 2 / §3.3 item 3)
            if (!headingCheck.ok) {
              const retryPrompt = buildPlanProposalPrompt({
                slug,
                tasksDir: config.tasksDir,
                proposalId: slot.proposalId,
                blind,
                hasScopedNotes,
                hasClarifications,
                missingHeadingsRetry: headingCheck.missingHeadings
              })
              const call2 = await this.invokeCliAgent({
                taskSlug: slug,
                taskDir,
                command: `propose:${slot.proposalId}:heading-retry`,
                agentId: slot.agentId,
                cwd: snapshot.snapshotDir,
                prompt: retryPrompt,
                resumeSessionId: call.result.sessionId,
                config
              })
              totalIn += call2.result.tokensIn ?? 0
              totalOut += call2.result.tokensOut ?? 0
              allEvents = [...allEvents, ...call2.events]

              if (!call2.result.error && call2.result.text?.trim()) {
                markdown = unwrapOuterMarkdownFence(call2.result.text)
                headingCheck = validateRequiredPlanHeadings(markdown)
                call = call2
              }
            }

            if (!headingCheck.ok) {
              throw new Error(
                `Proposal ${slot.proposalId} from '${slot.agentId}' is missing required ## headings after retry: ${headingCheck.missingHeadings.join(', ')}`
              )
            }

            const readAudit = blind
              ? auditOutsideSnapshotReads(allEvents, snapshot.snapshotDir)
              : { blindnessViolated: false, outsideReads: [] }

            // Buffer output inside `.smartflows/staging/` until every parallel planner completes
            writeTextAtomic(slot.stagingPath, markdown)

            return {
              slot,
              markdown,
              sha256: sha256Text(markdown),
              reportedModel: call.result.reportedModel,
              modelSource: call.result.modelSource ?? 'configured',
              family: call.result.family ?? slot.agentCfg.family,
              readAudit
            }
          } finally {
            snapshot.cleanup()
          }
        })
      )

      // Atomically materialize all staged proposals into `tasks/<slug>/` + `manifest.json`
      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const now = new Date().toISOString()

        for (const item of stagedResults) {
          const finalAbs = path.join(taskDir, item.slot.relPath)
          fs.renameSync(item.slot.stagingPath, finalAbs)

          const rec: ProposalManifestRecord = {
            id: item.slot.proposalId,
            path: item.slot.relPath,
            sha256: item.sha256,
            briefSha256: allocated.briefSha,
            createdAt: now,
            agentId: item.slot.agentId,
            configuredModel: item.slot.agentCfg.model,
            ...(item.reportedModel ? { reportedModel: item.reportedModel } : {}),
            modelSource: item.modelSource,
            family: item.family,
            status: 'active',
            blind,
            blindnessViolated: item.readAudit.blindnessViolated,
            outsideReads: item.readAudit.outsideReads,
            inputNoteIds: allocated.effectiveNoteIds,
            basedOnIds: allocated.basedOnIds
          }
          manifest.proposals.push(rec)
        }

        saveManifestUnsafe(taskDir, manifest)
      })

      await lease.complete({
        status: 'completed',
        tokensIn: totalIn || undefined,
        tokensOut: totalOut || undefined
      })

      const createdProposalIds = stagedResults.map((r) => r.slot.proposalId)
      let createdReviewIds: string[] = []
      if (params.autoReview) {
        createdReviewIds = await this.runCrossReviewsForProposals({
          slug,
          taskDir,
          config,
          workflowChoice: workflow.choice,
          proposalIds: createdProposalIds,
          reviewsPerProposal: config.planning.crossReview.reviewsPerProposal,
          policy: config.planning.crossReview.policy,
          rubric: config.planning.crossReview.rubric,
          includeWorkingTree,
          noteIds: allocated.effectiveNoteIds
        })
      }

      this.emitTaskUpdated(slug, 'WORKBENCH_READY', `Created ${createdProposalIds.join(', ')}`)
      return { createdProposalIds, createdReviewIds }
    } catch (err: any) {
      await lease.complete({
        status: 'failed',
        tokensIn: totalIn || undefined,
        tokensOut: totalOut || undefined,
        errorMessage: err?.message
      })
      throw err
    }
  }

  private async runCrossReviewsForProposals(params: {
    slug: string
    taskDir: string
    config: EffectiveSmartFlowsConfig
    workflowChoice: WorkflowChoice
    proposalIds: string[]
    reviewsPerProposal: number | 'all-peers'
    policy: 'different-family' | 'all-peers'
    rubric: string
    includeWorkingTree: boolean
    noteIds?: string[]
  }): Promise<string[]> {
    if (params.reviewsPerProposal === 0 || params.proposalIds.length === 0) {
      return []
    }
    const { config, taskDir, workflowChoice } = params
    const manifest = loadManifest(taskDir)
    const targetRecords = manifest.proposals.filter(
      (s) => params.proposalIds.includes(s.id) && s.status === 'active'
    )
    const detections = await this.registry.detectAll()

    const assignments = assignCrossReviewers({
      proposals: targetRecords,
      reviewsPerProposal: params.reviewsPerProposal,
      policy: params.policy,
      config,
      detections
    })

    const createdIds: string[] = []
    // Run cross-reviews concurrently (RunQueue enforces per-provider concurrency limits!)
    const results = await Promise.all(
      assignments.map((asgn) =>
        this.runReview(
          {
            slug: params.slug,
            target: asgn.targetProposalId,
            agents: [asgn.reviewerAgentId],
            rubric: params.rubric,
            noteIds: params.noteIds,
            includeWorkingTree: params.includeWorkingTree,
            sameFamilyWarningOverride: asgn.sameFamilyWarning,
            siblingProposalIds: targetRecords
              .filter((s) => s.id !== asgn.targetProposalId)
              .map((s) => s.id)
          },
          { config, workflow: { choice: workflowChoice, name: workflowChoice ?? config.preset } }
        )
      )
    )
    for (const r of results) createdIds.push(...r.createdReviewIds)
    return createdIds
  }

  /**
   * `smartflows review <slug> --target <P01..PNN | master>` — Runs 1..N read-only
   * reviewers with any `--rubric` (`builtin:*` or `prompts/*.md`) and renders `.md`.
   */
  async runReview(
    params: {
      slug: string
      target: string // 'master' or 'P01'..'PNN'
      agents?: string[]
      rubric?: string
      notes?: string
      noteIds?: string[]
      passId?: string
      diffSincePass1Sha256?: string
      includeWorkingTree?: boolean
      sameFamilyWarningOverride?: boolean
      siblingProposalIds?: string[]
    } & StartHook,
    preResolved?: { config: EffectiveSmartFlowsConfig; workflow: TaskWorkflowWire }
  ): Promise<{
    createdReviewIds: string[]
    masterReviews?: MasterReviewArtifact[]
    proposalReviews?: ProposalReviewArtifact[]
  }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, preResolved?.config)
      if (loc.kind === 'worktree') {
        return loc.engine.runReview({ ...params, includeWorkingTree: false }, preResolved)
      }
    }
    const resolved = preResolved ?? (await this.requireTaskConfig(slug))
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)
    const includeWorkingTree = this.isWorktreeDelegate
      ? false
      : (params.includeWorkingTree ?? config.safety.includeWorkingTreeInSnapshots)
    const isMaster = params.target.toLowerCase() === 'master'

    const inputNoteIds = [...(params.noteIds ?? [])]
    if (params.notes && params.notes.trim()) {
      const note = await this.addHumanNote({
        slug,
        text: params.notes,
        scope: 'scoped',
        targetIds: [params.target]
      }, config)
      inputNoteIds.push(note.id)
    }

    const detections = await this.registry.detectAll()
    const rubricSpec =
      params.rubric ??
      (isMaster ? 'builtin:plan-sufficiency' : config.planning.crossReview.rubric)
    const rubricText = loadRubricText(rubricSpec, this.repoRoot)

    if (!isMaster) {
      const targetId = params.target.toUpperCase()
      const proposalNum = parseProposalNumber(targetId)
      const manifestBefore = loadManifest(taskDir)
      const targetRec = manifestBefore.proposals.find((s) => s.id === targetId)
      if (!targetRec) {
        throw new Error(`Target proposal '${targetId}' does not exist in task '${slug}'.`)
      }

      // Pick default cross-family reviewer if `--agents` was omitted
      let reviewerIds: string[]
      if (params.agents && params.agents.length > 0) {
        reviewerIds = params.agents.map(
          (id) =>
            resolveCallableAgentId({
              requestedAgentId: id,
              config,
              detections,
              avoidAgentIds: new Set([targetRec.agentId]),
              avoidFamily: targetRec.family
            }).agentId
        )
      } else {
        const paired = assignCrossReviewers({
          proposals: [targetRec],
          reviewsPerProposal: 1,
          policy: 'different-family',
          config,
          detections
        })
        if (paired.length === 0) {
          throw new Error(`No callable peer reviewer available for proposal '${targetId}'.`)
        }
        reviewerIds = paired.map((p) => p.reviewerAgentId)
      }

      const lease = await this.startCommand(slug, {
        taskDir,
        command: 'review-proposal',
        targetId,
        agents: reviewerIds,
        expectedWorkflow: workflow.choice
      }, params.onStarted)

      try {
        const allNotes =
          readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
            ?.notes ?? []
        const briefSha = sha256File(path.join(taskDir, manifestBefore.brief.path))
        const targetSha = sha256File(path.join(taskDir, targetRec.path))
        const siblingRecs = manifestBefore.proposals.filter(
          (s) =>
            s.id !== targetId &&
            s.status === 'active' &&
            (!params.siblingProposalIds || params.siblingProposalIds.includes(s.id))
        )

        // Allocate sequential review IDs inside short `task.lock`
        const reviewSlots = await withTaskLock(taskDir, () => {
          const cur = loadManifest(taskDir)
          const existingForTarget = cur.proposalReviews.filter(
            (r) => r.targetProposalId === targetId
          ).length
          return reviewerIds.map((agentId, idx) => {
            const revNum = existingForTarget + idx + 1
            const id = `${targetId}-R${pad2(revNum)}`
            return {
              id,
              agentId,
              jsonRel: `data/01-plan-proposal-${pad2(proposalNum)}-review-${pad2(revNum)}.json`,
              mdRel: `01-plan-proposal-${pad2(proposalNum)}-review-${pad2(revNum)}.md`
            }
          })
        })

        const ReviewPayloadSchema = ProposalReviewArtifactSchema.pick({
          summary: true,
          findings: true,
          factChecks: true,
          mustAdoptIdeas: true,
          designForks: true
        })

        const proposalReviews: ProposalReviewArtifact[] = await Promise.all(
          reviewSlots.map(async (slot) => {
            const authorizedPaths = [
              '00-task-brief.md',
              'data/00-context.json',
              targetRec.path,
              ...siblingRecs.map((s) => s.path)
            ]
            if (fs.existsSync(path.join(taskDir, '00-clarifications.md'))) {
              authorizedPaths.push('00-clarifications.md')
            }

            const snapshot = await this.createPlanningSnapshot({
              config,
              repoRoot: this.repoRoot,
              tasksDir: config.tasksDir,
              slug,
              includeWorkingTree,
              authorizedTaskRelativePaths: authorizedPaths,
              allNotes,
              inputNoteIds,
              workRootDir: this.workRootDir
            })

            try {
              const prompt = buildProposalReviewPrompt({
                slug,
                tasksDir: config.tasksDir,
                reviewId: slot.id,
                targetProposalId: targetId,
                targetRelPath: targetRec.path,
                siblingRelPaths: siblingRecs.map((s) => s.path),
                rubricText,
                hasScopedNotes: inputNoteIds.length > 0
              })

              const { result, actualAgentId } = await this.invokeCliAgent({
                taskSlug: slug,
                taskDir,
                command: `review:${slot.id}`,
                agentId: slot.agentId,
                cwd: snapshot.snapshotDir,
                prompt,
                jsonSchema: PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA,
                zodSchema: ReviewPayloadSchema,
                avoidAgentIds: new Set([targetRec.agentId]),
                avoidFamily: targetRec.family,
                config
              })

              if (result.error) {
                throw new Error(`Reviewer '${actualAgentId}' (${slot.id}) failed: ${result.error.message}`)
              }

              const payload = ReviewPayloadSchema.parse(result.structuredOutput)
              const agentCfg = config.agents[actualAgentId]!
              const revFamily = result.family ?? agentCfg.family
              const sameFamilyWarning =
                actualAgentId === slot.agentId
                  ? (params.sameFamilyWarningOverride ?? revFamily === targetRec.family)
                  : revFamily === targetRec.family

              return ProposalReviewArtifactSchema.parse({
                version: 1,
                id: slot.id,
                createdAt: new Date().toISOString(),
                targetProposalId: targetId,
                targetSha256: targetSha,
                siblingProposalIds: siblingRecs.map((s) => s.id),
                briefSha256: briefSha,
                reviewerAgentId: actualAgentId,
                configuredModel: agentCfg.model,
                ...(result.reportedModel ? { reportedModel: result.reportedModel } : {}),
                modelSource: result.modelSource ?? 'configured',
                family: revFamily,
                ...(sameFamilyWarning ? { sameFamilyWarning: true } : {}),
                rubric: rubricSpec,
                inputNoteIds,
                ...payload
              })
            } finally {
              snapshot.cleanup()
            }
          })
        )

        await withTaskLock(taskDir, () => {
          const manifest = loadManifest(taskDir)
          for (let i = 0; i < proposalReviews.length; i++) {
            const rev = proposalReviews[i]!
            const slot = reviewSlots[i]!
            const jsonSha = writeJsonAtomic(path.join(taskDir, slot.jsonRel), rev)
            writeTextAtomic(
              path.join(taskDir, slot.mdRel),
              renderProposalReviewMarkdown(rev)
            )
            manifest.proposalReviews.push({
              id: rev.id,
              jsonPath: slot.jsonRel,
              markdownPath: slot.mdRel,
              sha256: jsonSha,
              targetProposalId: targetId,
              targetSha256: rev.targetSha256,
              briefSha256: rev.briefSha256,
              createdAt: rev.createdAt,
              reviewerAgentId: rev.reviewerAgentId,
              family: rev.family,
              ...(rev.sameFamilyWarning ? { sameFamilyWarning: true } : {}),
              rubric: rev.rubric
            })
          }
          saveManifestUnsafe(taskDir, manifest)
        })

        await lease.complete({ status: 'completed' })
        const createdReviewIds = proposalReviews.map((r) => r.id)
        this.emitTaskUpdated(slug, 'WORKBENCH_READY', `Completed review(s) ${createdReviewIds.join(', ')}`)
        return { createdReviewIds, proposalReviews }
      } catch (err: any) {
        await lease.complete({ status: 'failed', errorMessage: err?.message })
        throw err
      }
    }

    // Master Plan review (`--target master`)
    const manifestBefore = loadManifest(taskDir)
    const masterAbs = path.join(taskDir, '02-master-plan.md')
    if (!fs.existsSync(masterAbs)) {
      throw new Error(`02-master-plan.md does not exist yet in task '${slug}'.`)
    }
    const synthId = manifestBefore.masterPlan?.agentId ?? config.planning.synthesis.agent
    const synthFamily = config.agents[synthId]?.family ?? 'anthropic'

    const reviewerIds =
      params.agents && params.agents.length > 0
        ? params.agents.map(
            (id) =>
              resolveCallableAgentId({
                requestedAgentId: id,
                config,
                detections
              }).agentId
          )
        : selectMasterPassReviewers({
            pass: {
              id: params.passId ?? 'ad-hoc',
              rubric: rubricSpec,
              reviewers: 'different-family',
              count: 1,
              defaultReviseRounds: 0
            },
            synthesizerAgentId: synthId,
            synthesizerFamily: synthFamily,
            config,
            detections
          })

    const shouldRegisterLease = !params.passId // When called inside `runMaster`, `master` already owns the lease
    const lease = shouldRegisterLease
      ? await this.startCommand(slug, {
          taskDir,
          command: 'review-master',
          targetId: '02-master-plan.md',
          agents: reviewerIds,
          expectedWorkflow: workflow.choice
        }, params.onStarted)
      : null

    try {
      const masterReviews = await this.executeMasterReviewWave({
        slug,
        taskDir,
        reviewerIds,
        rubricSpec,
        rubricText,
        passId: params.passId,
        diffSincePass1Sha256: params.diffSincePass1Sha256,
        inputNoteIds,
        includeWorkingTree,
        config
      })

      if (lease) await lease.complete({ status: 'completed' })
      const createdReviewIds = masterReviews.map((r) => r.id)
      this.emitTaskUpdated(slug, 'MASTER_VERIFIED', `Master review(s) ${createdReviewIds.join(', ')}`)
      return { createdReviewIds, masterReviews }
    } catch (err: any) {
      if (lease) await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    }
  }

  private async executeMasterReviewWave(params: {
    slug: string
    taskDir: string
    reviewerIds: string[]
    rubricSpec: string
    rubricText: string
    passId?: string
    diffSincePass1Sha256?: string
    inputNoteIds: string[]
    includeWorkingTree: boolean
    config: EffectiveSmartFlowsConfig
  }): Promise<MasterReviewArtifact[]> {
    const { slug, taskDir, config } = params
    const masterAbs = path.join(taskDir, '02-master-plan.md')
    const targetSha = sha256File(masterAbs)
    const masterText = fs.readFileSync(masterAbs, 'utf-8')
    const briefSha = sha256File(path.join(taskDir, '00-task-brief.md'))
    const allNotes =
      readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)?.notes ?? []

    let diffSincePass1 = ''
    if (params.diffSincePass1Sha256 && params.diffSincePass1Sha256 !== targetSha) {
      const manifest = loadManifest(taskDir)
      const hist = manifest.masterPlan?.history.find(
        (h) => h.sha256 === params.diffSincePass1Sha256
      )
      if (hist && fs.existsSync(path.join(taskDir, hist.historyPath))) {
        const baseText = fs.readFileSync(path.join(taskDir, hist.historyPath), 'utf-8')
        diffSincePass1 = computeUnifiedDiff(
          `Pass-1-baseline (${params.diffSincePass1Sha256.slice(0, 8)})`,
          baseText,
          `Current (${targetSha.slice(0, 8)})`,
          masterText
        )
      }
    }

    const slots = await withTaskLock(taskDir, () => {
      const cur = loadManifest(taskDir)
      const baseNum = cur.masterReviews.length
      return params.reviewerIds.map((agentId, idx) => {
        const num = baseNum + idx + 1
        return {
          id: `M-R${pad2(num)}`,
          agentId,
          jsonRel: `data/02-master-plan-review-${pad2(num)}.json`,
          mdRel: `02-master-plan-review-${pad2(num)}.md`
        }
      })
    })

    const PayloadSchema = MasterReviewArtifactSchema.pick({
      approved: true,
      summary: true,
      rubricChecks: true,
      spotChecks: true,
      blockingIssues: true,
      nonBlockingNotes: true
    })

    const authorizedPaths = [
      '00-task-brief.md',
      'data/00-context.json',
      '02-master-plan.md',
      'data/02-findings-ledger.json',
      'data/02-decisions.json',
      '02-findings-ledger.md',
      '02-decision-summary.md'
    ]
    if (fs.existsSync(path.join(taskDir, '00-clarifications.md'))) {
      authorizedPaths.push('00-clarifications.md')
    }

    const reviews = await Promise.all(
      slots.map(async (slot) => {
        const snapshot = await this.createPlanningSnapshot({
          config,
          repoRoot: this.repoRoot,
          tasksDir: config.tasksDir,
          slug,
          includeWorkingTree: params.includeWorkingTree,
          authorizedTaskRelativePaths: authorizedPaths,
          allNotes,
          inputNoteIds: params.inputNoteIds,
          workRootDir: this.workRootDir
        })

        try {
          const prompt = buildMasterReviewPrompt({
            slug,
            tasksDir: config.tasksDir,
            reviewId: slot.id,
            passId: params.passId,
            rubricText: params.rubricText,
            diffSincePass1: diffSincePass1 || undefined,
            hasScopedNotes: params.inputNoteIds.length > 0
          })

          const { result } = await this.invokeCliAgent({
            taskSlug: slug,
            taskDir,
            command: `master-review:${slot.id}`,
            agentId: slot.agentId,
            cwd: snapshot.snapshotDir,
            prompt,
            jsonSchema: MASTER_REVIEW_OUTPUT_JSON_SCHEMA,
            zodSchema: PayloadSchema,
            config
          })

          if (result.error) {
            throw new Error(`Master reviewer '${slot.agentId}' (${slot.id}) failed: ${result.error.message}`)
          }

          const payload = PayloadSchema.parse(result.structuredOutput)
          const agentCfg = config.agents[slot.agentId]!

          return MasterReviewArtifactSchema.parse({
            version: 1,
            id: slot.id,
            createdAt: new Date().toISOString(),
            ...(params.passId ? { passId: params.passId } : {}),
            rubric: params.rubricSpec,
            reviewerAgentId: slot.agentId,
            configuredModel: agentCfg.model,
            ...(result.reportedModel ? { reportedModel: result.reportedModel } : {}),
            modelSource: result.modelSource ?? 'configured',
            family: result.family ?? agentCfg.family,
            briefSha256: briefSha,
            targetSha256: targetSha,
            ...(params.diffSincePass1Sha256
              ? { diffSincePass1Sha256: params.diffSincePass1Sha256 }
              : {}),
            inputNoteIds: params.inputNoteIds,
            ...payload
          })
        } finally {
          snapshot.cleanup()
        }
      })
    )

    await withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      for (let i = 0; i < reviews.length; i++) {
        const rev = reviews[i]!
        const slot = slots[i]!
        const jsonSha = writeJsonAtomic(path.join(taskDir, slot.jsonRel), rev)
        writeTextAtomic(path.join(taskDir, slot.mdRel), renderMasterReviewMarkdown(rev))
        manifest.masterReviews.push({
          id: rev.id,
          ...(rev.passId ? { passId: rev.passId } : {}),
          rubric: rev.rubric,
          jsonPath: slot.jsonRel,
          markdownPath: slot.mdRel,
          sha256: jsonSha,
          targetSha256: rev.targetSha256,
          briefSha256: rev.briefSha256,
          reviewerAgentId: rev.reviewerAgentId,
          family: rev.family,
          approved: rev.approved,
          createdAt: rev.createdAt
        })
      }
      saveManifestUnsafe(taskDir, manifest)
    })

    return reviews
  }

  /**
   * `smartflows master <slug>` — Two-Step Read-Only Synthesis (Step A Native Markdown +
   * Step B JSON Findings Ledger/Decisions verified by `FindingsLedgerVerifier`), CAS edit protection,
   * and forward-only ordered `masterReviewPasses[]` execution without ping-pong loops!
   */
  async runMaster(params: {
    slug: string
    agent?: string
    notes?: string
    noteIds?: string[]
    approveIfClean?: boolean
    force?: boolean
    onlyPassIds?: string[]
    skipInitialSynthesis?: boolean
    includeWorkingTree?: boolean
    /** Gives the planner every open implementation escalation as a note. */
    fromEscalation?: boolean
    /** Internal option of `resolveConflict`: the conflict being merged and the human text in the note. */
    mergeConflict?: { expected: ConflictIdentity; humanSha256: string }
  } & StartHook): Promise<{
    status: 'verified' | 'needs_direction' | 'conflict'
    revision?: number
    masterSha256?: string
    autoApproved?: boolean
    conflictCandidatePath?: string
    state: EvaluatedTaskState
  }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug)
      if (loc.kind === 'worktree') {
        return loc.engine.runMaster({ ...params, includeWorkingTree: false })
      }
    }
    const resolved = await this.requireTaskConfig(slug)
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)
    const includeWorkingTree = this.isWorktreeDelegate
      ? false
      : (params.includeWorkingTree ?? config.safety.includeWorkingTreeInSnapshots)

    const inputNoteIds = [...(params.noteIds ?? [])]
    if (params.notes && params.notes.trim()) {
      const note = await this.addHumanNote({
        slug,
        text: params.notes,
        scope: 'global'
      })
      inputNoteIds.push(note.id)
    }
    if (params.fromEscalation) inputNoteIds.push(await this.addEscalationNote(slug, taskDir))

    const detections = await this.registry.detectAll()
    const synthResolved = resolveCallableAgentId({
      requestedAgentId: params.agent ?? config.planning.synthesis.agent,
      config,
      detections
    })

    // A merge expects the text in its note, so that a later edit becomes a new candidate.
    let expectedTargetSha256 = params.mergeConflict
      ? params.mergeConflict.humanSha256
      : sha256FileIfExists(path.join(taskDir, '02-master-plan.md'))

    const lease = await this.startCommand(slug, {
      taskDir,
      command: 'master',
      agents: [synthResolved.agentId],
      inputs: expectedTargetSha256
        ? [{ path: '02-master-plan.md', sha256: expectedTargetSha256 }]
        : [],
      outputs: ['02-master-plan.md', 'data/02-findings-ledger.json', 'data/02-decisions.json'],
      force: params.force,
      expectedWorkflow: workflow.choice,
      expectedConflict: params.mergeConflict?.expected
    }, params.onStarted)

    try {
      // Step 1: Initial synthesis (unless user only requested selective pass re-runs on existing master plan)
      if (!params.skipInitialSynthesis || !expectedTargetSha256) {
        const commit1 = await this.synthesizeAndCommitOnce({
          slug,
          taskDir,
          synthesizerId: synthResolved.agentId,
          expectedTargetSha256,
          inputNoteIds,
          includeWorkingTree,
          config
        })

        if (commit1.status === 'conflict') {
          await lease.complete({ status: 'conflict' })
          const { state } = await this.statusAfterRun(slug, resolved)
          this.emitTaskUpdated(slug, 'CONFLICT', 'CAS conflict detected on 02-master-plan.md')
          return {
            status: 'conflict',
            conflictCandidatePath: commit1.candidatePath,
            state
          }
        }
        expectedTargetSha256 = commit1.sha256
      }

      // Step 2: Forward-only ordered `masterReviewPasses[]` (§3.3 item 4)
      const allPasses = config.planning.masterReviewPasses
      const selectedPasses =
        params.onlyPassIds && params.onlyPassIds.length > 0
          ? allPasses.filter((p) => params.onlyPassIds!.includes(p.id))
          : allPasses

      const maxTotalRevisions =
        config.planning.synthesis.maxAutoRevisionsPerInvocation ??
        selectedPasses.reduce((acc, p) => acc + p.defaultReviseRounds, 0)

      let totalRevisionsUsed = 0
      const revisionsUsedPerPass = new Map<string, number>()
      let pass1VerifiedSha: string | undefined

      for (let k = 0; k < selectedPasses.length; k++) {
        const pass = selectedPasses[k]!

        while (true) {
          // Check if this pass is already verified (exact SHA or provenance)
          const curManifest = loadManifest(taskDir)
          const curLedger = readJsonIfExists(
            path.join(taskDir, 'data', '02-findings-ledger.json'),
            FindingsLedgerArtifactSchema
          )
          const curMasterRevs = curManifest.masterReviews
            .map((r) => readJsonIfExists(path.join(taskDir, r.jsonPath), MasterReviewArtifactSchema))
            .filter((r): r is MasterReviewArtifact => r !== null)

          const provenance = evaluatePassProvenance({
            passes: selectedPasses,
            manifest: curManifest,
            masterReviews: curMasterRevs,
            ledger: curLedger,
            targetAgentSha256: expectedTargetSha256
          })
          const thisPassStatus = provenance.find((p) => p.passId === pass.id)
          if (thisPassStatus?.verified) {
            if (k === 0 && !pass1VerifiedSha) {
              pass1VerifiedSha = thisPassStatus.verifiedOnSha256 ?? expectedTargetSha256 ?? undefined
            }
            break
          }

          const passReviewerIds = selectMasterPassReviewers({
            pass,
            synthesizerAgentId: synthResolved.agentId,
            synthesizerFamily: synthResolved.agent.family,
            config,
            detections
          })
          const rubricText = loadRubricText(pass.rubric, this.repoRoot)

          const reviews = await this.executeMasterReviewWave({
            slug,
            taskDir,
            reviewerIds: passReviewerIds,
            rubricSpec: pass.rubric,
            rubricText,
            passId: pass.id,
            diffSincePass1Sha256: k > 0 ? pass1VerifiedSha : undefined,
            inputNoteIds,
            includeWorkingTree,
            config
          })

          const allApproved = reviews.every((r) => r.approved)
          if (allApproved) {
            if (k === 0) {
              pass1VerifiedSha = expectedTargetSha256 ?? undefined
            }
            break
          }

          // Pass failed — check per-pass and overall auto-revision caps
          const usedForPass = revisionsUsedPerPass.get(pass.id) ?? 0
          if (usedForPass >= pass.defaultReviseRounds || totalRevisionsUsed >= maxTotalRevisions) {
            await lease.complete({ status: 'completed' })
            const { state } = await this.statusAfterRun(slug, resolved)
            this.emitTaskUpdated(
              slug,
              state.badge,
              `Stopped at pass '${pass.id}' after ${totalRevisionsUsed} auto-revision(s)`
            )
            return {
              status: 'needs_direction',
              revision: loadManifest(taskDir).masterPlan?.revision,
              masterSha256: expectedTargetSha256 ?? undefined,
              state
            }
          }

          // Trigger synthesizer revision (`synthesis.agent` is ALWAYS the reviser, never the critic!)
          const failingRev = reviews.find((r) => !r.approved)!
          revisionsUsedPerPass.set(pass.id, usedForPass + 1)
          totalRevisionsUsed += 1

          const revisionReason = [
            `Auto-revision triggered by Master Review Pass '${pass.id}' (Review '${failingRev.id}').`,
            `Summary: ${failingRev.summary}`,
            ...failingRev.blockingIssues.map(
              (b) => `- [${b.severity}] ${b.id}: ${b.title} — Fix: ${b.suggestedFix}`
            )
          ].join('\n')

          const revCommit = await this.synthesizeAndCommitOnce({
            slug,
            taskDir,
            synthesizerId: synthResolved.agentId,
            expectedTargetSha256,
            revisionCause: { passId: pass.id, reviewId: failingRev.id },
            revisionReason,
            inputNoteIds,
            includeWorkingTree,
            config
          })

          if (revCommit.status === 'conflict') {
            await lease.complete({ status: 'conflict' })
            const { state } = await this.statusAfterRun(slug, resolved)
            this.emitTaskUpdated(slug, 'CONFLICT', 'CAS conflict during auto-revision')
            return {
              status: 'conflict',
              conflictCandidatePath: revCommit.candidatePath,
              state
            }
          }

          expectedTargetSha256 = revCommit.sha256
          // Loop re-verifies pass P_k on the new SHA without jumping back to P_0..P_{k-1}!
        }
      }

      let autoApproved = false
      if (params.approveIfClean && expectedTargetSha256) {
        const preApproveState = evaluateTaskState({
          taskDir,
          manifest: loadManifest(taskDir),
          config
        })
        if (preApproveState.masterPlanState.allPassesVerifiedOnLatestAgentRevision) {
          await withTaskLock(taskDir, () => {
            const manifest = loadManifest(taskDir)
            manifest.approval = {
              status: 'APPROVED_AUTO',
              approvedBy: 'auto:approve-if-clean',
              approvedAt: new Date().toISOString(),
              approvedSha256: expectedTargetSha256!,
              passesVerifiedOnSha256: expectedTargetSha256!
            }
            saveManifestUnsafe(taskDir, manifest)
          })
          autoApproved = true
        }
      }

      this.autoCommitTask({
        repoRoot: this.repoRoot,
        tasksDir: config.tasksDir,
        slug,
        message: `smartflows(${slug}): synthesize master plan`,
        config
      })

      await lease.complete({ status: 'completed' })
      const { manifest, state } = await this.statusAfterRun(slug, resolved)
      this.emitTaskUpdated(slug, state.badge, 'Master plan verified')
      return {
        status: state.masterPlanState.allPassesVerifiedOnLatestAgentRevision
          ? 'verified'
          : 'needs_direction',
        revision: manifest.masterPlan?.revision,
        masterSha256: expectedTargetSha256 ?? undefined,
        autoApproved,
        state
      }
    } catch (err: any) {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    }
  }

  private async synthesizeAndCommitOnce(params: {
    slug: string
    taskDir: string
    synthesizerId: string
    expectedTargetSha256: string | null
    revisionCause?: RevisionCause
    revisionReason?: string
    inputNoteIds: string[]
    includeWorkingTree: boolean
    config: EffectiveSmartFlowsConfig
  }) {
    const { slug, taskDir, config } = params
    const manifest = loadManifest(taskDir)
    const briefSha = sha256File(path.join(taskDir, manifest.brief.path))
    const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
    const allNotes = notes?.notes ?? []
    const effectiveNoteIds =
      params.inputNoteIds.length > 0
        ? params.inputNoteIds
        : allNotes.filter((n) => n.scope === 'global').map((n) => n.id)

    const proposalReviews = manifest.proposalReviews
      .map((r) => readJsonIfExists(path.join(taskDir, r.jsonPath), ProposalReviewArtifactSchema))
      .filter((r): r is ProposalReviewArtifact => r !== null)
    const masterReviews = manifest.masterReviews
      .map((r) => readJsonIfExists(path.join(taskDir, r.jsonPath), MasterReviewArtifactSchema))
      .filter((r): r is MasterReviewArtifact => r !== null)
    const priorLedger = readJsonIfExists(
      path.join(taskDir, 'data', '02-findings-ledger.json'),
      FindingsLedgerArtifactSchema
    )

    const { required: activeFindings, reopenedFindingIds } = computeActiveRequiredFindings({
      manifest,
      proposalReviews,
      masterReviews
    })

    const authorizedPaths = ['00-task-brief.md', 'data/00-context.json']
    if (fs.existsSync(path.join(taskDir, '00-clarifications.md'))) {
      authorizedPaths.push('00-clarifications.md')
    }
    for (const s of manifest.proposals.filter((x) => x.status === 'active')) {
      authorizedPaths.push(s.path)
    }
    for (const sr of manifest.proposalReviews) {
      authorizedPaths.push(sr.markdownPath, sr.jsonPath)
    }
    for (const mr of manifest.masterReviews) {
      authorizedPaths.push(mr.markdownPath, mr.jsonPath)
    }
    const hasPriorMaster = fs.existsSync(path.join(taskDir, '02-master-plan.md'))
    if (hasPriorMaster) {
      authorizedPaths.push('02-master-plan.md', 'data/02-findings-ledger.json', 'data/02-decisions.json')
    }

    const snapshot = await this.createPlanningSnapshot({
      config,
      repoRoot: this.repoRoot,
      tasksDir: config.tasksDir,
      slug,
      includeWorkingTree: params.includeWorkingTree,
      authorizedTaskRelativePaths: authorizedPaths,
      allNotes,
      inputNoteIds: effectiveNoteIds,
      workRootDir: this.workRootDir
    })

    try {
      // ── Step A: Native Markdown 02-master-plan.md (`stream-json`) ──
      const promptA = buildSynthesisStepAPrompt({
        slug,
        tasksDir: config.tasksDir,
        activeFindings,
        hasPriorMaster,
        hasScopedNotes: effectiveNoteIds.length > 0,
        revisionReason: params.revisionReason
      })

      let stepA = await this.invokeCliAgent({
        taskSlug: slug,
        taskDir,
        command: 'master:step-a',
        agentId: params.synthesizerId,
        cwd: snapshot.snapshotDir,
        prompt: promptA,
        persistSession: true,
        config
      })

      if (stepA.result.error || !stepA.result.text?.trim()) {
        throw new Error(
          `Synthesizer '${params.synthesizerId}' Step A failed: ${stepA.result.error?.message ?? 'Empty markdown output'}`
        )
      }

      let masterMarkdown = unwrapOuterMarkdownFence(stepA.result.text)
      let headingCheck = validateRequiredPlanHeadings(masterMarkdown)

      if (!headingCheck.ok) {
        const retryPromptA = buildSynthesisStepAPrompt({
          slug,
          tasksDir: config.tasksDir,
          activeFindings,
          hasPriorMaster,
          hasScopedNotes: effectiveNoteIds.length > 0,
          revisionReason: params.revisionReason,
          missingHeadingsRetry: headingCheck.missingHeadings
        })
        const stepARetry = await this.invokeCliAgent({
          taskSlug: slug,
          taskDir,
          command: 'master:step-a-retry',
          agentId: params.synthesizerId,
          cwd: snapshot.snapshotDir,
          prompt: retryPromptA,
          resumeSessionId: stepA.result.sessionId,
          persistSession: true,
          config
        })
        if (!stepARetry.result.error && stepARetry.result.text?.trim()) {
          masterMarkdown = unwrapOuterMarkdownFence(stepARetry.result.text)
          headingCheck = validateRequiredPlanHeadings(masterMarkdown)
          stepA = stepARetry
        }
      }

      if (!headingCheck.ok) {
        throw new Error(
          `Synthesized 02-master-plan.md is missing required ## headings after retry: ${headingCheck.missingHeadings.join(', ')}`
        )
      }

      // ── Step B: Structured 02-findings-ledger.json & 02-decisions.json + FindingsLedgerVerifier ──
      const parsedHeadings = parseMarkdownHeadings(masterMarkdown)
      const validNoteIds = allNotes.map((n) => n.id)
      const StepBPayloadSchema = DecisionsArtifactSchema.pick({
        executiveSummary: true,
        decisions: true
      }).extend({
        entries: FindingsLedgerArtifactSchema.shape.entries
      })

      const promptB = buildSynthesisStepBPrompt({
        masterPlanMarkdown: masterMarkdown,
        parsedHeadings,
        activeFindings,
        validNoteIds
      })

      let stepB = await this.invokeCliAgent({
        taskSlug: slug,
        taskDir,
        command: 'master:step-b',
        agentId: params.synthesizerId,
        cwd: snapshot.snapshotDir,
        prompt: promptB,
        resumeSessionId: stepA.result.sessionId,
        jsonSchema: SYNTHESIS_STEP_B_OUTPUT_JSON_SCHEMA,
        zodSchema: StepBPayloadSchema,
        config
      })

      if (stepB.result.error) {
        throw new Error(
          `Synthesizer '${params.synthesizerId}' Step B failed: ${stepB.result.error.message}`
        )
      }

      let payloadB = StepBPayloadSchema.parse(stepB.result.structuredOutput)
      let mergedEntries = mergeCarriedForwardFindingsLedgerEntries({
        priorLedger,
        newEntries: payloadB.entries.map((e) => FindingsLedgerEntrySchema.parse(e)),
        reopenedFindingIds,
        parsedMasterHeadings: parsedHeadings
      })

      let findingsLedgerCheck = verifyFindingsLedger({
        entries: mergedEntries,
        requiredFindings: activeFindings,
        parsedMasterHeadings: parsedHeadings,
        notes
      })

      // Auto-retry Step B once if FindingsLedgerVerifier detects missing findings or mismatched targetHeadings
      if (!findingsLedgerCheck.ok) {
        const retryPromptB = buildSynthesisStepBPrompt({
          masterPlanMarkdown: masterMarkdown,
          parsedHeadings,
          activeFindings,
          validNoteIds,
          retryViolations: findingsLedgerCheck.violations.map((v) => v.message)
        })
        const stepBRetry = await this.invokeCliAgent({
          taskSlug: slug,
          taskDir,
          command: 'master:step-b-findings-ledger-retry',
          agentId: params.synthesizerId,
          cwd: snapshot.snapshotDir,
          prompt: retryPromptB,
          resumeSessionId: stepB.result.sessionId ?? stepA.result.sessionId,
          jsonSchema: SYNTHESIS_STEP_B_OUTPUT_JSON_SCHEMA,
          zodSchema: StepBPayloadSchema,
          config
        })
        if (!stepBRetry.result.error) {
          payloadB = StepBPayloadSchema.parse(stepBRetry.result.structuredOutput)
          mergedEntries = mergeCarriedForwardFindingsLedgerEntries({
            priorLedger,
            newEntries: payloadB.entries.map((e) => FindingsLedgerEntrySchema.parse(e)),
            reopenedFindingIds,
            parsedMasterHeadings: parsedHeadings
          })
          findingsLedgerCheck = verifyFindingsLedger({
            entries: mergedEntries,
            requiredFindings: activeFindings,
            parsedMasterHeadings: parsedHeadings,
            notes
          })
          stepB = stepBRetry
        }
      }

      if (!findingsLedgerCheck.ok) {
        throw new Error(
          `FindingsLedgerVerifier rejected 02-findings-ledger.json (${findingsLedgerCheck.violations.length} violation(s)): ${findingsLedgerCheck.violations.map((v) => v.message).join(' | ')}`
        )
      }

      const now = new Date().toISOString()
      const masterSha = sha256Text(masterMarkdown)
      const ledgerArtifact: FindingsLedgerArtifact = {
        version: 1,
        updatedAt: now,
        targetMasterSha256: masterSha,
        entries: mergedEntries
      }
      const decisionsArtifact: DecisionsArtifact = {
        version: 1,
        updatedAt: now,
        targetMasterSha256: masterSha,
        executiveSummary: payloadB.executiveSummary,
        decisions: payloadB.decisions
      }

      return commitMasterPlanWithCas({
        taskDir,
        expectedTargetSha256: params.expectedTargetSha256,
        briefSha256: briefSha,
        newMasterMarkdown: masterMarkdown,
        ledger: ledgerArtifact,
        decisions: decisionsArtifact,
        agentId: params.synthesizerId,
        revisionCause: params.revisionCause,
        inputNoteIds: effectiveNoteIds
      })
    } finally {
      snapshot.cleanup()
    }
  }

  /**
   * `smartflows approve <slug>` — Diff-based human approval (§3.3 item 5).
   * Allows approving direct human IDE edits against `diffSinceLastVerified` without
   * forcing N full pass re-runs, provided zero-token heading & `FindingsLedgerVerifier` pass.
   */
  async runApprove(params: {
    slug: string
    approvedBy?: string
    acknowledgeStaleBrief?: boolean
    split?: boolean
  }): Promise<{
    approvedSha256: string
    passesVerifiedOnSha256?: string
    diffApproved: boolean
    splitGraph?: TaskGraphArtifact
    state: EvaluatedTaskState
  }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug)
      if (loc.kind === 'worktree') return loc.engine.runApprove(params)
    }
    const resolved = await this.requireTaskConfig(slug)
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)

    const lease = await this.startCommand(slug, {
      taskDir,
      command: 'approve',
      expectedWorkflow: workflow.choice
    })

    try {
      const currentState = evaluateTaskState({
        taskDir,
        manifest: loadManifest(taskDir),
        config
      })
      if (currentState.conflict) {
        throw new Error(
          `Cannot approve task '${slug}' while a CAS conflict is unresolved on ${currentState.conflict.target}.`
        )
      }
      if (!currentState.masterPlanState.exists || !currentState.masterPlanState.diskSha256) {
        throw new Error(`Cannot approve task '${slug}': 02-master-plan.md does not exist.`)
      }
      if (currentState.hasStaleArtifacts && !params.acknowledgeStaleBrief) {
        throw new Error(
          `00-task-brief.md was edited after artifacts [${currentState.staleArtifactIds.join(', ')}] were created. Re-synthesize or pass --acknowledge-stale-brief to approve anyway.`
        )
      }
      if (!currentState.masterPlanState.headingsCheck?.ok) {
        throw new Error(
          `02-master-plan.md is missing required ## headings: ${currentState.masterPlanState.headingsCheck?.missingHeadings.join(', ')}`
        )
      }
      if (!currentState.masterPlanState.findingsLedgerCheck?.ok) {
        throw new Error(
          `02-findings-ledger.json failed FindingsLedgerVerifier: ${currentState.masterPlanState.findingsLedgerCheck?.violations.map((v) => v.message).join(' | ')}`
        )
      }
      if (
        !currentState.masterPlanState.allPassesVerifiedOnLatestAgentRevision &&
        !currentState.masterPlanState.humanEditedOnDisk
      ) {
        const unverified = currentState.masterPlanState.passStatuses
          .filter((p) => !p.verified)
          .map((p) => p.passId)
        throw new Error(
          `Master review pass(es) [${unverified.join(', ')}] are not verified on 02-master-plan.md. Run 'smartflows master ${slug}' first.`
        )
      }

      const diskSha = currentState.masterPlanState.diskSha256
      const verifiedSha = currentState.masterPlanState.lastVerifiedSha256 ?? undefined
      const userLabel = params.approvedBy ?? `human:${os.userInfo().username || 'local'}`

      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const now = new Date().toISOString()

        // If human edited `02-master-plan.md` directly in their IDE, snapshot it in history!
        if (manifest.masterPlan && manifest.masterPlan.sha256 !== diskSha) {
          const nextRev = manifest.masterPlan.revision + 1
          const histRel = `data/02-master-plan-history/v${pad2(nextRev)}.md`
          const diskText = fs.readFileSync(path.join(taskDir, '02-master-plan.md'), 'utf-8')
          writeTextAtomic(path.join(taskDir, histRel), diskText)
          const briefSha =
            sha256FileIfExists(path.join(taskDir, manifest.brief.path)) ?? manifest.brief.sha256

          manifest.masterPlan.sha256 = diskSha
          manifest.masterPlan.revision = nextRev
          manifest.masterPlan.updatedAt = now
          manifest.masterPlan.lastAuthor = 'human'
          manifest.masterPlan.history.push({
            revision: nextRev,
            sha256: diskSha,
            briefSha256: briefSha,
            historyPath: histRel,
            createdAt: now,
            author: 'human',
            inputNoteIds: []
          })
        }

        manifest.approval = {
          status: 'APPROVED',
          approvedBy: userLabel,
          approvedAt: now,
          approvedSha256: diskSha,
          ...(verifiedSha ? { passesVerifiedOnSha256: verifiedSha } : {}),
          ...(currentState.hasStaleArtifacts ? { staleBriefAcknowledged: true } : {})
        }
        manifest.resolution = undefined
        saveManifestUnsafe(taskDir, manifest)
      })

      await lease.complete({ status: 'completed' })

      let splitGraph: TaskGraphArtifact | undefined
      if (params.split) {
        const splitRes = await this.runSplit({ slug }, resolved)
        splitGraph = splitRes.taskGraph
      }

      const { state } = await this.statusAfterRun(slug, resolved)
      this.emitTaskUpdated(slug, state.badge, `Approved by ${userLabel}`)
      return {
        approvedSha256: diskSha,
        passesVerifiedOnSha256: verifiedSha,
        diffApproved: Boolean(verifiedSha && verifiedSha !== diskSha),
        ...(splitGraph ? { splitGraph } : {}),
        state
      }
    } catch (err: any) {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    }
  }

  /**
   * `smartflows split <slug>` — Decomposes an APPROVED Master Plan into a validated
   * DAG (`data/03-task-graph.json`) with Wave-0 shared contracts and automatic
   * serialization of overlapping `ownedPaths`, rendering `subtasks/TNN-*.md`.
   */
  async runSplit(
    params: {
      slug: string
      agent?: string
      includeWorkingTree?: boolean
    } & StartHook,
    preResolved?: { config: EffectiveSmartFlowsConfig; workflow: TaskWorkflowWire }
  ): Promise<{
    taskGraph: TaskGraphArtifact
    renderedFiles: string[]
    state: EvaluatedTaskState
  }> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug, preResolved?.config)
      if (loc.kind === 'worktree') {
        return loc.engine.runSplit({ ...params, includeWorkingTree: false }, preResolved)
      }
    }
    const resolved = preResolved ?? (await this.requireTaskConfig(slug))
    const { config, workflow } = resolved
    const taskDir = path.join(this.repoRoot, config.tasksDir, slug)
    const includeWorkingTree = this.isWorktreeDelegate
      ? false
      : (params.includeWorkingTree ?? config.safety.includeWorkingTreeInSnapshots)

    const curManifest = loadManifest(taskDir)
    const curState = evaluateTaskState({
      taskDir,
      manifest: curManifest,
      config
    })
    if (!curState.canSplit || !curManifest.approval) {
      if (curManifest.approval?.status === 'APPROVED_AUTO') {
        throw new Error(
          `Task '${slug}' only has machine status 'APPROVED_AUTO'. Human approval ('smartflows approve ${slug}') is required before split.`
        )
      }
      throw new Error(
        `Task '${slug}' must be APPROVED on the current 02-master-plan.md SHA-256 before running split.`
      )
    }

    const detections = await this.registry.detectAll()
    const decomposer = resolveCallableAgentId({
      requestedAgentId: params.agent ?? config.planning.synthesis.decomposerAgent,
      config,
      detections
    })

    const lease = await this.startCommand(slug, {
      taskDir,
      command: 'split',
      agents: [decomposer.agentId],
      outputs: ['data/03-task-graph.json'],
      expectedWorkflow: workflow.choice
    }, params.onStarted)

    const snapshot = await this.createPlanningSnapshot({
      config,
      repoRoot: this.repoRoot,
      tasksDir: config.tasksDir,
      slug,
      includeWorkingTree,
      authorizedTaskRelativePaths: [
        '00-task-brief.md',
        'data/00-context.json',
        '02-master-plan.md',
        'data/02-decisions.json',
        '02-decision-summary.md',
        'data/02-findings-ledger.json'
      ],
      workRootDir: this.workRootDir
    }).catch(async (err) => {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    })

    try {
      const hotFiles = config.implementation.enabled
        ? config.implementation.integration.hotFiles
        : undefined
      const landedSubtaskIds = await collectLandedSubtaskIds(this.implementationEnv(slug, config))
      let tokensIn = 0
      let tokensOut = 0
      const decompose = async <T>(
        prompt: string,
        jsonSchema: Record<string, any>,
        zodSchema: ZodType<T, any, any>
      ): Promise<T> => {
        const { result } = await this.invokeCliAgent({
          taskSlug: slug,
          taskDir,
          command: 'split',
          agentId: decomposer.agentId,
          cwd: snapshot.snapshotDir,
          prompt,
          jsonSchema,
          zodSchema,
          config
        })
        tokensIn += result.tokensIn ?? 0
        tokensOut += result.tokensOut ?? 0
        if (result.error) {
          const message = `Decomposer '${decomposer.agentId}' failed: ${result.error.message}`
          // Only an unusable answer is worth a second attempt with the reason.
          if (result.error.code === 'tool-validation-failed') throw new AmendSplitError([message])
          throw new Error(message)
        }
        return zodSchema.parse(result.structuredOutput)
      }

      const { targetSubtasks } = config.planning.synthesis
      const planReviewNotes = collectPlanReviewNotes(
        taskDir,
        curManifest.masterReviews,
        curManifest.approval.approvedSha256
      )
      let graph: Pick<TaskGraphArtifact, 'subtasks' | 'autoSerializedOverlaps' | 'manualWork'>
      let sizeJustification: string | undefined
      if (landedSubtaskIds.size > 0) {
        const currentGraph = readJsonFile(
          path.join(taskDir, 'data', '03-task-graph.json'),
          TaskGraphArtifactSchema
        )
        const amend = async (retryError?: string) => {
          const payload = await decompose(
            buildAmendSplitPrompt({
              slug,
              tasksDir: config.tasksDir,
              currentGraph,
              landedSubtaskIds: [...landedSubtaskIds],
              hotFiles,
              targetSubtasks,
              retryError,
              planReviewNotes
            }),
            AMEND_SPLIT_OUTPUT_JSON_SCHEMA,
            AmendSplitPayloadSchema
          )
          // Throws on an unusable answer, so its justification is never kept.
          const amended = applyAmendSplit({ currentGraph, landedSubtaskIds, payload })
          return { graph: amended.graph, sizeJustification: payload.sizeJustification }
        }
        ;({ graph, sizeJustification } = await amend().catch((err) => {
          if (err instanceof AmendSplitError) return amend(err.message)
          throw err
        }))
      } else {
        const payload = await decompose(
          buildSplitTaskGraphPrompt({
            slug,
            tasksDir: config.tasksDir,
            hotFiles,
            targetSubtasks,
            planReviewNotes
          }),
          TASK_GRAPH_OUTPUT_JSON_SCHEMA,
          TaskGraphArtifactSchema.pick({ subtasks: true }).extend({
            sizeJustification: z.string().optional(),
            manualWork: z.array(ManualWorkSchema).default([])
          })
        ).catch((err) => {
          throw err instanceof AmendSplitError ? new Error(err.problems[0]) : err
        })
        graph = {
          ...validateAndNormalizeTaskGraph(payload.subtasks.map((t) => SubtaskNodeSchema.parse(t))),
          manualWork: payload.manualWork
        }
        sizeJustification = payload.sizeJustification
      }

      const overTarget = graph.subtasks.length > targetSubtasks.max
      const justification = overTarget ? sizeJustification?.trim() : undefined
      const approvedMasterSha = curManifest.approval.approvedSha256
      const taskGraph: TaskGraphArtifact = TaskGraphArtifactSchema.parse({
        version: 1,
        generatedAt: new Date().toISOString(),
        decomposerAgentId: decomposer.agentId,
        approvedMasterSha256: approvedMasterSha,
        autoSerializedOverlaps: graph.autoSerializedOverlaps,
        sizing: { targetSubtasks, ...(justification ? { justification } : {}) },
        manualWork: graph.manualWork,
        subtasks: graph.subtasks
      })

      const rendered = renderSubtaskFiles(taskGraph)
      const renderedPaths: string[] = []

      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        const graphSha = writeJsonAtomic(
          path.join(taskDir, 'data', '03-task-graph.json'),
          taskGraph
        )
        // Clean prior rendered `subtasks/*.md` files before writing fresh ones
        const subtasksDir = path.join(taskDir, 'subtasks')
        fs.rmSync(subtasksDir, { recursive: true, force: true })
        fs.mkdirSync(subtasksDir, { recursive: true })
        for (const f of rendered) {
          writeTextAtomic(path.join(taskDir, f.relativePath), f.content)
          renderedPaths.push(f.relativePath)
        }
        manifest.taskGraph = {
          path: 'data/03-task-graph.json',
          sha256: graphSha,
          approvedMasterSha256: approvedMasterSha,
          renderedSubtaskPaths: renderedPaths
        }
        saveManifestUnsafe(taskDir, manifest)
      })

      this.autoCommitTask({
        repoRoot: this.repoRoot,
        tasksDir: config.tasksDir,
        slug,
        message: `smartflows(${slug}): split approved master plan into subtask DAG`,
        config
      })

      await lease.complete({
        status: 'completed',
        tokensIn,
        tokensOut
      })

      const settingsOwners = taskGraph.subtasks.flatMap((t) => {
        const paths = findAgentSettingsPaths(t.ownedPaths)
        return paths.length > 0 ? [`${t.id} (${paths.join(', ')})`] : []
      })
      const warning =
        settingsOwners.length > 0
          ? `. Warning: agent settings cannot be built locally, but are owned by ${settingsOwners.join('; ')}`
          : ''

      const { state } = await this.statusAfterRun(slug, resolved)
      this.emitTaskUpdated(
        slug,
        state.badge,
        `Split into ${renderedPaths.length} subtasks${overTarget ? ` (target ${targetSubtasks.min}–${targetSubtasks.max})` : ''}${warning}`
      )
      return { taskGraph, renderedFiles: renderedPaths, state }
    } catch (err: any) {
      await lease.complete({ status: 'failed', errorMessage: err?.message })
      throw err
    } finally {
      snapshot.cleanup()
    }
  }

  /**
   * `smartflows archive-proposal <slug> <PXX>` — Marks an abandoned proposal
   * `status: 'inactive'` (or restores `'active'`) so its findings leave the active findings ledger gate.
   */
  async setProposalStatus(
    slug: string,
    proposalId: string,
    status: 'active' | 'inactive' = 'inactive'
  ): Promise<EvaluatedTaskState> {
    const config = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, config)
      if (loc.kind === 'worktree') {
        return loc.engine.setProposalStatus(cleanSlug, proposalId, status)
      }
    }
    const taskDir = await this.requireTask(cleanSlug, config)
    const targetId = proposalId.toUpperCase()

    await withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      const rec = manifest.proposals.find((s) => s.id === targetId)
      if (!rec) {
        throw new Error(`Proposal '${targetId}' not found in task '${cleanSlug}'`)
      }
      rec.status = status
      saveManifestUnsafe(taskDir, manifest)
    })

    const { state } = await this.getTaskStatus(cleanSlug)
    this.emitTaskUpdated(cleanSlug, state.badge, `Marked ${targetId} ${status}`)
    return state
  }

  /**
   * Manually marks a task `COMPLETED` or `CANCELLED`, or reopens (`OPEN`) it back
   * to its computed artifact-hash readiness state.
   */
  async setTaskResolution(params: {
    slug: string
    status: 'COMPLETED' | 'CANCELLED' | 'OPEN'
    note?: string
    resolvedBy?: string
  }): Promise<EvaluatedTaskState> {
    const config = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(cleanSlug, config)
      if (loc.kind === 'worktree') return loc.engine.setTaskResolution(params)
    }
    const taskDir = await this.requireTask(cleanSlug, config)

    if (params.status === 'COMPLETED' || params.status === 'CANCELLED') {
      this.cancelTaskRuns(cleanSlug)
    }

    const userLabel = params.resolvedBy ?? `human:${os.userInfo().username || 'local'}`
    const trimmedNote = params.note?.trim()

    await withTaskLock(taskDir, () => {
      const manifest = loadManifest(taskDir)
      if (params.status === 'OPEN') {
        manifest.resolution = undefined
      } else {
        manifest.resolution = {
          status: params.status,
          resolvedBy: userLabel,
          resolvedAt: new Date().toISOString(),
          ...(trimmedNote ? { note: trimmedNote } : {})
        }
      }
      saveManifestUnsafe(taskDir, manifest)
    })

    const commitMsg =
      params.status === 'OPEN'
        ? `chore(smartflows): reopen task ${cleanSlug}`
        : `chore(smartflows): mark task ${cleanSlug} ${params.status.toLowerCase()}`
    this.autoCommitTask({
      repoRoot: this.repoRoot,
      tasksDir: config.tasksDir,
      slug: cleanSlug,
      message: commitMsg,
      config
    })

    const { state } = await this.getTaskStatus(cleanSlug)
    const reason =
      params.status === 'OPEN'
        ? 'Reopened task'
        : params.status === 'COMPLETED'
          ? 'Marked task completed'
          : 'Cancelled task'
    this.emitTaskUpdated(cleanSlug, state.badge, reason)
    return state
  }

  /**
   * Resolves a CAS conflict (`keep-human`, `accept-candidate`, or `merge` via synthesizer).
   */
  async resolveConflict(params: {
    slug: string
    strategy: 'keep-human' | 'accept-candidate' | 'merge'
  } & StartHook): Promise<EvaluatedTaskState> {
    const slug = sanitizeSlug(params.slug)
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug)
      if (loc.kind === 'worktree') return loc.engine.resolveConflict(params)
    }
    const config =
      params.strategy === 'keep-human'
        ? this.getProjectConfig()
        : (await this.requireTaskConfig(slug)).config
    const taskDir = await this.requireTask(slug, config)
    await reapStaleInFlightRuns(taskDir)
    // Read once: the choice applies to this conflict and to no later one.
    const conflict = loadManifest(taskDir).conflict
    if (!conflict) {
      throw new Error(`Task '${slug}' has no active CAS conflict.`)
    }
    const seen: ConflictIdentity = {
      detectedAt: conflict.detectedAt,
      candidatePath: conflict.candidatePath
    }

    if (params.strategy === 'keep-human') {
      await withTaskLock(taskDir, () => {
        const manifest = loadManifest(taskDir)
        assertSameConflict(manifest, seen)
        assertNoLiveMaster(taskDir)
        const diskSha = sha256FileIfExists(path.join(taskDir, '02-master-plan.md'))
        if (manifest.masterPlan && diskSha) {
          manifest.masterPlan.sha256 = diskSha
          manifest.masterPlan.lastAuthor = 'human'
          manifest.masterPlan.updatedAt = new Date().toISOString()
        }
        manifest.conflict = undefined
        saveManifestUnsafe(taskDir, manifest)
      })
      const { state } = await this.getTaskStatus(slug)
      this.emitTaskUpdated(slug, state.badge, 'Resolved CAS conflict (kept human edits)')
      return state
    }

    if (params.strategy === 'accept-candidate') {
      const candMd = fs.readFileSync(path.join(taskDir, conflict.candidatePath), 'utf-8')
      const candLedger = conflict.candidateFindingsLedgerPath
        ? readJsonIfExists(path.join(taskDir, conflict.candidateFindingsLedgerPath), FindingsLedgerArtifactSchema)
        : null
      const candDecisions = conflict.candidateDecisionsPath
        ? readJsonIfExists(
            path.join(taskDir, conflict.candidateDecisionsPath),
            DecisionsArtifactSchema
          )
        : null

      const briefSha = sha256File(path.join(taskDir, '00-task-brief.md'))
      const now = new Date().toISOString()
      const newSha = sha256Text(candMd)
      // The commit clears the conflict, or replaces it if the plan changed since it was detected.
      const outcome = await commitMasterPlanWithCas({
        taskDir,
        expectedTargetSha256: conflict.humanSha256 === '(deleted)' ? null : conflict.humanSha256,
        expectedConflict: seen,
        briefSha256: briefSha,
        newMasterMarkdown: candMd,
        ledger: candLedger ?? {
          version: 1,
          updatedAt: now,
          targetMasterSha256: newSha,
          entries: []
        },
        decisions: candDecisions ?? {
          version: 1,
          updatedAt: now,
          targetMasterSha256: newSha,
          executiveSummary: 'Accepted candidate revision.',
          decisions: []
        },
        agentId: config.planning.synthesis.agent
      })
      if (outcome.status === 'conflict') {
        this.emitTaskUpdated(slug, 'CONFLICT', 'CAS conflict detected on 02-master-plan.md')
        throw new CommandConflictError(
          '02-master-plan.md changed again after the conflict was detected. Nothing was overwritten. Compare the texts and accept again.'
        )
      }

      const { state } = await this.getTaskStatus(slug)
      this.emitTaskUpdated(slug, state.badge, 'Resolved CAS conflict (accepted candidate)')
      return state
    }

    // 'merge': the candidate goes into a note for `runMaster`. Its commit clears the conflict.
    const humanMd = fs.readFileSync(path.join(taskDir, '02-master-plan.md'))
    const candMd = fs.readFileSync(path.join(taskDir, conflict.candidatePath), 'utf-8')
    // Only spares an unused note. The check at the registration of the run decides.
    await withTaskLock(taskDir, () => {
      assertSameConflict(loadManifest(taskDir), seen)
      assertNoLiveMaster(taskDir)
    })

    const mergeNote = await this.addHumanNote({
      slug,
      text: [
        'Merge my direct IDE edits in `02-master-plan.md` with the concurrent candidate synthesis below so neither set of improvements is lost.',
        '--- HUMAN IDE VERSION ---',
        humanMd.toString('utf-8').slice(0, 12_000),
        '--- CANDIDATE SYNTHESIS VERSION ---',
        candMd.slice(0, 12_000)
      ].join('\n'),
      scope: 'scoped'
    })

    const merged = await this.runMaster({
      slug,
      noteIds: [mergeNote.id],
      mergeConflict: { expected: seen, humanSha256: sha256Text(humanMd) },
      onStarted: params.onStarted
    })
    return merged.state
  }

  /**
   * `smartflows run <slug>` — Stateless convergence driver until next human pause
   * (`exitCode: 42` when paused at Clarify Gate, CAS Conflict, or Workbench; `0` when done).
   */
  async runUntilPause(
    slug: string,
    opts: {
      /** Only a human at a terminal may set this. GitHub intake never does. */
      allowImplement?: boolean
    } = {}
  ): Promise<{
    paused: boolean
    exitCode: 0 | 42
    reason: string
    state: EvaluatedTaskState
  }> {
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(slug)
      if (loc.kind === 'worktree') return loc.engine.runUntilPause(slug, opts)
    }
    const { state: initial } = await this.getTaskStatus(slug)

    if (initial.nextRunStep.action === 'done') {
      return {
        paused: false,
        exitCode: 0,
        reason: initial.nextRunStep.reason,
        state: initial
      }
    }

    if (initial.nextRunStep.action === 'pause') {
      return {
        paused: true,
        exitCode: 42,
        reason: initial.nextRunStep.reason,
        state: initial
      }
    }

    if (initial.nextRunStep.action === 'implement') {
      if (!opts.allowImplement) {
        return {
          paused: false,
          exitCode: 0,
          reason: 'Master plan approved and decomposed into subtask DAG.',
          state: initial
        }
      }
      const result = await this.runImplement({ slug, resume: true })
      const ready = result.outcome === 'ready-to-merge'
      return {
        paused: !ready,
        exitCode: ready ? 0 : 42,
        reason: ready
          ? 'Implementation verified and ready to merge.'
          : (result.reasons[0]?.message ?? `Implementation ${result.outcome}.`),
        state: result.state
      }
    }

    // `plan_batch`
    const batch = await this.runPlanBatch({ slug })
    return {
      paused: true,
      exitCode: 42,
      reason: batch.pausedAtClarify
        ? 'Paused at Clarify Gate awaiting human answers.'
        : 'Paused at Planning Workbench awaiting human direction.',
      state: batch.state
    }
  }

  // ── Implementation ──────────────────────────────────────────────────

  private implementationEnv(slug: string, config: EffectiveSmartFlowsConfig): ImplementationEnv {
    return {
      slug,
      taskDir: path.join(this.repoRoot, config.tasksDir, slug),
      config,
      repoRoot: this.link ? this.configRoot : this.repoRoot,
      worktree: this.link ? { branch: this.link.branch, worktreeDir: this.repoRoot } : null,
      hostRegistry: this.registry,
      sandbox: this.getSandboxRegistry(config),
      credentialBridge: this.credentialBridge,
      homeDir: this.homeDir,
      lockDir: this.lockDir,
      workRootDir: this.workRootDir,
      keepAwake: this.keepAwake,
      onEvent: this.onEvent
    }
  }

  /** The engine and environment that own a task, using project-only fields (synchronous). */
  private implementationOwnerProject(slug: string): {
    engine: SmartFlowsEngine
    env: ImplementationEnv
  } {
    const config = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(slug)
    const engine = this.isWorktreeDelegate
      ? this
      : this.resolveTaskLocation(cleanSlug, config).engine
    return { engine, env: engine.implementationEnv(cleanSlug, config) }
  }

  /** The engine and environment that own a task, resolved with the task's workflow. */
  private async getImplementationOwner(
    slug: string,
    mode: 'lenient' | 'strict'
  ): Promise<{ engine: SmartFlowsEngine; env: ImplementationEnv; workflow: TaskWorkflowWire }> {
    const projectConfig = this.getProjectConfig()
    const cleanSlug = sanitizeSlug(slug)
    const engine = this.isWorktreeDelegate
      ? this
      : this.resolveTaskLocation(cleanSlug, projectConfig).engine
    const resolved =
      mode === 'strict'
        ? await engine.requireTaskConfig(cleanSlug)
        : await engine.getTaskConfig(cleanSlug)
    return {
      engine,
      env: engine.implementationEnv(cleanSlug, resolved.config),
      workflow: resolved.workflow
    }
  }

  /** Holds one lease and one abort controller for a command that opens sandboxes. */
  private async withSandboxCommand<T>(
    command: 'implement' | 'check',
    env: ImplementationEnv,
    expectedWorkflow: WorkflowChoice,
    run: (env: ImplementationEnv, host: { leaseRunId: string; signal: AbortSignal }) => Promise<T>,
    onStarted?: () => void
  ): Promise<T> {
    const lease = await this.startCommand(
      env.slug,
      { taskDir: env.taskDir, command, expectedWorkflow },
      onStarted
    )
    const ac = new AbortController()
    const ids = new Set([lease.runId])
    this.activeAborts.set(lease.runId, ac)
    const slugRuns = this.activeAbortsBySlug.get(env.slug) ?? new Set<string>()
    this.activeAbortsBySlug.set(env.slug, slugRuns.add(lease.runId))

    const work = run(
      {
        ...env,
        onEvent: (event) => {
          // Cancelling one agent stops the run, which would only start that agent again.
          if (event.type === 'agent-run-started') {
            ids.add(event.agentRunId)
            this.activeAborts.set(event.agentRunId, ac)
          }
          env.onEvent?.(event)
        }
      },
      { leaseRunId: lease.runId, signal: ac.signal }
    )
    this.activeSandboxWork.add(work)
    try {
      const result = await work
      await lease.complete({ status: ac.signal.aborted ? 'cancelled' : 'completed' })
      return result
    } catch (err: any) {
      await lease.complete({
        status: ac.signal.aborted ? 'cancelled' : 'failed',
        errorMessage: err?.message
      })
      throw err
    } finally {
      this.activeSandboxWork.delete(work)
      for (const id of ids) this.activeAborts.delete(id)
      slugRuns.delete(lease.runId)
      if (slugRuns.size === 0 && this.activeAbortsBySlug.get(env.slug) === slugRuns) {
        this.activeAbortsBySlug.delete(env.slug)
      }
    }
  }

  /** `smartflows implement <slug>`: builds, checks, reviews and lands until a human is needed. */
  async runImplement(
    params: ImplementOptions & StartHook
  ): Promise<ImplementResult & { state: EvaluatedTaskState }> {
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(params.slug)
      if (loc.kind === 'worktree') return loc.engine.runImplement(params)
    }
    const { env, workflow } = await this.getImplementationOwner(params.slug, 'strict')
    const { onStarted, ...options } = params
    const { slug, taskDir, config } = env
    await this.getTaskStatus(slug)
    // Checked again under the lease. This one keeps refusals out of the run history.
    requireApprovedGraph(taskDir, config)

    const result = await this.withSandboxCommand(
      'implement',
      env,
      workflow.choice,
      async (runEnv, host) => {
        const note = options.note?.trim()
        this.emitTaskUpdated(slug, 'IMPLEMENTING', 'Implementation started')
        const outcome = await implementTask(
          runEnv,
          { ...options, note },
          {
            ...host,
            onMilestone: async (event) => {
              const { state } = await this.statusAfterRun(slug, { config, workflow })
              this.emitTaskUpdated(slug, state.badge, event.message)
              await (this.link?.onMilestone ?? this.milestoneHandler)?.(event)
            }
          }
        )
        if (note && outcome.runId) {
          // Kept for the record. Scoped, so later planning runs do not pick it up.
          await this.addHumanNote({
            slug,
            text: note,
            scope: 'scoped',
            targetIds: options.subtaskId ? [options.subtaskId] : []
          }, config)
        }
        return outcome
      },
      onStarted
    )
    const { state } = await this.statusAfterRun(slug, { config, workflow })
    this.emitTaskUpdated(slug, state.badge, `Implementation ${result.outcome}`)
    return { ...result, state }
  }

  /** `smartflows check <slug>`: the deterministic checks only, without any AI run. */
  async runCheck(
    params: CheckOptions & StartHook
  ): Promise<CheckResult & { state: EvaluatedTaskState }> {
    if (!this.isWorktreeDelegate) {
      const loc = this.resolveTaskLocation(params.slug)
      if (loc.kind === 'worktree') return loc.engine.runCheck(params)
    }
    const { env, workflow } = await this.getImplementationOwner(params.slug, 'strict')
    const { onStarted, ...options } = params
    await this.getTaskStatus(env.slug)
    requireApprovedGraph(env.taskDir, env.config)
    const result = await this.withSandboxCommand(
      'check',
      env,
      workflow.choice,
      (runEnv, { signal }) => checkTask(runEnv, options, signal),
      onStarted
    )
    const { state } = await this.statusAfterRun(env.slug, { config: env.config, workflow })
    this.emitTaskUpdated(env.slug, state.badge, `Checks ${result.passed ? 'passed' : 'failed'}`)
    return { ...result, state }
  }

  /** Asks a live run, in this or another process, to stop after its current step. */
  async stopImplementation(slug: string): Promise<{ stopping: boolean }> {
    const { slug: cleanSlug, taskDir } = (await this.getImplementationOwner(slug, 'lenient')).env
    await reapStaleInFlightRuns(taskDir)
    if (!loadLiveRuns(taskDir).some((r) => r.command === 'implement')) return { stopping: false }
    writeStopRequest(taskDir, this.userLabel())
    this.emitTaskActivity(cleanSlug, 'Stop requested')
    return { stopping: true }
  }

  /** Keeps the plan. The findings behind the escalation need a normal answer again. */
  async dismissEscalation(params: {
    slug: string
    escalationId: string
    rationale: string
    by?: string
  }): Promise<EvaluatedTaskState> {
    const { taskDir } = (await this.getImplementationOwner(params.slug, 'lenient')).env
    await dismissEscalation({
      taskDir,
      id: params.escalationId,
      rationale: params.rationale,
      by: params.by ?? this.userLabel()
    })
    return this.afterDecision(params.slug, `Dismissed ${params.escalationId}`)
  }

  async acknowledgeProtectedPaths(params: {
    slug: string
    subtaskId: string
    /** Default: every path that is waiting. */
    paths?: string[]
    by?: string
  }): Promise<EvaluatedTaskState & { decision: DecisionRecord }> {
    const { env } = await this.getImplementationOwner(params.slug, 'strict')
    const { subtaskId, paths, by = this.userLabel() } = params
    const decision = await acknowledgeProtectedPaths(env, { subtaskId, paths, by })
    const state = await this.afterDecision(params.slug, `Accepted protected paths of ${subtaskId}`)
    return { ...state, decision }
  }

  async acknowledgeBaseline(params: {
    slug: string
    by?: string
  }): Promise<EvaluatedTaskState & { decision: DecisionRecord }> {
    const { env } = await this.getImplementationOwner(params.slug, 'strict')
    const decision = await acknowledgeBaseline(env, params.by ?? this.userLabel())
    const state = await this.afterDecision(params.slug, 'Accepted the failing baseline')
    return { ...state, decision }
  }

  /** What a human still has to agree to before this task builds here. Null for a sandbox. */
  getMissingLocalConsent(slug: string, sandbox?: SandboxBackend): MissingLocalConsent | null {
    const { env } = this.implementationOwnerProject(slug)
    const backend = sandbox ?? env.config.implementation.sandbox.backend
    return findMissingLocalConsent(
      env,
      { unsandboxed: backend === 'local' },
      lastSandboxBackend(loadImplementationRecords(env.taskDir))
    )
  }

  /** Human decision: this task may be built on this machine. */
  async allowLocalBuild(params: { slug: string; by?: string }): Promise<EvaluatedTaskState> {
    const { env } = await this.getImplementationOwner(params.slug, 'lenient')
    recordLocalConsent(env, params.by ?? this.userLabel())
    return this.afterDecision(params.slug, 'Allowed to build on this machine')
  }

  async getImplementation(slug: string): Promise<ImplementationDetail> {
    const { env, workflow } = await this.getImplementationOwner(slug, 'lenient')
    await reapStaleInFlightRuns(env.taskDir)
    const manifest = loadManifest(env.taskDir)
    const detail = describeRecords(
      await readImplementationState(env, manifest, loadLiveRuns(env.taskDir))
    )
    if (!detail.state) return detail
    const gated = gateReadyToMerge(detail.state, workflow.issue, Boolean(manifest.resolution))
    return { ...detail, state: this.withActivity(gated, env.taskDir) }
  }

  /** What only the CLI and the local UI show. */
  private withActivity(state: ImplementationState, taskDir: string): ImplementationState {
    return overlayActivity(state, {
      taskDir,
      leases: loadLiveRuns(taskDir),
      workDir: path.join(this.workRootDir, computeRepoId(this.configRoot))
    })
  }

  async getImplementationDiff(
    slug: string,
    subtaskId: string,
    maxBytes?: number
  ): Promise<ImplementationDiff> {
    const { env } = await this.getImplementationOwner(slug, 'lenient')
    return readImplementationDiff(env, subtaskId, maxBytes)
  }

  /** For GitHub sync, once the task branch holds built code. */
  async openArtifactGates(slug: string): Promise<GateOutcome<ArtifactGates>> {
    const { env } = await this.getImplementationOwner(slug, 'lenient')
    return openArtifactGates(env)
  }

  private userLabel(): string {
    return `human:${os.userInfo().username || 'local'}`
  }

  private async afterDecision(slug: string, reason: string): Promise<EvaluatedTaskState> {
    const cleanSlug = sanitizeSlug(slug)
    const { state } = await this.getTaskStatus(cleanSlug)
    this.emitTaskUpdated(cleanSlug, state.badge, reason)
    return state
  }

  /** Returns the ID of a note with all open escalations, writing it only once. */
  private async addEscalationNote(slug: string, taskDir: string): Promise<string> {
    const { state } = await this.getTaskStatus(slug)
    const open = state.implementation?.openEscalations ?? []
    if (open.length === 0) throw new Error(`Task '${slug}' has no open escalation to revise from.`)
    const text = renderEscalationNote(open).trim()
    const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
    const existing = notes?.notes.find((n) => n.text === text)
    if (existing) return existing.id
    const note = await this.addHumanNote({
      slug,
      text,
      author: 'smartflows',
      scope: 'scoped',
      targetIds: open.map((e) => e.id)
    })
    return note.id
  }

  /** Reads the code from the integration branch once it holds built work. */
  private async createPlanningSnapshot(
    opts: Omit<CreateScrubbedSnapshotOptions, 'source'> & { config: EffectiveSmartFlowsConfig }
  ): Promise<ScrubbedSnapshotHandle> {
    const { config, ...snapshotOpts } = opts
    const source = await findPlanningSource(this.implementationEnv(snapshotOpts.slug, config))
    return createScrubbedSnapshot(source ? { ...snapshotOpts, source } : snapshotOpts)
  }

  /**
   * In a GitHub worktree with built code, an ordinary commit could run that code in a hook.
   * GitHub sync commits these files through the sandboxed path instead.
   */
  private autoCommitTask(params: Parameters<typeof maybeAutoCommitTask>[0]): void {
    if (this.isWorktreeDelegate) {
      const taskDir = path.join(params.repoRoot, params.tasksDir, params.slug)
      const { run, corrupt } = loadImplementationRecords(taskDir)
      if (run.length > 0 || corrupt.length > 0) return
    }
    maybeAutoCommitTask(params)
  }

  private async invokeCliAgent<T = unknown>(params: {
    taskSlug: string
    taskDir: string
    command: string
    agentId: string
    cwd: string
    prompt: string
    resumeSessionId?: string
    persistSession?: boolean
    jsonSchema?: Record<string, any>
    zodSchema?: ZodType<T, any, any>
    avoidAgentIds?: Set<string>
    avoidFamily?: AgentConfig['family']
    config: EffectiveSmartFlowsConfig
  }): Promise<{ result: CliRunResult; events: CliEvent[]; agentRunId: string; actualAgentId: string }> {
    const agentCfg = params.config.agents[params.agentId]
    if (!agentCfg) {
      throw new Error(`Agent '${params.agentId}' is not defined in smartflows.json`)
    }

    const agentRunId = `${params.command.replace(/[^a-zA-Z0-9_-]/g, '-')}-${params.agentId}-${randomUUID().slice(0, 6)}`
    const ac = new AbortController()
    this.activeAborts.set(agentRunId, ac)
    const cleanTaskSlug = sanitizeSlug(params.taskSlug)
    let slugRuns = this.activeAbortsBySlug.get(cleanTaskSlug)
    if (!slugRuns) {
      slugRuns = new Set<string>()
      this.activeAbortsBySlug.set(cleanTaskSlug, slugRuns)
    }
    slugRuns.add(agentRunId)

    const logDir = path.join(params.taskDir, '.smartflows', 'logs')
    fs.mkdirSync(logDir, { recursive: true })
    const logFile = path.join(logDir, `${agentRunId}.jsonl`)
    const events: CliEvent[] = []

    const appendLog = (entry: unknown): void => {
      try {
        fs.appendFileSync(logFile, `${JSON.stringify(entry)}\n`, 'utf-8')
      } catch {
        /* best-effort log */
      }
    }

    appendLog({
      type: 'prompt',
      timestamp: new Date().toISOString(),
      agentRunId,
      agentId: params.agentId,
      provider: agentCfg.provider,
      model: agentCfg.model,
      cwd: params.cwd,
      prompt: params.prompt
    })

    const startedAt = new Date().toISOString()
    this.onEvent?.({
      type: 'agent-run-started',
      agentRunId,
      taskSlug: params.taskSlug,
      command: params.command,
      agentId: params.agentId,
      provider: agentCfg.provider,
      model: agentCfg.model,
      startedAt
    })

    const queue = new RunQueue({
      registry: this.registry,
      lockDir: this.lockDir,
      concurrency: params.config.concurrency
    })

    const req: CliRunRequest = {
      cwd: params.cwd,
      prompt: params.prompt,
      model: agentCfg.model,
      ...(agentCfg.effort ? { effort: agentCfg.effort } : {}),
      // INVARIANT (§2.4): Every Phase 1 planning, review, synthesis, and split step runs strictly in read-only mode!
      mode: 'read-only',
      timeoutMs: Math.round(params.config.safety.stepTimeoutMinutes * 60_000),
      ...(params.resumeSessionId ? { resumeSessionId: params.resumeSessionId } : {}),
      ...(params.persistSession ? { persistSession: true } : {}),
      ...(params.jsonSchema ? { jsonSchema: params.jsonSchema, outputMode: 'json' } : {}),
      ...(params.zodSchema
        ? {
            validateOutput: (cand: unknown) => {
              const parsed = params.zodSchema!.safeParse(cand)
              if (parsed.success) return { ok: true, data: parsed.data }
              return {
                ok: false,
                errors: parsed.error.issues.map(
                  (iss) => `${iss.path.join('.') || '$'}: ${iss.message}`
                )
              }
            }
          }
        : {}),
      signal: ac.signal,
      onEvent: (ev) => {
        events.push(ev)
        appendLog({ type: 'event', timestamp: new Date().toISOString(), event: ev })
        this.onEvent?.({
          type: 'agent-cli-event',
          agentRunId,
          taskSlug: params.taskSlug,
          agentId: params.agentId,
          event: ev
        })
      }
    }

    try {
      let actualAgentId = params.agentId
      let result = await queue.enqueue(agentCfg.provider, req, { runId: agentRunId })

      // Walk the full `fallbacks` chain on quota-exceeded or provider-not-authenticated
      if (
        (result.error?.code === 'quota-exceeded' ||
          result.error?.code === 'provider-not-authenticated') &&
        (params.config.fallbacks[params.agentId]?.length ?? 0) > 0
      ) {
        const tried = new Set<string>([params.agentId, ...(params.avoidAgentIds ?? [])])
        const detections = await this.registry.detectAll({ force: true })
        while (
          result.error?.code === 'quota-exceeded' ||
          result.error?.code === 'provider-not-authenticated'
        ) {
          try {
            const fb = resolveCallableAgentId({
              requestedAgentId: params.agentId,
              config: params.config,
              detections,
              avoidAgentIds: tried,
              avoidFamily: params.avoidFamily
            })
            if (!fb.usedFallback || tried.has(fb.agentId)) break
            tried.add(fb.agentId)
            actualAgentId = fb.agentId
            appendLog({
              type: 'fallback',
              from: params.agentId,
              to: fb.agentId,
              reason: result.error.message
            })
            result = await queue.enqueue(fb.agent.provider, {
              ...req,
              model: fb.agent.model,
              effort: fb.agent.effort,
              resumeSessionId: undefined
            })
          } catch {
            break
          }
        }
      }

      // Headless agy ends the turn with an empty "SUCCESS" when it denies a tool. The session
      // keeps everything it has read, so ask once for the answer before giving up.
      const isEmpty = (r: CliRunResult): boolean =>
        !r.error && !r.timedOut && !r.text?.trim() && r.structuredOutput === undefined
      const actualAgent = params.config.agents[actualAgentId]
      if (
        actualAgent?.provider === 'antigravity' &&
        isEmpty(result) &&
        result.sessionId &&
        !ac.signal.aborted
      ) {
        const first = result
        appendLog({
          type: 'empty-response-resume',
          timestamp: new Date().toISOString(),
          sessionId: first.sessionId,
          result: first
        })
        const second = await queue.enqueue(actualAgent.provider, {
          ...req,
          model: actualAgent.model,
          effort: actualAgent.effort,
          resumeSessionId: first.sessionId,
          prompt: [
            'Your previous turn ended without a response, most likely because a tool call was not permitted.',
            'Do not retry that call. Using what you have already read, complete the original request now and return the full answer in the format it asked for.',
            '',
            'The original request was:',
            '',
            params.prompt
          ].join('\n')
        })
        result = {
          ...second,
          durationMs: first.durationMs + second.durationMs,
          tokensIn: (first.tokensIn ?? 0) + (second.tokensIn ?? 0) || undefined,
          tokensOut: (first.tokensOut ?? 0) + (second.tokensOut ?? 0) || undefined
        }
        if (isEmpty(result)) {
          result.error = {
            code: 'unknown',
            message:
              'Antigravity returned an empty response twice, most likely because it denied a tool call. See the run log for the denied call.'
          }
        }
      }

      appendLog({ type: 'result', timestamp: new Date().toISOString(), actualAgentId, result })
      this.onEvent?.({
        type: 'agent-run-finished',
        agentRunId,
        taskSlug: params.taskSlug,
        agentId: actualAgentId,
        ok: !result.error && !result.timedOut && result.exitCode === 0,
        durationMs: result.durationMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        errorMessage: result.error?.message
      })

      return { result, events, agentRunId, actualAgentId }
    } finally {
      this.activeAborts.delete(agentRunId)
      const setForSlug = this.activeAbortsBySlug.get(cleanTaskSlug)
      if (setForSlug) {
        setForSlug.delete(agentRunId)
        if (setForSlug.size === 0) {
          this.activeAbortsBySlug.delete(cleanTaskSlug)
        }
      }
    }
  }

  /** Registers the lease of a command, and announces when it starts and when it ends. */
  private async startCommand(
    slug: string,
    params: Parameters<typeof registerInFlightCommand>[0],
    onStarted?: () => void
  ): Promise<RegisteredRunLease> {
    const lease = await registerInFlightCommand(params)
    this.emitTaskActivity(slug, `${params.command} started`)
    try {
      onStarted?.()
    } catch {
      /* the run does not depend on who waits for its start */
    }
    let ended = false
    return {
      ...lease,
      complete: async (outcome) => {
        if (ended) return
        ended = true
        await lease.complete(outcome)
        this.emitTaskActivity(slug, `${params.command} ${outcome.status}`)
      }
    }
  }

  private emitTaskActivity(taskSlug: string, reason: string): void {
    this.onEvent?.({ type: 'task-activity', taskSlug, reason })
  }

  private emitTaskUpdated(taskSlug: string, badge: string, reason: string): void {
    this.onEvent?.({
      type: 'task-updated',
      taskSlug,
      badge,
      reason
    })
  }
}
