import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type { CliAgentRegistry } from '@iserter/cli-agents'
import { createCredentialBridge } from '../../sandbox/authBridge'
import type { SandboxRegistry } from '../../sandbox/registry'
import { createSandboxedRegistry, type SandboxedProviderOptions } from '../../sandbox/sandboxedProvider'
import { requireSandbox, type SandboxSelection } from '../../sandbox/select'
import type { CredentialBridge, SandboxedProviderId } from '../../sandbox/types'
import {
  TaskGraphArtifactSchema,
  type InFlightRunRecord,
  type TaskManifest
} from '../../schemas/artifacts'
import { SANDBOX_BACKENDS, SandboxBackendSchema, type EffectiveSmartFlowsConfig, type SandboxBackend } from '../../schemas/config'
import type {
  CodeFindingsLedgerEntry,
  DecisionRecord,
  ImplementationRecordKind,
  ImplementationRecordOf,
  StopReason
} from '../../schemas/implementation'
import type { ImplementationEscalationWire } from '../../schemas/wireTypes'
import { loadManifest } from '../locks'
import type { SnapshotSource } from '../snapshots'
import {
  computeRepoId,
  getSmartFlowsHomeDir,
  readJsonFile,
  sha256FileIfExists,
  writeTextAtomic
} from '../utils'
import type { SmartFlowsLiveEvent } from '../workflows'
import { ActivityReporter } from './activity'
import { hasLandedCode } from './artifactCommit'
import { createBuilderInvoker } from './builder'
import { auditTree } from './candidates'
import {
  combineCheckCommands,
  createCheckRunner,
  requiredCheckCommands,
  resolveCheckTarget
} from './checks'
import { createReviewInvoker, isRestoredPath, listOpenCodeFindings } from './codeReview'
import type {
  CheckOptions,
  GateFailure,
  GateOutcome,
  ImplementationState,
  ImplementOptions,
  OnMilestone,
  PhaseSessionOpener,
  RunContext,
  WorkItem
} from './contracts'
import { collectGitFacts } from './gitFacts'
import { HardenedGit } from './gitPlumbing'
import { createHookRunner, discoverHooks, type ImplementationHookRunner } from './hooks'
import {
  ensureIntegrationBranch,
  resolveIntegrationTarget,
  type IntegrationTarget
} from './integrationBranch'
import { withKeepAwake, type KeepAwakeOptions } from './keepAwake'
import { computeFinalGateConfigHash } from './hashing'
import { createLander, recoverLandings } from './landing'
import { LocalConsentRequiredError, findMissingLocalConsent } from './localConsent'
import {
  ImplementRefusedError,
  findReachableWaves,
  findRedBaseline,
  requireApprovedGraph,
  runPreflight
} from './preflight'
import {
  clearStopRequest,
  loadImplementationRecords,
  recordRelPath,
  writeImplementationRecord,
  type ImplementationRecords
} from './records'
import { renderImplementationMarkdown } from './render'
import { createLandingQueue, runSchedule, selectSubtasks, type ScheduleResult } from './scheduler'
import { createDependencySetup, type DependencySetup } from './setup'
import { evaluateImplementationState } from './state'
import { createSubtaskRunner } from './subtaskRunner'

const MAX_RECORD_SUMMARIES = 200
const MAX_SUMMARY_CHARS = 300
const MAX_FINDINGS_LEDGER_ENTRIES = 500
/** Enough for parallel test runners, and a limit for a fork bomb. */
const MAX_GUEST_PROCESSES = 1024
const DEFAULT_DIFF_BYTES = 512 * 1024

/** Everything one task's implementation commands work with. */
export interface ImplementationEnv {
  slug: string
  taskDir: string
  config: EffectiveSmartFlowsConfig
  /** The user's repository. A GitHub task shares its object store and refs. */
  repoRoot: string
  /** The SmartFlows worktree of a GitHub task, or null for a local one. */
  worktree: { branch: string; worktreeDir: string } | null
  hostRegistry: CliAgentRegistry
  sandbox: SandboxRegistry
  credentialBridge?: CredentialBridge
  homeDir?: string
  lockDir?: string
  workRootDir?: string
  /** Tests inject a launcher, so that no real program starts. */
  keepAwake?: Pick<KeepAwakeOptions, 'launch' | 'platform'>
  onEvent?: (event: SmartFlowsLiveEvent) => void
}

type StateEnv = Pick<ImplementationEnv, 'slug' | 'taskDir' | 'config' | 'repoRoot' | 'worktree'>

// ── State ──────────────────────────────────────────────────────────────

const RECORD_KINDS: ImplementationRecordKind[] = [
  'run', 'run-end', 'build', 'check', 'review', 'findings-ledger', 'landing', 'gate', 'escalation', 'decision'
]

export function hasRecords(records: ImplementationRecords): boolean {
  return records.corrupt.length > 0 || RECORD_KINDS.some((kind) => records[kind].length > 0)
}

