import fs from 'node:fs'
import path from 'node:path'
import type { EffectiveSmartFlowsConfig } from '../schemas/config'
import { getSmartFlowsHomeDir } from '../engine/utils'

export function readLocalServerToken(): string | null {
  const tokenPath = path.join(getSmartFlowsHomeDir(), 'server.token')
  if (!fs.existsSync(tokenPath)) return null
  try {
    return fs.readFileSync(tokenPath, 'utf-8').trim() || null
  } catch {
    return null
  }
}

export async function isLocalServerOnline(config: EffectiveSmartFlowsConfig): Promise<boolean> {
  const url = `http://${config.server.host}:${config.server.port}/api/health`
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 500)
    const res = await fetch(url, { signal: ac.signal }).finally(() => clearTimeout(timer))
    if (!res.ok) return false
    const body = (await res.json()) as { ok?: boolean; service?: string }
    return body?.ok === true && body?.service === 'smartflows'
  } catch {
    return false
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
}): Promise<{ delegated: true; data: T } | { delegated: false }> {
  const token = readLocalServerToken()
  if (!token) return { delegated: false }
  const online = await isLocalServerOnline(params.config)
  if (!online) return { delegated: false }

  const baseUrl = `http://${params.config.server.host}:${params.config.server.port}`

  // Ensure repoRoot is registered on the server
  await fetch(`${baseUrl}/api/projects`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-SmartFlows-Token': token
    },
    body: JSON.stringify({ path: params.repoRoot })
  }).catch(() => {})

  const res = await fetch(
    `${baseUrl}/api/tasks/${encodeURIComponent(params.slug)}/actions/${encodeURIComponent(params.action)}`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-SmartFlows-Token': token
      },
      body: JSON.stringify({
        ...params.payload,
        repoRoot: params.repoRoot,
        wait: true
      })
    }
  )

  const body = (await res.json()) as { ok?: boolean; error?: string; result?: T }
  if (!res.ok || !body.ok) {
    throw new Error(body.error ?? `Server returned HTTP ${res.status}`)
  }

  return { delegated: true, data: body.result as T }
}
