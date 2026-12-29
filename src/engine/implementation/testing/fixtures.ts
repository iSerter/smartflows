import fs from 'node:fs'
import path from 'node:path'
import type { FakeStep } from '@iserter/cli-agents'
import type { FakeSandboxDriver } from '../../../sandbox/drivers/fake'
import type { TaskGraphArtifact, SubtaskNode } from '../../../schemas/artifacts'
import type { ImplementationSandboxConfig, RawImplementationConfig } from '../../../schemas/config'
import type { CodeFinding } from '../../../schemas/implementation'
import { REQUIRED_PLAN_HEADINGS } from '../../headings'
import { addEntry } from '../../taskWorktrees'
import { computeRepoId, sha256Text, writeJsonAtomic } from '../../utils'
import { loadImplementationRecords } from '../records'
import { createEngineAt, createGuestDriver, type CreateEngineOptions, type GuestScript } from './engineKit'
import { SLUG, addTaskWorktree, put, repo, sh, tmp } from './landingFixture'
import { pass } from './runnerFixture'

export { createGuestDriver }
export type { GuestBuild, GuestReview, GuestScript } from './engineKit'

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
  over: Partial<SubtaskNode> = {}
): SubtaskNode => ({
  id,
  slug: id.toLowerCase(),
  title: `Subtask ${id}`,
  wave,
  isSharedContractWave0: false,
  dependsOn,
  ownedPaths: [`src/${id}.ts`],
  verifyCommands: [`verify ${id}`],
  specMarkdown: `Spec of ${id}.`,
  ...over
})

/** One contract subtask, two parallel subtasks, and one that needs both. */
export const threeWaves = (): SubtaskNode[] => [
  node('T01', 0),
  node('T02', 1, ['T01']),
  node('T03', 1, ['T01']),
  node('T04', 2, ['T02', 'T03'])
]

/** Writes a planned, approved and split task, as the planning commands leave it. */
export function writeSplitTask(taskDir: string, subtasks: SubtaskNode[], plan = planMarkdown()): void {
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
    subtasks
  }
  const graphSha256 = writeJsonAtomic(path.join(taskDir, 'data/03-task-graph.json'), graph)
  put('data/00-context.json', '{}', taskDir)
  put('01-proposals/P01.md', plan, taskDir)
  writeJsonAtomic(path.join(taskDir, 'data/manifest.json'), {
    version: 1,
    slug: SLUG,
    createdAt: now,
    updatedAt: now,
    preset: 'full-factory',
    brief: { path: '00-task-brief.md', sha256: briefSha256 },
    proposals: [
      {
        id: 'P01',
        path: '01-proposals/P01.md',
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
      findingsLedgerPath: 'data/02-findings-ledger.json',
      decisionsPath: 'data/02-decisions.json'
    },
    approval: { status: 'APPROVED', approvedBy: 'human:test', approvedAt: now, approvedSha256: masterSha256 },
    taskGraph: {
      path: 'data/03-task-graph.json',
      sha256: graphSha256,
      approvedMasterSha256: masterSha256,
      renderedSubtaskPaths: []
    }
  })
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
  subtasks?: SubtaskNode[]
  implementation?: Omit<RawImplementationConfig, 'sandbox'> & {
    sandbox?: Partial<ImplementationSandboxConfig>
  }
  autoCommit?: boolean
  /** Answers of the planning CLIs on the host. */
  host?: FakeStep[]
  onHostRun?: CreateEngineOptions['onHostRun']
  /** Put the task into a GitHub-style worktree. */
  worktree?: boolean
  driver?: FakeSandboxDriver
  keepAwake?: CreateEngineOptions['keepAwake']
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

export const createEngine = (driver: FakeSandboxDriver, over: CreateEngineOptions = {}) =>
  createEngineAt({ repo, homeDir: path.join(tmp, 'home', '.smartflows') }, driver, over)

export async function setupEngine(opts: EngineFixtureOptions = {}) {
  writeConfig(opts)
  sh(['add', 'smartflows.json'])
  sh(['commit', '-qm', 'configure smartflows'])
  /** Guest calls in order, such as `build:T01`, `checks:verify T01` and `review:W0`. */
  const log: string[] = []
  const driver = opts.driver ?? createGuestDriver(opts, log)
  const created = createEngine(driver, {
    host: opts.host,
    keepAwake: opts.keepAwake,
    onHostRun: opts.onHostRun,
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
  writeSplitTask(taskDir, opts.subtasks ?? threeWaves())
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