function readGraph(taskDir: string, manifest: TaskManifest) {
  if (!manifest.taskGraph) return null
  try {
    return readJsonFile(path.join(taskDir, manifest.taskGraph.path), TaskGraphArtifactSchema)
  } catch {
    // `implement` refuses with an explanation. The status page still has to open.
    return null
  }
}

/** Undefined for a task that is only planned, which then costs no git call. */
export async function readImplementationState(
  env: StateEnv,
  manifest: TaskManifest,
  leases: ReadonlyArray<Pick<InFlightRunRecord, 'command'>>
): Promise<{ state: ImplementationState; records: ImplementationRecords } | undefined> {
  const { taskDir, config } = env
  const records = loadImplementationRecords(taskDir)
  const started = hasRecords(records)
  if (!started && !(config.implementation.enabled && manifest.taskGraph)) return undefined

  const branch = records.run.at(-1)?.branch
  const gitFacts = branch
    ? await collectGitFacts({
        git: await HardenedGit.open(env.repoRoot),
        target: { branch, ref: `refs/heads/${branch}` },
        records,
        tasksDir: config.tasksDir
      })
    : null
  const state = evaluateImplementationState({
    graph: readGraph(taskDir, manifest),
    graphSha256: manifest.taskGraph?.sha256 ?? null,
    masterSha256: manifest.masterPlan
      ? sha256FileIfExists(path.join(taskDir, manifest.masterPlan.path))
      : null,
    records,
    gitFacts,
    config: config.implementation,
    leases
  })
  return { state, records }
}

/** Keeps `04-implementation.md` in step with the records. */
async function writeSummary(
  env: StateEnv,
  leases: ReadonlyArray<Pick<InFlightRunRecord, 'command'>>
): Promise<void> {
  const current = await readImplementationState(env, loadManifest(env.taskDir), leases)
  if (!current) return
  writeTextAtomic(
    path.join(env.taskDir, '04-implementation.md'),
    renderImplementationMarkdown(current.state)
  )
}

// ── Wiring ─────────────────────────────────────────────────────────────

const homeOf = (env: ImplementationEnv): string => env.homeDir ?? getSmartFlowsHomeDir()

function resolveTarget(env: ImplementationEnv, git: HardenedGit, records: ImplementationRecords) {
  return resolveIntegrationTarget({
    git,
    slug: env.slug,
    branchPrefix: env.config.implementation.integration.branchPrefix,
    records,
    worktree: env.worktree
  })
}

function discover(env: ImplementationEnv, git: HardenedGit, treeSha: string) {
  const home = homeOf(env)
  const buildRoots = [path.join(home, 'worktrees'), path.join(home, 'work')]
  if (env.workRootDir) buildRoots.push(env.workRootDir)
  return discoverHooks({ git, treeSha, buildRoots })
}

function parseBackend(value: string | undefined): SandboxBackend | undefined {
  if (value === undefined) return undefined
  const parsed = SandboxBackendSchema.safeParse(value)
  if (!parsed.success) {
    throw new ImplementRefusedError(
      `Unknown sandbox backend '${value}'. Use one of: ${SANDBOX_BACKENDS.join(', ')}.`
    )
  }
  return parsed.data
}

function createOpener(
  env: ImplementationEnv,
  selection: SandboxSelection,
  runId: () => string
): PhaseSessionOpener {
  const { cpus, memoryMb, image } = env.config.implementation.sandbox
  const unsandboxed = selection.ok && selection.unsandboxed
  return async (request, signal) => {
    // The entry points ask before they start. This only catches one that forgot to.
    const missing = findMissingLocalConsent(env, { unsandboxed })
    if (missing) throw new LocalConsentRequiredError(missing)
    return env.sandbox.open(
      selection,
      {
        ...request,
        ...(unsandboxed ? { network: { kind: 'host' as const } } : {}),
        runId: runId(),
        sessionId: randomUUID(),
        resources: { cpus, memoryMb, pids: MAX_GUEST_PROCESSES },
        image
      },
      { signal }
    )
  }
}

function createSetup(params: {
  env: ImplementationEnv
  git: HardenedGit
  target: Pick<IntegrationTarget, 'baseSha' | 'ref'>
  selection: Extract<SandboxSelection, { ok: true }>
  openSession: PhaseSessionOpener
  scopeId: string
}): DependencySetup {
  const { env, git, target, selection } = params
  return createDependencySetup({
    git,
    config: env.config.implementation,
    environment: {
      driverId: selection.driverId,
      imageDigest: selection.readiness.imageDigest ?? null,
      architecture: selection.unsandboxed
        ? // Installed packages may hold binaries for exactly this system.
          `${process.platform}-${process.arch}-abi${process.versions.modules}`
        : (selection.readiness.architecture ?? process.arch)
    },
    openSession: params.openSession,
    trustedTreeShas: async () => {
      const tip = await git.resolveCommit(target.ref)
      const commits = tip ? [target.baseSha, tip] : [target.baseSha]
      return Promise.all(commits.map((sha) => git.treeOf(sha)))
    },
    scope: { slug: env.slug, scopeId: params.scopeId },
    cacheRootDir: path.join(homeOf(env), 'cache', 'dependencies'),
    workRootDir: env.workRootDir
  })
}

