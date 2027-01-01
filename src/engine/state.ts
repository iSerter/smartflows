import fs from 'node:fs'
import path from 'node:path'
import {
  ClarificationsArtifactSchema,
  FindingsLedgerArtifactSchema,
  MasterReviewArtifactSchema,
  NotesArtifactSchema,
  RuntimeStateSchema,
  ProposalReviewArtifactSchema,
  type InFlightRunRecord,
  type FindingsLedgerArtifact,
  type MasterReviewArtifact,
  type ProposalReviewArtifact,
  type TaskManifest
} from '../schemas/artifacts'
import type { EffectiveSmartFlowsConfig, ReviewPassConfig } from '../schemas/config'
import {
  parseMarkdownHeadings,
  validateRequiredPlanHeadings,
  type HeadingValidationResult
} from './headings'
import {
  computeActiveRequiredFindings,
  verifyFindingsLedger,
  type ActiveRequiredFinding,
  type FindingsLedgerVerificationResult
} from './findingsLedgerVerifier'
import type {
  ImplementationStateWire,
  TaskLifecycleBadge,
  WorkflowIssueWire
} from '../schemas/wireTypes'
import type { ImplementationState } from './implementation/contracts'
import { computeUnifiedDiff, readJsonIfExists, sha256FileIfExists } from './utils'

export type { TaskLifecycleBadge }

export interface PassVerificationStatus {
  passId: string
  rubric: string
  verified: boolean
  verifiedVia: 'exact_sha' | 'provenance' | 'unverified'
  verifiedOnSha256?: string
  latestReviewId?: string
  approved?: boolean
}

export interface EvaluatedTaskState {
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
  inFlightRuns: InFlightRunRecord[]
  conflict: TaskManifest['conflict'] | null
  resolution: TaskManifest['resolution'] | null
  workflowIssue?: WorkflowIssueWire
  masterPlanState: {
    exists: boolean
    diskSha256: string | null
    manifestSha256: string | null
    humanEditedOnDisk: boolean
    lastVerifiedSha256: string | null
    diffSinceLastVerified: string
    headingsCheck: HeadingValidationResult | null
    findingsLedgerCheck: FindingsLedgerVerificationResult | null
    passStatuses: PassVerificationStatus[]
    allPassesVerifiedOnLatestAgentRevision: boolean
  }
  activeRequiredFindings: ActiveRequiredFinding[]
  canApproveDirectly: boolean
  requiresStaleBriefAckForApprove: boolean
  canSplit: boolean
  /** Only set when an implementation state was supplied, like `canImplement`. */
  implementation?: ImplementationStateWire
  /**
   * Whether `implement` may start on this plan. `APPROVED_AUTO` never qualifies. Says
   * nothing about remaining work or a command that is already running.
   */
  canImplement?: boolean
  /** Next deterministic step for `smartflows run <slug>` (or `pause` at human gate). */
  nextRunStep:
    | { action: 'plan_batch' }
    | { action: 'implement' }
    | { action: 'pause'; reason: string }
    | { action: 'done'; reason: string }
}

/** An open task whose workflow is unavailable is never ready to merge. */
export function gateReadyToMerge(
  implementation: ImplementationState,
  workflowIssue: WorkflowIssueWire | undefined,
  closed: boolean
): ImplementationState {
  return workflowIssue && !closed ? { ...implementation, readyToMerge: false } : implementation
}

/**
 * Pure artifact-and-hash readiness evaluator (§3.3 — zero mutable stage cursor).
 */
