import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { serve } from '@hono/node-server'
import type { CliAgentRegistry, CliEvent } from '@iserter/cli-agents'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import { ZodError } from 'zod'
import {
  ConfigValidationError,
  loadProjectConfig,
  previewBatchCost,
  saveProjectConfig
} from '../engine/configLoader'
import type { GitExecSync } from '../engine/gitPolicy'
import type { HeadlessProbeResult } from '../engine/headless'
import { reapStaleInFlightRuns } from '../engine/locks'
import { pruneOrphanedSnapshots } from '../engine/snapshots'
import {
  indexPath as getWorktreeIndexPath,
  validateIndex,
  type GitAsyncRunner
} from '../engine/taskWorktrees'
import { computeRepoId, getSmartFlowsHomeDir, readJsonIfExists } from '../engine/utils'
import {
  CasConflictError,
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
  ContextArtifactSchema,
  DecisionsArtifactSchema,
  LedgerArtifactSchema,
  MasterReviewArtifactSchema,
  NotesArtifactSchema,
  SuggestionReviewArtifactSchema,
  TaskGraphArtifactSchema
} from '../schemas/artifacts'
import type { PresetName } from '../schemas/config'
import { BUILTIN_PRESETS, resolveEffectiveConfig } from '../schemas/presets'
import { registerGithubRoutes } from './githubRoutes'
import {
  collectPreviewNotes,
  loadImplementationPreview,
  registerImplementationRoutes,
  toIssues
} from './implementationRoutes'
import { ProjectsRegistry } from './projectsRegistry'
import {
  buildAllowedHostSet,
  constantTimeEquals,
  createApiAuthMiddleware,
  createHostAndOriginGuard,
  ensureServerBootstrapToken,
  isRequestAuthenticated,
  issueSessionCookie
} from './security'

