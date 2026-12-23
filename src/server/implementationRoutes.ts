import fs from 'node:fs'
import path from 'node:path'
import type { Context, Hono } from 'hono'
import { z } from 'zod'
import type { previewBatchCost } from '../engine/configLoader'
import type { CheckOptions, ImplementOptions } from '../engine/implementation/contracts'
import { HardenedGit } from '../engine/implementation/gitPlumbing'
import { ImplementRefusedError, findUncommittedOwnedPaths, requireApprovedGraph } from '../engine/implementation/preflight'
import type { CheckResult, ImplementResult } from '../engine/implementation/service'
import {
  evaluateCommandConflict,
  loadLiveRuns,
  loadManifest,
  reapStaleInFlightRuns
} from '../engine/locks'
import { readJsonIfExists } from '../engine/utils'
import type { SmartFlowsEngine, SmartFlowsLiveEvent } from '../engine/workflows'
import { TaskGraphArtifactSchema, type TaskGraphArtifact } from '../schemas/artifacts'
import {
  PresetNameSchema,
  SandboxBackendSchema,
  type EffectiveSmartFlowsConfig
} from '../schemas/config'
import { toIssues } from '../schemas/zodIssues'

export interface ImplementationRoutesDeps {
  getEngineForProject: (projectId?: string, repoRootOverride?: string) => {
    projectId: string
    engine: SmartFlowsEngine
  }
  broadcast: (projectId: string, event: SmartFlowsLiveEvent) => void
  isShuttingDown: () => boolean
}

class RequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 503
  ) {
    super(message)
  }
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

export function parseRequest<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const issues = toIssues(parsed.error).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))
  throw new RequestError(`Invalid request: ${issues.join('; ')}`, 400)
}

/** Unlike the planning actions, broken JSON is refused: `{}` would start a full run. */
async function readBody(c: Context): Promise<unknown> {
  const text = await c.req.text()
  if (!text.trim()) return {}
  try {
    return JSON.parse(text)
  } catch {
    throw new RequestError('The request body is not valid JSON.', 400)
  }
}

async function answer(
  c: Context,
  fallbackStatus: 400 | 500,
  handle: () => Promise<object>
): Promise<Response> {
  try {
    return c.json({ ok: true, ...(await handle()) })
  } catch (err) {
    const status =
      err instanceof RequestError
        ? err.status
        : err instanceof ImplementRefusedError
          ? 409
          : fallbackStatus
    return c.json({ ok: false, error: errorText(err) }, status)
  }
}

/** Checked first, because taking a lock would create the directory of an unknown task. */
function requireTaskDir(engine: SmartFlowsEngine, slug: string): string {
  const taskDir = engine.getTaskDir(slug)
  if (!fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))) {
    throw new RequestError(`Task '${slug}' was not found.`, 404)
  }
  return taskDir
}

// ── Bodies ─────────────────────────────────────────────────────────────

const TargetSchema = z.object({
  projectId: z.string().optional(),
  repoRoot: z.string().optional(),
  wait: z.boolean().optional()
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
  note: z.string().optional()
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
  preset: PresetNameSchema.optional(),
  agents: z.array(z.string()).optional(),
  reviewsPerPlan: z.union([z.number().int().min(0), z.literal('all-peers')]).optional(),
  autoReview: z.boolean().optional(),
  skipInitialSynthesis: z.boolean().optional(),
  builder: z.string().min(1).optional()
}).strict()
export type PreviewRequest = z.output<typeof PreviewRequestSchema>

