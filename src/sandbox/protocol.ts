import { z } from 'zod'

/**
 * Wire protocol between the host and `guest/runner.ts`.
 *
 * The host writes one JSON request to stdin and closes it. The guest answers with
 * JSON lines on stdout: any number of `event` / `output` frames, then exactly one
 * `result` or `error` frame. The host treats everything it reads as untrusted.
 */
export const GUEST_PROTOCOL_VERSION = 1 as const
/** Set by the `local` driver. The runner then uses the person's own home and logins. */
export const LOCAL_MODE_ENV = 'SMARTFLOWS_LOCAL'
/** SmartFlows itself. The runner stops when this process is gone. */
export const HOST_PID_ENV = 'SMARTFLOWS_HOST_PID'
export const MAX_FRAME_BYTES = 8 * 1024 * 1024
export const MAX_REQUEST_BYTES = 32 * 1024 * 1024

const GitShaSchema = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)

/** Relative POSIX path that cannot leave its root. */
export const SafeRelativePathSchema = z
  .string()
  .min(1)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.includes('\\') &&
      !p.includes('\0') &&
      p.split('/').every((s) => s !== '' && s !== '.' && s !== '..'),
    { message: 'Path must be relative and stay inside its root' }
  )

/** Files are written below the memory-backed guest `HOME` with mode 0600. */
export const GuestCredentialsSchema = z.object({
  files: z
    .array(z.object({ path: SafeRelativePathSchema, contentBase64: z.string() }))
    .default([]),
  /** Environment for the vendor CLI process only. */
  env: z.record(z.string().regex(/^[A-Z][A-Z0-9_]*$/), z.string()).default({})
})
export type GuestCredentials = z.infer<typeof GuestCredentialsSchema>

/**
 * Synthetic repository: one root commit whose tree is the subtask base. Its objects come
 * from a pack in a read-only mount, so the tree SHA is exact and no filter can run.
 */
export const GuestRepositorySchema = z.object({
  packPath: z.string().startsWith('/'),
  baseTreeSha: GitShaSchema,
  objectFormat: z.enum(['sha1', 'sha256'])
})
export type GuestRepository = z.infer<typeof GuestRepositorySchema>

const RequestBaseSchema = z.object({
  protocol: z.literal(GUEST_PROTOCOL_VERSION),
  workspace: z.string().startsWith('/'),
  /** Null leaves the tree without a repository (read-only reviews). */
  repository: GuestRepositorySchema.nullable(),
  proxyUrl: z.string().url().nullable()
})

export const GuestAgentRequestSchema = z.object({
  provider: z.enum(['claude-code', 'antigravity', 'codex', 'opencode']),
  prompt: z.string().min(1),
  systemPrompt: z.string().optional(),
  model: z.string().min(1).optional(),
  effort: z.enum(['low', 'medium', 'high']).optional(),
  mode: z.enum(['read-only', 'write']),
  /**
   * Lets the CLI edit and run commands without prompts. Only valid when the guest
   * itself is the security boundary, so never with `local`.
   */
  guestIsBoundary: z.boolean(),
  timeoutMs: z.number().int().positive(),
  outputMode: z.enum(['stream-json', 'json']).optional(),
  jsonSchema: z.record(z.string(), z.unknown()).optional(),
  allowedTools: z.array(z.string()).optional()
})
export type GuestAgentRequest = z.infer<typeof GuestAgentRequestSchema>

export const GuestRequestSchema = z.discriminatedUnion('op', [
  RequestBaseSchema.extend({
    op: z.literal('agent'),
    credentials: GuestCredentialsSchema,
    agent: GuestAgentRequestSchema
  }),
  /** Runs one shell command, with the proxy exported when there is one. */
  RequestBaseSchema.extend({
    op: z.literal('shell'),
    command: z.string().min(1),
    timeoutMs: z.number().int().positive()
  }),
  /** Real `git commit` of the whole workspace with repository hooks active. */
  RequestBaseSchema.extend({
    op: z.literal('commit'),
    repository: GuestRepositorySchema,
    message: z.string().min(1),
    /** Untracked hook files to install, as an absolute directory in a mount. */
    hooksSourcePath: z.string().startsWith('/').nullable(),
    /**
     * Hooks directory inside the workspace, such as `.husky`. With `hooksSourcePath`, the
     * untracked files are installed there and kept out of the commit.
     */
    hooksPath: SafeRelativePathSchema.nullable(),
    timeoutMs: z.number().int().positive()
  })
])
export type GuestRequest = z.infer<typeof GuestRequestSchema>
export type GuestOperation = GuestRequest['op']

const AgentErrorSchema = z.object({
  code: z.enum([
    'provider-not-installed',
    'provider-not-authenticated',
    'provider-version-too-old',
    'rate-limited',
    'quota-exceeded',
    'context-overflow',
    'tool-validation-failed',
    'file-write-blocked',
    'subprocess-crashed',
    'cancelled',
    'no-provider',
    'unknown'
  ]),
  message: z.string(),
  status: z.number().optional()
})

