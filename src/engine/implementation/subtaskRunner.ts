import { SandboxUnavailableError } from '../../sandbox/drivers/unavailable'
import type { EffectiveSmartFlowsConfig, ReviewPassConfig } from '../../schemas/config'
import type {
  BuildCause,
  BuildRecord,
  BuilderEscalation,
  CodeFinding,
  DiffAuditResult,
  EscalationRecord,
  LandingRecord,
  StopReason
} from '../../schemas/implementation'
import { sha256Text } from '../utils'
import type { ActivitySink } from './activity'
import { auditTree, hasCheckpoint, writeBuildWithCheckpoint } from './candidates'
import { combineCheckCommands } from './checks'
import { listOpenCodeFindings, nextPassToRun, verifyCodeFindingsLedger } from './codeReview'
import type {
  BuilderInvoker,
  CheckRunner,
  GateFailure,
  GateOutcome,
  HookRunner,
  Lander,
  LandingGates,
  ReviewInvoker,
  RunContext,
  WorkItem
} from './contracts'
import { raiseEscalation, selectOpenEscalations } from './escalation'
import { parseRawDiff } from './diffAudit'
import type { HardenedGit } from './gitPlumbing'
import { computeFinalGateConfigHash } from './hashing'
import type { IntegrationTarget } from './integrationBranch'
import {
  loadImplementationRecords,
  recordRelPath,
  redactAndBound,
  sinceFreshStart,
  type ImplementationRecords
} from './records'
import type { DependencySetup } from './setup'
import { evaluateChecks, evaluatePasses } from './state'

const MAX_MESSAGE_BYTES = 4_096
const BODY_WIDTH = 72

export interface CreateSubtaskRunnerOptions {
  git: HardenedGit
  taskDir: string
  config: EffectiveSmartFlowsConfig
  target: Pick<IntegrationTarget, 'ref' | 'branch'>
  /** `HookDiscovery.trackedHooksDir` of the run. */
  trackedHooksDir: string | null
  builder: BuilderInvoker
  /** Of this one subtask: its cache is deleted once the subtask has landed. */
  setup: Pick<DependencySetup, 'refreshLockfile' | 'discardPrivateCache'>
  hooks: HookRunner
  checks: CheckRunner
  reviewer: ReviewInvoker
  lander: Lander
  /** Display only. */
  activity?: ActivitySink
}

export interface SubtaskRunRequest {
  ctx: RunContext
  item: WorkItem
  /** `codeReviewPasses` for a subtask. Empty for a wave fix, which the wave gate reviews. */
  passes: ReviewPassConfig[]
  /** Discards unlanded work and builds again from the current tip. */
  fresh?: boolean
  /** Human guidance. Always starts a builder, even when a finished build is waiting. */
  note?: string
  builderOverride?: string
  /** Only for a wave fix: what the wave gate found. */
  fix?: {
    feedback: string
    openFindings: CodeFinding[]
    passId?: string
    /** Failed command to its fingerprint in the red round that led to this fix. */
    fingerprints?: Record<string, string>
    /** Start of the waves the fix covers, for the paths the wave changed. */
    changedSinceTreeSha?: string
    cleanupFindingIds?: string[]
  }
  /** Shared by several requests, such as the fixes of one wave. Default: a new budget. */
  repairs?: { used: number }
  /** Asked between steps. A reason ends the run there and keeps the last checkpoint. */
  shouldStop: () => StopReason | null
}

export type SubtaskRunOutcome =
  | { status: 'landed'; record: LandingRecord; recordPath: string }
  | { status: 'paused'; reason: StopReason }
  | { status: 'escalated'; record: EscalationRecord; recordPath: string }
  /** The signal was aborted. Nothing landed. */
  | { status: 'cancelled' }

export interface SubtaskRunner {
  /** Resolves for every expected pause. Rejects when the sandbox or git itself breaks. */
  run(req: SubtaskRunRequest): Promise<SubtaskRunOutcome>
}

interface Candidate {
  build: BuildRecord
  path: string
  findingsLedgerVerified: boolean
}

