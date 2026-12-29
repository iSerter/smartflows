import { execFile as nodeExecFile } from 'node:child_process'
import {
  GhTransportError,
  type GhAuthStatus,
  type GhRequest,
  type GhResponse,
  type GhTransport
} from './types'

const ALLOWED_RESPONSE_HEADERS = new Set([
  'etag',
  'link',
  'retry-after',
  'x-poll-interval',
  'content-type'
])

function isAllowedHeader(name: string): boolean {
  return ALLOWED_RESPONSE_HEADERS.has(name) || name.startsWith('x-ratelimit-')
}

export function parseLinkHeader(linkHeader: string | undefined): Record<string, string> | undefined {
  if (!linkHeader) return undefined
  const out: Record<string, string> = {}
  for (const part of linkHeader.split(',')) {
    const match = /<([^>]+)>\s*;\s*rel="([^"]+)"/i.exec(part.trim())
    if (match) {
      out[match[2]!.toLowerCase()] = match[1]!
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
}

export function normalizeNextLinkPath(nextUrl: string): string {
  try {
    const u = new URL(nextUrl, 'https://api.github.com')
    return `${u.pathname}${u.search}`
  } catch {
    return nextUrl
  }
}

export interface PaginateGhApiOptions {
  maxPages?: number
  signal?: AbortSignal
}

export type PaginateGhApiResult<T> =
  | { ok: true; items: T[]; pages: number }
  | {
      ok: false
      reason: 'http-error' | 'invalid-response' | 'too-many-pages'
      status?: number
      pages: number
      items: T[]
    }

/**
 * Paginates a GitHub REST list endpoint through `Link rel="next"` until the end.
 * Exceeding `maxPages` returns `{ ok: false, reason: 'too-many-pages' }` instead of
 * treating a truncated list as complete.
 */
export async function paginateGhApi<T>(
  transport: GhTransport,
  initialPath: string,
  opts?: PaginateGhApiOptions
): Promise<PaginateGhApiResult<T>> {
  const maxPages = opts?.maxPages ?? 50
  const items: T[] = []
  let nextPath: string | undefined = initialPath
  let pages = 0

  while (nextPath) {
    if (pages >= maxPages) {
      return { ok: false, reason: 'too-many-pages', pages, items }
    }
    const res = await transport.api({ method: 'GET', path: nextPath }, opts?.signal)
    if (res.status < 200 || res.status >= 300) {
      return { ok: false, reason: 'http-error', status: res.status, pages: pages + 1, items }
    }
    if (!Array.isArray(res.json)) {
      return {
        ok: false,
        reason: 'invalid-response',
        status: res.status,
        pages: pages + 1,
        items
      }
    }
    items.push(...(res.json as T[]))
    pages += 1
    nextPath = res.link?.next ? normalizeNextLinkPath(res.link.next) : undefined
  }

  return { ok: true, items, pages }
}

/**
 * Pure parser for `gh api --include` stdout (works for both 2xx and non-zero exit 304/4xx).
 * Never maps unparseable output to 304; throws `GhTransportError('parse')` instead.
 */
