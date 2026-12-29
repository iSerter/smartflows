import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import type { Command } from 'commander'
import { previewBatchCost, type BatchCostPreview, type DoctorReport } from '../engine/configLoader'
import { HardenedGit } from '../engine/implementation/gitPlumbing'
import { findUncommittedOwnedPaths, requireApprovedGraph } from '../engine/implementation/preflight'
import { recordRelPath } from '../engine/implementation/records'
import { selectSubtasks } from '../engine/implementation/scheduler'
import type { CheckResult, ImplementResult } from '../engine/implementation/service'
import type { EvaluatedTaskState } from '../engine/state'
import { SmartFlowsEngine, type SmartFlowsLiveEvent } from '../engine/workflows'
import { DEFAULT_DOCKER_IMAGE } from '../sandbox/drivers/docker'
import { DEFAULT_TART_IMAGE } from '../sandbox/drivers/tart'
import { SandboxBackendSchema, type EffectiveSmartFlowsConfig, type SandboxBackend } from '../schemas/config'
import type { StopReason } from '../schemas/implementation'
import type { ImplementationStateWire } from '../schemas/wireTypes'
import {
  delegateActionToServer,
  isLocalServerOnline,
  postToServer,
  readLocalServerToken
} from './serverClient'

export const EXIT_PAUSED = 42
/** The terminal let go of a run that a server still owns. */
export const EXIT_DETACHED = 130

const START_TIMEOUT_MS = 180_000
const LOG_TAIL_BYTES = 4_000