const prePushStateDir = (env: ImplementationEnv, git: HardenedGit): string =>
  path.join(homeOf(env), 'pre-push', computeRepoId(git.repoRoot))

/** Agent registries whose CLIs only ever run through the guest runner of the backend. */
function createRegistries(
  env: ImplementationEnv,
  requested: SandboxBackend,
  onTeardownError: (err: unknown) => void
) {
  const detectionModels: Partial<Record<SandboxedProviderId, string>> = {}
  for (const { provider, model } of Object.values(env.config.agents)) {
    if (provider !== 'fake') detectionModels[provider] ??= model
  }
  const shared = {
    hostRegistry: env.hostRegistry,
    bridge: env.credentialBridge ?? createCredentialBridge(),
    detectionModels,
    login: requested === 'local' ? ('host' as const) : ('staged' as const),
    onTeardownError
  }
  type Open = SandboxedProviderOptions['openSession']
  return {
    build: (openSession: Open) => createSandboxedRegistry({ ...shared, openSession }),
    review: (openSession: Open) =>
      createSandboxedRegistry({ ...shared, openSession, phase: 'review' })
  }
}

const detectionOnly: SandboxedProviderOptions['openSession'] = () =>
  Promise.reject(new Error('A login check cannot open a sandbox'))

// ── implement ──────────────────────────────────────────────────────────

/**
 * A clean-up has to run where the build did. In the other environment the final gate would no
 * longer count, also when the clean-up lands nothing. `local` is never picked for the caller.
 */
export function requireCleanupSandbox(
  slug: string,
  lastBackend: string | undefined,
  choice: { configured: string; sandbox?: string }
): void {
  const selected = choice.sandbox ?? choice.configured
  if (lastBackend === undefined || (lastBackend === 'local') === (selected === 'local')) return
  const source = choice.sandbox === undefined ? 'the configuration' : 'the request'
  throw new ImplementRefusedError(
    `The last build of '${slug}' ran with the sandbox backend '${lastBackend}', but ${source} selects '${selected}'. A clean-up has to run where the build did: add --sandbox ${lastBackend}.`
  )
}

/** A clean-up starts only from a finished build that still has something to clean up. */
export function requireCleanupPossible(
  slug: string,
  state: Pick<ImplementationState, 'readyToMerge' | 'minorFindings' | 'backend'> | undefined,
  choice: { configured: string; sandbox?: string }
): void {
  requireCleanupSandbox(slug, state?.backend, choice)
  if (!state?.readyToMerge) {
    throw new ImplementRefusedError(`A clean-up needs '${slug}' to be ready to merge.`)
  }
  if (!state.minorFindings?.length) {
    throw new ImplementRefusedError(`'${slug}' has no open findings to clean up.`)
  }
}

export interface ImplementResult extends Pick<ScheduleResult, 'outcome' | 'reasons' | 'escalations' | 'warnings'> {
  /** Null when nothing was started, for example because the sandbox is unavailable. */
  runId: string | null
  branch: string | null
  baseSha: string | null
  tipSha: string | null
  unsandboxed: boolean
}

export interface ImplementHost {
  leaseRunId: string
  signal: AbortSignal
  onMilestone?: OnMilestone
}

const toReason = (failure: GateFailure): StopReason => ({
  reason: failure.reason,
  message: failure.message,
  evidencePaths: failure.evidencePaths
})

