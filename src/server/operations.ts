import { createHash, randomUUID } from 'node:crypto'
import type { EvaluatedTaskState } from '../engine/state'
import { sanitizeSlug } from '../engine/utils'
import type { SmartFlowsLiveEvent } from '../engine/workflows'
import type { TaskManifest } from '../schemas/artifacts'
import type { TaskActivityWire, TaskOperationWire } from '../schemas/wireTypes'

export interface Operation {
  readonly id: string
  /** Safe to call more than once. */
  end(): void
}

export interface TaskStatusView {
  manifest: TaskManifest
  state: EvaluatedTaskState
}

interface TaskRef {
  projectId: string
  slug: string
}

/** Refuses a start that was probably not meant: nothing was started. */
export class StartRefusedError extends Error {
  constructor(
    readonly code: 'STALE_ACTIVITY' | 'ALREADY_RUNNING',
    message: string
  ) {
    super(message)
    this.name = 'StartRefusedError'
  }
}

/**
 * The work that the server accepted, from the request until its last step ended. Leases only
 * cover single steps, and begin seconds after the request.
 */
export class TaskOperations {
  private readonly tasks = new Map<string, { active: TaskOperationWire[]; started: number }>()

  constructor(private readonly send: (projectId: string, event: SmartFlowsLiveEvent) => void) {}

  /**
   * Compares the token and records the operation. Never add an `await` in here, because of two
   * simultaneous requests only one may win.
   */
  start(
    params: TaskRef & { action: string; expectedActivity?: string; status: TaskStatusView }
  ): Operation {
    const { expectedActivity, status, action } = params
    if (expectedActivity !== undefined && expectedActivity !== this.token(params, status)) {
      throw new StartRefusedError(
        'STALE_ACTIVITY',
        'This task just changed. Check its current state, then start again.'
      )
    }
    const active = this.list(params)
    if (action === 'set-workflow' && active.length > 0) {
      throw new StartRefusedError(
        'ALREADY_RUNNING',
        'Cannot change workflow while another operation is active for this task.'
      )
    }
    if (active.some((op) => op.action === 'set-workflow')) {
      throw new StartRefusedError(
        'ALREADY_RUNNING',
        'A workflow change is already in progress for this task.'
      )
    }
    if (action === 'plan' && active.some((op) => op.action === 'plan')) {
      throw new StartRefusedError('ALREADY_RUNNING', 'A planning batch is already running for this task.')
    }
    return this.track(params)
  }

  /** Records work that must not be refused, such as a batch of the GitHub intake. */
  track(params: TaskRef & { action: string }): Operation {
    const { projectId, action } = params
    const taskSlug = sanitizeSlug(params.slug)
    const entry = this.entry(params)
    const operation = { id: randomUUID(), action, startedAt: new Date().toISOString() }
    entry.active.push(operation)
    entry.started++
    this.send(projectId, { type: 'task-activity', taskSlug, reason: `${action} accepted` })
    return {
      id: operation.id,
      end: () => {
        const index = entry.active.indexOf(operation)
        if (index < 0) return
        entry.active.splice(index, 1)
        this.send(projectId, { type: 'task-activity', taskSlug, reason: `${action} ended` })
      }
    }
  }

  list(task: TaskRef): TaskOperationWire[] {
    return [...(this.tasks.get(this.key(task))?.active ?? [])]
  }

  /** What the UI shows. The engine, the CLI and the GitHub sync keep the plain badge. */
  decorate(
    task: TaskRef,
    status: TaskStatusView
  ): { state: EvaluatedTaskState; activity: TaskActivityWire } {
    const operations = this.list(task)
    const { state } = status
    const keepBadge =
      operations.length === 0 || ['COMPLETED', 'CANCELLED', 'IMPLEMENTING'].includes(state.badge)
    const badge = operations.some((op) => op.action === 'implement') ? 'IMPLEMENTING' : 'RUNNING'
    return {
      state: keepBadge ? state : { ...state, badge },
      activity: { token: this.token(task, status), operations }
    }
  }

  /** Changes with everything that makes an earlier click outdated. The brief and notes do not. */
  private token(task: TaskRef, { manifest, state }: TaskStatusView): string {
    const entry = this.tasks.get(this.key(task))
    const inputs = [
      entry?.active.map((op) => op.id) ?? [],
      entry?.started ?? 0,
      state.inFlightRuns.map((r) => r.runId),
      manifest.workflow ?? null,
      manifest.proposals.map((p) => [p.id, p.status]),
      manifest.proposalReviews.map((r) => r.id),
      manifest.masterReviews.map((r) => r.id),
      manifest.masterPlan?.revision,
      manifest.approval,
      manifest.conflict,
      manifest.clarifications?.sha256,
      manifest.taskGraph?.sha256
    ]
    return createHash('sha256').update(JSON.stringify(inputs)).digest('hex').slice(0, 32)
  }

  private key({ projectId, slug }: TaskRef): string {
    return `${projectId}/${sanitizeSlug(slug)}`
  }

  private entry(task: TaskRef): { active: TaskOperationWire[]; started: number } {
    const key = this.key(task)
    let entry = this.tasks.get(key)
    if (!entry) this.tasks.set(key, (entry = { active: [], started: 0 }))
    return entry
  }
}

/**
 * Runs accepted work, and answers once its start is certain. A failure before that is thrown,
 * so that the user gets it as the answer. A later one goes to `onLateFailure`.
 */
export async function runOperation<T>(params: {
  operation: Operation
  run: (onStarted: () => void) => Promise<T>
  /** A problem that left no record. It counts as a failure, except for a caller that waits. */
  unrecorded?: (result: T) => Error | null
  onLateFailure: (err: unknown) => void
  wait?: boolean
  /** Building the context or detecting the agents can take longer than a client should wait. */
  limitMs: number
}): Promise<{ result: T } | { queued: true }> {
  const { operation, run, unrecorded } = params
  let onStarted = (): void => {}
  const started = new Promise<void>((resolve) => (onStarted = resolve))
  const work = (async () => {
    try {
      const result = await run(onStarted)
      const problem = params.wait ? null : unrecorded?.(result)
      if (problem) throw problem
      return result
    } finally {
      operation.end()
    }
  })()
  if (params.wait) return { result: await work }

  let timer: NodeJS.Timeout | undefined
  const limit = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, params.limitMs)
  })
  try {
    await Promise.race([work, started, limit])
  } finally {
    clearTimeout(timer)
  }
  void work.catch(params.onLateFailure)
  return { queued: true }
}
