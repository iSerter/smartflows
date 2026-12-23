import path from 'node:path'
import { PROTECTED_PATH_GLOBS, type DiffAuditResult } from './contracts'

const MAX_BRACE_EXPANSIONS = 1024
const SUBMODULE_MODE = '160000'
const SYMLINK_MODE = '120000'

// ── Exact glob matching ────────────────────────────────────────────────

/** Splits on top-level commas; null when the group has none and is therefore literal. */
function splitBraceGroup(body: string): string[] | null {
  const parts: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '{') depth += 1
    else if (body[i] === '}') depth -= 1
    else if (body[i] === ',' && depth === 0) {
      parts.push(body.slice(start, i))
      start = i + 1
    }
  }
  if (parts.length === 0) return null
  parts.push(body.slice(start))
  return parts
}

function findClosingBrace(text: string, open: number): number {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}' && --depth === 0) return i
  }
  return -1
}

function expandBraces(pattern: string): string[] {
  const done: string[] = []
  const pending: Array<{ text: string; from: number }> = [{ text: pattern, from: 0 }]
  while (pending.length > 0) {
    const { text, from } = pending.pop()!
    const open = text.indexOf('{', from)
    if (open < 0) {
      done.push(text)
    } else {
      const close = findClosingBrace(text, open)
      const parts = close < 0 ? null : splitBraceGroup(text.slice(open + 1, close))
      if (!parts) {
        pending.push({ text, from: open + 1 })
      } else {
        for (const part of parts) {
          pending.push({ text: text.slice(0, open) + part + text.slice(close + 1), from: open })
        }
      }
    }
    if (done.length + pending.length > MAX_BRACE_EXPANSIONS) {
      throw new Error(`Path pattern has too many brace alternatives: ${JSON.stringify(pattern)}`)
    }
  }
  return done
}

/** Greedy wildcard match. Never backtracks past the last star, so hostile patterns stay cheap. */
function matchWildcard(
  pattern: string[],
  text: string[],
  star: string,
  matchesOne: (p: string, t: string) => boolean
): boolean {
  let p = 0
  let t = 0
  let starAt = -1
  let resumeAt = 0
  while (t < text.length) {
    if (p < pattern.length && pattern[p] === star) {
      starAt = p++
      resumeAt = t
    } else if (p < pattern.length && matchesOne(pattern[p]!, text[t]!)) {
      p += 1
      t += 1
    } else if (starAt >= 0) {
      p = starAt + 1
      t = ++resumeAt
    } else {
      return false
    }
  }
  while (pattern[p] === star) p += 1
  return p === pattern.length
}

function matchSegment(pattern: string, segment: string): boolean {
  return matchWildcard([...pattern], [...segment], '*', (p, t) => p === '?' || p === t)
}

function compilePattern(pattern: string): string[][] {
  return expandBraces(pattern).map((alternative) => {
    const reject = (why: string): never => {
      throw new Error(`Invalid path pattern ${JSON.stringify(pattern)}: ${why}`)
    }
    if (alternative.startsWith('/') || /^[A-Za-z]:[\\/]/.test(alternative)) {
      reject('it must be relative to the repository root')
    }
    const segments = alternative.split('/').filter((s) => s !== '' && s !== '.')
    if (segments.includes('..')) reject("'..' is not allowed")
    if (segments.length === 0) reject('it is empty')
    // A subtree never includes the directory name itself, which would be a file or symlink.
    if (alternative.endsWith('/')) segments.push('**')
    if (segments.at(-1) === '**') segments.push('*')
    return segments
  })
}

/**
 * Anchored, case-sensitive match of a repository-relative POSIX path. `[`, `(` and
 * `\` are literal. Throws on an absolute, empty or `..` pattern.
 */
export function matchPathGlob(pattern: string, filePath: string): boolean {
  const target = filePath.replace(/^(?:\.\/)+/, '').split('/')
  return compilePattern(pattern).some((segments) =>
    matchWildcard(segments, target, '**', matchSegment)
  )
}