/** Runs under a live `implement` lease that the caller holds. */
export async function implementTask(
  env: ImplementationEnv,
  options: Omit<ImplementOptions, 'slug'>,
  host: ImplementHost
): Promise<ImplementResult> {
  const { slug, taskDir, config } = env
  const { tasksDir, implementation } = config
  const { signal } = host
  const { wave, subtaskId, fresh, note, cleanup } = options
  if (cleanup && (wave !== undefined || subtaskId !== undefined || fresh)) {
    throw new ImplementRefusedError('A clean-up cannot be combined with --wave, --subtask or --fresh.')
  }
  if (fresh && subtaskId === undefined) {
    throw new ImplementRefusedError('A fresh build needs a subtask ID, such as `--subtask T03 --fresh`.')
  }
  const sandboxOverride = parseBackend(options.sandbox)
  if (options.builder !== undefined && !config.agents[options.builder]) {
    throw new ImplementRefusedError(`Unknown agent '${options.builder}'.`)
  }
  // A request made before this command started was meant for an earlier one.
  clearStopRequest(taskDir)

  const approved = requireApprovedGraph(taskDir, config)
  const git = await HardenedGit.open(env.repoRoot)
  const warnings: string[] = []
  let target: IntegrationTarget | null = null
  let selection: Extract<SandboxSelection, { ok: true }> | null = null
  const finish = (
    result: Pick<ImplementResult, 'outcome'> & Partial<ImplementResult>
  ): ImplementResult => ({
    runId: null,
    reasons: [],
    escalations: [],
    branch: target?.branch ?? null,
    baseSha: target?.baseSha ?? null,
    tipSha: target?.tipSha ?? null,
    unsandboxed: selection?.unsandboxed ?? false,
    ...result,
    warnings: [...new Set([...warnings, ...(result.warnings ?? [])])]
  })

  const resolved = await resolveTarget(env, git, loadImplementationRecords(taskDir))
  if (!resolved.ok) return finish({ outcome: 'paused', reasons: [toReason(resolved)] })
  target = resolved.target
  if (target.tipSha) {
    const recovery = await recoverLandings({
      git, taskDir, tasksDir, target, slug, graph: approved.graph, signal
    })
    warnings.push(...recovery.warnings)
  }

  const records = loadImplementationRecords(taskDir)
  const gitFacts = await collectGitFacts({ git, target, records, tasksDir })
  const state = evaluateImplementationState({
    ...approved,
    records,
    gitFacts,
    config: implementation,
    leases: [],
    // Asked for the other environment, a finished task has to pass its final gate there.
    ...(sandboxOverride ? { unsandboxed: sandboxOverride === 'local' } : {})
  })
  if (state.openEscalations.length > 0) {
    const open = new Set(state.openEscalations.map((e) => e.id))
    return finish({
      outcome: 'escalated',
      escalations: records.escalation.filter((e) => open.has(e.id))
    })
  }
  if (cleanup) {
    requireCleanupPossible(slug, state, {
      configured: implementation.sandbox.backend,
      sandbox: sandboxOverride
    })
  } else if (state.readyToMerge && wave === undefined && subtaskId === undefined) {
    return finish({ outcome: 'ready-to-merge' })
  }
  const subtasks = cleanup
    ? []
    : selectSubtasks(approved.graph.subtasks, state, { wave, subtaskId })

  const requested = sandboxOverride ?? implementation.sandbox.backend
  const registries = createRegistries(env, requested, (err) => {
    warnings.push(`A sandbox could not be removed: ${err instanceof Error ? err.message : String(err)}`)
  })
  const startTipSha = target.tipSha ?? target.baseSha
  const preflight = await runPreflight({
    git,
    config,
    graph: approved.graph,
    subtasks,
    reachableWaves: cleanup
      ? [Math.max(...approved.graph.subtasks.map((t) => t.wave))]
      : findReachableWaves(approved.graph, state, { wave, subtaskId }),
    ...(cleanup ? { cleanup: true } : {}),
    landed: { subtaskIds: state.landedSubtaskIds, records },
    sandbox: env.sandbox,
    sandboxOverride,
    builderOverride: options.builder,
    detect: {
      build: () => registries.build(detectionOnly).detectAll(),
      review: () => registries.review(detectionOnly).detectAll()
    },
    tipSha: startTipSha
  })
  if (!preflight.ok) return finish({ outcome: 'paused', reasons: [toReason(preflight)] })
  selection = preflight.selection
  warnings.push(...preflight.warnings)
  const missing = findMissingLocalConsent(env, selection, lastSandboxBackend(records))
  if (missing) {
    return finish({
      outcome: 'paused',
      reasons: [{ reason: 'local-consent', message: missing.text, evidencePaths: [] }]
    })
  }
  const discovery = await discover(env, git, await git.treeOf(startTipSha))
  if (signal.aborted) return finish({ outcome: 'cancelled' })

  const { record: run } = await writeImplementationRecord(taskDir, 'run', {
    mode: target.mode,
    baseSha: target.baseSha,
    startTipSha,
    branch: target.branch,
    backend: selection.driverId,
    imageDigest: selection.readiness.imageDigest ?? null,
    graphSha256: approved.graphSha256,
    masterSha256: approved.masterSha256,
    configHash: approved.configHash,
    selection: {
      ...(wave === undefined ? {} : { wave }),
      ...(subtaskId === undefined ? {} : { subtaskId }),
      ...(options.builder === undefined ? {} : { builder: options.builder }),
      ...(cleanup ? { cleanup: true } : {})
    },
    ...(selection.unsandboxed ? { unsandboxed: true as const } : {})
  })
  const ensured = await ensureIntegrationBranch(git, target)
  if (!ensured.ok) {
    const reasons = [toReason(ensured)]
    await writeImplementationRecord(taskDir, 'run-end', {
      runId: run.id, outcome: 'paused', reasons, tipSha: null
    })
    return finish({ outcome: 'paused', runId: run.id, reasons })
  }

  const ctx: RunContext = {
    slug,
    runId: run.id,
    ...approved,
    baseSha: target.baseSha,
    branch: target.branch,
    unsandboxed: selection.unsandboxed,
    signal
  }
  const emitProgress = (reason: string): void =>
    env.onEvent?.({ type: 'implementation-updated', taskSlug: slug, reason })
  const onEvent = (event: SmartFlowsLiveEvent): void => {
    env.onEvent?.(event)
    if (event.type === 'agent-run-finished') emitProgress('agent-run-finished')
  }

  const openSession = createOpener(env, selection, () => run.id)
  const setupFor = (scopeId: string) =>
    createSetup({ env, git, target: target!, selection: selection!, openSession, scopeId })
  const activity = new ActivityReporter(taskDir, host.leaseRunId)
  const agents = {
    git, taskDir, config, openSession, onEvent, activity, lockDir: env.lockDir, workRootDir: env.workRootDir
  }
  const checksWith = (setup: DependencySetup) =>
    createCheckRunner({
      taskDir,
      git,
      sandbox: implementation.sandbox,
      openSession,
      provisionDependencies: setup.provision,
      workRootDir: env.workRootDir,
      activity
    })
  const { trackedHooksDir } = discovery
  const reviewer = createReviewInvoker({
    ...agents, trackedHooksDir, createRegistry: registries.review
  })
  const lander = createLandingQueue(
    createLander({
      git, taskDir, tasksDir, target, keyFiles: implementation.setup.cacheKeyFiles, activity
    })
  )
  const runnerFor = (item: WorkItem) => {
    const setup = setupFor(item.scopeId)
    return createSubtaskRunner({
      git,
      taskDir,
      config,
      target: target!,
      trackedHooksDir,
      builder: createBuilderInvoker({
        ...agents,
        createRegistry: registries.build,
        provisionDependencies: setup.provision
      }),
      setup,
      hooks: createHookRunner({
        git,
        discovery,
        sandbox: implementation.sandbox,
        openSession,
        provisionDependencies: setup.provision,
        workRootDir: env.workRootDir,
        stateDir: prePushStateDir(env, git)
      }),
      checks: checksWith(setup),
      reviewer,
      lander,
      activity
    })
  }

  emitProgress('started')
  const schedule = () => runSchedule({
    activity,
    git,
    taskDir,
    config,
    target,
    ctx,
    selection: { wave, subtaskId },
    cleanup,
    checks: checksWith(setupFor('integration')),
    reviewer,
    runnerFor,
    fresh,
    note,
    builderOverride: options.builder,
    leaseRunId: host.leaseRunId,
    onMilestone: async (event) => {
      // Before the handler, which may commit the task directory.
      const running = event.kind === 'wave-complete' ? [{ command: 'implement' as const }] : []
      await writeSummary(env, running)
      await host.onMilestone?.(event)
    },
    onProgress: () => emitProgress('progress')
  })
  let result: ScheduleResult
  try {
    result = await withKeepAwake(schedule, {
      ...env.keepAwake,
      onWarning: (message) => warnings.push(message)
    })
  } finally {
    activity.close()
  }
  await writeSummary(env, [])
  return finish({ ...result, runId: run.id })
}

