import { describe, expect, it } from 'vitest'
import type { TaskLifecycleBadge as StateTaskLifecycleBadge } from '../engine/state'
import type { ImplementationState } from '../engine/implementation/contracts'
import type { SmartFlowsLiveEvent } from '../engine/workflows'
import {
  GithubStateSchema,
  TaskWorktreeIndexSchema,
  type GithubProjectStatus,
  type IssueStage
} from '../github/types'
import type { EscalationRecord, PauseReason } from './implementation'
import type { LiveAgentRunSummary } from '../server/app'
import {
  alertSeverityRank,
  type DoctorAlertSeverity,
  type GithubStatusWire,
  type ImplementationEscalationWire,
  type ImplementationStateWire,
  type IssueStageWire,
  type LiveEventWire,
  type LiveRunSummaryWire,
  type PauseReasonWire,
  type TaskLifecycleBadge as WireTaskLifecycleBadge
} from './wireTypes'

type AssertAssignable<T, _U extends T> = true
type AssertEqual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never

// Compile-time parity checks enforced by root `tsc --noEmit`
const _badgeParity: AssertEqual<StateTaskLifecycleBadge, WireTaskLifecycleBadge> = true
const _liveEventParity: AssertAssignable<
  LiveEventWire,
  SmartFlowsLiveEvent & { projectId: string }
> = true
const _liveRunSummaryParity: AssertAssignable<LiveRunSummaryWire, LiveAgentRunSummary> = true
const _stageParity: AssertEqual<IssueStage, IssueStageWire> = true
const _githubStatusParity: AssertEqual<GithubProjectStatus, GithubStatusWire> = true
const _pauseReasonParity: AssertEqual<PauseReason, PauseReasonWire> = true
const _implStateParity: AssertEqual<ImplementationState, ImplementationStateWire> = true
const _escalationParity: AssertAssignable<ImplementationEscalationWire, EscalationRecord> = true

describe('wireTypes compile-time parity', () => {
  it('keeps wire types aligned with Node engine and server types', () => {
    expect(_badgeParity).toBe(true)
    expect(_liveEventParity).toBe(true)
    expect(_liveRunSummaryParity).toBe(true)
    expect(_stageParity).toBe(true)
    expect(_githubStatusParity).toBe(true)
    expect(_pauseReasonParity).toBe(true)
    expect(_implStateParity).toBe(true)
    expect(_escalationParity).toBe(true)
  })

  it('orders DoctorAlert severities via alertSeverityRank', () => {
    const severities: DoctorAlertSeverity[] = ['info', 'critical', 'warning']
    const sorted = [...severities].sort((a, b) => alertSeverityRank(a) - alertSeverityRank(b))
    expect(sorted).toEqual(['critical', 'warning', 'info'])
  })

  it('parses minimal GithubStateSchema and rejects wrong version', () => {
    const valid = GithubStateSchema.parse({
      version: 1,
      repo: 'owner/repo',
      instanceId: 'inst-1',
      endpoints: { issueEvents: {}, issueComments: {} },
      processedTriggers: {},
      intakeTimestamps: [],
      issues: {}
    })
    expect(valid.version).toBe(1)

    expect(() =>
      GithubStateSchema.parse({
        version: 2,
        repo: 'owner/repo',
        instanceId: 'inst-1',
        endpoints: { issueEvents: {}, issueComments: {} },
        processedTriggers: {},
        intakeTimestamps: [],
        issues: {}
      })
    ).toThrow()
  })

  it('round-trips TaskWorktreeIndexSchema', () => {
    const sample = {
      version: 1 as const,
      entries: [
        {
          slug: 'gh-42-fix-bug',
          worktreeDir: '/tmp/worktrees/repo-123/gh-42-fix-bug',
          branch: 'smartflows/gh-42-fix-bug',
          baseBranch: 'main',
          baseSha: 'abc123def456',
          issueNumber: 42,
          createdAt: '2026-12-21T00:00:00.000Z',
          source: 'github' as const
        }
      ]
    }
    expect(TaskWorktreeIndexSchema.parse(JSON.parse(JSON.stringify(sample)))).toEqual(sample)
  })
})
