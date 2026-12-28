import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CliAgentRegistry,
  type CliEvent,
  type CliRunError,
  type CliRunRequest
} from '@iserter/cli-agents'
import { runProcess } from '../process'
import {
  GUEST_PROTOCOL_VERSION,
  GuestAgentResultSchema,
  GuestRequestSchema,
  HOST_PID_ENV,
  LOCAL_MODE_ENV,
  MAX_REQUEST_BYTES,
  encodeFrame,
  type GuestFinalFrame,
  type GuestFrame,
  type GuestRequest
} from '../protocol'
import {
  GuestRepositoryError,
  NEUTRAL_GIT_ENV,
  guestGit,
  prepareGuestRepository,
  writeGuestGitConfig
} from './repository'

/**
 * Set by the image or driver to a private, disposable directory. The runner refuses to
 * work without it, so it can never write logins into a person's real home.
 */
export const GUEST_HOME_ENV = 'SMARTFLOWS_GUEST_HOME'

/** Read by the CLI wrapper scripts, because `cli-agents` drops proxy variables. */
export const PROXY_FILE = '.smartflows/proxy-url'

const NO_PROXY = 'localhost,127.0.0.1,::1'

type AgentRequest = Extract<GuestRequest, { op: 'agent' }>
type ShellRequest = Extract<GuestRequest, { op: 'shell' }>
type CommitRequest = Extract<GuestRequest, { op: 'commit' }>
type FinalResult = Extract<GuestFrame, { t: 'result' }>['result']

export interface GuestRunnerDeps {
  env: NodeJS.ProcessEnv
  registry: Pick<CliAgentRegistry, 'get'>
  write: (line: string) => void
  signal: AbortSignal
}

class BadRequestError extends Error {}

/** Environment for repository commands: no logins, no inherited git or agent settings. */
export function commandEnv(
  base: NodeJS.ProcessEnv,
  home: string,
  proxyUrl: string | null,
  /** On a person's machine, their proxy and SSH agent keep working. */
  local = false
): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(base)) {
    if (value === undefined || key === LOCAL_MODE_ENV || key === HOST_PID_ENV) continue
    if (local && /^(SSH_AUTH_SOCK|(HTTPS?|ALL|NO)_PROXY)$/i.test(key)) {
      env[key] = value
      continue
    }
    if (/(_KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS)$/i.test(key)) continue
    if (/^(GIT_|CLAUDE|CODEX|SSH_|(HTTPS?|ALL|NO)_PROXY$)/i.test(key)) continue
    env[key] = value
  }
  env.HOME = home
  // Nobody is there to answer.
  if (local) env.GIT_TERMINAL_PROMPT = '0'
  if (proxyUrl) {
    for (const key of ['HTTPS_PROXY', 'HTTP_PROXY']) {
      env[key] = proxyUrl
      env[key.toLowerCase()] = proxyUrl
    }
    env.NO_PROXY = NO_PROXY
    env.no_proxy = NO_PROXY
  }
  return env
}