// ── check ──────────────────────────────────────────────────────────────

export interface CheckResult {
  passed: boolean
  scopeId: string
  /** Which files were checked. */
  source: 'integration-tip' | 'checkpoint'
  treeSha: string
  commands: string[]
  /** Relative to `data/04-implementation/`. Null when the sandbox was unavailable. */
  recordPath: string | null
  /** Why it did not pass. */
  message: string | null
  /** The checks did not run, because a human has to act first. */
  pause?: StopReason
}

/** The sandbox that the last run used, if it used one. */
export const lastSandboxBackend = (records: Pick<ImplementationRecords, 'run'>): string | undefined => {
  const run = records.run.at(-1)
  return run && !run.unsandboxed ? run.backend : undefined
}

/** Runs the deterministic checks. Uses no AI, repairs nothing and lands nothing. */
export async function checkTask(
  env: ImplementationEnv,
  options: Omit<CheckOptions, 'slug'>,
  signal: AbortSignal
): Promise<CheckResult> {
  const { slug, taskDir, config } = env
  const { wave, subtaskId } = options
  if (wave !== undefined && subtaskId !== undefined) {
    throw new ImplementRefusedError('Check either a subtask or a wave, not both.')
  }
  const sandboxOverride = parseBackend(options.sandbox)
  const approved = requireApprovedGraph(taskDir, config)
  const { subtasks } = approved.graph
  const node = subtasks.find((t) => t.id === subtaskId)
  if (subtaskId !== undefined && !node) throw new ImplementRefusedError(`Unknown subtask '${subtaskId}'.`)
  if (wave !== undefined && !subtasks.some((t) => t.wave === wave)) {
    throw new ImplementRefusedError(`There is no wave ${wave}.`)
  }

  const git = await HardenedGit.open(env.repoRoot)
  const records = loadImplementationRecords(taskDir)
  const resolved = await resolveTarget(env, git, records)
  if (!resolved.ok) throw new ImplementRefusedError(resolved.message)
  const { target } = resolved
  if (records.run.length === 0) {
    throw new ImplementRefusedError(`Nothing was built yet. Run: smartflows implement ${slug}`)
  }
  const gitFacts = await collectGitFacts({ git, target, records, tasksDir: config.tasksDir })
  const state = evaluateImplementationState({
    ...approved, records, gitFacts, config: config.implementation, leases: []
  })
  const scopeId = subtaskId ?? `W${wave ?? state.currentWave ?? state.waves.at(-1)!.wave}`
  const checked = await resolveCheckTarget({
    git, scopeId, landed: !node || state.landedSubtaskIds.includes(node.id), records, gitFacts
  })
  if (!checked.ok) throw new ImplementRefusedError(checked.message)

  const { checks, sandbox } = config.implementation
  // The last wave is checked as its gate checks it.
  const final = !node && scopeId === `W${Math.max(...subtasks.map((t) => t.wave))}`
  const commands = final
    ? requiredCheckCommands(config.implementation, true)
    : combineCheckCommands(checks, node?.verifyCommands ?? [])
  const { build, source, treeSha, codeTreeSha } = checked
  const done = (
    rest: Pick<CheckResult, 'passed' | 'recordPath' | 'message' | 'pause'>
  ): CheckResult => ({
    scopeId, source, treeSha, commands, ...rest
  })
  const { trackedHooksDir } = await discover(env, git, treeSha)
  const audit =
    node && build
      ? await auditTree({
          git,
          taskDir,
          item: { scopeId, ownedPaths: node.ownedPaths },
          config,
          trackedHooksDir,
          baseTreeSha: build.baseTreeSha,
          treeSha
        })
      : null

  const selection = await env.sandbox.select({ config: sandbox, override: sandboxOverride })
  if (!selection.ok) {
    const message = `${selection.detail} ${selection.remediation}`
    return done({ passed: false, recordPath: null, message })
  }
  const missing = findMissingLocalConsent(env, selection, lastSandboxBackend(records))
  if (missing) {
    const pause: StopReason = { reason: 'local-consent', message: missing.text, evidencePaths: [] }
    return done({ passed: false, recordPath: null, message: missing.text, pause })
  }
  const openSession = createOpener(env, selection, () => 'check')
  const setup = createSetup({ env, git, target, selection, openSession, scopeId })
  const outcome = await createCheckRunner({
    taskDir,
    git,
    sandbox,
    openSession,
    provisionDependencies: setup.provision,
    workRootDir: env.workRootDir
  }).run({
    ctx: {
      slug,
      runId: 'check',
      ...approved,
      baseSha: target.baseSha,
      branch: target.branch,
      unsandboxed: selection.unsandboxed,
      signal
    },
    scopeId,
    kind: 'manual',
    ...(build ? { buildId: build.id } : {}),
    treeSha,
    codeTreeSha,
    commands,
    audit,
    ...(final && config.implementation.finalChecks.length > 0
      ? { configHash: computeFinalGateConfigHash(config.implementation), final: true }
      : {}),
    signal
  })
  await writeSummary(env, [])
  if (!outcome.ok) {
    return done({ passed: false, recordPath: outcome.evidencePaths[0] ?? null, message: outcome.message })
  }
  const blocked = audit && !audit.ok ? (audit.repairMessage ?? `The audit failed: ${audit.reason}`) : null
  return done({ passed: !blocked, recordPath: outcome.recordPath, message: blocked })
}

