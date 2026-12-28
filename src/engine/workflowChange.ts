import path from 'node:path'
import {
  TaskGraphArtifactSchema,
  type InFlightRunRecord,
  type TaskManifest
} from '../schemas/artifacts'
import type {
  EffectiveSmartFlowsConfig,
  PresetName,
  RawSmartFlowsConfig
} from '../schemas/config'
import {
  BUILTIN_PRESETS,
  UnknownWorkflowError,
  WorkflowUnavailableError,
  resolveWorkflow
} from '../schemas/presets'
import {
  defaultWorkflowName,
  workflowNames,
  type WorkflowChoice
} from '../schemas/workflowLayers'
import type {
  WorkflowChangePreviewWire,
  WorkflowChangeSnapshotWire,
  WorkflowIssueWire,
  WorkflowPassRefWire
} from '../schemas/wireTypes'
import type { ImplementationState } from './implementation/contracts'
import { loadImplementationRecords, type ImplementationRecords } from './implementation/records'
import { hasRecords } from './implementation/service'
import { evaluateImplementationState } from './implementation/state'
import { evaluateTaskState, type EvaluatedTaskState, type PassVerificationStatus } from './state'
import { readJsonFile, sha256FileIfExists, sha256Text } from './utils'

export type WorkflowChangeRefusedCode =
  | 'WORKFLOW_CHANGE_STALE_TOKEN'
  | 'WORKFLOW_CHANGE_REFUSED'

export class WorkflowChangeRefusedError extends Error {
  readonly code: WorkflowChangeRefusedCode

  constructor(code: WorkflowChangeRefusedCode, message: string) {
    super(message)
    this.name = 'WorkflowChangeRefusedError'
    this.code = code
  }
}

export interface ComputedWorkflowChange {
  preview: WorkflowChangePreviewWire
  toConfig: EffectiveSmartFlowsConfig
  toBasePreset: PresetName
  toState: EvaluatedTaskState
  fromMissing: boolean
}

function passKey(pass: Pick<PassVerificationStatus, 'passId' | 'rubric'>): string {
  return `${pass.passId}\0${pass.rubric}`
}

