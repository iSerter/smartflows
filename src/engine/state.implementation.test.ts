import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TaskManifestSchema, type CommandKind, type TaskManifest } from '../schemas/artifacts'
import { resolveEffectiveConfig } from '../schemas/presets'
import type { PauseReasonWire } from '../schemas/wireTypes'
import type { ImplementationState } from './implementation/contracts'
import { evaluateTaskState } from './state'
import { sha256File, writeJsonAtomic } from './utils'

const planning = resolveEffectiveConfig({ version: 1 })
const factory = {
  ...planning,
  implementation: { ...planning.implementation, enabled: true }
}
const autoSplit = {
  ...factory,
  planning: {
    ...factory.planning,
    synthesis: { ...factory.planning.synthesis, allowAutoApproveForSplit: true }
  }
}

const impl = (over: Partial<ImplementationState> = {}): ImplementationState => ({
  started: true,
  running: false,
  readyToMerge: false,
  currentWave: 0,
  waves: [],
  subtasks: [],
  readySubtaskIds: [],
  landedSubtaskIds: [],
  pause: null,
  openEscalations: [],
  warnings: [],
  ...over
})
const paused = (reason: PauseReasonWire) =>
  impl({ pause: { reason, message: 'Engine detail', evidencePaths: [] } })
const escalated = (over: Partial<ImplementationState> = {}) =>
  impl({
    openEscalations: [
      {
        id: 'E01',
        scopeId: 'T01',
        findingIds: [],
        evidence: 'e',
        affectedHeadings: [],
        proposedPlanDelta: 'd',
        createdAt: 'now'
      }
    ],
    ...over
  })
const NOT_STARTED = impl({ started: false })
const READY = impl({ readyToMerge: true })
const RUNNING = impl({ running: true })

let taskDir: string
let manifest: TaskManifest

const masterPath = () => path.join(taskDir, '02-master-plan.md')

function lease(...commands: CommandKind[]): void {
  writeJsonAtomic(path.join(taskDir, '.smartflows/runtime.json'), {
    inFlight: commands.map((command) => ({
      runId: command,
      command,
      pid: 1,
      processStartTime: '',
      startedAt: 'now'
    }))
  })
}
function conflict(): void {
  manifest.conflict = {
    target: '02-master-plan.md',
    expectedSha256: 'a',
    humanSha256: 'b',
    candidatePath: 'c.md',
    detectedAt: 'now'
  } as TaskManifest['conflict']
}
function resolve(status: 'COMPLETED' | 'CANCELLED'): void {
  manifest.resolution = { status, resolvedBy: 'human', resolvedAt: 'now' } as TaskManifest['resolution']
}
function askQuestion(): void {
  writeJsonAtomic(path.join(taskDir, 'data/00-clarifications.json'), {
    generatedAt: 'now',
    agentId: 'a',
    briefSha256: 'b',
    questions: [
      { id: 'Q1', question: 'q', whyCodeCannotAnswer: 'w', options: ['a', 'b'], defaultOption: 'a' }
    ]
  })
  manifest.clarifications = { path: 'data/00-clarifications.json', sha256: 'a', briefSha256: 'b' }
}

const evaluate = (implementation?: ImplementationState, config = factory) =>
  evaluateTaskState({ taskDir, manifest, config, ...(implementation ? { implementation } : {}) })
const badge = (implementation?: ImplementationState) => evaluate(implementation).badge

beforeEach(() => {
  taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-state-impl-'))
  fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Brief\n')
  fs.writeFileSync(masterPath(), '# Plan\n')
  const sha256 = sha256File(masterPath())
  manifest = TaskManifestSchema.parse({
    slug: 'x',
    createdAt: 'now',
    updatedAt: 'now',
    preset: 'plan-standard',
    brief: { path: '00-task-brief.md', sha256: sha256File(path.join(taskDir, '00-task-brief.md')) },
    proposals: [
      {
        id: 'P01',
        path: '01-plan-proposal-01.md',
        sha256: 'a',
        briefSha256: 'b',
        createdAt: 'now',
        agentId: 'claude-opus',
        configuredModel: 'opus',
        modelSource: 'configured',
        family: 'anthropic',
        status: 'active',
        blind: true
      }
    ],
    approval: { status: 'APPROVED', approvedBy: 'human', approvedAt: 'now', approvedSha256: sha256 },
    taskGraph: {
      path: 'data/03-task-graph.json',
      sha256: 'g',
      approvedMasterSha256: sha256,
      renderedSubtaskPaths: []
    }
  })
})
afterEach(() => fs.rmSync(taskDir, { recursive: true, force: true }))

describe('planning-only output', () => {
  it('adds no fields and ends at the split without an implementation state', () => {
    for (const config of [planning, factory]) {
      const state = evaluate(undefined, config)
      expect(state.badge).toBe('SPLIT_COMPLETE')
      expect(state.nextRunStep).toEqual({
        action: 'done',
        reason: 'Master plan approved and decomposed into subtask DAG.'
      })
      expect(state).not.toHaveProperty('implementation')
      expect(state).not.toHaveProperty('canImplement')
    }
    lease('implement')
    expect(badge()).toBe('RUNNING')
  })

  it('differs only by the new fields when implementation is disabled', () => {
    const { implementation, canImplement, ...rest } = evaluate(NOT_STARTED, planning)
    expect(rest).toEqual(evaluate(undefined, planning))
    expect(implementation).toEqual(NOT_STARTED)
    expect(canImplement).toBe(false)
  })
})