export interface SignalSource {
  on(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
  off(signal: 'SIGINT' | 'SIGTERM', listener: () => void): unknown
}

export interface CliContext {
  repoRoot(): string
  /** The global `--direct` flag. */
  direct(): boolean
  createEngine(repoRoot: string): SmartFlowsEngine
  /** Throws unless the batch is small, `autoYes` is set, or a human at a terminal agrees. */
  confirm(preview: BatchCostPreview, autoYes?: boolean): Promise<void>
  /** Null without a terminal, because then nobody can answer. */
  ask(question: string): Promise<boolean | null>
  /** Runs this command again in the background, with `--direct --yes`. */
  spawnDetached(logFile: string): Pick<ChildProcess, 'pid' | 'once'>
  signals: SignalSource
  /** Results. */
  out(line: string): void
  /** Progress, warnings and questions. */
  warn(line: string): void
  setExitCode(code: number): void
  pollMs: number
}

export function createCliContext(
  program: Command,
  required: Pick<CliContext, 'confirm' | 'ask' | 'spawnDetached'> & {
    onEvent?: (event: SmartFlowsLiveEvent) => void
  }
): CliContext {
  return {
    repoRoot: () => path.resolve(program.opts().repo),
    direct: () => Boolean(program.opts().direct),
    createEngine: (repoRoot) => new SmartFlowsEngine({ repoRoot, onEvent: required.onEvent }),
    confirm: required.confirm,
    ask: required.ask,
    spawnDetached: required.spawnDetached,
    signals: process,
    out: (line) => console.log(line),
    warn: (line) => console.error(line),
    setExitCode: (code) => {
      process.exitCode = code
    },
    pollMs: 500
  }
}

// ── Text ───────────────────────────────────────────────────────────────

/** One literal word for a POSIX shell, whatever it holds. */
export const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`

const word = (value: string): string =>
  /^[A-Za-z0-9_./:@%+=-]+$/.test(value) ? value : shellQuote(value)

/** Messages can quote model output, which must not send control codes to the terminal. */
const plain = (text: string): string => text.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')

const indent = (text: string, by = '  '): string => plain(text).trim().replace(/\n/g, `\n${by}`)

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

interface TaskRef {
  repoRoot: string
  slug: string
  taskDir: string
}

/** A command that works from the directory where the user is now. */
function command(ref: Pick<TaskRef, 'repoRoot'>, ...args: string[]): string {
  const repo = ref.repoRoot === process.cwd() ? [] : ['-C', ref.repoRoot]
  return ['smartflows', ...repo, ...args].map(word).join(' ')
}

const evidence = (ref: TaskRef, relPath: string): string =>
  path.join(ref.taskDir, 'data', '04-implementation', relPath)

/** The single most useful command after a pause. */
export function nextCommand(
  ref: TaskRef,
  reason: Pick<StopReason, 'reason' | 'scopeId' | 'message'>,
  state?: Pick<EvaluatedTaskState, 'resolution' | 'canImplement'>
): string {
  const { slug } = ref
  const { message, scopeId } = reason
  const isSubtask = scopeId !== undefined && scopeId !== 'baseline' && !/^W\d+$/.test(scopeId)
  const resume = command(ref, 'implement', slug, '--resume')
  if (state?.resolution) return command(ref, 'reopen', slug)
  switch (reason.reason) {
    case 'protected-path':
      return isSubtask ? command(ref, 'ack-protected-paths', slug, '--subtask', scopeId) : resume
    case 'baseline-red':
      return command(ref, 'ack-baseline', slug)
    case 'approval-changed':
      return state?.canImplement ? resume : command(ref, 'approve', slug, '--split')
    case 'sandbox-unavailable':
      if (message.includes(`'${DEFAULT_DOCKER_IMAGE}' is missing`)) {
        return command(ref, 'sandbox', 'build', '--backend', 'docker')
      }
      if (message.includes(`'${DEFAULT_TART_IMAGE}' is missing`)) {
        return command(ref, 'sandbox', 'build', '--backend', 'tart')
      }
      return command(ref, 'doctor')
    case 'agent-unavailable':
      return command(ref, 'doctor')
    case 'local-consent':
      return command(ref, 'allow-local', slug)
    default:
      return isSubtask && message.includes('--fresh')
        ? command(ref, 'implement', slug, '--subtask', scopeId, '--fresh')
        : resume
  }
}

function pauseLines(
  ref: TaskRef,
  reasons: Array<Pick<StopReason, 'reason' | 'scopeId' | 'message' | 'evidencePaths'>>,
  state?: Pick<EvaluatedTaskState, 'resolution' | 'canImplement'>
): string[] {
  const [first, ...rest] = reasons
  if (!first) return [`Next: ${command(ref, 'implement', ref.slug, '--resume')}`]
  const label = (r: typeof first): string => (r.scopeId ? `${r.reason}, ${r.scopeId}` : r.reason)
  return [
    `Paused (${label(first)}): ${indent(first.message)}`,
    ...first.evidencePaths.map((p) => `  Evidence: ${plain(evidence(ref, p))}`),
    ...rest.map((r) => `  Also (${label(r)}): ${indent(r.message, '    ')}`),
    `Next: ${nextCommand(ref, first, state)}`
  ]
}

function escalationLines(
  ref: TaskRef,
  escalations: Array<{ id: string; scopeId: string; evidence: string }>
): string[] {
  return [
    ...escalations.flatMap((e) => [
      `Plan invalidated (${e.id}, raised by ${e.scopeId}): ${indent(e.evidence)}`,
      `  Evidence: ${plain(evidence(ref, recordRelPath('escalation', e)))}`
    ]),
    `Next: ${command(ref, 'master', ref.slug, '--from-escalation')}`,
    `To keep the plan instead, see: ${command(ref, 'dismiss-escalation', '--help')}`
  ]
}

/** Advice only. SmartFlows never merges. */
export function mergeLines(params: {
  repoRoot: string
  branch: string
  sha: string
  github: boolean
}): string[] {
  const repo = shellQuote(params.repoRoot)
  const branch = shellQuote(params.branch)
  const header = [`Ready to merge: ${params.branch}`, `  Commit: ${params.sha}`]
  if (params.github) {
    return [
      ...header,
      '  SmartFlows does not merge. `smartflows serve` keeps the pull request up to date.',
      '  Check that it holds this commit, then merge it on GitHub or run:',
      `    cd ${repo} && gh pr view ${branch}`,
      `    cd ${repo} && gh pr merge ${branch} --merge`
    ]
  }
  // The commit and not the branch, because the branch could move after the last gate.
  return [
    ...header,
    '  SmartFlows does not merge. To do it, check out the receiving branch and run:',
    `    git -C ${repo} merge --no-ff -m ${shellQuote(`Merge ${params.branch}`)} ${shellQuote(params.sha)}`
  ]
}

type ImplementOutcome = Pick<
  ImplementResult,
  'outcome' | 'reasons' | 'escalations' | 'warnings' | 'branch' | 'tipSha'
> & { state?: Pick<EvaluatedTaskState, 'resolution' | 'canImplement'> }

const isGithubTask = async (engine: SmartFlowsEngine, slug: string): Promise<boolean> =>
  (await engine.getTaskStatus(slug)).origin?.kind === 'github'

/** Prints how a run ended and returns the exit code. */
async function reportOutcome(
  ctx: CliContext,
  engine: SmartFlowsEngine,
  ref: TaskRef,
  result: ImplementOutcome
): Promise<number> {
  for (const w of result.warnings) ctx.warn(`  ⚠ ${indent(w)}`)
  const print = (lines: string[]): void => lines.forEach((l) => ctx.out(l))
  if (result.outcome === 'ready-to-merge') {
    if (!result.branch || !result.tipSha) {
      throw new Error('The run is ready to merge, but its branch is unknown. Run `smartflows status`.')
    }
    const github = await isGithubTask(engine, ref.slug)
    print(mergeLines({ repoRoot: ref.repoRoot, branch: result.branch, sha: result.tipSha, github }))
    return 0
  }
  if (result.outcome === 'escalated') {
    print(escalationLines(ref, result.escalations))
  } else if (result.outcome === 'cancelled') {
    ctx.out('Cancelled. Finished steps are kept.')
    const again = result.state?.resolution ? ['reopen', ref.slug] : ['implement', ref.slug, '--resume']
    ctx.out(`Next: ${command(ref, ...again)}`)
  } else {
    print(pauseLines(ref, result.reasons, result.state))
  }
  return EXIT_PAUSED
}

/** Wave progress and the reason of a pause, for `status`, `run` and `wait`. */
export function describeImplementation(
  ref: TaskRef,
  state: EvaluatedTaskState,
  part: 'all' | 'pause' = 'all'
): string[] {
  const impl = state.implementation
  if (!impl?.started) return []
  const lines: string[] = []
  if (part === 'all') {
    lines.push(
      `Implementation: ${impl.landedSubtaskIds.length} of ${impl.subtasks.length} subtask(s) landed · branch=${impl.branch ?? 'none'}${impl.tipSha ? ` · tip=${impl.tipSha.slice(0, 12)}` : ''}`
    )
    const byId = new Map(impl.subtasks.map((t) => [t.subtaskId, t]))
    for (const w of impl.waves) {
      const subtasks = w.subtaskIds.map((id) => `${id}:${byId.get(id)?.status ?? 'unknown'}`).join(', ')
      lines.push(`  Wave ${w.wave} [${w.status}] ${subtasks}`)
    }
    if (impl.subtasks.some((t) => t.unsandboxed)) lines.push('  Some work was done on this machine, without a sandbox.')
    lines.push(...impl.warnings.map((w) => `  ⚠ ${indent(w)}`))
  }
  if (impl.openEscalations.length > 0) lines.push(...escalationLines(ref, impl.openEscalations))
  else if (impl.pause && !state.resolution) lines.push(...pauseLines(ref, [impl.pause], state))
  return lines
}

export function describeSandbox(sandbox: NonNullable<DoctorReport['sandbox']>): string[] {
  const mb = (bytes: number | null): string =>
    bytes === null ? 'unknown' : `${(bytes / 1024 / 1024).toFixed(1)} MB`
  const local = sandbox.configuredBackend === 'local'
  const lines = [
    `${local ? 'Builds on this machine' : 'Sandbox'}: ${sandbox.enabled ? '' : 'implementation is disabled · '}backend=${sandbox.configuredBackend} · ${sandbox.selected ? `selected=${sandbox.selected}` : 'none ready'}`
  ]
  if (sandbox.agentProblem) lines.push(`  ✖ ${indent(sandbox.agentProblem)}`)
  if (!sandbox.selected) {
    lines.push(`  ${indent([sandbox.detail, sandbox.remediation].filter(Boolean).join(' '))}`)
  }
  for (const b of sandbox.backends) {
    const mark = b.status === 'ready' ? '✔' : '·'
    const about = [b.version && `v${b.version}`, b.driverId !== 'local' && `image ${b.image}`, b.detail, b.remediation]
    const details = indent(about.filter(Boolean).join(' · '))
    lines.push(`  ${mark} ${b.driverId.padEnd(13)} ${b.status}${details && ` — ${details}`}`)
  }
  if (!sandbox.git.ok) {
    lines.push(`  ✖ git ${sandbox.git.version ?? 'unknown'} is too old, ${sandbox.git.minimum} is needed`)
  }
  for (const login of sandbox.logins) {
    const name = login.model ? `${login.provider} (${login.model})` : login.provider
    const text = login.available
      ? `login available${login.unverified ? ', its use in a sandbox is not confirmed' : ''}`
      : [login.detail, login.remediation].filter(Boolean).join(' ')
    lines.push(`  ${login.available ? '✔' : '✖'} ${name} — ${indent(text)}`)
  }
  lines.push(
    `  Disk: dependency caches ${mb(sandbox.disk.dependencyCacheBytes)}, build trees ${mb(sandbox.disk.buildTreeBytes)}`
  )
  if (sandbox.reaped.length > 0) lines.push(`  Removed ${sandbox.reaped.length} leftover sandbox resource(s).`)
  for (const f of sandbox.teardownFailures) lines.push(`  ✖ ${indent(f.message)}`)
  for (const file of sandbox.unreadableOwnerRecords) lines.push(`  ⚠ Unreadable owner record: ${plain(file)}`)
  return lines
}

// ── Interrupts ─────────────────────────────────────────────────────────

/** The user let go of a command that goes on elsewhere. */
export class DetachedError extends Error {}

/**
 * Runs `work` with Ctrl-C handling. `first` asks for a clean stop and returns false when
 * there is nothing to stop, which counts as the second interrupt. `second` ends the work;
 * when it rejects, the work is no longer waited for.
 */
export async function withInterrupts<T>(
  signals: SignalSource,
  handlers: { first: () => Promise<boolean>; second: () => Promise<void> },
  work: () => Promise<T>
): Promise<T> {
  let count = 0
  let ended = false
  let giveUp!: (err: unknown) => void
  const abandoned = new Promise<never>((_, reject) => {
    giveUp = reject
  })
  abandoned.catch(() => {})
  const end = (): void => {
    if (ended) return
    ended = true
    handlers.second().catch(giveUp)
  }
  const onSignal = (): void => {
    count += 1
    if (count > 1) return end()
    handlers.first().then((stopping) => {
      if (!stopping) end()
    }, end)
  }
  signals.on('SIGINT', onSignal)
  signals.on('SIGTERM', onSignal)
  try {
    return await Promise.race([work(), abandoned])
  } finally {
    signals.off('SIGINT', onSignal)
    signals.off('SIGTERM', onSignal)
  }
}

/** Runs in this process and never leaves before its sandboxes are gone. */
async function runDirect<T>(
  ctx: CliContext,
  engine: SmartFlowsEngine,
  /** Null for a command without steps, which an interrupt ends at once. */
  stop: (() => Promise<{ stopping: boolean }>) | null,
  work: () => Promise<T>
): Promise<T> {
  let closing: Promise<boolean> | undefined
  const close = (): Promise<boolean> => (closing ??= engine.shutdown())
  try {
    return await withInterrupts(
      ctx.signals,
      {
        async first() {
          if (!stop) return false
          const { stopping } = await stop()
          if (stopping) {
            ctx.warn('Stopping after the current step. Interrupt again to abort at once.')
          }
          return stopping
        },
        async second() {
          ctx.warn('Aborting and removing sandboxes...')
          engine.cancelAllRuns()
          if (!(await close())) throw new Error('Aborted before everything was cleaned up.')
        }
      },
      work
    )
  } finally {
    if (!(await close())) {
      ctx.warn('⚠ Some sandboxes may be left. Remove them with: smartflows sandbox prune')
    }
  }
}

// ── Delegation ─────────────────────────────────────────────────────────

type Delegated<T> = { delegated: true; data: T } | { delegated: false }

interface DelegateParams {
  config: EffectiveSmartFlowsConfig
  repoRoot: string
  slug: string
  action: string
  payload: Record<string, unknown>
}

/**
 * Like `delegateActionToServer`, for actions that take hours. `fetch` gives up after five
 * minutes without an answer, and that would look like an offline server and start a second
 * run here. After the request was sent, a lost connection is an error, never a fallback.
 */
export async function delegateLongAction<T>(
  params: DelegateParams & { signal?: AbortSignal }
): Promise<Delegated<T>> {
  const { config, repoRoot, slug, action } = params
  const token = readLocalServerToken()
  if (!token || !(await isLocalServerOnline(config))) return { delegated: false }
  const serverUrl = `http://${config.server.host}:${config.server.port}`
  await postToServer({ path: '/api/projects', body: { path: repoRoot }, serverUrl })

