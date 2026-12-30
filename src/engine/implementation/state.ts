import type { InFlightRunRecord, TaskGraphArtifact, SubtaskNode } from '../../schemas/artifacts'
import type { ImplementationConfig, ReviewPassConfig } from '../../schemas/config'
import type {
  BuildRecord,
  CheckRecord,
  CodeReviewRecord,
  ImplementationRecordKind,
  LandingRecord
} from '../../schemas/implementation'
import type {
  CleanupStateWire,
  FlakyCheckWire,
  GateStatusWire,
  ImplementationEscalationWire,
  ImplementationPauseWire,
  PassBadgeWire
} from '../../schemas/wireTypes'
import type {
  GitFacts,
  ImplementationState,
  ImplementationSubtaskState,
  ImplementationWaveState
} from './contracts'
import { shouldReviewWave } from '../../schemas/waves'
import { requiredCheckCommands } from './checks'
import { countsSinceCleanup, listMinorFindings } from './codeReview'
import {
  computeFinalGateConfigHash,
  computeGateConfigHash,
  computeSubtaskSpecSha256
} from './hashing'
import { recordNumber, recordRelPath, type ImplementationRecords } from './records'

export interface EvaluateImplementationStateInput {
  /** Null before the split. */
  graph: TaskGraphArtifact | null
  /** SHA-256 of the graph file, as stored in the manifest. */
  graphSha256: string | null
  /** SHA-256 of the master plan on disk right now. */
  masterSha256: string | null
  records: ImplementationRecords
  /** Null when git was not inspected; nothing then counts as landed. */
  gitFacts: GitFacts | null
  config: ImplementationConfig
  /** Live in-flight commands only: the caller drops entries of dead processes. */
  leases: ReadonlyArray<Pick<InFlightRunRecord, 'command'>>
  /** Where checks have to have run. Defaults to the environment of the last run. */
  unsandboxed?: boolean
}

type Paused = Omit<ImplementationPauseWire, 'evidencePaths'> & { evidencePaths?: string[] }

const pauseOf = (p: Paused): ImplementationPauseWire => ({
  reason: p.reason,
  message: p.message,
  ...(p.scopeId ? { scopeId: p.scopeId } : {}),
  evidencePaths: p.evidencePaths ?? []
})

const inScope = <T extends { scopeId: string }>(records: T[], scopeId: string): T[] =>
  records.filter((r) => r.scopeId === scopeId)

function hasCorruptSince(
  records: ImplementationRecords,
  kind: ImplementationRecordKind,
  scopeId: string,
  after: number
): boolean {
  return records.corrupt.some(
    (c) => c.kind === kind && c.scopeId === scopeId && (c.number ?? 0) > after
  )
}

// ── Checks ─────────────────────────────────────────────────────────────

interface CheckBinding {
  codeTreeSha: string | null
  graphSha256: string | null
  configHash: string
  /** Results of this machine and results of a sandbox do not stand in for each other. */
  unsandboxed?: boolean
  /** For waves: a passed record counts only when it holds every one of these. */
  requiredCommands?: string[]
}

export const sameEnvironment = (
  a: { unsandboxed?: boolean },
  b: { unsandboxed?: boolean }
): boolean => (a.unsandboxed ?? false) === (b.unsandboxed ?? false)

function matchesBinding(record: CheckBinding, binding: CheckBinding): boolean {
  return (
    record.codeTreeSha === binding.codeTreeSha &&
    record.graphSha256 === binding.graphSha256 &&
    record.configHash === binding.configHash &&
    sameEnvironment(record, binding)
  )
}

export function evaluateChecks(
  records: ImplementationRecords,
  scopeId: string,
  binding: CheckBinding
): { status: GateStatusWire; record?: CheckRecord } {
  const checks = inScope(records.check, scopeId)
  const record = checks.findLast(
    (c) =>
      // Without commands nothing ran, so there is no environment to tell apart.
      matchesBinding(
        c.results.length > 0 ? c : { ...c, unsandboxed: binding.unsandboxed },
        binding
      ) &&
      // A failure counts whatever it covers. A pass of only a part says nothing about the rest.
      (!c.passed ||
        (binding.requiredCommands ?? []).every((command) =>
          c.results.some((r) => r.command === command)
        ))
  )
  const corruptSince = hasCorruptSince(
    records,
    'check',
    scopeId,
    record ? recordNumber(record.id) : 0
  )
  if (!record) return { status: checks.length > 0 || corruptSince ? 'stale' : 'none' }
  if (!record.passed) return { status: 'failed', record }
  // The unreadable newer result may have been a failure.
  return { status: corruptSince ? 'stale' : 'passed', record }
}

