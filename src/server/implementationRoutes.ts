import path from 'node:path'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { previewBatchCost } from '../engine/configLoader'
import type { CheckOptions, ImplementOptions } from '../engine/implementation/contracts'
import { HardenedGit } from '../engine/implementation/gitPlumbing'
import { ImplementRefusedError, findUncommittedOwnedPaths, requireApprovedGraph } from '../engine/implementation/preflight'
import { loadImplementationRecords } from '../engine/implementation/records'
import {
  requireCleanupPossible,
  requireCleanupSandbox,
  type CheckResult,
  type ImplementResult
} from '../engine/implementation/service'
import {
  CommandConflictError,
  evaluateCommandConflict,
  loadLiveRuns,
  loadManifest,
  reapStaleInFlightRuns
} from '../engine/locks'
import { computeRepoId, readJsonIfExists } from '../engine/utils'
import type { SmartFlowsEngine, SmartFlowsLiveEvent, StartHook } from '../engine/workflows'
import { TaskGraphArtifactSchema, type TaskGraphArtifact } from '../schemas/artifacts'
import {
  SandboxBackendSchema,
  type EffectiveSmartFlowsConfig
} from '../schemas/config'
import { errorResponse, errorText, parseRequest, readJsonBody, RequestError } from './errors'
import { runOperation, type TaskOperations } from './operations'

export interface ImplementationRoutesDeps {
  getEngineForProject: (projectId?: string, repoRootOverride?: string) => {
    projectId: string
    engine: SmartFlowsEngine
  }
  broadcast: (projectId: string, event: SmartFlowsLiveEvent) => void
  isShuttingDown: () => boolean
  operations: TaskOperations
  startLimitMs: number
}

async function answer(
  c: Context,
  fallbackStatus: 400 | 500,
  handle: () => Promise<object>
): Promise<Response> {
  try {
    return c.json({ ok: true, ...(await handle()) })
  } catch (err) {
    return errorResponse(c, err, fallbackStatus)
  }
}

// ── Bodies ─────────────────────────────────────────────────────────────

const TargetSchema = z.object({
  projectId: z.string().optional(),
  repoRoot: z.string().optional(),
  wait: z.boolean().optional(),
  expectedActivity: z.string().optional()
})
const ScopeSchema = z.object({
  wave: z.number().int().min(0).optional(),
  subtaskId: z.string().min(1).optional()
})
/**
 * Bodies with a scope are strict. Without its scope, a request would mean "everything", so
 * an unknown field, such as an outdated name, must never be dropped.
 */
const CheckBodySchema = ScopeSchema.extend({ sandbox: SandboxBackendSchema.optional() }).strict()
const ImplementBodySchema = CheckBodySchema.extend({
  builder: z.string().min(1).optional(),
  resume: z.boolean().optional(),
  fresh: z.boolean().optional(),
  note: z.string().optional(),
  cleanup: z.boolean().optional()
}).strict()
const DismissBodySchema = z.object({ escalationId: z.string().min(1), rationale: z.string() })
const AckPathsBodySchema = z.object({
  subtaskId: z.string().min(1),
  paths: z.array(z.string().min(1)).min(1).optional()
}).strict()

export const PreviewRequestSchema = ScopeSchema.extend({
  /** The browser sends its parameters as they are, and the slug is one of them. */
  slug: z.string().optional(),
  projectId: z.string().optional(),
  action: z.enum(['plan', 'propose', 'review', 'master', 'split', 'implement', 'check']),
  workflow: z.string().min(1).nullable().optional(),
  preset: z.string().min(1).nullable().optional(),
  agents: z.array(z.string()).optional(),
  reviewsPerPlan: z.union([z.number().int().min(0), z.literal('all-peers')]).optional(),
  autoReview: z.boolean().optional(),
  skipInitialSynthesis: z.boolean().optional(),
  builder: z.string().min(1).optional(),
  sandbox: SandboxBackendSchema.optional(),
  cleanup: z.boolean().optional()
}).strict()
export type PreviewRequest = z.output<typeof PreviewRequestSchema>

/** Parses the target and the options at once, so that a strict schema sees every field. */
function parseAction<T extends z.ZodRawShape, U extends z.UnknownKeysParam>(
  schema: z.ZodObject<T, U>,
  body: unknown
): { target: z.output<typeof TargetSchema>; options: z.output<z.ZodObject<T, U>> } {
  // `merge` takes over the strictness of its argument.
  const { projectId, repoRoot, wait, expectedActivity, ...options } = parseRequest(
    TargetSchema.merge(schema),
    body
  ) as z.output<typeof TargetSchema>
  return {
    target: { projectId, repoRoot, wait, expectedActivity },
    options: options as z.output<z.ZodObject<T, U>>
  }
}

// ── Early refusals ─────────────────────────────────────────────────────

function requireKnownAgent(config: EffectiveSmartFlowsConfig, builder: string | undefined): void {
  if (builder !== undefined && !Object.hasOwn(config.agents, builder)) {
    throw new ImplementRefusedError(`Unknown agent '${builder}'.`)
  }
}