interface BuildPlan {
  cause: BuildCause
  passId?: string
  base: Pick<BuildRecord, 'baseCommitSha' | 'baseTreeSha'>
  startTreeSha: string
  feedback?: string
  openFindings: CodeFinding[]
}

type Action =
  | { do: 'build'; plan: BuildPlan }
  | { do: 'gates'; candidate: Candidate }
  | { do: 'end'; outcome: SubtaskRunOutcome }

const REPAIR_CAUSE: Partial<Record<GateFailure['reason'], BuildCause>> = {
  'scope-violation': 'scope-repair',
  'hook-blocked': 'hook-repair',
  'checks-failed': 'check-repair'
}

/** What a gate failure looked like, to notice when a repair changed nothing. */
export interface FailureMark {
  /** Failed command to its fingerprint. */
  commands?: Record<string, string>
  /** For failures without fingerprints of their own commands. */
  fingerprint?: string
}

/**
 * True when every command that failed before fails again in the same way. The gate and a fix
 * run different command lists, so a fingerprint over a whole record cannot be compared.
 */
export function repeatsFailure(before: FailureMark, now: FailureMark): boolean {
  const commands = Object.entries(before.commands ?? {})
  if (commands.length > 0 && Object.keys(now.commands ?? {}).length > 0) {
    return commands.every(([command, fingerprint]) => now.commands![command] === fingerprint)
  }
  return before.fingerprint !== undefined && before.fingerprint === now.fingerprint
}

/** Paths that differ between two trees. */
export async function changedPathsBetween(
  git: HardenedGit,
  fromTreeSha: string,
  toTreeSha: string
): Promise<string[]> {
  return parseRawDiff(await git.rawDiff(fromTreeSha, toTreeSha)).map((e) => e.path)
}

const joinText = (...parts: Array<string | null | undefined>): string =>
  parts.filter(Boolean).join('\n\n')

function wrap(text: string): string {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > BODY_WIDTH) {
      lines.push(line)
      line = word
    } else {
      line = line ? `${line} ${word}` : word
    }
  }
  return [...lines, line].join('\n').trim()
}

export function buildCommitMessage(item: Pick<WorkItem, 'kind' | 'title'>, summary?: string): string {
  const title = redactAndBound(item.title, 200).replace(/\s+/g, ' ').trim()
  const subject = `${item.kind === 'subtask' ? 'feat' : 'fix'}: ${title}`
  const body = summary ? wrap(redactAndBound(summary, MAX_MESSAGE_BYTES)) : ''
  return joinText(subject, body)
}

/** Moves one subtask from ready to landed. Every step it skips is proven by a record. */
export function createSubtaskRunner(opts: CreateSubtaskRunnerOptions): SubtaskRunner {
  return {
    async run(req) {
      try {
        return await runSubtask(opts, req)
      } catch (err) {
        // Aborting makes git and sandbox calls fail in many ways. None is a defect.
        if (req.ctx.signal.aborted) return { status: 'cancelled' }
        if (!(err instanceof SandboxUnavailableError)) throw err
        return {
          status: 'paused',
          reason: {
            reason: 'sandbox-unavailable',
            scopeId: req.item.scopeId,
            message: redactAndBound(err.message, MAX_MESSAGE_BYTES),
            evidencePaths: []
          }
        }
      } finally {
        opts.activity?.clear(req.item.scopeId)
      }
    }
  }
}