// ── Review passes ──────────────────────────────────────────────────────

/** Latest verdict of each reviewer on one tree. */
function evaluateRound(
  pass: ReviewPassConfig,
  reviews: CodeReviewRecord[]
): 'approved' | 'changes-requested' | 'incomplete' {
  const byReviewer = new Map(reviews.map((r) => [r.reviewerAgentId, r]))
  if ([...byReviewer.values()].some((r) => !r.approved)) return 'changes-requested'
  // Listed reviewers may share one fallback agent, so count their records instead.
  const [have, configured] = Array.isArray(pass.reviewers)
    ? [reviews.length, pass.reviewers.length]
    : [byReviewer.size, pass.reviewers === 'all-peers' ? 1 : (pass.count ?? 1)]
  const need = Math.max(configured, ...reviews.map((r) => r.roundSize ?? 1))
  return have >= need ? 'approved' : 'incomplete'
}

/** Number of the build a review looked at; 0 when it predates every build. */
function reviewedBuildNumber(review: CodeReviewRecord, builds: BuildRecord[]): number {
  if (review.buildId) return recordNumber(review.buildId)
  const build =
    builds.findLast((b) => b.codeTreeSha === review.codeTreeSha) ??
    builds.findLast((b) => Date.parse(b.createdAt) <= Date.parse(review.createdAt))
  return build ? recordNumber(build.id) : 0
}

/**
 * One badge per pass, in configuration order. An approval on an earlier tree survives
 * only if every later completed build was made for a later pass. `carryOver` is false
 * when the target tree did not come from this scope's latest build.
 */
export function evaluatePasses(params: {
  records: ImplementationRecords
  scopeId: string
  kind: CodeReviewRecord['kind']
  passes: ReviewPassConfig[]
  targetTrees: Array<string | null | undefined>
  carryOver: boolean
}): PassBadgeWire[] {
  const { records, scopeId, kind, passes, targetTrees, carryOver } = params
  const builds = inScope(records.build, scopeId)
  const reviews = inScope(records.review, scopeId).filter((r) => r.kind === kind)
  const passIndex = new Map(passes.map((p, i) => [p.id, i]))

  return passes.map((pass, index): PassBadgeWire => {
    const all = reviews.filter((r) => r.passId === pass.id)
    const latest =
      all.findLast((r) => targetTrees.includes(r.codeTreeSha)) ?? all.at(-1)
    const badge = { passId: pass.id, rubric: pass.rubric, openFindingCount: 0 }
    if (!latest) {
      return {
        ...badge,
        status: hasCorruptSince(records, 'review', scopeId, 0) ? 'stale' : 'pending'
      }
    }

    const round = all.filter((r) => r.codeTreeSha === latest.codeTreeSha)
    const verdict = evaluateRound(pass, round)
    const exact = targetTrees.includes(latest.codeTreeSha)
    let status: PassBadgeWire['status']
    if (exact) {
      status = verdict === 'incomplete' ? 'pending' : verdict
    } else {
      const from = reviewedBuildNumber(latest, builds)
      const survives =
        carryOver &&
        !hasCorruptSince(records, 'build', scopeId, from) &&
        builds
          .filter((b) => b.status === 'completed' && recordNumber(b.id) > from)
          .every((b) => (passIndex.get(b.passId ?? '') ?? -1) > index)
      status = verdict === 'approved' && survives ? 'approved' : 'stale'
    }
    // An unreadable newest review names no pass, so it may have withdrawn this approval.
    if (
      status === 'approved' &&
      hasCorruptSince(records, 'review', scopeId, recordNumber(reviews.at(-1)!.id))
    ) {
      status = 'stale'
    }

    const lastByReviewer = new Map(round.map((r) => [r.reviewerAgentId, r]))
    const openFindingIds = new Set(
      status === 'approved'
        ? []
        : [...lastByReviewer.values()].flatMap((r) =>
            r.findings
              .filter((f) => f.severity === 'BLOCKER' || f.severity === 'MAJOR')
              .map((f) => f.id)
          )
    )
    return {
      ...badge,
      status,
      reviewerAgentId: latest.reviewerAgentId,
      ...(round.some((r) => r.sameFamilyWarning) ? { sameFamilyWarning: true } : {}),
      openFindingCount: openFindingIds.size
    }
  })
}