function writePrivate(home: string, relative: string, content: string | Buffer): string {
  const file = path.join(home, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  // Replace rather than follow whatever an earlier step may have left here.
  fs.rmSync(file, { force: true, recursive: true })
  fs.writeFileSync(file, content, { mode: 0o600, flag: 'wx' })
  return file
}

/** Handles one request. Always emits exactly one final frame and never throws. */
export async function handleGuestRequest(input: string, deps: GuestRunnerDeps): Promise<void> {
  const emit = (frame: GuestFrame): void => deps.write(encodeFrame(frame))
  const secretFiles: string[] = []
  let final: GuestFinalFrame
  try {
    const local = deps.env[LOCAL_MODE_ENV] === '1'
    const home = local ? (deps.env.HOME ?? os.homedir()) : deps.env[GUEST_HOME_ENV]
    if (!home || !path.isAbsolute(home)) {
      throw new BadRequestError(`${GUEST_HOME_ENV} must name a private directory`)
    }
    if (!local) fs.mkdirSync(home, { recursive: true, mode: 0o700 })
    const request = parseRequest(input)

    if (local) refuseSandboxRequest(request)
    else writeGuestGitConfig(home)
    if (request.proxyUrl) secretFiles.push(writePrivate(home, PROXY_FILE, `${request.proxyUrl}\n`))
    const env = commandEnv(deps.env, home, request.proxyUrl, local)
    if (request.repository) {
      await prepareGuestRepository({
        workspace: request.workspace,
        repository: request.repository,
        env,
        local,
        signal: deps.signal
      })
    }

    let result: FinalResult
    if (request.op === 'agent') {
      result = await runAgent(request, home, deps, emit, secretFiles)
    } else if (request.op === 'shell') {
      result = await runShell(request, env, deps.signal, emit)
    } else {
      // The user's global ignore rules must not keep files out of the commit.
      const commitEnv = local ? { ...env, ...NEUTRAL_GIT_ENV } : env
      result = await runCommit(request, commitEnv, deps.signal, emit)
    }
    final = { t: 'result', protocol: GUEST_PROTOCOL_VERSION, result }
    encodeFrame(final)
  } catch (err) {
    final = {
      t: 'error',
      protocol: GUEST_PROTOCOL_VERSION,
      code:
        err instanceof BadRequestError
          ? 'bad-request'
          : err instanceof GuestRepositoryError
            ? err.code
            : 'internal',
      message: (err instanceof Error ? err.message : String(err)).slice(0, 4000)
    }
  } finally {
    for (const file of secretFiles) fs.rmSync(file, { force: true })
  }
  emit(final)
}

/** Here the home and the logins are the person's own, and nothing contains the CLI. */
function refuseSandboxRequest(request: GuestRequest): void {
  if (request.proxyUrl) throw new BadRequestError('A local run has no proxy')
  if (request.op !== 'agent') return
  const { files, env } = request.credentials
  if (files.length > 0 || Object.keys(env).length > 0) {
    throw new BadRequestError('A local run uses the logins of this machine')
  }
  if (request.agent.guestIsBoundary) {
    throw new BadRequestError('A local run cannot skip the permissions of a CLI')
  }
}

function parseRequest(input: string): GuestRequest {
  let raw: unknown
  try {
    raw = JSON.parse(input)
  } catch {
    throw new BadRequestError('The request is not JSON')
  }
  const version = (raw as { protocol?: unknown } | null)?.protocol
  if (version !== GUEST_PROTOCOL_VERSION) {
    throw new BadRequestError(
      `Protocol ${String(version).slice(0, 20)} is not supported by this image (${GUEST_PROTOCOL_VERSION})`
    )
  }
  const parsed = GuestRequestSchema.safeParse(raw)
  if (!parsed.success) {
    // Paths only: the values may be credentials.
    const fields = parsed.error.issues.map((i) => i.path.join('.') || '(root)')
    throw new BadRequestError(`Invalid request fields: ${[...new Set(fields)].join(', ')}`)
  }
  return parsed.data
}

async function runAgent(
  request: AgentRequest,
  home: string,
  deps: GuestRunnerDeps,
  emit: (frame: GuestFrame) => void,
  secretFiles: string[]
): Promise<FinalResult> {
  for (const file of request.credentials.files) {
    secretFiles.push(writePrivate(home, file.path, Buffer.from(file.contentBase64, 'base64')))
  }
  // Providers build the child environment from `process.env` through their own allowlist.
  deps.env.HOME = home
  Object.assign(deps.env, request.credentials.env)

  const { agent } = request
  let lastError: CliRunError | undefined
  const onEvent = (event: CliEvent): void => {
    if (event.kind === 'error' && !event.recoverable) {
      lastError = { code: event.code, message: event.message }
    }
    try {
      emit({ t: 'event', event: { ...event } })
    } catch {
      emit({
        t: 'event',
        event: { kind: 'message', role: 'system', text: `[${event.kind} event too large to show]` }
      })
    }
  }
  const cliRequest: CliRunRequest = {
    cwd: request.workspace,
    prompt: agent.prompt,
    systemPrompt: agent.systemPrompt,
    model: agent.model,
    effort: agent.effort,
    mode: agent.mode,
    timeoutMs: agent.timeoutMs,
    outputMode: agent.outputMode,
    jsonSchema: agent.jsonSchema,
    allowedTools: agent.allowedTools,
    ...(agent.mode === 'write'
      ? agent.guestIsBoundary
        ? { dangerousSkipPermissions: true }
        : { allowCommands: true, ignoreUserMcp: true }
      : {}),
    signal: deps.signal,
    onEvent
  }
  const run = await deps.registry.get(agent.provider).run(cliRequest)
  // A missing or outdated CLI is only reported as an event, not in the result.
  const error = run.error ?? (run.exitCode !== 0 ? lastError : undefined)
  return { op: 'agent', run: GuestAgentResultSchema.parse({ ...run, error }) }
}

/** Decodes each stream separately so a character split across chunks stays whole. */
function outputEmitter(
  stream: 'stdout' | 'stderr',
  emit: (frame: GuestFrame) => void
): (chunk: Buffer) => void {
  const decoder = new TextDecoder()
  return (chunk) => {
    const data = decoder.decode(chunk, { stream: true })
    if (data) emit({ t: 'output', stream, data })
  }
}

async function runCommand(
  argv: string[],
  opts: {
    cwd: string
    env: Record<string, string>
    timeoutMs: number
    signal: AbortSignal
    stdin?: string
  },
  emit: (frame: GuestFrame) => void
): Promise<{ status: 'exited' | 'timed-out'; exitCode: number | null }> {
  const res = await runProcess(argv, {
    ...opts,
    maxCaptureBytes: 0,
    onStdout: outputEmitter('stdout', emit),
    onStderr: outputEmitter('stderr', emit)
  })
  if (res.status === 'cancelled') throw new Error('Cancelled')
  return res.status === 'timed-out'
    ? { status: 'timed-out', exitCode: null }
    : { status: 'exited', exitCode: res.exitCode }
}

async function runShell(
  request: ShellRequest,
  env: Record<string, string>,
  signal: AbortSignal,
  emit: (frame: GuestFrame) => void
): Promise<FinalResult> {
  const { workspace: cwd, timeoutMs } = request
  const res = await runCommand(['sh', '-c', request.command], { cwd, env, timeoutMs, signal }, emit)
  return { op: 'shell', ...res }
}

async function runCommit(
  request: CommitRequest,
  env: Record<string, string>,
  signal: AbortSignal,
  emit: (frame: GuestFrame) => void
): Promise<FinalResult> {
  const cwd = request.workspace
  const git = (...args: string[]): Promise<string> => guestGit(args, { cwd, env, signal })

  if (request.hooksSourcePath) {
    // Tools such as husky generate an untracked directory whose scripts find the real
    // hooks by relative path, so those files must keep their place in the tree.
    const hooksDir = request.hooksPath
      ? path.join(cwd, request.hooksPath)
      : path.join(cwd, '.git', 'hooks')
    fs.cpSync(request.hooksSourcePath, hooksDir, { recursive: true, dereference: true })
    if (request.hooksPath) {
      const info = path.join(cwd, '.git', 'info')
      fs.mkdirSync(info, { recursive: true })
      fs.appendFileSync(path.join(info, 'exclude'), `/${request.hooksPath}/\n`)
    }
  }
  if (request.hooksPath) await git('config', 'core.hooksPath', request.hooksPath)
  await git('add', '--all')

  const res = await runCommand(
    ['git', 'commit', '--allow-empty', '--file=-'],
    { cwd, env, signal, timeoutMs: request.timeoutMs, stdin: request.message },
    emit
  )
  if (res.status !== 'exited' || res.exitCode !== 0) return { op: 'commit', ...res, commit: null }
  return {
    op: 'commit',
    ...res,
    commit: {
      treeSha: await git('rev-parse', 'HEAD^{tree}'),
      message: await git('log', '-1', '--format=%B')
    }
  }
}

async function readRequest(stream: NodeJS.ReadableStream): Promise<string> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of stream) {
    const buf = Buffer.from(chunk as Buffer)
    size += buf.length
    if (size > MAX_REQUEST_BYTES) throw new Error('The request exceeds the size limit')
    chunks.push(buf)
  }
  return Buffer.concat(chunks).toString('utf-8')
}

async function main(): Promise<void> {
  const abort = new AbortController()
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
    process.on(signal, () => abort.abort())
  }
  const hostPid = Number(process.env[HOST_PID_ENV])
  if (hostPid > 0) {
    // SmartFlows was killed. On this machine no container ends together with it.
    setInterval(() => {
      if (process.ppid !== hostPid) abort.abort()
    }, 1000).unref()
  }
  // The host went away; nobody is left to read the answer.
  process.stdout.on('error', () => abort.abort())
  await handleGuestRequest(await readRequest(process.stdin), {
    env: process.env,
    registry: new CliAgentRegistry(),
    write: (line) => void process.stdout.write(line),
    signal: abort.signal
  })
}

function isEntryPoint(): boolean {
  try {
    return (
      process.argv[1] !== undefined &&
      fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  main().catch((err: unknown) => {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`)
    process.exitCode = 1
  })
}
