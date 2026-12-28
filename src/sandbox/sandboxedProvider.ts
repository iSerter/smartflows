import {
  CliAgentRegistry,
  evaluateStructuredResult,
  type CliAgentProvider,
  type CliCapabilities,
  type CliEvent,
  type CliRunError,
  type CliRunRequest,
  type CliRunResult,
  type DetectionResult
} from '@iserter/cli-agents'
import { z } from 'zod'
import {
  GUEST_PROTOCOL_VERSION,
  GuestCredentialsSchema,
  GuestFrameParser,
  GuestRequestSchema,
  type GuestAgentResult,
  type GuestRepository
} from './protocol'
import { SandboxUnavailableError } from './drivers/unavailable'
import {
  SecretPayload,
  type CredentialBridge,
  type CredentialRequest,
  type SandboxedProviderId,
  type SandboxPhase,
  type SandboxSession
} from './types'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
/** Lets the guest report its own timeout before the host ends the session. */
const HOST_GRACE_MS = 30_000
/** Shorter values in login files are words like `subscription`, not tokens. */
const SECRET_MIN_LENGTH = 20

const SANDBOXED_PROVIDER_IDS: readonly SandboxedProviderId[] = [
  'claude-code',
  'antigravity',
  'codex',
  'opencode'
]

/**
 * Codex reviews start its own nested sandbox, which needs user namespaces that a hardened
 * container forbids, so it could not even list files. See the `codex-review-sandbox` row in
 * docs/dev-guide/sandbox-assumptions.json. Builds are not affected.
 */
const CANNOT_REVIEW: ReadonlySet<SandboxedProviderId> = new Set(['codex'])
const cannotReviewDetail = (id: SandboxedProviderId): string =>
  `The ${id} CLI cannot run commands in a sandboxed review.`

export interface SandboxOpenRequest {
  provider: SandboxedProviderId
  phase: Extract<SandboxPhase, 'build' | 'review'>
  /** `CliRunRequest.cwd`: the host directory of the tree to work on. */
  treePath: string
  treeAccess: 'read-write' | 'read-only'
  /** Vendor hosts the credential bridge asks for. */
  allowedHosts: string[]
  timeoutMs: number
  signal: AbortSignal
}

export interface OpenedSandbox {
  session: SandboxSession
  /** Null leaves the tree without a repository. */
  repository: GuestRepository | null
}

export interface SandboxedProviderOptions {
  id: SandboxedProviderId
  hostRegistry: Pick<CliAgentRegistry, 'get' | 'detect'>
  bridge: CredentialBridge
  openSession: (req: SandboxOpenRequest) => Promise<OpenedSandbox>
  /** Model used when a login check has no request to read it from. */
  detectionModel?: string
  /** What this registry is for. `detect()` then reports CLIs that cannot do it. */
  phase?: SandboxOpenRequest['phase']
  /**
   * `staged` copies a login into the sandbox. `host` uses the CLI and login of this
   * machine as they are, and is only accepted together with the `local` driver.
   */
  login?: 'staged' | 'host'
  /** A guest that could not be removed. The run's own result is still returned. */
  onTeardownError?: (err: unknown) => void
}

const NO_LOGIN = new SecretPayload(JSON.stringify({ files: [], env: {} }))

const errorCode = z.enum([
  'provider-not-installed', 'provider-not-authenticated', 'provider-version-too-old',
  'rate-limited', 'quota-exceeded', 'context-overflow', 'tool-validation-failed',
  'file-write-blocked', 'subprocess-crashed', 'cancelled', 'no-provider', 'unknown'
])
const count = z.number().finite().optional()

