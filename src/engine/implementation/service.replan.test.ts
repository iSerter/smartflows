import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadLiveRuns } from '../locks'
import { SLUG as slug, installLandingFixture } from './testing/landingFixture'
import { node, planMarkdown, revisionSteps, setupEngine } from './testing/fixtures'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const own = (id: string): [string, string] => [`src/${id}.ts`, `${id}\n`]

describe('planning after code has landed', () => {
  const REVISED = planMarkdown('Revised.')
  const escalation = {
    findingIds: [], evidence: 'The API has no such call.',
    affectedHeadings: ['## Edge Cases & Failure Modes'], proposedPlanDelta: 'Use the other call.'
  }
  const amended = {
    changed: [node('T03', 1, ['T01'], { specMarkdown: 'New spec of T03.' })],
    added: [], removedIds: [], unchangedIds: ['T02', 'T04']
  }
  const setup = (over: Parameters<typeof setupEngine>[0] = {}) => {
    let wrong = true
    return setupEngine({
      build: ({ scopeId, write }) => {
        write(...own(scopeId))
        if (scopeId === 'T02' && wrong) {
          wrong = false
          return { escalation }
        }
      },
      ...over
    })
  }

  it('revises the plan from an escalation and amends the graph on approval', async () => {
    const t = await setup({
      implementation: { sandbox: { maxConcurrent: 1 } },
      host: [
        ...revisionSteps(REVISED),
        // The first answer changes landed work and is refused.
        {
          match: { promptIncludes: 'Amend the DAG' },
          output: { ...amended, changed: [node('T01', 0, [], { title: 'Reworded' })], unchangedIds: ['T02', 'T03', 'T04'] }
        },
        { match: { promptIncludes: 'Your previous answer was rejected' }, output: amended }
      ]
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({
      outcome: 'escalated', state: { badge: 'PLAN_INVALIDATED' }
    })
    const landed = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/03-task-graph.json'), 'utf-8')).tasks[0]

    expect(await t.engine.runMaster({ slug, fromEscalation: true })).toMatchObject({ status: 'verified' })
    const notes = fs.readFileSync(path.join(t.taskDir, 'data/00-notes.json'), 'utf-8')
    expect(notes).toContain('The API has no such call.')
    await t.engine.runApprove({ slug, split: true })

    const splits = t.host.calls.filter((c) => c.prompt.includes('Amend the DAG'))
    expect(splits).toHaveLength(2)
    expect(splits[1]!.prompt).toContain("Task 'T01' has already landed")
    const graph = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/03-task-graph.json'), 'utf-8'))
    expect(graph.tasks[0]).toEqual(landed)
    expect(graph.tasks.map((x: { id: string }) => x.id)).toEqual(['T01', 'T02', 'T03', 'T04'])

    t.log.length = 0
    expect(await t.engine.runImplement({ slug, resume: true })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).not.toContain('T01')
  })

  it('keeps the graph when both amend answers are unsafe', async () => {
    const bad = { ...amended, unchangedIds: [] }
    const t = await setupEngine({ host: [{ match: { promptIncludes: 'Amend the DAG' }, output: bad, repeat: true }] })
    await t.engine.runImplement({ slug, wave: 0 })
    const file = path.join(t.taskDir, 'data/03-task-graph.json')
    const before = fs.readFileSync(file, 'utf-8')
    await expect(t.engine.runSplit({ slug })).rejects.toThrow(/Unlanded task 'T02' is not classified/)
    expect(fs.readFileSync(file, 'utf-8')).toBe(before)
    expect(loadLiveRuns(t.taskDir)).toEqual([])
  })

  it('dismisses an escalation with a reason and goes on', async () => {
    const t = await setup({ implementation: { sandbox: { maxConcurrent: 1 } } })
    await t.engine.runImplement({ slug })
    const dismiss = (rationale: string) => t.engine.dismissEscalation({ slug, escalationId: 'E01', rationale })
    await expect(dismiss('no')).rejects.toThrow(/at least 20/)
    expect((await dismiss('The call exists since version two.')).badge).toBe('IMPLEMENTATION_PAUSED')
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
  })
})