/** `CliRunResult` as it crosses the boundary; unknown keys are dropped. */
export const GuestAgentResultSchema = z.object({
  exitCode: z.number().int(),
  durationMs: z.number().nonnegative(),
  tokensIn: z.number().optional(),
  tokensOut: z.number().optional(),
  costUsd: z.number().optional(),
  text: z.string().optional(),
  structuredOutput: z.unknown().optional(),
  subscriptionUsage: z.string().optional(),
  error: AgentErrorSchema.optional(),
  timedOut: z.boolean().optional(),
  reportedModel: z.string().optional(),
  configuredModel: z.string().optional(),
  modelSource: z.enum(['reported', 'configured']).optional(),
  family: z.enum(['anthropic', 'google', 'openai', 'other']).optional()
})
export type GuestAgentResult = z.infer<typeof GuestAgentResultSchema>

const CommandResultShape = {
  status: z.enum(['exited', 'timed-out']),
  exitCode: z.number().int().nullable()
}

export const GuestFrameSchema = z.discriminatedUnion('t', [
  /** Minimal shape check; `kind` specific fields are display-only on the host. */
  z.object({ t: z.literal('event'), event: z.object({ kind: z.string().min(1) }).passthrough() }),
  z.object({
    t: z.literal('output'),
    stream: z.enum(['stdout', 'stderr']),
    data: z.string()
  }),
  z.object({
    t: z.literal('result'),
    protocol: z.literal(GUEST_PROTOCOL_VERSION),
    result: z.discriminatedUnion('op', [
      z.object({ op: z.literal('agent'), run: GuestAgentResultSchema }),
      z.object({ op: z.literal('shell'), ...CommandResultShape }),
      z.object({
        op: z.literal('commit'),
        ...CommandResultShape,
        /** Null when a hook rejected the commit. */
        commit: z.object({ treeSha: GitShaSchema, message: z.string() }).nullable()
      })
    ])
  }),
  z.object({
    t: z.literal('error'),
    protocol: z.literal(GUEST_PROTOCOL_VERSION),
    code: z.enum(['bad-request', 'base-tree-mismatch', 'repository-failed', 'internal']),
    message: z.string()
  })
])
export type GuestFrame = z.infer<typeof GuestFrameSchema>
export type GuestFinalFrame = Extract<GuestFrame, { t: 'result' | 'error' }>

export type GuestProtocolErrorCode =
  | 'malformed-frame'
  | 'oversized-frame'
  | 'version-mismatch'
  | 'frame-after-final'
  | 'missing-final'

export class GuestProtocolError extends Error {
  constructor(
    readonly code: GuestProtocolErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'GuestProtocolError'
  }
}

export function encodeFrame(frame: GuestFrame): string {
  const line = JSON.stringify(frame)
  if (Buffer.byteLength(line) > MAX_FRAME_BYTES) {
    throw new GuestProtocolError('oversized-frame', 'Frame exceeds the size limit')
  }
  return `${line}\n`
}

/** Incremental, byte-based JSON-lines parser. Any violation is fatal for the session. */
export class GuestFrameParser {
  private chunks: Buffer[] = []
  private buffered = 0
  private final: GuestFinalFrame | null = null

  constructor(
    private readonly onFrame: (frame: GuestFrame) => void,
    private readonly maxFrameBytes = MAX_FRAME_BYTES
  ) {}

  push(chunk: Buffer): void {
    let rest = chunk
    let nl = rest.indexOf(0x0a)
    while (nl !== -1) {
      this.append(rest.subarray(0, nl))
      const line = Buffer.concat(this.chunks).toString('utf-8')
      this.chunks = []
      this.buffered = 0
      if (line.trim()) this.accept(line)
      rest = rest.subarray(nl + 1)
      nl = rest.indexOf(0x0a)
    }
    this.append(rest)
  }

  /** Call after the guest exits. Returns the single final frame. */
  finish(): GuestFinalFrame {
    if (this.buffered > 0) this.push(Buffer.from('\n'))
    if (!this.final) {
      throw new GuestProtocolError('missing-final', 'The guest runner ended without a result')
    }
    return this.final
  }

  private append(part: Buffer): void {
    this.buffered += part.length
    if (this.buffered > this.maxFrameBytes) {
      this.chunks = []
      throw new GuestProtocolError('oversized-frame', 'A guest frame exceeds the size limit')
    }
    if (part.length > 0) this.chunks.push(Buffer.from(part))
  }

  private accept(line: string): void {
    if (this.final) {
      throw new GuestProtocolError('frame-after-final', 'The guest sent data after its result')
    }
    let raw: unknown
    try {
      raw = JSON.parse(line)
    } catch {
      throw new GuestProtocolError('malformed-frame', 'The guest sent a line that is not JSON')
    }
    const version = (raw as { protocol?: unknown } | null)?.protocol
    if (version !== undefined && version !== GUEST_PROTOCOL_VERSION) {
      throw new GuestProtocolError(
        'version-mismatch',
        `Guest runner protocol ${String(version).slice(0, 20)} does not match ${GUEST_PROTOCOL_VERSION}; rebuild the sandbox image`
      )
    }
    const parsed = GuestFrameSchema.safeParse(raw)
    if (!parsed.success) {
      throw new GuestProtocolError('malformed-frame', 'The guest sent an invalid frame')
    }
    if (parsed.data.t === 'result' || parsed.data.t === 'error') this.final = parsed.data
    this.onFrame(parsed.data)
  }
}
