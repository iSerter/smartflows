import { useCallback, useSyncExternalStore } from 'react'
import { triggerTaskAction, type ApiError } from '../api'
import { pushToast } from '../ui'
import { liveSync } from './sync'

export interface TaskActionRequest {
  projectId: string
  slug: string
  action: string
  payload?: Record<string, unknown>
  /** What the action is about, if a task can have several at once, such as a proposal. */
  target?: string
  /** `activity.token` of the data on screen. Sent only when the action starts agents or checks. */
  token: string
  /** Title of the message when the action fails. */
  failure: string
  /** Runs as soon as the server has accepted the action, before the page is refreshed. */
  onAccepted?: (result: any) => void
  /** Replaces the call of the action route. */
  send?: (expectedActivity: string | undefined) => Promise<any>
}

/** `ignored`: the same action is still running. */
export type ActionOutcome = 'accepted' | 'failed' | 'ignored'

const STARTS_WORK = new Set([
  'plan',
  'propose',
  'review',
  'master',
  'split',
  'implement',
  'check',
  'set-workflow'
])

export function startsWork(action: string, payload: Record<string, unknown> = {}): boolean {
  return (
    STARTS_WORK.has(action) ||
    (action === 'approve' && payload.split === true) ||
    (action === 'resolve-conflict' && payload.strategy === 'merge') ||
    (action === 'clarify' && payload.continuePlan === true)
  )
}

/** What the user reads when the server refuses an action. */
export function refusalMessage(err: ApiError, failure: string): { title: string; description: string } {
  if (err.code === 'STALE_ACTIVITY' || err.code === 'ALREADY_RUNNING') {
    return { title: 'This task just changed.', description: 'Check its state and start again.' }
  }
  return { title: failure, description: err.message ?? String(err) }
}

/**
 * Lets each action of a task run once at a time. It is synchronous, so it also stops a second
 * click that comes before React has disabled the button.
 */
export class ActionGuard {
  private readonly running = new Map<string, TaskActionRequest>()
  private readonly listeners = new Set<() => void>()
  private version = 0

  constructor(
    private readonly deps: {
      refetch: (projectId: string, slug: string) => Promise<void>
      notify: (message: { title: string; description: string }) => void
    }
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }

  getVersion = (): number => this.version

  isBusy(projectId: string, slug: string): boolean {
    return [...this.running.values()].some((r) => r.projectId === projectId && r.slug === slug)
  }

  /** Busy until the page shows the result, not only until the server has answered. */
  async run(request: TaskActionRequest): Promise<ActionOutcome> {
    const { projectId, slug, action, payload } = request
    const key = JSON.stringify([projectId, slug, action, request.target ?? null])
    if (this.running.has(key)) return 'ignored'
    this.running.set(key, request)
    this.changed()
    try {
      const expectedActivity = startsWork(action, payload) ? request.token : undefined
      let result: unknown
      try {
        result = await (request.send?.(expectedActivity) ??
          triggerTaskAction({ slug, action, projectId, payload, expectedActivity }))
      } catch (err) {
        // Never tried again automatically: the user has to see the new state first.
        const refusal = err as ApiError
        this.deps.notify(refusalMessage(refusal, request.failure))
        // Even a failed start changes the token.
        await this.deps.refetch(projectId, slug)
        return 'failed'
      }
      request.onAccepted?.(result)
      await this.deps.refetch(projectId, slug)
      return 'accepted'
    } finally {
      this.running.delete(key)
      this.changed()
    }
  }

  private changed(): void {
    this.version++
    for (const listener of this.listeners) listener()
  }
}

const guard = new ActionGuard({
  refetch: (projectId, slug) => liveSync.refetchTask(projectId, slug),
  notify: (message) => void pushToast({ ...message, tone: 'danger' })
})

/** For every button that changes a task or starts work on it. */
export function useTaskAction(): {
  run: (request: TaskActionRequest) => Promise<ActionOutcome>
  isBusy: (projectId: string, slug: string) => boolean
} {
  const version = useSyncExternalStore(guard.subscribe, guard.getVersion, guard.getVersion)
  return {
    run: useCallback((request) => guard.run(request), []),
    // A new function for each change, so that it also works as a prop of memoized parts.
    isBusy: useCallback((projectId, slug) => guard.isBusy(projectId, slug), [version])
  }
}