/**
 * Refuses what is already known to fail, while the client still waits for the answer. The
 * engine checks everything again.
 */
async function refuseEarly(
  engine: SmartFlowsEngine,
  command: 'implement' | 'check',
  options: ImplementOptions | CheckOptions
): Promise<void> {
  const taskDir = await engine.requireTask(options.slug)
  const { config } = await engine.requireTaskConfig(options.slug)
  const { graph } = requireApprovedGraph(taskDir, config)
  const { wave, subtaskId } = options
  const { cleanup } = options as ImplementOptions
  if (command === 'implement') {
    const { builder, fresh } = options as ImplementOptions
    if (cleanup && (wave !== undefined || subtaskId !== undefined || fresh)) {
      throw new ImplementRefusedError('A clean-up cannot be combined with a wave, a subtask or a fresh build.')
    }
    requireKnownAgent(config, builder)
    if (fresh && subtaskId === undefined) {
      throw new ImplementRefusedError('A fresh build needs a subtask ID.')
    }
  } else if (wave !== undefined && subtaskId !== undefined) {
    throw new ImplementRefusedError('Check either a subtask or a wave, not both.')
  }
  if (subtaskId !== undefined && !graph.subtasks.some((t) => t.id === subtaskId)) {
    throw new ImplementRefusedError(`Unknown subtask '${subtaskId}'.`)
  }
  if (wave !== undefined && !graph.subtasks.some((t) => t.wave === wave)) {
    throw new ImplementRefusedError(`There is no wave ${wave}.`)
  }
  await reapStaleInFlightRuns(taskDir)
  const conflict = evaluateCommandConflict(command, loadLiveRuns(taskDir))
  if (conflict.decision === 'block') throw new CommandConflictError(conflict.reason)
  if (cleanup) {
    const { state } = await engine.getTaskStatus(options.slug)
    requireCleanupPossible(options.slug, state.implementation, {
      configured: config.implementation.sandbox.backend,
      sandbox: (options as ImplementOptions).sandbox
    })
  }
}

// ── Preview ────────────────────────────────────────────────────────────

/** The fields that `previewBatchCost` needs only for `implement` and `check`. */
export async function loadImplementationPreview(params: {
  engine: SmartFlowsEngine
  slug: string
  action: 'implement' | 'check'
  config?: EffectiveSmartFlowsConfig
  options: Pick<PreviewRequest, 'wave' | 'subtaskId' | 'builder' | 'sandbox' | 'cleanup'>
}): Promise<Partial<Parameters<typeof previewBatchCost>[0]>> {
  const { engine, slug, options } = params
  const config = params.config ?? (await engine.requireTaskConfig(slug)).config
  if (params.action === 'check' || !config.implementation.enabled) return options
  requireKnownAgent(config, options.builder)
  // Also the right folder for a GitHub task, whose files are in its own worktree.
  const { state, origin, taskDir } = await engine.getTaskStatus(slug)
  const { taskGraph } = loadManifest(taskDir)
  const graph =
    taskGraph && readJsonIfExists(path.join(taskDir, taskGraph.path), TaskGraphArtifactSchema)
  if (options.cleanup) {
    requireCleanupSandbox(slug, state.implementation?.backend, {
      configured: config.implementation.sandbox.backend,
      sandbox: options.sandbox
    })
  }
  return {
    ...options,
    graph: graph ?? undefined,
    landedSubtaskIds: state.implementation?.landedSubtaskIds ?? [],
    records: loadImplementationRecords(taskDir),
    ...(options.cleanup
      ? { cleanupFindingCount: state.implementation?.minorFindings?.length ?? 0 }
      : {}),
    place: {
      backend: options.sandbox ?? config.implementation.sandbox.backend,
      branch:
        state.implementation?.branch ??
        origin?.branch ??
        `${config.implementation.integration.branchPrefix}${state.slug}`,
      // The engine files the copies under the main repository, also for a task with a worktree.
      workDir: path.join(engine.workRootDir, computeRepoId(engine.configRoot))
    }
  }
}

/** What the human should know before confirming a build. */
export async function collectPreviewNotes(params: {
  engine: SmartFlowsEngine
  graph: Pick<TaskGraphArtifact, 'subtasks'>
  landedSubtaskIds: string[]
  wave?: number
  subtaskId?: string
  cleanup?: boolean
}): Promise<string[]> {
  const { wave, subtaskId, cleanup } = params
  const subtasks = params.graph.subtasks.filter(
    (t) =>
      // A clean-up may change the files of every subtask.
      (cleanup || !params.landedSubtaskIds.includes(t.id)) &&
      (wave === undefined || t.wave === wave) &&
      (subtaskId === undefined || t.id === subtaskId)
  )
  const git = await HardenedGit.open(params.engine.repoRoot)
  const dirty = await findUncommittedOwnedPaths(git, subtasks)
  if (dirty.length === 0) return []
  const more = dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''
  return [
    `Your uncommitted changes are not part of the build, but these subtasks own the files: ${dirty.slice(0, 5).join(', ')}${more}`
  ]
}