// ── Subtasks ──────────────────────────────────────────────────────────────

/** Latest completed build, or the latest attempt when none has completed. */
function currentBuild(builds: BuildRecord[]): BuildRecord | undefined {
  return builds.findLast((b) => b.status === 'completed') ?? builds.at(-1)
}

function findLanding(
  node: SubtaskNode,
  records: ImplementationRecords,
  gitFacts: GitFacts | null
): LandingRecord | undefined {
  const landings = inScope(records.landing, node.id).filter((l) => l.kind === 'subtask')
  if (landings.length === 0 || !gitFacts) return undefined
  const specSha256 = computeSubtaskSpecSha256(node)
  return landings.findLast(
    (l) => l.subtaskSpecSha256 === specSha256 && gitFacts.ancestorShas.has(l.commitSha)
  )
}

function unacknowledgedPaths(node: SubtaskNode, records: ImplementationRecords): string[] {
  const builds = inScope(records.build, node.id)
  const audit = builds.at(-1)?.audit ?? currentBuild(builds)?.audit
  if (!audit || audit.unacknowledgedProtected.length === 0) return []
  const acknowledged = new Set(
    records.decision.flatMap((d) =>
      d.kind === 'ack-protected-paths' && d.subtaskId === node.id ? d.paths : []
    )
  )
  return audit.unacknowledgedProtected.filter((p) => !acknowledged.has(p))
}

function auditStatus(
  build: BuildRecord | undefined,
  specIsCurrent: boolean,
  unacknowledged: string[]
): GateStatusWire {
  if (!build?.audit) return 'none'
  if (!specIsCurrent) return 'stale'
  if (build.audit.ok) return 'passed'
  return build.audit.reason === 'protected-path' && unacknowledged.length === 0
    ? 'passed'
    : 'failed'
}

/** Commands of this check that passed only when they ran again. */
function flakyOf(record: CheckRecord | undefined): FlakyCheckWire[] {
  return (record?.flaky ?? []).map((f) => ({
    scopeId: record!.scopeId,
    command: f.command,
    files: f.files,
    recordPath: recordRelPath('check', record!)
  }))
}

/**
 * Protected paths of a wave fix that wait for a human. A landed fix had them accepted, and an
 * acceptance from before the latest landing was not given for what came after it.
 */
function unacknowledgedWavePaths(scopeId: string, records: ImplementationRecords): string[] {
  const builds = inScope(records.build, scopeId)
  const latest = builds.at(-1)
  const landings = inScope(records.landing, scopeId)
  if (!latest || landings.some((l) => l.buildId === latest.id)) return []
  const audit = latest.audit ?? currentBuild(builds)?.audit
  if (!audit) return []
  const since = Date.parse(landings.at(-1)?.createdAt ?? '') || 0
  const acknowledged = new Set(
    records.decision.flatMap((d) =>
      d.kind === 'ack-protected-paths' && d.subtaskId === scopeId && Date.parse(d.createdAt) >= since
        ? d.paths
        : []
    )
  )
  return audit.unacknowledgedProtected.filter((p) => !acknowledged.has(p))
}

// ── Pause ──────────────────────────────────────────────────────────────

function runPauses(
  records: ImplementationRecords,
  hasOpenEscalation: boolean
): ImplementationPauseWire[] {
  const run = records.run.at(-1)
  if (!run) return []
  const runPath = recordRelPath('run', run)
  const end = records['run-end'].findLast((e) => e.runId === run.id)
  // A human answered by revising the plan or dismissing the escalation, so work continues.
  if (end?.outcome === 'escalated' && !hasOpenEscalation) return []
  if (!end) {
    return [
      pauseOf({
        reason: 'interrupted',
        message: `${run.id} ended without recording a result.`,
        evidencePaths: [runPath]
      })
    ]
  }
  if (end.reasons.length > 0) return end.reasons.map(pauseOf)
  const message = {
    'ready-to-merge': 'The branch, plan or configuration changed after the last run finished.',
    escalated: 'The last run stopped because the plan was invalidated.',
    cancelled: 'The last run was cancelled.',
    paused: 'The last run paused.'
  }[end.outcome]
  return [pauseOf({ reason: 'stopped', message, evidencePaths: [recordRelPath('run-end', end)] })]
}

/**
 * The newest clean-up run whose work has not landed. It says why, next to a task that is
 * still ready to merge.
 */
