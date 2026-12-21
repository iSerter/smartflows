import path from 'node:path'
import {
  TRIGGER_EXIT,
  type TriggerExitCode,
  type TriggerRequest,
  type TriggerResponse
} from '../github/types'
import { postToServer, type PostToServerResult } from './serverClient'

export type TriggerPoster = (params: {
  path: string
  body: TriggerRequest
  repoRoot?: string
  serverUrl?: string
  homeDir?: string
}) => Promise<PostToServerResult<TriggerResponse>>

function parsePositiveInt(raw: string | number | undefined, flagName: string): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const num = typeof raw === 'number' ? raw : Number(raw)
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid ${flagName}: expected a positive integer`)
  }
  return num
}

export async function runTriggerCommand(params: {
  issue: string | number
  commentId?: string | number
  eventId?: string | number
  repo?: string
  serverUrl?: string
  homeDir?: string
  postImpl?: TriggerPoster
  stdout?: (line: string) => void
  stderr?: (line: string) => void
}): Promise<TriggerExitCode> {
  const out = params.stdout ?? ((l) => console.log(l))
  const errOut = params.stderr ?? ((l) => console.error(l))

  let issueNumber: number | null
  let commentId: number | null
  let eventId: number | null
  try {
    issueNumber = parsePositiveInt(params.issue, '--issue')
    commentId = parsePositiveInt(params.commentId, '--comment-id')
    eventId = parsePositiveInt(params.eventId, '--event-id')
  } catch (err: any) {
    errOut(`Usage error: ${err?.message ?? String(err)}`)
    return TRIGGER_EXIT.ERROR
  }

  if (!issueNumber) {
    errOut('Usage error: --issue <n> is required and must be a positive integer.')
    return TRIGGER_EXIT.ERROR
  }

  if (commentId !== null && eventId !== null) {
    errOut('Usage error: specify at most one of --comment-id or --event-id, not both.')
    return TRIGGER_EXIT.ERROR
  }

  const repoRoot = path.resolve(params.repo ?? process.cwd())

  // Never send caller-supplied actor or body fields; server re-derives strictly from GitHub
  const body: TriggerRequest = {
    repoRoot,
    issueNumber,
    ...(commentId !== null ? { commentId } : {}),
    ...(eventId !== null ? { eventId } : {})
  }

  const poster: TriggerPoster = params.postImpl ?? ((p) => postToServer<TriggerResponse>(p))
  const res = await poster({
    path: '/api/github/trigger',
    body,
    repoRoot,
    serverUrl: params.serverUrl,
    homeDir: params.homeDir
  })

  if (res.kind === 'no-token') {
    errOut('SmartFlows server token missing (~/.smartflows/server.token). Retry on an active host.')
    return TRIGGER_EXIT.OFFLINE
  }

  if (res.kind === 'offline') {
    errOut(`SmartFlows server unreachable (${res.error}). Retry on a fallback host.`)
    return TRIGGER_EXIT.OFFLINE
  }

  if (res.kind === 'ok' && res.status === 202) {
    const payload = res.json as { queued?: boolean; deduplicated?: boolean; slug?: string } | null
    if (payload?.deduplicated) {
      out(payload.slug ? `deduplicated ${payload.slug}` : 'deduplicated')
    } else {
      out(payload?.slug ? `queued ${payload.slug}` : 'queued')
    }
    return TRIGGER_EXIT.OK
  }

  if (res.kind === 'http-error' && (res.status === 403 || res.status === 422)) {
    const payload = res.json as { rejected?: string; error?: string } | null
    errOut(
      `Trigger rejected (${res.status}): ${payload?.rejected ?? payload?.error ?? 'policy'}`
    )
    return TRIGGER_EXIT.REJECTED
  }

  const detail =
    res.kind === 'http-error'
      ? `HTTP ${res.status}: ${JSON.stringify(res.json)}`
      : `HTTP ${res.status}`
  errOut(`Unexpected trigger response: ${detail}`)
  return TRIGGER_EXIT.ERROR
}