// ── Human decisions ────────────────────────────────────────────────────

/** Accepts that a subtask changes protected files. Without `paths`, all that are waiting. */
export async function acknowledgeProtectedPaths(
  env: StateEnv,
  input: { subtaskId: string; paths?: string[]; by: string }
): Promise<DecisionRecord> {
  const current = await readImplementationState(env, loadManifest(env.taskDir), [])
  // `W<N>` stands for the fixes and the clean-up of a wave.
  const wave = current?.state.waves.find((w) => `W${w.wave}` === input.subtaskId)
  const scope =
    current?.state.subtasks.find((t) => t.subtaskId === input.subtaskId) ??
    (wave && { unacknowledgedProtectedPaths: wave.unacknowledgedProtectedPaths ?? [] })
  if (!scope) throw new ImplementRefusedError(`Unknown subtask '${input.subtaskId}'.`)
  const waiting = scope.unacknowledgedProtectedPaths
  const paths = input.paths ?? waiting
  if (waiting.length === 0) {
    throw new ImplementRefusedError(`${input.subtaskId} has no protected paths waiting for you.`)
  }
  const unknown = paths.filter((p) => !waiting.includes(p))
  if (paths.length === 0 || unknown.length > 0) {
    throw new ImplementRefusedError(
      `Only these paths of ${input.subtaskId} are waiting: ${waiting.join(', ')}${unknown.length > 0 ? `. Not among them: ${unknown.join(', ')}` : ''}`
    )
  }
  const { record } = await writeImplementationRecord(env.taskDir, 'decision', {
    kind: 'ack-protected-paths', by: input.by, subtaskId: input.subtaskId, paths: [...new Set(paths)]
  })
  return record
}

/** Accepts that the checks already failed before any subtask ran. */
export async function acknowledgeBaseline(
  env: Pick<StateEnv, 'taskDir'>,
  by: string
): Promise<DecisionRecord> {
  const red = findRedBaseline(loadImplementationRecords(env.taskDir))
  if (!red) throw new ImplementRefusedError('There is no failed baseline check to acknowledge.')
  const { record } = await writeImplementationRecord(env.taskDir, 'decision', {
    kind: 'ack-baseline', by, ...red
  })
  return record
}

