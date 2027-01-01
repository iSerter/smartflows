import type {
  PauseReasonWire,
  TaskActivityWire,
  TaskLifecycleBadge,
  TaskOriginWire
} from '../../../src/schemas/wireTypes'
import type { EvaluatedTaskStateDto } from '../api'

export type SemanticTone = 'neutral' | 'info' | 'attention' | 'danger' | 'success' | 'human'

export type LifecycleStageId = 'brief' | 'clarify' | 'plans' | 'master' | 'approved' | 'implement'

export interface BadgePresentation {
  label: string
  tone: SemanticTone
  icon:
    | 'file-text'
    | 'loader'
    | 'help-circle'
    | 'alert-triangle'
    | 'layers'
    | 'edit-3'
    | 'check-circle'
    | 'pen-tool'
    | 'shield-check'
    | 'git-branch'
    | 'x-circle'
  stage: LifecycleStageId
  caption: string
  needsHumanAttention: boolean
}

/**
 * Exhaustive mapping over `TaskLifecycleBadge` (type-imported from `src/schemas/wireTypes.ts`).
 * Adding a new backend badge breaks TypeScript compile until mapped here.
 */
export const TASK_BADGE_PRESENTATION: Record<TaskLifecycleBadge, BadgePresentation> = {
  NEW: {
    label: 'Draft',
    tone: 'neutral',
    icon: 'file-text',
    stage: 'brief',
    caption: 'Brief ready',
    needsHumanAttention: false
  },
  RUNNING: {
    label: 'Agents working',
    tone: 'info',
    icon: 'loader',
    stage: 'plans',
    caption: 'Running in background',
    needsHumanAttention: false
  },
  NEEDS_CLARIFICATION: {
    label: 'Needs your answers',
    tone: 'attention',
    icon: 'help-circle',
    stage: 'clarify',
    caption: 'Clarify gate paused',
    needsHumanAttention: true
  },
  CONFLICT: {
    label: 'Edit conflict',
    tone: 'danger',
    icon: 'alert-triangle',
    stage: 'master',
    caption: 'Manual merge needed',
    needsHumanAttention: true
  },
  WORKBENCH_READY: {
    label: 'Plans ready',
    tone: 'attention',
    icon: 'layers',
    stage: 'plans',
    caption: 'Ready to synthesize',
    needsHumanAttention: true
  },
  MASTER_NEEDS_REVISION: {
    label: 'Needs revision',
    tone: 'attention',
    icon: 'edit-3',
    stage: 'master',
    caption: 'Open findings remain',
    needsHumanAttention: true
  },
  MASTER_VERIFIED: {
    label: 'Ready to approve',
    tone: 'success',
    icon: 'check-circle',
    stage: 'master',
    caption: 'Verified',
    needsHumanAttention: true
  },
  HUMAN_EDITED_DIFF_READY: {
    label: 'Your edits are ready',
    tone: 'human',
    icon: 'pen-tool',
    stage: 'master',
    caption: 'Your edits are ready',
    needsHumanAttention: true
  },
  APPROVED: {
    label: 'Approved',
    tone: 'success',
    icon: 'shield-check',
    stage: 'approved',
    caption: 'Ready to split',
    needsHumanAttention: false
  },
  SPLIT_COMPLETE: {
    label: 'Done',
    tone: 'success',
    icon: 'git-branch',
    stage: 'approved',
    caption: 'Split complete',
    needsHumanAttention: false
  },
  IMPLEMENTING: {
    label: 'Building',
    tone: 'info',
    icon: 'loader',
    stage: 'implement',
    caption: 'Build in progress',
    needsHumanAttention: false
  },
  IMPLEMENTATION_PAUSED: {
    label: 'Build paused',
    tone: 'attention',
    icon: 'alert-triangle',
    stage: 'implement',
    caption: 'Needs your decision',
    needsHumanAttention: true
  },
  PLAN_INVALIDATED: {
    label: 'Plan needs changes',
    tone: 'danger',
    icon: 'alert-triangle',
    stage: 'implement',
    caption: 'Builder escalated the plan',
    needsHumanAttention: true
  },
  READY_TO_MERGE: {
    label: 'Ready to merge',
    tone: 'success',
    icon: 'shield-check',
    stage: 'implement',
    caption: 'Verified branch ready',
    needsHumanAttention: true
  },
  COMPLETED: {
    label: 'Completed',
    tone: 'success',
    icon: 'check-circle',
    stage: 'approved',
    caption: 'Marked completed',
    needsHumanAttention: false
  },
  CANCELLED: {
    label: 'Cancelled',
    tone: 'neutral',
    icon: 'x-circle',
    stage: 'brief',
    caption: 'Cancelled',
    needsHumanAttention: false
  }
}