async function runSubtask(opts: CreateSubtaskRunnerOptions, req: SubtaskRunRequest): Promise<SubtaskRunOutcome> {
  const { git, taskDir, config, setup } = opts
  const { ctx, item, passes } = req
  const { scopeId } = item
  const { signal } = ctx
  const { tasksDir } = config
  const { autoRepairRounds } = config.implementation.builder
  const commands = combineCheckCommands(config.implementation.checks, item.verifyCommands)

  // Budgets of this invocation.
  const repairs = req.repairs ?? { used: 0 }
  const roundsUsed = new Map<string, number>()
  const redRound = req.fix?.fingerprints
  let lastFailure: FailureMark | null =
    redRound && Object.keys(redRound).length > 0 ? { commands: redRound } : null
  let ledgerRetried = false
  /** A resumed clean-up keeps the findings it started with. */
  let cleanupFindingIds = req.fix?.cleanupFindingIds

  const load = (): ImplementationRecords => loadImplementationRecords(taskDir)
  const openFindings = (): CodeFinding[] =>
    listOpenCodeFindings(load(), scopeId, cleanupFindingIds)

  // ── Ending ───────────────────────────────────────────────────────────

  const end = (outcome: SubtaskRunOutcome): Action => ({ do: 'end', outcome })
  const pause = (failure: GateFailure, evidence: string[] = [], hint = ''): Action => {
    if (signal.aborted) return end({ status: 'cancelled' })
    return end({
      status: 'paused',
      reason: {
        reason: failure.reason,
        scopeId,
        message: redactAndBound(joinText(failure.message, hint), MAX_MESSAGE_BYTES),
        evidencePaths: [...new Set([...failure.evidencePaths, ...evidence])]
      }
    })
  }
  /** Null while the run may go on. */
  const interrupted = (): Action | null => {
    if (signal.aborted) return end({ status: 'cancelled' })
    const reason = req.shouldStop()
    return reason && end({ status: 'paused', reason: { ...reason, scopeId: reason.scopeId ?? scopeId } })
  }

  // ── Next builds ──────────────────────────────────────────────────────

  const buildFrom = (
    from: BuildRecord,
    plan: Pick<BuildPlan, 'cause' | 'passId' | 'feedback'>
  ): Action => ({
    do: 'build',
    plan: {
      passId: from.passId,
      ...plan,
      base: from,
      startTreeSha: from.treeSha,
      openFindings: openFindings()
    }
  })

  /** One more builder round for a failed gate, unless that cannot help or is used up. */
  const repair = (c: Candidate, failure: GateFailure, cause?: BuildCause): Action => {
    if (signal.aborted || !failure.repairable) return pause(failure, [c.path])
    const feedback = failure.repairMessage ?? failure.message
    const mark: FailureMark = {
      commands: failure.fingerprints,
      fingerprint: failure.fingerprint ?? sha256Text(`${failure.reason}\n${feedback}`)
    }
    if (lastFailure && repeatsFailure(lastFailure, mark)) {
      return pause(failure, [c.path], 'The last repair ended with the same failure, so repairs stopped.')
    }
    if (repairs.used >= autoRepairRounds) {
      return pause(failure, [c.path], `All ${autoRepairRounds} repair round(s) are used.`)
    }
    repairs.used += 1
    lastFailure = mark
    return buildFrom(c.build, { cause: cause ?? REPAIR_CAUSE[failure.reason] ?? 'resume', feedback })
  }

  /** False when the pass has no revision round left. */
  const chargePass = (passId: string | undefined): boolean => {
    const pass = passes.find((p) => p.id === passId)
    if (!pass) {
      if (repairs.used >= autoRepairRounds) return false
      repairs.used += 1
      return true
    }
    const used = roundsUsed.get(pass.id) ?? 0
    if (used >= pass.defaultReviseRounds) return false
    roundsUsed.set(pass.id, used + 1)
    return true
  }

  // ── Escalations ──────────────────────────────────────────────────────

  const escalate = async (
    c: Candidate,
    escalation: BuilderEscalation,
    source: EscalationRecord['source']
  ): Promise<Action> => {
    const raised = await raiseEscalation({ taskDir, scopeId, escalation, source })
    if (!raised.dismissed) {
      return end({ status: 'escalated', record: raised.record, recordPath: raised.path })
    }
    return repair(
      c,
      {
        ok: false,
        reason: 'review-blocked',
        message: `The builder raised ${raised.record.id} again, which a human had dismissed.`,
        evidencePaths: [raised.path],
        repairable: true,
        repairMessage: describeAnswer(load(), raised.record)
      },
      'resume'
    )
  }

  // ── Start ────────────────────────────────────────────────────────────

  const start = async (): Promise<Action> => {
    const tipSha = await git.resolveCommit(opts.target.ref)
    if (!tipSha) {
      return pause({
        ok: false,
        reason: 'branch-diverged',
        message: `Branch '${opts.target.branch}' does not exist.`,
        evidencePaths: [],
        repairable: false
      })
    }
    const records = load()
    const landed = new Set(
      records.landing.filter((l) => l.scopeId === scopeId).map((l) => l.buildId)
    )
    const builds = records.build.filter((b) => b.scopeId === scopeId)
    const unlanded = builds.slice(builds.findLastIndex((b) => landed.has(b.id)) + 1)
    if (req.fresh) {
      for (const { checkpointRef } of unlanded) {
        if (await git.resolveCommit(checkpointRef)) await git.deleteCheckpoint(checkpointRef)
      }
    }

    let found: BuildRecord | null = null
    for (const build of req.fresh ? [] : unlanded.reverse()) {
      if (build.subtaskSpecSha256 !== item.subtaskSpecSha256) break
      // A clean-up and a normal fix never continue each other's work.
      if (Boolean(build.cleanupFindingIds) !== Boolean(cleanupFindingIds)) continue
      // An attempt that changed nothing would only hide the reason of the one before it.
      if (build.status !== 'completed' && build.treeSha === build.startTreeSha) continue
      if (!(await hasCheckpoint(git, build))) continue
      if (!(await git.isAncestor(build.baseCommitSha, tipSha))) continue
      found = build
      break
    }

    const note = req.note && `Guidance from a human:\n\n${req.note}`
    // A build left over from an earlier run gets one repair before it counts as repeated.
    if (found) lastFailure = null
    if (found?.cleanupFindingIds) cleanupFindingIds = found.cleanupFindingIds
    if (!found) {
      const baseTreeSha = await git.treeOf(tipSha)
      return {
        do: 'build',
        plan: {
          cause: req.fix ? 'integration-fix' : 'initial',
          passId: req.fix?.passId,
          base: { baseCommitSha: tipSha, baseTreeSha },
          startTreeSha: baseTreeSha,
          feedback: joinText(req.fix?.feedback, note) || undefined,
          openFindings: cleanupFindingIds ? openFindings() : (req.fix?.openFindings ?? [])
        }
      }
    }

    const path = recordRelPath('build', found)
    const sources = [
      path,
      ...records['findings-ledger']
        .filter((l) => l.scopeId === scopeId && l.buildId === found.id)
        .map((l) => recordRelPath('findings-ledger', l))
    ]
    const raised = records.escalation.findLast((e) => sources.includes(e.source.recordPath))
    if (raised) {
      if (selectOpenEscalations(records, ctx.masterSha256).includes(raised)) {
        return end({
          status: 'escalated',
          record: raised,
          recordPath: recordRelPath('escalation', raised)
        })
      }
      return buildFrom(found, {
        cause: 'resume',
        feedback: joinText(describeAnswer(records, raised), note)
      })
    }
    if (found.status !== 'completed') {
      return buildFrom(found, {
        cause: 'resume',
        feedback: joinText(found.errorMessage ?? 'The last attempt did not finish.', note)
      })
    }
    const refused = found.cleanupFindingIds && planProblem(found)
    if (refused) {
      return buildFrom(found, {
        cause: 'resume',
        feedback: joinText(
          `A clean-up cannot change the plan, so \`escalation\` and \`plan_invalidated\` are not accepted. Fix that finding, or reject it with evidence. You reported:\n\n${refused}`,
          note
        )
      })
    }
    if (note) return buildFrom(found, { cause: 'resume', feedback: note })
    return {
      do: 'gates',
      candidate: { build: found, path, findingsLedgerVerified: false }
    }
  }

  // ── Building ─────────────────────────────────────────────────────────

  const audit = (baseTreeSha: string, treeSha: string): Promise<DiffAuditResult> =>
    auditTree({
      git, taskDir, item, config, trackedHooksDir: opts.trackedHooksDir, baseTreeSha, treeSha
    })

  const build = async (plan: BuildPlan): Promise<Action> => {
    const { baseCommitSha, baseTreeSha } = plan.base
    const outcome = await opts.builder.build({
      ctx,
      item,
      cause: plan.cause,
      ...(plan.passId ? { passId: plan.passId } : {}),
      ...(req.builderOverride ? { builderOverride: req.builderOverride } : {}),
      ...(cleanupFindingIds ? { cleanupFindingIds } : {}),
      baseCommitSha,
      baseTreeSha,
      startTreeSha: plan.startTreeSha,
      ...(plan.feedback ? { feedback: plan.feedback } : {}),
      openFindings: plan.openFindings,
      signal,
      audit: (treeSha) => audit(baseTreeSha, treeSha)
    })
    if (!outcome.ok) return pause(outcome)
    return {
      do: 'gates',
      candidate: { build: outcome.record, path: outcome.recordPath, findingsLedgerVerified: false }
    }
  }

  const passBadges = (build: BuildRecord) =>
    evaluatePasses({
      records: load(),
      scopeId,
      kind: 'code',
      passes,
      targetTrees: [build.codeTreeSha],
      carryOver: true
    })

  /** Records a tree that a tool changed. The code still belongs to the builder before it. */
  const adoptTree = async (
    c: Candidate,
    cause: 'hook-reformat' | 'lockfile-refresh',
    treeSha: string
  ): Promise<Candidate> => {
    const { id: _id, version: _v, createdAt: _c, checkpointRef: _ref, ...previous } = c.build
    // Without a pass, this build would withdraw every approval given so far.
    const passId =
      previous.passId ?? nextPassToRun(passes, passBadges(c.build))?.id ?? passes.at(-1)?.id
    const written = await writeBuildWithCheckpoint({
      git,
      taskDir,
      slug: ctx.slug,
      draft: {
        ...previous,
        runId: ctx.runId,
        cause,
        ...(passId ? { passId } : {}),
        startTreeSha: previous.treeSha,
        treeSha,
        codeTreeSha: await git.computeCodeTreeSha(treeSha, tasksDir),
        audit: await audit(previous.baseTreeSha, treeSha)
      }
    })
    return { ...c, build: written.record, path: written.path }
  }

  // ── Gates ────────────────────────────────────────────────────────────

  const auditFailure = (result: DiffAuditResult): GateFailure | null => {
    if (result.ok) return null
    const reason = result.reason ?? 'scope-violation'
    const paths =
      reason === 'protected-path'
        ? result.unacknowledgedProtected
        : [...result.forbidden, ...result.outOfScope]
    return {
      ok: false,
      reason,
      message:
        reason === 'protected-path'
          ? `${scopeId} changes protected paths, which a human has to acknowledge: ${paths.join(', ')}`
          : `${scopeId} changes paths it does not own: ${paths.join(', ')}`,
      evidencePaths: [],
      // Only a human may allow a protected path.
      repairable: reason === 'scope-violation',
      ...(result.repairMessage ? { repairMessage: result.repairMessage } : {})
    }
  }

  /** Null when the builder's answers to all findings are in order, or none are needed. */
  const checkLedger = async (c: Candidate): Promise<Action | null> => {
    const records = sinceFreshStart(load(), scopeId)
    const { build } = c
    const reviews = records.review.filter((r) => r.scopeId === scopeId)
    const hasFindings = reviews.some((r) =>
      r.findings.some((f) => f.severity === 'BLOCKER' || f.severity === 'MAJOR')
    )
    // A review of this build started only after its findings ledger was accepted.
    const accepted =
      c.findingsLedgerVerified ||
      reviews.some((r) => r.buildId === build.id) ||
      records['findings-ledger'].some((l) => l.scopeId === scopeId && l.buildId === build.id)
    if (accepted || (!hasFindings && !build.cleanupFindingIds)) return null

    const verified = await verifyCodeFindingsLedger({
      git,
      taskDir,
      scopeId,
      buildId: build.id,
      baseTreeSha: build.baseTreeSha,
      treeSha: build.treeSha,
      codeTreeSha: build.codeTreeSha,
      entries: build.report?.findingsLedgerEntries ?? [],
      ...(build.cleanupFindingIds ? { cleanupFindingIds: build.cleanupFindingIds } : {})
    })
    if (!verified.ok) {
      if (ledgerRetried || !chargePass(build.passId)) {
        return pause(verified, [c.path], verified.repairMessage)
      }
      ledgerRetried = true
      return buildFrom(build, { cause: 'findings-ledger-retry', feedback: verified.repairMessage })
    }
    ledgerRetried = false
    if (!verified.escalation) return null
    return escalate(c, verified.escalation, { kind: 'findings-ledger', recordPath: verified.recordPath })
  }

  const runChecks = async (
    build: BuildRecord,
    tree: { treeSha: string; codeTreeSha: string },
    audited: DiffAuditResult,
    baseTreeSha: string
  ): Promise<GateOutcome> => {
    const { status } = evaluateChecks(load(), scopeId, { ...ctx, codeTreeSha: tree.codeTreeSha })
    if (status === 'passed') return { ok: true }
    // A clean-up that left the code as the final gate verified it has nothing new to check.
    if (build.cleanupFindingIds) {
      const configHash = computeFinalGateConfigHash(config.implementation)
      const verified = evaluateChecks(load(), scopeId, {
        ...ctx, configHash, codeTreeSha: tree.codeTreeSha
      })
      if (verified.status === 'passed') return { ok: true }
    }
    return opts.checks.run({
      ctx,
      scopeId,
      kind: 'subtask',
      buildId: build.id,
      ...tree,
      commands,
      audit: audited,
      changedPaths: await changedPathsBetween(
        git,
        req.fix?.changedSinceTreeSha ?? baseTreeSha,
        tree.treeSha
      ),
      signal
    })
  }

  const reviewRequest = (build: BuildRecord, pass: ReviewPassConfig) => {
    const records = sinceFreshStart(load(), scopeId)
    const first = records.review.findLast(
      (r) => r.scopeId === scopeId && r.kind === 'code' && r.passId === passes[0]!.id && r.approved
    )
    return {
      ctx,
      item,
      kind: 'code' as const,
      pass,
      authorAgentIds: authorsSinceFreshStart(records.build, scopeId),
      buildId: build.id,
      ...(pass !== passes[0] && first ? { firstPassTreeSha: first.treeSha } : {}),
      signal
    }
  }

  const revise = (
    c: Candidate,
    pass: ReviewPassConfig,
    failure: Pick<GateFailure, 'message' | 'evidencePaths' | 'repairMessage'>
  ): Action => {
    if (!chargePass(pass.id)) {
      return pause(
        { ...failure, ok: false, reason: 'review-blocked', repairable: false },
        [c.path],
        `All ${pass.defaultReviseRounds} revision round(s) of pass '${pass.id}' are used.`
      )
    }
    return buildFrom(c.build, {
      cause: 'review-revision',
      passId: pass.id,
      feedback: failure.repairMessage ?? failure.message
    })
  }

  /** Null when every pass has approved. */
  const runReviews = async (c: Candidate): Promise<Action | null> => {
    const { build } = c
    let previous: string | null = null
    for (;;) {
      const pass = nextPassToRun(passes, passBadges(build))
      if (!pass) return null
      const stop = interrupted()
      if (stop) return stop
      if (pass.id === previous) {
        const message = `Pass '${pass.id}' answered, but its records do not add up to an approval. One of them may be damaged.`
        return pause(
          { ok: false, reason: 'review-blocked', message, evidencePaths: [], repairable: false },
          [c.path]
        )
      }
      previous = pass.id

      // Left over from an earlier run. Asking about the same tree again would not help.
      const rejected = latestByReviewer(
        load().review.filter(
          (r) =>
            r.scopeId === scopeId &&
            r.kind === 'code' &&
            r.passId === pass.id &&
            r.buildId === build.id &&
            r.codeTreeSha === build.codeTreeSha
        )
      ).filter((r) => !r.approved)
      if (rejected.length > 0) {
        return revise(c, pass, {
          message: `Pass '${pass.id}' of ${scopeId} was not approved.`,
          evidencePaths: rejected.map((r) => recordRelPath('review', r)),
          repairMessage: rejected.map((r) => `Review ${r.id}: ${r.summary}`).join('\n\n')
        })
      }

      const { baseTreeSha, treeSha, codeTreeSha } = build
      const outcome = await opts.reviewer.review({
        ...reviewRequest(build, pass),
        baseTreeSha,
        treeSha,
        codeTreeSha
      })
      if (outcome.ok) continue
      if (signal.aborted || outcome.reason !== 'review-blocked') return pause(outcome, [c.path])
      return revise(c, pass, outcome)
    }
  }

  /** Every zero-token gate again, on a tree that was combined with other landed work. */
  const landingGates = (build: BuildRecord, message: string): LandingGates => ({
    async recheck({ baseTreeSha, treeSha, setupChanged }) {
      if (setupChanged) {
        opts.activity?.set(scopeId, 'setup')
        const refreshed = await setup.refreshLockfile({ treeSha, signal })
        if (!refreshed.ok) return refreshed
        treeSha = refreshed.treeSha
      }
      let audited = await audit(baseTreeSha, treeSha)
      let blocked = auditFailure(audited)
      if (blocked) return blocked
      opts.activity?.set(scopeId, 'hooks')
      const hooked = await opts.hooks.runCommitHooks({ baseTreeSha, treeSha, message, signal })
      if (!hooked.ok) return hooked
      if (hooked.treeSha !== treeSha) {
        treeSha = hooked.treeSha
        audited = await audit(baseTreeSha, treeSha)
        blocked = auditFailure(audited)
        if (blocked) return blocked
      }
      const codeTreeSha = await git.computeCodeTreeSha(treeSha, tasksDir)
      const checked = await runChecks(build, { treeSha, codeTreeSha }, audited, baseTreeSha)
      return checked.ok ? { ok: true, treeSha } : checked
    },
    async rereview({ baseTreeSha, treeSha }) {
      const last = passes.at(-1)
      if (!last) return { ok: true }
      const { firstPassTreeSha: _, ...shared } = reviewRequest(build, last)
      // The diff since the first pass would show the work of other subtasks as well.
      return opts.reviewer.review({
        ...shared,
        baseTreeSha,
        treeSha,
        codeTreeSha: await git.computeCodeTreeSha(treeSha, tasksDir)
      })
    }
  })

  const land = async (c: Candidate, message: string): Promise<Action> => {
    const { build } = c
    const { baseCommitSha, baseTreeSha, treeSha, codeTreeSha, checkpointRef } = build
    const landed = await opts.lander.land({
      ctx,
      item,
      build,
      message,
      gates: landingGates(build, message),
      candidate: {
        scopeId, buildId: build.id, checkpointRef, baseCommitSha, baseTreeSha, treeSha, codeTreeSha
      }
    })
    if (!landed.ok) {
      const collided = ['rebase-conflict', 'checks-failed', 'scope-violation', 'review-blocked']
      return pause(
        landed,
        [c.path],
        collided.includes(landed.reason)
          ? `${scopeId} passed alone, but not together with work that landed after it started. Run it with --fresh to build it again on the current branch.`
          : ''
      )
    }
    try {
      setup.discardPrivateCache()
    } catch {
      /* evicted later by age */
    }
    return end({ status: 'landed', record: landed.record, recordPath: landed.recordPath })
  }

  const runGates = async (c: Candidate): Promise<Action> => {
    const { report } = c.build
    const refused = c.build.cleanupFindingIds && planProblem(c.build)
    // No escalation record: it would block a branch that is ready to merge.
    if (refused) {
      return pause(
        {
          ok: false,
          reason: 'review-blocked',
          message: `The clean-up reported a problem with the plan, which it cannot change: ${refused}`,
          evidencePaths: [],
          repairable: false
        },
        [c.path]
      )
    }
    if (report?.escalation) {
      return escalate(c, report.escalation, { kind: 'build', recordPath: c.path })
    }
    const answered = await checkLedger(c)
    if (answered) return answered
    c = { ...c, findingsLedgerVerified: true }

    const explained = report?.noChangeReason || report?.findingsLedgerEntries.length
    if (c.build.treeSha === c.build.baseTreeSha && !explained) {
      const failure: GateFailure = {
        ok: false,
        reason: 'checks-failed',
        message: `The builder of ${scopeId} changed nothing and did not say why.`,
        evidencePaths: [],
        repairable: true,
        repairMessage:
          'You changed no files. Do the work now. If the repository already does everything the subtask asks for, explain that in `noChangeReason`.'
      }
      return repair(c, failure, 'resume')
    }

    opts.activity?.set(scopeId, 'setup')
    const refreshed = await setup.refreshLockfile({ treeSha: c.build.treeSha, signal })
    if (!refreshed.ok) return repair(c, refreshed)
    if (refreshed.treeChanged) c = await adoptTree(c, 'lockfile-refresh', refreshed.treeSha)
    // Always from scratch, because a human may have acknowledged a path since.
    let audited = await audit(c.build.baseTreeSha, c.build.treeSha)
    let blocked = auditFailure(audited)
    if (blocked) return repair(c, blocked)

    let stop = interrupted()
    if (stop) return stop
    opts.activity?.set(scopeId, 'hooks')
    const hooked = await opts.hooks.runCommitHooks({
      baseTreeSha: c.build.baseTreeSha,
      treeSha: c.build.treeSha,
      message: buildCommitMessage(item, report?.summary),
      signal
    })
    if (!hooked.ok) return repair(c, hooked)
    if (hooked.treeChanged) {
      c = await adoptTree(c, 'hook-reformat', hooked.treeSha)
      audited = await audit(c.build.baseTreeSha, c.build.treeSha)
      blocked = auditFailure(audited)
      if (blocked) return repair(c, blocked)
    }

    stop = interrupted()
    if (stop) return stop
    const checked = await runChecks(c.build, c.build, audited, c.build.baseTreeSha)
    if (!checked.ok) return repair(c, checked)
    lastFailure = null

    return (await runReviews(c)) ?? interrupted() ?? land(c, hooked.message)
  }

  let action = await start()
  while (action.do !== 'end') {
    action =
      interrupted() ??
      (action.do === 'build' ? await build(action.plan) : await runGates(action.candidate))
  }
  return action.outcome
}