  const body = JSON.stringify({ ...params.payload, repoRoot, wait: true })
  const url = `${serverUrl}/api/tasks/${encodeURIComponent(slug)}/actions/${encodeURIComponent(action)}`
  return new Promise((resolve, reject) => {
    const lost = (err: NodeJS.ErrnoException): void => {
      if (err.code === 'ECONNREFUSED') return resolve({ delegated: false })
      reject(
        new Error(
          `Lost the connection to smartflows serve (${err.message}). The command may still run there. Check it with: ${command(params, 'status', slug)}`
        )
      )
    }
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          Authorization: `Bearer ${token}`,
          'X-SmartFlows-Token': token
        },
        signal: params.signal
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('error', lost)
        res.on('end', () => {
          let json: { ok?: boolean; error?: string; result?: T } | null = null
          try {
            json = JSON.parse(Buffer.concat(chunks).toString('utf-8'))
          } catch {
            /* reported below */
          }
          if (json?.ok === true && json.result !== undefined) {
            resolve({ delegated: true, data: json.result })
          } else {
            reject(new Error(json?.error ?? `Server returned HTTP ${res.statusCode}`))
          }
        })
      }
    )
    req.on('error', lost)
    req.end(body)
  })
}

/** Sends a long action to the server. Interrupts stop it there, or let go of it. */
async function runDelegated<T>(
  ctx: CliContext,
  params: DelegateParams,
  canStop: boolean
): Promise<Delegated<T>> {
  const connection = new AbortController()
  return withInterrupts(
    ctx.signals,
    {
      async first() {
        if (!canStop) return false
        try {
          const res = await delegateActionToServer<{ stopping: boolean }>({
            ...params, action: 'stop-implementation', payload: {}
          })
          ctx.warn(
            res.delegated && res.data.stopping
              ? 'The server stops the run after its current step. Interrupt again to stop watching.'
              : 'The server has no run to stop yet. Interrupt again to stop watching.'
          )
        } catch (err) {
          ctx.warn(`The stop request failed: ${errorText(err)} Interrupt again to stop watching.`)
        }
        return true
      },
      async second() {
        connection.abort()
        throw new DetachedError(
          `Stopped watching. The server goes on. Follow it with: ${command(params, 'wait', params.slug)}`
        )
      }
    },
    () => delegateLongAction<T>({ ...params, signal: connection.signal })
  )
}