export function getBadgePresentation(badge: TaskLifecycleBadge): BadgePresentation {
  return TASK_BADGE_PRESENTATION[badge]
}

/** Work goes on by itself, whether agents plan or build. */
export function isRunningBadge(badge: TaskLifecycleBadge): boolean {
  return badge === 'RUNNING' || badge === 'IMPLEMENTING'
}

/** True when any command lease (including `plan`) or running badge is active. */
export function hasLiveRun(
  state: Pick<EvaluatedTaskStateDto, 'badge' | 'inFlightRuns'>
): boolean {
  return state.inFlightRuns.length > 0 || isRunningBadge(state.badge)
}

/**
 * Counts active agent runs. The `plan` lease guards a planning batch and is not an agent run,
 * though it still counts as a live run for `hasLiveRun`.
 */
export function countActiveAgentRuns(
  inFlightRuns: ReadonlyArray<{ command?: string; [key: string]: unknown } | null | undefined>
): number {
  let count = 0
  for (const run of inFlightRuns) {
    if (run?.command !== 'plan') count++
  }
  return count
}

/** True while a `master` run is live, from this server or the CLI. It blocks conflict choices. */
export function hasLiveMasterRun(state: Pick<EvaluatedTaskStateDto, 'inFlightRuns'>): boolean {
  return state.inFlightRuns.some((run) => run?.command === 'master')
}

/** True when the task is blocked by a missing/unavailable workflow and no run is live. */
export function hasActiveWorkflowIssue(
  state: Pick<EvaluatedTaskStateDto, 'badge' | 'inFlightRuns' | 'workflowIssue'>
): boolean {
  if (!state.workflowIssue) return false
  if (state.badge === 'COMPLETED' || state.badge === 'CANCELLED') return false
  if (hasLiveRun(state)) return false
  return true
}

/** Whether a task should be listed under "Needs your attention" / "Needs you". */
export function needsAttention(
  state: Pick<EvaluatedTaskStateDto, 'badge' | 'inFlightRuns' | 'workflowIssue'>
): boolean {
  return getBadgePresentation(state.badge).needsHumanAttention || hasActiveWorkflowIssue(state)
}

export type NextActionKind =
  | 'change-workflow'
  | 'restore-workflow'
  | 'start-planning'
  | 'watch-live'
  | 'answer-clarify'
  | 'resolve-conflict'
  | 'synthesize-master'
  | 'revise-master'
  | 'approve-and-split'
  | 'review-edits-and-approve'
  | 'split-into-subtasks'
  | 'view-subtask-dag'
  | 'start-implementation'
  | 'resume-implementation'
  | 'resolve-implementation'
  | 'ack-protected-paths'
  | 'ack-baseline'
  | 'open-doctor'
  | 'view-merge-instructions'
  | 'reopen-task'

export interface PauseReasonPresentation {
  /** Short status text for cards and chips. */
  label: string
  /** Full sentence for the next-action card. */
  title: string
  guidance: string
  ctaLabel: string
  action: Extract<
    NextActionKind,
    | 'resume-implementation'
    | 'resolve-implementation'
    | 'ack-protected-paths'
    | 'ack-baseline'
    | 'open-doctor'
  >
}