function stoppedCleanup(records: ImplementationRecords): CleanupStateWire | undefined {
  const run = records.run.findLast((r) => r.selection.cleanup)
  if (!run) return undefined
  const started = Date.parse(run.createdAt)
  // A landing since then means this clean-up is over, or was given up.
  if (records.landing.some((l) => Date.parse(l.createdAt) >= started)) return undefined
  // So is one that a later run left behind by passing the final gate.
  const next = records.run[records.run.indexOf(run) + 1]
  const verifiedSince =
    next &&
    records.gate.some(
      (g) => g.final && g.passed && Date.parse(g.createdAt) >= Date.parse(next.createdAt)
    )
  if (verifiedSince) return undefined
  const builds = records.build.filter(
    (b) => b.cleanupFindingIds && Date.parse(b.createdAt) >= started
  )
  const wave = Number(/^W(\d+)$/.exec(builds.at(-1)?.scopeId ?? '')?.[1] ?? NaN)
  const end = records['run-end'].findLast((e) => e.runId === run.id)
  const reason = end?.reasons[0]
  return {
    wave,
    ...(builds.length > 0 ? { buildId: builds.at(-1)!.id } : {}),
    ...(reason
      ? { reason: reason.reason, message: reason.message, evidencePaths: reason.evidencePaths }
      : {
          reason: end ? 'stopped' : 'interrupted',
          message: end
            ? 'The clean-up was cancelled.'
            : `${run.id} ended without recording a result.`,
          evidencePaths: [end ? recordRelPath('run-end', end) : recordRelPath('run', run)]
        })
  }
}

/** Commits whose ancestry the caller must resolve for `GitFacts.ancestorShas`. */
export function collectRecordedCommitShas(records: ImplementationRecords): string[] {
  return [
    ...new Set([...records.landing.map((l) => l.commitSha), ...records.gate.map((g) => g.tipSha)])
  ]
}

// ── Evaluation ─────────────────────────────────────────────────────────

