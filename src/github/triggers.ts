import type { GithubConfig } from '../schemas/config'
import { sanitizeSlug } from '../engine/utils'
import type { GithubState, TriggerCandidate, TriggerClassification } from './types'

/**
 * Matches a slash command at the start of a line (after trimming leading whitespace),
 * strictly outside fenced code blocks (``` or ~~~) and outside blockquote lines (`>`).
 * Must match as an exact token followed by end-of-line or whitespace.
 */
export function matchesSlashCommand(body: string, command: string | null | undefined): boolean {
  if (!command || !command.trim() || !body) return false
  const target = command.trim()
  const lines = body.replace(/\r\n/g, '\n').split('\n')

  let inFence: { char: string; len: number } | null = null

  for (const rawLine of lines) {
    const trimmed = rawLine.trim()

    // Track fenced code blocks (``` or ~~~)
    const fenceMatch = /^(`{3,}|~{3,})/.exec(trimmed)
    if (fenceMatch) {
      const marker = fenceMatch[1]!
      const ch = marker[0]!
      if (!inFence) {
        inFence = { char: ch, len: marker.length }
        continue
      }
      if (inFence.char === ch && marker.length >= inFence.len && trimmed.slice(marker.length).trim() === '') {
        inFence = null
        continue
      }
    }

    if (inFence) continue
    if (trimmed.startsWith('>')) continue

    if (trimmed === target) return true
    if (trimmed.startsWith(target)) {
      const nextChar = trimmed[target.length]
      if (nextChar !== undefined && /\s/.test(nextChar)) {
        return true
      }
    }
  }

  return false
}

export interface RawGithubIssueEvent {
  id: number
  event?: string
  actor?: { login?: string; type?: string } | null
  label?: { name?: string } | null
  created_at?: string
  issue?: {
    number?: number
    pull_request?: unknown
  } | null
}

export function candidatesFromIssueEvents(
  events: RawGithubIssueEvent[],
  cfg: Pick<GithubConfig, 'triggers'>
): TriggerCandidate[] {
  const targetLabel = cfg.triggers.label
  if (!targetLabel) return []

  const out: TriggerCandidate[] = []
  for (const ev of events) {
    if (typeof ev?.id !== 'number') continue
    if (ev.event !== 'labeled') continue
    if (ev.label?.name !== targetLabel) continue
    const issueNumber = ev.issue?.number
    const actor = ev.actor?.login
    if (typeof issueNumber !== 'number' || !actor) continue

    out.push({
      triggerId: `label:${ev.id}`,
      kind: 'label',
      sourceId: ev.id,
      issueNumber,
      actor,
      actorType: ev.actor?.type ?? 'Unknown',
      isPullRequest: Boolean(ev.issue?.pull_request),
      createdAt: ev.created_at ?? new Date().toISOString()
    })
  }
  return out
}

export interface RawGithubComment {
  id: number
  body?: string | null
  user?: { login?: string; type?: string } | null
  created_at?: string
  issue_url?: string
  html_url?: string
}

export function parseIssueNumberFromUrl(issueUrl: string | undefined): number | null {
  if (!issueUrl) return null
  const m = /\/issues\/(\d+)(?:[/?#]|$)/.exec(issueUrl)
  if (!m) return null
  const num = parseInt(m[1]!, 10)
  return Number.isFinite(num) && num > 0 ? num : null
}

export function candidatesFromComments(
  comments: RawGithubComment[],
  cfg: Pick<GithubConfig, 'triggers'>
): TriggerCandidate[] {
  const slash = cfg.triggers.slashCommand
  if (!slash) return []

  const out: TriggerCandidate[] = []
  for (const c of comments) {
    if (typeof c?.id !== 'number') continue
    if (!c.body || !matchesSlashCommand(c.body, slash)) continue
    const issueNumber = parseIssueNumberFromUrl(c.issue_url)
    const actor = c.user?.login
    if (!issueNumber || !actor) continue

    out.push({
      triggerId: `comment:${c.id}`,
      kind: 'comment',
      sourceId: c.id,
      issueNumber,
      actor,
      actorType: c.user?.type ?? 'Unknown',
      isPullRequest: Boolean(c.html_url && c.html_url.includes('/pull/')),
      createdAt: c.created_at ?? new Date().toISOString()
    })
  }
  return out
}

export function newerThanCursor<T extends { id: number }>(
  items: T[],
  lastId: number | undefined
): T[] {
  if (lastId === undefined) return items
  return items.filter((item) => item.id > lastId)
}

export function isActorAllowed(
  login: string,
  cfg: Pick<GithubConfig, 'allowedActors'>
): boolean {
  const needle = login.trim().toLowerCase()
  if (!needle) return false
  return cfg.allowedActors.some((a) => a.trim().toLowerCase() === needle)
}

export function isAuthorAllowed(
  login: string,
  cfg: Pick<GithubConfig, 'allowedActors' | 'requireAllowlistedAuthor'>
): boolean {
  if (!cfg.requireAllowlistedAuthor) return true
  return isActorAllowed(login, cfg)
}

/**
 * Classifies candidates in §3.4 step 3 order:
 * 1. Already in `state.processedTriggers` -> skipped (no new classification emitted)
 * 2. `actorType !== 'User'` -> `rejected-actor`
 * 3. `actor` not in `allowedActors` (case-insensitive) -> `rejected-actor`
 * 4. Pull request -> `not-a-trigger`
 * 5. Issue already mapped in `state.issues` or queued earlier in same batch -> `duplicate-issue`
 * 6. Otherwise -> `queued`
 */
export function classifyCandidates(
  candidates: TriggerCandidate[],
  state: Pick<GithubState, 'processedTriggers' | 'issues'>,
  cfg: Pick<GithubConfig, 'allowedActors'>
): TriggerClassification[] {
  const out: TriggerClassification[] = []
  const seenTriggers = new Set<string>(Object.keys(state.processedTriggers))
  const seenIssues = new Set<number>(
    Object.keys(state.issues)
      .map((k) => parseInt(k, 10))
      .filter((n) => Number.isFinite(n))
  )

  for (const cand of candidates) {
    if (seenTriggers.has(cand.triggerId)) {
      continue
    }
    seenTriggers.add(cand.triggerId)

    if (cand.actorType !== 'User' || !isActorAllowed(cand.actor, cfg)) {
      out.push({ candidate: cand, outcome: 'rejected-actor' })
      continue
    }

    if (cand.isPullRequest) {
      out.push({ candidate: cand, outcome: 'not-a-trigger' })
      continue
    }

    if (seenIssues.has(cand.issueNumber)) {
      out.push({ candidate: cand, outcome: 'duplicate-issue' })
      continue
    }

    seenIssues.add(cand.issueNumber)
    out.push({ candidate: cand, outcome: 'queued' })
  }

  return out
}

export function deriveSlugBase(issueNumber: number, title: string): string {
  const kebab = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '')
  const raw = kebab ? `gh-${issueNumber}-${kebab}` : `gh-${issueNumber}`
  return sanitizeSlug(raw)
}

export function nextFreeSlug(base: string, taken: (slug: string) => boolean): string {
  if (!taken(base)) return base
  for (let suffix = 2; suffix < 10_000; suffix++) {
    const candidate = `${base}-${suffix}`
    if (!taken(candidate)) return candidate
  }
  throw new Error(`Could not allocate free slug starting from '${base}'`)
}
