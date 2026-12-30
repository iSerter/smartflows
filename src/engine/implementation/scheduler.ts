import type { SubtaskNode } from '../../schemas/artifacts'
import type { EffectiveSmartFlowsConfig } from '../../schemas/config'
import {
  PauseReasonSchema,
  type EscalationRecord,
  type ImplementationRunEndRecord,
  type StopReason
} from '../../schemas/implementation'
import type { ActivitySink } from './activity'
import { listMinorFindings } from './codeReview'
import type {
  CheckRunner,
  ImplementationState,
  Lander,
  MilestoneEvent,
  OnMilestone,
  ReviewInvoker,
  RunContext,
  WorkItem
} from './contracts'
import type { HardenedGit } from './gitPlumbing'
import { computeSubtaskSpecSha256 } from './hashing'
import type { IntegrationTarget } from './integrationBranch'
import { checkRunIsCurrent } from './landing'
import { ImplementRefusedError, checkBaseline, findReachableWaves } from './preflight'
import {
  readStopRequest,
  recordRelPath,
  redactAndBound,
  writeImplementationRecord
} from './records'
import type { SubtaskRunOutcome, SubtaskRunner } from './subtaskRunner'
import { createFixItem, evaluateRunState, runWaveGate } from './waveGate'

const MAX_MESSAGE_BYTES = 4_096

// ── Landing order ──────────────────────────────────────────────────────

/**
 * Lets one subtask land at a time. When several wait, the lowest subtask ID goes first, so the
 * order does not depend on which sandbox happened to be faster.
 */
export function createLandingQueue(lander: Lander): Lander {
  const waiting: Array<{ id: string; start: () => void }> = []
  let busy = false
  const next = (): void => {
    if (busy || waiting.length === 0) return
    waiting.sort((a, b) => compareIds(a.id, b.id))
    busy = true
    waiting.shift()!.start()
  }
  return {
    async land(req) {
      await new Promise<void>((resolve) => {
        waiting.push({ id: req.item.scopeId, start: resolve })
        // Later, so that subtasks which finish together are compared.
        setImmediate(next)
      })
      try {
        return await lander.land(req)
      } finally {
        busy = false
        next()
      }
    }
  }
}

const compareIds = (a: string, b: string): number =>
  a.localeCompare(b, 'en', { numeric: true })

// ── Selection ──────────────────────────────────────────────────────────

export interface SubtaskSelection {
  wave?: number
  subtaskId?: string
}

/** The unlanded subtasks of a selection. Throws when their dependencies have not landed. */
export function selectSubtasks(
  nodes: SubtaskNode[],
  state: Pick<ImplementationState, 'landedSubtaskIds' | 'waves'>,
  selection: SubtaskSelection
): SubtaskNode[] {
  const { wave, subtaskId } = selection
  const landed = new Set(state.landedSubtaskIds)
  const refuse = (message: string): never => {
    throw new ImplementRefusedError(message)
  }
  if (subtaskId !== undefined) {
    const node = nodes.find((n) => n.id === subtaskId)
    if (!node) return refuse(`Unknown subtask '${subtaskId}'.`)
    if (wave !== undefined && node.wave !== wave) {
      return refuse(`${subtaskId} belongs to wave ${node.wave}, not to wave ${wave}.`)
    }
    if (landed.has(subtaskId)) return refuse(`${subtaskId} has already landed.`)
    const missing = node.dependsOn.filter((id) => !landed.has(id))
    if (missing.length > 0) {
      return refuse(`${subtaskId} depends on ${missing.join(', ')}, which has not landed.`)
    }
  }
  const target = subtaskId === undefined ? wave : nodes.find((n) => n.id === subtaskId)!.wave
  if (target !== undefined) {
    if (!nodes.some((n) => n.wave === target)) return refuse(`There is no wave ${target}.`)
    const open = state.waves.find((w) => w.wave < target && w.status !== 'passed')
    if (open) return refuse(`Wave ${open.wave} has to pass its gate before wave ${target} starts.`)
  }
  return nodes.filter(
    (n) =>
      !landed.has(n.id) &&
      (wave === undefined || n.wave === wave) &&
      (subtaskId === undefined || n.id === subtaskId)
  )
}

// ── Run ────────────────────────────────────────────────────────────────