// ── Raw diff parsing ───────────────────────────────────────────────────

export interface RawDiffEntry {
  path: string
  status: 'A' | 'D' | 'M' | 'T'
  oldMode: string
  newMode: string
  oldSha: string
  newSha: string
}

/** Parses `git diff --raw -z --no-renames`. Throws on anything else, including renames. */
export function parseRawDiff(bytes: Uint8Array | string): RawDiffEntry[] {
  const text = typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf-8')
  if (text === '') return []
  const fields = text.split('\0')
  if (fields.pop() !== '' || fields.length % 2 !== 0) {
    throw new Error('Truncated or malformed raw git diff')
  }
  const entries: RawDiffEntry[] = []
  for (let i = 0; i < fields.length; i += 2) {
    const m = /^:([0-7]{6}) ([0-7]{6}) ([0-9a-f]+) ([0-9a-f]+) ([ADMT])$/.exec(fields[i]!)
    const filePath = fields[i + 1]!
    if (!m || !filePath) {
      throw new Error(`Unexpected raw git diff header: ${JSON.stringify(fields[i])}`)
    }
    entries.push({
      path: filePath,
      status: m[5] as RawDiffEntry['status'],
      oldMode: m[1]!,
      newMode: m[2]!,
      oldSha: m[3]!,
      newSha: m[4]!
    })
  }
  return entries
}

// ── Audit ──────────────────────────────────────────────────────────────

export interface ProtectedPathAcknowledgement {
  subtaskId: string
  path: string
}

export interface AuditDiffInput {
  entries: readonly RawDiffEntry[]
  subtask: { id: string; ownedPaths: readonly string[] }
  /** Replaces `subtask.ownedPaths`, e.g. the union of a wave's paths for a fix attempt. */
  ownedPaths?: readonly string[]
  config: {
    tasksDir: string
    implementation: { integration: { hotFiles: readonly string[] } }
  }
  /** Repository-relative hooks directory, when the repository tracks one. */
  trackedHooksDir: string | null
  /** Link text of a new symlink. Null when unreadable, which counts as escaping. */
  readSymlinkTarget: (entry: RawDiffEntry) => string | null
  acknowledgements: readonly ProtectedPathAcknowledgement[]
}

function normalizeDir(dir: string): string {
  const normalized = path.posix.normalize(dir).replace(/\/+$/, '')
  return normalized === '.' ? '' : normalized
}

/** Also true for a parent of `dir`: git lists one only if a file or symlink replaced it. */
function touchesDir(filePath: string, dir: string): boolean {
  return filePath === dir || filePath.startsWith(`${dir}/`) || dir.startsWith(`${filePath}/`)
}

/**
 * Case-insensitive, because `claude.md` is `CLAUDE.md` on a default macOS checkout.
 * Replacing a protected directory by a file or symlink also counts.
 */
export function isProtectedPath(filePath: string, trackedHooksDir: string | null): boolean {
  const target = filePath.toLowerCase()
  const hooksDir = trackedHooksDir ? normalizeDir(trackedHooksDir).toLowerCase() : ''
  if (hooksDir && touchesDir(target, hooksDir)) return true
  return PROTECTED_PATH_GLOBS.some((glob) => {
    const pattern = glob.toLowerCase()
    return matchPathGlob(pattern, target) || pattern.startsWith(`${target}/`)
  })
}

function hasGitSegment(filePath: string): boolean {
  return filePath.split('/').some((s) => s.toLowerCase() === '.git')
}

function symlinkEscapes(linkPath: string, target: string | null): boolean {
  if (!target || target.startsWith('/') || target.includes('\0')) return true
  if (hasGitSegment(target)) return true
  const segments = target.split('/').filter((s) => s !== '' && s !== '.')
  const firstNamed = segments.findIndex((s) => s !== '..')
  // `name/..` may pass through another symlink, so its real location is unknown here.
  if (firstNamed >= 0 && segments.includes('..', firstNamed)) return true
  const ups = firstNamed < 0 ? segments.length : firstNamed
  return ups > linkPath.split('/').length - 1
}

