import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  FakeProvider,
  type CliRunRequest,
  type CliRunResult,
  type FakeStep
} from '@iserter/cli-agents'
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from 'playwright'
import { afterAll, expect } from 'vitest'
import { computeRepoId, getSmartFlowsHomeDir } from '../../src/engine/utils'
import { SmartFlowsEngine } from '../../src/engine/workflows'
import {
  startSmartFlowsServer,
  type CreateSmartFlowsAppOptions,
  type RunningSmartFlowsServer
} from '../../src/server/app'

const WEB_BUNDLE = path.resolve(import.meta.dirname, '../../dist/web')
const CHROME_ENV = 'SMARTFLOWS_TEST_CHROME'

// ── Agents ─────────────────────────────────────────────────────────────

export const PLAN_MARKDOWN = `# Plan

${[
  'Problem & Constraints',
  'Existing Repo Primitives to Reuse',
  'Proposed Architecture & Data Flow',
  'Edge Cases & Failure Modes',
  'Security & Policy Guardrails',
  'Verification Strategy',
  'Explicit Non-Goals'
]
  .map((h) => `## ${h}\nWritten by a fake agent.`)
  .join('\n\n')}
`

const REVIEW = {
  summary: 'Looks good',
  findings: [],
  factChecks: [],
  mustAdoptIdeas: [],
  designForks: []
}

export type AgentRunKind = 'clarify' | 'propose' | 'review' | 'other'

function kindOf(prompt: string): AgentRunKind {
  if (prompt.includes('You are authoring Plan Proposal')) return 'propose'
  if (prompt.includes('You are conducting Cross-Review')) return 'review'
  if (prompt.includes('Determine ONLY whether there are critical')) return 'clarify'
  return 'other'
}

const DEFAULT_OUTPUT: Record<AgentRunKind, unknown> = {
  clarify: { questions: [] },
  propose: PLAN_MARKDOWN,
  review: REVIEW,
  other: undefined
}

export interface HeldRun {
  kind: AgentRunKind
  prompt: string
  settled: boolean
  release(step?: FakeStep): void
  fail(message: string): void
  /** Writes output, as a working agent does. */
  say(text: string): void
}

/** Fakes for every provider. Each run waits until the test releases it. */
export class HeldAgents {
  readonly runs: HeldRun[] = []
  /** When true, runs answer at once. */
  auto = false

  private async run(req: CliRunRequest): Promise<CliRunResult> {
    const kind = kindOf(req.prompt)
    const step = await new Promise<FakeStep>((resolve) => {
      const settle = (answer: FakeStep): void => {
        held.settled = true
        resolve(answer)
      }
      const held: HeldRun = {
        kind,
        prompt: req.prompt,
        settled: false,
        say: (text) => req.onEvent({ kind: 'thinking', text }),
        release: (answer) => settle(answer ?? { output: DEFAULT_OUTPUT[kind] }),
        fail: (message) =>
          settle({ error: { code: 'subprocess-crashed', message }, exitCode: 1 } as FakeStep)
      }
      this.runs.push(held)
      const onAbort = (): void =>
        settle({ error: { code: 'cancelled', message: 'Cancelled' }, exitCode: 130 } as FakeStep)
      if (req.signal.aborted) onAbort()
      else req.signal.addEventListener('abort', onAbort, { once: true })
      if (this.auto) held.release()
    })
    return new FakeProvider([step]).run(req)
  }

  registry(): CliAgentRegistry {
    const provider = (): FakeProvider => {
      const fake = new FakeProvider([])
      fake.run = (req) => this.run(req)
      return fake
    }
    return new CliAgentRegistry({
      'claude-code': provider(),
      antigravity: provider(),
      codex: provider(),
      opencode: provider(),
      fake: provider()
    })
  }

  count(kind: AgentRunKind): number {
    return this.runs.filter((r) => r.kind === kind).length
  }

  /** Waits until exactly `n` runs of this kind are waiting, and returns them. */
  async waiting(kind: AgentRunKind, n: number): Promise<HeldRun[]> {
    const open = (): HeldRun[] => this.runs.filter((r) => r.kind === kind && !r.settled)
    await expect.poll(() => open().length, { timeout: 15_000 }).toBe(n)
    return open()
  }

  releaseAll(): void {
    this.auto = true
    for (const run of this.runs) if (!run.settled) run.release()
  }
}

// ── Network between browser and server ─────────────────────────────────

export interface NetworkRule {
  /** How many requests it has caught. */
  readonly hits: number
  /** Ends the rule. Delayed requests continue. */
  stop(): void
}

/**
 * A reverse proxy. Unlike routes of the browser, it also sees what a SharedWorker requests,
 * and it can outlive a server restart.
 */
class Network {
  readonly requests: string[] = []
  /** `STATUS METHOD /path` of every answer from the server. */
  readonly answers: string[] = []
  openEventStreams = 0
  target = 0
  private readonly rules = new Set<{
    pattern: RegExp
    hits: number
    act: (res: http.ServerResponse, forward: () => void) => void
  }>()
  private readonly server = http.createServer((req, res) => this.handle(req, res))

  async listen(): Promise<number> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    return (this.server.address() as AddressInfo).port
  }

  async close(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  countAnswers(pattern: RegExp): number {
    return this.answers.filter((line) => pattern.test(line)).length
  }

  private handle(req: http.IncomingMessage, res: http.ServerResponse): void {
    const line = `${req.method} ${req.url}`
    this.requests.push(line)
    const forward = (): void => {
      if (res.destroyed) return
      const isStream = req.url === '/api/events'
      const upstream = http.request(
        { host: '127.0.0.1', port: this.target, method: req.method, path: req.url, headers: req.headers },
        (answer) => {
          this.answers.push(`${answer.statusCode} ${line}`)
          if (isStream && answer.statusCode === 200) {
            this.openEventStreams++
            answer.once('close', () => this.openEventStreams--)
          }
          res.writeHead(answer.statusCode ?? 502, answer.headers)
          res.flushHeaders()
          answer.on('error', () => res.destroy())
          answer.pipe(res)
        }
      )
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502)
        res.end()
      })
      res.on('close', () => upstream.destroy())
      req.pipe(upstream)
    }
    const rule = [...this.rules].find((r) => r.pattern.test(line))
    if (!rule) return forward()
    rule.hits++
    rule.act(res, forward)
  }

  /** Holds requests whose `METHOD /path` matches, until the rule stops. */
  delay(pattern: RegExp): NetworkRule {
    const waiting: Array<() => void> = []
    const rule = { pattern, hits: 0, act: (_: unknown, forward: () => void) => void waiting.push(forward) }
    this.rules.add(rule)
    return {
      get hits() {
        return rule.hits
      },
      stop: () => {
        this.rules.delete(rule)
        for (const forward of waiting.splice(0)) forward()
      }
    }
  }

  fail(pattern: RegExp, status = 500, body: object = { ok: false, error: 'Simulated failure' }): NetworkRule {
    const rule = {
      pattern,
      hits: 0,
      act: (res: http.ServerResponse) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
    }
    this.rules.add(rule)
    return {
      get hits() {
        return rule.hits
      },
      stop: () => void this.rules.delete(rule)
    }
  }
}

// ── Browser ────────────────────────────────────────────────────────────

let browserPromise: Promise<Browser> | undefined

function getBrowser(): Promise<Browser> {
  const executablePath = process.env[CHROME_ENV] || undefined
  browserPromise ??= chromium.launch({ executablePath }).catch((err: Error) => {
    throw new Error(
      `No browser could be started. Run \`pnpm exec playwright install chromium\`, or set ${CHROME_ENV} to the path of an installed Chrome.\n${err.message}`
    )
  })
  return browserPromise
}