export function evaluateTaskState(params: {
  taskDir: string
  manifest: TaskManifest
  config: EffectiveSmartFlowsConfig
  /** Evaluated against the master plan on disk and live leases only. */
  implementation?: ImplementationState
  workflowIssue?: WorkflowIssueWire
}): EvaluatedTaskState {
  const { taskDir, manifest, config, implementation, workflowIssue } = params
  const activeWorkflowIssue = !manifest.resolution ? workflowIssue : undefined
  const briefAbs = path.join(taskDir, manifest.brief.path)
  const currentBriefSha256 = sha256FileIfExists(briefAbs)
  const effectiveBriefSha = currentBriefSha256 ?? manifest.brief.sha256

  // Collect stale-brief flags across active proposals, reviews, and master plan (§3.4.2)
  const staleArtifactIds: string[] = []
  for (const s of manifest.proposals) {
    if (s.status === 'active' && s.briefSha256 !== effectiveBriefSha) {
      staleArtifactIds.push(s.id)
    }
  }
  for (const sr of manifest.proposalReviews) {
    if (sr.briefSha256 !== effectiveBriefSha) {
      staleArtifactIds.push(sr.id)
    }
  }
  if (manifest.masterPlan && manifest.masterPlan.briefSha256 !== effectiveBriefSha) {
    staleArtifactIds.push('02-master-plan.md')
  }

  // Clarifications check
  let unansweredClarificationsCount = 0
  if (manifest.clarifications) {
    const clar = readJsonIfExists(
      path.join(taskDir, manifest.clarifications.path),
      ClarificationsArtifactSchema
    )
    if (clar) {
      unansweredClarificationsCount = clar.questions.filter(
        (q) => !q.answer || !q.answer.trim()
      ).length
    }
  }

  // Runtime in-flight runs
  const runtime = readJsonIfExists(
    path.join(taskDir, '.smartflows', 'runtime.json'),
    RuntimeStateSchema
  )
  const inFlightRuns = runtime?.inFlight ?? []

  // Load canonical review & findings ledger records
  const proposalReviews: ProposalReviewArtifact[] = []
  for (const rec of manifest.proposalReviews) {
    const parsed = readJsonIfExists(path.join(taskDir, rec.jsonPath), ProposalReviewArtifactSchema)
    if (parsed) proposalReviews.push(parsed)
  }
  const masterReviews: MasterReviewArtifact[] = []
  for (const rec of manifest.masterReviews) {
    const parsed = readJsonIfExists(path.join(taskDir, rec.jsonPath), MasterReviewArtifactSchema)
    if (parsed) masterReviews.push(parsed)
  }

  const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
  const ledger: FindingsLedgerArtifact | null = manifest.masterPlan
    ? readJsonIfExists(path.join(taskDir, manifest.masterPlan.findingsLedgerPath), FindingsLedgerArtifactSchema)
    : readJsonIfExists(path.join(taskDir, 'data', '02-findings-ledger.json'), FindingsLedgerArtifactSchema)

  const { required: activeRequiredFindings } = computeActiveRequiredFindings({
    manifest,
    proposalReviews,
    masterReviews
  })

  // Evaluate 02-master-plan.md on disk (live IDE edits + heading + findings ledger + pass provenance)
  const masterRel = manifest.masterPlan?.path ?? '02-master-plan.md'
  const masterAbs = path.join(taskDir, masterRel)
  const diskMasterSha256 = sha256FileIfExists(masterAbs)
  const masterText = diskMasterSha256 ? fs.readFileSync(masterAbs, 'utf-8') : null
  const manifestMasterSha = manifest.masterPlan?.sha256 ?? null

  const humanEditedOnDisk = Boolean(
    diskMasterSha256 &&
      (!manifestMasterSha ||
        diskMasterSha256 !== manifestMasterSha ||
        manifest.masterPlan?.lastAuthor === 'human')
  )

  const headingsCheck = masterText ? validateRequiredPlanHeadings(masterText) : null
  const parsedHeadings = headingsCheck?.parsedHeadings ?? (masterText ? parseMarkdownHeadings(masterText) : [])
  const findingsLedgerCheck = masterText
    ? verifyFindingsLedger({
        entries: ledger?.entries ?? [],
        requiredFindings: activeRequiredFindings,
        parsedMasterHeadings: parsedHeadings,
        notes
      })
    : null

  // Compute pass verification statuses against latest agent-verified SHA (or disk SHA)
  const baselineAgentSha = findLatestAgentMasterSha(manifest) ?? diskMasterSha256
  const rawPassStatuses = evaluatePassProvenance({
    passes: config.planning.masterReviewPasses,
    manifest,
    masterReviews,
    ledger,
    targetAgentSha256: baselineAgentSha
  })
  const passStatuses: PassVerificationStatus[] = activeWorkflowIssue
    ? rawPassStatuses.map((p) => ({
        ...p,
        verified: false,
        verifiedVia: 'unverified' as const,
        verifiedOnSha256: undefined
      }))
    : rawPassStatuses

  const allPassesVerified =
    !activeWorkflowIssue &&
    passStatuses.every((p) => p.verified) &&
    Boolean(headingsCheck?.ok) &&
    Boolean(findingsLedgerCheck?.ok)

  const lastVerifiedSha256 = findLastFullyVerifiedSha({
    passes: config.planning.masterReviewPasses,
    manifest,
    masterReviews,
    ledger
  })

  let diffSinceLastVerified = ''
  if (masterText && lastVerifiedSha256 && diskMasterSha256 && diskMasterSha256 !== lastVerifiedSha256) {
    const baselineEntry = manifest.masterPlan?.history.find((h) => h.sha256 === lastVerifiedSha256)
    if (baselineEntry) {
      const histAbs = path.join(taskDir, baselineEntry.historyPath)
      if (fs.existsSync(histAbs)) {
        const oldText = fs.readFileSync(histAbs, 'utf-8')
        diffSinceLastVerified = computeUnifiedDiff(
          `02-master-plan.md (verified ${lastVerifiedSha256.slice(0, 8)})`,
          oldText,
          `02-master-plan.md (current ${diskMasterSha256.slice(0, 8)})`,
          masterText
        )
      }
    }
  }

  const activeProposals = manifest.proposals.filter((s) => s.status === 'active')
  const inactiveProposals = manifest.proposals.filter((s) => s.status === 'inactive')

  const isApprovedOnCurrentDisk = Boolean(
    manifest.approval &&
      diskMasterSha256 &&
      manifest.approval.approvedSha256 === diskMasterSha256
  )

  const isHumanApproved = Boolean(
    isApprovedOnCurrentDisk && manifest.approval?.status === 'APPROVED'
  )

  const isSplitCurrent = Boolean(
    manifest.taskGraph &&
      diskMasterSha256 &&
      manifest.taskGraph.approvedMasterSha256 === diskMasterSha256
  )

  const gatedImplementation: ImplementationState | undefined = implementation
    ? gateReadyToMerge(implementation, workflowIssue, Boolean(manifest.resolution))
    : undefined

  const openEscalations = gatedImplementation?.openEscalations ?? []
  // `implementation.running` already accounts for live `implement` leases, so any entry
  // still listed while it is false belongs to a dead process.
  const otherRunsInFlight = gatedImplementation
    ? inFlightRuns.some((r) => r.command !== 'implement')
    : inFlightRuns.length > 0

  // Determine badge
  let badge: TaskLifecycleBadge
  if (gatedImplementation?.running && !manifest.resolution) {
    badge = 'IMPLEMENTING'
  } else if (otherRunsInFlight && !manifest.resolution) {
    badge = 'RUNNING'
  } else if (manifest.resolution) {
    badge = manifest.resolution.status
  } else if (manifest.conflict) {
    badge = 'CONFLICT'
  } else if (unansweredClarificationsCount > 0) {
    badge = 'NEEDS_CLARIFICATION'
  } else if (openEscalations.length > 0) {
    badge = 'PLAN_INVALIDATED'
  } else if (isSplitCurrent && isApprovedOnCurrentDisk) {
    badge = gatedImplementation?.readyToMerge
      ? 'READY_TO_MERGE'
      : gatedImplementation?.started
        ? 'IMPLEMENTATION_PAUSED'
        : 'SPLIT_COMPLETE'
  } else if (isApprovedOnCurrentDisk) {
    badge = 'APPROVED'
  } else if (diskMasterSha256 && humanEditedOnDisk && headingsCheck?.ok && findingsLedgerCheck?.ok) {
    badge = 'HUMAN_EDITED_DIFF_READY'
  } else if (diskMasterSha256 && allPassesVerified) {
    badge = 'MASTER_VERIFIED'
  } else if (diskMasterSha256) {
    badge = 'MASTER_NEEDS_REVISION'
  } else if (activeProposals.length > 0) {
    badge = 'WORKBENCH_READY'
  } else {
    badge = 'NEW'
  }

  const canApproveDirectly = Boolean(
    !activeWorkflowIssue &&
      !manifest.resolution &&
      !manifest.conflict &&
      diskMasterSha256 &&
      headingsCheck?.ok &&
      findingsLedgerCheck?.ok &&
      (allPassesVerified || humanEditedOnDisk)
  )

  const requiresStaleBriefAckForApprove = staleArtifactIds.length > 0

  const canSplit = Boolean(
    !activeWorkflowIssue &&
      !manifest.resolution &&
      !manifest.conflict &&
      diskMasterSha256 &&
      isApprovedOnCurrentDisk &&
      (isHumanApproved || config.planning.synthesis.allowAutoApproveForSplit)
  )

  const canImplement = Boolean(
    !activeWorkflowIssue &&
      config.implementation.enabled &&
      !manifest.resolution &&
      !manifest.conflict &&
      isSplitCurrent &&
      isHumanApproved &&
      openEscalations.length === 0
  )

  // Stateless convergence step for `smartflows run <slug>`
  let nextRunStep: EvaluatedTaskState['nextRunStep']
  if (manifest.resolution?.status === 'COMPLETED') {
    nextRunStep = { action: 'done', reason: 'Task marked completed by human.' }
  } else if (manifest.resolution?.status === 'CANCELLED') {
    nextRunStep = { action: 'done', reason: 'Task cancelled by human.' }
  } else if (activeWorkflowIssue) {
    nextRunStep = {
      action: 'pause',
      reason: activeWorkflowIssue.reason
    }
  } else if (manifest.conflict) {
    nextRunStep = {
      action: 'pause',
      reason: `CAS conflict detected on ${manifest.conflict.target}; resolve conflict first.`
    }
  } else if (unansweredClarificationsCount > 0) {
    nextRunStep = {
      action: 'pause',
      reason: `Paused at Clarify Gate (${unansweredClarificationsCount} unanswered question(s)).`
    }
  } else if (openEscalations.length > 0) {
    const raised = openEscalations.map((e) => `${e.id} (${e.scopeId})`).join(', ')
    nextRunStep = {
      action: 'pause',
      reason: `Plan invalidated by ${raised}; revise the master plan or dismiss the escalation.`
    }
  } else if (activeProposals.length === 0) {
    nextRunStep = { action: 'plan_batch' }
  } else if (
    gatedImplementation &&
    config.implementation.enabled &&
    isSplitCurrent &&
    isApprovedOnCurrentDisk
  ) {
    nextRunStep = nextImplementationStep(gatedImplementation, canImplement)
  } else if (isSplitCurrent && isApprovedOnCurrentDisk) {
    nextRunStep = { action: 'done', reason: 'Master plan approved and decomposed into subtask DAG.' }
  } else {
    nextRunStep = {
      action: 'pause',
      reason: 'Paused at Planning Workbench awaiting human direction or approval.'
    }
  }

  return {
    slug: manifest.slug,
    badge,
    currentBriefSha256,
    briefChangedSinceManifest: Boolean(
      currentBriefSha256 && currentBriefSha256 !== manifest.brief.sha256
    ),
    staleArtifactIds,
    hasStaleArtifacts: staleArtifactIds.length > 0,
    activeProposalCount: activeProposals.length,
    inactiveProposalCount: inactiveProposals.length,
    proposalReviewCount: manifest.proposalReviews.length,
    unansweredClarificationsCount,
    inFlightRuns,
    conflict: manifest.conflict ?? null,
    resolution: manifest.resolution ?? null,
    ...(activeWorkflowIssue ? { workflowIssue: activeWorkflowIssue } : {}),
    masterPlanState: {
      exists: Boolean(diskMasterSha256),
      diskSha256: diskMasterSha256,
      manifestSha256: manifestMasterSha,
      humanEditedOnDisk,
      lastVerifiedSha256,
      diffSinceLastVerified,
      headingsCheck,
      findingsLedgerCheck,
      passStatuses,
      allPassesVerifiedOnLatestAgentRevision: allPassesVerified
    },
    activeRequiredFindings,
    canApproveDirectly,
    requiresStaleBriefAckForApprove,
    canSplit,
    ...(gatedImplementation ? { implementation: gatedImplementation, canImplement } : {}),
    nextRunStep
  }
}

