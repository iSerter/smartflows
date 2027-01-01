import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  node,
  planMarkdown,
  revisionSteps,
  setupEngine,
  type EngineFixtureOptions
} from './implementation/testing/fixtures'
import { SLUG as slug, installLandingFixture, put, repo } from './implementation/testing/landingFixture'
import {
  CommandConflictError,
  commitMasterPlanWithCas,
  loadLiveRuns,
  loadManifest,
  registerInFlightCommand
} from './locks'
import { TaskNotFoundError, type SmartFlowsEngine, type SmartFlowsLiveEvent } from './workflows'

installLandingFixture()
vi.setConfig({ testTimeout: 60_000 })

const activity = (events: SmartFlowsLiveEvent[]): string[] =>
  events.flatMap((e) => (e.type === 'task-activity' ? [`${e.taskSlug}: ${e.reason}`] : []))

/** A plan that a human edited on disk can be approved without a review pass. */
const editPlan = (engine: SmartFlowsEngine): void =>
  fs.appendFileSync(path.join(engine.getTaskDir(slug), '02-master-plan.md'), '\nEdited.\n')

const setup = (over: EngineFixtureOptions = {}) => setupEngine({ subtasks: [node('T01', 0)], ...over })

describe('task-activity events', () => {
  it.each([false, true])('reports the start and the end of a command (worktree: %s)', async (worktree) => {
    const t = await setup({ worktree })
    await expect(t.engine.runCheck({ slug })).rejects.toThrow('Nothing was built yet')
    expect(activity(t.events)).toEqual([`${slug}: check started`, `${slug}: check failed`])
    t.events.length = 0
    editPlan(t.engine)
    await t.engine.runApprove({ slug })
    expect(activity(t.events)).toEqual([`${slug}: approve started`, `${slug}: approve completed`])
  })

  it('reports a failure once, after the lease is gone', async () => {
    const t = await setup({ host: [{ error: { code: 'unknown', message: 'agent broke' } }] as never })
    await expect(t.engine.runPropose({ slug, agents: ['claude-opus'] })).rejects.toThrow()
    expect(activity(t.events)).toEqual([`${slug}: propose started`, `${slug}: propose failed`])
    expect((await t.engine.getTaskStatus(slug)).state.inFlightRuns).toEqual([])
  })

  it('sends nothing for a second completion', async () => {
    const t = await setup()
    // The approval ends its lease before the split, and the failed split then ends it again.
    editPlan(t.engine)
    vi.spyOn(t.engine, 'runSplit').mockRejectedValue(new Error('no split'))
    await expect(t.engine.runApprove({ slug, split: true })).rejects.toThrow('no split')
    expect(activity(t.events)).toEqual([`${slug}: approve started`, `${slug}: approve completed`])
  })

  it.each([false, true])('reports a cancelled run and the stop request (worktree: %s)', async (worktree) => {
    let stopped: Promise<unknown> | undefined
    const t = await setup({
      worktree,
      build: ({ write }) => {
        write('src/T01.ts', 'x\n')
        stopped ??= t.engine.stopImplementation(slug).then(() => t.engine.cancelTaskRuns(slug))
      }
    })
    await t.engine.runImplement({ slug }).catch(() => {})
    await stopped
    const reasons = activity(t.events)
    expect(reasons[0]).toBe(`${slug}: implement started`)
    expect(reasons).toContain(`${slug}: Stop requested`)
    expect(reasons.at(-1)).toBe(`${slug}: implement cancelled`)
  })

  it('reports a note after it is written, and no stop request without a run', async () => {
    const t = await setup()
    await t.engine.addHumanNote({ slug, text: 'Use the cache.' })
    expect(activity(t.events)).toEqual([`${slug}: Note added`])
    expect(await t.engine.stopImplementation(slug)).toEqual({ stopping: false })
    expect(activity(t.events)).toHaveLength(1)
  })
})

describe('onStarted', () => {
  it.each([false, true])('is called once with the first lease, and may throw (worktree: %s)', async (worktree) => {
    const t = await setup({ worktree })
    const seen: string[][] = []
    const onStarted = () => {
      seen.push(activity(t.events))
      throw new Error('nobody listens')
    }
    expect((await t.engine.runImplement({ slug, onStarted })).outcome).toBe('ready-to-merge')
    expect(seen).toEqual([[`${slug}: implement started`]])
    expect((await t.engine.runCheck({ slug, onStarted })).passed).toBe(true)
    expect(seen).toHaveLength(2)
  })

  it('is not called when the command is refused', async () => {
    const t = await setup()
    const onStarted = vi.fn()
    await registerInFlightCommand({ taskDir: t.engine.getTaskDir(slug), command: 'implement' })
    await expect(t.engine.runMaster({ slug, onStarted })).rejects.toBeInstanceOf(CommandConflictError)
    expect(onStarted).not.toHaveBeenCalled()
  })
})