/** Full shape check, because host code reads these fields without checking them again. */
const GuestEventSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('session-start'),
    provider: z.enum(['claude-code', 'opencode', 'antigravity', 'codex', 'fake']),
    model: z.string().optional(),
    cwd: z.string()
  }),
  z.object({ kind: z.literal('thinking'), text: z.string() }),
  z.object({
    kind: z.literal('message'),
    role: z.enum(['assistant', 'system']),
    text: z.string(),
    markdown: z.boolean().optional(),
    final: z.boolean().optional()
  }),
  z.object({ kind: z.literal('tool-call'), id: z.string(), tool: z.string(), input: z.unknown() }),
  z.object({
    kind: z.literal('tool-result'),
    id: z.string(),
    tool: z.string(),
    output: z.unknown(),
    ok: z.boolean()
  }),
  z.object({
    kind: z.literal('file-changed'),
    path: z.string(),
    changeType: z.enum(['create', 'edit', 'delete']),
    diff: z.string().optional()
  }),
  z.object({
    kind: z.literal('phase'),
    phase: z.enum(['planning', 'tool-use', 'validating', 'finalizing']),
    status: z.enum(['start', 'end'])
  }),
  z.object({ kind: z.literal('progress'), label: z.string(), current: count, total: count }),
  z.object({
    kind: z.literal('cost'),
    tokensIn: count,
    tokensOut: count,
    usd: count,
    subscriptionUsage: z.string().optional()
  }),
  z.object({
    kind: z.literal('error'),
    code: errorCode,
    message: z.string(),
    recoverable: z.boolean(),
    hint: z.string().optional()
  }),
  z.object({ kind: z.literal('session-end'), durationMs: z.number(), ok: z.boolean() })
])

/** Values that must not reach a transcript if guest output repeats them. */
function secretValues(credentials: SecretPayload, proxyUrl: SecretPayload | null): string[] {
  const parsed = GuestCredentialsSchema.parse(JSON.parse(credentials.reveal()))
  const values = new Set<string>(Object.values(parsed.env))
  const collect = (value: unknown): void => {
    if (typeof value === 'string') values.add(value)
    else if (value && typeof value === 'object') Object.values(value).forEach(collect)
  }
  for (const file of parsed.files) {
    const text = Buffer.from(file.contentBase64, 'base64').toString('utf-8')
    try {
      collect(JSON.parse(text))
    } catch {
      text.split(/\s+/).forEach((word) => values.add(word))
    }
  }
  if (proxyUrl) values.add(new URL(proxyUrl.reveal()).password)
  return (
    [...values]
      // URLs and short labels in login files are not secrets, and hiding them garbles output.
      .filter((v) => v.length >= SECRET_MIN_LENGTH && !/^https?:\/\//.test(v))
      .sort((a, b) => b.length - a.length)
  )
}

function redactText(text: string, secrets: readonly string[]): string {
  let out = text
  for (const secret of secrets) out = out.split(secret).join('[redacted]')
  return out
}

function redact<T>(value: T, secrets: readonly string[]): T {
  if (typeof value === 'string') return redactText(value, secrets) as T
  if (Array.isArray(value)) return value.map((v) => redact(v, secrets)) as T
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [redactText(k, secrets), redact(v, secrets)])
    ) as T
  }
  return value
}

function failure(error: CliRunError, startedAt: number, timedOut = false): CliRunResult {
  return {
    exitCode: -1,
    durationMs: Date.now() - startedAt,
    error,
    ...(timedOut ? { timedOut } : {})
  }
}

/**
 * Runs a vendor CLI inside a sandbox session while looking like the ordinary provider to
 * `RunQueue`. Everything the guest returns is untrusted and checked again here.
 */
export class SandboxedProvider implements CliAgentProvider {
  readonly id: SandboxedProviderId
  readonly capabilities: CliCapabilities
  readonly minimumVersion: string
  private readonly active = new Set<AbortController>()

  constructor(private readonly opts: SandboxedProviderOptions) {
    this.id = opts.id
    const host = opts.hostRegistry.get(opts.id)
    this.capabilities = host.capabilities
    this.minimumVersion = host.minimumVersion
  }

  private get onHost(): boolean {
    return this.opts.login === 'host'
  }

