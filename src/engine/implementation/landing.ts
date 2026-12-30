import path from 'node:path'
import type { TaskGraphArtifact } from '../../schemas/artifacts'
import type { LandingRecord } from '../../schemas/implementation'
import { loadManifest, withTaskLock } from '../locks'
import { sha256FileIfExists } from '../utils'
import type { ActivitySink } from './activity'
import type { GateFailure, GateOutcome, Lander, LandingRequest, RunContext } from './contracts'
import { matchPathGlob } from './diffAudit'
import { GitSigningError, type HardenedGit, type TrailerCommit } from './gitPlumbing'
import { computeSubtaskSpecSha256 } from './hashing'
import {
  IntegrationWorktree,
  branchDiverged,
  withLandingLock,
  type IntegrationTarget
} from './integrationBranch'
import {
  loadImplementationRecords,
  readStopRequest,
  recordRelPath,
  writeImplementationRecord,
  type WrittenRecord
} from './records'

const MAX_TIP_MOVES = 5

/** Points at which a crash leaves a different state. Tests stop the landing there. */
export type LandingStep = 'commit-created' | 'branch-updated' | 'worktree-updated'

export interface CreateLanderOptions {
  git: HardenedGit
  taskDir: string
  tasksDir: string
  target: IntegrationTarget
  /** Manifests and lockfiles (paths or globs), from `implementation.setup.cacheKeyFiles`. */
  keyFiles: string[]
  onStep?: (step: LandingStep) => void
  /** Display only. */
  activity?: ActivitySink
}

/** Reads approval, task graph and stop request from disk, as they are right now. */
export async function checkRunIsCurrent(
  taskDir: string,
  ctx: Pick<RunContext, 'graphSha256' | 'masterSha256'>
): Promise<GateOutcome> {
  const fail = (reason: GateFailure['reason'], message: string): GateFailure => ({
    ok: false,
    reason,
    message,
    evidencePaths: [],
    repairable: false
  })
  return withTaskLock(taskDir, () => {
    if (readStopRequest(taskDir)) return fail('stopped', 'A stop was requested.')
    const { approval, taskGraph, masterPlan, resolution } = loadManifest(taskDir)
    if (resolution) return fail('approval-changed', 'The task was closed during the build.')
    if (
      approval?.status !== 'APPROVED' ||
      approval.approvedSha256 !== ctx.masterSha256 ||
      !masterPlan ||
      sha256FileIfExists(path.join(taskDir, masterPlan.path)) !== ctx.masterSha256
    ) {
      return fail('approval-changed', 'The approved Master Plan changed during the build.')
    }
    if (
      taskGraph?.sha256 !== ctx.graphSha256 ||
      sha256FileIfExists(path.join(taskDir, taskGraph.path)) !== ctx.graphSha256
    ) {
      return fail('approval-changed', 'The task graph changed during the build.')
    }
    return { ok: true }
  })
}

type Landed = GateOutcome<{ record: LandingRecord; recordPath: string }>

export function createLander(opts: CreateLanderOptions): Lander {
  return {
    land: (req) =>
      withLandingLock({ taskDir: opts.taskDir, slug: req.ctx.slug, signal: req.ctx.signal }, () =>
        landLocked(opts, req)
      )
  }
}

