import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CliAgentRegistry } from '@iserter/cli-agents'
import type { Hono } from 'hono'
import { collectAlertsForProject } from '../engine/configLoader'
import type { HeadlessProbeResult } from '../engine/headless'
import { removeTaskWorktree, type GitAsyncRunner } from '../engine/taskWorktrees'
import { computeRepoId } from '../engine/utils'
import type { SmartFlowsEngine, SmartFlowsLiveEvent } from '../engine/workflows'
import { gitForWorktreeRemoval, type GithubPollerManager } from '../github/manager'
import { TriggerRequestSchema, type GhAuthStatus } from '../github/types'
import {
  alertSeverityRank,
  type AlertsResponseWire,
  type DoctorAlert
} from '../schemas/wireTypes'
import { errorResponse } from './errors'
import type { ProjectsRegistry } from './projectsRegistry'

const ALERTS_CACHE_TTL_MS = 5 * 60_000

export interface GithubRoutesDeps {
  homeDir: string
  hostname?: string
  registry?: CliAgentRegistry
  projectsRegistry: ProjectsRegistry
  getEngineForProject: (projectId?: string, repoRootOverride?: string) => {
    projectId: string
    engine: SmartFlowsEngine
  }
  getGithubManager: () => GithubPollerManager | null
  broadcast: (projectId: string, event: SmartFlowsLiveEvent) => void
  clock?: () => number
  ghAuthProbe?: () => Promise<GhAuthStatus>
  headlessProbe?: () => Promise<HeadlessProbeResult>
  gitAsync?: GitAsyncRunner
}

