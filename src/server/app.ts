import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import type { CliAgentRegistry } from '@iserter/cli-agents'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { z } from 'zod'
import { buildId, version } from '../buildInfo'
import { isClarifyAnsweredForCurrentBrief } from '../engine/clarifyGate'
import {
  loadProjectConfig,
  previewBatchCost,
  saveProjectConfig
} from '../engine/configLoader'
import { choiceFromLegacyPreset, type WorkflowChoice } from '../schemas/workflowLayers'
import type { GitExecSync } from '../engine/gitPolicy'
import type { HeadlessProbeResult } from '../engine/headless'
import { reapStaleInFlightRuns } from '../engine/locks'
import { needsSandboxCleanup } from '../engine/sandboxCleanup'
import { pruneOrphanedSnapshots } from '../engine/snapshots'
import {
  indexPath as getWorktreeIndexPath,
  validateIndex,
  type GitAsyncRunner
} from '../engine/taskWorktrees'
import { computeRepoId, getSmartFlowsHomeDir, readJsonIfExists } from '../engine/utils'
import {
  SmartFlowsEngine,
  type SmartFlowsEngineOptions,
  type SmartFlowsLiveEvent
} from '../engine/workflows'
import {
  createGithubManagerIfNeeded,
  type GithubPollerManager,
  type GithubPollerManagerOptions
} from '../github/manager'
import type { GhAuthStatus, GhTransport } from '../github/types'
import {
  ClarificationsArtifactSchema,
  type ClarificationsArtifact,
  ContextArtifactSchema,
  DecisionsArtifactSchema,
  FindingsLedgerArtifactSchema,
  MasterReviewArtifactSchema,
  NotesArtifactSchema,
  ProposalReviewArtifactSchema,
  TaskGraphArtifactSchema
} from '../schemas/artifacts'
import type { EffectiveSmartFlowsConfig, RawSmartFlowsConfig } from '../schemas/config'
import { BUILTIN_PRESETS, resolveWorkflow } from '../schemas/presets'
import { describeWorkflows } from '../schemas/workflowCatalog'
import {
  errorResponse,
  errorText,
  parseRequest,
  ProjectNotFoundError,
  readJsonBody,
  RequestError
} from './errors'
import { registerGithubRoutes } from './githubRoutes'
import {
  collectPreviewNotes,
  loadImplementationPreview,
  PreviewRequestSchema,
  registerImplementationRoutes
} from './implementationRoutes'
import { LiveRuns } from './liveRuns'
import { runOperation, TaskOperations } from './operations'
import { ProjectWatcher } from './projectWatcher'
import { ProjectsRegistry, type ProjectEntry } from './projectsRegistry'
import {
  buildAllowedHostSet,
  constantTimeEquals,
  createApiAuthMiddleware,
  createHostAndOriginGuard,
  ensureServerBootstrapToken,
  isRequestAuthenticated,
  issueSessionCookie
} from './security'

export type { LiveAgentRunSummary } from './liveRuns'

/** Bounds the wait for sandboxes. What is left after it, the next start removes. */
const ENGINE_SHUTDOWN_TIMEOUT_MS = 10_000

export interface CreateSmartFlowsAppOptions {
  defaultRepoRoot: string
  host?: string
  port?: number
  allowedHosts?: string[]
  homeDir?: string
  registry?: CliAgentRegistry
  lockDir?: string
  workRootDir?: string
  staticWebDir?: string
  /** Optional injections for deterministic testing (M4A / M4B). */
  githubTransportFactory?: () => GhTransport
  githubManagerFactory?: (opts: GithubPollerManagerOptions) => GithubPollerManager | null
  hostname?: string
  clock?: () => number
  gitAsync?: GitAsyncRunner
  gitSync?: GitExecSync
  ghAuthProbe?: () => Promise<GhAuthStatus>
  headlessProbe?: () => Promise<HeadlessProbeResult>
  sandbox?: Pick<SmartFlowsEngineOptions, 'sandboxRegistry' | 'credentialBridge' | 'keepAwake'>
  /** How long a request waits for the start of its work. Default: 3 seconds. */
  startLimitMs?: number
  /** Report changes that other programs make on disk. Default: true. */
  watchFiles?: boolean
}

const DocumentBodySchema = z.object({
  projectId: z.string().optional(),
  content: z.string(),
  expectedSha256: z.string().optional()
})
const NoteBodySchema = z.object({
  projectId: z.string().optional(),
  text: z.string(),
  scope: z.enum(['global', 'scoped']).optional()
})
const ClarifyBodySchema = z.object({
  projectId: z.string().optional(),
  answers: z.record(z.string()),
  continuePlan: z.boolean().optional(),
  expectedActivity: z.string().optional()
})
const CreateTaskBodySchema = z
  .object({
    projectId: z.string().optional(),
    slug: z.string().min(1),
    briefContent: z.string().optional(),
    workflow: z.string().min(1).nullable().optional(),
    preset: z.string().min(1).nullable().optional()
  })
  .strict()
const WorkflowPreviewBodySchema = z
  .object({
    projectId: z.string().optional(),
    repoRoot: z.string().optional(),
    workflow: z.string().min(1).nullable()
  })
  .strict()