// ── Reads ──────────────────────────────────────────────────────────────

export interface ImplementationRecordSummary {
  kind: ImplementationRecordKind
  id: string
  scopeId?: string
  /** Relative to `data/04-implementation/`. */
  path: string
  summary: string
}

export interface ImplementationDetail {
  /** Null until implementation records exist. */
  state: ImplementationState | null
  /** Oldest first, limited to the newest 200. */
  records: ImplementationRecordSummary[]
  /** Newest answer to each finding. */
  findingsLedgerEntries: Array<CodeFindingsLedgerEntry & { scopeId: string }>
  /** Blocking review findings that nobody has answered yet. */
  openFindings: Array<ReturnType<typeof listOpenCodeFindings>[number] & { scopeId: string }>
  /** Findings that point at a file or line the reviewed code does not have. */
  unresolvedAnchorFindingIds: string[]
  openEscalations: ImplementationEscalationWire[]
}

const verdict = (ok: boolean): string => (ok ? 'passed' : 'failed')
const SUMMARIES: { [K in ImplementationRecordKind]: (r: ImplementationRecordOf<K>) => string } = {
  run: (r) => `${r.backend} run on ${r.branch}`,
  'run-end': (r) => [r.outcome, ...r.reasons.map((x) => x.message)].join(': '),
  build: (r) => `${r.cause} by ${r.agentId}: ${r.report?.summary ?? r.errorMessage ?? r.status}`,
  check: (r) =>
    `${r.kind} ${verdict(r.passed)}, ${r.results.filter((x) => x.status === 'passed').length} of ${r.results.length} commands`,
  review: (r) => `${r.passId} by ${r.reviewerAgentId}, ${r.approved ? 'approved' : 'changes requested'}: ${r.summary}`,
  'findings-ledger': (r) => `${r.entries.length} answered finding(s) for ${r.buildId}`,
  landing: (r) => `${r.buildId} landed as ${r.commitSha.slice(0, 12)}${r.rebased ? ' after a rebase' : ''}`,
  gate: (r) => `${r.final ? 'final gate' : 'wave gate'} ${verdict(r.passed)} at ${r.tipSha.slice(0, 12)}`,
  escalation: (r) => r.evidence,
  decision: (r) => (r.kind === 'dismiss-escalation' ? `${r.kind} ${r.escalationId}: ${r.rationale}` : r.kind)
}

