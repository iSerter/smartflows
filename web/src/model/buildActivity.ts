import type { BatchCostPreviewDto } from '../api'
import type {
  FlakyCheckWire,
  ImplementationActivityWire,
  ImplementationStateWire,
  ManualWorkWire
} from '../../../src/schemas/wireTypes'
import { formatDurationMs, formatElapsedFromIso } from '../lib/format'

/** An agent without output for this long may be thinking, or the machine may have slept. */
export const SILENCE_MS = 5 * 60_000

export const BACKEND_NAMES: Record<string, string> = {
  local: 'This machine, without a sandbox',
  auto: 'Automatic sandbox (Tart or Docker)',
  docker: 'Docker container',
  tart: 'Tart virtual machine'
}

const PHASE_LABELS: Record<ImplementationActivityWire['phase'], string> = {
  setup: 'Setting up',
  building: 'Building',
  hooks: 'Running hooks',
  checking: 'Running checks',
  reviewing: 'Reviewing',
  landing: 'Landing'
}

export interface ActiveScope {
  /** A subtask ID, or `W<N>` for a wave. */
  scopeId: string
  activity: ImplementationActivityWire
}

export function activeScopes(state: ImplementationStateWire): ActiveScope[] {
  return [
    ...state.subtasks.flatMap((t) =>
      t.activity ? [{ scopeId: t.subtaskId, activity: t.activity }] : []
    ),
    ...state.waves.flatMap((w) =>
      w.activity ? [{ scopeId: `W${w.wave}`, activity: w.activity }] : []
    )
  ]
}

export function phaseLabel(activity: ImplementationActivityWire): string {
  return PHASE_LABELS[activity.phase] ?? activity.phase
}

/** Such as `Building · claude-opus · 2m 5s`. */
export function activityLabel(activity: ImplementationActivityWire, now: number): string {
  return [phaseLabel(activity), activity.agentId, formatElapsedFromIso(activity.startedAt, now)]
    .filter(Boolean)
    .join(' · ')
}

/** Only agents write output, so setup, hooks, checks and landing are never called silent. */
export function isSilent(activity: ImplementationActivityWire, now: number): boolean {
  if (activity.phase !== 'building' && activity.phase !== 'reviewing') return false
  const last = Date.parse(activity.lastActivityAt ?? activity.startedAt)
  return Number.isFinite(last) && now - last >= SILENCE_MS
}

/** Changes with new output or a new run, so that each silence is checked once. */
export function silenceKey({ scopeId, activity }: ActiveScope): string {
  return [scopeId, activity.agentRunId ?? activity.startedAt, activity.lastActivityAt ?? ''].join(' ')
}

export function flakyWarning(flaky: FlakyCheckWire): string {
  const files = flaky.files.length > 0 ? ` (${flaky.files.join(', ')})` : ''
  return `${flaky.scopeId}: \`${flaky.command}\` failed and passed when it ran again, so it may be flaky${files}.`
}

export function flakyChecks(state: ImplementationStateWire): FlakyCheckWire[] {
  return [...state.subtasks, ...state.waves].flatMap((scope) => scope.flakyChecks ?? [])
}

/** A clean-up is offered only for a ready task with open findings. */
export function canCleanUp(
  state: ImplementationStateWire | null | undefined,
  opts: { canImplement: boolean }
): boolean {
  return Boolean(
    opts.canImplement &&
      state?.readyToMerge &&
      !state.running &&
      state.openEscalations.length === 0 &&
      state.minorFindings?.length
  )
}

/** Protected paths of a wave fix or clean-up that wait for a human. */
export function wavePaths(state: ImplementationStateWire, wave: number): string[] {
  return state.waves.find((w) => w.wave === wave)?.unacknowledgedProtectedPaths ?? []
}

/**
 * The scope whose protected paths the next action acknowledges: a subtask ID or
 * `W<N>`. The paused scope comes first, then any other that waits.
 */
export function protectedPathsScope(state: ImplementationStateWire): string | null {
  const waiting = [
    ...state.subtasks
      .filter((t) => t.unacknowledgedProtectedPaths.length > 0)
      .map((t) => t.subtaskId),
    ...state.waves.filter((w) => wavePaths(state, w.wave).length > 0).map((w) => `W${w.wave}`)
  ]
  const paused = state.pause?.scopeId
  return (paused && waiting.includes(paused) ? paused : waiting[0]) ?? null
}

/** The commit that can still be merged while later work keeps the task from being ready. */
export function lastVerifiedCommit(state: ImplementationStateWire): string | null {
  if (state.readyToMerge || state.running) return null
  return state.lastVerifiedCommitSha ?? null
}

/** From the build state, or from the task graph right after the split. */
export function manualWorkOf(
  state: ImplementationStateWire | null | undefined,
  taskGraph: { manualWork?: unknown } | null | undefined
): ManualWorkWire[] {
  if (state?.manualWork) return state.manualWork
  const listed = taskGraph?.manualWork
  if (!Array.isArray(listed)) return []
  return listed.filter(
    (m): m is ManualWorkWire =>
      typeof m?.path === 'string' && typeof m?.instructions === 'string'
  )
}

type PreviewBuilder = NonNullable<BatchCostPreviewDto['builders']>[number]

const SOURCE_LABELS: Record<PreviewBuilder['source'], string> = {
  default: 'default',
  wave: 'set for the wave',
  subtask: 'set for the subtask',
  override: 'your choice'
}

export function builderLine(builder: PreviewBuilder): string {
  const model = [builder.model, builder.effort && `${builder.effort} effort`].filter(Boolean).join(', ')
  const fallback = builder.fallbackFor ? `, in place of ${builder.fallbackFor}` : ''
  return `${builder.scopeId}: ${builder.agentId} (${model}) · ${SOURCE_LABELS[builder.source]}${fallback}`
}

/** What "As configured" stands for. */
export function configuredBuilderLabel(
  builders: PreviewBuilder[] | undefined,
  defaultAgent: string | undefined
): string {
  const agents = [...new Set(builders?.map((b) => b.agentId) ?? [])]
  const names = agents.length > 0 ? agents.join(', ') : defaultAgent
  return names ? `As configured (${names})` : 'As configured'
}

export function checkTimeLabel(duration: NonNullable<BatchCostPreviewDto['checkDuration']>): string {
  const final = duration.finalChecksMs
  return `${formatDurationMs(duration.checksMs)}${
    final === undefined ? '' : `, final checks ${formatDurationMs(final)}`
  }`
}
