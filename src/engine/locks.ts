import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  RuntimeStateSchema,
  TaskManifestSchema,
  type CommandKind,
  type DecisionsArtifact,
  type InFlightRunRecord,
  type FindingsLedgerArtifact,
  type RevisionCause,
  type RuntimeState,
  type TaskManifest
} from '../schemas/artifacts'
import type { WorkflowChoice } from '../schemas/workflowLayers'
import { getProcessStartTime, isProcessOwnerAlive } from './processIdentity'
import { renderDecisionSummaryMarkdown, renderFindingsLedgerMarkdown } from './renderers'
import {
  pad2,
  readJsonFile,
  readJsonIfExists,
  sha256FileIfExists,
  sha256Text,
  writeJsonAtomic,
  writeTextAtomic
} from './utils'

interface TaskLockMetadata {
  pid: number
  processStartTime: string
  acquiredAt: string
}

/**
 * Short-lived task metadata mutex (`tasks/<slug>/.smartflows/task.lock`).
 * Held for milliseconds ONLY while allocating sequential IDs, updating
 * `runtime.json -> inFlight[]`, performing CAS checks, and committing `manifest.json`.
 */
export async function withTaskLock<T>(
  taskDir: string,
  fn: () => Promise<T> | T,
  opts?: { timeoutMs?: number; pollMs?: number }
): Promise<T> {
  const runtimeDir = path.join(taskDir, '.smartflows')
  fs.mkdirSync(runtimeDir, { recursive: true })
  const lockPath = path.join(runtimeDir, 'task.lock')
  const timeoutMs = opts?.timeoutMs ?? 15_000
  const pollMs = opts?.pollMs ?? 40
  const deadline = Date.now() + timeoutMs
  const myStart = getProcessStartTime(process.pid) ?? ''

  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx', 0o600)
      const meta: TaskLockMetadata = {
        pid: process.pid,
        processStartTime: myStart,
        acquiredAt: new Date().toISOString()
      }
      try {
        fs.writeFileSync(fd, JSON.stringify(meta), 'utf-8')
      } finally {
        fs.closeSync(fd)
      }
      break
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err
      // Check if lock holder died
      try {
        const raw = fs.readFileSync(lockPath, 'utf-8')
        const meta = JSON.parse(raw) as TaskLockMetadata
        if (!isProcessOwnerAlive(meta.pid, meta.processStartTime)) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        try {
          const st = fs.statSync(lockPath)
          if (Date.now() - st.mtimeMs > 3000) {
            fs.unlinkSync(lockPath)
            continue
          }
        } catch {
          continue
        }
      }

      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for short metadata lock ${lockPath}`)
      }
      await new Promise((r) => setTimeout(r, pollMs))
    }
  }

  try {
    return await fn()
  } finally {
    try {
      fs.unlinkSync(lockPath)
    } catch {
      /* ignore */
    }
  }
}

export type ConflictVerdict =
  | { decision: 'allow'; warnings: string[] }
  | { decision: 'block'; reason: string }

type ConflictMessage = (running: CommandKind, runId: string) => string

type ConflictCell =
  | { verdict: 'allow' }
  | { verdict: 'warn'; warning: ConflictMessage }
  | { verdict: 'block'; reason: ConflictMessage }
  | { verdict: 'block-unless-force'; reason: ConflictMessage; forcedWarning: ConflictMessage }

const ALLOW: ConflictCell = { verdict: 'allow' }

const warn = (warning: ConflictMessage): ConflictCell => ({ verdict: 'warn', warning })

const blockStart = (label: string): ConflictCell => ({
  verdict: 'block',
  reason: (running, runId) =>
    `Cannot start '${label}' while '${running}' (${runId}) is in flight.`
})

const blockVerb = (label: string): ConflictCell => ({
  verdict: 'block',
  reason: (running, runId) => `Cannot '${label}' while '${running}' (${runId}) is in flight.`
})

const blockUnlessForce = (label: string): ConflictCell => ({
  verdict: 'block-unless-force',
  reason: (running, runId) =>
    `Cannot start '${label}' while '${running}' (${runId}) is in flight (pass --force to synthesize without waiting).`,
  forcedWarning: (running, runId) =>
    `Proceeding with --force while '${running}' (${runId}) is still in flight.`
})

const synthesisRow = (label: 'plan' | 'master'): Record<CommandKind, ConflictCell> => ({
  plan: blockStart(label),
  clarify: blockStart(label),
  propose: blockUnlessForce(label),
  'review-proposal': blockUnlessForce(label),
  'review-master': blockStart(label),
  master: blockStart(label),
  approve: blockStart(label),
  split: blockStart(label),
  implement: blockStart(label),
  check: blockStart(label)
})

/**
 * §6.2 Command Conflict Matrix, keyed `[starting][running]`. Exhaustive on purpose:
 * a new `CommandKind` does not compile until every pair has a decision.
 */
const COMMAND_CONFLICT_MATRIX: Record<CommandKind, Record<CommandKind, ConflictCell>> = {
  plan: synthesisRow('plan'),
  clarify: {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: ALLOW,
    approve: ALLOW,
    split: ALLOW,
    implement: blockStart('clarify'),
    check: ALLOW
  },
  propose: {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: warn(
      (_running, runId) =>
        `In-flight 'master' run (${runId}) is already running; this new proposal will not be included in that synthesis.`
    ),
    approve: ALLOW,
    split: ALLOW,
    implement: ALLOW,
    check: ALLOW
  },
  'review-proposal': {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: warn(
      (_running, runId) =>
        `In-flight 'master' run (${runId}) is already running; this review will not be included in that synthesis.`
    ),
    approve: ALLOW,
    split: ALLOW,
    implement: ALLOW,
    check: ALLOW
  },
  'review-master': {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: blockStart('review --target master'),
    approve: ALLOW,
    split: blockStart('review --target master'),
    implement: ALLOW,
    check: ALLOW
  },
  master: synthesisRow('master'),
  approve: {
    plan: ALLOW,
    clarify: ALLOW,
    propose: warn(
      (_running, runId) => `Note: parallel proposal run (${runId}) is currently in flight.`
    ),
    'review-proposal': warn(
      (_running, runId) => `Warning: proposal review (${runId}) is still in flight.`
    ),
    'review-master': blockVerb('approve'),
    master: blockVerb('approve'),
    approve: ALLOW,
    split: blockVerb('approve'),
    implement: blockVerb('approve'),
    check: ALLOW
  },
  split: {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': blockVerb('split'),
    master: blockVerb('split'),
    approve: ALLOW,
    split: blockVerb('split'),
    implement: blockVerb('split'),
    check: blockVerb('split')
  },
  implement: {
    plan: blockStart('implement'),
    clarify: blockStart('implement'),
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: blockStart('implement'),
    approve: blockStart('implement'),
    split: blockStart('implement'),
    implement: blockStart('implement'),
    check: blockStart('implement')
  },
  check: {
    plan: ALLOW,
    clarify: ALLOW,
    propose: ALLOW,
    'review-proposal': ALLOW,
    'review-master': ALLOW,
    master: ALLOW,
    approve: ALLOW,
    split: blockStart('check'),
    implement: blockStart('check'),
    check: blockStart('check')
  }
}

/** A command was refused because of another one that is still running for the same task. */
export class CommandConflictError extends Error {
  readonly code = 'COMMAND_CONFLICT' as const

  constructor(message: string) {
    super(message)
    this.name = 'CommandConflictError'
  }
}

/**
 * Which `manifest.conflict` a choice was made for. `candidatePath` alone is not enough: a candidate
 * that is staged again for the same revision reuses the path.
 */
export interface ConflictIdentity {
  detectedAt: string
  candidatePath: string
}

/** Refuses a choice made for a conflict that is gone or replaced. Call only under `task.lock`. */
export function assertSameConflict(manifest: TaskManifest, expected: ConflictIdentity): void {
  const conflict = manifest.conflict
  if (!conflict) {
    throw new CommandConflictError(
      'This conflict was already resolved. Reload the task before choosing again.'
    )
  }
  if (
    conflict.detectedAt !== expected.detectedAt ||
    conflict.candidatePath !== expected.candidatePath
  ) {
    throw new CommandConflictError(
      'A newer conflict replaced the one you chose for. Compare the texts again before choosing.'
    )
  }
}

/** Refuses while a `master` run may still commit. Call only under `task.lock`. */
export function assertNoLiveMaster(taskDir: string): void {
  const run = loadLiveRuns(taskDir).find((r) => r.command === 'master')
  if (run) {
    throw new CommandConflictError(
      `Cannot resolve the conflict while a 'master' run (${run.runId}) is in flight. Wait for it or cancel it.`
    )
  }
}

/**
 * Evaluates the §6.2 Command Conflict Matrix against live `inFlight[]` runs.
 */
export function evaluateCommandConflict(
  starting: CommandKind,
  inFlight: InFlightRunRecord[],
  force = false
): ConflictVerdict {
  const warnings: string[] = []
  for (const active of inFlight) {
    const cell = COMMAND_CONFLICT_MATRIX[starting][active.command]
    switch (cell.verdict) {
      case 'allow':
        break
      case 'warn':
        warnings.push(cell.warning(active.command, active.runId))
        break
      case 'block':
        return { decision: 'block', reason: cell.reason(active.command, active.runId) }
      case 'block-unless-force':
        if (!force) {
          return { decision: 'block', reason: cell.reason(active.command, active.runId) }
        }
        warnings.push(cell.forcedWarning(active.command, active.runId))
        break
    }
  }

  return { decision: 'allow', warnings }
}

function loadRuntimeUnsafe(taskDir: string): RuntimeState {
  const runtimePath = path.join(taskDir, '.smartflows', 'runtime.json')
  return (
    readJsonIfExists(runtimePath, RuntimeStateSchema) ?? {
      version: 1,
      inFlight: [],
      history: []
    }
  )
}

function saveRuntimeUnsafe(taskDir: string, state: RuntimeState): void {
  const runtimePath = path.join(taskDir, '.smartflows', 'runtime.json')
  writeJsonAtomic(runtimePath, state)
}

/** In-flight commands. Call `reapStaleInFlightRuns` first to drop those of dead processes. */
export function loadLiveRuns(taskDir: string): InFlightRunRecord[] {
  return loadRuntimeUnsafe(taskDir).inFlight
}

/**
 * Reaps dead `(pid, processStartTime)` entries from `runtime.json -> inFlight[]`
 * while leaving `.smartflows/staging/` outputs intact for recovery (§6.2 item 1).
 */
export async function reapStaleInFlightRuns(taskDir: string): Promise<string[]> {
  return withTaskLock(taskDir, () => {
    const state = loadRuntimeUnsafe(taskDir)
    const reapedIds: string[] = []
    const stillAlive: InFlightRunRecord[] = []
    const now = new Date().toISOString()

    for (const run of state.inFlight) {
      if (isProcessOwnerAlive(run.pid, run.processStartTime)) {
        stillAlive.push(run)
      } else {
        reapedIds.push(run.runId)
        state.history.push({
          runId: run.runId,
          command: run.command,
          agents: run.agents,
          startedAt: run.startedAt,
          finishedAt: now,
          durationMs: Math.max(0, Date.now() - Date.parse(run.startedAt)),
          status: 'interrupted',
          pid: run.pid,
          errorMessage: `Process ${run.pid} exited unexpectedly; staged outputs preserved in .smartflows/staging/.`
        })
      }
    }

    if (reapedIds.length > 0) {
      state.inFlight = stillAlive
      saveRuntimeUnsafe(taskDir, state)
    }
    return reapedIds
  })
}

export interface RegisteredRunLease {
  runId: string
  warnings: string[]
  complete(outcome: {
    status: 'completed' | 'failed' | 'cancelled' | 'conflict'
    tokensIn?: number
    tokensOut?: number
    errorMessage?: string
  }): Promise<void>
}

export async function registerInFlightCommand(params: {
  taskDir: string
  command: CommandKind
  runId?: string
  targetId?: string
  agents?: string[]
  inputs?: Array<{ path: string; sha256: string }>
  outputs?: string[]
  force?: boolean
  expectedWorkflow?: WorkflowChoice
  /** Records nothing unless this conflict is still the task's conflict. */
  expectedConflict?: ConflictIdentity
}): Promise<RegisteredRunLease> {
  await reapStaleInFlightRuns(params.taskDir)

  return withTaskLock(params.taskDir, () => {
    const runtime = loadRuntimeUnsafe(params.taskDir)
    const conflict = evaluateCommandConflict(
      params.command,
      runtime.inFlight,
      params.force ?? false
    )
    if (conflict.decision === 'block') {
      throw new CommandConflictError(conflict.reason)
    }

    if (params.expectedWorkflow !== undefined) {
      const manifest = loadManifest(params.taskDir)
      const actualWorkflow: WorkflowChoice = manifest.workflow ?? null
      if (actualWorkflow !== params.expectedWorkflow) {
        const label = (w: WorkflowChoice) => (w === null ? 'follow project' : `'${w}'`)
        throw new CommandConflictError(
          `Task workflow changed before '${params.command}' could start (expected ${label(params.expectedWorkflow)}, found ${label(actualWorkflow)}). Retry the command.`
        )
      }
    }

    if (params.expectedConflict) {
      assertSameConflict(loadManifest(params.taskDir), params.expectedConflict)
    }

    const runId = params.runId ?? `${params.command}-${Date.now()}-${randomUUID().slice(0, 6)}`
    const startedAt = new Date().toISOString()
    const startedMs = Date.now()
    const rec: InFlightRunRecord = {
      runId,
      command: params.command,
      ...(params.targetId ? { targetId: params.targetId } : {}),
      agents: params.agents ?? [],
      inputs: params.inputs ?? [],
      outputs: params.outputs ?? [],
      pid: process.pid,
      processStartTime: getProcessStartTime(process.pid) ?? '',
      startedAt
    }

    runtime.inFlight.push(rec)
    saveRuntimeUnsafe(params.taskDir, runtime)

    let finished = false
    return {
      runId,
      warnings: conflict.warnings,
      complete: async (outcome) => {
        if (finished) return
        finished = true
        await withTaskLock(params.taskDir, () => {
          const cur = loadRuntimeUnsafe(params.taskDir)
          cur.inFlight = cur.inFlight.filter((r) => r.runId !== runId)
          cur.history.push({
            runId,
            command: params.command,
            agents: params.agents ?? [],
            startedAt,
            finishedAt: new Date().toISOString(),
            durationMs: Math.max(0, Date.now() - startedMs),
            status: outcome.status,
            pid: process.pid,
            ...(outcome.tokensIn ? { tokensIn: outcome.tokensIn } : {}),
            ...(outcome.tokensOut ? { tokensOut: outcome.tokensOut } : {}),
            ...(outcome.errorMessage ? { errorMessage: outcome.errorMessage } : {})
          })
          saveRuntimeUnsafe(params.taskDir, cur)
        })
      }
    }
  })
}

export function loadManifest(taskDir: string): TaskManifest {
  return readJsonFile(path.join(taskDir, 'data', 'manifest.json'), TaskManifestSchema)
}

export function saveManifestUnsafe(taskDir: string, manifest: TaskManifest): void {
  manifest.updatedAt = new Date().toISOString()
  writeJsonAtomic(path.join(taskDir, 'data', 'manifest.json'), manifest)
}

export interface CasMasterCommitParams {
  taskDir: string
  /** SHA-256 of `02-master-plan.md` recorded when `master` started (`null` if file did not exist). */
  expectedTargetSha256: string | null
  briefSha256: string
  newMasterMarkdown: string
  ledger: FindingsLedgerArtifact
  decisions: DecisionsArtifact
  agentId: string
  revisionCause?: RevisionCause
  inputNoteIds?: string[]
  /**
   * Set when a human accepts the candidate of this conflict. Nothing is written if the conflict
   * changed or a `master` run is live. The synthesis of that run must not set it.
   */
  expectedConflict?: ConflictIdentity
}

export type CasMasterCommitOutcome =
  | { status: 'committed'; revision: number; sha256: string }
  | {
      status: 'conflict'
      humanSha256: string
      candidatePath: string
      candidateFindingsLedgerPath: string
      candidateDecisionsPath: string
    }

/**
 * Optimistic Compare-and-Swap before writing `02-master-plan.md` (§3.4 item 1).
 *
 * If the human edited and saved `02-master-plan.md` in their IDE while synthesis
 * was running, the engine NEVER overwrites their file — it writes `.candidate-vN`
 * files and records `manifest.conflict` for resolution in the Workbench/CLI.
 */
export async function commitMasterPlanWithCas(
  params: CasMasterCommitParams
): Promise<CasMasterCommitOutcome> {
  // A dead `master` lease must not block. Reaping takes the lock, so it happens before.
  if (params.expectedConflict) await reapStaleInFlightRuns(params.taskDir)

  return withTaskLock(params.taskDir, () => {
    const manifest = loadManifest(params.taskDir)
    if (params.expectedConflict) {
      assertSameConflict(manifest, params.expectedConflict)
      assertNoLiveMaster(params.taskDir)
    }
    const masterRel = '02-master-plan.md'
    const masterAbs = path.join(params.taskDir, masterRel)
    const diskSha = sha256FileIfExists(masterAbs)

    const nextRevision = (manifest.masterPlan?.revision ?? 0) + 1

    if (diskSha !== params.expectedTargetSha256) {
      // Concurrent human edit detected! Never overwrite.
      const candTag = `candidate-v${pad2(nextRevision)}`
      const candidatePath = `.smartflows/staging/02-master-plan.${candTag}.md`
      const candidateFindingsLedgerPath = `.smartflows/staging/02-findings-ledger.${candTag}.json`
      const candidateDecisionsPath = `.smartflows/staging/02-decisions.${candTag}.json`

      const newSha = sha256Text(params.newMasterMarkdown)
      writeTextAtomic(path.join(params.taskDir, candidatePath), params.newMasterMarkdown)
      writeJsonAtomic(path.join(params.taskDir, candidateFindingsLedgerPath), {
        ...params.ledger,
        targetMasterSha256: newSha
      })
      writeJsonAtomic(path.join(params.taskDir, candidateDecisionsPath), {
        ...params.decisions,
        targetMasterSha256: newSha
      })

      manifest.conflict = {
        target: masterRel,
        expectedSha256: params.expectedTargetSha256 ?? '(nonexistent)',
        humanSha256: diskSha ?? '(deleted)',
        candidatePath,
        candidateFindingsLedgerPath,
        candidateDecisionsPath,
        detectedAt: new Date().toISOString()
      }
      saveManifestUnsafe(params.taskDir, manifest)

      return {
        status: 'conflict',
        humanSha256: diskSha ?? '(deleted)',
        candidatePath,
        candidateFindingsLedgerPath,
        candidateDecisionsPath
      }
    }

    // Safe to commit atomically
    const newSha = sha256Text(params.newMasterMarkdown)
    const now = new Date().toISOString()
    const historyRel = `data/02-master-plan-history/v${pad2(nextRevision)}.md`

    writeTextAtomic(masterAbs, params.newMasterMarkdown)
    writeTextAtomic(path.join(params.taskDir, historyRel), params.newMasterMarkdown)

    const finalLedger: FindingsLedgerArtifact = {
      ...params.ledger,
      updatedAt: now,
      targetMasterSha256: newSha
    }
    const finalDecisions: DecisionsArtifact = {
      ...params.decisions,
      updatedAt: now,
      targetMasterSha256: newSha
    }

    const ledgerRel = 'data/02-findings-ledger.json'
    const decisionsRel = 'data/02-decisions.json'
    writeJsonAtomic(path.join(params.taskDir, ledgerRel), finalLedger)
    writeJsonAtomic(path.join(params.taskDir, decisionsRel), finalDecisions)

    const priorHistory = manifest.masterPlan?.history ?? []
    manifest.masterPlan = {
      path: masterRel,
      sha256: newSha,
      briefSha256: params.briefSha256,
      revision: nextRevision,
      updatedAt: now,
      lastAuthor: 'agent',
      agentId: params.agentId,
      ...(params.revisionCause ? { revisionCause: params.revisionCause } : {}),
      findingsLedgerPath: ledgerRel,
      decisionsPath: decisionsRel,
      history: [
        ...priorHistory,
        {
          revision: nextRevision,
          sha256: newSha,
          briefSha256: params.briefSha256,
          historyPath: historyRel,
          createdAt: now,
          author: 'agent',
          agentId: params.agentId,
          ...(params.revisionCause ? { revisionCause: params.revisionCause } : {}),
          inputNoteIds: params.inputNoteIds ?? []
        }
      ]
    }
    manifest.conflict = undefined

    // Render human-readable `.md` views from canonical JSON
    writeTextAtomic(
      path.join(params.taskDir, '02-findings-ledger.md'),
      renderFindingsLedgerMarkdown(finalLedger, finalDecisions)
    )
    writeTextAtomic(
      path.join(params.taskDir, '02-decision-summary.md'),
      renderDecisionSummaryMarkdown(finalDecisions, finalLedger, manifest)
    )

    saveManifestUnsafe(params.taskDir, manifest)

    return {
      status: 'committed',
      revision: nextRevision,
      sha256: newSha
    }
  })
}
