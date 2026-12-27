import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterAll, afterEach, beforeAll, beforeEach, vi } from 'vitest'
import {
  createFakeSandboxDriver,
  fakeAgentResult,
  type FakeExecContext,
  type FakeExecOutcome,
  type FakeSandboxDriver
} from '../../../sandbox/drivers/fake'
import type { GuestAgentRequest, GuestRequest } from '../../../sandbox/protocol'
import { createSandboxedRegistry } from '../../../sandbox/sandboxedProvider'
import { SecretPayload, type CredentialBridge, type SandboxSpec } from '../../../sandbox/types'
import type { TaskGraphArtifact, SubtaskNode } from '../../../schemas/artifacts'
import type { AgentConfig, ReviewPassConfig } from '../../../schemas/config'
import type { CodeFinding, CodeFindingsLedgerEntry } from '../../../schemas/implementation'
import { resolveEffectiveConfig } from '../../../schemas/presets'
import { computeRepoId, sha256Text } from '../../utils'
import type { SmartFlowsLiveEvent } from '../../workflows'
import { createReviewInvoker, verifyCodeFindingsLedger } from '../codeReview'
import type { ReviewRequest, RunContext, WorkItem } from '../contracts'
import { HardenedGit } from '../gitPlumbing'
import { loadImplementationRecords, writeImplementationRecord, type RecordDraft } from '../records'
import { evaluateImplementationState } from '../state'

export let tmp: string
export let repo: string
export let taskDir: string

const PLAN = '# Plan\n\nBuild it.\n'

export function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe']
  }).trim()
}

export function put(file: string, content: string, root = repo): void {
  const abs = path.join(root, file)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
}

export function installReviewFixture(): void {
  /** Copied for each test, which is much faster than running git again. */
  let template: string
  const isolateGit = (home: string): void => {
    vi.stubEnv('HOME', home)
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  }
  beforeAll(() => {
    template = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-review-repo-'))
    isolateGit(path.join(template, 'home'))
    const git = (...args: string[]) => sh(args, template)
    git('init', '-q', '-b', 'main')
    git('config', 'user.name', 'Test')
    git('config', 'user.email', 'test@localhost')
    put('src/a.ts', 'one\ntwo\n', template)
    put('src/old.ts', 'old\n', template)
    put('CLAUDE.md', 'base rules\n', template)
    put('hooks/pre-commit', 'base hook\n', template)
    git('add', '-A')
    git('commit', '-qm', 'base')
    vi.unstubAllEnvs()
  })
  afterAll(() => fs.rmSync(template, { recursive: true, force: true }))
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-review-')))
    repo = path.join(tmp, 'repo')
    taskDir = path.join(repo, 'tasks', 'demo')
    isolateGit(path.join(tmp, 'home'))
    fs.cpSync(template, repo, { recursive: true })
    put('02-master-plan.md', PLAN, taskDir)
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
}

const agent = (
  provider: AgentConfig['provider'],
  family: AgentConfig['family'],
  model: string
): AgentConfig => ({ provider, family, model, effort: 'low', requireSubscriptionAuth: false })

/** Models equal agent IDs, so a script can tell who is asked. */
export const AGENTS: Record<string, AgentConfig> = {
  claude: agent('claude-code', 'anthropic', 'claude'),
  gemini: agent('antigravity', 'google', 'gemini'),
  grok: agent('opencode', 'other', 'grok'),
  open: agent('opencode', 'anthropic', 'open'),
  codex: agent('codex', 'openai', 'codex')
}

export const pass = (id: string, over: Partial<ReviewPassConfig> = {}): ReviewPassConfig => ({
  id,
  rubric: 'builtin:code-review',
  reviewers: 'different-family',
  count: 1,
  defaultReviseRounds: 1,
  ...over
})

export const finding = (over: Partial<CodeFinding> = {}): CodeFinding => ({
  id: 'X-F01',
  category: 'correctness',
  severity: 'MAJOR',
  title: 'Wrong result',
  evidence: 'It returns two.',
  suggestedFix: 'Return one.',
  anchor: { kind: 'code_location', file: 'src/a.ts', startLine: 1, endLine: 2 },
  ...over
})

export const answer = (findings: CodeFinding[] = [], over: Record<string, unknown> = {}) =>
  fakeAgentResult({
    structuredOutput: {
      approved: findings.length === 0,
      summary: 'Checked.',
      findings,
      nonBlockingNotes: [],
      ...over
    }
  })

