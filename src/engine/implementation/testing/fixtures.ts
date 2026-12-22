import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, type FakeStep } from '@iserter/cli-agents'
import {
  createFakeSandboxDriver,
  fakeAgentResult,
  fakeCommitResult,
  fakeShellResult,
  type FakeExecContext,
  type FakeSandboxDriver
} from '../../../sandbox/drivers/fake'
import { SandboxOwnership } from '../../../sandbox/ownership'
import { SandboxRegistry } from '../../../sandbox/registry'
import { SecretPayload, type CredentialBridge, type SandboxSpec } from '../../../sandbox/types'
import type { TaskGraphArtifact, TaskNode } from '../../../schemas/artifacts'
import type { ImplementationSandboxConfig, RawImplementationConfig } from '../../../schemas/config'
import type { BuilderReport, CodeFinding } from '../../../schemas/implementation'
import { REQUIRED_PLAN_HEADINGS } from '../../headings'
import { addEntry } from '../../taskWorktrees'
import { computeRepoId, sha256Text, writeJsonAtomic } from '../../utils'
import { SmartFlowsEngine, type SmartFlowsLiveEvent } from '../../workflows'
import { loadImplementationRecords } from '../records'
import { SLUG, addTaskWorktree, put, repo, sh, tmp } from './landingFixture'
import { pass } from './runnerFixture'

/**
 * The whole engine over real git, records, gates and landing. Only the sandbox driver, the
 * vendor CLIs and the logins are fakes. Call `installLandingFixture()` in the test file.
 */

export const planMarkdown = (extra = ''): string =>
  ['# Plan', '', ...REQUIRED_PLAN_HEADINGS.flatMap((h) => [`## ${h}`, '', `Details of ${h}. ${extra}`, ''])].join('\n')

export const node = (
  id: string,
  wave: number,
  dependsOn: string[] = [],
  over: Partial<TaskNode> = {}
): TaskNode => ({
  id,
  slug: id.toLowerCase(),
  title: `Task ${id}`,
  wave,
  isSharedContractWave0: false,
  dependsOn,
  ownedPaths: [`src/${id}.ts`],
  verifyCommands: [`verify ${id}`],
  specMarkdown: `Spec of ${id}.`,
  ...over
})

/** One contract task, two parallel tasks, and one that needs both. */
export const threeWaves = (): TaskNode[] => [
  node('T01', 0),
  node('T02', 1, ['T01']),
  node('T03', 1, ['T01']),
  node('T04', 2, ['T02', 'T03'])
]

/** Writes a planned, approved and split task, as the planning commands leave it. */
export function writeSplitTask(taskDir: string, tasks: TaskNode[], plan = planMarkdown()): void {
  const now = new Date().toISOString()
  const brief = '# Brief\n\nBuild it.\n'
  put('00-task-brief.md', brief, taskDir)
  put('02-master-plan.md', plan, taskDir)
  const masterSha256 = sha256Text(plan)
  const briefSha256 = sha256Text(brief)
  const graph: TaskGraphArtifact = {
    version: 1,
    generatedAt: now,
    decomposerAgentId: 'claude-opus',
    approvedMasterSha256: masterSha256,
    autoSerializedOverlaps: [],
    tasks
  }
  const graphSha256 = writeJsonAtomic(path.join(taskDir, 'data/03-task-graph.json'), graph)
  put('data/00-context.json', '{}', taskDir)
  put('01-suggestions/S01.md', plan, taskDir)
  writeJsonAtomic(path.join(taskDir, 'data/manifest.json'), {
    version: 1,
    slug: SLUG,
    createdAt: now,
    updatedAt: now,
    preset: 'full-factory',
    brief: { path: '00-task-brief.md', sha256: briefSha256 },
    suggestions: [
      {
        id: 'S01',
        path: '01-suggestions/S01.md',
        sha256: masterSha256,
        briefSha256,
        createdAt: now,
        agentId: 'claude-opus',
        configuredModel: 'opus',
        family: 'anthropic',
        blind: true
      }
    ],
    masterPlan: {
      path: '02-master-plan.md',
      sha256: masterSha256,
      briefSha256,
      revision: 1,
      updatedAt: now,
      lastAuthor: 'agent',
      ledgerPath: 'data/02-ledger.json',
      decisionsPath: 'data/02-decisions.json'
    },
    approval: { status: 'APPROVED', approvedBy: 'human:test', approvedAt: now, approvedSha256: masterSha256 },
    taskGraph: {
      path: 'data/03-task-graph.json',
      sha256: graphSha256,
      approvedMasterSha256: masterSha256,
      renderedTaskPaths: []
    }
  })
}