export function parseIncludeOutput(stdout: string): GhResponse {
  if (typeof stdout !== 'string' || stdout.length === 0) {
    throw new GhTransportError('parse', 'Empty stdout from gh api --include')
  }

  // Handle possible 100 Continue / proxy headers by finding the final HTTP/ status block
  const normalized = stdout.replace(/\r\n/g, '\n')
  const firstStatusIdx = normalized.search(/^HTTP\/\d+(?:\.\d+)?\s+\d{3}/m)
  if (firstStatusIdx < 0) {
    throw new GhTransportError('parse', 'Missing HTTP status line in gh api --include output')
  }

  let rest = normalized.slice(firstStatusIdx)
  let status = 0
  let rawHeaders = ''
  let bodyText = ''

  while (true) {
    const sepIdx = rest.indexOf('\n\n')
    const headerBlock = sepIdx >= 0 ? rest.slice(0, sepIdx) : rest
    const remainder = sepIdx >= 0 ? rest.slice(sepIdx + 2) : ''
    const lines = headerBlock.split('\n')
    const statusMatch = /^HTTP\/\d+(?:\.\d+)?\s+(\d{3})/.exec(lines[0] ?? '')
    if (!statusMatch) {
      throw new GhTransportError('parse', `Malformed HTTP status line: ${lines[0] ?? ''}`)
    }
    status = parseInt(statusMatch[1]!, 10)
    rawHeaders = lines.slice(1).join('\n')
    bodyText = remainder

    // If intermediate 1xx or proxy connect response followed by another HTTP block, continue
    if (
      status >= 100 &&
      status < 200 &&
      /^HTTP\/\d+(?:\.\d+)?\s+\d{3}/.test(bodyText)
    ) {
      rest = bodyText
      continue
    }
    break
  }

  const headers: Record<string, string> = {}
  for (const line of rawHeaders.split('\n')) {
    const colonIdx = line.indexOf(':')
    if (colonIdx <= 0) continue
    const key = line.slice(0, colonIdx).trim().toLowerCase()
    const val = line.slice(colonIdx + 1).trim()
    if (isAllowedHeader(key)) {
      headers[key] = val
    }
  }

  const trimmedBody = bodyText.trim()
  let json: unknown = null
  if (status !== 304 && status !== 204 && trimmedBody.length > 0) {
    try {
      json = JSON.parse(trimmedBody)
    } catch {
      // Some GitHub error responses (or plain text bodies) may not be JSON;
      // keep raw string on 4xx/5xx, fail parse on 2xx
      if (status >= 200 && status < 300) {
        throw new GhTransportError('parse', 'Failed to parse JSON body from gh api response')
      }
      json = { message: trimmedBody }
    }
  }

  const etag = headers['etag']
  const link = parseLinkHeader(headers['link'])
  return {
    status,
    ...(etag ? { etag } : {}),
    headers,
    json,
    ...(link ? { link } : {})
  }
}

export interface ExecFileResult {
  stdout: string
  stderr: string
  exitCode: number
  code?: string
}

export type ExecFileLike = (
  file: string,
  args: string[],
  opts: {
    env?: NodeJS.ProcessEnv
    signal?: AbortSignal
    input?: string
    timeout?: number
  }
) => Promise<ExecFileResult>

function defaultExecFile(
  file: string,
  args: string[],
  opts: {
    env?: NodeJS.ProcessEnv
    signal?: AbortSignal
    input?: string
    timeout?: number
  }
): Promise<ExecFileResult> {
  return new Promise((resolve, reject) => {
    const child = nodeExecFile(
      file,
      args,
      {
        env: opts.env,
        signal: opts.signal,
        timeout: opts.timeout ?? 30_000,
        maxBuffer: 20 * 1024 * 1024,
        encoding: 'utf-8'
      },
      (err, stdout, stderr) => {
        if (err) {
          const anyErr = err as NodeJS.ErrnoException & { killed?: boolean }
          if (opts.signal?.aborted || anyErr.name === 'AbortError' || anyErr.code === 'ABORT_ERR') {
            reject(new GhTransportError('aborted', 'gh command aborted'))
            return
          }
          if (anyErr.code === 'ENOENT') {
            resolve({
              stdout: String(stdout ?? ''),
              stderr: String(stderr ?? anyErr.message),
              exitCode: 127,
              code: 'ENOENT'
            })
            return
          }
          const exitCode = typeof anyErr.code === 'number' ? anyErr.code : 1
          resolve({
            stdout: String(stdout ?? ''),
            stderr: String(stderr ?? anyErr.message),
            exitCode,
            ...(typeof anyErr.code === 'string' ? { code: anyErr.code } : {})
          })
          return
        }
        resolve({
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
          exitCode: 0
        })
      }
    )

    if (opts.input !== undefined && child.stdin) {
      child.stdin.write(opts.input, 'utf-8')
      child.stdin.end()
    } else if (child.stdin) {
      child.stdin.end()
    }
  })
}

export class GhCliTransport implements GhTransport {
  private readonly ghBinary: string
  private readonly env?: NodeJS.ProcessEnv
  private readonly execFileImpl: ExecFileLike