function isForbidden(entry: RawDiffEntry, input: AuditDiffInput): boolean {
  const tasksDir = normalizeDir(input.config.tasksDir)
  if (tasksDir && touchesDir(entry.path, tasksDir)) return true
  if (hasGitSegment(entry.path)) return true
  if (entry.oldMode === SUBMODULE_MODE || entry.newMode === SUBMODULE_MODE) return true
  return entry.newMode === SYMLINK_MODE && symlinkEscapes(entry.path, input.readSymlinkTarget(entry))
}

function compileMatcher(patterns: readonly string[]): {
  matches: (filePath: string) => boolean
  invalid: string[]
} {
  const valid: string[] = []
  const invalid: string[] = []
  for (const pattern of patterns) {
    try {
      compilePattern(pattern)
      valid.push(pattern)
    } catch {
      invalid.push(pattern)
    }
  }
  return { matches: (p) => valid.some((pattern) => matchPathGlob(pattern, p)), invalid }
}

/** Plain text for ordinary paths; quoted when control characters could fake extra lines. */
function displayPath(filePath: string): string {
  return /[\p{Cc}\u2028\u2029]/u.test(filePath) ? JSON.stringify(filePath) : filePath
}

function section(title: string, paths: string[]): string[] {
  return paths.length === 0 ? [] : [title, ...paths.map((p) => `- ${displayPath(p)}`), '']
}

/** Puts each changed path into the first matching class of the plan's path table. */
export function auditDiff(input: AuditDiffInput): DiffAuditResult {
  const owned = compileMatcher(input.ownedPaths ?? input.subtask.ownedPaths)
  const hot = compileMatcher(input.config.implementation.integration.hotFiles)
  const acknowledged = new Set(
    input.acknowledgements.filter((a) => a.subtaskId === input.subtask.id).map((a) => a.path)
  )
  const classes = {
    forbidden: new Set<string>(),
    protected: new Set<string>(),
    unacknowledgedProtected: new Set<string>(),
    owned: new Set<string>(),
    hot: new Set<string>(),
    outOfScope: new Set<string>()
  }

  for (const entry of input.entries) {
    const p = entry.path
    if (isForbidden(entry, input)) {
      classes.forbidden.add(p)
    } else if (isProtectedPath(p, input.trackedHooksDir)) {
      classes.protected.add(p)
      if (!owned.matches(p)) classes.outOfScope.add(p)
      else if (!acknowledged.has(p)) classes.unacknowledgedProtected.add(p)
    } else if (owned.matches(p)) {
      classes.owned.add(p)
    } else if (hot.matches(p)) {
      classes.hot.add(p)
    } else {
      classes.outOfScope.add(p)
    }
  }

  const forbidden = [...classes.forbidden].sort()
  const outOfScope = [...classes.outOfScope].sort()
  const unacknowledgedProtected = [...classes.unacknowledgedProtected].sort()

  let reason: DiffAuditResult['reason'] = null
  let repairMessage: string | null = null
  if (forbidden.length > 0 || outOfScope.length > 0) {
    reason = 'scope-violation'
    repairMessage = [
      'The change touches paths this subtask may not modify. Revert every path listed below and keep the rest of the work.',
      '',
      ...section('Forbidden for every subtask:', forbidden),
      ...section('Outside the paths this subtask owns:', outOfScope),
      ...section('Ignored invalid owned path patterns:', [...owned.invalid].sort())
    ]
      .join('\n')
      .trimEnd()
  } else if (unacknowledgedProtected.length > 0) {
    reason = 'protected-path'
    repairMessage = section(
      'Protected paths need a human acknowledgement before this change can continue:',
      unacknowledgedProtected
    )
      .join('\n')
      .trimEnd()
  }

  return {
    ok: reason === null,
    forbidden,
    protected: [...classes.protected].sort(),
    unacknowledgedProtected,
    owned: [...classes.owned].sort(),
    hot: [...classes.hot].sort(),
    outOfScope,
    reason,
    repairMessage
  }
}