  async detect(): Promise<DetectionResult> {
    const host = await this.opts.hostRegistry.detect(this.id)
    if (this.onHost) return host
    if (this.opts.phase === 'review' && CANNOT_REVIEW.has(this.id)) {
      // `authDetail` is the one text that agent selection shows as it is.
      return {
        ...host,
        installed: true,
        versionTooOld: false,
        authStatus: 'missing',
        authDetail: `${cannotReviewDetail(this.id)} Choose another reviewer.`
      }
    }
    // An OpenCode login belongs to a model's provider, so without a model there is
    // nothing to check yet. `run()` still checks it.
    if (this.id === 'opencode' && !this.opts.detectionModel) return host
    const login = await this.opts.bridge.stage({
      provider: this.id,
      model: this.opts.detectionModel ?? '',
      stepTimeoutMs: 0
    })
    if (!login.available) {
      return {
        ...host,
        authStatus: 'missing',
        authDetail: login.detail,
        installHint: login.remediation
      }
    }
    // The CLI itself comes from the sandbox image, so only the login matters here.
    return { ...host, installed: true, versionTooOld: false, authStatus: 'ok' }
  }

  async run(req: CliRunRequest): Promise<CliRunResult> {
    const startedAt = Date.now()
    if (req.mcpServers?.length || req.resumeSessionId) {
      return failure(
        { code: 'unknown', message: 'Sandboxed runs support neither MCP servers nor session resume' },
        startedAt
      )
    }
    if (!this.onHost && req.mode !== 'write' && CANNOT_REVIEW.has(this.id)) {
      return failure({ code: 'no-provider', message: cannotReviewDetail(this.id) }, startedAt)
    }
    const abort = new AbortController()
    const onAbort = (): void => abort.abort()
    if (req.signal.aborted) abort.abort()
    else req.signal.addEventListener('abort', onAbort, { once: true })
    this.active.add(abort)
    try {
      const login: CredentialRequest = {
        provider: this.id,
        model: req.model ?? this.opts.detectionModel ?? '',
        stepTimeoutMs: req.timeoutMs ?? DEFAULT_TIMEOUT_MS
      }
      if (this.onHost) return await this.attempt(req, NO_LOGIN, login, abort.signal, startedAt)
      const staged = await this.opts.bridge.stage(login)
      if (!staged.available) {
        return failure(
          { code: 'provider-not-authenticated', message: `${staged.detail} ${staged.remediation}` },
          startedAt
        )
      }
      const first = await this.attempt(req, staged.payload, login, abort.signal, startedAt)
      if (first.error?.code !== 'provider-not-authenticated' || abort.signal.aborted) return first
      const fresh = await this.opts.bridge.restage(login)
      if (!fresh.available) return first
      return await this.attempt(req, fresh.payload, login, abort.signal, startedAt)
    } finally {
      this.active.delete(abort)
      req.signal.removeEventListener('abort', onAbort)
    }
  }

  async cancel(): Promise<void> {
    for (const abort of this.active) abort.abort()
  }