export interface GuestBuild {
  /** `T02`, or `W1` for an integration fix. */
  scopeId: string
  /** 1 for the first build of this scope in this test. */
  attempt: number
  prompt: string
  spec: SandboxSpec
  signal: AbortSignal
  write: FakeExecContext['writeTree']
  read: (file: string) => string | null
}
export type GuestReview = Pick<GuestBuild, 'scopeId' | 'attempt' | 'prompt' | 'spec'>

export interface GuestScript {
  /** Default: writes the task's own file. Open findings are answered as fixed. */
  build?: (call: GuestBuild) => Partial<BuilderReport> | void | Promise<Partial<BuilderReport> | void>
  /** Default: approves. */
  review?: (call: GuestReview) => CodeFinding[] | Promise<CodeFinding[]>
  /** Exit code of a check or setup command. Default: 0. */
  shell?: (command: string, spec: SandboxSpec) => number | Promise<number>
  /** Default: the hooks accept the commit as it is. */
  commit?: (spec: SandboxSpec) => number
}

export const finding = (id: string, file: string): CodeFinding => ({
  id,
  category: 'correctness',
  severity: 'MAJOR',
  title: 'Wrong',
  evidence: 'It is wrong.',
  suggestedFix: 'Fix it.',
  anchor: { kind: 'code_location', file }
})

export interface EngineFixtureOptions extends GuestScript {
  tasks?: TaskNode[]
  implementation?: Omit<RawImplementationConfig, 'sandbox'> & {
    sandbox?: Partial<ImplementationSandboxConfig>
  }
  autoCommit?: boolean
  /** Answers of the planning CLIs on the host. */
  host?: FakeStep[]
  /** Put the task into a GitHub-style worktree. */
  worktree?: boolean
  driver?: FakeSandboxDriver
}

function answerFindings(prompt: string, scopeId: string): BuilderReport['ledgerEntries'] {
  const json = /Open findings[^\n]*\n+`+json\n([\s\S]*?)\n`{3,}/.exec(prompt)?.[1]
  const open = JSON.parse(json ?? '[]') as Array<{
    id: string
    sourceId?: string
    title: string
    anchor: { file: string }
  }>
  return open.map((f) => ({
    findingId: f.id,
    sourceId: f.sourceId ?? f.id,
    kind: scopeId.startsWith('W') ? 'integration_finding' : 'code_finding',
    title: f.title,
    resolution: 'fixed',
    summaryOfChange: 'Corrected the value that was wrong.',
    citedFile: f.anchor.file
  }))
}

export function createGuestDriver(script: GuestScript, log: string[]): FakeSandboxDriver {
  const attempts = new Map<string, number>()
  return createFakeSandboxDriver({
    async script(spec, _cmd, opts) {
      const { request } = opts
      if (request?.op === 'shell') {
        log.push(`${spec.phase}:${request.command}`)
        return { frames: [fakeShellResult((await script.shell?.(request.command, spec)) ?? 0)] }
      }
      if (request?.op === 'commit') {
        log.push('hooks')
        const exitCode = script.commit?.(spec) ?? 0
        const commit = exitCode === 0
          ? { treeSha: request.repository.baseTreeSha, message: request.message }
          : null
        return { frames: [fakeCommitResult(commit, exitCode)] }
      }
      if (request?.op !== 'agent') throw new Error('Unexpected guest request')
      const { prompt } = request.agent
      const wave = /(?:fix for|result of) wave (\d+)/.exec(prompt)?.[1]
      const scopeId = wave ? `W${wave}` : /task `(T\d+)`/.exec(prompt)![1]!
      const key = `${spec.phase}:${scopeId}`
      const attempt = (attempts.get(key) ?? 0) + 1
      attempts.set(key, attempt)
      log.push(key)
      if (spec.phase === 'review') {
        const findings = (await script.review?.({ scopeId, attempt, prompt, spec })) ?? []
        const structuredOutput = {
          approved: findings.length === 0, summary: 'Checked.', findings, nonBlockingNotes: []
        }
        return { frames: [fakeAgentResult({ structuredOutput })] }
      }
      const report = script.build
        ? await script.build({
            scopeId,
            attempt,
            prompt,
            spec,
            signal: opts.signal,
            write: opts.writeTree,
            read: (file) => {
              const abs = path.join(spec.treePath, file)
              return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null
            }
          })
        : opts.writeTree(`src/${scopeId}.ts`, `${scopeId}\n`)
      const structuredOutput = {
        summary: `Built ${scopeId}`,
        testsAdded: [],
        ledgerEntries: answerFindings(prompt, scopeId),
        ...(report ?? {})
      }
      return { frames: [fakeAgentResult({ structuredOutput })] }
    }
  })
}

