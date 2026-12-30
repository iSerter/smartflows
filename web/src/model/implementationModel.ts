import type {
  GateStatusWire,
  FlakyCheckWire,
  ImplementationActivityWire,
  ImplementationPauseWire,
  ImplementationStateWire,
  ImplementationSubtaskStateWire,
  ImplementationWaveStateWire,
  PassBadgeWire,
  PauseReasonWire
} from '../../../src/schemas/wireTypes'
import { PAUSE_REASON_PRESENTATION, type SemanticTone } from './taskPresentation'

export interface StatusLabel {
  label: string
  tone: SemanticTone
}

export type BoardActionId =
  | 'run-subtask'
  | 'run-wave'
  | 'rerun-checks'
  | 'rebuild-fresh'
  | 'view-diff'
  | 'view-findings'
  | 'ack-protected-paths'
  | 'ack-baseline'
  | 'revise-master'
  | 'open-doctor'
  | 'watch-live'

export interface BoardAction {
  id: BoardActionId
  label: string
  /** Set when the action is one server call, for `triggerTaskAction`. */
  request?: { action: 'implement' | 'check'; payload: Record<string, unknown> }
  /** Discards work or accepts a risk, so the UI must ask first. */
  needsConfirmation?: boolean
}

export interface PassBadge extends StatusLabel {
  passId: string
  rubric: string
  reviewerAgentId?: string
  sameFamilyWarning: boolean
  openFindingCount: number
}

export interface WaveBoardCard {
  subtaskId: string
  title: string
  status: StatusLabel & { id: ImplementationSubtaskStateWire['status'] }
  /** Why the subtask is paused, in the engine's own words. */
  detail?: string
  builderAgentId?: string
  audit: StatusLabel
  checks: StatusLabel
  passes: PassBadge[]
  unacknowledgedProtectedPaths: string[]
  landedCommitSha?: string
  unsandboxed: boolean
  activity?: ImplementationActivityWire
  flakyChecks: FlakyCheckWire[]
  primaryAction: BoardAction | null
  menuActions: BoardAction[]
}

export interface WaveBoardColumn {
  wave: number
  status: StatusLabel & { id: ImplementationWaveStateWire['status'] }
  landedCount: number
  totalCount: number
  checks: StatusLabel
  passes: PassBadge[]
  activity?: ImplementationActivityWire
  flakyChecks: FlakyCheckWire[]
  runAction: BoardAction | null
  cards: WaveBoardCard[]
}

export interface WaveBoard {
  waves: WaveBoardColumn[]
  landedCount: number
  totalCount: number
  /** Run-level control. Stopping a run is not the same as cancelling the task. */
  control: 'start' | 'resume' | 'stop' | null
}

const SUBTASK_STATUS: Record<ImplementationSubtaskStateWire['status'], StatusLabel> = {
  blocked: { label: 'Waiting', tone: 'neutral' },
  ready: { label: 'Ready', tone: 'info' },
  'in-progress': { label: 'In progress', tone: 'info' },
  paused: { label: 'Paused', tone: 'attention' },
  escalated: { label: 'Plan needs changes', tone: 'danger' },
  landed: { label: 'Landed', tone: 'success' }
}

const WAVE_STATUS: Record<ImplementationWaveStateWire['status'], StatusLabel> = {
  blocked: { label: 'Waiting for earlier waves', tone: 'neutral' },
  open: { label: 'Open', tone: 'info' },
  'gate-pending': { label: 'Wave checks pending', tone: 'attention' },
  passed: { label: 'Passed', tone: 'success' }
}

const GATE_STATUS: Record<GateStatusWire, StatusLabel> = {
  none: { label: 'Not run', tone: 'neutral' },
  passed: { label: 'Passed', tone: 'success' },
  failed: { label: 'Failed', tone: 'danger' },
  stale: { label: 'Out of date', tone: 'attention' }
}

const PASS_STATUS: Record<PassBadgeWire['status'], StatusLabel> = {
  pending: { label: 'Pending', tone: 'neutral' },
  approved: { label: 'Approved', tone: 'success' },
  'changes-requested': { label: 'Changes requested', tone: 'attention' },
  stale: { label: 'Out of date', tone: 'attention' }
}

type PausePrimary =
  | 'retry'
  | 'resume'
  | 'rebuild-fresh'
  | 'view-findings'
  | 'ack-protected-paths'
  | 'ack-baseline'
  | 'open-doctor'

