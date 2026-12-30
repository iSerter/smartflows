import { describe, expect, it } from 'vitest'
import { waitForTask } from './waitForTask'

/** An engine whose polls find `inFlight` runs, one number per poll. The last one repeats. */
function harness(inFlight: number[], badge = 'WORKBENCH_READY') {
  let polls = 0
  const out: string[] = []
  const state = { exitCode: 0 }
  const params = {
    engine: {
      getTaskStatus: async () => {
        const runs = inFlight[Math.min(polls++, inFlight.length - 1)]!
        return { taskDir: '/tmp/task', state: { slug: 'demo', badge, inFlightRuns: Array(runs) } } as never
      }
    },
    repoRoot: '/tmp/repo',
    slug: 'demo',
    untilPause: true,
    json: false,
    timeoutMs: 60_000,
    out: (l: string) => out.push(l),
    setExitCode: (code: number) => {
      state.exitCode = code
    },
    pollMs: 1,
    graceMs: 0
  }
  return { params, out, state, polls: () => polls }
}

describe('waitForTask', () => {
  it('needs two idle polls in a row, so a gap between two steps does not settle', async () => {
    const h = harness([1, 0, 1, 0, 0])
    await waitForTask(h.params)
    expect(h.polls()).toBe(5)
    expect(h.out).toEqual(["Task 'demo' settled at [WORKBENCH_READY]."])
    expect(h.state.exitCode).toBe(42)
  })

  it('exits 0 for a finished state, and without --until-pause', async () => {
    const ready = harness([0], 'READY_TO_MERGE')
    await waitForTask(ready.params)
    expect(ready.state.exitCode).toBe(0)
    const paused = harness([0])
    await waitForTask({ ...paused.params, untilPause: false })
    expect(paused.state.exitCode).toBe(0)
  })

  it('prints the state as JSON', async () => {
    const h = harness([0])
    await waitForTask({ ...h.params, json: true })
    expect(JSON.parse(h.out.join('\n'))).toMatchObject({ slug: 'demo', badge: 'WORKBENCH_READY' })
  })

  it('times out while runs are in flight, but not on an idle task', async () => {
    await expect(waitForTask({ ...harness([1]).params, timeoutMs: 0 })).rejects.toThrow(/Timed out/)
    const idle = harness([0])
    await waitForTask({ ...idle.params, timeoutMs: 0 })
    expect(idle.out).toHaveLength(1)
  })
})
