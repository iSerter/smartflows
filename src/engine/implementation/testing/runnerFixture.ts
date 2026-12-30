import { expect, vi } from 'vitest'
import type { TaskGraphArtifact } from '../../../schemas/artifacts'
import type { RawImplementationConfig, ReviewPassConfig } from '../../../schemas/config'
import type {
  BuildRecord,
  BuilderReport,
  CodeFinding,
  StopReason
} from '../../../schemas/implementation'
import { resolveEffectiveConfig } from '../../../schemas/presets'
import { writeBuildWithCheckpoint } from '../candidates'
import { listOpenCodeFindings } from '../codeReview'
import type {
  BuildRequest,
  BuilderInvoker,
  CheckRunner,
  GateFailure,
  HookRunner,
  ReviewInvoker,
  ReviewRequest,
  RunContext,
  WorkItem
} from '../contracts'
import { computeGateConfigHash, computeSubtaskSpecSha256 } from '../hashing'
import { createLander } from '../landing'
import { loadImplementationRecords, writeImplementationRecord } from '../records'
import { createLandingQueue } from '../scheduler'
import type { DependencySetup } from '../setup'
import { createSubtaskRunner, type SubtaskRunRequest } from '../subtaskRunner'
import { GRAPH, sh, startRun, taskDir } from './landingFixture'

/** What one scripted builder does. Files with null are deleted. */
export interface Step {
  files?: Record<string, string | null>
  report?: Partial<BuilderReport>
  status?: BuildRecord['status']
  fail?: GateFailure
  before?: () => void
  /** Default: `claude-opus`. */
  agent?: { id: string; family: BuildRecord['family'] }
}
export type Verdict = 'approve' | CodeFinding['severity'] | GateFailure

export const gateFailure = (over: Partial<GateFailure> = {}): GateFailure => ({
  ok: false,
  reason: 'checks-failed',
  message: 'red',
  evidencePaths: [],
  repairable: true,
  ...over
})

export const fixes = (findingId: string, citedFile = 'src/new.ts') => ({
  findingId,
  sourceId: 'x',
  kind: 'code_finding' as const,
  title: 't',
  resolution: 'fixed' as const,
  citedFile,
  summaryOfChange: 'Fixed.'
})

/** For assertions on a paused outcome. */
export const paused = (reason: string, message = /./) => ({
  status: 'paused',
  reason: { reason, scopeId: 'T01', message: expect.stringMatching(message) }
})

export const NEW = { files: { 'src/new.ts': 'one\n' } }
export const NEWER = { files: { 'src/new.ts': 'two\n' } }

export const pass = (id: string, defaultReviseRounds = 1): ReviewPassConfig => ({
  id,
  rubric: 'builtin:code-review',
  reviewers: 'different-family',
  count: 1,
  defaultReviseRounds
})