/** For quick actions: the server when it is online, or else this process. */
async function quickAction<T>(
  ctx: CliContext,
  slug: string,
  action: string,
  payload: Record<string, unknown>,
  run: (engine: SmartFlowsEngine) => Promise<T>,
  opts: { requireWorkflow?: boolean } = {}
): Promise<{ result: T; ref: TaskRef }> {
  const repoRoot = ctx.repoRoot()
  const engine = ctx.createEngine(repoRoot)
  const ref = { repoRoot, slug, taskDir: engine.getTaskDir(slug) }
  requireTask(ref)
  if (opts.requireWorkflow) {
    await engine.requireTaskConfig(slug)
  }
  if (!ctx.direct()) {
    const config = engine.getProjectConfig()
    const res = await delegateActionToServer<T>({ config, repoRoot, slug, action, payload })
    if (res.delegated) return { result: res.data, ref }
  }
  return { result: await run(engine), ref }
}

/** Checked first, because taking a lock would create the directory of an unknown task. */
function requireTask({ slug, taskDir }: TaskRef): void {
  if (!fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))) {
    throw new Error(`Task '${slug}' does not exist at ${taskDir}`)
  }
}

// ── implement ──────────────────────────────────────────────────────────

interface ImplementCliOptions {
  wave?: number
  subtask?: string
  builder?: string
  sandbox?: SandboxBackend
  resume?: boolean
  fresh?: boolean
  note?: string
  detach?: boolean
  yes?: boolean
}