afterAll(async () => {
  const browser = await browserPromise?.catch(() => null)
  browserPromise = undefined
  await browser?.close()
})

export interface TabOptions {
  /** Hash route. Default: Home of the first repository. */
  hash?: string
  /** The page gets no live events and no focus, like a tab that went stale. */
  stale?: boolean
  noSharedWorker?: boolean
  /** Do not wait for the page to load. */
  background?: boolean
}

function goStale(): void {
  // Neither a stream nor a worker ever delivers anything.
  const silent = class extends EventTarget {
    readyState = 1
    onerror = null
    port = Object.assign(new EventTarget(), { postMessage() {}, start() {}, close() {}, onmessage: null })
    close(): void {}
  }
  Object.assign(window, { EventSource: silent, SharedWorker: silent })
  for (const type of ['focus', 'pageshow', 'visibilitychange']) {
    window.addEventListener(type, (e) => e.target === window && e.stopImmediatePropagation(), true)
  }
}

// ── Harness ────────────────────────────────────────────────────────────

export interface TestRepo {
  id: string
  name: string
  dir: string
}

export interface HarnessOptions {
  /** `smartflows.json` of both repositories. Default: planning without the Clarify Gate. */
  config?: Record<string, unknown>
  server?: Partial<CreateSmartFlowsAppOptions>
}

