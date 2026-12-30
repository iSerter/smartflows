import { describe, expect, it } from 'vitest'
import { LiveRuns } from './liveRuns'

const at = (n: number): string => new Date(Date.UTC(2026, 0, 1) + n * 1000).toISOString()

function start(runs: LiveRuns, n: number, taskSlug = 'a'): void {
  runs.record('p', {
    type: 'agent-run-started', agentRunId: `r${n}`, taskSlug, command: 'propose', agentId: 'x',
    provider: 'fake', model: 'm', startedAt: at(n)
  })
}
const finish = (runs: LiveRuns, n: number, ok = true): void =>
  runs.record('p', {
    type: 'agent-run-finished', agentRunId: `r${n}`, taskSlug: 'a', agentId: 'x', ok, durationMs: 1
  })

describe('LiveRuns', () => {
  it('never drops a running run, however many finished after it', () => {
    const runs = new LiveRuns()
    for (let n = 0; n < 150; n++) start(runs, n)
    for (let n = 150; n < 500; n++) {
      start(runs, n)
      finish(runs, n)
    }
    const listed = runs.list()
    expect(listed.filter((r) => r.status === 'running')).toHaveLength(150)
    const finished = listed.filter((r) => r.status !== 'running')
    expect(finished).toHaveLength(100)
    expect(finished[0]!.agentRunId).toBe('r499')
    expect(finished.at(-1)!.agentRunId).toBe('r400')
  })

  it('keeps the latest 200 finished runs, by the time they ended', () => {
    const runs = new LiveRuns()
    start(runs, 0, 'old')
    for (let n = 1; n <= 200; n++) {
      start(runs, n)
      finish(runs, n)
    }
    finish(runs, 0, false)
    expect(runs.list({ slug: 'old' })).toMatchObject([{ agentRunId: 'r0', status: 'failed' }])
    for (let n = 201; n <= 400; n++) {
      start(runs, n)
      finish(runs, n)
    }
    expect(runs.list({ slug: 'old' })).toEqual([])
  })

  it('filters, and keeps the latest events of a run only', () => {
    const runs = new LiveRuns()
    start(runs, 1)
    start(runs, 2, 'b')
    for (let n = 0; n < 300; n++) {
      runs.record('p', {
        type: 'agent-cli-event', agentRunId: 'r1', taskSlug: 'a', agentId: 'x',
        event: { kind: 'text', text: String(n) } as never
      })
    }
    expect(runs.list({ projectId: 'other' })).toEqual([])
    const [run] = runs.list({ projectId: 'p', slug: 'a' })
    expect(Date.parse(run!.lastActivityAt!)).toBeGreaterThan(Date.parse(run!.startedAt))
    expect(run!.recentEvents).toHaveLength(250)
    expect(run!.recentEvents.at(-1)).toMatchObject({ text: '299' })
  })
})
