import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  RunQueue,
  type CliAgentRegistry,
  type CliRunRequest,
  type CliRunResult,
  type StructuredValidationOutcome
} from '@iserter/cli-agents'
import { SandboxUnavailableError } from '../../sandbox/drivers/unavailable'
import { GuestFrameParser } from '../../sandbox/protocol'
import { SandboxedProvider, type SandboxedProviderOptions } from '../../sandbox/sandboxedProvider'
import type { ExecResult, SandboxMount, SandboxSession } from '../../sandbox/types'
import { NotesArtifactSchema } from '../../schemas/artifacts'
import type { AgentConfig, EffectiveSmartFlowsConfig } from '../../schemas/config'
import {
  BuilderReportSchema,
  type BuilderReport,
  type CodeFindingsLedgerEntry
} from '../../schemas/implementation'
import { BUILDER_REPORT_OUTPUT_JSON_SCHEMA } from '../../schemas/jsonSchemas'
import { AgentUnavailableError, resolveCallableAgentId } from '../pairing'
import { renderNotesMarkdown } from '../renderers'
import { readJsonIfExists, sha256Text } from '../utils'
import type { SmartFlowsLiveEvent } from '../workflows'
import type { ActivitySink } from './activity'
import { captureTree, checkoutTreeInto, createOwnedDir, exportGuestBase, removeTree } from './buildTrees'
import { currentAcknowledgements, writeBuildWithCheckpoint } from './candidates'
import {
  AGENT_SETTINGS_GLOBS,
  PROTECTED_PATH_GLOBS,
  type BuildRequest,
  type BuilderInvoker,
  type DependencyProvisioner,
  type GateFailure,
  type PhaseSessionOpener
} from './contracts'
import { matchPathGlob } from './diffAudit'
import type { HardenedGit } from './gitPlumbing'
import {
  CONTEXT_FILES,
  buildBuilderPrompt,
  fenceUntrusted,
  formatCommandFailure,
  truncateText,
  type AgentBuildCause,
  type ContextFileKey
} from './prompts'
import { loadImplementationRecords, redactAndBound, sinceFreshStart } from './records'
import { DependencySetupError } from './setup'

const CONTEXT_MOUNT = 'context'
const MAX_FAILURE_HISTORY_CHARS = 100_000
const MAX_ERROR_BYTES = 4096

type ContextFiles = Partial<Record<ContextFileKey, string>>
type BuildOutcome = Awaited<ReturnType<BuilderInvoker['build']>>

export interface CreateBuilderInvokerOptions {
  git: HardenedGit
  taskDir: string
  config: EffectiveSmartFlowsConfig
  openSession: PhaseSessionOpener
  /**
   * Builds the run-specific registry, normally with `createSandboxedRegistry`. The given
   * opener adds this builder's mounts and watches each session, so it must be passed on.
   */
  createRegistry: (openSession: SandboxedProviderOptions['openSession']) => CliAgentRegistry
  provisionDependencies?: DependencyProvisioner
  onEvent?: (event: SmartFlowsLiveEvent) => void
  /** Display only. */
  activity?: ActivitySink
  /** Provider lock directory, when it is not the default. */
  lockDir?: string
  workRootDir?: string
}

/** One agent working on one directory, and what its sandbox reported about itself. */
interface Attempt {
  mounts: SandboxMount[]
  /** Called before every session after the first, which must not see earlier edits. */
  reset: () => Promise<void>
  onOpen: (session: SandboxSession) => void
  repositoryFor: Awaited<ReturnType<typeof exportGuestBase>>['repositoryFor']
  sessions: number
  unsandboxed: boolean
  outOfMemory: boolean
  /** The guest may still be running, so its directory cannot be trusted. */
  teardownError: unknown
  /** The sandbox or guest runner failed, as opposed to the agent. */
  broken: string | null
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

const failure = (
  reason: GateFailure['reason'],
  message: string,
  evidencePaths: string[] = []
): GateFailure => ({ ok: false, reason, message, evidencePaths, repairable: false })

const stopped = (): GateFailure => failure('stopped', 'The build was cancelled.')

function redactStrings<T>(value: T): T {
  if (typeof value === 'string') return redactAndBound(value) as T
  if (Array.isArray(value)) return value.map(redactStrings) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, redactStrings(v)])) as T
  }
  return value
}