const PAUSE_PRIMARY: Record<PauseReasonWire, PausePrimary> = {
  'checks-failed': 'retry',
  'scope-violation': 'retry',
  'protected-path': 'ack-protected-paths',
  'rebase-conflict': 'rebuild-fresh',
  'review-blocked': 'view-findings',
  'hook-blocked': 'retry',
  'baseline-red': 'ack-baseline',
  'approval-changed': 'resume',
  'branch-diverged': 'resume',
  'sandbox-unavailable': 'open-doctor',
  // The build sheet shows the notice and asks for the confirmation.
  'local-consent': 'resume',
  'agent-unavailable': 'open-doctor',
  'resource-limit': 'retry',
  'wave-complete': 'resume',
  'batch-time-limit': 'resume',
  stopped: 'resume',
  interrupted: 'resume'
}

function runSubtask(subtaskId: string, label: string): BoardAction {
  return { id: 'run-subtask', label, request: { action: 'implement', payload: { subtaskId } } }
}

function rebuildFresh(subtaskId: string): BoardAction {
  return {
    id: 'rebuild-fresh',
    label: 'Rebuild from current branch',
    request: { action: 'implement', payload: { subtaskId, fresh: true } },
    needsConfirmation: true
  }
}

const VIEW_DIFF: BoardAction = { id: 'view-diff', label: 'View diff' }
const VIEW_FINDINGS: BoardAction = { id: 'view-findings', label: 'View findings' }

function toPassBadge(pass: PassBadgeWire): PassBadge {
  return {
    ...PASS_STATUS[pass.status],
    passId: pass.passId,
    rubric: pass.rubric,
    ...(pass.reviewerAgentId ? { reviewerAgentId: pass.reviewerAgentId } : {}),
    sameFamilyWarning: Boolean(pass.sameFamilyWarning),
    openFindingCount: pass.openFindingCount
  }
}

function pauseAction(
  subtask: ImplementationSubtaskStateWire,
  pause: ImplementationPauseWire | undefined,
  canRun: boolean
): BoardAction | null {
  const kind = pause ? PAUSE_PRIMARY[pause.reason] : 'resume'
  switch (kind) {
    case 'open-doctor':
      return { id: 'open-doctor', label: 'Open Doctor' }
    case 'view-findings':
      return VIEW_FINDINGS
    case 'ack-protected-paths':
      return canRun
        ? { id: 'ack-protected-paths', label: 'Review protected files', needsConfirmation: true }
        : null
    case 'ack-baseline':
      return canRun
        ? { id: 'ack-baseline', label: 'Review failing baseline', needsConfirmation: true }
        : null
    case 'rebuild-fresh':
      return canRun ? rebuildFresh(subtask.subtaskId) : null
    case 'retry':
      return canRun ? runSubtask(subtask.subtaskId, 'Retry') : null
    case 'resume':
      return canRun ? runSubtask(subtask.subtaskId, 'Resume') : null
  }
}

function primaryActionFor(
  subtask: ImplementationSubtaskStateWire,
  running: boolean,
  canRun: boolean
): BoardAction | null {
  switch (subtask.status) {
    case 'blocked':
      return null
    case 'ready':
      return canRun ? runSubtask(subtask.subtaskId, 'Run subtask') : null
    case 'in-progress':
      if (running) return { id: 'watch-live', label: 'Watch live' }
      return canRun ? runSubtask(subtask.subtaskId, 'Resume') : null
    case 'paused':
      return pauseAction(subtask, subtask.pause, canRun)
    case 'escalated':
      return { id: 'revise-master', label: 'Revise Master Plan' }
    case 'landed':
      return VIEW_DIFF
  }
}

