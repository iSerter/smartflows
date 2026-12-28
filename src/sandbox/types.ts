import { inspect } from 'node:util'
import type { CliProviderId } from '@iserter/cli-agents'

export type SandboxDriverId = 'docker' | 'tart' | 'fake' | 'local' | 'bwrap' | 'relayrunner'
export type SandboxPhase = 'setup' | 'build' | 'checks' | 'hooks' | 'review'

const REDACTED = '[redacted secret]'

/**
 * Secret text that may only travel over a process's stdin. Every accidental way of
 * printing it (JSON, template strings, console, errors) yields a placeholder.
 */
export class SecretPayload {
  readonly #value: string

  constructor(value: string) {
    this.#value = value
  }

  /** Call only when writing to stdin or a socket. */
  reveal(): string {
    return this.#value
  }

  toString(): string {
    return REDACTED
  }

  toJSON(): string {
    return REDACTED
  }

  [inspect.custom](): string {
    return REDACTED
  }
}

export interface SandboxReadiness {
  available: boolean
  /** Why it is unavailable, in one sentence. */
  detail?: string
  /** One concrete fix, such as `smartflows sandbox build`. */
  remediation?: string
  version?: string
  imageDigest?: string
  architecture?: string
}

export type SandboxNetworkPolicy =
  | { kind: 'none' }
  /** The only route out is an allowlisting proxy. Never an empty list. */
  | { kind: 'allowlist'; hosts: string[] }
  /** The network of this machine. Only for `local`, where nothing could limit it. */
  | { kind: 'host' }

export interface SandboxMount {
  /** Mounted read-only at `<contextRoot>/<name>`; `[a-z0-9-]+`. */
  name: string
  hostPath: string
}

export interface SandboxSpec {
  runId: string
  sessionId: string
  phase: SandboxPhase
  /** Absolute host directory holding the phase tree. */
  treePath: string
  treeAccess: 'read-write' | 'read-only'
  readOnlyMounts: SandboxMount[]
  network: SandboxNetworkPolicy
  resources: { cpus: number; memoryMb: number; pids: number }
  /** Hard lifetime of the whole session. */
  timeoutMs: number
  /** Null selects the driver's default image. */
  image: string | null
}

export interface ExecOptions {
  /** The only channel through which credentials or proxy tokens may pass. */
  stdin?: string | SecretPayload
  signal?: AbortSignal
  timeoutMs?: number
  /** Extra non-secret environment. */
  env?: Record<string, string>
  onStdout?: (chunk: Buffer) => void
  onStderr?: (chunk: Buffer) => void
  /** Cap for each captured stream. Callbacks still see everything. */
  maxCaptureBytes?: number
}

export type ExecStatus = 'exited' | 'timed-out' | 'cancelled' | 'resource-killed'

export interface ExecResult {
  status: ExecStatus
  /** Set only when `status` is `exited`. */
  exitCode: number | null
  /** Tail of each stream, bounded by `maxCaptureBytes`. */
  stdout: string
  stderr: string
  truncated: boolean
  durationMs: number
}

export interface SandboxSession {
  readonly id: string
  readonly driverId: SandboxDriverId
  readonly imageDigest: string | null
  /** True only for `unsafe-local`; records made here must be marked. */
  readonly unsandboxed: boolean
  /** Tree location as seen by commands. Also their working directory. */
  readonly workspacePath: string
  /** Prefix that starts the guest runner, for example `['node', '/opt/…/runner.js']`. */
  readonly runnerCommand: readonly string[]
  /** Proxy URL including its token. Null when the phase has no network. */
  readonly proxyUrl: SecretPayload | null
  /** Path of a named read-only mount as seen by commands. */
  mountPath(name: string): string
  exec(cmd: string[], opts?: ExecOptions): Promise<ExecResult>
  /** Idempotent. Force-removes the guest, not just the client process. */
  close(): Promise<void>
}

export type OwnerCheck = (pid: number, processStartTime: string) => boolean

export interface SandboxDriver {
  readonly id: SandboxDriverId
  probe(): Promise<SandboxReadiness>
  open(spec: SandboxSpec): Promise<SandboxSession>
  /** Removes resources whose owner is dead and returns their names. */
  reapOrphans(isOwnerAlive: OwnerCheck): Promise<string[]>
}

/** Teardown could not remove a resource. Doctor and `serve` retry it later. */
export class SandboxTeardownError extends Error {
  constructor(
    readonly resourceName: string,
    cause: unknown
  ) {
    super(
      `Could not remove sandbox resource '${resourceName}': ${cause instanceof Error ? cause.message : String(cause)}`
    )
    this.name = 'SandboxTeardownError'
  }
}

export type SandboxedProviderId = Exclude<CliProviderId, 'fake'>

export type CredentialResult =
  | {
      available: true
      /** Serialized `GuestCredentials` (see `protocol.ts`). */
      payload: SecretPayload
      /** Set when the T03 report could not confirm this login on a real host. */
      unverified?: boolean
    }
  | {
      available: false
      reason: 'missing' | 'expired' | 'api-key' | 'unsupported' | 'unsafe-file'
      detail: string
      remediation: string
    }

export interface CredentialRequest {
  provider: CliProviderId
  model: string
  /** The login must stay valid for at least this long, when expiry is known. */
  stepTimeoutMs: number
}

export interface CredentialBridge {
  stage(req: CredentialRequest): Promise<CredentialResult>
  /** Re-reads the host login for the single retry after an in-guest expiry. */
  restage(req: CredentialRequest): Promise<CredentialResult>
  /** Vendor hosts the build and review phases may reach. */
  allowedHosts(provider: CliProviderId, model: string): string[]
}

export interface EgressProxyHandle {
  readonly host: string
  readonly port: number
  /** `http://<user>:<token>@host:port`. */
  readonly url: SecretPayload
  close(): Promise<void>
}
