import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadLiveRuns } from '../locks'
import { SLUG as slug, installLandingFixture, put, repo } from './testing/landingFixture'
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
    added: [], removedIds: [], unchangedIds: ['T02', 'T04'], sizeJustification: '', manualWork: []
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
    const landed = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/03-task-graph.json'), 'utf-8')).subtasks[0]

    expect(await t.engine.runMaster({ slug, fromEscalation: true })).toMatchObject({ status: 'verified' })
    const notes = fs.readFileSync(path.join(t.taskDir, 'data/00-notes.json'), 'utf-8')
    expect(notes).toContain('The API has no such call.')
    await t.engine.runApprove({ slug, split: true })

    const splits = t.host.calls.filter((c) => c.prompt.includes('Amend the DAG'))
    expect(splits).toHaveLength(2)
    expect(splits[1]!.prompt).toContain("Subtask 'T01' has already landed")
    const graph = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/03-task-graph.json'), 'utf-8'))
    expect(graph.subtasks[0]).toEqual(landed)
    expect(graph.subtasks.map((x: { id: string }) => x.id)).toEqual(['T01', 'T02', 'T03', 'T04'])

    t.log.length = 0
    expect(await t.engine.runImplement({ slug, resume: true })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).not.toContain('T01')
  })

  describe('sizing', () => {
    const graphFile = (dir: string) => path.join(dir, 'data/03-task-graph.json')
    const readGraph = (dir: string) => JSON.parse(fs.readFileSync(graphFile(dir), 'utf-8'))
    const setTarget = (targetSubtasks: { min: number; max: number }) => {
      const config = JSON.parse(fs.readFileSync(path.join(repo, 'smartflows.json'), 'utf-8'))
      config.planning = { synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus', targetSubtasks } }
      put('smartflows.json', JSON.stringify(config))
    }

    it('counts the whole graph and never saves text from a rejected answer', async () => {
      const t = await setupEngine({
        host: [
          {
            match: { promptIncludes: 'Amend the DAG' },
            output: { ...amended, unchangedIds: [], sizeJustification: 'Rejected text.' }
          },
          { match: { promptIncludes: 'Your previous answer was rejected' }, output: amended }
        ]
      })
      await t.engine.runImplement({ slug, wave: 0 })
      const landed = readGraph(t.taskDir).subtasks[0]
      setTarget({ min: 1, max: 3 })
      await t.engine.runSplit({ slug })
      const graph = readGraph(t.taskDir)
      // Three unlanded subtasks are within the target; the landed one takes the graph above it.
      expect(graph.subtasks).toHaveLength(4)
      expect(graph.subtasks[0]).toEqual(landed)
      expect(graph.sizing).toEqual({ targetSubtasks: { min: 1, max: 3 } })
      expect(t.events).toContainEqual(expect.objectContaining({ reason: 'Split into 4 subtasks (target 1–3)' }))
      expect(t.host.calls).toHaveLength(2)
    })

    it('passes on the earlier justification and drops it once within target', async () => {
      const t = await setupEngine({
        host: [
          { match: { promptIncludes: 'Amend the DAG' }, output: { ...amended, sizeJustification: 'Four parts.' } },
          {
            match: { promptIncludes: 'Amend the DAG' },
            output: {
              changed: [], added: [], removedIds: ['T04'], unchangedIds: ['T02', 'T03'],
              sizeJustification: 'Four parts.',
              manualWork: []
            }
          }
        ]
      })
      await t.engine.runImplement({ slug, wave: 0 })
      setTarget({ min: 1, max: 3 })
      await t.engine.runSplit({ slug })
      expect(readGraph(t.taskDir).sizing.justification).toBe('Four parts.')
      await t.engine.runSplit({ slug })
      expect(t.host.calls[1]!.prompt).toContain('Four parts.')
      expect(readGraph(t.taskDir).subtasks).toHaveLength(3)
      expect(readGraph(t.taskDir).sizing).toEqual({ targetSubtasks: { min: 1, max: 3 } })
    })
  })

  it('merges the manual work of an amended split with the saved list', async () => {
    const entry = (file: string, instructions: string) => ({ path: file, instructions })
    const t = await setupEngine({
      host: [
        {
          match: { promptIncludes: 'Amend the DAG' },
          output: { ...amended, manualWork: [entry('.mcp.json', 'new')] }
        }
      ]
    })
    await t.engine.runImplement({ slug, wave: 0 })
    const file = path.join(t.taskDir, 'data/03-task-graph.json')
    const graph = JSON.parse(fs.readFileSync(file, 'utf-8'))
    graph.manualWork = [entry('.mcp.json', 'old'), entry('opencode.json', 'keep')]
    fs.writeFileSync(file, JSON.stringify(graph))
    await t.engine.runSplit({ slug })
    expect(JSON.parse(fs.readFileSync(file, 'utf-8')).manualWork).toEqual([
      entry('.mcp.json', 'new'),
      entry('opencode.json', 'keep')
    ])
  })

  it('keeps the graph when both amend answers are unsafe', async () => {
    const bad = { ...amended, unchangedIds: [] }
    const t = await setupEngine({ host: [{ match: { promptIncludes: 'Amend the DAG' }, output: bad, repeat: true }] })
    await t.engine.runImplement({ slug, wave: 0 })
    const file = path.join(t.taskDir, 'data/03-task-graph.json')
    const before = fs.readFileSync(file, 'utf-8')
    await expect(t.engine.runSplit({ slug })).rejects.toThrow(/Unlanded subtask 'T02' is not classified/)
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
