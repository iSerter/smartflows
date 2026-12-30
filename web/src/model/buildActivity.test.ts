import { describe, expect, it } from 'vitest'
import type { ImplementationActivityWire, ImplementationStateWire } from '../../../src/schemas/wireTypes'
import {
  SILENCE_MS,
  activeScopes,
  activityLabel,
  builderLine,
  canCleanUp,
  checkTimeLabel,
  configuredBuilderLabel,
  isSilent,
  lastVerifiedCommit,
  manualWorkOf,
  protectedPathsScope,
  silenceKey
} from './buildActivity'
import { buildWaveBoard } from './implementationModel'

const NOW = Date.parse('2026-01-01T12:00:00Z')
const ago = (ms: number): string => new Date(NOW - ms).toISOString()

const activity = (patch: Partial<ImplementationActivityWire> = {}): ImplementationActivityWire => ({
  phase: 'building',
  agentId: 'claude-opus',
  agentRunId: 'run-1',
  startedAt: ago(125_000),
  ...patch
})

const state = (patch: Partial<ImplementationStateWire> = {}): ImplementationStateWire => ({
  started: true,
  running: false,
  readyToMerge: true,
  currentWave: null,
  waves: [],
  subtasks: [],
  readySubtaskIds: [],
  landedSubtaskIds: [],
  pause: null,
  openEscalations: [],
  warnings: [],
  ...patch
})

const subtask = (patch: object = {}): ImplementationStateWire['subtasks'][number] => ({
  subtaskId: 'T01',
  title: 'First',
  wave: 0,
  status: 'ready',
  audit: 'none',
  checks: 'none',
  passes: [],
  unacknowledgedProtectedPaths: [],
  unsandboxed: false,
  ...patch
})

const finding = {
  id: 'F1',
  sourceId: 'R1',
  scopeId: 'T01',
  severity: 'MINOR' as const,
  title: 'Naming',
  evidence: 'e',
  suggestedFix: 'f',
  file: 'a.ts',
  maybeFixed: false
}

describe('activity', () => {
  it('names the phase, the agent and the elapsed time', () => {
    expect(activityLabel(activity(), NOW)).toBe('Building · claude-opus · 2m 5s')
    expect(activityLabel(activity({ phase: 'checking', agentId: undefined }), NOW)).toBe(
      'Running checks · 2m 5s'
    )
  })

  it('lists subtasks and waves', () => {
    const scopes = activeScopes(
      state({
        subtasks: [subtask({ activity: activity() }), subtask({ subtaskId: 'T02' })],
        waves: [
          { wave: 1, status: 'open', subtaskIds: [], checks: 'none', passes: [], activity: activity() }
        ]
      })
    )
    expect(scopes.map((s) => s.scopeId)).toEqual(['T01', 'W1'])
  })

  it('does not read ready while something works on the subtask', () => {
    const board = buildWaveBoard(
      state({ readyToMerge: false, running: true, subtasks: [subtask({ activity: activity() })], waves: [
        { wave: 0, status: 'open', subtaskIds: ['T01'], checks: 'none', passes: [] }
      ] }),
      { canImplement: true }
    )
    const card = board!.waves[0]!.cards[0]!
    expect(card.status.label).toBe('In progress')
    expect(card.primaryAction?.id).toBe('watch-live')
  })
})

describe('silence', () => {
  it('starts after five minutes without output', () => {
    expect(isSilent(activity({ lastActivityAt: ago(SILENCE_MS - 1) }), NOW)).toBe(false)
    expect(isSilent(activity({ lastActivityAt: ago(SILENCE_MS) }), NOW)).toBe(true)
  })

  it('counts from the start without any output', () => {
    expect(isSilent(activity({ startedAt: ago(SILENCE_MS) }), NOW)).toBe(true)
  })

  it('is never reported for work without an agent', () => {
    for (const phase of ['setup', 'hooks', 'checking', 'landing'] as const) {
      expect(isSilent(activity({ phase, startedAt: ago(SILENCE_MS * 3) }), NOW)).toBe(false)
    }
  })

  it('is a new silence after new output', () => {
    const before = silenceKey({ scopeId: 'T01', activity: activity({ lastActivityAt: ago(2) }) })
    const after = silenceKey({ scopeId: 'T01', activity: activity({ lastActivityAt: ago(1) }) })
    expect(before).not.toBe(after)
  })
})