export interface RunScheduleOptions {
  git: HardenedGit
  taskDir: string
  config: EffectiveSmartFlowsConfig
  target: IntegrationTarget
  /** After the run record was written and the integration branch exists. */
  ctx: RunContext
  selection: SubtaskSelection
  /** Fix or reject the open minor findings of a finished build first. */
  cleanup?: boolean
  checks: CheckRunner
  reviewer: ReviewInvoker
  /** One runner per subtask. Their landers have to share one `createLandingQueue`. */
  runnerFor: (item: WorkItem) => SubtaskRunner
  /** Discards unlanded work of the selected subtasks first. */
  fresh?: boolean
  /** For every selected subtask. */
  note?: string
  builderOverride?: string
  /** Lease ID of this command, for `MilestoneEvent.leaseRunId`. */
  leaseRunId: string
  onMilestone?: OnMilestone
  /** Display only. */
  activity?: ActivitySink
  /** Something changed that a viewer may want to see. */
  onProgress?: () => void
  now?: () => number
}

export interface ScheduleResult {
  outcome: ImplementationRunEndRecord['outcome']
  /** The first one is the primary reason. */
  reasons: StopReason[]
  escalations: EscalationRecord[]
  tipSha: string | null
  /** Problems that did not stop the run, such as a failed GitHub update. */
  warnings: string[]
}

/** Earlier entries matter more to the person who has to act. */
const REASON_ORDER: StopReason['reason'][] = [
  'approval-changed',
  'branch-diverged',
  'sandbox-unavailable',
  'local-consent',
  'baseline-red',
  'protected-path',
  'hook-blocked',
  'scope-violation',
  'checks-failed',
  'rebase-conflict',
  'review-blocked',
  'agent-unavailable',
  'resource-limit',
  'interrupted',
  'batch-time-limit',
  'stopped',
  'wave-complete'
]

export function sortReasons(reasons: StopReason[]): StopReason[] {
  const rank = (r: StopReason): number => {
    const i = REASON_ORDER.indexOf(r.reason)
    return i < 0 ? PauseReasonSchema.options.length : i
  }
  return [...reasons].sort(
    (a, b) => rank(a) - rank(b) || compareIds(a.scopeId ?? '', b.scopeId ?? '')
  )
}

