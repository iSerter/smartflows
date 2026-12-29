import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { clearStopRequest, loadImplementationRecords, writeImplementationRecord, writeStopRequest } from './records'
import { createLandingQueue, sortReasons } from './scheduler'
import type { Lander, LandingRequest } from './contracts'
import { BRANCH, installLandingFixture, sh, taskDir } from './testing/landingFixture'
import { gateFailure } from './testing/runnerFixture'
import { setupSchedule } from './testing/scheduleFixture'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const own = (id: string) => ({ files: { [`src/${id}.ts`]: `${id}\n` } })
const landedOrder = () =>
  loadImplementationRecords(taskDir)
    .landing.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    .map((l) => l.scopeId)

describe('runSchedule', () => {
  it('runs three waves to the end, and builds nothing twice on resume', async () => {
    const seen: Record<string, string[]> = {}
    const t = await setupSchedule({
      stepFor: ({ item, startTreeSha }) => {
        seen[item.scopeId] = sh(['ls-tree', '-r', '--name-only', startTreeSha, 'src/']).split('\n')
        return own(item.scopeId)
      }
    })
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge', reasons: [], warnings: [] })
    const order = landedOrder()
    // T02 and T03 are built in parallel, so either of them may land first.
    expect([order[0], ...order.slice(1, 3).sort(), ...order.slice(3)]).toEqual(['T01', 'T02', 'T03', 'T04'])
    // A wave always starts from everything the waves before it landed.
    expect(seen.T02).toContain('src/T01.ts')
    expect(seen.T04).toEqual(expect.arrayContaining(['src/T02.ts', 'src/T03.ts']))
    expect(t.milestones.map((m) => [m.kind, m.wave, m.landingLock?.isHeld()])).toEqual([
      ['wave-complete', 0, false], ['wave-complete', 1, false], ['wave-complete', 2, false],
      ['ready-to-merge', undefined, undefined]
    ])
    expect(t.records().gate.map((g) => [g.scopeId, g.final])).toEqual([
      ['W0', false], ['W1', false], ['W2', true]
    ])

    t.log.length = 0
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.log).toEqual([])
  })

  it('holds the landing lock during the wave milestone and survives its failure', async () => {
    const t = await setupSchedule()
    const held: unknown[] = []
    const result = await t.schedule({
      selection: { wave: 0 },
      onMilestone: async (m) => {
        held.push(m.landingLock?.isHeld())
        throw new Error('GitHub is down')
      }
    })
    expect(held).toEqual([true, undefined])
    expect(result).toMatchObject({ outcome: 'paused', reasons: [{ reason: 'wave-complete' }] })
    expect(result.warnings[0]).toContain('GitHub is down')
    expect(landedOrder()).toEqual(['T01'])
  })

  it('respects maxConcurrent', async () => {
    for (const maxConcurrent of [1, 2]) {
      fs.rmSync(path.join(taskDir, 'data', '04-implementation'), { recursive: true, force: true })
      if (sh(['branch', '--list', BRANCH])) sh(['branch', '-qD', BRANCH])
      let running = 0
      let most = 0
      const t = await setupSchedule({
        implementation: { sandbox: { maxConcurrent } as never },
        stepFor: async ({ item }) => {
          most = Math.max(most, ++running)
          await new Promise((r) => setTimeout(r, 150))
          running -= 1
          return own(item.scopeId)
        }
      })
      await t.schedule({ selection: { wave: 0 } })
      await t.schedule({ selection: { wave: 1 } })
      expect(most).toBe(maxConcurrent)
    }
  })

  it('lets a sibling checkpoint after a pause, and records every reason', async () => {
    let startedThird!: () => void
    const third = new Promise<void>((r) => (startedThird = r))
    const t = await setupSchedule({
      stepFor: async ({ item }) => {
        if (item.scopeId === 'T02') {
          await third
          return { fail: gateFailure({ reason: 'agent-unavailable', message: 'no login' }) }
        }
        if (item.scopeId === 'T03') {
          startedThird()
          // Until the pause of T02 has been noticed.
          await new Promise((r) => setTimeout(r, 500))
        }
        return own(item.scopeId)
      }
    })
    const result = await t.schedule()
    expect(result).toMatchObject({
      outcome: 'paused',
      reasons: [
        { reason: 'agent-unavailable', scopeId: 'T02' },
        { reason: 'stopped', scopeId: 'T03', message: expect.stringContaining('T02 paused') }
      ]
    })
    expect(t.records().build.map((b) => b.scopeId)).toContain('T03')
    expect(landedOrder()).toEqual(['T01'])
    expect(t.records()['run-end']).toMatchObject([{ outcome: 'paused' }])
    expect(t.milestones.at(-1)).toMatchObject({ kind: 'paused', pauseReason: 'agent-unavailable', leaseRunId: 'lease' })
  })

  it('starts nothing new after an escalation', async () => {
    const escalation = { findingIds: [], evidence: 'e', affectedHeadings: [], proposedPlanDelta: 'd' }
    const t = await setupSchedule({ stepFor: ({ item }) => ({ ...own(item.scopeId), report: { escalation } }) })
    expect(await t.schedule()).toMatchObject({ outcome: 'escalated', escalations: [{ id: 'E01' }] })
    expect(await t.schedule()).toMatchObject({ outcome: 'escalated' })
    expect(t.built()).toEqual(['T01:initial'])
    expect(t.milestones[0]).toMatchObject({ kind: 'escalated', escalationIds: ['E01'] })
  })

  it('stops for a request of another process, and continues later', async () => {
    const t = await setupSchedule({
      stepFor: ({ item }) => {
        if (item.scopeId === 'T01') writeStopRequest(taskDir)
        return own(item.scopeId)
      }
    })
    expect(await t.schedule()).toMatchObject({ outcome: 'paused', reasons: [{ reason: 'stopped' }] })
    expect(landedOrder()).toEqual([])
    clearStopRequest(taskDir)
    expect(await t.schedule({ selection: { wave: 0 } })).toMatchObject({ reasons: [{ reason: 'wave-complete' }] })
    expect(t.built()).toEqual(['T01:initial'])
  })

  it('stops at the time limit', async () => {
    let time = 0
    const t = await setupSchedule({
      stepFor: ({ item }) => {
        time = 91 * 60_000
        return own(item.scopeId)
      }
    })
    expect(await t.schedule({ now: () => time })).toMatchObject({ reasons: [{ reason: 'batch-time-limit' }] })
  })

  it('reports a cancelled run and an unexpected error, always with a run-end record', async () => {
    const t = await setupSchedule({
      stepFor: () => {
        throw new Error('container vanished')
      }
    })
    expect(await t.schedule()).toMatchObject({
      outcome: 'paused',
      reasons: [{ reason: 'interrupted', scopeId: 'T01', message: expect.stringContaining('container vanished') }]
    })
    t.abort()
    expect(await t.schedule()).toMatchObject({ outcome: 'cancelled' })
    expect(t.records()['run-end']).toHaveLength(2)
  })

  it('pauses when the plan changed after the start', async () => {
    const t = await setupSchedule()
    fs.appendFileSync(path.join(taskDir, '02-master-plan.md'), 'more')
    expect(await t.schedule()).toMatchObject({ reasons: [{ reason: 'approval-changed' }] })
    expect(t.log).toEqual([])
  })

  it('refuses a selection whose dependencies have not landed', async () => {
    const t = await setupSchedule()
    await expect(t.schedule({ selection: { subtaskId: 'T04' } })).rejects.toThrow(/depends on T02, T03/)
    await expect(t.schedule({ selection: { wave: 1 } })).rejects.toThrow(/Wave 0 has to pass/)
    await expect(t.schedule({ selection: { subtaskId: 'T99' } })).rejects.toThrow(/Unknown subtask/)
    await t.schedule({ selection: { wave: 0 } })
    await expect(t.schedule({ selection: { subtaskId: 'T01' } })).rejects.toThrow(/already landed/)
    expect(await t.schedule({ selection: { subtaskId: 'T03' } })).toMatchObject({
      reasons: [{ reason: 'wave-complete', message: expect.stringContaining('still needs T02') }]
    })
    expect(landedOrder()).toEqual(['T01', 'T03'])
  })

  it('does not blame builders for a red base until a human accepts it', async () => {
    const t = await setupSchedule({
      checkFor: ({ kind }) => (kind === 'baseline' ? gateFailure() : true)
    })
    expect(await t.schedule({ selection: { wave: 0 } })).toMatchObject({ reasons: [{ reason: 'baseline-red' }] })
    expect(t.built()).toEqual([])
    const [red] = t.records().check
    await writeImplementationRecord(taskDir, 'decision', {
      kind: 'ack-baseline', by: 'h', codeTreeSha: red!.codeTreeSha, checkPath: 'baseline/check-01.json'
    })
    await t.schedule({ selection: { wave: 0 } })
    expect(landedOrder()).toEqual(['T01'])
  })
})

