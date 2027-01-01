import fs from 'node:fs'
import path from 'node:path'
import { buildId } from '../buildInfo'
import type { EvaluatedTaskState } from '../engine/state'
import { getSmartFlowsHomeDir } from '../engine/utils'
import { WorkflowChangeRefusedError } from '../engine/workflowChange'
import type { EffectiveSmartFlowsConfig } from '../schemas/config'
import { UnknownWorkflowError } from '../schemas/presets'
import type {
  TaskActivityWire,
  WorkflowChangePreviewWire
} from '../schemas/wireTypes'
import type { WorkflowChoice } from '../schemas/workflowLayers'

export function readLocalServerToken(homeDir = getSmartFlowsHomeDir()): string | null {
  const tokenPath = path.join(homeDir, 'server.token')
  if (!fs.existsSync(tokenPath)) return null
  try {
    return fs.readFileSync(tokenPath, 'utf-8').trim() || null
  } catch {
    return null
  }
}

export const OUTDATED_SERVER_MESSAGE =
  'The running server is from another build. Restart it, or use `--direct`.'

/** `outdated`: its build ID differs from this one, or it reports none. */
export type ServerProbe = 'offline' | 'current' | 'outdated'

export async function probeLocalServer(config: EffectiveSmartFlowsConfig): Promise<ServerProbe> {
  const url = `http://${config.server.host}:${config.server.port}/api/health`
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 500)
    const res = await fetch(url, { signal: ac.signal }).finally(() => clearTimeout(timer))
    if (!res.ok) return 'offline'
    const body = (await res.json()) as { ok?: boolean; service?: string; buildId?: unknown }
    if (body?.ok !== true || body.service !== 'smartflows') return 'offline'
    return body.buildId === buildId ? 'current' : 'outdated'
  } catch {
    return 'offline'
  }
}

export type PostToServerResult<T = unknown> =
  | { kind: 'ok'; status: number; json: T }
  | { kind: 'http-error'; status: number; json: unknown }
  | { kind: 'offline'; error: string; code?: string }
  | { kind: 'no-token' }

/**
 * Reusable authenticated JSON POST helper for CLI commands (`trigger`, `delegateActionToServer`).
 * URL resolution precedence: `serverUrl` > `process.env.SMARTFLOWS_SERVER_URL` > config/default `http://127.0.0.1:4317`.
 * Never logs the bearer token.
 */