/** Bounds the wait for sandboxes. What is left after it, the next start removes. */
const ENGINE_SHUTDOWN_TIMEOUT_MS = 10_000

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
  recentEvents: CliEvent[]
}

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
  sandbox?: Pick<SmartFlowsEngineOptions, 'sandboxRegistry' | 'credentialBridge'>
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
  const liveRuns = new Map<string, LiveAgentRunSummary>()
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

  const broadcast = (projectId: string, ev: SmartFlowsLiveEvent): void => {
    if (ev.type === 'agent-run-started') {
      liveRuns.set(ev.agentRunId, {
        agentRunId: ev.agentRunId,
        projectId,
        taskSlug: ev.taskSlug,
        command: ev.command,
        agentId: ev.agentId,
        provider: ev.provider,
        model: ev.model,
        startedAt: ev.startedAt,
        status: 'running',
        recentEvents: []
      })
    } else if (ev.type === 'agent-cli-event') {
      const rec = liveRuns.get(ev.agentRunId)
      if (rec) {
        rec.recentEvents.push(ev.event)
        if (rec.recentEvents.length > 250) {
          rec.recentEvents.splice(0, rec.recentEvents.length - 250)
        }
      }
    } else if (ev.type === 'agent-run-finished') {
      const rec = liveRuns.get(ev.agentRunId)
      if (rec) {
        rec.status = ev.ok ? 'completed' : 'failed'
        rec.finishedAt = new Date().toISOString()
        rec.durationMs = ev.durationMs
        rec.tokensIn = ev.tokensIn
        rec.tokensOut = ev.tokensOut
        rec.errorMessage = ev.errorMessage
      }
    }

    const enriched = { ...ev, projectId }
    for (const listener of broadcastListeners) {
      try {
        listener(enriched)
      } catch {
        /* ignore listener failure */
      }
    }
    for (const sub of sseSubscribers) {
      try {
        sub(enriched)
      } catch {
        /* ignore subscriber failure */
      }
    }
  }

  const getEngineForProject = (projectId?: string, repoRootOverride?: string): {
    projectId: string
    engine: SmartFlowsEngine
  } => {
    let entry = repoRootOverride
      ? projectsRegistry.register(repoRootOverride)
      : projectId
        ? projectsRegistry.get(projectId)
        : defaultProject
    if (!entry) {
      entry = projectsRegistry.list()[0] ?? defaultProject
    }

    let engine = engines.get(entry.id)
    if (!engine) {
      engine = new SmartFlowsEngine({
        repoRoot: entry.path,
        homeDir,
        registry: opts.registry,
        lockDir: opts.lockDir ?? path.join(homeDir, 'locks'),
        workRootDir: opts.workRootDir ?? path.join(homeDir, 'work'),
        onEvent: (ev) => broadcast(entry!.id, ev),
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
      gitSync: opts.gitSync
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
    const { engine } = getEngineForProject(proj.id)
    for (const slug of engine.listTaskSlugs()) {
      void reapStaleInFlightRuns(engine.getTaskDir(slug)).catch(() => {})
    }
  }

  // One after another, because the projects share their ownership records in the home directory
  const reapSandboxes = async (): Promise<void> => {
    for (const eng of [...startedEngines]) {
      if (shutdownAbort.signal.aborted) return
      try {
        if (!eng.getConfig().implementation.enabled) continue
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
    clock: opts.clock,
    ghAuthProbe: opts.ghAuthProbe,
    headlessProbe: opts.headlessProbe,
    gitAsync: opts.gitAsync
  })

  registerImplementationRoutes(app, {
    getEngineForProject,
    broadcast,
    isShuttingDown: () => shutdownAbort.signal.aborted
  })

  // ── Public Health & Session Bootstrap ───────────────────────────────
  app.get('/api/health', (c) => {
    return c.json({ ok: true, service: 'smartflows', version: '0.1.0' })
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
      const body = (await c.req.json()) as { path: string; name?: string }
      const entry = projectsRegistry.register(body.path, body.name)
      const mgr = ensureGithubManager()
      if (mgr) {
        await mgr.reconcileProject(entry.id)
      }
      return c.json({ ok: true, project: entry })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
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
      invalidateAlertsCache(id)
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
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 500)
    }
  })

  app.get('/api/config', (c) => {
    try {
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      const loaded = loadProjectConfig(engine.repoRoot)
      return c.json({
        ok: true,
        projectId,
        configPath: loaded.configPath,
        existsOnDisk: loaded.existsOnDisk,
        raw: loaded.raw,
        effective: loaded.effective
      })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  app.put('/api/config', async (c) => {
    try {
      const projectId = c.req.query('projectId')
      const { engine, projectId: resolvedProjectId } = getEngineForProject(projectId)
      const body = (await c.req.json()) as { config: unknown }
      const saved = saveProjectConfig(engine.repoRoot, body.config ?? body)
      const reloaded = loadProjectConfig(engine.repoRoot)
      invalidateAlertsCache(resolvedProjectId)
      const mgr = ensureGithubManager()
      if (mgr) {
        await mgr.reconcileProject(resolvedProjectId)
      }
      return c.json({
        ok: true,
        configPath: saved.configPath,
        raw: reloaded.raw,
        effective: saved.effective
      })
    } catch (thrown: any) {
      const err = thrown instanceof ZodError ? new ConfigValidationError(toIssues(thrown)) : thrown
      if (err instanceof ConfigValidationError) {
        return c.json(
          {
            ok: false,
            error: err.message,
            issues: err.issues
          },
          400
        )
      }
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  // ── Tasks List, Creation & Full Workbench Payload ───────────────────
  app.get('/api/tasks', async (c) => {
    try {
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      const slugs = engine.listTaskSlugs()
      const tasks = await Promise.all(
        slugs.map(async (slug) => {
          const { manifest, state, origin } = await engine.getTaskStatus(slug)
          return { slug, manifest, state, ...(origin ? { origin } : {}) }
        })
      )
      return c.json({ ok: true, projectId, tasks })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 500)
    }
  })

  app.post('/api/tasks', async (c) => {
    try {
      const body = (await c.req.json()) as {
        projectId?: string
        slug: string
        preset?: PresetName
        briefContent?: string
      }
      const { engine } = getEngineForProject(body.projectId)
      const created = await engine.createTask({
        slug: body.slug,
        preset: body.preset,
        briefContent: body.briefContent
      })
      const { state } = await engine.getTaskStatus(created.slug)
      return c.json({ ok: true, slug: created.slug, manifest: created.manifest, state })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  app.get('/api/tasks/:slug', async (c) => {
    try {
      const slug = c.req.param('slug')
      const { engine, projectId } = getEngineForProject(c.req.query('projectId'))
      const { manifest, state, taskDir, config, origin } = await engine.getTaskStatus(slug)

      const readTextOpt = (rel?: string): string | null => {
        if (!rel) return null
        const abs = path.join(taskDir, rel)
        return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null
      }

      const briefMarkdown = readTextOpt(manifest.brief.path) ?? ''
      const masterPlanMarkdown = readTextOpt('02-master-plan.md')
      const decisionSummaryMarkdown = readTextOpt('02-decision-summary.md')
      const ledgerMarkdown = readTextOpt('02-ledger.md')

      const suggestions = manifest.suggestions.map((s) => ({
        ...s,
        markdown: readTextOpt(s.path) ?? ''
      }))

      const suggestionReviews = manifest.suggestionReviews.map((sr) => ({
        ...sr,
        markdown: readTextOpt(sr.markdownPath) ?? '',
        data: readJsonIfExists(path.join(taskDir, sr.jsonPath), SuggestionReviewArtifactSchema)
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

      const ledger = readJsonIfExists(path.join(taskDir, 'data', '02-ledger.json'), LedgerArtifactSchema)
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
      const splitTasks = (manifest.taskGraph?.renderedTaskPaths ?? []).map((rel) => ({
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
        state,
        ...(origin ? { origin } : {}),
        documents: {
          briefMarkdown,
          masterPlanMarkdown,
          decisionSummaryMarkdown,
          ledgerMarkdown,
          conflictCandidateMarkdown,
          suggestions,
          suggestionReviews,
          masterReviews,
          masterHistory,
          splitTasks
        },
        records: {
          ledger,
          decisions,
          notes,
          clarifications,
          context,
          taskGraph
        }
      })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 404)
    }
  })

  // ── Direct Brief, Master Plan, Notes & Clarifications Mutations ─────
  app.put('/api/tasks/:slug/brief', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = (await c.req.json()) as {
        projectId?: string
        content: string
        expectedSha256?: string
      }
      const { engine } = getEngineForProject(body.projectId)
      const res = await engine.updateBrief(slug, body.content, {
        expectedSha256: body.expectedSha256
      })
      return c.json({ ok: true, ...res })
    } catch (err: any) {
      if (err instanceof CasConflictError) {
        return c.json(
          {
            ok: false,
            code: err.code,
            error: err.message,
            currentSha256: err.currentSha256
          },
          409
        )
      }
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  app.put('/api/tasks/:slug/master-plan', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = (await c.req.json()) as {
        projectId?: string
        content: string
        expectedSha256?: string
      }
      const { engine } = getEngineForProject(body.projectId)
      const res = await engine.saveHumanMasterPlanEdit({
        slug,
        content: body.content,
        expectedSha256: body.expectedSha256
      })
      return c.json({ ok: true, ...res })
    } catch (err: any) {
      if (err instanceof CasConflictError) {
        return c.json(
          {
            ok: false,
            code: err.code,
            error: err.message,
            currentSha256: err.currentSha256
          },
          409
        )
      }
      return c.json({ ok: false, error: err?.message ?? String(err) }, 409)
    }
  })

  app.post('/api/tasks/:slug/notes', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = (await c.req.json()) as {
        projectId?: string
        text: string
        scope?: 'global' | 'scoped'
      }
      const { engine } = getEngineForProject(body.projectId)
      const note = await engine.addHumanNote({
        slug,
        text: body.text,
        scope: body.scope
      })
      return c.json({ ok: true, note })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  app.post('/api/tasks/:slug/clarify', async (c) => {
    try {
      const slug = c.req.param('slug')
      const body = (await c.req.json()) as {
        projectId?: string
        answers: Record<string, string>
        continuePlan?: boolean
      }
      const { engine, projectId: resolvedProjectId } = getEngineForProject(body.projectId)
      const clarifications = await engine.answerClarifications({
        slug,
        answers: body.answers
      })
      if (body.continuePlan) {
        void engine.runPlanBatch({ slug, skipClarify: true }).catch((err) => {
          console.error(`Background plan continuation failed for '${slug}':`, err)
          broadcast(resolvedProjectId, {
            type: 'task-updated',
            taskSlug: slug,
            badge: 'ERROR',
            reason: err?.message ?? String(err)
          })
        })
      }
      return c.json({ ok: true, clarifications, continued: Boolean(body.continuePlan) })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  app.post('/api/tasks/:slug/preview', async (c) => {
    try {
      const body = (await c.req.json()) as {
        projectId?: string
        action: 'plan' | 'suggest' | 'review' | 'master' | 'split' | 'implement' | 'check'
        agents?: string[]
        reviewsPerPlan?: number | 'all-peers'
        autoReview?: boolean
        preset?: PresetName
        skipInitialSynthesis?: boolean
      }
      const { engine } = getEngineForProject(body.projectId)
      const config = body.preset
        ? resolveEffectiveConfig({ ...loadProjectConfig(engine.repoRoot).raw, preset: body.preset })
        : engine.getConfig()
      const { action } = body
      const implementation =
        action === 'implement' || action === 'check'
          ? await loadImplementationPreview({
              engine,
              slug: c.req.param('slug'),
              action,
              config,
              body
            })
          : {}
      const preview = previewBatchCost({
        ...implementation,
        action,
        config,
        agents: body.agents,
        reviewsPerPlan: body.reviewsPerPlan,
        autoReview: body.autoReview,
        skipInitialSynthesis: body.skipInitialSynthesis
      })
      const { graph, landedTaskIds, wave, taskId } = implementation
      if (action === 'implement' && graph && landedTaskIds) {
        preview.notes.push(
          ...(await collectPreviewNotes({ engine, graph, landedTaskIds, wave, taskId }))
        )
      }
      return c.json({ ok: true, preview })
    } catch (err: any) {
      return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
    }
  })

  // ── Workbench & CLI-Delegated Actions ───────────────────────────────
  app.post('/api/tasks/:slug/actions/:action', async (c) => {
    const slug = c.req.param('slug')
    const action = c.req.param('action')
    const body = (await c.req.json().catch(() => ({}))) as Record<string, any>
    const { engine, projectId: resolvedProjectId } = getEngineForProject(
      body.projectId,
      body.repoRoot
    )
    const wait = body.wait === true

    const executeAction = async (): Promise<unknown> => {
      switch (action) {
        case 'plan':
          return engine.runPlanBatch({
            slug,
            agents: body.agents,
            reviewsPerPlan: body.reviewsPerPlan,
            includeWorkingTree: body.includeWorkingTree,
            skipClarify: body.skipClarify,
            notes: body.notes
          })
        case 'suggest':
          return engine.runSuggest({
            slug,
            agents: body.agents,
            blind: body.blind,
            notes: body.notes,
            autoReview: body.autoReview,
            includeWorkingTree: body.includeWorkingTree
          })
        case 'review':
          return engine.runReview({
            slug,
            target: body.target ?? 'master',
            rubric: body.rubric,
            agents: body.agents,
            notes: body.notes,
            includeWorkingTree: body.includeWorkingTree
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
            fromEscalation: body.fromEscalation === true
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
            includeWorkingTree: body.includeWorkingTree
          })
        case 'archive-suggestion':
          return engine.setSuggestionStatus(slug, body.suggestionId, 'inactive')
        case 'restore-suggestion':
          return engine.setSuggestionStatus(slug, body.suggestionId, 'active')
        case 'resolve-conflict':
          return engine.resolveConflict({
            slug,
            strategy: body.strategy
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
          throw new Error(`Unknown action '${action}'`)
      }
    }

    // Synchronous fast actions or CLI-delegated `wait: true` calls wait for completion
    const fastActions = new Set([
      'approve',
      'archive-suggestion',
      'restore-suggestion',
      'complete',
      'cancel',
      'reopen'
    ])
    if (wait || fastActions.has(action) || (action === 'resolve-conflict' && body.strategy !== 'merge')) {
      try {
        const result = await executeAction()
        return c.json({ ok: true, result })
      } catch (err: any) {
        return c.json({ ok: false, error: err?.message ?? String(err) }, 400)
      }
    }

    // Long multi-agent Web UI calls run asynchronously and stream live via `/api/events`
    void executeAction().catch((err) => {
      broadcast(resolvedProjectId, {
        type: 'task-updated',
        taskSlug: slug,
        badge: 'ERROR',
        reason: err?.message ?? String(err)
      })
    })
    return c.json({ ok: true, queued: true, slug, action })
  })

  // ── Live Agent Runs & Per-Run Cancel (`-pgid`) ──────────────────────
  app.get('/api/runs', (c) => {
    const projectId = c.req.query('projectId')
    const slug = c.req.query('slug')
    const runs = [...liveRuns.values()]
      .filter((r) => (!projectId || r.projectId === projectId) && (!slug || r.taskSlug === slug))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt))
      .slice(0, 100)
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
      await stream.writeSSE({
        event: 'connected',
        data: JSON.stringify({ connectedAt: new Date().toISOString() })
      })

      const listener = (ev: SmartFlowsLiveEvent & { projectId: string }): void => {
        void stream.writeSSE({
          event: ev.type,
          data: JSON.stringify(ev)
        })
      }
      sseSubscribers.add(listener)

      let closed = shutdownAbort.signal.aborted
      let wakeSleep: (() => void) | undefined
      const cleanup = (): void => {
        if (closed) return
        closed = true
        sseSubscribers.delete(listener)
        activeSseClosers.delete(forceClose)
        wakeSleep?.()
      }
      const forceClose = (): void => {
        cleanup()
        void stream.close().catch(() => {})
      }
      activeSseClosers.add(forceClose)
      stream.onAbort(() => {
        cleanup()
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
