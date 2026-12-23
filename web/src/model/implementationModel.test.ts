import { describe, expect, it } from 'vitest'
import type {
  ImplementationStateWire,
  ImplementationSubtaskStateWire,
  PauseReasonWire
} from '../../../src/schemas/wireTypes'
import { buildWaveBoard, deriveMergeInstructions } from './implementationModel'
import { PAUSE_REASON_PRESENTATION } from './taskPresentation'

function makeTask(overrides: Partial<ImplementationSubtaskStateWire> = {}): ImplementationSubtaskStateWire {
  return {
    subtaskId: 'T01',
    title: 'Contracts',
    wave: 0,
    status: 'ready',
    audit: 'none',
    checks: 'none',
    passes: [],
    unacknowledgedProtectedPaths: [],
    unsandboxed: false,
    ...overrides
  }
}

function makeState(
  subtasks: ImplementationSubtaskStateWire[],
  overrides: Partial<ImplementationStateWire> = {}
): ImplementationStateWire {
  return {
    started: true,
    running: false,
    readyToMerge: false,
    currentWave: 0,
    waves: [
      { wave: 0, status: 'open', subtaskIds: subtasks.map((t) => t.subtaskId), checks: 'none', passes: [] }
    ],
    subtasks,
    readySubtaskIds: [],
    landedSubtaskIds: subtasks.filter((t) => t.status === 'landed').map((t) => t.subtaskId),
    pause: null,
    openEscalations: [],
    warnings: [],
    ...overrides
  }
}

const escalation = {
  id: 'E01',
  scopeId: 'T01',
  findingIds: [],
  evidence: 'e',
  affectedHeadings: [],
  proposedPlanDelta: 'd',
  createdAt: '2026-01-01T00:00:00.000Z'
}

const card = (state: ImplementationStateWire, canImplement = true) =>
  buildWaveBoard(state, { canImplement })!.waves[0]!.cards[0]!