const bridge: CredentialBridge = {
  stage: async () => ({
    available: true,
    payload: new SecretPayload(JSON.stringify({ files: [], env: {} }))
  }),
  restage: async () => ({
    available: false, reason: 'expired', detail: 'Expired.', remediation: 'Log in.'
  }),
  allowedHosts: () => ['vendor.example']
}

export function writeConfig(over: Pick<EngineFixtureOptions, 'implementation' | 'autoCommit'>): void {
  put(
    'smartflows.json',
    JSON.stringify({
      version: 1,
      git: { autoCommit: over.autoCommit ?? false },
      implementation: {
        enabled: true,
        codeReviewPasses: [pass('code')],
        integrationReviewPasses: [pass('integration')],
        ...over.implementation,
        sandbox: { backend: 'fake', ...over.implementation?.sandbox }
      }
    })
  )
}

export function createEngine(
  driver: FakeSandboxDriver,
  over: { host?: FakeStep[]; maxConcurrent?: number } = {}
) {
  const homeDir = path.join(tmp, 'home', '.smartflows')
  const events: SmartFlowsLiveEvent[] = []
  const host = new FakeProvider(over.host ?? [])
  const engine = new SmartFlowsEngine({
    repoRoot: repo,
    homeDir,
    registry: new CliAgentRegistry({
      'claude-code': host, codex: host, antigravity: host, opencode: host
    }),
    sandboxRegistry: new SandboxRegistry({
      drivers: { fake: () => driver },
      maxConcurrent: over.maxConcurrent ?? 2,
      ownership: new SandboxOwnership({ homeDir })
    }),
    credentialBridge: bridge,
    onEvent: (e) => events.push(e)
  })
  return { engine, host, events, homeDir }
}

export async function setupEngine(opts: EngineFixtureOptions = {}) {
  writeConfig(opts)
  sh(['add', 'smartflows.json'])
  sh(['commit', '-qm', 'configure smartflows'])
  /** Guest calls in order, such as `build:T01`, `checks:verify T01` and `review:W0`. */
  const log: string[] = []
  const driver = opts.driver ?? createGuestDriver(opts, log)
  const created = createEngine(driver, {
    host: opts.host,
    maxConcurrent: opts.implementation?.sandbox?.maxConcurrent
  })
  let root = repo
  if (opts.worktree) {
    root = addTaskWorktree()
    await addEntry({
      homeDir: created.homeDir,
      parentRepoId: computeRepoId(repo),
      entry: {
        slug: SLUG,
        worktreeDir: root,
        branch: `smartflows/${SLUG}`,
        baseBranch: 'main',
        baseSha: sh(['rev-parse', 'HEAD']),
        issueNumber: 7,
        createdAt: new Date().toISOString(),
        source: 'github'
      }
    })
  }
  const taskDir = path.join(root, 'tasks', SLUG)
  writeSplitTask(taskDir, opts.tasks ?? threeWaves())
  return {
    ...created,
    driver,
    log,
    root,
    taskDir,
    records: () => loadImplementationRecords(taskDir),
    tip: () => sh(['rev-parse', `refs/heads/smartflows/${SLUG}`]),
    builds: () => log.filter((l) => l.startsWith('build:')).map((l) => l.slice('build:'.length))
  }
}

/** Everything in the primary checkout that implementation must never change. */
export function hashPrimaryCheckout(): string {
  const dirty = sh(['status', '--porcelain', '--untracked-files=all', '--', ':!tasks'])
  const files = dirty.split('\n').filter(Boolean).map((l) => l.replace(/^.{2} ?/, ''))
  return sha256Text(
    JSON.stringify([
      sh(['rev-parse', 'HEAD']),
      sh(['symbolic-ref', 'HEAD']),
      sh(['ls-files', '--stage']),
      sh(['stash', 'list']),
      dirty,
      files.map((f) => {
        const abs = path.join(repo, f)
        return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null
      })
    ])
  )
}

/** Host answers for one plan revision that passes its review. */
export const revisionSteps = (plan: string): FakeStep[] => [
  { match: { promptIncludes: 'Return ONLY the complete native Markdown' }, output: plan, sessionId: 's' },
  {
    match: { promptIncludes: 'Now produce Step B' },
    output: { executiveSummary: 'Revised.', entries: [], decisions: [] }
  },
  {
    match: { promptIncludes: 'You are executing Master Plan Review' },
    output: {
      approved: true,
      summary: 'Fine.',
      rubricChecks: [],
      spotChecks: [],
      blockingIssues: [],
      nonBlockingNotes: []
    }
  }
]