export const NO_CLARIFY = {
  version: 1,
  preset: 'plan-standard',
  planning: { clarify: { enabled: false, agent: 'claude-opus' } }
}

function createRepo(dir: string, config: object): void {
  const git = (...args: string[]): void => {
    execFileSync('git', args, { cwd: dir, stdio: 'ignore' })
  }
  fs.mkdirSync(dir, { recursive: true })
  git('init', '-b', 'main')
  git('config', 'user.email', 'test@smartflows.local')
  git('config', 'user.name', 'SmartFlows Test')
  fs.writeFileSync(path.join(dir, 'README.md'), '# Sample\n')
  fs.writeFileSync(path.join(dir, 'smartflows.json'), `${JSON.stringify(config, null, 2)}\n`)
  git('add', '.')
  git('commit', '-m', 'initial')
}

export class Harness {
  readonly agents = new HeldAgents()
  readonly net = new Network()
  readonly homeDir: string
  alpha!: TestRepo
  beta!: TestRepo
  origin = ''
  private readonly previousHome = process.env.SMARTFLOWS_HOME
  private server!: RunningSmartFlowsServer
  private context!: BrowserContext

  private constructor(
    readonly root: string,
    private readonly opts: HarnessOptions
  ) {
    this.homeDir = path.join(root, 'home')
  }

  static async start(opts: HarnessOptions = {}): Promise<Harness> {
    // Resolved, because the temporary directory is a link on macOS.
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-browser-')))
    const h = new Harness(root, opts)
    try {
      await h.boot()
      return h
    } catch (err) {
      await h.stop()
      throw err
    }
  }

  private async boot(): Promise<void> {
    process.env.SMARTFLOWS_HOME = this.homeDir
    if (path.resolve(getSmartFlowsHomeDir()) === path.join(os.homedir(), '.smartflows')) {
      throw new Error('The browser tests must not use the real ~/.smartflows.')
    }
    if (!fs.existsSync(path.join(WEB_BUNDLE, 'index.html'))) {
      throw new Error('The web bundle is missing. Run `pnpm test:browser`, which builds it first.')
    }
    const browser = await getBrowser()
    this.alpha = this.addRepo('alpha')
    this.beta = this.addRepo('beta')
    const port = await this.net.listen()
    this.origin = `http://127.0.0.1:${port}`
    await this.startServer()
    await this.api('POST', '/api/projects', { path: this.beta.dir })
    this.context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
    this.context.setDefaultTimeout(10_000)
  }

  addRepo(name: string): TestRepo {
    const dir = path.join(this.root, name)
    createRepo(dir, this.opts.config ?? NO_CLARIFY)
    return { id: computeRepoId(dir), name, dir }
  }

  private async startServer(): Promise<void> {
    this.server = await startSmartFlowsServer({
      defaultRepoRoot: this.alpha.dir,
      port: 0,
      allowedHosts: [new URL(this.origin).host],
      homeDir: this.homeDir,
      registry: this.agents.registry(),
      staticWebDir: WEB_BUNDLE,
      ghAuthProbe: async () => ({ installed: true, ok: true, detail: 'Fake' }),
      headlessProbe: async () => ({
        platform: 'darwin',
        isHeadless: false,
        hasDbusSession: true,
        underSystemd: false
      }),
      ...this.opts.server
    })
    this.net.target = this.server.port
  }

  get token(): string {
    return this.server.bootstrapToken
  }

  /** With `newToken`, every session is expired afterwards. */
  async restartServer(opts: { newToken?: boolean } = {}): Promise<void> {
    await this.server.close()
    if (opts.newToken) fs.rmSync(path.join(this.homeDir, 'server.token'))
    await this.startServer()
  }