function summarize<K extends ImplementationRecordKind>(
  kind: K,
  record: ImplementationRecordOf<K>
): ImplementationRecordSummary {
  const text = SUMMARIES[kind](record).replace(/\s+/g, ' ').trim()
  return {
    kind,
    id: record.id,
    ...('scopeId' in record ? { scopeId: record.scopeId } : {}),
    path: recordRelPath(kind, record),
    summary: text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS - 1)}…` : text
  }
}

export function describeRecords(
  current: { state: ImplementationState; records: ImplementationRecords } | undefined
): ImplementationDetail {
  if (!current || !hasRecords(current.records)) {
    return {
      state: null, records: [], findingsLedgerEntries: [], openFindings: [],
      unresolvedAnchorFindingIds: [], openEscalations: []
    }
  }
  const { state, records } = current
  const summaries = RECORD_KINDS.flatMap((kind) =>
    records[kind].map((r) => ({ at: r.createdAt, summary: summarize(kind, r as never) }))
  )
  summaries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const answers = new Map<string, CodeFindingsLedgerEntry & { scopeId: string }>()
  for (const { scopeId, entries } of records['findings-ledger']) {
    for (const entry of entries) {
      const key = `${scopeId}/${entry.sourceId}/${entry.findingId}`
      answers.delete(key)
      answers.set(key, { ...entry, scopeId })
    }
  }
  const findingsLedgerEntries = [...answers.values()].slice(-MAX_FINDINGS_LEDGER_ENTRIES)
  const openFindings = [...new Set(records.review.map((r) => r.scopeId))]
    .flatMap((scopeId) => listOpenCodeFindings(records, scopeId).map((f) => ({ ...f, scopeId })))
    .slice(-MAX_FINDINGS_LEDGER_ENTRIES)
  const shown = new Set([...findingsLedgerEntries.map((e) => e.findingId), ...openFindings.map((f) => f.id)])
  return {
    state,
    records: summaries.slice(-MAX_RECORD_SUMMARIES).map((s) => s.summary),
    findingsLedgerEntries,
    openFindings,
    unresolvedAnchorFindingIds: records.review
      .flatMap((r) => r.unresolvedAnchorFindingIds)
      .filter((id) => shown.has(id)),
    openEscalations: state.openEscalations
  }
}

export interface ImplementationDiff {
  subtaskId: string
  diff: string
  /** True when the diff was cut at the size cap. */
  truncated: boolean
}

/** What a subtask changed: its landed commit, or else its latest build. */
export async function readImplementationDiff(
  env: StateEnv,
  subtaskId: string,
  maxBytes = DEFAULT_DIFF_BYTES
): Promise<ImplementationDiff> {
  const current = await readImplementationState(env, loadManifest(env.taskDir), [])
  const subtask = current?.state.subtasks.find((t) => t.subtaskId === subtaskId)
  if (!current || !subtask) throw new ImplementRefusedError(`Unknown subtask '${subtaskId}'.`)
  const git = await HardenedGit.open(env.repoRoot)
  const landing = current.records.landing.findLast(
    (l) => l.scopeId === subtaskId && l.commitSha === subtask.landedCommitSha
  )
  const builds = current.records.build.filter((b) => b.scopeId === subtaskId)
  const build = builds.findLast((b) => b.status === 'completed') ?? builds.at(-1)
  const trees = landing
    ? [await git.treeOf(landing.parentSha), await git.treeOf(landing.commitSha)]
    : build && [build.baseTreeSha, build.treeSha]
  if (!trees) return { subtaskId, diff: '', truncated: false }
  const { text, truncated } = await git.patchText(trees[0]!, trees[1]!, maxBytes)
  return { subtaskId, diff: text, truncated }
}

// ── Planning after code has landed ─────────────────────────────────────

/**
 * Where planners have to read the code from once built work exists. The checkout does not
 * contain it, and in a GitHub worktree ordinary git commands could run it.
 */
export async function findPlanningSource(env: ImplementationEnv): Promise<SnapshotSource | undefined> {
  const records = loadImplementationRecords(env.taskDir)
  const run = records.run.at(-1)
  if (!run) return undefined
  const git = await HardenedGit.open(env.repoRoot)
  const ref = `refs/heads/${run.branch}`
  if (!(await hasLandedCode({ git, taskDir: env.taskDir, ref }))) return undefined
  const tip = await git.resolveCommit(ref)
  // The branch may be gone after the merge, and HEAD then has the code.
  if (!tip) return undefined
  const { trackedHooksDir } = await discover(env, git, await git.treeOf(run.baseSha))
  return {
    commit: tip,
    restoreFrom: run.baseSha,
    matches: (filePath) => isRestoredPath(filePath, trackedHooksDir)
  }
}

/** Subtask IDs an amended split must leave alone. Finishes interrupted landings first. */
export async function collectLandedSubtaskIds(env: ImplementationEnv): Promise<Set<string>> {
  const { taskDir, config, slug } = env
  const manifest = loadManifest(taskDir)
  const graph = readGraph(taskDir, manifest)
  const records = loadImplementationRecords(taskDir)
  if (!graph || records.run.length === 0) return new Set()
  const git = await HardenedGit.open(env.repoRoot)
  const resolved = await resolveTarget(env, git, records)
  if (!resolved.ok) throw new ImplementRefusedError(resolved.message)
  await recoverLandings({
    git, taskDir, tasksDir: config.tasksDir, target: resolved.target, slug, graph
  })
  const current = await readImplementationState(env, manifest, [])
  return new Set(current?.state.landedSubtaskIds)
}

// ── Artifact commits ───────────────────────────────────────────────────

export interface ArtifactGates {
  git: HardenedGit
  target: IntegrationTarget
  hooks: ImplementationHookRunner
}

/**
 * What GitHub sync needs to commit and push a task branch that holds built code. The
 * sandbox is only selected when a hook has to run, and a failure there rejects.
 */
export async function openArtifactGates(env: ImplementationEnv): Promise<GateOutcome<ArtifactGates>> {
  const { config, taskDir } = env
  const git = await HardenedGit.open(env.repoRoot)
  const records = loadImplementationRecords(taskDir)
  const resolved = await resolveTarget(env, git, records)
  if (!resolved.ok) return resolved
  const { target } = resolved
  const discovery = await discover(env, git, await git.treeOf(target.tipSha ?? target.baseSha))

  let prepared: Promise<{ openSession: PhaseSessionOpener; setup: DependencySetup }> | undefined
  const prepare = () =>
    (prepared ??= (async () => {
      const { sandbox } = config.implementation
      // Code that was built in a sandbox does not run here only because the setting changed.
      const built = sandbox.backend === 'local' ? lastSandboxBackend(records) : undefined
      const usable = requireSandbox(
        await env.sandbox.select({ config: sandbox, override: parseBackend(built) })
      )
      const missing = findMissingLocalConsent(env, usable)
      if (missing) throw new LocalConsentRequiredError(missing)
      const openSession = createOpener(env, usable, () => 'artifacts')
      const setup = createSetup({
        env, git, target, selection: usable, openSession, scopeId: 'artifacts'
      })
      return { openSession, setup }
    })())
  const hooks = createHookRunner({
    git,
    discovery,
    sandbox: config.implementation.sandbox,
    openSession: async (request, signal) => (await prepare()).openSession(request, signal),
    provisionDependencies: async (input) => (await prepare()).setup.provision(input),
    workRootDir: env.workRootDir,
    stateDir: prePushStateDir(env, git)
  })
  return { ok: true, git, target, hooks }
}