export function parseWave(raw: string): number {
  if (!/^\d{1,6}$/.test(raw)) throw new Error(`Invalid --wave '${raw}' (expected a number from 0)`)
  return Number(raw)
}

export function parseSandbox(raw: string): SandboxBackend {
  const parsed = SandboxBackendSchema.safeParse(raw)
  if (parsed.success) return parsed.data
  throw new Error(`Invalid --sandbox '${raw}' (expected local, auto, docker or tart)`)
}

type Prepared =
  | { ready: true; ref: TaskRef; config: EffectiveSmartFlowsConfig; previousRunId?: string }
  | { ready: false; exitCode: number }

/** Validates the request, shows what it may cost and asks. Starts nothing. */
async function prepareImplement(
  ctx: CliContext,
  engine: SmartFlowsEngine,
  repoRoot: string,
  slug: string,
  opts: ImplementCliOptions
): Promise<Prepared> {
  const { wave, subtask: subtaskId, builder } = opts
  if (opts.fresh && subtaskId === undefined) throw new Error('--fresh needs --subtask <TXX>.')
  if (opts.fresh && opts.resume) throw new Error('Use either --fresh or --resume, not both.')
  const { config } = await engine.requireTaskConfig(slug)
  if (builder !== undefined && !Object.hasOwn(config.agents, builder)) {
    throw new Error(`Unknown agent '${builder}'. Known: ${Object.keys(config.agents).join(', ')}`)
  }
  const { state, taskDir } = await engine.getTaskStatus(slug)
  const ref: TaskRef = { repoRoot, slug: state.slug, taskDir }
  const { graph } = requireApprovedGraph(taskDir, config)
  const impl = state.implementation as ImplementationStateWire
  const finish = async (
    result: Pick<ImplementOutcome, 'outcome'> & Partial<ImplementOutcome>
  ): Promise<Prepared> => ({
    ready: false,
    exitCode: await reportOutcome(ctx, engine, ref, {
      reasons: [], escalations: [], warnings: [],
      branch: impl.branch ?? null, tipSha: impl.tipSha ?? null, state,
      ...result
    })
  })

  if (impl.running) {
    throw new Error(
      `An implementation of '${ref.slug}' is already running. Follow it with: ${command(ref, 'wait', ref.slug)}`
    )
  }
  if (impl.openEscalations.length > 0) {
    ctx.out(escalationLines(ref, impl.openEscalations).join('\n'))
    return { ready: false, exitCode: EXIT_PAUSED }
  }
  // `backend` is the one of the last run. Asked for the other environment, the gate runs again.
  const sameBackend =
    opts.sandbox === undefined || (opts.sandbox === 'local') === (impl.backend === 'local')
  if (impl.readyToMerge && sameBackend && wave === undefined && subtaskId === undefined) {
    return finish({ outcome: 'ready-to-merge' })
  }
  const subtasks = selectSubtasks(graph.subtasks, impl, { wave, subtaskId })
  const preview = previewBatchCost({
    action: 'implement', config, graph, landedSubtaskIds: impl.landedSubtaskIds, wave, subtaskId, builder,
    sandbox: opts.sandbox
  })

  const selection = await engine
    .getSandboxRegistry(config)
    .select({ config: config.implementation.sandbox, override: opts.sandbox })
  if (!selection.ok) {
    const message = `${selection.detail} ${selection.remediation}`
    return finish({
      outcome: 'paused',
      reasons: [{ reason: 'sandbox-unavailable', message, evidencePaths: [] }]
    })
  }
  const missing = engine.getMissingLocalConsent(ref.slug, opts.sandbox)
  if (missing) {
    const pause = { reason: 'local-consent' as const, message: missing.text, evidencePaths: [] }
    // `--yes` is about the number of runs. It must not accept this for a human who never saw it.
    let agreed: boolean | null = null
    if (missing.recordable) {
      agreed = await ctx.ask(`${indent(missing.text, '')}\nBuild on this machine?`)
    }
    if (!agreed) return finish({ outcome: 'paused', reasons: [pause] })
    await engine.allowLocalBuild({ slug: ref.slug })
  }
  const place = selection.unsandboxed ? 'on this machine' : `in the ${selection.driverId} sandbox`
  ctx.warn(`Implementation (experimental) of '${ref.slug}' ${place}`)
  ctx.warn(`  Runs: at least ${preview.minRuns ?? 0}, at worst ${preview.maxRuns ?? preview.totalPlannedRuns}`)
  const dirty = await findUncommittedOwnedPaths(await HardenedGit.open(repoRoot), subtasks)
  if (dirty.length > 0) {
    const more = dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''
    ctx.warn(
      `  ⚠ Uncommitted changes are not part of the build, but these subtasks own the paths: ${plain(dirty.slice(0, 5).join(', '))}${more}`
    )
  }
  await ctx.confirm(preview, opts.yes)
  return { ready: true, ref, config, previousRunId: impl.latestRunId }
}