function formatNextRunStep(step: EvaluatedTaskState['nextRunStep']): string {
  switch (step.action) {
    case 'plan_batch':
      return 'plan_batch'
    case 'implement':
      return 'implement'
    case 'pause':
      return `pause: ${step.reason}`
    case 'done':
      return `done: ${step.reason}`
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`
  }
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).sort()
  const parts: string[] = []
  for (const key of keys) {
    const v = obj[key]
    if (v === undefined) continue
    parts.push(`${JSON.stringify(key)}:${stableStringify(v)}`)
  }
  return `{${parts.join(',')}}`
}

function readGraphSafe(taskDir: string, manifest: TaskManifest) {
  if (!manifest.taskGraph) return null
  try {
    return readJsonFile(path.join(taskDir, manifest.taskGraph.path), TaskGraphArtifactSchema)
  } catch {
    return null
  }
}

function evaluatePreStartImplementation(params: {
  taskDir: string
  manifest: TaskManifest
  config: EffectiveSmartFlowsConfig
  records: ImplementationRecords
  liveRuns: ReadonlyArray<Pick<InFlightRunRecord, 'command'>>
}): ImplementationState | undefined {
  const { taskDir, manifest, config, records, liveRuns } = params
  if (!(config.implementation.enabled && manifest.taskGraph)) return undefined
  return evaluateImplementationState({
    graph: readGraphSafe(taskDir, manifest),
    graphSha256: manifest.taskGraph.sha256,
    masterSha256: manifest.masterPlan
      ? sha256FileIfExists(path.join(taskDir, manifest.masterPlan.path))
      : null,
    records,
    gitFacts: null,
    config: config.implementation,
    leases: liveRuns
  })
}

function buildSnapshot(
  choice: WorkflowChoice,
  name: string,
  state: EvaluatedTaskState
): WorkflowChangeSnapshotWire {
  return {
    choice,
    name,
    badge: state.badge,
    nextRunStep: formatNextRunStep(state.nextRunStep),
    canSplit: state.canSplit,
    canImplement: Boolean(state.canImplement)
  }
}

/**
 * Synchronously validates, previews and computes the effects of changing a task's workflow.
 * Designed to run both for previews and directly inside `withTaskLock` before writing.
 */
export function computeWorkflowChange(params: {
  taskDir: string
  manifest: TaskManifest
  rawConfig: RawSmartFlowsConfig
  toChoice: WorkflowChoice
  liveRuns: InFlightRunRecord[]
}): ComputedWorkflowChange {
  const { taskDir, manifest, rawConfig, toChoice, liveRuns } = params

  // Refusals: closed task, live run, implementation records (or corrupt records), invalid target workflow
  if (manifest.resolution) {
    throw new WorkflowChangeRefusedError(
      'WORKFLOW_CHANGE_REFUSED',
      `Task '${manifest.slug}' is closed (${manifest.resolution.status}). Reopen it before changing its workflow.`
    )
  }

  if (liveRuns.length > 0) {
    const active = liveRuns[0]!
    throw new WorkflowChangeRefusedError(
      'WORKFLOW_CHANGE_REFUSED',
      `Cannot change workflow while '${active.command}' (${active.runId}) is in flight.`
    )
  }

  const implRecords = loadImplementationRecords(taskDir)
  if (hasRecords(implRecords)) {
    const detail =
      implRecords.corrupt.length > 0
        ? `Implementation records for task '${manifest.slug}' include corrupt entries, so its workflow can no longer be changed.`
        : `Implementation has already started for task '${manifest.slug}', so its workflow can no longer be changed.`
    throw new WorkflowChangeRefusedError('WORKFLOW_CHANGE_REFUSED', detail)
  }

  // Resolve target workflow (throws UnknownWorkflowError / WorkflowUnavailableError if invalid)
  const toResolved = resolveWorkflow(rawConfig, toChoice)
  const projectResolved = resolveWorkflow(rawConfig, null)

  // Resolve current workflow (may be missing/unavailable when recovering a task)
  const fromChoice: WorkflowChoice = manifest.workflow ?? null
  let fromConfig: EffectiveSmartFlowsConfig
  let fromName: string
  let fromMissing = false
  let fromIssue: WorkflowIssueWire | undefined

  try {
    const fromResolved = resolveWorkflow(rawConfig, fromChoice)
    fromConfig = fromResolved.config
    fromName = fromResolved.name
  } catch (err) {
    if (err instanceof UnknownWorkflowError || err instanceof WorkflowUnavailableError) {
      fromMissing = true
      fromConfig = projectResolved.config
      fromName = err.workflowName
      fromIssue = {
        name: fromName,
        reason: `${err.message} Change the task's workflow or restore '${fromName}' in smartflows.json.`,
        validNames: workflowNames(rawConfig, BUILTIN_PRESETS),
        canChange: true
      }
    } else {
      throw err
    }
  }

  const fromImpl = evaluatePreStartImplementation({
    taskDir,
    manifest,
    config: fromConfig,
    records: implRecords,
    liveRuns
  })
  const fromState = evaluateTaskState({
    taskDir,
    manifest,
    config: fromConfig,
    ...(fromImpl ? { implementation: fromImpl } : {}),
    ...(fromIssue ? { workflowIssue: fromIssue } : {})
  })

  // First pass on the target config (before potential approval withdrawal) to inspect pass verification
  const toStateBeforeWithdrawal = evaluateTaskState({
    taskDir,
    manifest,
    config: toResolved.config
  })

  const fromPasses = fromState.masterPlanState.passStatuses
  const toPasses = toStateBeforeWithdrawal.masterPlanState.passStatuses
  const oldByKey = new Map<string, PassVerificationStatus>(
    fromPasses.map((p) => [passKey(p), p])
  )
  const newByKey = new Map<string, PassVerificationStatus>(
    toPasses.map((p) => [passKey(p), p])
  )

  const passesBecomingOpen: WorkflowPassRefWire[] = []
  const passesStayingVerified: WorkflowPassRefWire[] = []
  for (const pass of toPasses) {
    if (pass.verified) {
      passesStayingVerified.push({ id: pass.passId, rubric: pass.rubric })
    } else {
      const oldPass = fromMissing ? undefined : oldByKey.get(passKey(pass))
      const wasAlreadyOpen = Boolean(oldPass && !oldPass.verified)
      if (!wasAlreadyOpen) {
        passesBecomingOpen.push({ id: pass.passId, rubric: pass.rubric })
      }
    }
  }

  const passesDisappearing: WorkflowPassRefWire[] = fromMissing
    ? []
    : fromPasses
        .filter((p) => !newByKey.has(passKey(p)))
        .map((p) => ({ id: p.passId, rubric: p.rubric }))

  const diskMasterSha256 = fromState.masterPlanState.diskSha256
  const hasActiveApproval = Boolean(
    manifest.approval &&
      diskMasterSha256 &&
      manifest.approval.approvedSha256 === diskMasterSha256
  )
  const approvalWithdrawn = Boolean(manifest.approval) && passesBecomingOpen.length > 0

  const nextManifest: TaskManifest = {
    ...manifest,
    workflow: toChoice ?? undefined,
    preset: toResolved.basePreset,
    ...(approvalWithdrawn ? { approval: undefined } : {})
  }

  const toImpl = evaluatePreStartImplementation({
    taskDir,
    manifest: nextManifest,
    config: toResolved.config,
    records: implRecords,
    liveRuns
  })
  const toState = evaluateTaskState({
    taskDir,
    manifest: nextManifest,
    config: toResolved.config,
    ...(toImpl ? { implementation: toImpl } : {})
  })

  const fromSnapshot = buildSnapshot(fromChoice, fromName, fromState)
  const toSnapshot = buildSnapshot(toChoice, toResolved.name, toState)

  const notes: string[] = []
  if (fromMissing) {
    notes.push(`Recovers task from missing or unavailable workflow '${fromName}'.`)
  } else if (fromChoice === toChoice) {
    notes.push('The task already uses this workflow.')
  }

  if (
    toChoice !== null &&
    toChoice === defaultWorkflowName(rawConfig) &&
    stableStringify(toResolved.config) !== stableStringify(projectResolved.config)
  ) {
    notes.push(
      `Naming '${toChoice}' ignores top-level project process overrides and differs from following the project.`
    )
  }

  if (approvalWithdrawn) {
    notes.push(
      hasActiveApproval
        ? 'Existing approval will be withdrawn because the new workflow has unverified review passes.'
        : 'Recorded approval for an earlier plan text will be withdrawn because the new workflow has unverified review passes.'
    )
  } else if (
    hasActiveApproval &&
    manifest.approval?.status === 'APPROVED_AUTO' &&
    fromState.canSplit &&
    !toState.canSplit
  ) {
    notes.push(
      'The plan was approved automatically and can no longer be split under this workflow without human approval.'
    )
  }

  if (!fromMissing && fromConfig.implementation.enabled && !toResolved.config.implementation.enabled) {
    notes.push('Builds are now off under this workflow.')
  } else if (
    !fromMissing &&
    !fromConfig.implementation.enabled &&
    toResolved.config.implementation.enabled
  ) {
    notes.push('Builds are now enabled under this workflow.')
  }

  if (
    manifest.taskGraph &&
    toResolved.config.implementation.enabled &&
    (fromMissing || !fromConfig.implementation.enabled) &&
    toResolved.config.implementation.integration.hotFiles.length > 0
  ) {
    notes.push(
      'The existing split did not know the configured hot files, so consider splitting again.'
    )
  }

  const ledgerRel = manifest.masterPlan?.findingsLedgerPath ?? 'data/02-findings-ledger.json'
  const ledgerSha256 = sha256FileIfExists(path.join(taskDir, ledgerRel))
  const reviewHashes = manifest.masterReviews.map((r) => ({
    id: r.id,
    passId: r.passId ?? null,
    rubric: r.rubric,
    sha256: r.sha256,
    targetSha256: r.targetSha256,
    approved: r.approved
  }))

  const effects = {
    from: fromSnapshot,
    to: toSnapshot,
    passesBecomingOpen,
    passesStayingVerified,
    passesDisappearing,
    approvalWithdrawn,
    notes
  }

  const token = sha256Text(
    stableStringify({
      version: 1,
      fromChoice,
      toChoice,
      fromMissing,
      fromName,
      fromConfig,
      toName: toResolved.name,
      toBasePreset: toResolved.basePreset,
      toConfig: toResolved.config,
      plan: {
        diskSha256: diskMasterSha256,
        manifestSha256: manifest.masterPlan?.sha256 ?? null,
        revision: manifest.masterPlan?.revision ?? null
      },
      ledgerSha256,
      reviewHashes,
      approval: manifest.approval ?? null,
      taskGraphSha256: manifest.taskGraph?.sha256 ?? null,
      effects
    })
  )

  return {
    preview: {
      token,
      ...effects
    },
    toConfig: toResolved.config,
    toBasePreset: toResolved.basePreset,
    toState,
    fromMissing
  }
}