/** Checked again after redaction, because removing colour codes can empty a required field. */
function validateReport(candidate: unknown): StructuredValidationOutcome {
  const raw = BuilderReportSchema.safeParse(candidate)
  const parsed = raw.success ? BuilderReportSchema.safeParse(redactStrings(raw.data)) : raw
  if (parsed.success) return { ok: true, data: parsed.data }
  return {
    ok: false,
    errors: parsed.error.issues.map((i) => `${i.path.join('.') || '$'}: ${i.message}`)
  }
}

/**
 * `SandboxedProvider` reports a broken guest and a crashed CLI with the same error code, but
 * only the second one is the agent's fault. The guest's own final frame tells them apart.
 */
function watchSession(session: SandboxSession, attempt: Attempt): SandboxSession {
  return {
    id: session.id,
    driverId: session.driverId,
    imageDigest: session.imageDigest,
    unsandboxed: session.unsandboxed,
    workspacePath: session.workspacePath,
    runnerCommand: session.runnerCommand,
    proxyUrl: session.proxyUrl,
    mountPath: (name) => session.mountPath(name),
    async exec(cmd, opts = {}) {
      const parser = new GuestFrameParser(() => {})
      let result: ExecResult
      try {
        result = await session.exec(cmd, {
          ...opts,
          onStdout: (chunk) => {
            opts.onStdout?.(chunk)
            parser.push(chunk)
          }
        })
      } catch (err) {
        attempt.broken = errorText(err)
        throw err
      }
      attempt.outOfMemory = result.status === 'resource-killed'
      if (result.status === 'exited') {
        try {
          const final = parser.finish()
          if (final.t === 'error') attempt.broken = `Guest runner: ${final.message}`
          else if (final.result.op !== 'agent') attempt.broken = 'The guest answered a different operation'
        } catch (err) {
          const tail = result.stderr.trim().slice(-500)
          attempt.broken = `${errorText(err)}${tail ? `: ${tail}` : ''}`
        }
      }
      return result
    },
    async close() {
      try {
        await session.close()
      } catch (err) {
        attempt.teardownError = err
        throw err
      }
    }
  }
}