describe('typed errors', () => {
  it('refuses a conflicting command with the same message as before', async () => {
    const t = await setup()
    const taskDir = t.engine.getTaskDir(slug)
    const lease = await registerInFlightCommand({ taskDir, command: 'split' })
    const refused = t.engine.runApprove({ slug })
    await expect(refused).rejects.toBeInstanceOf(CommandConflictError)
    await expect(refused).rejects.toThrow(`Cannot 'approve' while 'split' (${lease.runId}) is in flight.`)
    expect(activity(t.events)).toEqual([])
  })

  const calls: Array<[string, (e: SmartFlowsEngine, slug: string) => Promise<unknown>]> = [
    ['getTaskStatus', (e, s) => e.getTaskStatus(s)],
    ['getImplementation', (e, s) => e.getImplementation(s)],
    ['addHumanNote', (e, s) => e.addHumanNote({ slug: s, text: 'x' })],
    ['updateBrief', (e, s) => e.updateBrief(s, 'x')],
    ['saveHumanMasterPlanEdit', (e, s) => e.saveHumanMasterPlanEdit({ slug: s, content: 'x' })],
    ['answerClarifications', (e, s) => e.answerClarifications({ slug: s, answers: {} })],
    ['runPlanBatch', (e, s) => e.runPlanBatch({ slug: s })],
    ['runPropose', (e, s) => e.runPropose({ slug: s })],
    ['runReview', (e, s) => e.runReview({ slug: s, target: 'master', notes: 'x' })],
    ['runMaster', (e, s) => e.runMaster({ slug: s, notes: 'x' })],
    ['runApprove', (e, s) => e.runApprove({ slug: s })],
    ['runSplit', (e, s) => e.runSplit({ slug: s })],
    ['runImplement', (e, s) => e.runImplement({ slug: s })],
    ['runCheck', (e, s) => e.runCheck({ slug: s })],
    ['setProposalStatus', (e, s) => e.setProposalStatus(s, 'P01')],
    ['setTaskResolution', (e, s) => e.setTaskResolution({ slug: s, status: 'COMPLETED' })],
    ['resolveConflict', (e, s) => e.resolveConflict({ slug: s, strategy: 'keep-human' })],
    ['stopImplementation', (e, s) => e.stopImplementation(s)],
    ['dismissEscalation', (e, s) => e.dismissEscalation({ slug: s, escalationId: 'E1', rationale: 'x' })],
    ['acknowledgeProtectedPaths', (e, s) => e.acknowledgeProtectedPaths({ slug: s, subtaskId: 'T01' })],
    ['acknowledgeBaseline', (e, s) => e.acknowledgeBaseline({ slug: s })]
  ]

  it('refuses every call for an unknown task without creating its directory', async () => {
    const { engine } = await setup()
    for (const [name, call] of calls) {
      await expect(call(engine, 'nope'), name).rejects.toBeInstanceOf(TaskNotFoundError)
    }
    expect(fs.existsSync(path.join(repo, 'tasks/nope'))).toBe(false)
  })

  it('adopts a folder with only a brief, also on a write', async () => {
    const { engine } = await setup()
    put('tasks/adopted/00-task-brief.md', '# Old task\n')
    await engine.addHumanNote({ slug: 'adopted', text: 'x' })
    expect((await engine.getTaskStatus('adopted')).state.badge).toBe('NEW')
  })

  it('does not report a damaged manifest as a missing task', async () => {
    const { engine } = await setup()
    put(`tasks/${slug}/data/manifest.json`, '{')
    await expect(engine.getTaskStatus(slug)).rejects.toBeInstanceOf(SyntaxError)
  })
})

describe('conflict choices during a merge', () => {
  async function conflicted() {
    const t = await setup({ host: revisionSteps(planMarkdown('Merged.')) })
    const taskDir = t.engine.getTaskDir(slug)
    await commitMasterPlanWithCas({
      taskDir,
      expectedTargetSha256: 'stale',
      briefSha256: 'b',
      newMasterMarkdown: planMarkdown('Candidate.'),
      ledger: { version: 1, updatedAt: 'now', targetMasterSha256: 'x', entries: [] },
      decisions: {
        version: 1,
        updatedAt: 'now',
        targetMasterSha256: 'x',
        executiveSummary: 'Candidate',
        decisions: []
      },
      agentId: 'claude-opus'
    })
    return { ...t, taskDir }
  }

  it('refuses every choice while the merge is live', async () => {
    const t = await conflicted()
    let release!: () => void
    let entered!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const running = new Promise<void>((r) => (entered = r))
    const run = t.host.run.bind(t.host)
    t.host.run = async (req) => {
      entered()
      await gate
      return run(req)
    }
    const merge = t.engine.resolveConflict({ slug, strategy: 'merge' })
    await running
    try {
      for (const strategy of ['keep-human', 'accept-candidate', 'merge'] as const) {
        const refused = t.engine.resolveConflict({ slug, strategy })
        await expect(refused, strategy).rejects.toBeInstanceOf(CommandConflictError)
        await expect(refused, strategy).rejects.toThrow("'master' run")
      }
      expect(loadManifest(t.taskDir).conflict).toBeDefined()
    } finally {
      release()
    }
    expect((await merge).conflict).toBeNull()
  })

  it('lets a keep-human that wins before the merge registers its run', async () => {
    const t = await conflicted()
    const onStarted = vi.fn()
    const detect = t.engine.registry.detectAll.bind(t.engine.registry)
    vi.spyOn(t.engine.registry, 'detectAll').mockImplementationOnce(async () => {
      await t.engine.resolveConflict({ slug, strategy: 'keep-human' })
      return detect()
    })
    const run = vi.spyOn(t.host, 'run')
    await expect(
      t.engine.resolveConflict({ slug, strategy: 'merge', onStarted })
    ).rejects.toBeInstanceOf(CommandConflictError)
    expect(onStarted).not.toHaveBeenCalled()
    expect(run).not.toHaveBeenCalled()
    expect(loadLiveRuns(t.taskDir)).toEqual([])
  })
})