function toCard(
  input: ImplementationSubtaskStateWire,
  running: boolean,
  canRun: boolean,
  canCheck: boolean
): WaveBoardCard {
  // A subtask that something works on is not waiting to be started.
  const subtask: ImplementationSubtaskStateWire =
    input.activity && input.status === 'ready' ? { ...input, status: 'in-progress' } : input
  const primaryAction = primaryActionFor(subtask, running, canRun)
  const hasCode = Boolean(subtask.latestBuildId || subtask.checkpointTreeSha || subtask.landedCommitSha)
  const hasUnlandedCode = hasCode && subtask.status !== 'landed'
  const candidates: BoardAction[] = [
    ...(canRun && subtask.status === 'paused' ? [runSubtask(subtask.subtaskId, 'Retry')] : []),
    ...(canCheck && hasCode
      ? [
          {
            id: 'rerun-checks' as const,
            label: 'Run checks again',
            request: { action: 'check' as const, payload: { subtaskId: subtask.subtaskId } }
          }
        ]
      : []),
    ...(hasCode ? [VIEW_DIFF, VIEW_FINDINGS] : []),
    ...(canRun && hasUnlandedCode ? [rebuildFresh(subtask.subtaskId)] : [])
  ]

  return {
    subtaskId: subtask.subtaskId,
    title: subtask.title,
    status: {
      id: subtask.status,
      ...SUBTASK_STATUS[subtask.status],
      // The records only show a build once its first attempt has ended.
      ...(subtask.status === 'ready' && running ? { label: 'Waiting or building' } : {}),
      ...(subtask.status === 'paused' && subtask.pause
        ? { label: PAUSE_REASON_PRESENTATION[subtask.pause.reason].label }
        : {})
    },
    ...(subtask.pause ? { detail: subtask.pause.message } : {}),
    ...(subtask.builderAgentId ? { builderAgentId: subtask.builderAgentId } : {}),
    audit: GATE_STATUS[subtask.audit],
    checks: GATE_STATUS[subtask.checks],
    passes: subtask.passes.map(toPassBadge),
    unacknowledgedProtectedPaths: subtask.unacknowledgedProtectedPaths,
    ...(subtask.landedCommitSha ? { landedCommitSha: subtask.landedCommitSha } : {}),
    unsandboxed: subtask.unsandboxed,
    ...(subtask.activity ? { activity: subtask.activity } : {}),
    flakyChecks: subtask.flakyChecks ?? [],
    primaryAction,
    menuActions: candidates.filter((a) => a.id !== primaryAction?.id)
  }
}

/**
 * Wave Board view of the implementation state. Returns null without one, where the UI
 * keeps the plain subtask DAG. `canImplement` mirrors `implementation.enabled`; the server
 * refuses `implement` and `check` when it is off.
 */
export function buildWaveBoard(
  state: ImplementationStateWire | null | undefined,
  opts: { canImplement: boolean }
): WaveBoard | null {
  if (!state) return null
  const canCheck = opts.canImplement && !state.running
  // Nothing new starts while an escalation waits for a plan revision.
  const canRun = canCheck && state.openEscalations.length === 0

  const waves = state.waves.map((wave): WaveBoardColumn => {
    const subtasks = state.subtasks.filter((t) => t.wave === wave.wave)
    const runnable = wave.status === 'open' || wave.status === 'gate-pending'
    return {
      wave: wave.wave,
      status: { id: wave.status, ...WAVE_STATUS[wave.status] },
      landedCount: subtasks.filter((t) => t.status === 'landed').length,
      totalCount: subtasks.length,
      checks: GATE_STATUS[wave.checks],
      passes: wave.passes.map(toPassBadge),
      ...(wave.activity ? { activity: wave.activity } : {}),
      flakyChecks: wave.flakyChecks ?? [],
      runAction:
        canRun && runnable
          ? {
              id: 'run-wave',
              label: `Run wave ${wave.wave}`,
              request: { action: 'implement', payload: { wave: wave.wave } }
            }
          : null,
      cards: subtasks.map((t) => toCard(t, state.running, canRun, canCheck))
    }
  })

  return {
    waves,
    landedCount: state.landedSubtaskIds.length,
    totalCount: state.subtasks.length,
    control: state.running
      ? 'stop'
      : !canRun || state.readyToMerge
        ? null
        : state.started
          ? 'resume'
          : 'start'
  }
}

export interface MergeInstructions {
  branch: string
  tipSha?: string
  commands: string[]
}

/** Git allows shell metacharacters in branch names, and these commands get pasted. */
function shellQuote(value: string): string {
  return /^[\w./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`
}

export function deriveMergeInstructions(
  state: ImplementationStateWire | null | undefined
): MergeInstructions | null {
  if (!state?.readyToMerge || !state.branch) return null
  const branch = shellQuote(state.branch)
  return {
    branch: state.branch,
    ...(state.tipSha ? { tipSha: state.tipSha } : {}),
    commands: [
      ...(state.baseSha ? [`git log --oneline ${state.baseSha}..${branch}`] : []),
      `git merge --no-ff ${branch}`
    ]
  }
}