/** What a builder said is wrong with the plan, or null. */
function planProblem(build: BuildRecord): string | null {
  const said = [
    build.report?.escalation?.evidence,
    ...(build.report?.findingsLedgerEntries ?? [])
      .filter((e) => e.resolution === 'plan_invalidated')
      .map((e) => `${e.findingId}: ${e.rationale ?? e.title}`)
  ].filter(Boolean)
  return said.length > 0 ? said.join('\n') : null
}

function latestByReviewer<T extends { reviewerAgentId: string }>(reviews: T[]): T[] {
  return [...new Map(reviews.map((r) => [r.reviewerAgentId, r])).values()]
}

/** Everyone who wrote part of the current tree, most recent first. */
function authorsSinceFreshStart(builds: BuildRecord[], scopeId: string): string[] {
  const own = builds.filter((b) => b.scopeId === scopeId)
  const start = Math.max(0, own.findLastIndex((b) => b.cause === 'initial'))
  return [...new Set(own.slice(start).reverse().map((b) => b.agentId))]
}

/** What a human decided about an escalation, for the builder that raised it. */
function describeAnswer(
  records: Pick<ImplementationRecords, 'decision'>,
  escalation: EscalationRecord
): string {
  const dismissal = records.decision.findLast(
    (d) => d.kind === 'dismiss-escalation' && d.escalationId === escalation.id
  )
  return dismissal?.kind === 'dismiss-escalation'
    ? `A human dismissed your escalation ${escalation.id}, so the plan stays as it is. Finish the subtask without raising it again. Their reason:\n\n${dismissal.rationale}`
    : `The plan was revised after your escalation ${escalation.id}. Read the current plan and finish the subtask.`
}