/** Runs ready subtasks wave by wave until everything is done or a human is needed. */
export async function runSchedule(opts: RunScheduleOptions): Promise<ScheduleResult> {
  const { taskDir, config, ctx, selection } = opts
  const now = opts.now ?? Date.now
  const deadline = now() + config.safety.batchPauseAfterMinutes * 60_000
  const { maxConcurrent } = config.implementation.sandbox

  const reasons: StopReason[] = []
  const escalations = new Map<string, EscalationRecord>()
  const warnings: string[] = []
  let cancelled = false
  /** Set once nothing new may start. */
  let halted: string | null = null

  const evaluate = () => evaluateRunState(opts)
  const changed = (): void => opts.onProgress?.()

  const globalStop = (): StopReason | null => {
    if (readStopRequest(taskDir)) {
      return { reason: 'stopped', message: 'A stop was requested.', evidencePaths: [] }
    }
    if (now() >= deadline) {
      return {
        reason: 'batch-time-limit',
        message: `The run reached its limit of ${config.safety.batchPauseAfterMinutes} minutes (\`safety.batchPauseAfterMinutes\`). Resume to continue.`,
        evidencePaths: []
      }
    }
    return null
  }
  const shouldStop = (): StopReason | null =>
    globalStop() ??
    (halted
      ? {
          reason: 'stopped',
          message: `Stopped after its current step, because ${halted}.`,
          evidencePaths: []
        }
      : null)

  const milestone = async (
    event: Pick<MilestoneEvent, 'kind' | 'message'> & Partial<MilestoneEvent>
  ): Promise<void> => {
    if (!opts.onMilestone) return
    try {
      await opts.onMilestone({
        slug: ctx.slug,
        runId: ctx.runId,
        leaseRunId: opts.leaseRunId,
        escalationIds: [],
        tipSha: await opts.git.resolveCommit(opts.target.ref),
        ...event
      })
    } catch (err) {
      const text = err instanceof Error ? err.message : String(err)
      warnings.push(redactAndBound(`The '${event.kind}' update failed: ${text}`, MAX_MESSAGE_BYTES))
    }
  }

  /** `scopeId` is null for a reason that concerns the whole run. */
  const settle = (
    scopeId: string | null,
    outcome: Exclude<SubtaskRunOutcome, { status: 'landed' }>
  ): void => {
    if (outcome.status === 'cancelled') {
      cancelled = true
      halted ??= 'the run was cancelled'
    } else if (outcome.status === 'escalated') {
      escalations.set(outcome.record.id, outcome.record)
      halted ??= `${scopeId ?? 'the run'} escalated`
    } else {
      reasons.push(outcome.reason)
      halted ??= `${scopeId ?? 'the run'} paused`
    }
  }
  /** A broken sandbox or a bug. The other subtasks still get to save their work. */
  const settleError = (scopeId: string | null, err: unknown): void => {
    if (ctx.signal.aborted) return settle(scopeId, { status: 'cancelled' })
    const text = err instanceof Error ? err.message : String(err)
    settle(scopeId, {
      status: 'paused',
      reason: {
        reason: 'interrupted',
        ...(scopeId ? { scopeId } : {}),
        message: redactAndBound(
          `${scopeId ?? 'The run'} stopped on an unexpected error: ${text}`,
          MAX_MESSAGE_BYTES
        ),
        evidencePaths: []
      }
    })
  }
  /** Before starting something new. */
  const mayContinue = async (): Promise<boolean> => {
    if (halted) return false
    if (ctx.signal.aborted) {
      settle(null, { status: 'cancelled' })
      return false
    }
    const stop = globalStop()
    if (stop) {
      settle(null, { status: 'paused', reason: stop })
      return false
    }
    const isCurrent = await checkRunIsCurrent(taskDir, ctx)
    if (!isCurrent.ok) {
      const { reason, message, evidencePaths } = isCurrent
      settle(null, { status: 'paused', reason: { reason, message, evidencePaths } })
      return false
    }
    return true
  }

  // ── Subtasks of one wave ────────────────────────────────────────────────

  const selected = new Set(
    opts.cleanup
      ? []
      : selectSubtasks(ctx.graph.subtasks, (await evaluate()).state, selection).map((n) => n.id)
  )
  const attempted = new Set<string>()
  const runSubtasks = async (): Promise<void> => {
    const running = new Map<string, Promise<void>>()
    const startReady = async (): Promise<void> => {
      const { state } = await evaluate()
      for (const id of [...state.readySubtaskIds].sort(compareIds)) {
        if (running.size >= maxConcurrent) return
        if (!selected.has(id) || attempted.has(id)) continue
        if (!(await mayContinue())) return
        attempted.add(id)
        const node = ctx.graph.subtasks.find((n) => n.id === id)!
        const work = runSubtask(node).finally(() => running.delete(id))
        running.set(id, work)
      }
    }
    for (;;) {
      if (!halted) await startReady()
      if (running.size === 0) return
      await Promise.race(running.values())
      changed()
    }
  }
  const runSubtask = async (node: SubtaskNode): Promise<void> => {
    const item: WorkItem = {
      scopeId: node.id,
      kind: 'subtask',
      wave: node.wave,
      title: node.title,
      specMarkdown: node.specMarkdown,
      ownedPaths: node.ownedPaths,
      verifyCommands: node.verifyCommands,
      subtaskSpecSha256: computeSubtaskSpecSha256(node),
      node
    }
    try {
      const outcome = await opts.runnerFor(item).run({
        ctx,
        item,
        passes: config.implementation.codeReviewPasses,
        fresh: opts.fresh,
        note: opts.note,
        builderOverride: opts.builderOverride,
        shouldStop
      })
      if (outcome.status !== 'landed') settle(node.id, outcome)
    } catch (err) {
      settleError(node.id, err)
    }
  }

  // ── Waves ────────────────────────────────────────────────────────────

  const lastWave =
    selection.wave ?? ctx.graph.subtasks.find((n) => n.id === selection.subtaskId)?.wave ?? Infinity

  /** The normal baseline first, then the one of `finalChecks`. */
  const runBaseline = async (): Promise<void> => {
    for (const final of [false, true]) {
      const { state, records, gitFacts } = await evaluate()
      const landed = state.landedSubtaskIds.length > 0
      if (final) {
        if (config.implementation.finalChecks.length === 0) return
        const finalWave = Math.max(...ctx.graph.subtasks.map((n) => n.wave))
        if (!findReachableWaves(ctx.graph, state, selection).includes(finalWave)) return
        // Only now: a failed normal baseline ends the run before.
        if (!(await mayContinue())) return
      } else if (landed) continue
      // Once work has landed, the tip no longer shows the repository without it.
      const treeSha = landed ? await opts.git.treeOf(ctx.baseSha) : gitFacts.tipTreeSha
      const codeTreeSha = landed
        ? await opts.git.computeCodeTreeSha(treeSha!, config.tasksDir)
        : gitFacts.tipCodeTreeSha
      if (!treeSha || !codeTreeSha) return
      const outcome = await checkBaseline({
        ctx,
        config,
        records,
        checks: opts.checks,
        treeSha,
        codeTreeSha,
        final
      })
      opts.activity?.clear('baseline')
      if (outcome.ok) continue
      const { reason, message, evidencePaths } = outcome
      return settle('baseline', {
        status: 'paused',
        reason: { reason, scopeId: 'baseline', message, evidencePaths }
      })
    }
  }

  /** Undefined when nothing is left, or an open escalation forbids new work. */
  const openWave = async () => {
    const { state } = await evaluate()
    return state.openEscalations.length > 0
      ? undefined
      : state.waves.find((w) => w.wave === state.currentWave)
  }

  // ── Clean-up ─────────────────────────────────────────────────────────

  let cleanupLanded = false
  /** An integration fix of the last wave. Its gate runs afterwards, as after every landing. */
  const runCleanup = async (): Promise<void> => {
    const wave = Math.max(...ctx.graph.subtasks.map((n) => n.wave))
    const item = createFixItem(ctx, config.implementation, wave, true)
    const { records } = await evaluate()
    const outcome = await opts.runnerFor(item).run({
      ctx,
      item,
      passes: [],
      fix: {
        feedback: '',
        openFindings: [],
        cleanupFindingIds: listMinorFindings(records).map((f) => f.id)
      },
      note: opts.note,
      builderOverride: opts.builderOverride,
      shouldStop
    })
    changed()
    if (outcome.status === 'landed') cleanupLanded = true
    else settle(item.scopeId, outcome)
  }

  const runWaves = async (): Promise<void> => {
    if (!(await mayContinue())) return
    if (opts.cleanup) {
      await runCleanup()
      if (!cleanupLanded) return
    }
    await runBaseline()
    while (await mayContinue()) {
      const wave = (await openWave())?.wave
      if (wave === undefined) return
      if (wave > lastWave) {
        const message = `Wave ${lastWave} is complete.`
        reasons.push({ reason: 'wave-complete', scopeId: `W${lastWave}`, message, evidencePaths: [] })
        return
      }
      await runSubtasks()
      if (halted) return
      const { state } = await evaluate()
      const current = state.waves.find((w) => w.wave === wave)!
      if (current.status === 'open') {
        const left = current.subtaskIds.filter((id) => !state.landedSubtaskIds.includes(id)).join(', ')
        const { subtaskId } = selection
        reasons.push({
          reason: subtaskId ? 'wave-complete' : 'interrupted',
          scopeId: subtaskId ?? `W${wave}`,
          message: subtaskId
            ? `${subtaskId} landed. Wave ${wave} still needs ${left}.`
            : `${left} cannot start. Run \`smartflows status ${ctx.slug}\` for warnings.`,
          evidencePaths: []
        })
        return
      }
      if (!(await mayContinue())) return
      const message = `Wave ${wave} passed its gate.`
      const outcome = await runWaveGate(
        {
          ...opts,
          shouldStop,
          onPassed: (_gate, landingLock) =>
            milestone({ kind: 'wave-complete', wave, message, landingLock })
        },
        wave
      )
      changed()
      if (outcome.status !== 'passed') return settle(`W${wave}`, outcome)
    }
  }

  try {
    await runWaves()
  } catch (err) {
    settleError(null, err)
  }

  // ── End ──────────────────────────────────────────────────────────────

  const { state, records, gitFacts } = await evaluate()
  const open = new Set(state.openEscalations.map((e) => e.id))
  for (const record of records.escalation) if (open.has(record.id)) escalations.set(record.id, record)
  if (!cancelled && !state.readyToMerge && escalations.size === 0 && reasons.length === 0) {
    reasons.push({
      reason: 'interrupted',
      message: 'The run ended, but the branch is not ready. The branch, plan or configuration changed meanwhile.',
      evidencePaths: []
    })
  }
  // The branch has not moved and is still ready, but the reasons must not get lost.
  const cleanupStopped = Boolean(opts.cleanup) && !cleanupLanded && state.readyToMerge
  const outcome: ScheduleResult['outcome'] = cancelled
    ? 'cancelled'
    : escalations.size > 0
      ? 'escalated'
      : state.readyToMerge && !cleanupStopped
        ? 'ready-to-merge'
        : 'paused'
  const result: ScheduleResult = {
    outcome,
    reasons: outcome === 'ready-to-merge' ? [] : sortReasons(reasons),
    escalations: [...escalations.values()].sort((a, b) => compareIds(a.id, b.id)),
    tipSha: gitFacts.tipSha,
    warnings
  }
  await writeImplementationRecord(taskDir, 'run-end', {
    runId: ctx.runId,
    outcome,
    reasons: result.reasons,
    tipSha: result.tipSha
  })
  changed()

  const [primary] = result.reasons
  if (outcome === 'ready-to-merge') {
    await milestone({ kind: 'ready-to-merge', message: `Branch '${ctx.branch}' is ready to merge.` })
  } else if (outcome === 'escalated') {
    await milestone({
      kind: 'escalated',
      escalationIds: result.escalations.map((e) => e.id),
      message: `The plan needs a decision: ${result.escalations.map((e) => recordRelPath('escalation', e)).join(', ')}`
    })
  } else if (outcome === 'paused' && primary && !cleanupStopped) {
    await milestone({ kind: 'paused', pauseReason: primary.reason, message: primary.message })
  }
  return result
}