function canonicalPath(p: string): string {
  const resolved = path.resolve(p)
  try {
    return fs.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function registerGithubRoutes(
  app: Hono,
  deps: GithubRoutesDeps
): { invalidateAlertsCache: (projectId?: string) => void } {
  const clock = deps.clock ?? (() => Date.now())
  const hostname = deps.hostname ?? os.hostname()

  const alertsCache = new Map<
    string,
    { alerts: DoctorAlert[]; generatedAtMs: number; generatedAtIso: string }
  >()

  const invalidateAlertsCache = (projectId?: string): void => {
    if (projectId) alertsCache.delete(projectId)
    else alertsCache.clear()
  }

  // ── GET /api/alerts?projectId=[&refresh=1] ──────────────────────────
  app.get('/api/alerts', async (c) => {
    try {
      const { engine, projectId } = deps.getEngineForProject(c.req.query('projectId'))
      const refresh = c.req.query('refresh') === '1'
      const nowMs = clock()

      const cachedEntry = alertsCache.get(projectId)
      let baseAlerts: DoctorAlert[]
      let generatedAt: string
      let cached = false

      if (!refresh && cachedEntry && nowMs - cachedEntry.generatedAtMs < ALERTS_CACHE_TTL_MS) {
        baseAlerts = cachedEntry.alerts
        generatedAt = cachedEntry.generatedAtIso
        cached = true
      } else {
        baseAlerts = await collectAlertsForProject({
          repoRoot: engine.configRoot,
          registry: deps.registry ?? engine.registry,
          homeDir: deps.homeDir,
          forceDetect: false,
          hostname,
          now: nowMs,
          ghAuthProbe: deps.ghAuthProbe,
          headlessProbe: deps.headlessProbe
        })
        generatedAt = new Date(nowMs).toISOString()
        alertsCache.set(projectId, {
          alerts: baseAlerts,
          generatedAtMs: nowMs,
          generatedAtIso: generatedAt
        })
      }

      // Always merge live, uncached automation alerts
      const liveAutomationAlerts = deps.getGithubManager()?.getAutomationAlerts(projectId) ?? []
      const mergedMap = new Map<string, DoctorAlert>()
      for (const a of baseAlerts) mergedMap.set(a.id, a)
      for (const a of liveAutomationAlerts) mergedMap.set(a.id, a)

      const alerts = [...mergedMap.values()].sort((a, b) => {
        const diff = alertSeverityRank(a.severity) - alertSeverityRank(b.severity)
        return diff !== 0 ? diff : a.id.localeCompare(b.id)
      })

      const payload: AlertsResponseWire & { ok: true } = {
        ok: true,
        alerts,
        generatedAt,
        cached
      }
      return c.json(payload)
    } catch (err) {
      return errorResponse(c, err, 500)
    }
  })

  // ── GET /api/github/status?projectId= ───────────────────────────────
  app.get('/api/github/status', (c) => {
    const { projectId } = deps.getEngineForProject(c.req.query('projectId'))
    const mgr = deps.getGithubManager()
    if (!mgr) {
      return c.json({
        projectId,
        state: 'disabled',
        hostname,
        queuedCount: 0
      })
    }
    return c.json(mgr.getStatus(projectId))
  })

  // ── POST /api/github/trigger ────────────────────────────────────────
  app.post('/api/github/trigger', async (c) => {
    const rawBody = await c.req.json().catch(() => null)
    const parsed = TriggerRequestSchema.safeParse(rawBody)
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: 'Invalid trigger request payload.',
          issues: parsed.error.issues.map((i) => ({
            path: i.path.join('.'),
            message: i.message
          }))
        },
        400
      )
    }

    const req = parsed.data
    const projects = deps.projectsRegistry.list()
    let targetProject = req.projectId
      ? projects.find((p) => p.id === req.projectId)
      : undefined

    if (!targetProject && req.repoRoot) {
      const targetCanon = canonicalPath(req.repoRoot)
      targetProject = projects.find((p) => canonicalPath(p.path) === targetCanon)
    }

    if (!targetProject && !req.projectId && !req.repoRoot) {
      targetProject = projects[0]
    }

    if (!targetProject) {
      return c.json({ rejected: 'disabled' as const }, 404)
    }

    const mgr = deps.getGithubManager()
    if (!mgr) {
      return c.json({ rejected: 'disabled' as const }, 403)
    }

    const result = await mgr.submitTrigger(targetProject.id, req)
    return c.json(result.body, result.httpStatus)
  })

  // ── POST /api/github/tasks/:slug/sync?projectId= ────────────────────
  app.post('/api/github/tasks/:slug/sync', async (c) => {
    const slug = c.req.param('slug')
    const { projectId } = deps.getEngineForProject(c.req.query('projectId'))
    const mgr = deps.getGithubManager()
    if (!mgr) {
      return c.json({ ok: false, error: 'GitHub automation is disabled.' }, 400)
    }
    const result = await mgr.retrySync(projectId, slug)
    return c.json({ ok: true, queued: true, result }, 202)
  })

  // ── DELETE /api/github/tasks/:slug?projectId= ───────────────────────
  app.delete('/api/github/tasks/:slug', async (c) => {
    const slug = c.req.param('slug')
    const { projectId, engine } = deps.getEngineForProject(c.req.query('projectId'))
    const mgr = deps.getGithubManager()

    const res = mgr
      ? await mgr.removeTask(projectId, slug)
      : await removeTaskWorktree({
          primaryRepoRoot: engine.repoRoot,
          homeDir: deps.homeDir,
          parentRepoId: computeRepoId(engine.repoRoot),
          slug,
          gitExec: await gitForWorktreeRemoval({
            engine,
            homeDir: deps.homeDir,
            slug,
            gitAsync: deps.gitAsync
          })
        })

    if (!res.ok) {
      const status = res.reason === 'dirty' ? 409 : 400
      return c.json({ ok: false, reason: res.reason, error: res.detail }, status)
    }

    if (res.removed) deps.broadcast(projectId, { type: 'project-updated' })
    return c.json({ ok: true, removed: res.removed })
  })

  return { invalidateAlertsCache }
}
