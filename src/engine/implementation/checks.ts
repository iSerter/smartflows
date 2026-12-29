import { stripVTControlCharacters } from 'node:util'
import type { TaskGraphArtifact } from '../../schemas/artifacts'
import type { ImplementationConfig, ImplementationSandboxConfig } from '../../schemas/config'
import type { BuildRecord, CheckCommandResult, CheckRecord } from '../../schemas/implementation'
import type {
  CheckRunner,
  DependencyProvisioner,
  GateFailure,
  GitFacts,
  PhaseSessionOpener,
  RunContext
} from './contracts'
import type { HardenedGit } from './gitPlumbing'
import { computeFinalGateConfigHash, computeGateConfigHash } from './hashing'
import { formatCommandFailure } from './prompts'
import {
  loadImplementationRecords,
  recordNumber,
  writeImplementationRecord,
  type ImplementationRecords
} from './records'
import {
  DependencySetupError,
  fingerprintFailures,
  pathSpellings,
  runShellCommand,
  withPhaseTree,
  type ShellRun
} from './setup'
import type { ActivitySink } from './activity'

const SESSION_GRACE_MS = 60_000
const MIN_COMMAND_MS = 1000
/** A repeat starts only when this much is left on top of what the commands took. */
const REPEAT_MARGIN_MS = 30_000

/** Joins command lists in order. Only exact duplicates are dropped. */
export function combineCheckCommands(...lists: ReadonlyArray<readonly string[]>): string[] {
  return [...new Set(lists.flat())].filter((command) => command.trim() !== '')
}

/** What a wave has to pass. Only the last one also runs `finalChecks`. */
export function requiredCheckCommands(
  config: Pick<ImplementationConfig, 'checks' | 'finalChecks'>,
  last: boolean
): string[] {
  return combineCheckCommands(config.checks, last ? config.finalChecks : [])
}

// ── Reuse ──────────────────────────────────────────────────────────────

export type ReusableChecks = NonNullable<Parameters<CheckRunner['run']>[0]['reuse']>

/** The results of `commands`, if all of them passed in this order. */
function passedInOrder(record: CheckRecord, commands: string[]): CheckCommandResult[] | null {
  const found: CheckCommandResult[] = []
  for (const result of record.results) {
    if (result.command !== commands[found.length]) continue
    if (result.status !== 'passed') return null
    found.push(result)
  }
  return found.length === commands.length ? found : null
}

/**
 * Passed results that the gate of a wave may take over instead of running the commands again.
 * `checks` may come from the wave's subtasks or the wave itself, `finalChecks` only from an
 * earlier final record of the last wave. The value is the `reuse` input of `CheckRunner.run`.
 */
export function findReusableCheck(params: {
  records: Pick<ImplementationRecords, 'check' | 'corrupt'>
  config: ImplementationConfig
  graph: TaskGraphArtifact
  wave: number
  ctx: Pick<RunContext, 'runId' | 'graphSha256' | 'unsandboxed'>
  codeTreeSha: string
  /** Of the sandbox image that would run the checks now. */
  imageDigest: string | null
}): ReusableChecks {
  const { records, config, graph, wave, ctx, codeTreeSha, imageDigest } = params
  const last = wave === Math.max(...graph.subtasks.map((t) => t.wave))
  const gateHash = computeGateConfigHash(config)
  const finalHash = computeFinalGateConfigHash(config)
  const waveScope = `W${wave}`
  const scopes = [waveScope, ...graph.subtasks.filter((t) => t.wave === wave).map((t) => t.id)]

  const isFinalRecord = (c: CheckRecord): boolean =>
    last && c.scopeId === waveScope && c.final === true && c.configHash === finalHash
  const sameBinding = (c: CheckRecord): boolean =>
    c.codeTreeSha === codeTreeSha &&
    c.graphSha256 === ctx.graphSha256 &&
    (c.unsandboxed ?? false) === ctx.unsandboxed &&
    // Nothing proves that the tools of this machine are unchanged, except within one run.
    (ctx.unsandboxed
      ? c.runId === ctx.runId
      : c.imageDigest !== null && c.imageDigest === imageDigest)

  /** The newest record of each scope decides, so an older pass never hides a later failure. */
  const sources = (accepts: (c: CheckRecord) => boolean): CheckRecord[] =>
    scopes.flatMap((scopeId) => {
      const record = records.check.findLast(
        (c) => c.scopeId === scopeId && sameBinding(c) && accepts(c)
      )
      if (!record?.passed) return []
      const number = recordNumber(record.id)
      const unreadable = records.corrupt.some(
        (c) => c.kind === 'check' && c.scopeId === scopeId && (c.number ?? 0) > number
      )
      return unreadable ? [] : [record]
    })

  const reuse: ReusableChecks = []
  const take = (commands: string[], accepts: (c: CheckRecord) => boolean): void => {
    if (commands.length === 0) return
    const candidates = sources(accepts).sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
    )
    for (const record of candidates) {
      const results = passedInOrder(record, commands)
      if (!results) continue
      reuse.push({ scopeId: record.scopeId, checkId: record.id, results })
      return
    }
  }

  const checks = combineCheckCommands(config.checks)
  take(checks, (c) => c.configHash === gateHash || isFinalRecord(c))
  if (last) {
    take(
      combineCheckCommands(config.finalChecks).filter((command) => !checks.includes(command)),
      isFinalRecord
    )
  }
  return reuse
}