/** Real git, records and landing. Agents, hooks and checks follow a script. */
export async function setupRunner(
  over: {
    steps?: Step[]
    verdicts?: Verdict[]
    checks?: Array<true | GateFailure>
    hooks?: Array<Record<string, string> | GateFailure | null>
    lockfile?: Array<Record<string, string> | GateFailure | null>
    autoRepairRounds?: number
    implementation?: RawImplementationConfig
    /** Used instead of the lists above when one run has several subtasks. */
    stepFor?: (req: BuildRequest) => Step | Promise<Step>
    verdictFor?: (req: ReviewRequest) => Verdict
    checkFor?: (input: Parameters<CheckRunner['run']>[0]) => true | GateFailure
    graph?: TaskGraphArtifact
  } = {}
) {
  const run = await startRun()
  const { git, target } = run
  const controller = new AbortController()
  const steps = [...(over.steps ?? [])]
  const verdicts = [...(over.verdicts ?? [])]
  const checkResults = [...(over.checks ?? [])]
  const hookResults = [...(over.hooks ?? [])]
  const lockResults = [...(over.lockfile ?? [])]
  /** Every gate in the order it ran. */
  const log: string[] = []
  const requests: BuildRequest[] = []
  const config = resolveEffectiveConfig({
    version: 1,
    implementation: {
      ...over.implementation,
      builder: { autoRepairRounds: over.autoRepairRounds ?? 2 }
    }
  })
  const ctx: RunContext = {
    ...run.ctx,
    ...(over.graph ? { graph: over.graph } : {}),
    configHash: computeGateConfigHash(config.implementation),
    signal: controller.signal
  }

  const edit = async (treeSha: string, files: Record<string, string | null>): Promise<string> => {
    const edits: Array<[string, { mode: string; type: 'blob'; sha: string } | null]> = []
    for (const [file, content] of Object.entries(files)) {
      if (content === null) {
        edits.push([file, null])
        continue
      }
      const sha = (await git.text(['hash-object', '-w', '--stdin'], { input: content })).trim()
      edits.push([file, { mode: '100644', type: 'blob', sha }])
    }
    return git.editTree(treeSha, () => edits)
  }

  const builder: BuilderInvoker = {
    async build(req) {
      requests.push(req)
      log.push(`build:${req.cause}`)
      const step = over.stepFor ? await over.stepFor(req) : steps.shift()
      if (!step) throw new Error(`No scripted build is left for ${req.cause}`)
      step.before?.()
      if (step.fail) return step.fail
      const treeSha = await edit(req.startTreeSha, step.files ?? {})
      const status = step.status ?? 'completed'
      const { record, path } = await writeBuildWithCheckpoint({
        git,
        taskDir,
        slug: ctx.slug,
        draft: {
          scopeId: req.item.scopeId,
          runId: ctx.runId,
          cause: req.cause,
          ...(req.passId ? { passId: req.passId } : {}),
          status,
          requestedAgentId: 'claude-opus',
          agentId: step.agent?.id ?? 'claude-opus',
          family: step.agent?.family ?? 'anthropic',
          configuredModel: 'm',
          baseCommitSha: req.baseCommitSha,
          baseTreeSha: req.baseTreeSha,
          startTreeSha: req.startTreeSha,
          treeSha,
          codeTreeSha: await git.computeCodeTreeSha(treeSha, 'tasks'),
          subtaskSpecSha256: req.item.subtaskSpecSha256,
          audit: await req.audit(treeSha),
          report:
            status === 'completed'
              ? { summary: 'Did it', testsAdded: [], findingsLedgerEntries: [], ...step.report }
              : null,
          ...(status === 'completed' ? {} : { errorMessage: 'Builder ran out of time' })
        }
      })
      if (status !== 'completed') {
        return gateFailure({
          reason: 'resource-limit', message: 'time', repairable: false, evidencePaths: [path]
        })
      }
      return { ok: true, record, recordPath: path, noChange: treeSha === req.startTreeSha }
    }
  }
  const setup = {
    refreshLockfile: vi.fn<DependencySetup['refreshLockfile']>(async ({ treeSha }) => {
      const next = lockResults.shift()
      if (!next) return { ok: true, treeSha, treeChanged: false }
      if ('ok' in next) return next as GateFailure
      return { ok: true, treeSha: await edit(treeSha, next as never), treeChanged: true }
    }),
    discardPrivateCache: vi.fn()
  }
  const hooks: HookRunner = {
    async runCommitHooks({ treeSha, message }) {
      log.push('hooks')
      const next = hookResults.shift()
      if (!next) return { ok: true, treeSha, treeChanged: false, message, output: '' }
      if ('ok' in next) return next as GateFailure
      const changed = await edit(treeSha, next as never)
      return { ok: true, treeSha: changed, treeChanged: true, message: `${message}\n\nhooked`, output: '' }
    }
  }
  const checks: CheckRunner = {
    async run(input) {
      log.push('checks')
      const next = over.checkFor?.(input) ?? checkResults.shift() ?? true
      const { record, path } = await writeImplementationRecord(taskDir, 'check', {
        scopeId: input.scopeId,
        kind: input.kind,
        runId: ctx.runId,
        ...(input.buildId ? { buildId: input.buildId } : {}),
        treeSha: input.treeSha,
        codeTreeSha: input.codeTreeSha,
        graphSha256: ctx.graphSha256,
        configHash: input.configHash ?? ctx.configHash,
        imageDigest: null,
        audit: input.audit ?? null,
        ...(input.final ? { final: true } : {}),
        results: input.commands.map((command) => {
          const failureFingerprint = next === true ? undefined : next.fingerprints?.[command]
          return {
            command,
            status: failureFingerprint ? ('failed' as const) : ('passed' as const),
            exitCode: failureFingerprint ? 1 : 0,
            durationMs: 1,
            outputTail: '',
            ...(failureFingerprint ? { failureFingerprint } : {})
          }
        }),
        passed: next === true,
        failureFingerprint: null
      })
      return next === true
        ? { ok: true, record, recordPath: path }
        : { ...next, evidencePaths: [path] }
    }
  }
  const reviewed: ReviewRequest[] = []
  const reviewer: ReviewInvoker = {
    async review(req) {
      reviewed.push(req)
      log.push(`review:${req.pass.id}`)
      const verdict = over.verdictFor?.(req) ?? verdicts.shift() ?? 'approve'
      if (typeof verdict !== 'string') return { ...verdict, records: [], openFindings: [] }
      const approved = verdict === 'approve'
      const { record, path } = await writeImplementationRecord(taskDir, 'review', {
        scopeId: req.item.scopeId,
        kind: req.kind,
        runId: ctx.runId,
        ...(req.buildId ? { buildId: req.buildId } : {}),
        passId: req.pass.id,
        rubric: req.pass.rubric,
        reviewerAgentId: 'codex',
        family: 'openai',
        configuredModel: 'm',
        authorAgentIds: req.authorAgentIds,
        treeSha: req.treeSha,
        codeTreeSha: req.codeTreeSha,
        reviewerVerdict: approved,
        approved,
        summary: 'Reviewed',
        findings: approved
          ? []
          : [
              {
                id: `F-${req.buildId ?? req.item.scopeId}`,
                category: 'c',
                severity: verdict as CodeFinding['severity'],
                title: 'Bug',
                evidence: 'e',
                suggestedFix: 's',
                anchor: { kind: 'code_location', file: 'src/new.ts' }
              }
            ]
      })
      if (approved) return { ok: true, records: [record], recordPaths: [path] }
      return {
        ...gateFailure({ reason: 'review-blocked', message: 'rejected', evidencePaths: [path] }),
        records: [record],
        openFindings: listOpenCodeFindings(loadImplementationRecords(taskDir), req.item.scopeId)
      }
    }
  }

  const runner = createSubtaskRunner({
    git,
    taskDir,
    config,
    target,
    trackedHooksDir: null,
    builder,
    setup,
    hooks,
    checks,
    reviewer,
    lander: createLandingQueue(createLander(run.landerOptions))
  })
  const node = GRAPH.subtasks[0]!
  const item: WorkItem = {
    scopeId: node.id,
    kind: 'subtask',
    wave: 0,
    title: node.title,
    specMarkdown: node.specMarkdown,
    ownedPaths: node.ownedPaths,
    verifyCommands: node.verifyCommands,
    subtaskSpecSha256: computeSubtaskSpecSha256(node),
    node
  }
  let stop: StopReason | null = null
  return {
    ...run,
    config,
    ctx,
    runner,
    checks,
    reviewer,
    item,
    log,
    requests,
    reviewed,
    steps,
    verdicts,
    checkResults,
    hookResults,
    setup,
    edit,
    abort: () => controller.abort(),
    /** Takes effect between two steps, like the stop file of another process. */
    stop: () => {
      stop = { reason: 'stopped', message: 'A stop was requested.', evidencePaths: [] }
    },
    run: (req: Partial<SubtaskRunRequest> = {}) => {
      log.length = 0
      return runner.run({ ctx, item, passes: [pass('p1')], shouldStop: () => stop, ...req })
    },
    unstop: () => {
      stop = null
    },
    records: () => loadImplementationRecords(taskDir),
    message: () => sh(['log', '-1', '--format=%B', target.ref])
  }
}
