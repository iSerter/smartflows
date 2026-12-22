import { GuestFrameParser, type GuestFinalFrame, type GuestRequest } from './protocol'
import { SecretPayload, type SandboxSession } from './types'

const HOST_GRACE_MS = 30_000
const MAX_OUTPUT_CHARS = 1024 * 1024

export type GuestCommandRequest = Exclude<GuestRequest, { op: 'agent' }>
type CommandResult<Op extends GuestCommandRequest['op']> = Extract<
  Extract<GuestFinalFrame, { t: 'result' }>['result'],
  { op: Op }
>

export type GuestCommandOutcome<Op extends GuestCommandRequest['op']> =
  | { status: 'exited'; exitCode: number; result: CommandResult<Op>; output: string }
  /** `failed` means the sandbox or runner broke, not the command. */
  | {
      status: 'timed-out' | 'resource-killed' | 'cancelled' | 'failed'
      message: string
      output: string
    }

/** Runs a `shell` or `commit` request and collects the end of its combined output. */
export async function runGuestCommand<R extends GuestCommandRequest>(
  session: SandboxSession,
  request: R,
  opts: { signal: AbortSignal }
): Promise<GuestCommandOutcome<R['op']>> {
  let output = ''
  const parser = new GuestFrameParser((frame) => {
    if (frame.t === 'output') output = (output + frame.data).slice(-MAX_OUTPUT_CHARS)
  })
  const exec = await session.exec([...session.runnerCommand], {
    // The request may hold the proxy token.
    stdin: new SecretPayload(JSON.stringify(request)),
    signal: opts.signal,
    timeoutMs: request.timeoutMs + HOST_GRACE_MS,
    maxCaptureBytes: 16 * 1024,
    onStdout: (chunk) => parser.push(chunk)
  })
  const seconds = Math.round(request.timeoutMs / 1000)
  if (exec.status === 'cancelled') return { status: 'cancelled', message: 'Cancelled', output }
  if (exec.status === 'timed-out') {
    return { status: 'timed-out', message: `Exceeded ${seconds}s`, output }
  }
  if (exec.status === 'resource-killed') {
    return { status: 'resource-killed', message: 'Exceeded the sandbox memory limit', output }
  }
  let final: GuestFinalFrame
  try {
    final = parser.finish()
  } catch (err) {
    const tail = exec.stderr.trim().slice(-500)
    return { status: 'failed', message: `${(err as Error).message}${tail ? `: ${tail}` : ''}`, output }
  }
  if (final.t === 'error') {
    return { status: 'failed', message: `Guest runner: ${final.message}`, output }
  }
  if (final.result.op !== request.op) {
    return { status: 'failed', message: 'The guest answered a different operation', output }
  }
  const result = final.result as CommandResult<GuestCommandRequest['op']>
  if (result.status === 'timed-out') {
    return { status: 'timed-out', message: `Exceeded ${seconds}s`, output }
  }
  return { status: 'exited', exitCode: result.exitCode ?? 128, result: result as CommandResult<R['op']>, output }
}