function logTail(logFile: string): string {
  try {
    return plain(fs.readFileSync(logFile, 'utf-8').slice(-LOG_TAIL_BYTES)).trim()
  } catch {
    return ''
  }
}

/**
 * Returns once the background run has recorded its start. Otherwise a `wait` right after
 * this command would see an idle task and report that everything is fine.
 */
async function startDetached(
  ctx: CliContext,
  engine: SmartFlowsEngine,
  ref: TaskRef,
  previousRunId: string | undefined
): Promise<void> {
  const logDir = path.join(ref.taskDir, '.smartflows', 'logs')
  fs.mkdirSync(logDir, { recursive: true })
  const logFile = path.join(logDir, `implement-detached-${Date.now()}.log`)
  const child = ctx.spawnDetached(logFile)
  let exitCode: number | undefined
  const exited = new Promise<void>((resolve) => {
    const settle = (code: number): void => {
      exitCode ??= code
      resolve()
    }
    child.once('exit', (code) => settle(code ?? 1))
    child.once('error', () => settle(1))
  })
  const deadline = Date.now() + START_TIMEOUT_MS
  let started = false
  while (!started && exitCode === undefined && Date.now() < deadline) {
    let timer: NodeJS.Timeout | undefined
    const pause = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ctx.pollMs)
    })
    await Promise.race([exited, pause])
    clearTimeout(timer)
    const { state } = await engine.getTaskStatus(ref.slug)
    const runId = state.implementation?.latestRunId
    started = runId !== undefined && runId !== previousRunId
  }
  if (exitCode !== undefined) {
    ctx.out(logTail(logFile))
    ctx.warn(`The background run has already ended. Log: ${logFile}`)
    ctx.setExitCode(exitCode)
    return
  }
  if (!started) ctx.warn('⚠ The background run has not started building yet. Check its log.')
  ctx.out(
    JSON.stringify(
      {
        detached: true,
        pid: child.pid,
        slug: ref.slug,
        logFile,
        waitCommand: `${command(ref, 'wait', ref.slug)} --until-pause`
      },
      null,
      2
    )
  )
}

async function implementAction(
  ctx: CliContext,
  slug: string,
  opts: ImplementCliOptions
): Promise<void> {
  const repoRoot = ctx.repoRoot()
  const engine = ctx.createEngine(repoRoot)
  const prepared = await prepareImplement(ctx, engine, repoRoot, slug, opts)
  if (!prepared.ready) return ctx.setExitCode(prepared.exitCode)
  const { ref, config } = prepared
  if (opts.detach) return startDetached(ctx, engine, ref, prepared.previousRunId)

  const payload = {
    wave: opts.wave,
    subtaskId: opts.subtask,
    builder: opts.builder,
    sandbox: opts.sandbox,
    resume: opts.resume,
    fresh: opts.fresh,
    note: opts.note
  }
  type Result = Awaited<ReturnType<SmartFlowsEngine['runImplement']>>
  let result: Result | undefined
  if (!ctx.direct()) {
    const params = { config: engine.getProjectConfig(), repoRoot, slug: ref.slug, action: 'implement', payload }
    const delegated = await runDelegated<Result>(ctx, params, true)
    if (delegated.delegated) result = delegated.data
  }
  result ??= await runDirect(
    ctx,
    engine,
    () => engine.stopImplementation(ref.slug),
    () => engine.runImplement({ slug: ref.slug, ...payload })
  )
  ctx.setExitCode(await reportOutcome(ctx, engine, ref, result))
}

