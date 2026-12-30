import type { SubtaskNode } from '../../schemas/artifacts'
import type {
  EffectiveSmartFlowsConfig,
  ImplementationConfig,
  ReviewPassConfig
} from '../../schemas/config'
import type { CodeFinding, StopReason, WaveGateRecord } from '../../schemas/implementation'
import { coveredWaves, shouldReviewWave } from '../../schemas/waves'
import type { ActivitySink } from './activity'
import { combineCheckCommands, findReusableCheck, requiredCheckCommands } from './checks'
import {
  cleanupLandedAt,
  countsSinceCleanup,
  listOpenCodeFindings,
  nextPassToRun
} from './codeReview'
import type {
  CheckRunner,
  GateFailure,
  ImplementationState,
  LandingLockToken,
  ReviewInvoker,
  RunContext,
  WorkItem
} from './contracts'
import { collectGitFacts } from './gitFacts'
import type { HardenedGit } from './gitPlumbing'
import { computeFinalGateConfigHash } from './hashing'
import { withWaveBoundary, type IntegrationTarget } from './integrationBranch'
import {
  loadImplementationRecords,
  recordRelPath,
  writeImplementationRecord,
  type ImplementationRecords
} from './records'
import { applyAcceptedFinalBaseline } from './preflight'
import { collectLandedAuthors } from './reviewerAssignment'
import { evaluateChecks, evaluateImplementationState } from './state'
import {
  changedPathsBetween,
  repeatsFailure,
  type FailureMark,
  type SubtaskRunOutcome,
  type SubtaskRunRequest,
  type SubtaskRunner
} from './subtaskRunner'

export interface WaveGateOptions {
  git: HardenedGit
  taskDir: string
  config: EffectiveSmartFlowsConfig
  target: Pick<IntegrationTarget, 'ref' | 'branch' | 'baseSha'>
  ctx: RunContext
  checks: CheckRunner
  reviewer: ReviewInvoker
  /** Builds, checks and lands one fix. */
  runnerFor: (item: WorkItem) => SubtaskRunner
  builderOverride?: string
  /** Display only. */
  activity?: ActivitySink
  shouldStop: () => StopReason | null
  /**
   * Called once the gate has passed, while the landing lock is still held, so the branch
   * cannot move in between. Must not throw.
   */
  onPassed: (gate: WaveGateRecord, token: LandingLockToken) => Promise<void>
}

export type WaveGateOutcome =
  | { status: 'passed'; record: WaveGateRecord }
  | Exclude<SubtaskRunOutcome, { status: 'landed' }>

type RoundResult =
  | { status: 'passed'; record: WaveGateRecord }
  | { status: 'stop'; outcome: WaveGateOutcome }
  /** Another round is needed, because the branch moved. */
  | { status: 'again' }
  | { status: 'red'; failure: GateFailure; changedSinceTreeSha: string }
  | { status: 'rejected'; pass: ReviewPassConfig; failure: GateFailure; changedSinceTreeSha: string }

/** Reads records and git, and derives the state as the running command sees it. */
export async function evaluateRunState(
  opts: Pick<WaveGateOptions, 'git' | 'taskDir' | 'config' | 'target' | 'ctx'>
): Promise<{ state: ImplementationState; records: ImplementationRecords; gitFacts: Awaited<ReturnType<typeof collectGitFacts>> }> {
  const { ctx, config } = opts
  const records = loadImplementationRecords(opts.taskDir)
  const gitFacts = await collectGitFacts({ ...opts, records, tasksDir: config.tasksDir })
  const state = evaluateImplementationState({
    graph: ctx.graph,
    graphSha256: ctx.graphSha256,
    masterSha256: ctx.masterSha256,
    records,
    gitFacts,
    config: config.implementation,
    leases: [{ command: 'implement' }],
    unsandboxed: ctx.unsandboxed
  })
  return { state, records, gitFacts }
}

/** The subtasks of a wave and of the unreviewed waves directly before it. */
function coveredSubtasks(
  ctx: Pick<RunContext, 'graph'>,
  config: ImplementationConfig,
  wave: number
): SubtaskNode[] {
  const covered = new Set(coveredWaves(config, ctx.graph, wave))
  return ctx.graph.subtasks.filter((t) => covered.has(t.wave))
}

/**
 * The work of repairing a wave: every owned path of the covered subtasks, and all their checks.
 * A clean-up, and every later fix of its wave, owns the paths of all subtasks.
 */
