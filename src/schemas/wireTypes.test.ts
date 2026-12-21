import { describe, expect, it } from 'vitest'
import type { TaskLifecycleBadge as StateTaskLifecycleBadge } from '../engine/state'
import type { SmartFlowsLiveEvent } from '../engine/workflows'
import type { LiveAgentRunSummary } from '../server/app'
import type {
  LiveEventWire,
  LiveRunSummaryWire,
  TaskLifecycleBadge as WireTaskLifecycleBadge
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

describe('wireTypes compile-time parity', () => {
  it('keeps wire types aligned with Node engine and server types', () => {
    expect(_badgeParity).toBe(true)
    expect(_liveEventParity).toBe(true)
    expect(_liveRunSummaryParity).toBe(true)
  })
})