describe('final baseline', () => {
  const finalChecks = ['slow']
  const baselines = (t: Awaited<ReturnType<typeof setupSchedule>>) =>
    t.records().check.filter((c) => c.scopeId === 'baseline')

  it('is left out when the run cannot reach the last wave', async () => {
    const t = await setupSchedule({ implementation: { finalChecks } })
    await t.schedule({ selection: { subtaskId: 'T01' } })
    expect(baselines(t).map((c) => c.final ?? false)).toEqual([false])
  })

  it('runs after the normal one, under the final hash, and pauses when red', async () => {
    const t = await setupSchedule({
      implementation: { finalChecks },
      checkFor: (input) => (input.final ? gateFailure() : true)
    })
    expect(await t.schedule()).toMatchObject({ reasons: [{ reason: 'baseline-red', scopeId: 'baseline' }] })
    expect(baselines(t).map((c) => [c.final ?? false, c.results.map((r) => r.command)])).toEqual([
      [false, ['true']],
      [true, ['slow']]
    ])
    expect(baselines(t)[1]!.configHash).not.toBe(t.ctx.configHash)
    expect(t.built()).toEqual([])
  })

  it('uses the tree of the base once work has landed, and is not repeated', async () => {
    const t = await setupSchedule({
      implementation: { finalChecks },
      checkFor: (input) => (input.final ? gateFailure() : true)
    })
    await t.schedule({ selection: { wave: 0 } })
    expect(landedOrder()).toEqual(['T01'])
    expect(await t.schedule()).toMatchObject({ reasons: [{ reason: 'baseline-red' }] })
    const [normal, final] = baselines(t)
    expect(final).toMatchObject({ final: true, treeSha: normal!.treeSha })

    await writeImplementationRecord(taskDir, 'decision', {
      kind: 'ack-baseline', by: 'h', codeTreeSha: final!.codeTreeSha, checkPath: `baseline/${final!.id}.json`
    })
    // Stops at the first builder, before the gate of the last wave.
    await t.schedule({ selection: { subtaskId: 'T02' } })
    await t.schedule({ selection: { wave: 1 } })
    expect(baselines(t)).toHaveLength(2)
  })
})

