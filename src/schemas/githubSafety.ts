/**
 * Pure, zero-import GitHub automation config safety validator shared between
 * Node engine/server and browser Settings UI (must NOT import `node:*` or `zod`).
 */

export interface GithubConfigLike {
  enabled: boolean
  repo: string | null
  remote: string
  baseBranch: string | null
  pollIntervalSeconds: number
  triggers: {
    label: string | null
    slashCommand: string | null
  }
  allowedActors: string[]
  requireAllowlistedAuthor: boolean
  pollerHosts: string[]
  maxIntakesPerHour: number
  maxConcurrentIssueTasks: number
  branchPrefix: string
  createDraftPr: boolean
  workbenchBaseUrl: string | null
  preset: string | null
  workflow: string | null
  workflowLabels: Record<string, string>
}

export interface GithubSafetyIssue {
  path: string
  message: string
}

export type GithubSafetyResult =
  | { ok: true }
  | { ok: false; issues: GithubSafetyIssue[] }

const GITHUB_REPO_RE = /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/
const BRANCH_PREFIX_SAFE_RE = /^[A-Za-z0-9._/-]+\/$/

export function validateGithubSafety(
  g: GithubConfigLike,
  validWorkflowNames: readonly string[]
): GithubSafetyResult {
  const issues: GithubSafetyIssue[] = []

  const nonEmptyActors = (g.allowedActors ?? [])
    .map((a) => (typeof a === 'string' ? a.trim() : ''))
    .filter(Boolean)

  if (g.enabled && nonEmptyActors.length === 0) {
    issues.push({
      path: 'github.allowedActors',
      message: 'At least one allowlisted GitHub username is required when GitHub automation is enabled.'
    })
  }

  if (
    !g.branchPrefix ||
    !g.branchPrefix.endsWith('/') ||
    g.branchPrefix.includes('..') ||
    g.branchPrefix.includes('//') ||
    g.branchPrefix.startsWith('/') ||
    !BRANCH_PREFIX_SAFE_RE.test(g.branchPrefix)
  ) {
    issues.push({
      path: 'github.branchPrefix',
      message: 'branchPrefix must be a ref-safe path ending with "/" and must not contain "..".'
    })
  }

  if (g.repo !== null && g.repo !== undefined) {
    if (!GITHUB_REPO_RE.test(g.repo)) {
      issues.push({
        path: 'github.repo',
        message: 'repo must be null or match "owner/name" (GitHub repository format).'
      })
    }
  }

  if (g.workbenchBaseUrl !== null && g.workbenchBaseUrl !== undefined) {
    let validUrl = false
    try {
      const parsed = new URL(g.workbenchBaseUrl)
      validUrl = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    } catch {
      validUrl = false
    }
    if (!validUrl) {
      issues.push({
        path: 'github.workbenchBaseUrl',
        message: 'workbenchBaseUrl must be null or a valid http:// or https:// URL.'
      })
    }
  }

  if (g.enabled && g.triggers.label === null && g.triggers.slashCommand === null) {
    issues.push({
      path: 'github.triggers',
      message: 'At least one trigger (label or slashCommand) must be non-null when GitHub automation is enabled.'
    })
  }

  if (g.preset && g.workflow && g.preset !== g.workflow) {
    issues.push({
      path: 'github.workflow',
      message: `github.workflow ('${g.workflow}') and github.preset ('${g.preset}') cannot have different values.`
    })
  }

  const validSet = new Set(validWorkflowNames)
  if (g.workflow !== null && g.workflow !== undefined && !validSet.has(g.workflow)) {
    issues.push({
      path: 'github.workflow',
      message: `Unknown workflow '${g.workflow}'. Valid workflows: ${validWorkflowNames.join(', ')}.`
    })
  }

  if (g.workflowLabels && typeof g.workflowLabels === 'object') {
    for (const label of Object.keys(g.workflowLabels)) {
      if (!Object.hasOwn(g.workflowLabels, label)) continue
      const target = g.workflowLabels[label]
      if (!target || !validSet.has(target)) {
        issues.push({
          path: `github.workflowLabels.${label}`,
          message: `Unknown workflow '${target ?? ''}' for label '${label}'. Valid workflows: ${validWorkflowNames.join(', ')}.`
        })
      }
    }
  }

  if (issues.length > 0) {
    return { ok: false, issues }
  }
  return { ok: true }
}

/**
 * Load-time gate: an unsafe enabled config is treated as disabled (with a critical
 * alert surfaced separately) so local workflows are never locked out.
 */
export function effectiveGithubEnabled(
  g: GithubConfigLike,
  validWorkflowNames: readonly string[]
): boolean {
  return Boolean(g.enabled) && validateGithubSafety(g, validWorkflowNames).ok
}