  constructor(opts?: {
    ghBinary?: string
    env?: NodeJS.ProcessEnv
    execFileImpl?: ExecFileLike
  }) {
    this.ghBinary = opts?.ghBinary ?? 'gh'
    this.env = opts?.env
    this.execFileImpl = opts?.execFileImpl ?? defaultExecFile
  }

  async api(req: GhRequest, signal?: AbortSignal): Promise<GhResponse> {
    if (signal?.aborted) {
      throw new GhTransportError('aborted', 'Request aborted before gh invocation')
    }

    const args: string[] = [
      'api',
      '--include',
      '--method',
      req.method,
      '-H',
      'Accept: application/vnd.github+json',
      '-H',
      'X-GitHub-Api-Version: 2022-11-28'
    ]
    if (req.etag) {
      args.push('-H', `If-None-Match: ${req.etag}`)
    }
    args.push(req.path)

    let input: string | undefined
    if (req.body !== undefined) {
      args.push('--input', '-')
      input = JSON.stringify(req.body)
    }

    let res: ExecFileResult
    try {
      res = await this.execFileImpl(this.ghBinary, args, {
        env: this.env,
        signal,
        input
      })
    } catch (err) {
      if (err instanceof GhTransportError) throw err
      if (signal?.aborted) {
        throw new GhTransportError('aborted', 'gh api aborted')
      }
      throw new GhTransportError('spawn', err instanceof Error ? err.message : String(err))
    }

    if (res.code === 'ENOENT') {
      throw new GhTransportError('spawn', `GitHub CLI '${this.ghBinary}' is not installed`)
    }

    // Parse stdout regardless of exit code because `gh api` exits non-zero on 304 and 4xx
    if (res.stdout && res.stdout.includes('HTTP/')) {
      return parseIncludeOutput(res.stdout)
    }

    if (res.exitCode !== 0) {
      throw new GhTransportError(
        'parse',
        `gh api failed (exit ${res.exitCode}): ${res.stderr.trim() || 'no HTTP response'}`
      )
    }

    return parseIncludeOutput(res.stdout)
  }

  async authStatus(): Promise<GhAuthStatus> {
    let res: ExecFileResult
    try {
      res = await this.execFileImpl(
        this.ghBinary,
        ['auth', 'status', '--hostname', 'github.com'],
        { env: this.env, timeout: 10_000 }
      )
    } catch (err) {
      return {
        installed: false,
        ok: false,
        detail: err instanceof Error ? err.message : String(err)
      }
    }

    if (res.code === 'ENOENT') {
      return {
        installed: false,
        ok: false,
        detail: `'${this.ghBinary}' binary not found on PATH`
      }
    }

    const combined = `${res.stdout}\n${res.stderr}`.trim()
    const acctMatch =
      /Logged in to github\.com\s+(?:account|as)\s+([A-Za-z0-9-]+)/i.exec(combined) ??
      /account\s+([A-Za-z0-9-]+)\s+\(/i.exec(combined)
    const account = acctMatch?.[1]

    if (res.exitCode === 0) {
      return {
        installed: true,
        ok: true,
        ...(account ? { account } : {}),
        detail: account ? `Authenticated as ${account}` : 'Authenticated to github.com'
      }
    }

    return {
      installed: true,
      ok: false,
      ...(account ? { account } : {}),
      detail: combined.split('\n')[0] || 'Not authenticated to github.com'
    }
  }
}

// ── In-Memory FakeGhTransport (for zero-token tests) ────────────────────

export interface FakeIssue {
  number: number
  title: string
  body: string
  user: { login: string; type: string }
  html_url: string
  state: 'open' | 'closed'
  labels: Array<{ name: string }>
  pull_request?: Record<string, unknown>
}

export interface FakeIssueEvent {
  id: number
  event: string
  actor: { login: string; type: string }
  label?: { name: string }
  created_at: string
  issue: FakeIssue
}

export interface FakeComment {
  id: number
  issueNumber: number
  body: string
  user: { login: string; type: string }
  created_at: string
  issue_url: string
  html_url: string
}

export interface FakePullRequest {
  number: number
  title: string
  body: string
  draft: boolean
  head: { ref: string; label: string }
  base: { ref: string }
  html_url: string
  state: 'open' | 'closed'
}

export interface RecordedGhCall {
  method: GhRequest['method']
  path: string
  etag?: string
  body?: unknown
}

export class FakeGhTransport implements GhTransport {
  readonly calls: RecordedGhCall[] = []
  private readonly issues = new Map<string, Map<number, FakeIssue>>()
  private readonly events = new Map<string, FakeIssueEvent[]>()
  private readonly comments = new Map<string, FakeComment[]>()
  private readonly pulls = new Map<string, FakePullRequest[]>()
  private readonly defaultBranches = new Map<string, string>()
  private readonly versions = new Map<string, number>()