/** Step after an approved, current split, once conflicts and escalations are ruled out. */
function nextImplementationStep(
  implementation: ImplementationState,
  canImplement: boolean
): EvaluatedTaskState['nextRunStep'] {
  if (implementation.running) {
    return { action: 'pause', reason: 'An implementation run is already in progress.' }
  }
  if (implementation.readyToMerge) {
    return { action: 'done', reason: 'Implementation verified and ready to merge.' }
  }
  if (!canImplement) {
    return {
      action: 'pause',
      reason: 'Implementation needs a human approval; this plan was approved automatically.'
    }
  }
  const { pause } = implementation
  // A crashed run left nothing for a human to decide, so it simply continues.
  if (!pause || pause.reason === 'interrupted') return { action: 'implement' }
  return { action: 'pause', reason: `Implementation paused (${pause.reason}): ${pause.message}` }
}

function findLatestAgentMasterSha(manifest: TaskManifest): string | null {
  if (!manifest.masterPlan) return null
  if (manifest.masterPlan.lastAuthor === 'agent') return manifest.masterPlan.sha256
  const agentHist = [...manifest.masterPlan.history]
    .reverse()
    .find((h) => h.author === 'agent')
  return agentHist?.sha256 ?? manifest.masterPlan.sha256
}

/**
 * Evaluates ordered `masterReviewPasses[]` provenance validity (§3.3 item 4):
 * - Pass P_j is `exact_sha` verified if an approved review for `passId === P_j.id`
 *   and `rubric === P_j.rubric` exists on `targetAgentSha256`.
 * - Pass P_j (j < k) is `provenance` verified if it was approved on an earlier
 *   revision `sha_j` in `masterPlan.history`, AND every subsequent revision after
 *   `sha_j` up to `targetAgentSha256` has a `revisionCause` triggered by a later
 *   pass `P_k` (k >= j + 1) whose review matches `P_k`'s `rubric` and whose
 *   blocking findings are 100% present in `02-findings-ledger.json`.
 */