export function createFixItem(
  ctx: Pick<RunContext, 'graph'>,
  config: ImplementationConfig,
  wave: number,
  cleanup = false
): WorkItem {
  const subtasks = coveredSubtasks(ctx, config, wave)
  return {
    scopeId: `W${wave}`,
    kind: 'integration-fix',
    wave,
    title: `integration of wave ${wave}`,
    specMarkdown: subtasks.map((t) => `# ${t.id}: ${t.title}\n\n${t.specMarkdown}`).join('\n\n'),
    ownedPaths: [
      ...new Set((cleanup ? ctx.graph.subtasks : subtasks).flatMap((t) => t.ownedPaths))
    ],
    verifyCommands: combineCheckCommands(...subtasks.map((t) => t.verifyCommands)),
    subtaskSpecSha256: null,
    node: null
  }
}

/**
 * Checks and reviews the combined result of a wave, with fixes in between, until it passes
 * or needs a human. A round holds the landing lock. A fix needs that lock to land, so it
 * always runs between two rounds.
 */
export async function runWaveGate(opts: WaveGateOptions, wave: number): Promise<WaveGateOutcome> {
  const { ctx, config, taskDir } = opts
  const { autoRepairRounds } = config.implementation.builder
  const cleaned = cleanupLandedAt(loadImplementationRecords(taskDir), `W${wave}`) !== null
  const item = createFixItem(ctx, config.implementation, wave, cleaned)
  const repairs = { used: 0 }
  const roundsUsed = new Map<string, number>()
  /** The red checks that the last landed fix was meant to repair. */
  let lastRed: FailureMark | null = null

  const pause = (failure: GateFailure, hint: string): WaveGateOutcome => ({
    status: 'paused',
    reason: {
      reason: failure.reason,
      scopeId: item.scopeId,
      message: `${failure.message}\n\n${hint}`,
      evidencePaths: failure.evidencePaths
    }
  })

  for (;;) {
    let round: RoundResult
    try {
      round = await withWaveBoundary<RoundResult>(
        { taskDir, slug: ctx.slug, signal: ctx.signal },
        () => runRound(opts, wave),
        async (result, token) => {
          if (result.status === 'passed') await opts.onPassed(result.record, token)
        }
      )
    } finally {
      opts.activity?.clear(item.scopeId)
    }
    if (round.status === 'passed') return round
    if (round.status === 'stop') return round.outcome
    if (round.status === 'again') continue

    let fix: NonNullable<SubtaskRunRequest['fix']>
    if (round.status === 'red') {
      const { fingerprints, fingerprint } = round.failure
      const red: FailureMark = { commands: fingerprints, fingerprint }
      if (lastRed && repeatsFailure(lastRed, red)) {
        return pause(round.failure, 'The last repair ended with the same failure, so repairs stopped.')
      }
      lastRed = red
      if (repairs.used >= autoRepairRounds) {
        return pause(round.failure, `All ${autoRepairRounds} repair round(s) of the wave are used.`)
      }
      repairs.used += 1
      fix = {
        feedback: round.failure.repairMessage ?? round.failure.message,
        openFindings: [],
        ...(fingerprints ? { fingerprints } : {}),
        changedSinceTreeSha: round.changedSinceTreeSha
      }
    } else {
      lastRed = null
      const { pass } = round
      const used = roundsUsed.get(pass.id) ?? 0
      if (used >= pass.defaultReviseRounds) {
        return pause(
          round.failure,
          `All ${pass.defaultReviseRounds} revision round(s) of pass '${pass.id}' are used.`
        )
      }
      roundsUsed.set(pass.id, used + 1)
      const openFindings: CodeFinding[] = listOpenCodeFindings(
        loadImplementationRecords(taskDir),
        item.scopeId
      )
      fix = {
        feedback: round.failure.repairMessage ?? round.failure.message,
        openFindings,
        passId: pass.id,
        changedSinceTreeSha: round.changedSinceTreeSha
      }
    }
    const outcome = await opts.runnerFor(item).run({
      ctx,
      item,
      // The next round reviews the landed result.
      passes: [],
      fix,
      repairs,
      builderOverride: opts.builderOverride,
      shouldStop: opts.shouldStop
    })
    if (outcome.status !== 'landed') return outcome
  }
}