export const agentError = (code: 'quota-exceeded' | 'subprocess-crashed' | 'rate-limited') =>
  fakeAgentResult({ exitCode: 1, error: { code, message: `${code} happened` } })

export interface Seen {
  spec: SandboxSpec
  request: Extract<GuestRequest, { op: 'agent' }>
  agent: GuestAgentRequest
  /** Files of the read-only context mount, by name. */
  context: Record<string, string>
  exec: FakeExecContext
}
export type Reviewer = (seen: Seen) => FakeExecOutcome | Promise<FakeExecOutcome>

export const says = (...args: Parameters<typeof answer>): Reviewer =>
  () => ({ frames: [answer(...args)] })
export const fails = (code: Parameters<typeof agentError>[0]): Reviewer =>
  () => ({ frames: [agentError(code)] })

const node = (id: string, wave: number): SubtaskNode => ({
  id,
  slug: id.toLowerCase(),
  title: `Subtask ${id}`,
  wave,
  isSharedContractWave0: false,
  dependsOn: [],
  ownedPaths: ['src/**'],
  verifyCommands: ['true'],
  specMarkdown: `Spec of ${id}.`
})

export interface SetupOptions {
  passes?: ReviewPassConfig[]
  integrationPasses?: ReviewPassConfig[]
  reviewers?: Record<string, Reviewer>
  loggedOut?: Array<AgentConfig['provider']>
  /** Set false for a registry that offers CLIs which cannot review. */
  reviewRegistry?: boolean
  driver?: FakeSandboxDriver
  createRegistry?: Parameters<typeof createReviewInvoker>[0]['createRegistry']
}

