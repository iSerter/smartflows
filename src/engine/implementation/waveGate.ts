import type { EffectiveSmartFlowsConfig, ReviewPassConfig } from '../../schemas/config'
import type { CodeFinding, StopReason, WaveGateRecord } from '../../schemas/implementation'
import { combineCheckCommands } from './checks'
import { listOpenCodeFindings, nextPassToRun } from './codeReview'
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
import { withWaveBoundary, type IntegrationTarget } from './integrationBranch'
import {
  loadImplementationRecords,
  recordRelPath,
  writeImplementationRecord,
  type ImplementationRecords
} from './records'
import { evaluateChecks, evaluateImplementationState } from './state'
import type { SubtaskRunOutcome, SubtaskRunRequest, SubtaskRunner } from './subtaskRunner'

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
  | { status: 'red'; failure: GateFailure }
  | { status: 'rejected'; pass: ReviewPassConfig; failure: GateFailure }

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

/** The work of repairing a wave: every owned path of its subtasks, and all their checks. */
export function createFixItem(ctx: Pick<RunContext, 'graph'>, wave: number): WorkItem {
  const subtasks = ctx.graph.subtasks.filter((t) => t.wave === wave)
  return {
    scopeId: `W${wave}`,
    kind: 'integration-fix',
    wave,
    title: `integration of wave ${wave}`,
    specMarkdown: subtasks.map((t) => `# ${t.id}: ${t.title}\n\n${t.specMarkdown}`).join('\n\n'),
    ownedPaths: [...new Set(subtasks.flatMap((t) => t.ownedPaths))],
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
  const item = createFixItem(ctx, wave)
  const repairs = { used: 0 }
  const roundsUsed = new Map<string, number>()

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
    const round = await withWaveBoundary<RoundResult>(
      { taskDir, slug: ctx.slug, signal: ctx.signal },
      () => runRound(opts, wave),
      async (result, token) => {
        if (result.status === 'passed') await opts.onPassed(result.record, token)
      }
    )
    if (round.status === 'passed') return round
    if (round.status === 'stop') return round.outcome
    if (round.status === 'again') continue

    let fix: NonNullable<SubtaskRunRequest['fix']>
    if (round.status === 'red') {
      if (repairs.used >= autoRepairRounds) {
        return pause(round.failure, `All ${autoRepairRounds} repair round(s) of the wave are used.`)
      }
      repairs.used += 1
      fix = { feedback: round.failure.repairMessage ?? round.failure.message, openFindings: [] }
    } else {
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
        passId: pass.id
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
  const passes =
    final || implementation.integration.reviewWaves === 'every'
      ? implementation.integrationReviewPasses
      : []
  const waveState = () => current.state.waves.find((w) => w.wave === wave)!

  // ── Checks ───────────────────────────────────────────────────────────

  if (waveState().checks !== 'passed') {
    const stop = stopped()
    if (stop) return stop
    const outcome = await opts.checks.run({
      ctx,
      scopeId,
      kind: 'wave',
      treeSha,
      codeTreeSha,
      commands: implementation.checks,
      signal: ctx.signal
    })
    if (!outcome.ok) {
      if (ctx.signal.aborted || !outcome.repairable) return failed(outcome)
      return { status: 'red', failure: outcome }
    }
  }

  // ── Reviews ──────────────────────────────────────────────────────────

  const authors = collectAuthors(current.records, ctx, wave)
  const baseTreeSha = await git.treeOf(
    implementation.integration.reviewWaves === 'final'
      ? // Earlier waves were never reviewed together, so this review has to cover them too.
        opts.target.baseSha
      : await findWaveStart(opts, tipSha, wave)
  )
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
      (r) => r.scopeId === scopeId && r.kind === 'integration'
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
      item: createFixItem(ctx, wave),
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
    return { status: 'rejected', pass, failure: outcome }
  }

  // ── Record ───────────────────────────────────────────────────────────

  const { records } = current
  const check = evaluateChecks(records, scopeId, { ...ctx, codeTreeSha }).record
  const { record } = await writeImplementationRecord(taskDir, 'gate', {
    scopeId,
    wave,
    runId: ctx.runId,
    tipSha,
    treeSha,
    codeTreeSha,
    graphSha256: ctx.graphSha256,
    configHash: ctx.configHash,
    subtaskIds: ctx.graph.subtasks.filter((t) => t.wave === wave).map((t) => t.id),
    checkId: check?.id ?? null,
    reviewIds: records.review
      .filter((r) => r.scopeId === scopeId && r.kind === 'integration' && r.approved)
      .map((r) => r.id),
    approvedPassIds: passes.map((p) => p.id),
    final,
    passed: true,
    ...(ctx.unsandboxed ? { unsandboxed: true as const } : {})
  })
  return { status: 'passed', record }
}

/** Agents that wrote the landed code of a wave, most recent first. */
function collectAuthors(records: ImplementationRecords, ctx: RunContext, wave: number): string[] {
  const scopes = new Set([
    `W${wave}`,
    ...ctx.graph.subtasks.filter((t) => t.wave === wave).map((t) => t.id)
  ])
  const landed = new Map(
    records.landing.filter((l) => scopes.has(l.scopeId)).map((l) => [`${l.scopeId}/${l.buildId}`, l])
  )
  return [
    ...new Set(
      records.build
        .filter((b) => landed.has(`${b.scopeId}/${b.id}`))
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((b) => b.agentId)
    )
  ]
}

/** The commit below the first landing of a wave. */
async function findWaveStart(
  opts: Pick<WaveGateOptions, 'git' | 'target' | 'ctx'>,
  tipSha: string,
  wave: number
): Promise<string> {
  const ids = new Set(opts.ctx.graph.subtasks.filter((t) => t.wave === wave).map((t) => t.id))
  const commits = await opts.git.listTrailerCommits(opts.target.baseSha, tipSha)
  return commits.find((c) => ids.has(c.scopeId))?.parentSha ?? opts.target.baseSha
}