describe('createLandingQueue', () => {
  it('lands one at a time, lowest waiting ID first', async () => {
    const order: string[] = []
    let busy = false
    const lander: Lander = {
      async land({ item }) {
        expect(busy).toBe(false)
        busy = true
        await new Promise((r) => setTimeout(r, 5))
        order.push(item.scopeId)
        busy = false
        if (item.scopeId === 'T03') throw new Error('x')
        return gateFailure()
      }
    }
    const queue = createLandingQueue(lander)
    const land = (id: string) => queue.land({ item: { scopeId: id } } as LandingRequest).catch(() => {})
    await Promise.all(['T10', 'T03', 'T2'].map(land))
    expect(order).toEqual(['T2', 'T03', 'T10'])
  })
})

describe('sortReasons', () => {
  it('does not depend on the order of arrival', () => {
    const make = (reason: 'stopped' | 'checks-failed', scopeId: string) => ({
      reason, scopeId, message: 'm', evidencePaths: []
    })
    const all = [make('stopped', 'T01'), make('checks-failed', 'T03'), make('checks-failed', 'T02')]
    expect(sortReasons(all).map((r) => r.scopeId)).toEqual(['T02', 'T03', 'T01'])
    expect(sortReasons([...all].reverse())).toEqual(sortReasons(all))
  })
})