  private async attempt(
    req: CliRunRequest,
    credentials: SecretPayload,
    { model, stepTimeoutMs }: CredentialRequest,
    signal: AbortSignal,
    startedAt: number
  ): Promise<CliRunResult> {
    const cancelled: CliRunError = { code: 'cancelled', message: 'Sandboxed run cancelled' }
    if (signal.aborted) return failure(cancelled, startedAt)

    const write = req.mode === 'write'
    let opened: OpenedSandbox
    try {
      opened = await this.opts.openSession({
        provider: this.id,
        phase: write ? 'build' : 'review',
        treePath: req.cwd,
        treeAccess: write ? 'read-write' : 'read-only',
        allowedHosts: this.onHost ? [] : this.opts.bridge.allowedHosts(this.id, model),
        timeoutMs: stepTimeoutMs + 2 * HOST_GRACE_MS,
        signal
      })
    } catch (err) {
      if (signal.aborted) return failure(cancelled, startedAt)
      throw err
    }

    const { session, repository } = opened
    try {
      if (this.onHost !== (session.driverId === 'local')) {
        throw new SandboxUnavailableError(
          `The '${this.id}' login does not fit the '${session.driverId}' backend.`,
          'This is a bug in SmartFlows. Please report it.'
        )
      }
      const secrets = secretValues(credentials, session.proxyUrl)
      const request = GuestRequestSchema.parse({
        op: 'agent',
        protocol: GUEST_PROTOCOL_VERSION,
        workspace: session.workspacePath,
        repository,
        proxyUrl: session.proxyUrl?.reveal() ?? null,
        credentials: JSON.parse(credentials.reveal()),
        agent: {
          provider: this.id,
          prompt: req.prompt,
          systemPrompt: req.systemPrompt,
          model: req.model,
          effort: req.effort,
          mode: write ? 'write' : 'read-only',
          guestIsBoundary: !session.unsandboxed,
          timeoutMs: stepTimeoutMs,
          outputMode: req.outputMode,
          jsonSchema: req.jsonSchema,
          allowedTools: req.allowedTools
        }
      })

      const parser = new GuestFrameParser((frame) => {
        if (frame.t !== 'event') return
        const event = GuestEventSchema.safeParse(frame.event)
        if (event.success) req.onEvent(redact(event.data, secrets) as CliEvent)
      })
      const crashed = (message: string): CliRunResult =>
        failure({ code: 'subprocess-crashed', message: redactText(message, secrets) }, startedAt)

      let final: ReturnType<GuestFrameParser['finish']>
      try {
        const exec = await session.exec([...session.runnerCommand], {
          stdin: new SecretPayload(JSON.stringify(request)),
          signal,
          timeoutMs: stepTimeoutMs + HOST_GRACE_MS,
          maxCaptureBytes: 64 * 1024,
          onStdout: (chunk) => parser.push(chunk)
        })
        if (exec.status === 'cancelled' || signal.aborted) return failure(cancelled, startedAt)
        if (exec.status === 'timed-out') {
          const message = `The sandboxed run exceeded ${Math.round(stepTimeoutMs / 1000)}s`
          return failure({ code: 'cancelled', message }, startedAt, true)
        }
        if (exec.status === 'resource-killed') {
          return crashed('The sandbox stopped the run because it exceeded its memory limit')
        }
        try {
          final = parser.finish()
        } catch (err) {
          const tail = exec.stderr.trim().slice(-500)
          return crashed(`${(err as Error).message}${tail ? `: ${tail}` : ''}`)
        }
      } catch (err) {
        if (signal.aborted) return failure(cancelled, startedAt)
        return crashed(err instanceof Error ? err.message : String(err))
      }

      if (final.t === 'error') return crashed(`Guest runner: ${final.message}`)
      if (final.result.op !== 'agent') return crashed('The guest answered a different operation')
      return this.checkResult(redact(final.result.run, secrets), req, startedAt)
    } finally {
      try {
        await session.close()
      } catch (err) {
        this.opts.onTeardownError?.(err)
      }
    }
  }

  /** Repeats structured validation, since a validator function cannot enter the guest. */
  private checkResult(run: GuestAgentResult, req: CliRunRequest, startedAt: number): CliRunResult {
    const result: CliRunResult = {
      ...run,
      durationMs: Date.now() - startedAt,
      configuredModel: req.model
    }
    if (run.error || run.timedOut || run.exitCode !== 0) {
      return {
        ...result,
        structuredOutput: undefined,
        error: run.error ?? {
          code: 'subprocess-crashed',
          message: `The CLI exited with code ${run.exitCode}`
        }
      }
    }
    if (!req.jsonSchema && !req.validateOutput) return result
    const check = evaluateStructuredResult(result, req)
    if (check.ok) return { ...result, structuredOutput: check.data }
    return {
      ...result,
      structuredOutput: undefined,
      error: {
        code: 'tool-validation-failed',
        message: `Structured output failed host validation: ${(check.errors ?? []).join('; ')}`
      }
    }
  }
}

/** Registry for one implementation run. Every real provider goes through a sandbox. */
export function createSandboxedRegistry(
  opts: Omit<SandboxedProviderOptions, 'id' | 'detectionModel'> & {
    detectionModels?: Partial<Record<SandboxedProviderId, string>>
  }
): CliAgentRegistry {
  const { detectionModels, ...shared } = opts
  return new CliAgentRegistry(
    Object.fromEntries(
      SANDBOXED_PROVIDER_IDS.map((id) => [
        id,
        new SandboxedProvider({ ...shared, id, detectionModel: detectionModels?.[id] })
      ])
    )
  )
}