/** Exhaustive, so a new pause reason cannot ship without plain-language text. */
export const PAUSE_REASON_PRESENTATION: Record<PauseReasonWire, PauseReasonPresentation> = {
  'checks-failed': {
    label: 'Checks failed',
    title: 'Checks still fail after the repair rounds',
    guidance: 'Read the failing command, then retry the subtask with a note or another builder.',
    ctaLabel: 'See failing checks',
    action: 'resolve-implementation'
  },
  'scope-violation': {
    label: 'Edited outside its scope',
    title: 'A builder changed files its subtask does not own',
    guidance: 'Look at the listed files, then retry the subtask or change its owned paths in the plan.',
    ctaLabel: 'See the files',
    action: 'resolve-implementation'
  },
  'protected-path': {
    label: 'Protected files changed',
    title: 'A subtask changed protected files and needs your approval',
    guidance: 'These files can affect security or automation. Check them before you accept the change.',
    ctaLabel: 'Review protected files',
    action: 'ack-protected-paths'
  },
  'rebase-conflict': {
    label: 'Conflicts with landed work',
    title: 'A subtask conflicts with work that already landed',
    guidance: 'Rebuild the subtask from the current branch, which is the usual way out.',
    ctaLabel: 'See the conflict',
    action: 'resolve-implementation'
  },
  'review-blocked': {
    label: 'Review found problems',
    title: 'Review findings are still open after the revision rounds',
    guidance: 'Read the open findings, then retry the subtask with a note.',
    ctaLabel: 'See review findings',
    action: 'resolve-implementation'
  },
  'hook-blocked': {
    label: 'Commit hook failed',
    title: 'A repository commit hook rejected the change',
    guidance: 'Read the hook output. The hook may need a fix or network access in the settings.',
    ctaLabel: 'See hook output',
    action: 'resolve-implementation'
  },
  'baseline-red': {
    label: 'Checks failed before the build',
    title: 'Your checks already fail without any new code',
    guidance: 'Fix them on your branch first, or accept the failing baseline and continue.',
    ctaLabel: 'Review failing baseline',
    action: 'ack-baseline'
  },
  'approval-changed': {
    label: 'Plan changed during the build',
    title: 'The approved plan or subtask list changed during the build',
    guidance: 'Finished work is kept. Resume to continue with the current plan.',
    ctaLabel: 'Resume build',
    action: 'resume-implementation'
  },
  'branch-diverged': {
    label: 'Branch history changed',
    title: 'The build branch was rewritten outside SmartFlows',
    guidance: 'Restore the branch so that it contains the landed commits, then resume.',
    ctaLabel: 'See branch details',
    action: 'resolve-implementation'
  },
  'sandbox-unavailable': {
    label: 'Sandbox not ready',
    title: 'No sandbox is ready on this machine',
    guidance: 'Doctor shows what is missing and how to fix it. Then resume the build.',
    ctaLabel: 'Open Doctor',
    action: 'open-doctor'
  },
  'local-consent': {
    label: 'Needs your confirmation',
    title: 'Building on this machine needs your confirmation',
    guidance: 'Read the notice and confirm it, or choose a sandbox in the settings.',
    ctaLabel: 'Review and confirm',
    action: 'resume-implementation'
  },
  'agent-unavailable': {
    label: 'No agent available',
    title: 'No suitable builder or reviewer is available',
    guidance: 'Check agent logins and quotas in Doctor, then resume the build.',
    ctaLabel: 'Check agents',
    action: 'open-doctor'
  },
  'resource-limit': {
    label: 'Hit a time or memory limit',
    title: 'A command ran out of time or memory',
    guidance: 'Raise the limits in the settings or make the command lighter, then retry.',
    ctaLabel: 'See what ran out',
    action: 'resolve-implementation'
  },
  'wave-complete': {
    label: 'Wave finished',
    title: 'The wave is finished and the next one can start',
    guidance: 'Review the landed work if you like, then continue.',
    ctaLabel: 'Continue build',
    action: 'resume-implementation'
  },
  'batch-time-limit': {
    label: 'Time limit reached',
    title: 'The build reached its time limit',
    guidance: 'Finished work is saved. Resume to continue where it stopped.',
    ctaLabel: 'Resume build',
    action: 'resume-implementation'
  },
  stopped: {
    label: 'Stopped',
    title: 'The build was stopped',
    guidance: 'Finished work is saved. Resume to continue where it stopped.',
    ctaLabel: 'Resume build',
    action: 'resume-implementation'
  },
  interrupted: {
    label: 'Interrupted',
    title: 'The build ended unexpectedly',
    guidance: 'Finished work is saved. Resume to continue where it stopped.',
    ctaLabel: 'Resume build',
    action: 'resume-implementation'
  }
}