  private nextEventId = 1000
  private nextCommentId = 2000
  private nextPrNumber = 100

  private authOk = true
  private authInstalled = true
  private authLogin = 'alice'
  private authDetail = 'Authenticated as alice'
  private nextFailure: { status: number; headers?: Record<string, string>; body?: unknown } | null =
    null
  private rateLimited: { resetEpoch?: number; retryAfter?: number } | null = null
  private pollIntervalHeader: number | null = null

  constructor(opts?: { login?: string; defaultBranch?: string }) {
    if (opts?.login) {
      this.authLogin = opts.login
      this.authDetail = `Authenticated as ${opts.login}`
    }
    if (opts?.defaultBranch) {
      this.defaultBranches.set('*', opts.defaultBranch)
    }
  }

  setAuth(ok: boolean, login?: string, installed = true): void {
    this.authOk = ok
    this.authInstalled = installed
    if (login !== undefined) this.authLogin = login
    this.authDetail = !installed
      ? 'gh not installed'
      : ok
        ? `Authenticated as ${this.authLogin}`
        : 'Not authenticated'
  }

  setDefaultBranch(repo: string, branch: string): void {
    this.defaultBranches.set(repo, branch)
  }

  setPollIntervalHeader(seconds: number | null): void {
    this.pollIntervalHeader = seconds
  }

  failNext(status: number, headers?: Record<string, string>, body?: unknown): void {
    this.nextFailure = { status, headers, body }
  }

  setRateLimited(opts: { resetEpoch?: number; retryAfter?: number } | null): void {
    this.rateLimited = opts
  }

  private bumpVersion(key: string): string {
    const v = (this.versions.get(key) ?? 0) + 1
    this.versions.set(key, v)
    return `W/"v${v}"`
  }

  private getVersionEtag(key: string): string {
    const v = this.versions.get(key) ?? 0
    return `W/"v${v}"`
  }