/** Parses the target and the options at once, so that a strict schema sees every field. */
function parseAction<T extends z.ZodRawShape, U extends z.UnknownKeysParam>(
  schema: z.ZodObject<T, U>,
  body: unknown
): { target: z.output<typeof TargetSchema>; options: z.output<z.ZodObject<T, U>> } {
  // `merge` takes over the strictness of its argument.
  const { projectId, repoRoot, wait, ...options } = parseRequest(
    TargetSchema.merge(schema),
    body
  ) as z.output<typeof TargetSchema>
  return {
    target: { projectId, repoRoot, wait },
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
  const taskDir = requireTaskDir(engine, options.slug)
  const config = engine.getConfig()
  const { graph } = requireApprovedGraph(taskDir, config)
  const { wave, subtaskId } = options
  if (command === 'implement') {
    const { builder, fresh } = options as ImplementOptions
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
  if (conflict.decision === 'block') throw new ImplementRefusedError(conflict.reason)
}

/** The other routes fall back to the default project, which must not get a build by mistake. */
function findProject(
  deps: ImplementationRoutesDeps,
  projectId?: string,
  repoRoot?: string
): ReturnType<ImplementationRoutesDeps['getEngineForProject']> {
  const found = deps.getEngineForProject(projectId, repoRoot)
  if (projectId && !repoRoot && found.projectId !== projectId) {
    throw new RequestError(`Unknown project '${projectId}'.`, 404)
  }
  return found
}

// ── Preview ────────────────────────────────────────────────────────────

/** The fields that `previewBatchCost` needs only for `implement` and `check`. */
export async function loadImplementationPreview(params: {
  engine: SmartFlowsEngine
  slug: string
  action: 'implement' | 'check'
  config: EffectiveSmartFlowsConfig
  options: Pick<PreviewRequest, 'wave' | 'subtaskId' | 'builder'>
}): Promise<Partial<Parameters<typeof previewBatchCost>[0]>> {
  const { engine, slug, config, options } = params
  if (params.action === 'check' || !config.implementation.enabled) return options
  requireKnownAgent(config, options.builder)
  const taskDir = requireTaskDir(engine, slug)
  const { taskGraph } = loadManifest(taskDir)
  const graph =
    taskGraph && readJsonIfExists(path.join(taskDir, taskGraph.path), TaskGraphArtifactSchema)
  const { state } = await engine.getTaskStatus(slug)
  return {
    ...options,
    graph: graph ?? undefined,
    landedSubtaskIds: state.implementation?.landedSubtaskIds ?? []
  }
}

/** What the human should know before confirming a build. */
export async function collectPreviewNotes(params: {
  engine: SmartFlowsEngine
  graph: Pick<TaskGraphArtifact, 'subtasks'>
  landedSubtaskIds: string[]
  wave?: number
  subtaskId?: string
}): Promise<string[]> {
  const { wave, subtaskId } = params
  const subtasks = params.graph.subtasks.filter(
    (t) =>
      !params.landedSubtaskIds.includes(t.id) &&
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
    run: (engine: SmartFlowsEngine, options: O) => Promise<R>,
    /** A problem that left no record, so that only the caller knows about it. */
    unrecorded: (result: R) => string | null | undefined
  ): void => {
    app.post(`/api/tasks/:slug/actions/${command}`, (c) =>
      answer(c, 400, async () => {
        const slug = c.req.param('slug')!
        const body = await readBody(c)
        const { target, options: parsed } = parseAction(schema, body)
        const options = { ...parsed, slug } as unknown as O
        const { engine, projectId } = findProject(deps, target.projectId, target.repoRoot)
        await refuseEarly(engine, command, options)
        if (deps.isShuttingDown()) throw new RequestError('The server is shutting down.', 503)
        const work = run(engine, options)
        if (target.wait) return { result: await work }

        const fail = (reason: string): void =>
          deps.broadcast(projectId, { type: 'task-updated', taskSlug: slug, badge: 'ERROR', reason })
        void work.then(
          (result) => {
            const problem = unrecorded(result)
            if (problem) fail(problem)
          },
          (err) => fail(errorText(err))
        )
        return { queued: true, slug, action: command }
      })
    )
  }

  background(
    'implement',
    ImplementBodySchema,
    (engine, options: ImplementOptions): Promise<ImplementResult> => engine.runImplement(options),
    (result) => (result.runId === null ? result.reasons[0]?.message : null)
  )
  background(
    'check',
    CheckBodySchema,
    (engine, options: CheckOptions): Promise<CheckResult> => engine.runCheck(options),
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
        const body = await readBody(c)
        const { target, options } = parseAction(schema, body)
        const { engine } = findProject(deps, target.projectId, target.repoRoot)
        requireTaskDir(engine, slug)
        return { result: await run(engine, slug, options) }
      })
    )
  }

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
      const { engine } = findProject(deps, c.req.query('projectId'))
      requireTaskDir(engine, slug)
      return engine.getImplementation(slug)
    })
  )

  app.get('/api/tasks/:slug/implementation/diff', (c) =>
    answer(c, 500, async () => {
      const slug = c.req.param('slug')
      const subtaskId = c.req.query('subtask')
      if (!subtaskId) throw new RequestError('The `subtask` query parameter is missing.', 400)
      const { engine } = findProject(deps, c.req.query('projectId'))
      requireTaskDir(engine, slug)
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