describe('buildWaveBoard', () => {
  it('returns null without implementation data', () => {
    expect(buildWaveBoard(null, { canImplement: true })).toBeNull()
    expect(buildWaveBoard(undefined, { canImplement: true })).toBeNull()
  })

  it('maps gates, passes and progress', () => {
    const board = buildWaveBoard(
      makeState([
        makeTask({
          status: 'landed',
          landedCommitSha: 'abc',
          audit: 'passed',
          checks: 'stale',
          passes: [
            {
              passId: 'sec',
              rubric: 'builtin:security',
              status: 'changes-requested',
              openFindingCount: 2,
              sameFamilyWarning: true
            }
          ]
        }),
        makeTask({ subtaskId: 'T02' })
      ]),
      { canImplement: true }
    )!
    expect(board).toMatchObject({ landedCount: 1, totalCount: 2, control: 'resume' })
    expect(board.waves[0]).toMatchObject({ landedCount: 1, totalCount: 2 })
    expect(board.waves[0]!.runAction?.request).toEqual({ action: 'implement', payload: { wave: 0 } })
    const landed = board.waves[0]!.cards[0]!
    expect(landed.audit.label).toBe('Passed')
    expect(landed.checks.label).toBe('Out of date')
    expect(landed.passes[0]).toMatchObject({
      label: 'Changes requested',
      openFindingCount: 2,
      sameFamilyWarning: true
    })
    expect(landed.primaryAction?.id).toBe('view-diff')
    expect(landed.menuActions.map((a) => a.id)).toEqual(['rerun-checks', 'view-findings'])
  })

  it('picks one primary action per status', () => {
    expect(card(makeState([makeTask()])).primaryAction?.request).toEqual({
      action: 'implement',
      payload: { subtaskId: 'T01' }
    })
    expect(card(makeState([makeTask({ status: 'blocked' })])).primaryAction).toBeNull()
    expect(
      card(makeState([makeTask({ status: 'in-progress' })], { running: true })).primaryAction?.id
    ).toBe('watch-live')
    expect(card(makeState([makeTask({ status: 'in-progress' })])).primaryAction?.label).toBe('Resume')
    expect(
      card(makeState([makeTask({ status: 'escalated' })], { openEscalations: [escalation] }))
        .primaryAction?.id
    ).toBe('revise-master')
  })

  it('has a primary action and plain label for every pause reason, never repeated in the menu', () => {
    const special: Partial<Record<PauseReasonWire, string>> = {
      'protected-path': 'ack-protected-paths',
      'baseline-red': 'ack-baseline',
      'rebase-conflict': 'rebuild-fresh',
      'review-blocked': 'view-findings',
      'sandbox-unavailable': 'open-doctor',
      'agent-unavailable': 'open-doctor'
    }
    for (const reason of Object.keys(PAUSE_REASON_PRESENTATION) as PauseReasonWire[]) {
      const c = card(
        makeState([
          makeTask({
            status: 'paused',
            latestBuildId: 'build-01',
            pause: { reason, message: 'why', evidencePaths: [] }
          })
        ])
      )
      expect(c.primaryAction?.id).toBe(special[reason] ?? 'run-subtask')
      expect(c.status.label).toBe(PAUSE_REASON_PRESENTATION[reason].label)
      expect(c.detail).toBe('why')
      const ids = [c.primaryAction!.id, ...c.menuActions.map((a) => a.id)]
      expect(new Set(ids).size).toBe(ids.length)
      expect(ids).toContain('rebuild-fresh')
    }
  })

  it('asks before discarding work and passes the fresh flag', () => {
    const c = card(makeState([makeTask({ status: 'paused', checkpointTreeSha: 'abc' })]))
    const fresh = c.menuActions.find((a) => a.id === 'rebuild-fresh')!
    expect(fresh.needsConfirmation).toBe(true)
    expect(fresh.request).toEqual({ action: 'implement', payload: { subtaskId: 'T01', fresh: true } })
  })

  it('offers nothing that starts work while running, disabled or escalated', () => {
    const subtasks = [makeTask({ status: 'paused', latestBuildId: 'build-01' })]
    const running = buildWaveBoard(makeState(subtasks, { running: true }), { canImplement: true })!
    const disabled = buildWaveBoard(makeState(subtasks), { canImplement: false })!
    const escalated = buildWaveBoard(makeState(subtasks, { openEscalations: [escalation] }), {
      canImplement: true
    })!
    for (const board of [running, disabled, escalated]) {
      const c = board.waves[0]!.cards[0]!
      const actions = [c.primaryAction, board.waves[0]!.runAction, ...c.menuActions]
      expect(actions.some((a) => a?.request?.action === 'implement')).toBe(false)
    }
    expect([running.control, disabled.control, escalated.control]).toEqual(['stop', null, null])
    // Checks use no tokens and cannot land anything, so an escalation does not block them
    expect(escalated.waves[0]!.cards[0]!.menuActions.map((a) => a.id)).toContain('rerun-checks')
    expect(running.waves[0]!.cards[0]!.menuActions.map((a) => a.id)).not.toContain('rerun-checks')
  })

  it('derives the run-level control', () => {
    const control = (overrides: Partial<ImplementationStateWire>) =>
      buildWaveBoard(makeState([makeTask()], overrides), { canImplement: true })!.control
    expect(control({ started: false })).toBe('start')
    expect(control({})).toBe('resume')
    expect(control({ readyToMerge: true })).toBeNull()
  })
})

describe('deriveMergeInstructions', () => {
  it('returns copyable commands only when ready', () => {
    expect(deriveMergeInstructions(makeState([], { branch: 'smartflows/x' }))).toBeNull()
    expect(
      deriveMergeInstructions(
        makeState([], { readyToMerge: true, branch: 'smartflows/x', baseSha: 'aaa', tipSha: 'bbb' })
      )
    ).toEqual({
      branch: 'smartflows/x',
      tipSha: 'bbb',
      commands: ['git log --oneline aaa..smartflows/x', 'git merge --no-ff smartflows/x']
    })
  })

  it('quotes branch names the shell would interpret', () => {
    const result = deriveMergeInstructions(makeState([], { readyToMerge: true, branch: "a;b'$(c)" }))
    expect(result!.commands).toEqual([`git merge --no-ff 'a;b'\\''$(c)'`])
  })
})