  addIssue(
    repo: string,
    opts: {
      number: number
      title: string
      body?: string
      author?: string
      authorType?: string
      isPullRequest?: boolean
      state?: 'open' | 'closed'
      labels?: string[]
    }
  ): FakeIssue {
    let map = this.issues.get(repo)
    if (!map) {
      map = new Map()
      this.issues.set(repo, map)
    }
    const issue: FakeIssue = {
      number: opts.number,
      title: opts.title,
      body: opts.body ?? '',
      user: { login: opts.author ?? this.authLogin, type: opts.authorType ?? 'User' },
      html_url: `https://github.com/${repo}/${opts.isPullRequest ? 'pull' : 'issues'}/${opts.number}`,
      state: opts.state ?? 'open',
      labels: (opts.labels ?? []).map((name) => ({ name })),
      ...(opts.isPullRequest ? { pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${opts.number}` } } : {})
    }
    map.set(opts.number, issue)
    return issue
  }

  deleteIssue(repo: string, issueNumber: number): void {
    this.issues.get(repo)?.delete(issueNumber)
  }

  addLabelEvent(
    repo: string,
    opts: {
      id?: number
      issueNumber: number
      label: string
      actor: string
      actorType?: string
      createdAt?: string
      event?: string
    }
  ): FakeIssueEvent {
    const issue =
      this.issues.get(repo)?.get(opts.issueNumber) ??
      this.addIssue(repo, { number: opts.issueNumber, title: `Issue ${opts.issueNumber}` })
    const eventType = opts.event ?? 'labeled'
    if (eventType === 'labeled') {
      if (!issue.labels.some((l) => l.name === opts.label)) {
        issue.labels.push({ name: opts.label })
      }
    } else if (eventType === 'unlabeled') {
      issue.labels = issue.labels.filter((l) => l.name !== opts.label)
    }
    const ev: FakeIssueEvent = {
      id: opts.id ?? ++this.nextEventId,
      event: eventType,
      actor: { login: opts.actor, type: opts.actorType ?? 'User' },
      label: { name: opts.label },
      created_at: opts.createdAt ?? new Date().toISOString(),
      issue
    }
    const list = this.events.get(repo) ?? []
    list.push(ev)
    this.events.set(repo, list)
    this.bumpVersion(`${repo}:events`)
    return ev
  }

  addComment(
    repo: string,
    opts: {
      id?: number
      issueNumber: number
      body: string
      actor?: string
      actorType?: string
      createdAt?: string
      isPullRequest?: boolean
    }
  ): FakeComment {
    const existingIssue = this.issues.get(repo)?.get(opts.issueNumber)
    const isPr = opts.isPullRequest ?? Boolean(existingIssue?.pull_request)
    const id = opts.id ?? ++this.nextCommentId
    const comment: FakeComment = {
      id,
      issueNumber: opts.issueNumber,
      body: opts.body,
      user: { login: opts.actor ?? this.authLogin, type: opts.actorType ?? 'User' },
      created_at: opts.createdAt ?? new Date().toISOString(),
      issue_url: `https://api.github.com/repos/${repo}/issues/${opts.issueNumber}`,
      html_url: `https://github.com/${repo}/${isPr ? 'pull' : 'issues'}/${opts.issueNumber}#issuecomment-${id}`
    }
    const list = this.comments.get(repo) ?? []
    list.push(comment)
    this.comments.set(repo, list)
    this.bumpVersion(`${repo}:comments`)
    return comment
  }

  getComments(repo: string, issueNumber?: number): FakeComment[] {
    const list = this.comments.get(repo) ?? []
    return issueNumber === undefined ? [...list] : list.filter((c) => c.issueNumber === issueNumber)
  }

  getPulls(repo: string): FakePullRequest[] {
    return [...(this.pulls.get(repo) ?? [])]
  }

  async authStatus(): Promise<GhAuthStatus> {
    return {
      installed: this.authInstalled,
      ok: this.authOk,
      ...(this.authInstalled && this.authOk ? { account: this.authLogin } : {}),
      detail: this.authDetail
    }
  }

  async api(req: GhRequest, signal?: AbortSignal): Promise<GhResponse> {
    if (signal?.aborted) {
      throw new GhTransportError('aborted', 'FakeGhTransport aborted')
    }

    this.calls.push({
      method: req.method,
      path: req.path,
      ...(req.etag ? { etag: req.etag } : {}),
      ...(req.body !== undefined ? { body: req.body } : {})
    })

    if (this.nextFailure) {
      const f = this.nextFailure
      this.nextFailure = null
      return {
        status: f.status,
        headers: f.headers ?? {},
        json: f.body ?? { message: `Forced error ${f.status}` }
      }
    }

    if (!this.authOk) {
      return {
        status: 401,
        headers: {},
        json: { message: 'Bad credentials' }
      }
    }

    if (this.rateLimited) {
      const headers: Record<string, string> = { 'x-ratelimit-remaining': '0' }
      if (this.rateLimited.retryAfter !== undefined) {
        headers['retry-after'] = String(this.rateLimited.retryAfter)
      }
      if (this.rateLimited.resetEpoch !== undefined) {
        headers['x-ratelimit-reset'] = String(this.rateLimited.resetEpoch)
      }
      return {
        status: 429,
        headers,
        json: { message: 'API rate limit exceeded' }
      }
    }

    const baseHeaders: Record<string, string> = { 'x-ratelimit-remaining': '4999' }
    if (this.pollIntervalHeader !== null) {
      baseHeaders['x-poll-interval'] = String(this.pollIntervalHeader)
    }

    // Parse path + query
    const url = new URL(req.path, 'https://api.github.com')
    const pathname = url.pathname
    const page = Math.max(1, parseInt(url.searchParams.get('page') ?? '1', 10) || 1)
    const perPage = Math.max(1, parseInt(url.searchParams.get('per_page') ?? '100', 10) || 100)

    const paginate = <T>(items: T[], basePath: string): { slice: T[]; link?: Record<string, string> } => {
      const start = (page - 1) * perPage
      const slice = items.slice(start, start + perPage)
      const hasNext = start + perPage < items.length
      if (!hasNext) return { slice }
      const nextParams = new URLSearchParams(url.searchParams)
      nextParams.set('page', String(page + 1))
      const nextUrl = `${basePath}?${nextParams.toString()}`
      return { slice, link: { next: nextUrl } }
    }

    // GET /user
    if (req.method === 'GET' && pathname === '/user') {
      return { status: 200, headers: baseHeaders, json: { login: this.authLogin, type: 'User' } }
    }

    // Match /repos/{owner}/{name}...
    const repoMatch = /^\/repos\/([^/]+)\/([^/]+)(\/.*)?$/.exec(pathname)
    if (!repoMatch) {
      return { status: 404, headers: baseHeaders, json: { message: 'Not Found' } }
    }
    const repo = `${repoMatch[1]}/${repoMatch[2]}`
    const sub = repoMatch[3] ?? ''

    // GET /repos/{o}/{r}
    if (req.method === 'GET' && sub === '') {
      const def = this.defaultBranches.get(repo) ?? this.defaultBranches.get('*') ?? 'main'
      return { status: 200, headers: baseHeaders, json: { full_name: repo, default_branch: def } }
    }

    // GET /repos/{o}/{r}/issues/events
    if (req.method === 'GET' && sub === '/issues/events') {
      const etag = this.getVersionEtag(`${repo}:events`)
      if (page === 1 && req.etag && req.etag === etag) {
        return { status: 304, etag, headers: { ...baseHeaders, etag }, json: null }
      }
      const sorted = [...(this.events.get(repo) ?? [])].sort((a, b) => b.id - a.id)
      const { slice, link } = paginate(sorted, pathname)
      return {
        status: 200,
        etag,
        headers: { ...baseHeaders, etag },
        json: slice,
        ...(link ? { link } : {})
      }
    }

    // GET /repos/{o}/{r}/issues/events/{id}
    const singleEventMatch = /^\/issues\/events\/(\d+)$/.exec(sub)
    if (req.method === 'GET' && singleEventMatch) {
      const id = parseInt(singleEventMatch[1]!, 10)
      const ev = (this.events.get(repo) ?? []).find((e) => e.id === id)
      if (!ev) return { status: 404, headers: baseHeaders, json: { message: 'Not Found' } }
      return { status: 200, headers: baseHeaders, json: ev }
    }

    // GET /repos/{o}/{r}/issues/comments
    if (req.method === 'GET' && sub === '/issues/comments') {
      const etag = this.getVersionEtag(`${repo}:comments`)
      if (page === 1 && req.etag && req.etag === etag) {
        return { status: 304, etag, headers: { ...baseHeaders, etag }, json: null }
      }
      const sorted = [...(this.comments.get(repo) ?? [])].sort((a, b) => b.id - a.id)
      const { slice, link } = paginate(sorted, pathname)
      return {
        status: 200,
        etag,
        headers: { ...baseHeaders, etag },
        json: slice,
        ...(link ? { link } : {})
      }
    }

    // GET / PATCH / DELETE /repos/{o}/{r}/issues/comments/{id}
    const singleCommentMatch = /^\/issues\/comments\/(\d+)$/.exec(sub)
    if (singleCommentMatch) {
      const id = parseInt(singleCommentMatch[1]!, 10)
      const list = this.comments.get(repo) ?? []
      const idx = list.findIndex((c) => c.id === id)
      if (idx < 0) return { status: 404, headers: baseHeaders, json: { message: 'Not Found' } }
      if (req.method === 'GET') {
        return { status: 200, headers: baseHeaders, json: list[idx]! }
      }
      if (req.method === 'PATCH') {
        const body = (req.body as { body?: string })?.body ?? ''
        list[idx] = { ...list[idx]!, body }
        this.bumpVersion(`${repo}:comments`)
        return { status: 200, headers: baseHeaders, json: list[idx]! }
      }
      if (req.method === 'DELETE') {
        list.splice(idx, 1)
        this.bumpVersion(`${repo}:comments`)
        return { status: 204, headers: baseHeaders, json: null }
      }
    }

    // GET /repos/{o}/{r}/issues/{n}
    const issueMatch = /^\/issues\/(\d+)$/.exec(sub)
    if (req.method === 'GET' && issueMatch) {
      const num = parseInt(issueMatch[1]!, 10)
      const issue = this.issues.get(repo)?.get(num)
      if (!issue) return { status: 404, headers: baseHeaders, json: { message: 'Not Found' } }
      return { status: 200, headers: baseHeaders, json: issue }
    }

    // GET / POST /repos/{o}/{r}/issues/{n}/comments
    const issueCommentsMatch = /^\/issues\/(\d+)\/comments$/.exec(sub)
    if (issueCommentsMatch) {
      const num = parseInt(issueCommentsMatch[1]!, 10)
      const issueExists =
        this.issues.get(repo)?.has(num) ||
        (this.pulls.get(repo) ?? []).some((p) => p.number === num)
      if (!issueExists) {
        return { status: 404, headers: baseHeaders, json: { message: 'Not Found' } }
      }
      if (req.method === 'GET') {
        const filtered = (this.comments.get(repo) ?? [])
          .filter((c) => c.issueNumber === num)
          .sort((a, b) => a.id - b.id)
        const { slice, link } = paginate(filtered, pathname)
        return {
          status: 200,
          headers: baseHeaders,
          json: slice,
          ...(link ? { link } : {})
        }
      }
      if (req.method === 'POST') {
        const body = (req.body as { body?: string })?.body ?? ''
        const created = this.addComment(repo, {
          issueNumber: num,
          body,
          actor: this.authLogin
        })
        return { status: 201, headers: baseHeaders, json: created }
      }
    }

    // GET /repos/{o}/{r}/issues/{n}/events
    const issueEventsMatch = /^\/issues\/(\d+)\/events$/.exec(sub)
    if (req.method === 'GET' && issueEventsMatch) {
      const num = parseInt(issueEventsMatch[1]!, 10)
      const filtered = (this.events.get(repo) ?? [])
        .filter((e) => e.issue.number === num)
        .sort((a, b) => a.id - b.id)
      const { slice, link } = paginate(filtered, pathname)
      return {
        status: 200,
        headers: baseHeaders,
        json: slice,
        ...(link ? { link } : {})
      }
    }

    // GET / POST /repos/{o}/{r}/pulls
    if (sub === '/pulls') {
      if (req.method === 'GET') {
        const headParam = url.searchParams.get('head')
        let list = [...(this.pulls.get(repo) ?? [])]
        if (headParam) {
          const branch = headParam.includes(':') ? headParam.split(':').slice(1).join(':') : headParam
          list = list.filter((p) => p.head.ref === branch || p.head.label === headParam)
        }
        return { status: 200, headers: baseHeaders, json: list }
      }
      if (req.method === 'POST') {
        const b = req.body as { title: string; body?: string; head: string; base: string; draft?: boolean }
        const num = ++this.nextPrNumber
        const owner = repo.split('/')[0]!
        const pr: FakePullRequest = {
          number: num,
          title: b.title,
          body: b.body ?? '',
          draft: Boolean(b.draft),
          head: { ref: b.head, label: `${owner}:${b.head}` },
          base: { ref: b.base },
          html_url: `https://github.com/${repo}/pull/${num}`,
          state: 'open'
        }
        const list = this.pulls.get(repo) ?? []
        list.push(pr)
        this.pulls.set(repo, list)
        return { status: 201, headers: baseHeaders, json: pr }
      }
    }

    return { status: 404, headers: baseHeaders, json: { message: `Unhandled fake route ${req.method} ${req.path}` } }
  }
}