/** Derives status from records and git facts. Pure: reads no files and runs no commands. */
export function evaluateImplementationState(
  input: EvaluateImplementationStateInput
): ImplementationState {
  const { records, gitFacts, config, graphSha256 } = input
  const running = input.leases.some((l) => l.command === 'implement')
  const latestRun = records.run.at(-1)
  const nodes = input.graph?.subtasks ?? []
  const configHash = computeGateConfigHash(config)
  const finalConfigHash = computeFinalGateConfigHash(config)
  const unsandboxed = input.unsandboxed ?? latestRun?.unsandboxed ?? false
  const warnings = records.corrupt.map((c) => `Ignored unreadable record ${c.path}: ${c.error}`)

  const dismissed = new Set(
    records.decision.flatMap((d) => (d.kind === 'dismiss-escalation' ? [d.escalationId] : []))
  )
  const openEscalations = records.escalation
    .filter((e) => e.masterSha256 === input.masterSha256 && !dismissed.has(e.id))
    .map(
      (e): ImplementationEscalationWire => ({
        id: e.id,
        scopeId: e.scopeId,
        findingIds: e.findingIds,
        evidence: e.evidence,
        affectedHeadings: e.affectedHeadings,
        proposedPlanDelta: e.proposedPlanDelta,
        createdAt: e.createdAt
      })
    )
  const escalatedScopes = new Set(openEscalations.map((e) => e.scopeId))

  const landings = new Map<string, LandingRecord>()
  for (const node of nodes) {
    const landing = findLanding(node, records, gitFacts)
    if (landing) landings.set(node.id, landing)
    else if (records.landing.some((l) => l.scopeId === node.id)) {
      warnings.push(
        `${node.id} has a landing record, but its spec changed or its commit is not on the branch.`
      )
    }
  }

  // Waves
  const waveNumbers = [...new Set(nodes.map((n) => n.wave))].sort((a, b) => a - b)
  const finalWave = waveNumbers.at(-1)
  let earlierPassed = true
  const waves = waveNumbers.map((wave): ImplementationWaveState => {
    const scopeId = `W${wave}`
    const subtaskIds = nodes.filter((n) => n.wave === wave).map((n) => n.id)
    const isFinal = wave === finalWave
    const requiredPasses = shouldReviewWave(config, input.graph!, wave)
      ? config.integrationReviewPasses
      : []
    const tip: CheckBinding = {
      codeTreeSha: gitFacts?.tipCodeTreeSha ?? null,
      graphSha256,
      configHash: isFinal ? finalConfigHash : configHash,
      unsandboxed
    }
    const checked = evaluateChecks(records, scopeId, {
      ...tip,
      requiredCommands: requiredCheckCommands(config, isFinal)
    })
    const checks = checked.status
    const gate = inScope(records.gate, scopeId)
      .filter((g) => countsSinceCleanup(records, g))
      .at(-1)
    const allLanded = subtaskIds.every((id) => landings.has(id))
    const passed =
      gate !== undefined &&
      gate.passed &&
      allLanded &&
      !hasCorruptSince(records, 'gate', scopeId, recordNumber(gate.id)) &&
      gitFacts?.ancestorShas.has(gate.tipSha) === true &&
      new Set(gate.subtaskIds).size === subtaskIds.length &&
      subtaskIds.every((id) => gate.subtaskIds.includes(id)) &&
      requiredPasses.every((p) => gate.approvedPassIds.includes(p.id)) &&
      (!isFinal ||
        (gate.final &&
          matchesBinding(gate, tip) &&
          // Without `finalChecks`, gates of older records stay green without a covering check.
          (config.finalChecks.length > 0 ? checks === 'passed' : checks !== 'failed')))

    const lastBuild = inScope(records.build, scopeId).findLast((b) => b.status === 'completed')
    const lastFix = inScope(records.landing, scopeId).at(-1)
    const passes = evaluatePasses({
      records: {
        ...records,
        review: records.review.filter((r) => countsSinceCleanup(records, r))
      },
      scopeId,
      kind: 'integration',
      passes: requiredPasses,
      targetTrees: [passed ? gate.codeTreeSha : tip.codeTreeSha],
      // Any other commit on the tip was never seen by the earlier reviewers.
      carryOver:
        tip.codeTreeSha !== null &&
        (lastBuild?.codeTreeSha === tip.codeTreeSha ||
          (lastFix !== undefined &&
            lastFix.buildId === lastBuild?.id &&
            lastFix.codeTreeSha === tip.codeTreeSha))
    }).map(
      (badge): PassBadgeWire =>
        passed ? { ...badge, status: 'approved', openFindingCount: 0 } : badge
    )

    const status = passed
      ? 'passed'
      : !earlierPassed
        ? 'blocked'
        : allLanded
          ? 'gate-pending'
          : 'open'
    earlierPassed &&= passed
    const flaky = flakyOf(
      passed ? inScope(records.check, scopeId).find((c) => c.id === gate.checkId) : checked.record
    )
    const unacknowledged = unacknowledgedWavePaths(scopeId, records)
    return {
      wave,
      status,
      subtaskIds,
      ...(flaky.length > 0 ? { flakyChecks: flaky } : {}),
      ...(unacknowledged.length > 0 ? { unacknowledgedProtectedPaths: unacknowledged } : {}),
      // A passed gate stays valid after later waves move the tip.
      checks: passed ? (gate.checkId ? 'passed' : checks === 'stale' ? 'none' : checks) : checks,
      passes
    }
  })

  const landedSubtaskIds = nodes.filter((n) => landings.has(n.id)).map((n) => n.id)
  const readyToMerge =
    nodes.length > 0 &&
    landedSubtaskIds.length === nodes.length &&
    waves.every((w) => w.status === 'passed') &&
    openEscalations.length === 0 &&
    // It could be an open escalation, so a human has to look at it first.
    !records.corrupt.some((c) => c.kind === 'escalation')

  const pauses = running || readyToMerge ? [] : runPauses(records, openEscalations.length > 0)

  // Subtasks
  const openWave = waves.find((w) => w.status !== 'passed')
  const canStart = (node: SubtaskNode): boolean =>
    openWave?.status === 'open' &&
    openWave.wave === node.wave &&
    !landings.has(node.id) &&
    node.dependsOn.every((id) => landings.has(id))

  const subtasks = nodes.map((node): ImplementationSubtaskState => {
    const landing = landings.get(node.id)
    const builds = inScope(records.build, node.id)
    const latestBuild = builds.at(-1)
    const landedBuild = landing && builds.find((b) => b.id === landing.buildId)
    const candidate = landedBuild ?? currentBuild(builds)
    const specIsCurrent =
      !candidate?.subtaskSpecSha256 || candidate.subtaskSpecSha256 === computeSubtaskSpecSha256(node)
    if (!landing && !specIsCurrent) {
      warnings.push(`${node.id}: ${candidate!.id} was built from an older subtask spec.`)
    }

    const unacknowledged = landing ? [] : unacknowledgedPaths(node, records)
    const ownPause = pauses.find((p) => p.scopeId === node.id)
    let status: ImplementationSubtaskState['status']
    if (landing) status = 'landed'
    else if (escalatedScopes.has(node.id)) status = 'escalated'
    else if (!canStart(node)) status = 'blocked'
    else if (ownPause) status = 'paused'
    else if (builds.length === 0) status = 'ready'
    else status = running ? 'in-progress' : 'paused'
    const pause = status === 'paused' ? (ownPause ?? pauses.find((p) => !p.scopeId)) : undefined

    const attempts = [
      ...builds,
      ...inScope(records.check, node.id),
      ...inScope(records.review, node.id),
      ...(landing ? [landing] : [])
    ]
    const checked = evaluateChecks(records, node.id, {
      codeTreeSha: landing?.codeTreeSha ?? candidate?.codeTreeSha ?? null,
      graphSha256,
      configHash,
      unsandboxed
    })
    const flaky = flakyOf(checked.record)
    return {
      subtaskId: node.id,
      title: node.title,
      wave: node.wave,
      status,
      ...(latestBuild
        ? {
            latestBuildId: latestBuild.id,
            builderAgentId: latestBuild.agentId,
            checkpointTreeSha: latestBuild.treeSha
          }
        : {}),
      audit: auditStatus(candidate, specIsCurrent, unacknowledged),
      checks: checked.status,
      ...(flaky.length > 0 ? { flakyChecks: flaky } : {}),
      passes: evaluatePasses({
        records,
        scopeId: node.id,
        kind: 'code',
        passes: config.codeReviewPasses,
        targetTrees: [landing?.codeTreeSha, candidate?.codeTreeSha],
        carryOver: true
      }),
      ...(pause ? { pause } : {}),
      unacknowledgedProtectedPaths: unacknowledged,
      ...(landing ? { landedCommitSha: landing.commitSha } : {}),
      unsandboxed: attempts.some((r) => r.unsandboxed === true)
    }
  })

  if (latestRun && gitFacts && gitFacts.tipSha === null) {
    warnings.push(`Integration branch '${latestRun.branch}' does not exist.`)
  }

  const branch = latestRun?.branch ?? gitFacts?.branch
  // A run of one subtask builds that one. A wave fix or a clean-up has none left to build.
  const next =
    nodes.find((n) => n.id === latestRun?.selection.subtaskId) ??
    nodes.find((n) => n.wave === openWave?.wave && !landings.has(n.id))
  const scope = next?.id ?? `W${openWave?.wave ?? finalWave}`
  const activeBuilder =
    running && latestRun
      ? (latestRun.selection.builder ??
        config.builder.perSubtask[scope] ??
        config.builder.perWave[String(next?.wave ?? openWave?.wave ?? finalWave)] ??
        config.builder.agent)
      : undefined
  const verified = records.gate
    .filter((g) => g.final && g.passed)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .at(-1)
  const manualWork = input.graph?.manualWork
  const minorFindings = listMinorFindings(records)
  // While it runs, or once the branch is not ready, the run itself says what is going on.
  const cleanup = readyToMerge ? stoppedCleanup(records) : undefined
  return {
    started: latestRun !== undefined,
    running,
    readyToMerge,
    ...(latestRun
      ? { latestRunId: latestRun.id, baseSha: latestRun.baseSha, backend: latestRun.backend }
      : {}),
    ...(branch ? { branch } : {}),
    ...(gitFacts?.tipSha ? { tipSha: gitFacts.tipSha } : {}),
    currentWave: openWave?.wave ?? null,
    waves,
    subtasks,
    // Includes subtasks with a checkpoint to resume. Nothing new starts during an escalation.
    readySubtaskIds: openEscalations.length > 0 ? [] : nodes.filter(canStart).map((n) => n.id),
    landedSubtaskIds,
    pause: pauses[0] ?? null,
    openEscalations,
    warnings,
    ...(activeBuilder ? { activeBuilder } : {}),
    ...(verified ? { lastVerifiedCommitSha: verified.tipSha } : {}),
    ...(minorFindings.length > 0 ? { minorFindings } : {}),
    ...(cleanup && !(running && cleanup.reason === 'interrupted')
      ? { cleanup: { ...cleanup, wave: Number.isNaN(cleanup.wave) ? finalWave! : cleanup.wave } }
      : {}),
    ...(manualWork && manualWork.length > 0 ? { manualWork } : {})
  }
}