async function runRound(opts: WaveGateOptions, wave: number): Promise<RoundResult> {
  const { git, ctx, config, taskDir, shouldStop } = opts
  const scopeId = `W${wave}`
  const { implementation } = config

  const stopped = (): RoundResult | null => {
    if (ctx.signal.aborted) return { status: 'stop', outcome: { status: 'cancelled' } }
    const reason = shouldStop()
    return reason && { status: 'stop', outcome: { status: 'paused', reason } }
  }
  const failed = (failure: GateFailure): RoundResult => {
    if (ctx.signal.aborted) return { status: 'stop', outcome: { status: 'cancelled' } }
    const { reason, message, evidencePaths } = failure
    return {
      status: 'stop',
      outcome: { status: 'paused', reason: { reason, scopeId, message, evidencePaths } }
    }
  }

  let current = await evaluateRunState(opts)
  const { tipSha, tipTreeSha: treeSha, tipCodeTreeSha: codeTreeSha } = current.gitFacts
  if (!tipSha || !treeSha || !codeTreeSha) {
    return failed({
      ok: false,
      reason: 'branch-diverged',
      message: `Branch '${opts.target.branch}' was deleted.`,
      evidencePaths: [],
      repairable: false
    })
  }
  const waves = [...new Set(ctx.graph.subtasks.map((t) => t.wave))]
  const final = wave === Math.max(...waves)
  const cleaned = cleanupLandedAt(current.records, scopeId) !== null
  // The last wave, and so every clean-up, is always reviewed.
  const passes = shouldReviewWave(implementation, ctx.graph, wave)
    ? implementation.integrationReviewPasses
    : []
  const waveState = () => current.state.waves.find((w) => w.wave === wave)!

  // ── Checks ───────────────────────────────────────────────────────────

  const covered = coveredSubtasks(ctx, implementation, wave)
  const waveStartTreeSha = await git.treeOf(await findWaveStart(opts, tipSha, covered))
  // With `finalChecks`, the last wave answers for everything the build changed.
  const changedSinceTreeSha =
    final && implementation.finalChecks.length > 0
      ? await git.treeOf(opts.target.baseSha)
      : waveStartTreeSha
  const configHash = final ? computeFinalGateConfigHash(implementation) : ctx.configHash

  if (waveState().checks !== 'passed') {
    const stop = stopped()
    if (stop) return stop
    let reuse = findReusableCheck({
      records: current.records,
      config: implementation,
      graph: ctx.graph,
      wave,
      ctx,
      codeTreeSha,
      imageDigest: current.records.run.find((r) => r.id === ctx.runId)?.imageDigest ?? null
    })
    if (waveState().checks === 'failed') {
      // What the wave itself saw failing on this code is not replaced by an older pass.
      const red = current.records.check.findLast(
        (c) => c.scopeId === scopeId && c.codeTreeSha === codeTreeSha
      )
      const failedHere = new Set(
        red?.results.filter((r) => r.status !== 'passed').map((r) => r.command)
      )
      reuse = reuse.map((source) => ({
        ...source,
        results: source.results.filter((r) => !failedHere.has(r.command))
      }))
    }
    const outcome = await opts.checks.run({
      ctx,
      scopeId,
      kind: 'wave',
      treeSha,
      codeTreeSha,
      commands: requiredCheckCommands(implementation, final),
      configHash,
      ...(final ? { final: true } : {}),
      reuse,
      changedPaths: await changedPathsBetween(git, changedSinceTreeSha, treeSha),
      signal: ctx.signal
    })
    if (!outcome.ok) {
      const failure = final
        ? applyAcceptedFinalBaseline({
            failure: outcome,
            records: loadImplementationRecords(taskDir),
            config,
            ctx
          })
        : outcome
      if (ctx.signal.aborted || !failure.repairable) return failed(failure)
      return { status: 'red', failure, changedSinceTreeSha }
    }
  }

  // ── Reviews ──────────────────────────────────────────────────────────

  const authors = collectAuthors(current.records, ctx, implementation, wave)
  const baseTreeSha = waveStartTreeSha
  const lastFix = current.records.landing.findLast((l) => l.scopeId === scopeId)
  let previous: string | null = null
  for (;;) {
    current = await evaluateRunState(opts)
    if (current.gitFacts.tipSha !== tipSha) return { status: 'again' }
    const pass = nextPassToRun(passes, waveState().passes)
    if (!pass) break
    const stop = stopped()
    if (stop) return stop
    const reviews = current.records.review.filter(
      (r) => r.scopeId === scopeId && r.kind === 'integration' && countsSinceCleanup(current.records, r)
    )
    if (pass.id === previous) {
      return failed({
        ok: false,
        reason: 'review-blocked',
        message: `Pass '${pass.id}' answered, but its records do not add up to an approval. One of them may be damaged.`,
        evidencePaths: [],
        repairable: false
      })
    }
    previous = pass.id

    // Left over from an earlier run. Asking about the same tree again would not help.
    const onThisTree = reviews.filter(
      (r) =>
        r.passId === pass.id &&
        r.codeTreeSha === codeTreeSha &&
        // A fix may answer findings without changing code. Then the pass has to run again.
        (!lastFix || Date.parse(r.createdAt) >= Date.parse(lastFix.createdAt))
    )
    const rejected = [...new Map(onThisTree.map((r) => [r.reviewerAgentId, r])).values()].filter(
      (r) => !r.approved
    )
    if (rejected.length > 0) {
      return {
        status: 'rejected',
        pass,
        changedSinceTreeSha,
        failure: {
          ok: false,
          reason: 'review-blocked',
          message: `Pass '${pass.id}' of wave ${wave} was not approved.`,
          evidencePaths: rejected.map((r) => recordRelPath('review', r)),
          repairable: true,
          repairMessage: rejected.map((r) => `Review ${r.id}: ${r.summary}`).join('\n\n')
        }
      }
    }

    const first = reviews.findLast((r) => r.passId === passes[0]!.id && r.approved)
    const outcome = await opts.reviewer.review({
      ctx,
      item: createFixItem(ctx, implementation, wave, cleaned),
      kind: 'integration',
      pass,
      authorAgentIds: authors,
      ...(lastFix && lastFix.codeTreeSha === codeTreeSha ? { buildId: lastFix.buildId } : {}),
      baseTreeSha,
      treeSha,
      codeTreeSha,
      ...(pass !== passes[0] && first ? { firstPassTreeSha: first.treeSha } : {}),
      signal: ctx.signal
    })
    if (outcome.ok) continue
    if (ctx.signal.aborted || outcome.reason !== 'review-blocked') return failed(outcome)
    return { status: 'rejected', pass, failure: outcome, changedSinceTreeSha }
  }

  // ── Record ───────────────────────────────────────────────────────────

  const { records } = current
  const check = evaluateChecks(records, scopeId, {
    ...ctx,
    configHash,
    codeTreeSha,
    requiredCommands: requiredCheckCommands(implementation, final)
  }).record
  const { record } = await writeImplementationRecord(taskDir, 'gate', {
    scopeId,
    wave,
    runId: ctx.runId,
    tipSha,
    treeSha,
    codeTreeSha,
    graphSha256: ctx.graphSha256,
    configHash,
    subtaskIds: ctx.graph.subtasks.filter((t) => t.wave === wave).map((t) => t.id),
    checkId: check?.id ?? null,
    reviewIds: records.review
      .filter(
        (r) =>
          r.scopeId === scopeId &&
          r.kind === 'integration' &&
          r.approved &&
          countsSinceCleanup(records, r)
      )
      .map((r) => r.id),
    approvedPassIds: passes.map((p) => p.id),
    final,
    passed: true,
    ...(ctx.unsandboxed ? { unsandboxed: true as const } : {})
  })
  return { status: 'passed', record }
}

