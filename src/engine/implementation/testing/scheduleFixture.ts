import type { TaskGraphArtifact, SubtaskNode } from '../../../schemas/artifacts'
import type { RawImplementationConfig } from '../../../schemas/config'
import type { MilestoneEvent } from '../contracts'
import { writeImplementationRecord } from '../records'
import { runSchedule, type RunScheduleOptions } from '../scheduler'
import { GRAPH, taskDir } from './landingFixture'
import { pass, setupRunner } from './runnerFixture'

const node = (id: string, wave: number, dependsOn: string[] = []): SubtaskNode => ({
  ...GRAPH.subtasks[0]!,
  id,
  slug: id.toLowerCase(),
  title: `Subtask ${id}`,
  wave,
  dependsOn,
  ownedPaths: [`src/${id}.ts`]
})

/** One contract subtask, two parallel subtasks, and one that needs both. */
export const THREE_WAVES: TaskGraphArtifact = {
  ...GRAPH,
  subtasks: [
    node('T01', 0),
    node('T02', 1, ['T01']),
    node('T03', 1, ['T01']),
    node('T04', 2, ['T02', 'T03'])
  ]
}

type Setup = NonNullable<Parameters<typeof setupRunner>[0]>

/** A scheduler over the real runner, gates, landing and records. Every subtask writes its own file. */
export async function setupSchedule(
  over: Omit<Setup, 'implementation'> & { implementation?: RawImplementationConfig } = {}
) {
  const t = await setupRunner({
    graph: THREE_WAVES,
    stepFor: ({ item }) => ({ files: { [`src/${item.scopeId}.ts`]: `${item.scopeId}\n` } }),
    ...over,
    implementation: {
      checks: ['true'],
      codeReviewPasses: [pass('p1')],
      integrationReviewPasses: [pass('i1')],
      ...over.implementation
    }
  })
  const milestones: MilestoneEvent[] = []
  let runs = 0
  const schedule = async (req: Partial<RunScheduleOptions> = {}) => {
    // The fixture has recorded the first run already.
    if (runs++ > 0) {
      const { id: _id, version: _v, createdAt: _c, ...run } = t.records().run.at(-1)!
      t.ctx.runId = (await writeImplementationRecord(taskDir, 'run', run)).record.id
    }
    return runSchedule({
      git: t.git,
      taskDir,
      config: t.config,
      target: t.target,
      ctx: t.ctx,
      selection: {},
      checks: t.checks,
      reviewer: t.reviewer,
      runnerFor: () => t.runner,
      leaseRunId: 'lease',
      onMilestone: async (event) => {
        milestones.push(event)
      },
      ...req
    })
  }
  const built = () => t.requests.map((r) => `${r.item.scopeId}:${r.cause}`)
  return { ...t, schedule, milestones, built }
}