/** `smartflows run`: builds only what was confirmed here. */
export async function runAction(
  ctx: CliContext,
  slug: string,
  opts: { detach?: boolean; yes?: boolean },
  detachPlanning: (slug: string) => void | Promise<void>
): Promise<void> {
  const repoRoot = ctx.repoRoot()
  const engine = ctx.createEngine(repoRoot)
  // Reading the status of an unknown task would create its folder.
  await engine.requireTask(slug)
  const { state } = await engine.getTaskStatus(slug)
  const report = async (res: Awaited<ReturnType<SmartFlowsEngine['runUntilPause']>>): Promise<void> => {
    ctx.out(`[${res.state.badge}] ${indent(res.reason)}`)
    ctx.setExitCode(res.exitCode)
    const impl = res.state.implementation
    if (!impl || res.state.resolution) return
    const ref = { repoRoot, slug: res.state.slug, taskDir: engine.getTaskDir(slug) }
    let lines: string[] = []
    if (impl.readyToMerge && impl.branch && impl.tipSha) {
      const github = await isGithubTask(engine, slug)
      lines = mergeLines({ repoRoot, branch: impl.branch, sha: impl.tipSha, github })
    } else if (impl.openEscalations.length > 0 || impl.pause?.message === res.reason) {
      // Any other reason left no record, and the recorded pause is then from an older run.
      lines = describeImplementation(ref, res.state, 'pause')
    }
    lines.forEach((l) => ctx.out(l))
  }
  if (state.nextRunStep.action !== 'implement') {
    return opts.detach ? detachPlanning(slug) : report(await engine.runUntilPause(slug))
  }

  const prepared = await prepareImplement(ctx, engine, repoRoot, slug, { resume: true, yes: opts.yes })
  if (!prepared.ready) return ctx.setExitCode(prepared.exitCode)
  const { ref } = prepared
  if (opts.detach) return startDetached(ctx, engine, ref, prepared.previousRunId)
  await report(
    await runDirect(
      ctx,
      engine,
      () => engine.stopImplementation(ref.slug),
      () => engine.runUntilPause(ref.slug, { allowImplement: true })
    )
  )
}

// ── check ──────────────────────────────────────────────────────────────

async function checkAction(
  ctx: CliContext,
  slug: string,
  opts: { wave?: number; subtask?: string; sandbox?: SandboxBackend }
): Promise<void> {
  const { wave, subtask: subtaskId } = opts
  if (wave !== undefined && subtaskId !== undefined) {
    throw new Error('Use either --subtask or --wave, not both.')
  }
  const repoRoot = ctx.repoRoot()
  const engine = ctx.createEngine(repoRoot)
  const ref = { repoRoot, slug, taskDir: engine.getTaskDir(slug) }
  requireTask(ref)
  await engine.requireTaskConfig(slug)
  const payload = { wave, subtaskId, sandbox: opts.sandbox }
  let result: CheckResult | undefined
  if (!ctx.direct()) {
    const params = { config: engine.getProjectConfig(), repoRoot, slug, action: 'check', payload }
    const delegated = await runDelegated<CheckResult>(ctx, params, false)
    if (delegated.delegated) result = delegated.data
  }
  result ??= await runDirect(ctx, engine, null, () => engine.runCheck({ slug, ...payload }))

  if (result.pause) {
    pauseLines(ref, [result.pause]).forEach((l) => ctx.out(l))
    return ctx.setExitCode(EXIT_PAUSED)
  }
  const what = result.source === 'integration-tip' ? 'the integration branch' : 'the latest build'
  ctx.out(`Checks of ${result.scopeId} on ${what}: ${result.passed ? 'PASSED' : 'FAILED'}`)
  for (const c of result.commands) ctx.out(`  $ ${indent(c, '    ')}`)
  if (result.commands.length === 0) ctx.out('  No check commands are configured (`implementation.checks`).')
  if (result.message) ctx.out(`  ${indent(result.message)}`)
  if (result.recordPath) ctx.out(`  Evidence: ${plain(evidence(ref, result.recordPath))}`)
  ctx.setExitCode(result.passed ? 0 : 1)
}

// ── Registration ───────────────────────────────────────────────────────

