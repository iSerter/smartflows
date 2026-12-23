import type { ImplementationSandboxConfig } from '../../schemas/config'
import type { BuildRecord, CheckCommandResult } from '../../schemas/implementation'
import type {
  CheckRunner,
  DependencyProvisioner,
  GateFailure,
  GitFacts,
  PhaseSessionOpener,
  RunContext
} from './contracts'
import type { HardenedGit } from './gitPlumbing'
import { formatCommandFailure } from './prompts'
import { writeImplementationRecord, type ImplementationRecords } from './records'
import {
  DependencySetupError,
  fingerprintFailures,
  pathSpellings,
  runShellCommand,
  withPhaseTree,
  type ShellRun
} from './setup'

const SESSION_GRACE_MS = 60_000
const MIN_COMMAND_MS = 1000

/** Joins command lists in order. Only exact duplicates are dropped. */
export function combineCheckCommands(...lists: ReadonlyArray<readonly string[]>): string[] {
  return [...new Set(lists.flat())].filter((command) => command.trim() !== '')
}

export interface CreateCheckRunnerOptions {
  taskDir: string
  git: HardenedGit
  /** `checkTimeoutMinutes` is the budget of one whole run, not of each command. */
  sandbox: Pick<ImplementationSandboxConfig, 'checkTimeoutMinutes'>
  openSession: PhaseSessionOpener
  provisionDependencies?: DependencyProvisioner
  workRootDir?: string
}

interface Execution {
  runs: ShellRun[]
  /** Failure that ended the run early or happened before any command. */
  failure: GateFailure | null
  fingerprint: string | null
  imageDigest: string | null
  unsandboxed: boolean
}

const describe = (r: CheckCommandResult): string =>
  `\`${r.command}\` (${r.status === 'failed' ? `exit code ${r.exitCode}` : r.status})`

export function createCheckRunner(opts: CreateCheckRunnerOptions): CheckRunner {
  const { git, workRootDir } = opts
  const budgetMs = Math.ceil(opts.sandbox.checkTimeoutMinutes * 60_000)

  const execute = (treeSha: string, commands: string[], signal: AbortSignal): Promise<Execution> =>
    // The guest gets a repository, because checks such as `vitest --changed`, turbo or a
    // "generated files are committed" test call git. Its only commit is the checked tree.
    withPhaseTree({ git, treeSha, label: 'checks', workRootDir, signal }, async (tree) => {
      await opts.provisionDependencies?.({ dir: tree.dir, treeSha, signal })
      const session = await opts.openSession(
        {
          phase: 'checks',
          treePath: tree.dir,
          treeAccess: 'read-write',
          readOnlyMounts: [tree.base.mount],
          network: { kind: 'none' },
          timeoutMs: budgetMs + SESSION_GRACE_MS
        },
        signal
      )
      const runs: ShellRun[] = []
      let failure: GateFailure | null = null
      try {
        const deadline = Date.now() + budgetMs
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
      return {
        runs,
        failure,
        fingerprint:
          failures.length > 0
            ? fingerprintFailures(failures, [session.workspacePath, ...pathSpellings(tree.dir)])
            : null,
        imageDigest: session.imageDigest,
        unsandboxed: session.unsandboxed
      }
    })

  return {
    async run(input) {
      const { ctx, scopeId, treeSha, signal } = input
      signal.throwIfAborted()
      const commands = combineCheckCommands(input.commands)

      let done: Execution = {
        runs: [],
        failure: null,
        fingerprint: null,
        imageDigest: null,
        unsandboxed: false
      }
      if (commands.length > 0) {
        try {
          done = await execute(treeSha, commands, signal)
        } catch (err) {
          if (!(err instanceof DependencySetupError)) throw err
          done = {
            runs: [{ result: err.result, output: '', stopped: null }],
            failure: err.failure,
            fingerprint: err.failure.fingerprint ?? null,
            ...err.session
          }
        }
      }
      // Records have no status for a cancelled command, and it says nothing about the tree.
      if (done.failure && done.runs.at(-1)?.stopped?.cancelled) return done.failure

      const results = done.runs.map((r) => r.result)
      const failed = results.filter((r) => r.status !== 'passed')
      const { record, path: recordPath } = await writeImplementationRecord(opts.taskDir, 'check', {
        scopeId,
        kind: input.kind,
        // `smartflows check` has a context but no run record.
        ...(/^run-\d{2,}$/.test(ctx.runId) ? { runId: ctx.runId } : {}),
        ...(input.buildId ? { buildId: input.buildId } : {}),
        treeSha,
        codeTreeSha: input.codeTreeSha,
        graphSha256: ctx.graphSha256,
        configHash: ctx.configHash,
        imageDigest: done.imageDigest,
        audit: input.audit ?? null,
        results,
        passed: failed.length === 0,
        failureFingerprint: done.fingerprint,
        ...(done.unsandboxed ? { unsandboxed: true as const } : {})
      })
      if (failed.length === 0) return { ok: true, record, recordPath }

      const fingerprint = done.fingerprint ? { fingerprint: done.fingerprint } : {}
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
    /** `implementation.checks`. */
    commands: string[]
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