// ── Failing test files ─────────────────────────────────────────────────

const FAILURE_LINE = /^\s*(?:FAIL|FAILED|[×✗✖❌])\s|\b\d+ failed\b.*\)/
const TEST_FILE = /(?:^|\/)(?:test|tests|__tests__|spec)\/|[._-](?:test|spec)\.[^/]+$|(?:^|\/)test_[^/]+$/

/**
 * Test files that the failure lines name and that exist in the tree. The names come from
 * untrusted output, so they are only ever compared with tree paths.
 */
function findFailingTestFiles(
  output: string,
  workspacePaths: string[],
  tree: ReadonlyMap<string, unknown>
): string[] {
  const found = new Set<string>()
  for (const line of stripVTControlCharacters(output).split(/[\r\n]+/)) {
    if (!FAILURE_LINE.test(line)) continue
    for (let token of line.split(/[\s'"`()[\]>]+/)) {
      for (const dir of workspacePaths) {
        if (dir && token.startsWith(`${dir}/`)) token = token.slice(dir.length + 1)
      }
      const file = token.replace(/^\.\//, '').replace(/(?:::.*|(?::\d+)+:?|:)$/, '')
      if (TEST_FILE.test(file) && tree.has(file)) found.add(file)
    }
  }
  return [...found].sort()
}

export interface CreateCheckRunnerOptions {
  taskDir: string
  git: HardenedGit
  /** `checkTimeoutMinutes` is the budget of one whole run, not of each command. */
  sandbox: Pick<ImplementationSandboxConfig, 'checkTimeoutMinutes'>
  openSession: PhaseSessionOpener
  provisionDependencies?: DependencyProvisioner
  workRootDir?: string
  /** Display only. */
  activity?: ActivitySink
}

interface Execution {
  runs: ShellRun[]
  /** Failure that ended the run early or happened before any command. */
  failure: GateFailure | null
  fingerprint: string | null
  /** Failed command to its own fingerprint. */
  fingerprints: Record<string, string>
  imageDigest: string | null
  unsandboxed: boolean
  /** What is left of the budget of this run. */
  remainingMs: number
  /** Spellings of the directories that the output may name. */
  workspacePaths: string[]
}

const describe = (r: CheckCommandResult): string =>
  `\`${r.command}\` (${r.status === 'failed' ? `exit code ${r.exitCode}` : r.status})`

export function createCheckRunner(opts: CreateCheckRunnerOptions): CheckRunner {
  const { git, workRootDir } = opts
  const budgetMs = Math.ceil(opts.sandbox.checkTimeoutMinutes * 60_000)

  const execute = (
    treeSha: string,
    commands: string[],
    signal: AbortSignal,
    limitMs = budgetMs,
    scopeId?: string
  ): Promise<Execution> =>
    // The guest gets a repository, because checks such as `vitest --changed`, turbo or a
    // "generated files are committed" test call git. Its only commit is the checked tree.
    withPhaseTree({ git, treeSha, label: 'checks', workRootDir, signal }, async (tree) => {
      if (scopeId) opts.activity?.set(scopeId, 'setup')
      await opts.provisionDependencies?.({ dir: tree.dir, treeSha, signal })
      if (scopeId) opts.activity?.set(scopeId, 'checking')
      const session = await opts.openSession(
        {
          phase: 'checks',
          treePath: tree.dir,
          treeAccess: 'read-write',
          readOnlyMounts: [tree.base.mount],
          network: { kind: 'none' },
          timeoutMs: limitMs + SESSION_GRACE_MS
        },
        signal
      )
      const runs: ShellRun[] = []
      let failure: GateFailure | null = null
      const deadline = Date.now() + limitMs
      try {
        for (const command of commands) {
          const timeoutMs = Math.max(MIN_COMMAND_MS, deadline - Date.now())
          const run = await runShellCommand({ session, base: tree.base, command, timeoutMs, signal })
          runs.push(run)
          if (!run.stopped) continue
          const skipped = commands.length - runs.length
          failure = {
            ok: false,
            reason: 'resource-limit',
            message:
              `Check \`${command}\` was stopped: ${run.stopped.message}.` +
              (skipped > 0 ? ` ${skipped} later check(s) did not run.` : ''),
            evidencePaths: [],
            repairable: false
          }
          break
        }
      } finally {
        // The results stand either way. A guest that cannot be removed stays recorded for doctor.
        await session.close().catch(() => {})
      }
      const failures = runs
        .filter((r) => r.result.status !== 'passed')
        .map((r) => ({ ...r.result, output: r.output }))
      const workspacePaths = [session.workspacePath, ...pathSpellings(tree.dir)]
      return {
        runs,
        failure,
        fingerprint:
          failures.length > 0 ? fingerprintFailures(failures, workspacePaths) : null,
        fingerprints: Object.fromEntries(
          failures.map((f) => [f.command, fingerprintFailures([f], workspacePaths)])
        ),
        imageDigest: session.imageDigest,
        unsandboxed: session.unsandboxed,
        remainingMs: deadline - Date.now(),
        workspacePaths
      }
    })

  /** `execute`, with a failed dependency setup as the failing command. */
  const attempt = async (
    treeSha: string,
    commands: string[],
    signal: AbortSignal,
    limitMs?: number,
    scopeId?: string
  ): Promise<Execution> => {
    try {
      return await execute(treeSha, commands, signal, limitMs, scopeId)
    } catch (err) {
      if (!(err instanceof DependencySetupError)) throw err
      const { fingerprint } = err.failure
      return {
        runs: [{ result: err.result, output: '', stopped: null }],
        failure: err.failure,
        fingerprint: fingerprint ?? null,
        fingerprints: fingerprint ? { [err.result.command]: fingerprint } : {},
        remainingMs: 0,
        workspacePaths: [],
        ...err.session
      }
    }
  }

  /**
   * Runs the failed commands once more when the failure looks like a flaky test. Returns the
   * passing repeat, or null when the first result stands.
   */
  const repeatFlaky = async (
    input: Parameters<CheckRunner['run']>[0],
    done: Execution
  ): Promise<
    | { repeat: Execution; flaky: NonNullable<CheckRecord['flaky']> }
    | { cancelled: GateFailure }
    | null
  > => {
    const { kind, changedPaths, treeSha, signal } = input
    if ((kind !== 'subtask' && kind !== 'wave') || !changedPaths || done.failure) return null
    const failed = done.runs.filter((r) => r.result.status !== 'passed')
    if (failed.length === 0 || failed.some((r) => r.result.status !== 'failed')) return null
    const needed = failed.reduce((sum, r) => sum + r.result.durationMs, REPEAT_MARGIN_MS)
    if (done.remainingMs < needed) return null
    const tree = await git.listTree(treeSha)
    const files = failed.map((r) => findFailingTestFiles(r.output, done.workspacePaths, tree))
    const all = files.flat()
    const changed = new Set(changedPaths)
    // A command without a named test file failed for an unknown reason, so it stands.
    if (files.some((list) => list.length === 0) || all.some((file) => changed.has(file))) return null

    const repeat = await attempt(
      treeSha,
      failed.map((r) => r.result.command),
      signal,
      done.remainingMs,
      input.scopeId
    )
    if (repeat.failure && repeat.runs.at(-1)?.stopped?.cancelled) {
      return { cancelled: repeat.failure }
    }
    if (repeat.failure || repeat.runs.some((r) => r.result.status !== 'passed')) return null
    return {
      repeat,
      flaky: failed.map((r, i) => ({
        command: r.result.command,
        files: files[i]!,
        firstResult: r.result
      }))
    }
  }

  return {
    async run(input) {
      const { ctx, scopeId, treeSha, signal } = input
      signal.throwIfAborted()
      const commands = combineCheckCommands(input.commands)

      const sources = input.reuse ?? []
      const reusedResults = new Map<string, CheckCommandResult>()
      const reused: NonNullable<CheckRecord['reused']> = []
      for (const { scopeId: from, checkId, results } of sources) {
        const taken = results.filter(
          (r) =>
            r.status === 'passed' && commands.includes(r.command) && !reusedResults.has(r.command)
        )
        if (taken.length === 0) continue
        for (const result of taken) reusedResults.set(result.command, result)
        reused.push({ scopeId: from, checkId, commands: taken.map((r) => r.command) })
      }
      const missing = commands.filter((command) => !reusedResults.has(command))

      let done: Execution = {
        runs: [],
        failure: null,
        fingerprint: null,
        fingerprints: {},
        imageDigest: null,
        unsandboxed: false,
        remainingMs: 0,
        workspacePaths: []
      }
      if (missing.length > 0) done = await attempt(treeSha, missing, signal, undefined, scopeId)
      // Records have no status for a cancelled command, and it says nothing about the tree.
      if (done.failure && done.runs.at(-1)?.stopped?.cancelled) return done.failure

      let ran = done.runs.map((r) => r.result)
      let flaky: CheckRecord['flaky']
      const repeated = await repeatFlaky(input, done)
      if (repeated && 'cancelled' in repeated) return repeated.cancelled
      if (repeated) {
        flaky = repeated.flaky
        const passing = new Map(repeated.repeat.runs.map((r) => [r.result.command, r.result]))
        ran = ran.map((r) => passing.get(r.command) ?? r)
        done = { ...done, fingerprint: null, fingerprints: {} }
      }

      const byCommand = new Map([...reusedResults, ...ran.map((r) => [r.command, r] as const)])
      const results = [
        // A failed setup is a command of its own.
        ...ran.filter((r) => !commands.includes(r.command)),
        ...commands.flatMap((command) => byCommand.get(command) ?? [])
      ].map((r) => {
        const own = done.fingerprints[r.command]
        return own ? { ...r, failureFingerprint: own } : r
      })
      const failed = results.filter((r) => r.status !== 'passed')
      // What was only taken over ran in the environment of its source.
      const imageDigest =
        done.imageDigest ??
        (reused.length > 0
          ? (loadImplementationRecords(opts.taskDir).check.find(
              (c) => c.scopeId === reused[0]!.scopeId && c.id === reused[0]!.checkId
            )?.imageDigest ?? null)
          : null)
      const unsandboxed = done.unsandboxed || (reused.length > 0 && ctx.unsandboxed)
      const { record, path: recordPath } = await writeImplementationRecord(opts.taskDir, 'check', {
        scopeId,
        kind: input.kind,
        // `smartflows check` has a context but no run record.
        ...(/^run-\d{2,}$/.test(ctx.runId) ? { runId: ctx.runId } : {}),
        ...(input.buildId ? { buildId: input.buildId } : {}),
        treeSha,
        codeTreeSha: input.codeTreeSha,
        graphSha256: ctx.graphSha256,
        configHash: input.configHash ?? ctx.configHash,
        imageDigest,
        audit: input.audit ?? null,
        results,
        passed: failed.length === 0,
        failureFingerprint: done.fingerprint,
        ...(input.final ? { final: true } : {}),
        ...(reused.length > 0 ? { reused } : {}),
        ...(flaky ? { flaky } : {}),
        ...(unsandboxed ? { unsandboxed: true as const } : {})
      })
      if (failed.length === 0) return { ok: true, record, recordPath }

      const fingerprint = {
        ...(done.fingerprint ? { fingerprint: done.fingerprint } : {}),
        ...(Object.keys(done.fingerprints).length > 0 ? { fingerprints: done.fingerprints } : {})
      }
      if (done.failure) return { ...done.failure, evidencePaths: [recordPath], ...fingerprint }
      return {
        ok: false,
        reason: 'checks-failed',
        message: `${failed.length} of ${results.length} check(s) failed: ${failed.map(describe).join(', ')}`,
        evidencePaths: [recordPath],
        repairable: true,
        repairMessage: failed
          .map((r) =>
            formatCommandFailure({ command: r.command, exitCode: r.exitCode, output: r.outputTail })
          )
          .join('\n\n'),
        ...fingerprint
      }
    }
  }
}

/**
 * Runs the configured checks on the run's base tree. No builder has worked on it yet, so a
 * failure is `baseline-red` and never repairable. Resource limits keep their own reason.
 */
export async function runBaselineChecks(
  runner: CheckRunner,
  input: {
    ctx: RunContext
    treeSha: string
    codeTreeSha: string
    /** `implementation.checks`, or `finalChecks` for the final baseline. */
    commands: string[]
    /** The final hash, together with `final`. */
    configHash?: string
    final?: boolean
    signal: AbortSignal
  }
): ReturnType<CheckRunner['run']> {
  const outcome = await runner.run({ ...input, scopeId: 'baseline', kind: 'baseline' })
  if (outcome.ok || outcome.reason !== 'checks-failed') return outcome
  const { repairMessage: _, ...failure } = outcome
  return {
    ...failure,
    reason: 'baseline-red',
    message: `The base already fails before any subtask ran. ${outcome.message}`,
    repairable: false
  }
}

export type CheckTarget =
  | {
      ok: true
      source: 'integration-tip' | 'checkpoint'
      treeSha: string
      codeTreeSha: string
      /** The build behind a checkpoint. Its `baseTreeSha` is the diff base for the audit. */
      build: BuildRecord | null
    }
  | { ok: false; message: string }

/** Decides which tree `smartflows check` looks at. */
export async function resolveCheckTarget(params: {
  git: HardenedGit
  scopeId: string
  /** `ImplementationState.landedSubtaskIds` holds the subtask, or the scope is a wave. */
  landed: boolean
  records: Pick<ImplementationRecords, 'build'>
  gitFacts: Pick<GitFacts, 'branch' | 'tipTreeSha' | 'tipCodeTreeSha'>
}): Promise<CheckTarget> {
  const { git, scopeId, gitFacts } = params
  if (params.landed) {
    const { tipTreeSha, tipCodeTreeSha } = gitFacts
    if (!tipTreeSha || !tipCodeTreeSha) {
      return { ok: false, message: `Integration branch '${gitFacts.branch}' does not exist.` }
    }
    return {
      ok: true,
      source: 'integration-tip',
      treeSha: tipTreeSha,
      codeTreeSha: tipCodeTreeSha,
      build: null
    }
  }
  const builds = params.records.build.filter((b) => b.scopeId === scopeId)
  // The same choice as the state evaluation, or the new record would not count there.
  const build = builds.findLast((b) => b.status === 'completed') ?? builds.at(-1)
  if (!build) return { ok: false, message: `${scopeId} has no build to check yet.` }
  const commit = await git.resolveCommit(build.checkpointRef)
  if (!commit || (await git.treeOf(commit)) !== build.treeSha) {
    return {
      ok: false,
      message: `Checkpoint ${build.checkpointRef} of ${scopeId} is missing or was changed.`
    }
  }
  const { treeSha, codeTreeSha } = build
  return { ok: true, source: 'checkpoint', treeSha, codeTreeSha, build }
}
