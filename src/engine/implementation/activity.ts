/**
 * What a running build is doing right now, for a person to see. The file is display data only:
 * no engine decision may read it, and it never reaches `04-implementation.md`.
 */

import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import type { InFlightRunRecord } from '../../schemas/artifacts'
import type { ImplementationActivityWire } from '../../schemas/wireTypes'
import { writeTextAtomic } from '../utils'
import type { ImplementationState } from './contracts'

export const ACTIVITY_FILE = 'implement-activity.json'

const ActivityFileSchema = z.object({
  leaseRunId: z.string(),
  items: z.array(
    z.object({
      scopeId: z.string(),
      phase: z.enum(['setup', 'building', 'hooks', 'checking', 'reviewing', 'landing']),
      agentId: z.string().optional(),
      agentRunId: z.string().regex(/^[\w.-]+$/).optional(),
      startedAt: z.string()
    })
  )
})

type ActivityFile = z.infer<typeof ActivityFileSchema>
type ActivityItem = ActivityFile['items'][number]
export type ActivityPhase = ImplementationActivityWire['phase']
export type ActivityAgent = Pick<ActivityItem, 'agentId' | 'agentRunId'>

/** The part that the steps of a build use. */
export interface ActivitySink {
  set(scopeId: string, phase: ActivityPhase, agent?: ActivityAgent): void
  clear(scopeId: string): void
}

const activityPath = (taskDir: string): string => path.join(taskDir, '.smartflows', ACTIVITY_FILE)

/**
 * One map per run, written as a complete snapshot, so parallel subtasks cannot lose each
 * other's entry. Writing is best effort: it never fails the run.
 */
export class ActivityReporter implements ActivitySink {
  private readonly items = new Map<string, ActivityItem>()

  constructor(
    private readonly taskDir: string,
    private readonly leaseRunId: string
  ) {}

  set(scopeId: string, phase: ActivityPhase, agent: ActivityAgent = {}): void {
    const known = this.items.get(scopeId)
    if (
      known &&
      known.phase === phase &&
      known.agentId === agent.agentId &&
      known.agentRunId === agent.agentRunId
    ) {
      return
    }
    this.items.set(scopeId, { scopeId, phase, ...agent, startedAt: new Date().toISOString() })
    this.write()
  }

  clear(scopeId: string): void {
    if (this.items.delete(scopeId)) this.write()
  }

  /** At the end of the run. */
  close(): void {
    this.items.clear()
    try {
      fs.rmSync(activityPath(this.taskDir), { force: true })
    } catch {
      /* Without a live lease the file is ignored anyway. */
    }
  }

  private write(): void {
    const file: ActivityFile = { leaseRunId: this.leaseRunId, items: [...this.items.values()] }
    try {
      writeTextAtomic(activityPath(this.taskDir), `${JSON.stringify(file)}\n`)
    } catch {
      /* Only the display misses it. */
    }
  }
}

function readActivity(taskDir: string): ActivityFile | null {
  try {
    return ActivityFileSchema.parse(JSON.parse(fs.readFileSync(activityPath(taskDir), 'utf-8')))
  } catch {
    return null
  }
}

/** When the agent last wrote something. */
function lastActivity(taskDir: string, agentRunId: string): string | undefined {
  try {
    const log = path.join(taskDir, '.smartflows', 'logs', `${agentRunId}.jsonl`)
    return fs.statSync(log).mtime.toISOString()
  } catch {
    return undefined
  }
}

/**
 * Adds what only the CLI and the local UI show to an evaluated state. The file counts only
 * while the `implement` command that wrote it still runs.
 */
export function overlayActivity(
  state: ImplementationState,
  input: {
    taskDir: string
    /** Live commands only. */
    leases: ReadonlyArray<Pick<InFlightRunRecord, 'command' | 'runId'>>
    /** Where the copies of the code are. */
    workDir: string
  }
): ImplementationState {
  const file = readActivity(input.taskDir)
  const live =
    file && input.leases.some((l) => l.command === 'implement' && l.runId === file.leaseRunId)
  const byScope = new Map(
    (live ? file.items : []).map(({ scopeId, ...item }): [string, ImplementationActivityWire] => {
      const lastActivityAt = item.agentRunId
        ? lastActivity(input.taskDir, item.agentRunId)
        : undefined
      return [scopeId, { ...item, ...(lastActivityAt ? { lastActivityAt } : {}) }]
    })
  )
  return {
    ...state,
    workDir: input.workDir,
    subtasks: state.subtasks.map((subtask) => {
      const activity = byScope.get(subtask.subtaskId)
      if (!activity) return subtask
      const status = subtask.status === 'ready' ? 'in-progress' : subtask.status
      return { ...subtask, status, activity }
    }),
    waves: state.waves.map((wave) => {
      const activity = byScope.get(`W${wave.wave}`)
      return activity ? { ...wave, activity } : wave
    })
  }
}