export function evaluatePassProvenance(params: {
  passes: ReviewPassConfig[]
  manifest: TaskManifest
  masterReviews: MasterReviewArtifact[]
  ledger: FindingsLedgerArtifact | null
  targetAgentSha256: string | null
}): PassVerificationStatus[] {
  const { passes, manifest, masterReviews, ledger, targetAgentSha256 } = params
  if (passes.length === 0) return []
  if (!targetAgentSha256) {
    return passes.map((p) => ({
      passId: p.id,
      rubric: p.rubric,
      verified: false,
      verifiedVia: 'unverified'
    }))
  }

  const passIndexById = new Map<string, number>(passes.map((p, idx) => [p.id, idx]))
  const ledgerIds = new Set((ledger?.entries ?? []).map((e) => e.findingId))
  const reviewsById = new Map<string, MasterReviewArtifact>(masterReviews.map((r) => [r.id, r]))
  const history = manifest.masterPlan?.history ?? []

  return passes.map((pass, passIdx) => {
    const passReviews = masterReviews.filter(
      (r) => r.passId === pass.id && r.rubric === pass.rubric
    )
    const exact = [...passReviews]
      .reverse()
      .find((r) => r.targetSha256 === targetAgentSha256 && r.approved)
    if (exact) {
      return {
        passId: pass.id,
        rubric: pass.rubric,
        verified: true,
        verifiedVia: 'exact_sha',
        verifiedOnSha256: exact.targetSha256,
        latestReviewId: exact.id,
        approved: true
      }
    }

    // Check provenance validity across ordered history revisions
    const approvedEarlier = [...passReviews].reverse().find((r) => r.approved)
    if (approvedEarlier && history.length > 0) {
      const startHistIdx = history.findIndex((h) => h.sha256 === approvedEarlier.targetSha256)
      const endHistIdx = history.findIndex((h) => h.sha256 === targetAgentSha256)
      if (startHistIdx >= 0 && endHistIdx > startHistIdx) {
        let provenanceIntact = true
        for (let i = startHistIdx + 1; i <= endHistIdx; i++) {
          const revEntry = history[i]!
          if (!revEntry.revisionCause) {
            provenanceIntact = false
            break
          }
          const causePassIdx = passIndexById.get(revEntry.revisionCause.passId)
          if (causePassIdx === undefined || causePassIdx <= passIdx) {
            provenanceIntact = false
            break
          }
          const causeReview = reviewsById.get(revEntry.revisionCause.reviewId)
          const causePass = passes[causePassIdx]!
          if (
            !causeReview ||
            causeReview.rubric !== causePass.rubric ||
            (causeReview.passId !== undefined && causeReview.passId !== causePass.id)
          ) {
            provenanceIntact = false
            break
          }
          const allCauseFindingsInLedger = causeReview.blockingIssues
            .filter((b) => b.severity === 'BLOCKER' || b.severity === 'MAJOR')
            .every((b) => ledgerIds.has(b.id))
          if (!allCauseFindingsInLedger) {
            provenanceIntact = false
            break
          }
        }

        if (provenanceIntact) {
          return {
            passId: pass.id,
            rubric: pass.rubric,
            verified: true,
            verifiedVia: 'provenance',
            verifiedOnSha256: approvedEarlier.targetSha256,
            latestReviewId: approvedEarlier.id,
            approved: true
          }
        }
      }
    }

    const latest = passReviews.at(-1)
    return {
      passId: pass.id,
      rubric: pass.rubric,
      verified: false,
      verifiedVia: 'unverified',
      ...(latest
        ? {
            latestReviewId: latest.id,
            approved: latest.approved,
            verifiedOnSha256: latest.targetSha256
          }
        : {})
    }
  })
}

function findLastFullyVerifiedSha(params: {
  passes: ReviewPassConfig[]
  manifest: TaskManifest
  masterReviews: MasterReviewArtifact[]
  ledger: FindingsLedgerArtifact | null
}): string | null {
  if (!params.manifest.masterPlan) return null
  if (params.passes.length === 0) {
    return findLatestAgentMasterSha(params.manifest)
  }
  const candidates = [
    params.manifest.masterPlan.sha256,
    ...[...params.manifest.masterPlan.history].reverse().map((h) => h.sha256)
  ]
  const seen = new Set<string>()
  for (const sha of candidates) {
    if (seen.has(sha)) continue
    seen.add(sha)
    const statuses = evaluatePassProvenance({
      ...params,
      targetAgentSha256: sha
    })
    if (statuses.every((s) => s.verified)) return sha
  }
  return null
}