export interface SecondaryGateChip {
  id: 'stale-brief' | 'clarify-pending' | 'in-flight' | 'blindness-warning'
  label: string
  tone: SemanticTone
}

export interface NextActionPlan {
  action: NextActionKind
  title: string
  ctaLabel: string
  reason: string
  tone: SemanticTone
  secondaryChips: SecondaryGateChip[]
}

/**
 * Deterministic System-1 next action derivation.
 * Explicit precedence: closed > workflowIssue (no live run) > CONFLICT > NEEDS_CLARIFICATION (unanswered > 0) > IMPLEMENTING > RUNNING > badge-specific.
 */
function watchRuns(state: EvaluatedTaskStateDto, secondaryChips: SecondaryGateChip[]): NextActionPlan {
  const agentCount = countActiveAgentRuns(state.inFlightRuns)
  const hasPlanLease = state.inFlightRuns.some((r) => r?.command === 'plan')
  const title =
    agentCount > 0
      ? `${agentCount} agent ${agentCount === 1 ? 'run' : 'runs'} in progress`
      : hasPlanLease
        ? 'Planning in progress'
        : '1 agent run in progress'
  return {
    action: 'watch-live',
    title,
    ctaLabel: 'Watch live',
    reason:
      'Agents are actively streaming output. Open the Runs dock to watch tool calls or cancel an individual run.',
    tone: 'info',
    secondaryChips
  }
}