describe('builders in the start dialog', () => {
  const builder = { scopeId: 'T01', wave: 0, agentId: 'claude-opus', model: 'opus' }

  it('says where each builder comes from', () => {
    expect(builderLine({ ...builder, effort: 'high', source: 'default' })).toBe(
      'T01: claude-opus (opus, high effort) · default'
    )
    expect(builderLine({ ...builder, source: 'wave' })).toContain('set for the wave')
    expect(builderLine({ ...builder, source: 'subtask' })).toContain('set for the subtask')
    expect(builderLine({ ...builder, source: 'override', fallbackFor: 'codex' })).toContain(
      'your choice, in place of codex'
    )
  })

  it('names the agents behind "As configured"', () => {
    expect(configuredBuilderLabel(undefined, 'claude-opus')).toBe('As configured (claude-opus)')
    expect(
      configuredBuilderLabel(
        [
          { ...builder, source: 'default' },
          { ...builder, scopeId: 'T02', agentId: 'codex', source: 'subtask' }
        ],
        'x'
      )
    ).toBe('As configured (claude-opus, codex)')
  })

  it('shows the measured check time', () => {
    expect(checkTimeLabel({ checksMs: 90_000, recordPath: 'c.json' })).toBe('1m 30s')
    expect(checkTimeLabel({ checksMs: 5_000, finalChecksMs: 12_000, recordPath: 'c.json' })).toBe(
      '5.0s, final checks 12s'
    )
  })
})

describe('clean-up', () => {
  const ready = state({ minorFindings: [finding] })

  it('is offered for a ready task with open findings', () => {
    expect(canCleanUp(ready, { canImplement: true })).toBe(true)
  })

  it('is not offered otherwise', () => {
    expect(canCleanUp(state(), { canImplement: true })).toBe(false)
    expect(canCleanUp(state({ minorFindings: [] }), { canImplement: true })).toBe(false)
    expect(canCleanUp({ ...ready, readyToMerge: false }, { canImplement: true })).toBe(false)
    expect(canCleanUp({ ...ready, running: true }, { canImplement: true })).toBe(false)
    expect(canCleanUp(ready, { canImplement: false })).toBe(false)
    expect(canCleanUp(undefined, { canImplement: true })).toBe(false)
  })
})

it('shows the last verified commit only while the task is not ready', () => {
  const sha = { lastVerifiedCommitSha: 'abc' }
  expect(lastVerifiedCommit(state({ ...sha, readyToMerge: false }))).toBe('abc')
  expect(lastVerifiedCommit(state(sha))).toBeNull()
  expect(lastVerifiedCommit(state({ ...sha, readyToMerge: false, running: true }))).toBeNull()
})

it('takes manual work from the task graph before the first build', () => {
  const item = { path: '.claude/x', instructions: 'Edit it' }
  expect(manualWorkOf(undefined, { manualWork: [item, { path: 1 }] })).toEqual([item])
  expect(manualWorkOf(state({ manualWork: [item] }), null)).toEqual([item])
  expect(manualWorkOf(undefined, {})).toEqual([])
})

it('finds the subtask or wave whose protected paths wait, the paused one first', () => {
  const wave = { wave: 1, unacknowledgedProtectedPaths: ['.claude/x'] } as unknown as ImplementationStateWire['waves'][number]
  const waiting = subtask({ unacknowledgedProtectedPaths: ['AGENTS.md'] })
  const paused = { scopeId: 'W1', reason: 'protected-path' } as NonNullable<ImplementationStateWire['pause']>

  expect(protectedPathsScope(state({ subtasks: [subtask()], waves: [wave], pause: paused }))).toBe('W1')
  expect(protectedPathsScope(state({ subtasks: [waiting], waves: [wave], pause: paused }))).toBe('W1')
  expect(protectedPathsScope(state({ subtasks: [waiting], waves: [wave] }))).toBe('T01')
  expect(protectedPathsScope(state({ waves: [wave] }))).toBe('W1')
  expect(protectedPathsScope(state({ subtasks: [subtask()] }))).toBeNull()
})