// ── Routes ─────────────────────────────────────────────────────────────

/** Register after the guards, and before the general `/actions/:action` route. */
export function registerImplementationRoutes(app: Hono, deps: ImplementationRoutesDeps): void {
  const background = <O extends ImplementOptions | CheckOptions, R, S extends z.ZodRawShape>(
    command: 'implement' | 'check',
    schema: z.ZodObject<S, 'strict'>,
    run: (engine: SmartFlowsEngine, options: O & StartHook) => Promise<R>,
    /** A problem that left no record, so that only the caller knows about it. */
    unrecorded: (result: R) => string | null | undefined
  ): void => {
    app.post(`/api/tasks/:slug/actions/${command}`, (c) =>
      answer(c, 400, async () => {
        const slug = c.req.param('slug')!
        const body = await readJsonBody(c, {})
        const { target, options: parsed } = parseAction(schema, body)
        const options = { ...parsed, slug } as unknown as O
        const { engine, projectId } = deps.getEngineForProject(target.projectId, target.repoRoot)
        await refuseEarly(engine, command, options)
        if (deps.isShuttingDown()) throw new RequestError('The server is shutting down.', 503)
        const { wait, expectedActivity } = target
        const status = await engine.getTaskStatus(slug)
        const operation = deps.operations.start({
          projectId, slug, action: command, expectedActivity, status
        })
        const outcome = await runOperation({
          operation,
          run: (onStarted) => run(engine, { ...options, onStarted }),
          unrecorded: (result) => {
            const problem = unrecorded(result)
            return problem ? new ImplementRefusedError(problem) : null
          },
          onLateFailure: (err) =>
            deps.broadcast(projectId, {
              type: 'task-updated', taskSlug: slug, badge: 'ERROR', reason: errorText(err)
            }),
          wait,
          limitMs: deps.startLimitMs
        })
        return 'result' in outcome ? outcome : { ...outcome, slug, action: command }
      })
    )
  }

  background(
    'implement',
    ImplementBodySchema,
    (engine, options: ImplementOptions & StartHook): Promise<ImplementResult> => engine.runImplement(options),
    (result) => (result.runId === null ? result.reasons[0]?.message : null)
  )
  background(
    'check',
    CheckBodySchema,
    (engine, options: CheckOptions & StartHook): Promise<CheckResult> => engine.runCheck(options),
    (result) => (result.recordPath === null ? result.message : null)
  )

  const fast = <T extends z.ZodRawShape, U extends z.UnknownKeysParam>(
    action: string,
    schema: z.ZodObject<T, U>,
    run: (
      engine: SmartFlowsEngine,
      slug: string,
      options: z.output<z.ZodObject<T, U>>
    ) => Promise<unknown>
  ): void => {
    app.post(`/api/tasks/:slug/actions/${action}`, (c) =>
      answer(c, 400, async () => {
        const slug = c.req.param('slug')!
        const body = await readJsonBody(c, {})
        const { target, options } = parseAction(schema, body)
        const { engine } = deps.getEngineForProject(target.projectId, target.repoRoot)
        await engine.requireTask(slug)
        return { result: await run(engine, slug, options) }
      })
    )
  }

  fast('allow-local', z.object({}).strict(), (engine, slug) => engine.allowLocalBuild({ slug }))
  fast('stop-implementation', z.object({}), (engine, slug) => engine.stopImplementation(slug))
  fast('dismiss-escalation', DismissBodySchema, (engine, slug, options) =>
    engine.dismissEscalation({ slug, ...options })
  )
  fast('ack-protected-paths', AckPathsBodySchema, (engine, slug, options) =>
    engine.acknowledgeProtectedPaths({ slug, ...options })
  )
  fast('ack-baseline', z.object({}), (engine, slug) => engine.acknowledgeBaseline({ slug }))

  app.get('/api/tasks/:slug/implementation', (c) =>
    answer(c, 500, async () => {
      const slug = c.req.param('slug')
      const { engine } = deps.getEngineForProject(c.req.query('projectId'))
      await engine.requireTask(slug)
      return engine.getImplementation(slug)
    })
  )

  app.get('/api/tasks/:slug/implementation/diff', (c) =>
    answer(c, 500, async () => {
      const slug = c.req.param('slug')
      const subtaskId = c.req.query('subtask')
      if (!subtaskId) throw new RequestError('The `subtask` query parameter is missing.', 400)
      const { engine } = deps.getEngineForProject(c.req.query('projectId'))
      await engine.requireTask(slug)
      try {
        // The engine only accepts IDs from the task graph, and applies its own size cap.
        return await engine.getImplementationDiff(slug, subtaskId)
      } catch (err) {
        if (err instanceof ImplementRefusedError) throw new RequestError(err.message, 404)
        throw err
      }
    })
  )
}