export function deriveNextAction(
  state: EvaluatedTaskStateDto,
  manifest?: { proposals?: Array<{ blindnessViolated?: boolean; status?: string }> },
  activity?: TaskActivityWire
): NextActionPlan {
  const secondaryChips: SecondaryGateChip[] = []

  const hasStaleBrief =
    state.staleArtifactIds.length > 0 || state.requiresStaleBriefAckForApprove
  if (hasStaleBrief) {
    secondaryChips.push({
      id: 'stale-brief',
      label: 'Brief changed',
      tone: 'attention'
    })
  }

  const hasBlindnessWarning = Boolean(
    manifest?.proposals?.some((s) => s.status !== 'inactive' && s.blindnessViolated)
  )
  if (hasBlindnessWarning) {
    secondaryChips.push({
      id: 'blindness-warning',
      label: 'Blindness audit warning',
      tone: 'attention'
    })
  }

  // 0. Terminal human overrides (COMPLETED / CANCELLED) silence gate prompts until reopened
  if (state.badge === 'COMPLETED') {
    return {
      action: 'reopen-task',
      title: 'Task marked completed',
      ctaLabel: 'Reopen task',
      reason: state.resolution?.note
        ? `Completed — ${state.resolution.note}`
        : 'Marked completed manually. All plans, reviews, and history remain available to inspect or reopen.',
      tone: 'success',
      secondaryChips: []
    }
  }

  if (state.badge === 'CANCELLED') {
    return {
      action: 'reopen-task',
      title: 'Task cancelled',
      ctaLabel: 'Reopen task',
      reason: state.resolution?.note
        ? `Cancelled — ${state.resolution.note}`
        : 'This task was cancelled and removed from active queues. Reopen anytime to resume planning.',
      tone: 'neutral',
      secondaryChips: []
    }
  }

  // 0.5. Missing or unavailable workflow (only when no run is live)
  if (hasActiveWorkflowIssue(state)) {
    const issue = state.workflowIssue!
    if (issue.canChange) {
      return {
        action: 'change-workflow',
        title: `Workflow "${issue.name}" is unavailable`,
        ctaLabel: 'Change workflow',
        reason: issue.reason,
        tone: 'danger',
        secondaryChips
      }
    }
    return {
      action: 'restore-workflow',
      title: `Workflow "${issue.name}" is missing`,
      ctaLabel: 'Open Workflow Settings',
      reason: issue.reason,
      tone: 'danger',
      secondaryChips
    }
  }

  // 1. Highest precedence: CONFLICT, unless agents are already merging both versions
  if (state.conflict || state.badge === 'CONFLICT') {
    if (
      hasLiveMasterRun(state) ||
      activity?.operations.some((op) => op.action === 'resolve-conflict')
    ) {
      return watchRuns(state, secondaryChips)
    }
    if (state.unansweredClarificationsCount > 0) {
      secondaryChips.push({
        id: 'clarify-pending',
        label: `${state.unansweredClarificationsCount} clarification(s) pending`,
        tone: 'attention'
      })
    }
    const activeAgentRuns = countActiveAgentRuns(state.inFlightRuns)
    if (activeAgentRuns > 0) {
      secondaryChips.push({
        id: 'in-flight',
        label: `${activeAgentRuns} run(s) active`,
        tone: 'info'
      })
    }
    return {
      action: 'resolve-conflict',
      title: 'Resolve edit conflict on master plan',
      ctaLabel: 'Resolve conflict',
      reason:
        'You edited 02-master-plan.md while an agent was synthesizing. Your file is untouched; compare and pick how to proceed.',
      tone: 'danger',
      secondaryChips
    }
  }

  // 2. Second precedence: NEEDS_CLARIFICATION (unanswered > 0)
  if (state.unansweredClarificationsCount > 0 || state.badge === 'NEEDS_CLARIFICATION') {
    const count = Math.max(1, state.unansweredClarificationsCount)
    const activeAgentRuns = countActiveAgentRuns(state.inFlightRuns)
    if (activeAgentRuns > 0) {
      secondaryChips.push({
        id: 'in-flight',
        label: `${activeAgentRuns} run(s) active`,
        tone: 'info'
      })
    }
    return {
      action: 'answer-clarify',
      title: `Answer ${count} clarifying ${count === 1 ? 'question' : 'questions'}`,
      ctaLabel: `Answer ${count} ${count === 1 ? 'question' : 'questions'}`,
      reason:
        'Planning paused on product or scope ambiguities that cannot be inferred from repository code alone.',
      tone: 'attention',
      secondaryChips
    }
  }

  // 3. A live build explains itself better than a generic run count
  if (
    state.badge === 'IMPLEMENTING' ||
    state.inFlightRuns.some((run) => run?.command === 'implement')
  ) {
    const impl = state.implementation
    return {
      action: 'watch-live',
      title: 'Building the subtasks',
      ctaLabel: 'Watch live',
      reason:
        impl && impl.subtasks.length > 0
          ? `${impl.landedSubtaskIds.length} of ${impl.subtasks.length} subtasks landed. Builders, checks and reviewers are working on the rest.`
          : 'Builders, checks and reviewers are working through the subtask waves.',
      tone: 'info',
      secondaryChips
    }
  }

  // 4. Fourth precedence: RUNNING (in-flight runs active)
  if (state.inFlightRuns.length > 0 || state.badge === 'RUNNING') {
    return watchRuns(state, secondaryChips)
  }

  // 5. Badge-specific branches
  switch (state.badge) {
    case 'NEW':
      return {
        action: 'start-planning',
        title: 'Start blind multi-agent planning',
        ctaLabel: 'Start planning',
        reason:
          'Generate repository context, check for ambiguities, and launch independent blind plan proposals with cross-reviews.',
        tone: 'neutral',
        secondaryChips
      }

    case 'WORKBENCH_READY':
      return {
        action: 'synthesize-master',
        title: 'Synthesize verified Master Plan',
        ctaLabel: 'Synthesize master plan',
        reason: `${state.activeProposalCount} plan proposal(s) and ${state.proposalReviewCount} review(s) are ready to merge into a verified master plan.`,
        tone: 'attention',
        secondaryChips
      }

    case 'MASTER_NEEDS_REVISION': {
      const violations = state.masterPlanState.findingsLedgerCheck?.violations?.length ?? 0
      const unverifiedPasses = state.masterPlanState.passStatuses.filter((p) => !p.verified).length
      const openCount = violations > 0 ? violations : unverifiedPasses
      return {
        action: 'revise-master',
        title:
          openCount > 0
            ? `Review ${openCount} open ${openCount === 1 ? 'finding' : 'findings'} & revise master plan`
            : 'Revise master plan to pass verification',
        ctaLabel:
          openCount > 0
            ? `Review ${openCount} open ${openCount === 1 ? 'finding' : 'findings'} → Revise`
            : 'Revise master plan',
        reason:
          violations > 0
            ? `${violations} findings ledger or heading verification issue(s) remain before approval.`
            : `${unverifiedPasses || 1} review pass(es) still need verification on the latest revision.`,
        tone: 'attention',
        secondaryChips
      }
    }

    case 'MASTER_VERIFIED':
      return {
        action: 'approve-and-split',
        title: 'Master plan verified and ready to approve',
        ctaLabel: 'Approve & split',
        reason: hasStaleBrief
          ? 'All headings, findings ledger checks, and review passes are verified. Acknowledge the updated brief to approve and split.'
          : 'All required headings, findings ledger checks, and review passes are verified.',
        tone: 'success',
        secondaryChips
      }

    case 'HUMAN_EDITED_DIFF_READY':
      return {
        action: 'review-edits-and-approve',
        title: 'Your edits passed heading & findings ledger checks',
        ctaLabel: 'Review edits & approve',
        reason:
          'Review your diff since the last verified revision and approve directly without re-running every pass.',
        tone: 'human',
        secondaryChips
      }

    case 'APPROVED':
      if (state.canSplit) {
        return {
          action: 'split-into-subtasks',
          title: 'Master plan approved — decompose into subtask DAG',
          ctaLabel: 'Split into subtasks',
          reason:
            'Generate wave-ordered execution subtasks with non-overlapping owned paths and verification commands.',
          tone: 'success',
          secondaryChips
        }
      }
      return {
        action: 'approve-and-split',
        title: 'Master plan approved',
        ctaLabel: 'Approve & split',
        reason: 'Human approval is recorded on the current master plan.',
        tone: 'success',
        secondaryChips
      }

    case 'SPLIT_COMPLETE':
      if (state.canImplement) {
        const started = Boolean(state.implementation?.started)
        return {
          action: started ? 'resume-implementation' : 'start-implementation',
          title: started ? 'Subtasks are ready to continue building' : 'Subtasks are ready to build',
          ctaLabel: started ? 'Resume build' : 'Start build',
          reason: started
            ? 'Landed work is kept. The build continues with the remaining subtasks.'
            : 'Agents build each subtask in its own copy of the repository, wave by wave, and land it on a separate branch after checks and review.',
          tone: 'attention',
          secondaryChips
        }
      }
      return {
        action: 'view-subtask-dag',
        title: 'Approved and split into execution waves',
        ctaLabel: 'View subtask DAG',
        reason: 'Inspect wave ordering, dependencies, and owned paths in the Subtask DAG view.',
        tone: 'success',
        secondaryChips
      }

    case 'IMPLEMENTATION_PAUSED': {
      const pause = state.implementation?.pause
      if (pause) {
        const pres = PAUSE_REASON_PRESENTATION[pause.reason]
        // Other scopes are waves and the baseline, which mean little to a reader
        const isSubtaskPause = state.implementation!.subtasks.some((t) => t.subtaskId === pause.scopeId)
        const message = /[.!?]$/.test(pause.message) ? pause.message : `${pause.message}.`
        // The server refuses to resume while implementation is switched off.
        const cannotResume =
          pres.action === 'resume-implementation' && state.canImplement === false
        return {
          action: cannotResume ? 'resolve-implementation' : pres.action,
          title: isSubtaskPause ? `${pause.scopeId}: ${pres.title}` : pres.title,
          ctaLabel: cannotResume ? 'See build status' : pres.ctaLabel,
          reason: cannotResume
            ? 'Implementation is switched off in the settings. Enable it to resume the build.'
            : `${message} ${pres.guidance}`,
          tone: 'attention',
          secondaryChips
        }
      }
      return {
        action: 'resolve-implementation',
        title: 'The build is paused',
        ctaLabel: 'See what is needed',
        reason: 'Work remains and a decision is needed before the build can continue.',
        tone: 'attention',
        secondaryChips
      }
    }

    case 'PLAN_INVALIDATED':
      return {
        action: 'revise-master',
        title: 'A builder found a problem in the plan',
        ctaLabel: 'Revise Master Plan',
        reason: 'Review the escalation, then revise and approve the plan again.',
        tone: 'danger',
        secondaryChips
      }

    case 'READY_TO_MERGE':
      return {
        action: 'view-merge-instructions',
        title: 'Every wave passed and the branch is ready',
        ctaLabel: 'Show merge commands',
        reason: `SmartFlows never merges for you. Review ${
          state.implementation?.branch ? `branch ${state.implementation.branch}` : 'the branch'
        }, then merge it yourself.`,
        tone: 'success',
        secondaryChips
      }
  }
}