  async stop(): Promise<void> {
    this.agents.releaseAll()
    await this.context?.close().catch(() => {})
    await this.server?.close().catch(() => {})
    if (this.origin) await this.net.close().catch(() => {})
    if (this.previousHome === undefined) delete process.env.SMARTFLOWS_HOME
    else process.env.SMARTFLOWS_HOME = this.previousHome
    fs.rmSync(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }

  // ── API and disk ─────────────────────────────────────────────────────

  /** Goes to the server directly, so rules and counts of the network do not see it. */
  async api<T = any>(method: string, url: string, body?: object): Promise<T> {
    const res = await fetch(`http://127.0.0.1:${this.server.port}${url}`, {
      method,
      headers: { Authorization: `Bearer ${this.token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    const json = (await res.json()) as T & { ok?: boolean }
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${JSON.stringify(json)}`)
    return json
  }

  createTask(repo: TestRepo, slug: string, brief = `# ${slug}\n`): Promise<unknown> {
    return this.api('POST', '/api/tasks', { projectId: repo.id, slug, briefContent: brief })
  }

  action(repo: TestRepo, slug: string, action: string, payload: object = {}): Promise<unknown> {
    return this.api('POST', `/api/tasks/${slug}/actions/${action}`, { ...payload, projectId: repo.id })
  }

  taskDir(repo: TestRepo, slug: string): string {
    return path.join(repo.dir, 'tasks', slug)
  }

  /** What `smartflows --direct` runs in its own process: an engine unknown to the server. */
  directEngine(repo: TestRepo): SmartFlowsEngine {
    return new SmartFlowsEngine({
      repoRoot: repo.dir,
      homeDir: this.homeDir,
      registry: this.agents.registry(),
      lockDir: path.join(this.homeDir, 'locks'),
      workRootDir: path.join(this.homeDir, 'work')
    })
  }

  // ── Tabs ─────────────────────────────────────────────────────────────

  home(repo: TestRepo): string {
    return `#/p/${encodeURIComponent(repo.id)}`
  }

  task(repo: TestRepo, slug: string): string {
    return `${this.home(repo)}/t/${slug}`
  }

  /** Signs in through the bootstrap URL, like a user. Later tabs reuse the session. */
  async signIn(): Promise<Page> {
    const page = await this.context.newPage()
    await page.goto(`${this.origin}/#token=${this.token}`)
    await page.getByRole('heading', { name: this.alpha.name }).waitFor()
    return page
  }

  /** The session without a page, so a test can count every page itself. */
  async signInQuietly(): Promise<void> {
    await this.context.request.post(`${this.origin}/api/session`, { data: { token: this.token } })
  }

  async openTab(opts: TabOptions = {}): Promise<Page> {
    const page = await this.context.newPage()
    if (opts.stale) await page.addInitScript(goStale)
    if (opts.noSharedWorker) {
      await page.addInitScript(() => {
        delete (window as { SharedWorker?: unknown }).SharedWorker
      })
    }
    const loaded = page.goto(`${this.origin}/${opts.hash ?? this.home(this.alpha)}`)
    if (opts.background) loaded.catch(() => {})
    else await loaded
    return page
  }

  /** Changes the route like a link does, without loading the page again. */
  async goTo(page: Page, hash: string): Promise<void> {
    await page.evaluate((next) => {
      window.location.hash = next
    }, hash)
  }
}

/** Headless pages always say that they are visible, so a test has to say otherwise. */
export async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state })
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
  }, visible ? 'visible' : 'hidden')
}

export async function focusWindow(page: Page): Promise<void> {
  await page.evaluate(() => void window.dispatchEvent(new Event('focus')))
}

// ── Assertions and places on the page ──────────────────────────────────

export async function expectVisible(locator: Locator, timeout = 5_000): Promise<void> {
  // Unlike `isVisible`, this also gives up on a page that never gets its first answer.
  await locator.first().waitFor({ state: 'visible', timeout })
}

export async function expectGone(locator: Locator, timeout = 5_000): Promise<void> {
  await expect
    .poll(() => locator.count(), { timeout, interval: 30, message: `${locator} is gone` })
    .toBe(0)
}

export const ui = {
  main: (page: Page) => page.locator('main'),
  sidebar: (page: Page) => page.getByRole('complementary', { name: 'Workspace navigation' }),
  sidebarTask: (page: Page, slug: string) =>
    ui.sidebar(page).getByRole('button', { name: slug, exact: true }),
  /** The row of a task in the list of all tasks. */
  row: (page: Page, slug: string) =>
    page
      .getByRole('region', { name: 'All tasks', exact: true })
      .locator('div.flex-wrap', { has: page.getByRole('button', { name: slug, exact: true }) })
      .first(),
  button: (page: Page, name: string | RegExp) =>
    page.locator('main').getByRole('button', { name, ...(typeof name === 'string' ? { exact: true } : {}) }),
  dialog: (page: Page) => page.getByRole('dialog'),
  loadingBar: (page: Page) => page.locator('header .animate-pulse.bg-accent')
}
