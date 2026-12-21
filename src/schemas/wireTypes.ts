/**
 * Zero-import wire types shared between Node server/engine and the browser bundle.
 * MUST NOT import any `node:*` modules, Zod, or Node-coupled engine modules.
 */

export type TaskLifecycleBadge =
  | 'NEW'
  | 'RUNNING'
  | 'NEEDS_CLARIFICATION'
  | 'CONFLICT'
  | 'WORKBENCH_READY'
  | 'MASTER_NEEDS_REVISION'
  | 'MASTER_VERIFIED'
  | 'HUMAN_EDITED_DIFF_READY'
  | 'APPROVED'
  | 'SPLIT_COMPLETE'
  | 'COMPLETED'
  | 'CANCELLED'

export interface WireCliEvent {
  kind: string
  [k: string]: unknown
}

export type LiveEventWire =
  | {
      type: 'agent-run-started'
      projectId: string
      agentRunId: string
      taskSlug: string
      command: string
      agentId: string
      provider: string
      model: string
      startedAt: string
    }
  | {
      type: 'agent-cli-event'
      projectId: string
      agentRunId: string
      taskSlug: string
      agentId: string
      event: WireCliEvent
    }
  | {
      type: 'agent-run-finished'
      projectId: string
      agentRunId: string
      taskSlug: string
      agentId: string
      ok: boolean
      durationMs: number
      tokensIn?: number
      tokensOut?: number
      errorMessage?: string
    }
  | {
      type: 'task-updated'
      projectId: string
      taskSlug: string
      badge: string
      reason: string
    }

export interface LiveRunSummaryWire {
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
  recentEvents: WireCliEvent[]
}