const SetWorkflowBodySchema = z
  .object({
    projectId: z.string().optional(),
    repoRoot: z.string().optional(),
    workflow: z.string().min(1).nullable(),
    token: z.string().min(1),
    expectedActivity: z.string().optional()
  })
  .strict()

function resolveWorkflowChoice(
  raw: RawSmartFlowsConfig,
  input: { workflow?: string | null; preset?: string | null }
): WorkflowChoice {
  const { workflow, preset } = input
  if (workflow !== undefined && preset !== undefined && workflow !== preset) {
    throw new RequestError('Cannot specify both `workflow` and `preset` with different values.', 400)
  }
  if (workflow !== undefined) return workflow
  if (preset !== undefined) return choiceFromLegacyPreset(raw, preset)
  return null
}

export function createSmartFlowsApp(opts: CreateSmartFlowsAppOptions) {
  const host = opts.host ?? '127.0.0.1'
  const port = opts.port ?? 4317
  const homeDir = opts.homeDir ?? getSmartFlowsHomeDir()
  const bootstrapToken = ensureServerBootstrapToken(homeDir)
  const allowedHosts = buildAllowedHostSet(host, port, opts.allowedHosts)

  const projectsRegistry = new ProjectsRegistry(homeDir)
  const defaultProject = projectsRegistry.register(opts.defaultRepoRoot)

  const engines = new Map<string, SmartFlowsEngine>()
  /** Also holds the engines of removed projects, which may still own running sandboxes. */
  const startedEngines = new Set<SmartFlowsEngine>()
  const liveRuns = new LiveRuns()
  const sseSubscribers = new Set<(event: SmartFlowsLiveEvent & { projectId: string }) => void>()
  const broadcastListeners = new Set<(event: SmartFlowsLiveEvent & { projectId: string }) => void>()
  const shutdownAbort = new AbortController()
  const activeSseClosers = new Set<() => void>()

  let githubManager: GithubPollerManager | null = null

  const shutdown = async (): Promise<void> => {
    if (githubManager) {
      await githubManager.stopAll().catch(() => {})
    }
    if (!shutdownAbort.signal.aborted) {
      shutdownAbort.abort()
    }
    for (const closeSse of [...activeSseClosers]) {
      try {
        closeSse()
      } catch {
        /* ignore */
      }
    }
    activeSseClosers.clear()
    sseSubscribers.clear()
    broadcastListeners.clear()
    watcher?.close()
    await Promise.all(
      [...startedEngines].map(async (eng) => {
        try {
          if (await eng.shutdown(ENGINE_SHUTDOWN_TIMEOUT_MS)) return
          console.error(
            `Some sandboxes of ${eng.repoRoot} may still exist. The next server start removes them.`
          )
        } catch (err) {
          console.error(`Shutdown failed for ${eng.repoRoot}:`, err)
        }
      })
    )
  }

  const deliver = (
    listeners: Iterable<(event: SmartFlowsLiveEvent & { projectId: string }) => void>,
    projectId: string,
    ev: SmartFlowsLiveEvent
  ): void => {
    for (const listener of listeners) {
      try {
        listener({ ...ev, projectId })
      } catch {
        /* One listener must not stop the others. */
      }
    }
  }
  /** Only open pages hear this. A change on disk must never start a GitHub sync. */
  const notifyPages = (projectId: string, ev: SmartFlowsLiveEvent): void =>
    deliver(sseSubscribers, projectId, ev)
  const broadcast = (projectId: string, ev: SmartFlowsLiveEvent): void => {
    liveRuns.record(projectId, ev)
    deliver(broadcastListeners, projectId, ev)
    notifyPages(projectId, ev)
  }

  const watcher =
    opts.watchFiles === false
      ? null
      : new ProjectWatcher({
          homeDir,
          onChange: (projectId, change) => {
            if (change.type === 'task') {
              notifyPages(projectId, {
                type: 'task-activity',
                taskSlug: change.slug,
                reason: 'Changed on disk'
              })
              return
            }
            if (change.configChanged) invalidateAlertsCache(projectId)
            notifyPages(projectId, { type: 'project-updated' })
          }
        })

  const operations = new TaskOperations(broadcast)
  const startLimitMs = opts.startLimitMs ?? 3_000

  /** Tells the clients when this adds a repository or renames one. */
  const registerProject = (repoPath: string, name?: string): ProjectEntry => {
    const known = projectsRegistry.list()
    const entry = projectsRegistry.register(repoPath, name)
    if (!known.some((p) => p.id === entry.id && p.name === entry.name)) {
      broadcast(entry.id, { type: 'projects-updated' })
    }
    return entry
  }

  /** An unknown ID is refused. Falling back would read or change another repository. */
  const findProject = (projectId: string): ProjectEntry => {
    const entry =
      projectId === defaultProject.id ? defaultProject : projectsRegistry.get(projectId)
    if (!entry) throw new ProjectNotFoundError(projectId)
    return entry
  }

  const getEngineForProject = (projectId?: string, repoRootOverride?: string): {
    projectId: string
    engine: SmartFlowsEngine
  } => {
    const entry = repoRootOverride
      ? registerProject(repoRootOverride)
      : projectId
        ? findProject(projectId)
        : defaultProject

    let engine = engines.get(entry.id)
    if (!engine) {
      engine = new SmartFlowsEngine({
        repoRoot: entry.path,
        homeDir,
        registry: opts.registry,
        lockDir: opts.lockDir ?? path.join(homeDir, 'locks'),
        workRootDir: opts.workRootDir ?? path.join(homeDir, 'work'),
        onEvent: (ev) => broadcast(entry.id, ev),
        ...opts.sandbox
      })
      engines.set(entry.id, engine)
      startedEngines.add(engine)
    }
    return { projectId: entry.id, engine }
  }

  const ensureGithubManager = (): GithubPollerManager | null => {
    if (githubManager) return githubManager
    const factory = opts.githubManagerFactory ?? createGithubManagerIfNeeded
    const managerOpts: GithubPollerManagerOptions = {
      homeDir,
      getEngineForProject: (pid) => getEngineForProject(pid),
      listProjects: () => projectsRegistry.list(),
      transportFactory: opts.githubTransportFactory,
      hostname: opts.hostname ?? os.hostname(),
      clock: opts.clock,
      workbenchDefaultBaseUrl: () => `http://${host}:${port}`,
      gitAsync: opts.gitAsync,
      gitSync: opts.gitSync,
      trackOperation: (params) => operations.track(params)
    }
    // Only invoke the custom/default factory when at least one project is effectively enabled
    const hasEnabled = projectsRegistry.list().some((p) => {
      try {
        return loadProjectConfig(p.path).effective.github.enabled
      } catch {
        return false
      }
    })
    if (!hasEnabled) return null
    githubManager = factory(managerOpts)
    if (githubManager) {
      const boundMgr = githubManager
      broadcastListeners.add((ev) => boundMgr.onBroadcast(ev))
    }
    return githubManager
  }

  // Startup cleanup: prune orphaned worktrees (primary + indexed GitHub worktrees) and stale in-flight runs
  const effectiveWorkRoot = opts.workRootDir ?? path.join(homeDir, 'work')
  for (const proj of projectsRegistry.list()) {
    pruneOrphanedSnapshots(proj.path, effectiveWorkRoot)
    const parentRepoId = computeRepoId(proj.path)
    if (fs.existsSync(getWorktreeIndexPath(homeDir, parentRepoId))) {
      const validated = validateIndex({ homeDir, parentRepoId })
      for (const wtEntry of validated.valid) {
        pruneOrphanedSnapshots(wtEntry.worktreeDir, effectiveWorkRoot)
      }
    }
    // One project with an invalid config must not keep the server from starting for the others
    try {
      const { engine } = getEngineForProject(proj.id)
      for (const slug of engine.listTaskSlugs()) {
        void reapStaleInFlightRuns(engine.getTaskDir(slug)).catch(() => {})
      }
    } catch (err) {
      console.error(`Project ${proj.path} was skipped at startup:`, err instanceof Error ? err.message : err)
    }
  }

  // One after another, because the projects share their ownership records in the home directory
  const reapSandboxes = async (): Promise<void> => {
    for (const eng of [...startedEngines]) {
      if (shutdownAbort.signal.aborted) return
      try {
        if (!needsSandboxCleanup(eng)) continue
        const { failures } = await eng.reapSandboxes()
        for (const { driverId, error } of failures) {
          console.error(`Old ${driverId} sandboxes could not be removed: ${error.message}`)
        }
      } catch (err) {
        console.error(`Old sandboxes of ${eng.repoRoot} could not be removed:`, err)
      }
    }
  }
  setImmediate(() => void reapSandboxes())

  // Lazily start GitHub poller manager ONLY if at least one project is effectively enabled
  const bootManager = ensureGithubManager()
  if (bootManager) {
    void bootManager.reconcileAll().catch(() => {})
  }

  const app = new Hono()
  app.onError((err, c) => errorResponse(c, err, 500))

  // Global security guard: Host (DNS rebinding) + Origin (browser CSRF)
  app.use('*', createHostAndOriginGuard({ allowedHosts }))
  app.use('/api/*', createApiAuthMiddleware(bootstrapToken))

  // M4A / M4B routes (/api/alerts, /api/github/status, /api/github/trigger, task sync/remove)
  const { invalidateAlertsCache } = registerGithubRoutes(app, {
    homeDir,
    hostname: opts.hostname,
    registry: opts.registry,
    projectsRegistry,
    getEngineForProject,
    getGithubManager: () => githubManager,
    broadcast,
    clock: opts.clock,
    ghAuthProbe: opts.ghAuthProbe,
    headlessProbe: opts.headlessProbe,
    gitAsync: opts.gitAsync
  })

  registerImplementationRoutes(app, {
    getEngineForProject,
    broadcast,
    isShuttingDown: () => shutdownAbort.signal.aborted,
    operations,
    startLimitMs
  })

  // ── Public Health & Session Bootstrap ───────────────────────────────
  app.get('/api/health', (c) => {
    return c.json({ ok: true, service: 'smartflows', version, buildId })
  })

  app.post('/api/session', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { token?: string }
    const supplied = (body.token ?? '').trim()
    if (!supplied || !constantTimeEquals(supplied, bootstrapToken)) {
      return c.json({ ok: false, error: 'Invalid server token.' }, 401)
    }
    issueSessionCookie(c, bootstrapToken)
    return c.json({ ok: true, authenticated: true })
  })

  app.get('/api/session/status', (c) => {
    return c.json({
      ok: true,
      authenticated: isRequestAuthenticated(c, bootstrapToken),
      defaultProjectId: defaultProject.id
    })
  })

  // ── Multi-Repo Switcher (`~/.smartflows/projects.json`) ─────────────
  app.get('/api/projects', (c) => {
    return c.json({
      ok: true,
      defaultProjectId: defaultProject.id,
      projects: projectsRegistry.list()
    })
  })

  app.post('/api/projects', async (c) => {
    try {
      const body = (await readJsonBody(c)) as { path: string; name?: string }
      const entry = registerProject(body.path, body.name)
      const mgr = ensureGithubManager()
      if (mgr) {
        await mgr.reconcileProject(entry.id)
      }
      return c.json({ ok: true, project: entry })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.delete('/api/projects/:id', async (c) => {
    const id = c.req.param('id')
    if (id === defaultProject.id) {
      return c.json(
        { ok: false, error: 'Cannot remove the startup default repository.' },
        409
      )
    }
    const removed = projectsRegistry.remove(id)
    if (removed) {
      engines.delete(id)
      watcher?.remove(id)
      invalidateAlertsCache(id)
      broadcast(id, { type: 'projects-updated' })
      if (githubManager) {
        await githubManager.removeProject(id)
      }
    }
    return c.json({ ok: true, removed })
  })

  // ── Doctor, Presets & Config (`smartflows.json`) ────────────────────
  app.get('/api/presets', (c) => {
    return c.json({ ok: true, presets: BUILTIN_PRESETS })
  })

  app.get('/api/doctor', async (c) => {
    try {
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      const includeUsage = c.req.query('usage') !== 'false'
      const report = await engine.doctor({ includeUsageProbe: includeUsage })
      return c.json({ ok: true, projectId, report })
    } catch (err) {
      return errorResponse(c, err, 500)
    }
  })

  app.get('/api/config', (c) => {
    try {
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      watcher?.noteRead(projectId, engine.repoRoot)
      const loaded = loadProjectConfig(engine.repoRoot)
      return c.json({
        ok: true,
        projectId,
        configPath: loaded.configPath,
        existsOnDisk: loaded.existsOnDisk,
        raw: loaded.raw,
        effective: loaded.effective,
        workflows: describeWorkflows(loaded.raw)
      })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.put('/api/config', async (c) => {
    try {
      const projectId = c.req.query('projectId')
      const { engine, projectId: resolvedProjectId } = getEngineForProject(projectId)
      const body = (await readJsonBody(c)) as { config: unknown }
      const saved = saveProjectConfig(engine.repoRoot, body.config ?? body)
      const reloaded = loadProjectConfig(engine.repoRoot)
      invalidateAlertsCache(resolvedProjectId)
      broadcast(resolvedProjectId, { type: 'project-updated' })
      const mgr = ensureGithubManager()
      if (mgr) {
        await mgr.reconcileProject(resolvedProjectId)
      }
      return c.json({
        ok: true,
        configPath: saved.configPath,
        raw: reloaded.raw,
        effective: saved.effective,
        workflows: describeWorkflows(reloaded.raw)
      })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  // ── Tasks List, Creation & Full Workbench Payload ───────────────────
  app.get('/api/tasks', async (c) => {
    try {
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      watcher?.noteRead(projectId, engine.repoRoot)
      const { statuses, unreadable } = await engine.listTaskStatuses()
      const tasks = statuses.map(({ slug, manifest, state, workflow, origin }) => ({
        slug,
        manifest,
        workflow,
        ...operations.decorate({ projectId, slug }, { manifest, state }),
        ...(origin ? { origin } : {})
      }))
      return c.json({ ok: true, projectId, tasks, unreadable })
    } catch (err) {
      return errorResponse(c, err, 500)
    }
  })

  app.post('/api/tasks', async (c) => {
    try {
      const body = parseRequest(CreateTaskBodySchema, await readJsonBody(c))
      const { engine, projectId } = getEngineForProject(body.projectId)
      const workflow = resolveWorkflowChoice(loadProjectConfig(engine.configRoot).raw, body)
      const created = await engine.createTask({
        slug: body.slug,
        workflow,
        briefContent: body.briefContent
      })
      broadcast(projectId, { type: 'project-updated' })
      const { slug } = created
      const status = await engine.getTaskStatus(slug)
      return c.json({
        ok: true,
        slug,
        manifest: created.manifest,
        workflow: status.workflow,
        ...operations.decorate({ projectId, slug }, status)
      })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.get('/api/tasks/:slug', async (c) => {
    try {
      const slug = c.req.param('slug')
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      watcher?.noteRead(projectId, engine.repoRoot)
      const { manifest, state, taskDir, config, workflow, origin } = await engine.getTaskStatus(slug)

      const readTextOpt = (rel?: string): string | null => {
        if (!rel) return null
        const abs = path.join(taskDir, rel)
        return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null
      }

      const briefMarkdown = readTextOpt(manifest.brief.path) ?? ''
      const masterPlanMarkdown = readTextOpt('02-master-plan.md')
      const decisionSummaryMarkdown = readTextOpt('02-decision-summary.md')
      const findingsLedgerMarkdown = readTextOpt('02-findings-ledger.md')

      const proposals = manifest.proposals.map((s) => ({
        ...s,
        markdown: readTextOpt(s.path) ?? ''
      }))

      const proposalReviews = manifest.proposalReviews.map((sr) => ({
        ...sr,
        markdown: readTextOpt(sr.markdownPath) ?? '',
        data: readJsonIfExists(path.join(taskDir, sr.jsonPath), ProposalReviewArtifactSchema)
      }))

      const masterReviews = manifest.masterReviews.map((mr) => ({
        ...mr,
        markdown: readTextOpt(mr.markdownPath) ?? '',
        data: readJsonIfExists(path.join(taskDir, mr.jsonPath), MasterReviewArtifactSchema)
      }))

      const masterHistory = (manifest.masterPlan?.history ?? []).map((h) => ({
        ...h,
        markdown: readTextOpt(h.historyPath) ?? ''
      }))

      const findingsLedger = readJsonIfExists(path.join(taskDir, 'data', '02-findings-ledger.json'), FindingsLedgerArtifactSchema)
      const decisions = readJsonIfExists(
        path.join(taskDir, 'data', '02-decisions.json'),
        DecisionsArtifactSchema
      )
      const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
      const clarifications = readJsonIfExists(
        path.join(taskDir, 'data', '00-clarifications.json'),
        ClarificationsArtifactSchema
      )
      const context = readJsonIfExists(
        path.join(taskDir, 'data', '00-context.json'),
        ContextArtifactSchema
      )
      const taskGraph = readJsonIfExists(
        path.join(taskDir, 'data', '03-task-graph.json'),
        TaskGraphArtifactSchema
      )
      const subtasks = (manifest.taskGraph?.renderedSubtaskPaths ?? []).map((rel) => ({
        path: rel,
        markdown: readTextOpt(rel) ?? ''
      }))

      const conflictCandidateMarkdown = manifest.conflict
        ? readTextOpt(manifest.conflict.candidatePath)
        : null

      return c.json({
        ok: true,
        projectId,
        config,
        manifest,
        workflow,
        ...operations.decorate({ projectId, slug }, { manifest, state }),
        ...(origin ? { origin } : {}),
        documents: {
          briefMarkdown,
          masterPlanMarkdown,
          decisionSummaryMarkdown,
          findingsLedgerMarkdown,
          conflictCandidateMarkdown,
          proposals,
          proposalReviews,
          masterReviews,
          masterHistory,
          subtasks
        },
        records: {
          findingsLedger,
          decisions,
          notes,
          clarifications,
          context,
          taskGraph
        }
      })
    } catch (err) {
      return errorResponse(c, err, 500)
    }
  })

  /** For work whose request was already answered. */
  const reportFailure =
    (projectId: string, taskSlug: string) =>
    (err: unknown): void =>
      broadcast(projectId, { type: 'task-updated', taskSlug, badge: 'ERROR', reason: errorText(err) })

  // ── Direct Brief, Master Plan, Notes & Clarifications Mutations ─────
  app.put('/api/tasks/:slug/brief', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(DocumentBodySchema, await readJsonBody(c))
      const { engine } = getEngineForProject(body.projectId)
      const res = await engine.updateBrief(slug, body.content, {
        expectedSha256: body.expectedSha256
      })
      return c.json({ ok: true, ...res })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.put('/api/tasks/:slug/master-plan', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(DocumentBodySchema, await readJsonBody(c))
      const { engine } = getEngineForProject(body.projectId)
      const res = await engine.saveHumanMasterPlanEdit({
        slug,
        content: body.content,
        expectedSha256: body.expectedSha256
      })
      return c.json({ ok: true, ...res })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.post('/api/tasks/:slug/notes', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(NoteBodySchema, await readJsonBody(c))
      const { engine } = getEngineForProject(body.projectId)
      const note = await engine.addHumanNote({
        slug,
        text: body.text,
        scope: body.scope
      })
      return c.json({ ok: true, note })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.post('/api/tasks/:slug/clarify', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(ClarifyBodySchema, await readJsonBody(c))
      const { engine, projectId } = getEngineForProject(body.projectId)
      const answer = () => engine.answerClarifications({ slug, answers: body.answers })
      if (!body.continuePlan) {
        return c.json({ ok: true, clarifications: await answer(), continued: false })
      }
      // Before the answers are saved, so that a refused request changes nothing.
      const operation = operations.start({
        projectId,
        slug,
        action: 'plan',
        expectedActivity: body.expectedActivity,
        status: await engine.getTaskStatus(slug)
      })
      let clarifications: ClarificationsArtifact | undefined
      await runOperation({
        operation,
        run: async (onStarted) => {
          clarifications = await answer()
          return engine.runPlanBatch({ slug, skipClarify: true, onStarted })
        },
        onLateFailure: reportFailure(projectId, slug),
        limitMs: startLimitMs
      })
      return c.json({ ok: true, clarifications, continued: true })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.post('/api/tasks/:slug/preview', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(PreviewRequestSchema, await readJsonBody(c))
      const { engine } = getEngineForProject(body.projectId)
      const hasWorkflowOverride = body.workflow !== undefined || body.preset !== undefined
      let config: EffectiveSmartFlowsConfig
      let skipClarify = false
      if (hasWorkflowOverride) {
        const loaded = loadProjectConfig(engine.configRoot)
        const choice = resolveWorkflowChoice(loaded.raw, body)
        config = resolveWorkflow(loaded.raw, choice).config
      } else if (slug === '_new') {
        config = engine.getProjectConfig()
      } else {
        config = (await engine.requireTaskConfig(slug)).config
        if (body.action === 'plan') {
          const status = await engine.getTaskStatus(slug)
          skipClarify = isClarifyAnsweredForCurrentBrief(status.taskDir, status.manifest)
        }
      }
      const { action } = body
      const implementation =
        action === 'implement' || action === 'check'
          ? await loadImplementationPreview({
              engine,
              slug,
              action,
              config,
              options: {
                wave: body.wave,
                subtaskId: body.subtaskId,
                builder: body.builder,
                sandbox: body.sandbox,
                cleanup: body.cleanup
              }
            })
          : {}
      const detections = await engine.registry.detectAll()
      const preview = previewBatchCost({
        ...implementation,
        action,
        config,
        agents: body.agents,
        reviewsPerPlan: body.reviewsPerPlan,
        autoReview: body.autoReview,
        skipInitialSynthesis: body.skipInitialSynthesis,
        skipClarify,
        detections
      })
      const { graph, landedSubtaskIds, wave, subtaskId } = implementation
      if (action === 'implement' && graph && landedSubtaskIds) {
        preview.notes.push(
          ...(await collectPreviewNotes({
            engine, graph, landedSubtaskIds, wave, subtaskId, cleanup: body.cleanup
          }))
        )
      }
      const localConsent =
        action === 'implement' && config.implementation.enabled
          ? engine.getMissingLocalConsent(slug, body.sandbox)
          : null
      return c.json({ ok: true, preview: { ...preview, ...(localConsent ? { localConsent } : {}) } })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.post('/api/tasks/:slug/workflow/preview', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(WorkflowPreviewBodySchema, await readJsonBody(c))
      const { engine } = getEngineForProject(body.projectId, body.repoRoot)
      const preview = await engine.previewTaskWorkflow(slug, body.workflow)
      return c.json({ ok: true, preview })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  app.post('/api/tasks/:slug/actions/set-workflow', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = parseRequest(SetWorkflowBodySchema, await readJsonBody(c))
      const { engine, projectId } = getEngineForProject(body.projectId, body.repoRoot)
      const status = await engine.getTaskStatus(slug)
      const operation = operations.start({
        projectId,
        slug,
        action: 'set-workflow',
        expectedActivity: body.expectedActivity,
        status
      })
      try {
        await engine.setTaskWorkflow({
          slug,
          workflow: body.workflow,
          token: body.token
        })
      } finally {
        operation.end()
      }
      const updated = await engine.getTaskStatus(slug)
      return c.json({
        ok: true,
        ...operations.decorate({ projectId, slug }, updated)
      })
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  // ── Workbench & CLI-Delegated Actions ───────────────────────────────
  app.post('/api/tasks/:slug/actions/:action', async (c) => {
    const slug = c.req.param('slug')
    const action = c.req.param('action')
    const body = (await c.req.json().catch(() => ({}))) as Record<string, any>
    const wait = body.wait === true

    const execute = async (engine: SmartFlowsEngine, onStarted?: () => void): Promise<unknown> => {
      switch (action) {
        case 'plan':
          return engine.runPlanBatch({
            slug,
            agents: body.agents,
            reviewsPerPlan: body.reviewsPerPlan,
            includeWorkingTree: body.includeWorkingTree,
            skipClarify: body.skipClarify,
            notes: body.notes,
            onStarted
          })
        case 'propose':
          return engine.runPropose({
            slug,
            agents: body.agents,
            blind: body.blind,
            notes: body.notes,
            autoReview: body.autoReview,
            includeWorkingTree: body.includeWorkingTree,
            onStarted
          })
        case 'review':
          return engine.runReview({
            slug,
            target: body.target ?? 'master',
            rubric: body.rubric,
            agents: body.agents,
            notes: body.notes,
            includeWorkingTree: body.includeWorkingTree,
            onStarted
          })
        case 'master':
          return engine.runMaster({
            slug,
            agent: body.agent,
            notes: body.notes,
            approveIfClean: body.approveIfClean,
            force: body.force,
            onlyPassIds: body.onlyPassIds,
            skipInitialSynthesis: body.skipInitialSynthesis,
            includeWorkingTree: body.includeWorkingTree,
            fromEscalation: body.fromEscalation === true,
            onStarted
          })
        case 'approve':
          return engine.runApprove({
            slug,
            split: body.split,
            acknowledgeStaleBrief: body.acknowledgeStaleBrief
          })
        case 'split':
          return engine.runSplit({
            slug,
            agent: body.agent,
            includeWorkingTree: body.includeWorkingTree,
            onStarted
          })
        case 'archive-proposal':
          return engine.setProposalStatus(slug, body.proposalId, 'inactive')
        case 'restore-proposal':
          return engine.setProposalStatus(slug, body.proposalId, 'active')
        case 'resolve-conflict':
          return engine.resolveConflict({
            slug,
            strategy: body.strategy,
            onStarted
          })
        case 'complete':
          return engine.setTaskResolution({
            slug,
            status: 'COMPLETED',
            note: typeof body.note === 'string' ? body.note : undefined
          })
        case 'cancel':
          return engine.setTaskResolution({
            slug,
            status: 'CANCELLED',
            note: typeof body.note === 'string' ? body.note : undefined
          })
        case 'reopen':
          return engine.setTaskResolution({
            slug,
            status: 'OPEN'
          })
        default:
          throw new RequestError(`Unknown action '${action}'`, 400)
      }
    }

    const isLong =
      ['plan', 'propose', 'review', 'master', 'split'].includes(action) ||
      (action === 'resolve-conflict' && body.strategy === 'merge')

    try {
      const { engine, projectId } = getEngineForProject(body.projectId, body.repoRoot)
      const startOperation = async (name: string) =>
        operations.start({
          projectId,
          slug,
          action: name,
          expectedActivity:
            typeof body.expectedActivity === 'string' ? body.expectedActivity : undefined,
          status: await engine.getTaskStatus(slug)
        })

      if (action === 'approve' && body.split === true && !wait) {
        // One operation for both steps, so that a second request cannot queue a second split.
        const operation = await startOperation('split')
        const approval = await engine
          .runApprove({ slug, acknowledgeStaleBrief: body.acknowledgeStaleBrief })
          .catch((err) => {
            operation.end()
            throw err
          })
        void engine
          .runSplit({ slug })
          .finally(() => operation.end())
          .catch(reportFailure(projectId, slug))
        return c.json({ ok: true, result: approval, queued: true, slug, action })
      }
      if (!isLong) return c.json({ ok: true, result: await execute(engine) })

      const outcome = await runOperation({
        operation: await startOperation(action),
        run: (onStarted) => execute(engine, onStarted),
        onLateFailure: reportFailure(projectId, slug),
        wait,
        limitMs: startLimitMs
      })
      return c.json(
        'result' in outcome ? { ok: true, ...outcome } : { ok: true, ...outcome, slug, action }
      )
    } catch (err) {
      return errorResponse(c, err, 400)
    }
  })

  // ── Live Agent Runs & Per-Run Cancel (`-pgid`) ──────────────────────
  app.get('/api/runs', (c) => {
    const projectId = c.req.query('projectId')
    if (projectId) findProject(projectId)
    const runs = liveRuns.list({ projectId, slug: c.req.query('slug') })
    return c.json({ ok: true, runs })
  })

  app.post('/api/runs/:agentRunId/cancel', (c) => {
    const agentRunId = c.req.param('agentRunId')
    let cancelled = false
    for (const eng of engines.values()) {
      if (eng.cancelAgentRun(agentRunId)) {
        cancelled = true
      }
    }
    return c.json({ ok: true, cancelled })
  })

  // ── Cookie-Authenticated Native `EventSource` SSE ───────────────────
  app.get('/api/events', (c) => {
    return streamSSE(c, async (stream) => {
      const listener = (ev: SmartFlowsLiveEvent & { projectId: string }): void => {
        void stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev)
        })
      }
      let closed = shutdownAbort.signal.aborted
      let wakeSleep: (() => void) | undefined
      const cleanup = (): void => {
        if (closed) return
        closed = true
        sseSubscribers.delete(listener)
        watcher?.clientLeft()
        activeSseClosers.delete(forceClose)
        wakeSleep?.()
      }
      const forceClose = (): void => {
        cleanup()
        void stream.close().catch(() => {})
      }
      if (!closed) {
        sseSubscribers.add(listener)
        watcher?.clientJoined()
        activeSseClosers.add(forceClose)
        stream.onAbort(cleanup)
      }
      // Subscribed first, so that a page which reads on this frame misses nothing.
      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({ connectedAt: new Date().toISOString() })
      })

      while (!closed && !shutdownAbort.signal.aborted) {
        await new Promise<void>((res) => {
          const timer = setTimeout(res, 15_000)
          wakeSleep = () => {
            clearTimeout(timer)
            res()
          }
          if (closed || shutdownAbort.signal.aborted) {
            clearTimeout(timer)
            res()
          }
        })
        if (!closed && !shutdownAbort.signal.aborted) {
          await stream.writeSSE({ event: 'ping', data: '{}' })
        }
      }
    })
  })

  // ── Static Compiled React SPA (`dist/web`) ──────────────────────────
  const moduleDir = path.dirname(fileURLToPath(import.meta.url))
  const candidateWebDirs = [
    path.resolve(moduleDir, './web'),
    path.resolve(moduleDir, '../web'),
    path.resolve(moduleDir, '../../dist/web'),
    path.resolve(process.cwd(), 'dist/web')
  ]
  const staticDir =
    opts.staticWebDir ??
    candidateWebDirs.find(
      (d) => fs.existsSync(path.join(d, 'index.html')) && fs.existsSync(path.join(d, 'assets'))
    ) ??
    candidateWebDirs.find((d) => fs.existsSync(path.join(d, 'index.html')))

  const SPA_CSP =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"

  const MIME_BY_EXT: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.json': 'application/json; charset=utf-8',
    '.woff2': 'font/woff2',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.map': 'application/json; charset=utf-8',
    '.webmanifest': 'application/manifest+json; charset=utf-8',
    '.txt': 'text/plain; charset=utf-8'
  }

  if (staticDir) {
    const resolvedStaticDir = path.resolve(staticDir)
    const spaSecurityHeaders = {
      'Content-Security-Policy': SPA_CSP,
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer'
    }

    app.get('*', (c) => {
      const rawPath = new URL(c.req.url).pathname
      if (rawPath.startsWith('/api/')) {
        return c.json({ ok: false, error: 'Not found' }, 404)
      }

      let reqPath: string
      try {
        reqPath = decodeURIComponent(rawPath)
      } catch {
        return new Response('Bad Request', {
          status: 400,
          headers: { ...spaSecurityHeaders, 'Content-Type': 'text/plain; charset=utf-8' }
        })
      }

      // Guard against encoded or raw traversal segments before resolving
      if (reqPath.includes('\0') || reqPath.split('/').some((seg) => seg === '..')) {
        return new Response('Not found', {
          status: 404,
          headers: {
            ...spaSecurityHeaders,
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache'
          }
        })
      }

      const cleanRel = reqPath === '/' ? 'index.html' : reqPath.replace(/^\/+/, '')
      const candidate = path.resolve(resolvedStaticDir, cleanRel)
      const rel = path.relative(resolvedStaticDir, candidate)
      if (rel.startsWith('..') || path.isAbsolute(rel)) {
        return new Response('Not found', {
          status: 404,
          headers: {
            ...spaSecurityHeaders,
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache'
          }
        })
      }

      const existsAsFile = fs.existsSync(candidate) && fs.statSync(candidate).isFile()
      const isAssetPath = rel === 'assets' || rel.startsWith(`assets${path.sep}`)
      const hasExtension = path.extname(cleanRel) !== ''

      if (!existsAsFile && (isAssetPath || hasExtension)) {
        return new Response('Not found', {
          status: 404,
          headers: {
            ...spaSecurityHeaders,
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-cache'
          }
        })
      }

      const targetFile = existsAsFile ? candidate : path.join(resolvedStaticDir, 'index.html')
      const targetRel = path.relative(resolvedStaticDir, targetFile)
      const ext = path.extname(targetFile).toLowerCase()
      const mime = MIME_BY_EXT[ext] ?? 'application/octet-stream'

      const isResolvedAsset =
        existsAsFile && targetRel.startsWith(`assets${path.sep}`)
      const cacheControl = isResolvedAsset
        ? 'public, max-age=31536000, immutable'
        : 'no-cache'

      return new Response(fs.readFileSync(targetFile), {
        status: 200,
        headers: {
          ...spaSecurityHeaders,
          'Content-Type': mime,
          'Cache-Control': cacheControl
        }
      })
    })
  }

  return {
    app,
    bootstrapToken,
    allowedHosts,
    host,
    port,
    projectsRegistry,
    getEngineForProject,
    getGithubManager: () => githubManager,
    shutdown
  }
}

export interface RunningSmartFlowsServer {
  host: string
  port: number
  bootstrapToken: string
  bootstrapUrl: string
  getGithubManager: () => GithubPollerManager | null
  close(): Promise<void>
}

export async function startSmartFlowsServer(
  opts: CreateSmartFlowsAppOptions
): Promise<RunningSmartFlowsServer> {
  const created = createSmartFlowsApp(opts)

  return new Promise((resolve) => {
    const server = serve(
      {
        fetch: created.app.fetch,
        hostname: created.host,
        port: created.port
      },
      (info) => {
        const actualPort = info.port
        created.allowedHosts.add(`127.0.0.1:${actualPort}`)
        created.allowedHosts.add(`localhost:${actualPort}`)
        created.allowedHosts.add(`[::1]:${actualPort}`)
        if (created.host && created.host !== '0.0.0.0') {
          created.allowedHosts.add(`${created.host}:${actualPort}`)
        }
        // Use URL `#token=...` fragment so the token never travels in HTTP request lines or Referer headers!
        const bootstrapUrl = `http://${created.host}:${actualPort}/#token=${created.bootstrapToken}`
        resolve({
          host: created.host,
          port: actualPort,
          bootstrapToken: created.bootstrapToken,
          bootstrapUrl,
          getGithubManager: created.getGithubManager,
          close: async () => {
            await created.shutdown()
            await new Promise<void>((resClose) => {
              let settled = false
              const finish = (): void => {
                if (settled) return
                settled = true
                resClose()
              }
              const fallbackTimer = setTimeout(finish, 300)
              fallbackTimer.unref?.()
              server.close(() => {
                clearTimeout(fallbackTimer)
                finish()
              })
              ;(server as any).closeIdleConnections?.()
              ;(server as any).closeAllConnections?.()
            })
          }
        })
      }
    )
  })
}