export function registerImplementCommands(program: Command, ctx: CliContext): void {
  /** Letting go of a delegated command is not a failure of it, and not a result either. */
  const guarded = async (work: Promise<void>): Promise<void> => {
    try {
      await work
    } catch (err) {
      if (!(err instanceof DetachedError)) throw err
      ctx.warn(err.message)
      ctx.setExitCode(EXIT_DETACHED)
    }
  }

  program
    .command('implement <slug>')
    .description(
      '[experimental] Build, check, review and land the approved task graph, on its own branch (exits 42 when paused, 0 when ready to merge)'
    )
    .option('--wave <n>', 'Only this wave', parseWave)
    .option('--subtask <id>', 'Only this subtask, such as T03')
    .option('--builder <agent>', 'Agent ID that builds, instead of the configured ones')
    .option('--sandbox <driver>', 'Where to build: local (this machine), auto, docker or tart', parseSandbox)
    .option('--resume', 'Continue all remaining work, or that of --subtask or --wave', false)
    .option('--fresh', 'Discard the unlanded work of --subtask and build it again', false)
    .option('--note <text>', 'Guidance for the builders of this run')
    .option('--detach', 'Run in background and return once it has started', false)
    .option('-y, --yes', 'Confirm large batches automatically', false)
    .action((slug: string, opts: ImplementCliOptions) => guarded(implementAction(ctx, slug, opts)))

  program
    .command('check <slug>')
    .description('Run the deterministic checks on built work, without AI (exits 1 when they fail)')
    .option('--subtask <id>', 'Check this subtask')
    .option('--wave <n>', 'Check this wave', parseWave)
    .option('--sandbox <driver>', 'Where to check: local (this machine), auto, docker or tart', parseSandbox)
    .action((slug: string, opts: { wave?: number; subtask?: string; sandbox?: SandboxBackend }) =>
      guarded(checkAction(ctx, slug, opts))
    )

  program
    .command('allow-local <slug>')
    .description('Human decision: allow this task to be built on this machine, without a sandbox')
    .action(async (slug: string) => {
      const { ref } = await quickAction(ctx, slug, 'allow-local', {}, (engine) =>
        engine.allowLocalBuild({ slug })
      )
      ctx.out(`'${slug}' may be built on this machine.`)
      ctx.out(`Next: ${command(ref, 'implement', slug)}`)
    })

  program
    .command('stop <slug>')
    .description('Stop a running implementation after its current step. `cancel` closes the whole task')
    .action(async (slug: string) => {
      const { result } = await quickAction(ctx, slug, 'stop-implementation', {}, (engine) =>
        engine.stopImplementation(slug)
      )
      ctx.out(
        result.stopping
          ? `'${slug}' stops after its current step.`
          : `No implementation of '${slug}' is running.`
      )
    })

  program
    .command('ack-protected-paths <slug>')
    .description('Human decision: accept that a subtask changes protected files')
    .requiredOption('--subtask <id>', 'Subtask that changes them')
    .option('--path <path...>', 'Accept only these paths (default: all that are waiting)')
    .action(async (slug: string, opts: { subtask: string; path?: string[] }) => {
      const options = { subtaskId: opts.subtask, paths: opts.path }
      const { result, ref } = await quickAction(
        ctx,
        slug,
        'ack-protected-paths',
        options,
        (engine) => engine.acknowledgeProtectedPaths({ slug, ...options }),
        { requireWorkflow: true }
      )
      const { decision } = result
      const paths = decision.kind === 'ack-protected-paths' ? decision.paths : []
      ctx.out(`Accepted for ${opts.subtask}: ${plain(paths.join(', '))}`)
      ctx.out(`Next: ${command(ref, 'implement', slug, '--resume')}`)
    })

  program
    .command('ack-baseline <slug>')
    .description('Human decision: continue although the checks failed before any subtask was built')
    .action(async (slug: string) => {
      const { ref } = await quickAction(
        ctx,
        slug,
        'ack-baseline',
        {},
        (engine) => engine.acknowledgeBaseline({ slug }),
        { requireWorkflow: true }
      )
      ctx.out(`Accepted the failing baseline of '${slug}'.`)
      ctx.out(`Next: ${command(ref, 'implement', slug, '--resume')}`)
    })

  program
    .command('dismiss-escalation <slug> <escalationId>')
    .description('Human decision: keep the plan although a builder or reviewer called it wrong')
    .requiredOption('--rationale <text>', 'Why the plan stays as it is (at least 20 characters)')
    .action(async (slug: string, escalationId: string, opts: { rationale: string }) => {
      const options = { escalationId, rationale: opts.rationale }
      const { ref } = await quickAction(ctx, slug, 'dismiss-escalation', options, (engine) =>
        engine.dismissEscalation({ slug, ...options })
      )
      ctx.out(`Dismissed ${escalationId}. Its findings need a normal answer again.`)
      ctx.out(`Next: ${command(ref, 'implement', slug, '--resume')}`)
    })
}