export interface StepperStage {
  id: LifecycleStageId
  label: string
  status: 'done' | 'current' | 'attention' | 'upcoming'
  caption?: string
}

const STAGE_ORDER: Array<{ id: LifecycleStageId; label: string }> = [
  { id: 'brief', label: 'Brief' },
  { id: 'clarify', label: 'Clarify' },
  { id: 'plans', label: 'Plans & Reviews' },
  { id: 'master', label: 'Master Plan' },
  { id: 'approved', label: 'Approved & Split' }
]
const IMPLEMENT_STAGE = { id: 'implement', label: 'Build' } as const

/** Planning-only tasks keep the five planning stages. */
export function showsImplementStage(state: EvaluatedTaskStateDto): boolean {
  return (
    state.implementation !== undefined ||
    Boolean(state.canImplement) ||
    getBadgePresentation(state.badge).stage === 'implement'
  )
}

export function deriveLifecycleStages(state: EvaluatedTaskStateDto): StepperStage[] {
  const pres = getBadgePresentation(state.badge)
  const showImplement = showsImplementStage(state)
  const stages = showImplement ? [...STAGE_ORDER, IMPLEMENT_STAGE] : STAGE_ORDER
  const currentIdx = stages.findIndex((s) => s.id === pres.stage)

  // SPLIT_COMPLETE describes the split, not a build that has not run yet
  const captionStageId = state.badge === 'SPLIT_COMPLETE' ? 'approved' : stages.at(-1)!.id

  return stages.map((s, idx) => {
    if (state.badge === 'SPLIT_COMPLETE' && s.id === 'implement') {
      return state.canImplement
        ? { id: s.id, label: s.label, status: 'current', caption: 'Ready to build' }
        : { id: s.id, label: s.label, status: 'upcoming' }
    }
    if (state.badge === 'SPLIT_COMPLETE' || state.badge === 'COMPLETED') {
      return {
        id: s.id,
        label: s.label,
        status: 'done',
        ...(s.id === captionStageId ? { caption: pres.caption } : {})
      }
    }
    if (state.badge === 'CANCELLED') {
      return {
        id: s.id,
        label: s.label,
        status: idx === 0 ? 'current' : 'upcoming',
        ...(idx === 0 ? { caption: pres.caption } : {})
      }
    }
    if (idx < currentIdx) {
      return { id: s.id, label: s.label, status: 'done' }
    }
    if (idx === currentIdx) {
      const needsAttention =
        state.badge === 'CONFLICT' ||
        state.badge === 'NEEDS_CLARIFICATION' ||
        state.badge === 'MASTER_NEEDS_REVISION' ||
        state.badge === 'IMPLEMENTATION_PAUSED' ||
        state.badge === 'PLAN_INVALIDATED'
      return {
        id: s.id,
        label: s.label,
        status: needsAttention ? 'attention' : 'current',
        caption: pres.caption
      }
    }
    return { id: s.id, label: s.label, status: 'upcoming' }
  })
}

export interface OriginPillInfo {
  label: string
  href: string
  prHref?: string
}

export function originPill(task: { origin?: TaskOriginWire | null }): OriginPillInfo | null {
  const origin = task.origin
  if (!origin || origin.kind !== 'github') return null
  return {
    label: `Issue #${origin.issueNumber}`,
    href: origin.issueUrl,
    ...(origin.prUrl ? { prHref: origin.prUrl } : {})
  }
}
