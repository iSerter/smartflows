import type { ImplementationSandboxConfig, SandboxBackend } from '../schemas/config'
import { SandboxUnavailableError } from './drivers/unavailable'
import type { SandboxDriverId, SandboxReadiness } from './types'

export const UNSAFE_LOCAL_WARNING =
  'UNSANDBOXED: unsafe-local runs model-written code directly on this machine as your user, ' +
  'with full file access and no network limit. Read-only trees and resource caps are not enforced. ' +
  'All results are marked unsandboxed.'

export interface SandboxSelectionInput {
  config: Pick<ImplementationSandboxConfig, 'backend' | 'allowUnsafeLocal'>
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
      /** Show these for as long as the run is visible. */
      warnings: string[]
    }
  | {
      ok: false
      reason: 'sandbox-unavailable'
      detail: string
      remediation: string
      attempts: SandboxAttempt[]
    }

const DEFAULT_REMEDIATION = 'Run `smartflows doctor` for details.'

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

  if (requested === 'unsafe-local' && (override !== 'unsafe-local' || config.allowUnsafeLocal !== true)) {
    return unavailable(
      'The unsafe-local backend needs both opt-ins.',
      'Set `implementation.sandbox.allowUnsafeLocal: true` and pass `--sandbox unsafe-local`, or use Docker or Tart.'
    )
  }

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
      const unsandboxed = driverId === 'unsafe-local'
      return {
        ok: true,
        driverId,
        readiness,
        unsandboxed,
        warnings: unsandboxed ? [UNSAFE_LOCAL_WARNING] : []
      }
    }
    attempts.push({ driverId, readiness })
  }

  return unavailable(
    attempts
      .map((a) => `${a.driverId}: ${a.readiness.detail ?? 'not available.'}`)
      .join(' '),
    attempts.map((a) => a.readiness.remediation).find(Boolean) ?? DEFAULT_REMEDIATION,
    attempts
  )
}

export function requireSandbox(selection: SandboxSelection): Extract<SandboxSelection, { ok: true }> {
  if (selection.ok) return selection
  throw new SandboxUnavailableError(selection.detail, selection.remediation)
}