/** Runs one build, repair, revision or integration-fix attempt by an AI CLI in a sandbox. */
export function createBuilderInvoker(opts: CreateBuilderInvokerOptions): BuilderInvoker {
  const { git, taskDir, config } = opts
  const { builder, integration } = config.implementation
  const timeoutMs = Math.round(config.safety.stepTimeoutMinutes * 60_000)
  /** Keyed by tree directory, which is all a provider knows about its attempt. */
  const attempts = new Map<string, Attempt>()

  const registry = opts.createRegistry(async (request) => {
    const attempt = attempts.get(request.treePath)
    if (!attempt) throw new Error(`No build is running in ${request.treePath}`)
    if (attempt.teardownError) throw attempt.teardownError
    // The provider opens a second session when a login expired, possibly halfway through.
    if (attempt.sessions++ > 0) await attempt.reset()
    const session = await opts.openSession(
      {
        phase: request.phase,
        treePath: request.treePath,
        treeAccess: request.treeAccess,
        readOnlyMounts: attempt.mounts,
        network: { kind: 'allowlist', hosts: request.allowedHosts },
        timeoutMs: request.timeoutMs
      },
      request.signal
    )
    attempt.unsandboxed = session.unsandboxed
    const watched = watchSession(session, attempt)
    try {
      attempt.onOpen(session)
      return { session: watched, repository: attempt.repositoryFor(session) }
    } catch (err) {
      await watched.close().catch(() => {})
      throw err
    }
  })
  const queue = new RunQueue({ registry, lockDir: opts.lockDir, concurrency: config.concurrency })

  // ── Context ──────────────────────────────────────────────────────────

  const failureHistory = (
    req: BuildRequest,
    records: ReturnType<typeof loadImplementationRecords>
  ): string | null => {
    const { scopeId } = req.item
    const entries: Array<{ at: string; id: string; text: string }> = []
    for (const b of records.build) {
      if (b.scopeId !== scopeId) continue
      const text = [b.errorMessage, b.audit?.repairMessage].filter(Boolean).join('\n\n')
      if (text) entries.push({ at: b.createdAt, id: b.id, text })
    }
    for (const c of records.check) {
      if (c.scopeId !== scopeId || c.passed) continue
      const text = c.results
        .filter((r) => r.status !== 'passed')
        .map((r) => formatCommandFailure({ command: r.command, exitCode: r.exitCode, output: r.outputTail }))
        .join('\n\n')
      if (text) entries.push({ at: c.createdAt, id: c.id, text })
    }
    entries.sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    // The prompt may have to shorten this round's feedback, so the file has all of it.
    if (req.feedback) entries.push({ at: '', id: 'This round', text: req.feedback })
    if (entries.length === 0) return null
    const text = entries.map((e) => `## ${e.id}\n\n${e.text}`).join('\n\n')
    return fenceUntrusted(
      'Failures of earlier attempts, oldest first',
      truncateText(text, MAX_FAILURE_HISTORY_CHARS, 'tail'),
      { maxChars: Infinity }
    )
  }

  const collectContext = (req: BuildRequest, plan: string): ContextFiles => {
    const files: ContextFiles = { spec: req.item.specMarkdown, plan }
    const notes = readJsonIfExists(path.join(taskDir, 'data', '00-notes.json'), NotesArtifactSchema)
    if (notes && notes.notes.length > 0) files.notes = renderNotesMarkdown(notes)

    const records = loadImplementationRecords(taskDir)
    const failures = failureHistory(req, records)
    if (failures) files.failures = failures
    // Each record covers one build's findings. The newest answer to a finding counts.
    const ledger = new Map<string, CodeFindingsLedgerEntry>()
    if (req.cause !== 'initial') {
      for (const { scopeId, entries } of sinceFreshStart(records, req.item.scopeId)['findings-ledger']) {
        if (scopeId === req.item.scopeId) for (const e of entries) ledger.set(e.findingId, e)
      }
    }
    if (ledger.size > 0) files.findingsLedger = JSON.stringify([...ledger.values()], null, 2)
    return files
  }

  const writeContext = (dir: string, files: ContextFiles): SandboxMount => {
    fs.mkdirSync(dir, { mode: 0o755 })
    for (const [key, content] of Object.entries(files)) {
      const { file } = CONTEXT_FILES[key as ContextFileKey]
      fs.writeFileSync(path.join(dir, file), content, { mode: 0o644 })
    }
    return { name: CONTEXT_MOUNT, hostPath: dir }
  }

  // ── Running one agent ────────────────────────────────────────────────

  const runAgent = async (params: {
    req: BuildRequest
    cause: AgentBuildCause
    agentId: string
    agent: AgentConfig
    tree: string
    contextFiles: ContextFiles
    attempt: Omit<Attempt, 'onOpen'>
  }): Promise<{ result: CliRunResult; attempt: Attempt }> => {
    const { req, agentId, agent, tree } = params
    const { item, ctx } = req
    const agentRunId = `implement-${agentId}-${randomUUID().slice(0, 6)}`
    const run = { agentRunId, taskSlug: ctx.slug, agentId }
    const logFile = path.join(taskDir, '.smartflows', 'logs', `${agentRunId}.jsonl`)
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const appendLog = (entry: Record<string, unknown>): void => {
      try {
        const timestamp = new Date().toISOString()
        fs.appendFileSync(logFile, `${JSON.stringify({ timestamp, ...entry })}\n`, 'utf-8')
      } catch {
        /* best-effort log */
      }
    }

    const cliRequest: CliRunRequest = {
      cwd: tree,
      prompt: '',
      model: agent.model,
      effort: agent.effort,
      mode: 'write',
      timeoutMs,
      outputMode: 'json',
      jsonSchema: BUILDER_REPORT_OUTPUT_JSON_SCHEMA,
      validateOutput: validateReport,
      signal: req.signal,
      onEvent: (event) => {
        appendLog({ type: 'event', event })
        opts.onEvent?.({ type: 'agent-cli-event', ...run, event })
      }
    }
    const attempt: Attempt = {
      ...params.attempt,
      onOpen: (session) => {
        // Only an open session knows where the context is mounted. The provider reads the
        // prompt after opening, and refuses the empty one if that order ever changes.
        cliRequest.prompt = buildBuilderPrompt({
          cause: params.cause,
          unsandboxed: session.unsandboxed,
          item,
          context: {
            dir: session.mountPath(CONTEXT_MOUNT),
            files: Object.keys(params.contextFiles) as ContextFileKey[]
          },
          tasksDir: config.tasksDir,
          ...(req.cleanupFindingIds ? { cleanup: true } : {}),
          hotFiles: integration.hotFiles,
          protectedPaths: [...PROTECTED_PATH_GLOBS],
          feedback: req.feedback,
          openFindings: req.openFindings
        })
        appendLog({
          type: 'prompt',
          agentRunId,
          agentId,
          scopeId: item.scopeId,
          cause: req.cause,
          provider: agent.provider,
          model: agent.model,
          cwd: tree,
          prompt: cliRequest.prompt
        })
      }
    }

    const startedAt = new Date()
    opts.onEvent?.({
      type: 'agent-run-started',
      ...run,
      command: 'implement',
      provider: agent.provider,
      model: agent.model,
      startedAt: startedAt.toISOString()
    })
    let result: CliRunResult | null = null
    let problem: string | null = null
    attempts.set(tree, attempt)
    opts.activity?.set(item.scopeId, 'building', { agentId, agentRunId })
    try {
      result = await queue.enqueue(agent.provider, cliRequest, { runId: agentRunId })
      if (attempt.teardownError) throw attempt.teardownError
      if (attempt.broken) throw new Error(`The sandbox failed: ${redactAndBound(attempt.broken, MAX_ERROR_BYTES)}`)
      problem = result.error?.message ?? null
      return { result, attempt }
    } catch (err) {
      problem = errorText(err)
      throw err
    } finally {
      attempts.delete(tree)
      appendLog({ type: 'result', agentId, result, ...(problem ? { errorMessage: problem } : {}) })
      opts.onEvent?.({
        type: 'agent-run-finished',
        ...run,
        ok: problem === null,
        durationMs: result?.durationMs ?? Date.now() - startedAt.getTime(),
        tokensIn: result?.tokensIn,
        tokensOut: result?.tokensOut,
        ...(problem ? { errorMessage: problem } : {})
      })
    }
  }

  // ── Recording ────────────────────────────────────────────────────────

  const recordBuild = async (params: {
    req: BuildRequest
    requestedAgentId: string
    agentId: string
    agent: AgentConfig
    tree: string
    result: CliRunResult
    attempt: Attempt
  }): Promise<BuildOutcome> => {
    const { req, agentId, agent, result, attempt } = params
    const { ctx, item, baseCommitSha, baseTreeSha, startTreeSha } = req
    // No abort signal from here on: finished work is worth keeping even if a stop arrives now.
    const treeSha = await captureTree({ git, dir: params.tree, baseTreeSha: startTreeSha })
    const codeTreeSha = await git.computeCodeTreeSha(treeSha, config.tasksDir)
    const audit = await req.audit(treeSha)

    const limit = result.timedOut
      ? `exceeded ${Math.round(timeoutMs / 1000)}s`
      : attempt.outOfMemory
        ? 'exceeded the sandbox memory limit'
        : null
    const problem =
      limit ??
      (result.error
        ? `failed (${result.error.code}): ${redactAndBound(result.error.message, MAX_ERROR_BYTES)}`
        : null)
    const { record, path: recordPath } = await writeBuildWithCheckpoint({
      git,
      taskDir,
      slug: ctx.slug,
      draft: {
        scopeId: item.scopeId,
        runId: ctx.runId,
        cause: req.cause,
        ...(req.passId ? { passId: req.passId } : {}),
        status: result.timedOut ? 'timed-out' : problem ? 'failed' : 'completed',
        requestedAgentId: params.requestedAgentId,
        agentId,
        family: agent.family,
        configuredModel: agent.model,
        ...(result.reportedModel ? { reportedModel: redactAndBound(result.reportedModel, 200) } : {}),
        baseCommitSha,
        baseTreeSha,
        startTreeSha,
        treeSha,
        codeTreeSha,
        subtaskSpecSha256: item.subtaskSpecSha256,
        ...(req.cleanupFindingIds ? { cleanupFindingIds: req.cleanupFindingIds } : {}),
        audit,
        report: problem ? null : (result.structuredOutput as BuilderReport),
        ...(problem ? { errorMessage: `Builder '${agentId}' ${problem}` } : {}),
        ...(attempt.unsandboxed ? { unsandboxed: true as const } : {})
      }
    })
    if (problem) {
      const reason = limit ? 'resource-limit' : 'agent-unavailable'
      return failure(reason, `Builder '${agentId}' ${problem}`, [recordPath])
    }
    return { ok: true, record, recordPath, noChange: treeSha === startTreeSha }
  }

  // ── Attempts ─────────────────────────────────────────────────────────

  /** Null when the agent has no quota or login. Its directory is gone by then. */
  const tryAgent = async (params: {
    req: BuildRequest
    cause: AgentBuildCause
    requestedAgentId: string
    agentId: string
    agent: AgentConfig
    contextFiles: ContextFiles
  }): Promise<BuildOutcome | { unavailable: string }> => {
    const { req } = params
    const { startTreeSha: treeSha, signal } = req
    const owned = createOwnedDir({
      repoRoot: git.repoRoot,
      label: `build-${req.item.scopeId}`,
      workRootDir: opts.workRootDir
    })
    try {
      const tree = path.join(owned.dir, 'tree')
      let setupProblem: string | null = null
      const fill = async (): Promise<void> => {
        removeTree(tree)
        fs.mkdirSync(tree, { mode: 0o700 })
        await checkoutTreeInto(git, treeSha, tree, signal)
        // Opens a session of its own, so it has to end before the agent's session opens.
        try {
          await opts.provisionDependencies?.({ dir: tree, treeSha, signal })
        } catch (err) {
          if (!(err instanceof DependencySetupError) || !err.failure.repairable) throw err
          // An earlier attempt broke the dependencies, and only a builder can repair that.
          setupProblem = err.failure.repairMessage ?? err.failure.message
        }
      }
      const base = await exportGuestBase({
        git,
        baseTreeSha: req.baseTreeSha,
        dir: path.join(owned.dir, 'base')
      })
      const context = writeContext(path.join(owned.dir, 'context'), params.contextFiles)
      // Not inside `fill`, which also runs while the agent is at work.
      opts.activity?.set(req.item.scopeId, 'setup')
      await fill()

      const feedback = [
        req.feedback,
        setupProblem && `Dependencies are not installed, because setup failed:\n\n${setupProblem}`
      ]
        .filter(Boolean)
        .join('\n\n')
      const { result, attempt } = await runAgent({
        ...params,
        req: { ...req, feedback: feedback || undefined },
        tree,
        attempt: {
          mounts: [base.mount, context],
          reset: fill,
          repositoryFor: base.repositoryFor,
          sessions: 0,
          unsandboxed: false,
          outOfMemory: false,
          teardownError: null,
          broken: null
        }
      })
      const code = result.timedOut ? undefined : result.error?.code
      if (code === 'cancelled') return stopped()
      if (code === 'quota-exceeded' || code === 'provider-not-authenticated') {
        return { unavailable: `${code}: ${redactAndBound(result.error!.message, MAX_ERROR_BYTES)}` }
      }
      return await recordBuild({ ...params, tree, result, attempt })
    } finally {
      owned.cleanup()
    }
  }

  /**
   * An earlier attempt may have written settings that loosen the permissions of the next CLI.
   * In a sandbox that changes nothing, but here those permissions are all there is.
   */
  const restoreAgentSettings = async (req: BuildRequest): Promise<BuildRequest> => {
    const { item, startTreeSha, baseTreeSha } = req
    if (startTreeSha === baseTreeSha) return req
    const accepted = new Set(
      currentAcknowledgements(loadImplementationRecords(taskDir))
        .filter((a) => a.subtaskId === item.scopeId)
        .map((a) => a.path)
    )
    const restored = await git.restorePaths(
      startTreeSha,
      baseTreeSha,
      (p) => AGENT_SETTINGS_GLOBS.some((glob) => matchPathGlob(glob, p)) && !accepted.has(p)
    )
    if (restored === startTreeSha) return req
    const note = 'Changes to agent settings of an earlier attempt were undone. Do not make them again.'
    return { ...req, startTreeSha: restored, feedback: [req.feedback, note].filter(Boolean).join('\n\n') }
  }

  const buildWithFallback = async (
    req: BuildRequest,
    cause: AgentBuildCause
  ): Promise<BuildOutcome> => {
    const { item, ctx } = req
    const plan = fs.readFileSync(path.join(taskDir, '02-master-plan.md'), 'utf-8')
    if (sha256Text(plan) !== ctx.masterSha256) {
      return failure('approval-changed', 'The Master Plan changed after this run started.')
    }
    const contextFiles = collectContext(req, plan)
    const requestedAgentId =
      req.builderOverride ??
      builder.perSubtask[item.scopeId] ??
      builder.perWave[String(item.wave)] ??
      builder.agent

    const unavailable = new Map<string, string>()
    for (;;) {
      let picked: ReturnType<typeof resolveCallableAgentId>
      try {
        picked = resolveCallableAgentId({
          requestedAgentId,
          config,
          detections: await registry.detectAll({ force: unavailable.size > 0 }),
          avoidAgentIds: new Set(unavailable.keys())
        })
      } catch (err) {
        if (!(err instanceof AgentUnavailableError)) throw err
        const tried = [...unavailable].map(([id, why]) => ` '${id}' stopped with ${why}`)
        return failure('agent-unavailable', `${err.message}${tried.join('')}`)
      }
      const { agentId, agent } = picked
      if (!(registry.get(agent.provider) instanceof SandboxedProvider)) {
        throw new SandboxUnavailableError(
          `Builder '${agentId}' uses '${agent.provider}', which would run outside the sandbox.`,
          'Choose a builder whose CLI runs in the sandbox.'
        )
      }
      const outcome = await tryAgent({ req, cause, requestedAgentId, agentId, agent, contextFiles })
      if (!('unavailable' in outcome)) return outcome
      unavailable.set(agentId, outcome.unavailable)
    }
  }

  return {
    async build(req): Promise<BuildOutcome> {
      const { cause, signal } = req
      if (cause === 'hook-reformat' || cause === 'lockfile-refresh') {
        throw new Error(`'${cause}' builds are made by the engine, not by an agent`)
      }
      if (signal.aborted) return stopped()
      try {
        return await buildWithFallback(
          req.ctx.unsandboxed ? await restoreAgentSettings(req) : req,
          cause
        )
      } catch (err) {
        // Aborting makes git, setup and sandbox calls fail in many ways. None is a defect.
        if (signal.aborted) return stopped()
        if (err instanceof DependencySetupError) return err.failure
        throw err
      }
    }
  }
}