export async function postToServer<T = any>(params: {
  path: string
  body: unknown
  repoRoot?: string
  serverUrl?: string
  config?: Pick<EffectiveSmartFlowsConfig, 'server'>
  timeoutMs?: number
  homeDir?: string
}): Promise<PostToServerResult<T>> {
  const token = readLocalServerToken(params.homeDir)
  if (!token) {
    return { kind: 'no-token' }
  }

  const rawBase =
    params.serverUrl?.trim() ||
    process.env.SMARTFLOWS_SERVER_URL?.trim() ||
    (params.config
      ? `http://${params.config.server.host}:${params.config.server.port}`
      : 'http://127.0.0.1:4317')

  const baseUrl = rawBase.replace(/\/+$/, '')
  const reqPath = params.path.startsWith('/') ? params.path : `/${params.path}`
  const url = `${baseUrl}${reqPath}`

  const ac = new AbortController()
  const timer =
    params.timeoutMs !== undefined && params.timeoutMs > 0
      ? setTimeout(() => ac.abort(), params.timeoutMs)
      : null

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        'X-SmartFlows-Token': token
      },
      body: JSON.stringify(params.body),
      signal: ac.signal
    })
    const json = await res.json().catch(() => null)
    if (res.ok) {
      return { kind: 'ok', status: res.status, json: json as T }
    }
    return { kind: 'http-error', status: res.status, json }
  } catch (err: any) {
    const msg = err?.cause?.code
      ? `${err.cause.code}: ${err.message}`
      : err?.message ?? String(err)
    // An abort has a numeric legacy `code`, which is not a connection error code.
    const code: unknown = err?.cause?.code ?? err?.code
    return { kind: 'offline', error: msg, ...(typeof code === 'string' ? { code } : {}) }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/**
 * Delegates a CLI task action to the running `smartflows serve` process so a
 * single process owns `RunQueue`, `$CODEX_HOME`, and live SSE streams (§6.2 item 1).
 */
export async function delegateActionToServer<T = any>(params: {
  config: EffectiveSmartFlowsConfig
  repoRoot: string
  slug: string
  action: string
  payload: Record<string, unknown>
  homeDir?: string
}): Promise<{ delegated: true; data: T } | { delegated: false }> {
  const token = readLocalServerToken(params.homeDir)
  if (!token) return { delegated: false }
  const probe = await probeLocalServer(params.config)
  if (probe === 'offline') return { delegated: false }
  const outdated = probe === 'outdated'
  if (outdated) {
    // The caller then writes the stop request itself, which the runner reads.
    if (params.action === 'stop-implementation') return { delegated: false }
    // Only the server process can abort its own agents, so `cancel` still goes there.
    if (params.action !== 'cancel') throw new Error(OUTDATED_SERVER_MESSAGE)
    console.error('⚠ The running server is from another build. Sending the cancel request to it anyway.')
  }
  const failed = (reason: string): Error =>
    new Error(
      outdated
        ? `${reason}. The running server is from another build. Restart it, then try again.`
        : reason
    )

  const serverUrl = `http://${params.config.server.host}:${params.config.server.port}`

  // Ensure repoRoot is registered on the server
  await postToServer({
    path: '/api/projects',
    body: { path: params.repoRoot },
    serverUrl,
    homeDir: params.homeDir
  }).catch(() => {})

  const res = await postToServer<{ ok?: boolean; error?: string; result?: T }>({
    path: `/api/tasks/${encodeURIComponent(params.slug)}/actions/${encodeURIComponent(params.action)}`,
    body: {
      ...params.payload,
      repoRoot: params.repoRoot,
      wait: true
    },
    serverUrl,
    homeDir: params.homeDir
  })

  if (res.kind === 'no-token' || res.kind === 'offline') {
    if (outdated) throw failed('The cancel request did not reach the server')
    return { delegated: false }
  }
  if (res.kind === 'http-error') {
    const errBody = res.json as { error?: string } | null
    throw failed(errBody?.error ?? `Server returned HTTP ${res.status}`)
  }
  if (!res.json || res.json.ok === false) {
    throw failed(res.json?.error ?? `Server returned HTTP ${res.status}`)
  }

  return { delegated: true, data: res.json.result as T }
}

/** A workflow change was sent, but no answer says whether the server applied it. */
export class ServerOutcomeUnknownError extends Error {
  constructor(reason: string) {
    super(reason)
    this.name = 'ServerOutcomeUnknownError'
  }
}

interface WorkflowServerErrorBody {
  ok?: boolean
  error?: string
  code?: string
  validNames?: string[]
}

function throwWorkflowServerError(
  status: number,
  body: WorkflowServerErrorBody | null,
  workflow: WorkflowChoice
): never {
  if (status === 400 && body?.code === 'UNKNOWN_WORKFLOW' && Array.isArray(body.validNames)) {
    throw new UnknownWorkflowError(workflow ?? '', body.validNames)
  }
  if (status === 409) {
    const code =
      body?.code === 'WORKFLOW_CHANGE_STALE_TOKEN'
        ? 'WORKFLOW_CHANGE_STALE_TOKEN'
        : 'WORKFLOW_CHANGE_REFUSED'
    throw new WorkflowChangeRefusedError(
      code,
      body?.error ?? `Workflow change refused (HTTP ${status})`
    )
  }
  throw new Error(body?.error ?? `Server returned HTTP ${status}`)
}

async function registerRepoOnServer(
  repoRoot: string,
  serverUrl: string,
  homeDir?: string
): Promise<string | undefined> {
  const res = await postToServer<{ ok?: boolean; project?: { id?: string } }>({
    path: '/api/projects',
    body: { path: repoRoot },
    serverUrl,
    homeDir
  }).catch(() => null)
  return res && res.kind === 'ok' && typeof res.json?.project?.id === 'string'
    ? res.json.project.id
    : undefined
}

export async function delegateWorkflowPreviewToServer(params: {
  config: EffectiveSmartFlowsConfig
  repoRoot: string
  slug: string
  workflow: WorkflowChoice
  homeDir?: string
}): Promise<{ delegated: true; preview: WorkflowChangePreviewWire } | { delegated: false }> {
  const token = readLocalServerToken(params.homeDir)
  if (!token) return { delegated: false }
  const probe = await probeLocalServer(params.config)
  if (probe === 'offline') return { delegated: false }
  if (probe === 'outdated') throw new Error(OUTDATED_SERVER_MESSAGE)

  const serverUrl = `http://${params.config.server.host}:${params.config.server.port}`
  const projectId = await registerRepoOnServer(params.repoRoot, serverUrl, params.homeDir)

  const res = await postToServer<
    { ok?: boolean; preview?: WorkflowChangePreviewWire } & WorkflowServerErrorBody
  >({
    path: `/api/tasks/${encodeURIComponent(params.slug)}/workflow/preview`,
    body: {
      repoRoot: params.repoRoot,
      ...(projectId ? { projectId } : {}),
      workflow: params.workflow
    },
    serverUrl,
    homeDir: params.homeDir
  })

  if (res.kind === 'no-token' || res.kind === 'offline') {
    return { delegated: false }
  }
  if (res.kind === 'http-error') {
    throwWorkflowServerError(res.status, res.json as WorkflowServerErrorBody | null, params.workflow)
  }
  if (!res.json || res.json.ok === false || !res.json.preview) {
    throwWorkflowServerError(res.status, res.json as WorkflowServerErrorBody | null, params.workflow)
  }
  return { delegated: true, preview: res.json.preview }
}

export async function delegateSetWorkflowToServer(params: {
  config: EffectiveSmartFlowsConfig
  repoRoot: string
  slug: string
  workflow: WorkflowChoice
  token: string
  expectedActivity?: string
  homeDir?: string
}): Promise<
  | { delegated: true; state: EvaluatedTaskState; activity?: TaskActivityWire }
  | { delegated: false }
> {
  const token = readLocalServerToken(params.homeDir)
  if (!token) return { delegated: false }
  const probe = await probeLocalServer(params.config)
  if (probe === 'offline') return { delegated: false }
  if (probe === 'outdated') throw new Error(OUTDATED_SERVER_MESSAGE)

  const serverUrl = `http://${params.config.server.host}:${params.config.server.port}`
  const projectId = await registerRepoOnServer(params.repoRoot, serverUrl, params.homeDir)

  const res = await postToServer<
    { ok?: boolean; state?: EvaluatedTaskState; activity?: TaskActivityWire } & WorkflowServerErrorBody
  >({
    path: `/api/tasks/${encodeURIComponent(params.slug)}/actions/set-workflow`,
    body: {
      repoRoot: params.repoRoot,
      ...(projectId ? { projectId } : {}),
      workflow: params.workflow,
      token: params.token,
      ...(params.expectedActivity !== undefined ? { expectedActivity: params.expectedActivity } : {})
    },
    serverUrl,
    homeDir: params.homeDir
  })

  if (res.kind === 'no-token') return { delegated: false }
  if (res.kind === 'offline') {
    // A refused connection never carried the request. After any other failure it may have arrived.
    if (res.code === 'ECONNREFUSED') return { delegated: false }
    throw new ServerOutcomeUnknownError(res.error)
  }
  if (res.kind === 'http-error') {
    throwWorkflowServerError(res.status, res.json as WorkflowServerErrorBody | null, params.workflow)
  }
  if (res.kind === 'ok' && (!res.json || (res.json.ok !== false && !res.json.state))) {
    throw new ServerOutcomeUnknownError(`HTTP ${res.status} without a readable result`)
  }
  if (!res.json || res.json.ok === false || !res.json.state) {
    throwWorkflowServerError(res.status, res.json as WorkflowServerErrorBody | null, params.workflow)
  }
  return { delegated: true, state: res.json.state, activity: res.json.activity }
}
