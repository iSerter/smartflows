import { execFileSync } from 'node:child_process'
import type { GithubConfig } from '../schemas/config'
import type { GhTransport, RepoCoords } from './types'

export class RepoCoordsError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RepoCoordsError'
  }
}

const OWNER_REPO_RE = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/

/**
 * Parses `github.com` SSH / HTTPS remote URLs into `{ owner, name, fullName }`.
 * Non-`github.com` hosts return `null`.
 */
export function parseGithubRemoteUrl(rawUrl: string): RepoCoords | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) return null

  let repoPath: string | null = null

  // git@github.com:owner/name(.git)
  const scpMatch = /^git@github\.com:([^/]+\/[^/]+?)(?:\.git)?\/?$/i.exec(trimmed)
  if (scpMatch) {
    repoPath = scpMatch[1]!
  } else {
    try {
      const parsed = new URL(trimmed)
      if (
        (parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'ssh:') &&
        parsed.hostname.toLowerCase() === 'github.com'
      ) {
        const clean = parsed.pathname.replace(/^\/+/, '').replace(/\/+$/, '').replace(/\.git$/i, '')
        repoPath = clean
      }
    } catch {
      return null
    }
  }

  if (!repoPath) return null
  const m = OWNER_REPO_RE.exec(repoPath)
  if (!m) return null
  const owner = m[1]!
  const name = m[2]!
  return { owner, name, fullName: `${owner}/${name}` }
}

/**
 * Resolves `owner/name` without network calls: uses explicit `config.github.repo`
 * if provided, otherwise inspects `git -C repoRoot remote get-url <remote>`.
 */
export function resolveRepoCoords(params: {
  repoRoot: string
  config: { github: Pick<GithubConfig, 'repo' | 'remote'> }
}): RepoCoords {
  const explicit = params.config.github.repo
  if (explicit) {
    const m = OWNER_REPO_RE.exec(explicit.trim())
    if (!m) {
      throw new RepoCoordsError(`Invalid github.repo '${explicit}' (expected owner/name).`)
    }
    return { owner: m[1]!, name: m[2]!, fullName: `${m[1]}/${m[2]}` }
  }

  const remote = params.config.github.remote || 'origin'
  let remoteUrl: string
  try {
    remoteUrl = execFileSync('git', ['-C', params.repoRoot, 'remote', 'get-url', '--', remote], {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
  } catch (err: any) {
    throw new RepoCoordsError(
      `Could not read git remote '${remote}' in ${params.repoRoot}: ${err?.stderr?.toString?.().trim() || err?.message || String(err)}`
    )
  }

  const parsed = parseGithubRemoteUrl(remoteUrl)
  if (!parsed) {
    throw new RepoCoordsError(
      `Remote '${remote}' URL '${remoteUrl}' is not a github.com repository. Set github.repo explicitly.`
    )
  }
  return parsed
}

export async function resolveDefaultBranch(
  transport: GhTransport,
  coords: RepoCoords,
  signal?: AbortSignal
): Promise<string> {
  const res = await transport.api(
    { method: 'GET', path: `/repos/${coords.owner}/${coords.name}` },
    signal
  )
  if (res.status < 200 || res.status >= 300) {
    throw new RepoCoordsError(
      `Failed to resolve default branch for ${coords.fullName} (HTTP ${res.status}).`
    )
  }
  const branch = (res.json as { default_branch?: unknown } | null)?.default_branch
  if (typeof branch !== 'string' || !branch.trim()) {
    throw new RepoCoordsError(`Repository ${coords.fullName} response missing default_branch.`)
  }
  return branch.trim()
}