async function landLocked(opts: CreateLanderOptions, req: LandingRequest): Promise<Landed> {
  const { git, taskDir, target } = opts
  const { ctx, item, build, candidate } = req

  const existing = await findLandedBuild(opts, item.scopeId, build.id)
  if (existing) return existing

  for (let attempt = 0; attempt < MAX_TIP_MOVES; attempt++) {
    ctx.signal.throwIfAborted()
    opts.activity?.set(item.scopeId, 'landing')
    const before = await checkRunIsCurrent(taskDir, ctx)
    if (!before.ok) return before

    const tipSha = await git.resolveCommit(target.ref)
    if (!tipSha) return branchDiverged(`Branch '${target.branch}' was deleted.`)
    if (!(await git.isAncestor(candidate.baseCommitSha, tipSha))) {
      return branchDiverged(
        `Branch '${target.branch}' no longer contains ${candidate.baseCommitSha}, which ${item.scopeId} was built on.`
      )
    }
    const worktree = target.worktreeDir
      ? await IntegrationWorktree.open(git, target.worktreeDir, opts.tasksDir)
      : null
    const clean = await worktree?.ensureClean(tipSha, target.baseSha)
    if (clean && !clean.ok) return clean

    const prepared = await rebaseOntoTip(opts, req, tipSha)
    if (!prepared.ok) return prepared
    const { treeSha, codeTreeSha, tipTreeSha, rebased, reviewCarriedOver } = prepared

    // The checks may have taken minutes.
    const after = await checkRunIsCurrent(taskDir, ctx)
    if (!after.ok) return after
    ctx.signal.throwIfAborted()
    opts.activity?.set(item.scopeId, 'landing')

    const writeRecord = async (commitSha: string, noOp: boolean): Promise<Landed> => {
      const written = await writeImplementationRecord(taskDir, 'landing', {
        scopeId: item.scopeId,
        kind: item.kind,
        runId: ctx.runId,
        buildId: build.id,
        parentSha: tipSha,
        commitSha,
        treeSha,
        codeTreeSha,
        patchId: noOp ? null : await git.stablePatchId(tipTreeSha, treeSha),
        subtaskSpecSha256: item.subtaskSpecSha256,
        rebased,
        reviewCarriedOver,
        hotFiles: build.audit?.hot ?? [],
        ...(noOp ? { noOp: true } : {}),
        ...(build.unsandboxed ? { unsandboxed: true } : {})
      })
      return { ok: true, record: written.record, recordPath: written.path }
    }
    // A subtask always gets its commit, because state and recovery read its trailers.
    if (item.kind === 'integration-fix' && treeSha === tipTreeSha) {
      opts.onStep?.('worktree-updated')
      return writeRecord(tipSha, true)
    }

    let commitSha: string
    try {
      commitSha = await git.commitTree({
        treeSha,
        parentSha: tipSha,
        message: req.message,
        trailers: {
          scopeId: item.scopeId,
          buildId: build.id,
          subtaskSpecSha256: item.subtaskSpecSha256
        }
      })
    } catch (err) {
      if (!(err instanceof GitSigningError)) throw err
      return {
        ok: false,
        reason: 'hook-blocked',
        message: `${err.message}\nSmartFlows never creates unsigned commits while commit.gpgSign is on. Unlock your signing key, then resume.`,
        evidencePaths: [],
        repairable: false
      }
    }
    opts.onStep?.('commit-created')

    // Someone may have edited the worktree during the checks.
    const stillClean = await worktree?.ensureClean(tipSha, target.baseSha)
    if (stillClean && !stillClean.ok) return stillClean
    const updated = await git.updateRef(target.ref, commitSha, tipSha)
    if (!updated.ok) {
      if (updated.currentSha && (await git.isAncestor(tipSha, updated.currentSha))) continue
      return branchDiverged(`The history of branch '${target.branch}' was rewritten during landing.`)
    }
    opts.onStep?.('branch-updated')
    await worktree?.fastForward(tipSha, commitSha)
    opts.onStep?.('worktree-updated')

    return writeRecord(commitSha, false)
  }
  return branchDiverged(`Branch '${target.branch}' kept moving while ${item.scopeId} was landing.`)
}

/** The verified tree itself on an unmoved tip; otherwise a merge that passed the gates again. */
async function rebaseOntoTip(
  opts: CreateLanderOptions,
  req: LandingRequest,
  tipSha: string
): Promise<
  GateOutcome<{
    treeSha: string
    codeTreeSha: string
    tipTreeSha: string
    rebased: boolean
    reviewCarriedOver: boolean
  }>
> {
  const { git } = opts
  const { candidate } = req
  const tipTreeSha = await git.treeOf(tipSha)
  if (tipSha === candidate.baseCommitSha) {
    const { treeSha, codeTreeSha } = candidate
    return { ok: true, treeSha, codeTreeSha, tipTreeSha, rebased: false, reviewCarriedOver: false }
  }

  const checkpoint = await git.resolveCommit(candidate.checkpointRef)
  if (!checkpoint || (await git.treeOf(checkpoint)) !== candidate.treeSha) {
    throw new Error(`Checkpoint ${candidate.checkpointRef} does not hold the verified tree`)
  }
  const merged = await git.mergeTreeWrite(tipSha, checkpoint)
  if (!merged.ok) {
    return {
      ok: false,
      reason: 'rebase-conflict',
      message: `${req.item.scopeId} conflicts with work that landed after it started: ${merged.conflictedPaths.join(', ')}`,
      evidencePaths: [],
      repairable: false
    }
  }

  let { treeSha } = merged
  let codeTreeSha = await git.computeCodeTreeSha(treeSha, opts.tasksDir)
  // Only task artifacts moved the branch, so every gate already saw exactly this code.
  if (codeTreeSha === candidate.codeTreeSha) {
    return { ok: true, treeSha, codeTreeSha, tipTreeSha, rebased: true, reviewCarriedOver: true }
  }

  const [built, combined] = [await git.listTree(candidate.treeSha), await git.listTree(treeSha)]
  const setupChanged = [...new Set([...built.keys(), ...combined.keys()])].some(
    (p) =>
      built.get(p)?.sha !== combined.get(p)?.sha &&
      opts.keyFiles.some((pattern) => p === pattern || matchPathGlob(pattern, p))
  )
  const recheck = await req.gates.recheck({ baseTreeSha: tipTreeSha, treeSha, setupChanged })
  if (!recheck.ok) return recheck
  if (recheck.treeSha !== treeSha) {
    treeSha = recheck.treeSha
    codeTreeSha = await git.computeCodeTreeSha(treeSha, opts.tasksDir)
  }

  const reviewCarriedOver =
    (await git.stablePatchId(candidate.baseTreeSha, candidate.treeSha)) ===
    (await git.stablePatchId(tipTreeSha, treeSha))
  if (!reviewCarriedOver) {
    const review = await req.gates.rereview({ baseTreeSha: tipTreeSha, treeSha })
    if (!review.ok) return review
  }
  return { ok: true, treeSha, codeTreeSha, tipTreeSha, rebased: true, reviewCarriedOver }
}