export async function setup(options: SetupOptions = {}) {
  const git = await HardenedGit.open(repo)
  const baseSha = sh(['rev-parse', 'HEAD'])
  const baseTreeSha = await git.treeOf(baseSha)
  const passes = options.passes ?? [pass('code')]
  const defaults = resolveEffectiveConfig({ version: 1 })
  const config = {
    ...defaults,
    agents: AGENTS,
    fallbacks: {},
    planning: {
      ...defaults.planning,
      proposals: { ...defaults.planning.proposals, agents: ['claude', 'gemini'] }
    },
    implementation: {
      ...defaults.implementation,
      enabled: true,
      codeReviewPasses: passes,
      integrationReviewPasses: options.integrationPasses ?? []
    }
  }
  const reviewers: Record<string, Reviewer> = { ...options.reviewers }
  const seen: Seen[] = []
  const driver = options.driver ?? createFakeSandboxDriver()
  driver.setScript(async (spec, _cmd, exec) => {
    const request = exec.request as Seen['request']
    const dir = spec.readOnlyMounts.find((m) => m.name === 'context')!.hostPath
    const context = Object.fromEntries(
      fs.readdirSync(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf-8')])
    )
    const call = { spec, request, agent: request.agent, context, exec }
    seen.push(call)
    return (reviewers[request.agent.model!] ?? says())(call)
  })

  const bridge: CredentialBridge = {
    stage: async ({ provider }) =>
      options.loggedOut?.includes(provider)
        ? { available: false, reason: 'missing', detail: 'No login.', remediation: 'Log in.' }
        : { available: true, payload: new SecretPayload('{"files":[],"env":{}}') },
    restage: async () => ({ available: false, reason: 'missing', detail: '', remediation: '' }),
    allowedHosts: () => ['vendor.example']
  }
  const host = new FakeProvider()
  const hostRegistry = new CliAgentRegistry({
    'claude-code': host, antigravity: host, codex: host, opencode: host
  })
  const events: SmartFlowsLiveEvent[] = []
  const workRootDir = path.join(tmp, 'work')
  let sessions = 0
  const invoker = createReviewInvoker({
    git,
    taskDir,
    config,
    trackedHooksDir: 'hooks',
    openSession: (request) =>
      driver.open({
        ...request,
        runId: 'run-01',
        sessionId: `s${++sessions}`,
        resources: { cpus: 1, memoryMb: 512, pids: 64 },
        image: null
      }),
    createRegistry:
      options.createRegistry ??
      ((openSession) =>
        createSandboxedRegistry({
          hostRegistry,
          bridge,
          openSession,
          ...(options.reviewRegistry === false ? {} : { phase: 'review' as const }),
          // Without a model, OpenCode logins are only checked when a run starts.
          detectionModels: { opencode: 'open' }
        })),
    onEvent: (e) => events.push(e),
    lockDir: path.join(tmp, 'locks'),
    workRootDir
  })

  const graph: TaskGraphArtifact = {
    version: 1,
    generatedAt: 'now',
    decomposerAgentId: 'a',
    approvedMasterSha256: 'x',
    autoSerializedOverlaps: [],
    subtasks: [node('T01', 0), node('T02', 0), node('T03', 1)]
  }
  const abort = new AbortController()
  const ctx: RunContext = {
    slug: 'demo',
    runId: 'run-01',
    graph,
    graphSha256: 'a'.repeat(64),
    masterSha256: sha256Text(PLAN),
    configHash: 'c'.repeat(64),
    baseSha,
    branch: 'smartflows/demo',
    unsandboxed: false,
    signal: abort.signal
  }
  const item = (scopeId: string): WorkItem => ({
    scopeId,
    kind: scopeId.startsWith('W') ? 'integration-fix' : 'subtask',
    wave: 0,
    title: `Subtask ${scopeId}`,
    specMarkdown: `Spec of ${scopeId}.`,
    ownedPaths: ['src/**'],
    verifyCommands: ['true'],
    subtaskSpecSha256: null,
    node: null
  })

  /** A tree with file contents replaced, removed (null) or linked. */
  const tree = (
    files: Record<string, string | null | { link: string }>,
    from = baseTreeSha
  ): Promise<string> =>
    git.editTree(from, () =>
      Object.entries(files).map(([file, content]) => {
        if (content === null) return [file, null]
        const link = typeof content !== 'string'
        const input = link ? content.link : content
        const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input })
        return [
          file,
          { mode: link ? '120000' : '100644', type: 'blob', sha: sha.toString().trim() }
        ]
      })
    )

  const build = async (treeSha: string, over: Partial<RecordDraft<'build'>> = {}) =>
    (
      await writeImplementationRecord(taskDir, 'build', {
        scopeId: 'T01',
        runId: 'run-01',
        cause: 'initial',
        status: 'completed',
        requestedAgentId: 'claude',
        agentId: 'claude',
        family: 'anthropic',
        configuredModel: 'claude',
        baseCommitSha: baseSha,
        baseTreeSha,
        startTreeSha: baseTreeSha,
        treeSha,
        codeTreeSha: await git.computeCodeTreeSha(treeSha, 'tasks'),
        checkpointRef: 'refs/smartflows/demo/T01/x',
        subtaskSpecSha256: null,
        audit: null,
        report: null,
        ...over
      })
    ).record

  const review = async (treeSha: string, over: Partial<ReviewRequest> = {}) =>
    invoker.review({
      ctx,
      item: item('T01'),
      kind: 'code',
      pass: passes[0]!,
      authorAgentIds: ['claude'],
      baseTreeSha,
      treeSha,
      codeTreeSha: await git.computeCodeTreeSha(treeSha, 'tasks'),
      signal: abort.signal,
      ...over
    })

  const verify = async (
    treeSha: string,
    entries: CodeFindingsLedgerEntry[],
    over: Partial<Parameters<typeof verifyCodeFindingsLedger>[0]> = {}
  ) =>
    verifyCodeFindingsLedger({
      git,
      taskDir,
      scopeId: 'T01',
      buildId: 'build-01',
      baseTreeSha,
      treeSha,
      codeTreeSha: await git.computeCodeTreeSha(treeSha, 'tasks'),
      entries,
      ...over
    })

  const records = () => loadImplementationRecords(taskDir)
  /** Badges as the real state evaluation shows them. */
  const badges = () =>
    evaluateImplementationState({
      graph,
      graphSha256: ctx.graphSha256,
      masterSha256: ctx.masterSha256,
      records: records(),
      gitFacts: null,
      config: config.implementation,
      leases: []
    }).subtasks[0]!.passes
  /** Directories and owner files left below the work root. */
  const leftovers = (): string[] => {
    const dir = path.join(workRootDir, computeRepoId(repo))
    return fs.existsSync(dir) ? fs.readdirSync(dir) : []
  }
  return {
    git, invoker, driver, reviewers, seen, events, ctx, abort, item, passes, baseTreeSha,
    tree, build, review, verify, records, badges, leftovers
  }
}
