import type { ImplementationSandboxConfig, SandboxBackend } from '../schemas/config'
import { SandboxUnavailableError } from './drivers/unavailable'
import type { SandboxDriverId, SandboxReadiness } from './types'

export interface SandboxSelectionInput {
  config: Pick<ImplementationSandboxConfig, 'backend'>
  /** The explicit `--sandbox` flag. Never fill this from configuration. */
  override?: SandboxBackend
  platform: NodeJS.Platform
  probe: (id: SandboxDriverId) => Promise<SandboxReadiness>
}

export interface SandboxAttempt {
  driverId: SandboxDriverId
  readiness: SandboxReadiness
}

export type SandboxSelection =
  | {
      ok: true
      driverId: SandboxDriverId
      readiness: SandboxReadiness
      unsandboxed: boolean
    }
  | {
      ok: false
      reason: 'sandbox-unavailable'
      detail: string
      remediation: string
      attempts: SandboxAttempt[]
    }

const DEFAULT_REMEDIATION = 'Run `smartflows doctor` for details.'
const LOCAL_HINT =
  'To build on this machine without a sandbox, set `implementation.sandbox.backend` to `local`.'

export function autoCandidates(platform: NodeJS.Platform): SandboxDriverId[] {
  if (platform === 'darwin') return ['tart', 'docker']
  if (platform === 'linux') return ['docker']
  return []
}

function unavailable(
  detail: string,
  remediation: string,
  attempts: SandboxAttempt[] = []
): SandboxSelection {
  return { ok: false, reason: 'sandbox-unavailable', detail, remediation, attempts }
}

export async function selectSandbox(input: SandboxSelectionInput): Promise<SandboxSelection> {
  const { config, override, platform } = input
  const requested = override ?? config.backend

  // `local` is only ever used by name. A missing sandbox must not turn into no sandbox.
  const candidates = requested === 'auto' ? autoCandidates(platform) : [requested]
  if (candidates.length === 0) {
    return unavailable(
      `No sandbox backend supports the platform '${platform}'.`,
      'Run SmartFlows on macOS or Linux.'
    )
  }

  const attempts: SandboxAttempt[] = []
  for (const driverId of candidates) {
    let readiness: SandboxReadiness
    try {
      readiness = await input.probe(driverId)
    } catch (err) {
      readiness = {
        available: false,
        detail: `Probe failed: ${err instanceof Error ? err.message : String(err)}`
      }
    }
    if (readiness.available) {
      return { ok: true, driverId, readiness, unsandboxed: driverId === 'local' }
    }
    attempts.push({ driverId, readiness })
  }

  return unavailable(
    attempts
      .map((a) => `${a.driverId}: ${a.readiness.detail ?? 'not available.'}`)
      .join(' '),
    [
      attempts.map((a) => a.readiness.remediation).find(Boolean) ?? DEFAULT_REMEDIATION,
      ...(requested === 'auto' ? [LOCAL_HINT] : [])
    ].join(' '),
    attempts
  )
}

export function requireSandbox(selection: SandboxSelection): Extract<SandboxSelection, { ok: true }> {
  if (selection.ok) return selection
  throw new SandboxUnavailableError(selection.detail, selection.remediation)
}