/** Agents that wrote the landed code of the covered waves, most recent first. */
function collectAuthors(
  records: ImplementationRecords,
  ctx: RunContext,
  config: ImplementationConfig,
  wave: number
): string[] {
  const scopes = [
    ...coveredWaves(config, ctx.graph, wave).map((w) => `W${w}`),
    ...coveredSubtasks(ctx, config, wave).map((t) => t.id)
  ]
  const authors = collectLandedAuthors(records, scopes)
  if (authors.length > 0) return authors
  // Nobody changed a file. A review still has to leave out the agents that said so.
  const landed = new Set(records.landing.map((l) => `${l.scopeId}/${l.buildId}`))
  const builds = records.build.filter(
    (b) => scopes.includes(b.scopeId) && landed.has(`${b.scopeId}/${b.id}`)
  )
  return [...new Set(builds.reverse().map((b) => b.agentId))]
}

/** The commit below the first landing of these subtasks. */
async function findWaveStart(
  opts: Pick<WaveGateOptions, 'git' | 'target'>,
  tipSha: string,
  subtasks: SubtaskNode[]
): Promise<string> {
  const ids = new Set(subtasks.map((t) => t.id))
  const commits = await opts.git.listTrailerCommits(opts.target.baseSha, tipSha)
  return commits.find((c) => ids.has(c.scopeId))?.parentSha ?? opts.target.baseSha
}
