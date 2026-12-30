import type { CliEvent } from '@iserter/cli-agents'
import type { SmartFlowsLiveEvent } from '../engine/workflows'

const MAX_FINISHED_RUNS = 200
const MAX_LISTED_FINISHED_RUNS = 100
const MAX_EVENTS_PER_RUN = 250

export interface LiveAgentRunSummary {
  agentRunId: string
  projectId: string
  taskSlug: string
  command: string
  agentId: string
  provider: string
  model: string
  startedAt: string
  finishedAt?: string
  status: 'running' | 'completed' | 'failed'
  durationMs?: number
  tokensIn?: number
  tokensOut?: number
  errorMessage?: string
  /** When the agent last reported something. */
  lastActivityAt?: string
  recentEvents: CliEvent[]
}

/** The agent runs since the server started. The limits only ever drop finished runs. */
export class LiveRuns {
  private readonly running = new Map<string, LiveAgentRunSummary>()
  /** In the order in which they finished. */
  private readonly finished = new Map<string, LiveAgentRunSummary>()

  record(projectId: string, ev: SmartFlowsLiveEvent): void {
    if (ev.type === 'agent-run-started') {
      const { agentRunId, taskSlug, command, agentId, provider, model, startedAt } = ev
      this.running.set(agentRunId, {
        agentRunId, projectId, taskSlug, command, agentId, provider, model, startedAt,
        status: 'running',
        lastActivityAt: startedAt,
        recentEvents: []
      })
    } else if (ev.type === 'agent-cli-event') {
      const run = this.running.get(ev.agentRunId)
      if (!run) return
      run.lastActivityAt = new Date().toISOString()
      const events = run.recentEvents
      events.push(ev.event)
      if (events.length > MAX_EVENTS_PER_RUN) events.shift()
    } else if (ev.type === 'agent-run-finished') {
      const run = this.running.get(ev.agentRunId)
      if (!run) return
      this.running.delete(ev.agentRunId)
      this.finished.set(ev.agentRunId, {
        ...run,
        status: ev.ok ? 'completed' : 'failed',
        finishedAt: new Date().toISOString(),
        durationMs: ev.durationMs,
        tokensIn: ev.tokensIn,
        tokensOut: ev.tokensOut,
        errorMessage: ev.errorMessage
      })
      if (this.finished.size > MAX_FINISHED_RUNS) {
        this.finished.delete(this.finished.keys().next().value!)
      }
    }
  }

  /** Every running run and the latest finished ones, newest start first. */
  list(filter: { projectId?: string; slug?: string } = {}): LiveAgentRunSummary[] {
    const { projectId, slug } = filter
    const matches = (r: LiveAgentRunSummary): boolean =>
      (!projectId || r.projectId === projectId) && (!slug || r.taskSlug === slug)
    return [
      ...[...this.running.values()].filter(matches),
      ...[...this.finished.values()].filter(matches).slice(-MAX_LISTED_FINISHED_RUNS)
    ].sort((a, b) => b.startedAt.localeCompare(a.startedAt))
  }
}