describe('badge precedence', () => {
  it('puts a human resolution above everything', () => {
    lease('implement', 'check')
    for (const status of ['COMPLETED', 'CANCELLED'] as const) {
      resolve(status)
      for (const i of [RUNNING, escalated(), READY, paused('stopped')]) {
        expect(badge(i)).toBe(status)
        expect(evaluate(i).canImplement).toBe(false)
        expect(evaluate(i).nextRunStep.action).toBe('done')
      }
    }
  })

  it('puts IMPLEMENTING above RUNNING, CONFLICT, clarifications and escalations', () => {
    lease('implement', 'propose')
    expect(badge(RUNNING)).toBe('IMPLEMENTING')
    askQuestion()
    expect(badge(RUNNING)).toBe('IMPLEMENTING')
    conflict()
    expect(badge(escalated({ running: true }))).toBe('IMPLEMENTING')
  })

  it('shows RUNNING for other commands, including a check on its own', () => {
    for (const command of ['check', 'propose', 'master'] as const) {
      lease(command)
      for (const i of [NOT_STARTED, escalated(), READY, paused('stopped')]) {
        expect(badge(i)).toBe('RUNNING')
      }
    }
  })

  it('puts CONFLICT and NEEDS_CLARIFICATION above the other new badges', () => {
    askQuestion()
    for (const i of [escalated(), READY, paused('stopped')]) {
      expect(badge(i)).toBe('NEEDS_CLARIFICATION')
      expect(evaluate(i).nextRunStep.action).toBe('pause')
    }
    conflict()
    for (const i of [escalated(), READY, paused('stopped')]) {
      expect(badge(i)).toBe('CONFLICT')
      expect(evaluate(i).canImplement).toBe(false)
    }
  })

  it('puts PLAN_INVALIDATED above READY_TO_MERGE and IMPLEMENTATION_PAUSED', () => {
    expect(badge(escalated({ readyToMerge: true }))).toBe('PLAN_INVALIDATED')
    const state = evaluate(escalated({ pause: paused('stopped').pause }))
    expect(state.badge).toBe('PLAN_INVALIDATED')
    expect(state.canImplement).toBe(false)
    expect(state.nextRunStep).toEqual({
      action: 'pause',
      reason: expect.stringContaining('E01 (T01)')
    })
  })

  it('distinguishes ready, paused and not started once the split is current', () => {
    expect(badge(READY)).toBe('READY_TO_MERGE')
    expect(badge(paused('checks-failed'))).toBe('IMPLEMENTATION_PAUSED')
    expect(badge(NOT_STARTED)).toBe('SPLIT_COMPLETE')
  })
})

describe('plan changes', () => {
  it('lets normal master badges take over after an edit', () => {
    fs.appendFileSync(masterPath(), 'edited\n')
    for (const i of [READY, paused('stopped')]) {
      const state = evaluate(i)
      expect(state.badge).toBe(evaluate().badge)
      expect(state.badge).toBe('MASTER_NEEDS_REVISION')
      expect(state.canImplement).toBe(false)
      expect(state.nextRunStep).toEqual(evaluate().nextRunStep)
    }
  })

  it('shows APPROVED until the split is redone, then the remaining work', () => {
    fs.appendFileSync(masterPath(), 'revised\n')
    const sha256 = sha256File(masterPath())
    manifest.approval!.approvedSha256 = sha256
    expect(badge(paused('stopped'))).toBe('APPROVED')
    expect(evaluate(paused('stopped')).canImplement).toBe(false)
    manifest.taskGraph!.approvedMasterSha256 = sha256
    expect(badge(paused('stopped'))).toBe('IMPLEMENTATION_PAUSED')
    expect(evaluate(paused('stopped')).canImplement).toBe(true)
  })
})

describe('canImplement and nextRunStep', () => {
  it('starts work, and continues an interrupted run', () => {
    expect(evaluate(NOT_STARTED)).toMatchObject({
      canImplement: true,
      nextRunStep: { action: 'implement' }
    })
    // The dead process may still be listed; the caller reported no live lease.
    lease('implement')
    expect(evaluate(paused('interrupted'))).toMatchObject({
      badge: 'IMPLEMENTATION_PAUSED',
      canImplement: true,
      nextRunStep: { action: 'implement' }
    })
  })

  it('stops at a human pause with its reason', () => {
    expect(evaluate(paused('checks-failed')).nextRunStep).toEqual({
      action: 'pause',
      reason: 'Implementation paused (checks-failed): Engine detail'
    })
  })

  it('is done when ready to merge, and never starts a second run', () => {
    expect(evaluate(READY).nextRunStep.action).toBe('done')
    lease('implement')
    expect(evaluate(RUNNING).nextRunStep.action).toBe('pause')
  })

  it('refuses APPROVED_AUTO even when it is allowed for the split', () => {
    manifest.approval!.status = 'APPROVED_AUTO'
    const state = evaluate(NOT_STARTED, autoSplit)
    expect(state.canSplit).toBe(true)
    expect(state.canImplement).toBe(false)
    expect(state.nextRunStep).toEqual({
      action: 'pause',
      reason: expect.stringContaining('human approval')
    })
  })
})
