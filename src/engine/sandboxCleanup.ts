import type { RawSmartFlowsConfig } from '../schemas/config'
import { resolveWorkflow } from '../schemas/presets'
import { loadProjectConfig } from './configLoader'
import { loadImplementationRecords } from './implementation/records'
import { hasRecords } from './implementation/service'
import { loadManifest } from './locks'

export interface SandboxCleanupTarget {
  configRoot: string
  listTaskSlugs(): string[]
  getTaskDir(slug: string): string
}

/**
 * Decides whether a project needs startup sandbox cleanup.
 * True if:
 * 1. the project's default config builds,
 * 2. any named workflow in `smartflows.json` builds,
 * 3. any existing task's workflow builds, or
 * 4. any existing task has implementation records.
 *
 * A task that cannot be read never stops checking the others.
 */
export function needsSandboxCleanup(target: SandboxCleanupTarget): boolean {
  const loaded = loadProjectConfig(target.configRoot)
  if (loaded.effective.implementation.enabled) return true

  if (anyNamedWorkflowBuilds(loaded.raw)) return true

  let slugs: string[]
  try {
    slugs = target.listTaskSlugs()
  } catch {
    return false
  }

  for (const slug of slugs) {
    let taskDir: string
    try {
      taskDir = target.getTaskDir(slug)
    } catch {
      continue
    }

    try {
      const manifest = loadManifest(taskDir)
      if (manifest.workflow) {
        const resolved = resolveWorkflow(loaded.raw, manifest.workflow)
        if (resolved.config.implementation.enabled) return true
      }
    } catch {
      // Unreadable manifest or missing/broken workflow must not stop checking records or other tasks.
    }

    try {
      if (hasRecords(loadImplementationRecords(taskDir))) return true
    } catch {
      // Unreadable records directory must not stop checking other tasks.
    }
  }

  return false
}

function anyNamedWorkflowBuilds(raw: RawSmartFlowsConfig): boolean {
  if (!raw.workflows) return false
  for (const wfName of Object.keys(raw.workflows)) {
    if (!Object.hasOwn(raw.workflows, wfName)) continue
    try {
      if (resolveWorkflow(raw, wfName).config.implementation.enabled) return true
    } catch {
      // A broken named workflow does not stop checking the rest.
    }
  }
  return false
}