// ── Crash recovery ─────────────────────────────────────────────────────

/** A commit of this build may exist without a record, or with one the caller has not read. */
async function findLandedBuild(
  opts: CreateLanderOptions,
  scopeId: string,
  buildId: string
): Promise<Landed | null> {
  const { git, target } = opts
  const tipSha = await git.resolveCommit(target.ref)
  if (!tipSha || !(await git.isAncestor(target.baseSha, tipSha))) return null
  const records = loadImplementationRecords(opts.taskDir)
  // A landing without a commit leaves only its record.
  const known = records.landing.findLast((l) => l.scopeId === scopeId && l.buildId === buildId)
  if (known && (await git.isAncestor(known.commitSha, tipSha))) {
    return { ok: true, record: known, recordPath: recordRelPath('landing', known) }
  }
  const commit = (await git.listTrailerCommits(target.baseSha, tipSha)).findLast(
    (c) => c.scopeId === scopeId && c.buildId === buildId
  )
  if (!commit) return null
  const written = await recoverCommit(opts, records, commit)
  if (typeof written === 'string') return branchDiverged(written)
  return { ok: true, record: written.record, recordPath: written.path }
}

async function recoverCommit(
  opts: Pick<CreateLanderOptions, 'git' | 'taskDir' | 'tasksDir'>,
  records: ReturnType<typeof loadImplementationRecords>,
  commit: TrailerCommit
): Promise<WrittenRecord<'landing'> | string> {
  const { git } = opts
  const { scopeId, buildId, commitSha, parentSha, treeSha } = commit
  const build = records.build.find((b) => b.scopeId === scopeId && b.id === buildId)
  const describe = `Commit ${commitSha} claims to land ${scopeId} (${buildId}), but`
  if (!build) return `${describe} there is no record of that build.`
  if (build.subtaskSpecSha256 !== commit.subtaskSpecSha256) {
    return `${describe} its subtask spec does not match the build record.`
  }
  if (!parentSha) return `${describe} it has no parent commit.`
  return writeImplementationRecord(opts.taskDir, 'landing', {
    scopeId,
    kind: /^W\d+$/.test(scopeId) && commit.subtaskSpecSha256 === null ? 'integration-fix' : 'subtask',
    runId: build.runId,
    buildId,
    parentSha,
    commitSha,
    treeSha,
    codeTreeSha: await git.computeCodeTreeSha(treeSha, opts.tasksDir),
    patchId: await git.stablePatchId(await git.treeOf(parentSha), treeSha),
    subtaskSpecSha256: commit.subtaskSpecSha256,
    rebased: parentSha !== build.baseCommitSha,
    hotFiles: build.audit?.hot ?? [],
    recovered: true,
    ...(build.unsandboxed ? { unsandboxed: true } : {})
  })
}

/**
 * Rebuilds landing records lost in a crash from the commit trailers on the branch. Run it
 * before evaluating state, so a landed subtask is never built again.
 */
export async function recoverLandings(
  opts: Pick<CreateLanderOptions, 'git' | 'taskDir' | 'tasksDir' | 'target'> & {
    slug: string
    graph: TaskGraphArtifact
    signal?: AbortSignal
  }
): Promise<{ recovered: LandingRecord[]; warnings: string[] }> {
  const { git, taskDir, target } = opts
  const recovered: LandingRecord[] = []
  const warnings: string[] = []
  await withLandingLock({ taskDir, slug: opts.slug, signal: opts.signal }, async () => {
    const tipSha = await git.resolveCommit(target.ref)
    if (!tipSha || !(await git.isAncestor(target.baseSha, tipSha))) return
    const specs = new Map(opts.graph.subtasks.map((t) => [t.id, computeSubtaskSpecSha256(t)]))
    const records = loadImplementationRecords(taskDir)
    for (const commit of await git.listTrailerCommits(target.baseSha, tipSha)) {
      // A landing without a commit names this commit too, but another build.
      const recorded = records.landing.some(
        (l) =>
          l.commitSha === commit.commitSha &&
          l.scopeId === commit.scopeId &&
          l.buildId === commit.buildId
      )
      if (recorded) continue
      if (commit.subtaskSpecSha256 && specs.get(commit.scopeId) !== commit.subtaskSpecSha256) {
        warnings.push(
          `Commit ${commit.commitSha} landed an earlier version of ${commit.scopeId}, so it was not counted.`
        )
        continue
      }
      const written = await recoverCommit(opts, records, commit)
      if (typeof written === 'string') warnings.push(written)
      else recovered.push(written.record)
    }
    if (target.worktreeDir) {
      // Finishes a fast-forward that the crash interrupted.
      const worktree = await IntegrationWorktree.open(git, target.worktreeDir, opts.tasksDir)
      const clean = await worktree.ensureClean(tipSha, target.baseSha)
      if (!clean.ok) warnings.push(clean.message)
    }
  })
  return { recovered, warnings }
}
