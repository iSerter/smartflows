import type { Context } from 'hono'
import { ZodError, type z } from 'zod'
import { ConfigValidationError } from '../engine/configLoader'
import { ImplementRefusedError } from '../engine/implementation/preflight'
import { CommandConflictError } from '../engine/locks'
import { WorkflowChangeRefusedError } from '../engine/workflowChange'
import { CasConflictError, TaskNotFoundError } from '../engine/workflows'
import { UnknownWorkflowError, WorkflowUnavailableError } from '../schemas/presets'
import type { ApiErrorCodeWire } from '../schemas/wireTypes'
import { toIssues } from '../schemas/zodIssues'
import { StartRefusedError } from './operations'

type ErrorStatus = 400 | 404 | 409 | 500 | 503

export class RequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 503
  ) {
    super(message)
    this.name = 'RequestError'
  }
}

export class ProjectNotFoundError extends Error {
  readonly code = 'PROJECT_NOT_FOUND' as const

  constructor(projectId: string) {
    super(`Unknown project '${projectId}'.`)
    this.name = 'ProjectNotFoundError'
  }
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

/** A file on disk could not be read or parsed. Invalid request bodies are `RequestError`s. */
function isReadFailure(err: unknown): boolean {
  return (
    err instanceof ZodError ||
    err instanceof SyntaxError ||
    (err instanceof Error && 'syscall' in err)
  )
}

function describeError(
  err: unknown,
  fallbackStatus: 400 | 500
): { status: ErrorStatus; code?: ApiErrorCodeWire; details?: object } {
  if (err instanceof RequestError) return { status: err.status }
  if (err instanceof ProjectNotFoundError || err instanceof TaskNotFoundError) {
    return { status: 404, code: err.code }
  }
  if (err instanceof CasConflictError) {
    return { status: 409, code: err.code, details: { currentSha256: err.currentSha256 } }
  }
  if (err instanceof CommandConflictError || err instanceof StartRefusedError) {
    return { status: 409, code: err.code }
  }
  if (err instanceof WorkflowChangeRefusedError) {
    return { status: 409, code: err.code }
  }
  if (err instanceof UnknownWorkflowError) {
    return { status: 400, code: 'UNKNOWN_WORKFLOW', details: { validNames: err.validNames } }
  }
  if (err instanceof WorkflowUnavailableError) {
    return { status: 400, details: { reason: err.reason } }
  }
  if (err instanceof ImplementRefusedError) return { status: 409 }
  if (err instanceof ConfigValidationError) {
    return { status: fallbackStatus, details: { issues: err.issues } }
  }
  return { status: isReadFailure(err) ? 500 : fallbackStatus }
}

/**
 * The only place that turns an error into a response. `fallbackStatus` is for errors without
 * a type: 400 where the engine refuses an action, 500 for reads.
 */
export function errorResponse(c: Context, err: unknown, fallbackStatus: 400 | 500): Response {
  const { status, code, details } = describeError(err, fallbackStatus)
  return c.json({ ok: false, ...(code ? { code } : {}), error: errorText(err), ...details }, status)
}

export function parseRequest<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const issues = toIssues(parsed.error).map((i) => (i.path ? `${i.path}: ${i.message}` : i.message))
  throw new RequestError(`Invalid request: ${issues.join('; ')}`, 400)
}

/** Broken JSON is always refused. Without `emptyBody`, so is a request without a body. */
export async function readJsonBody(c: Context, emptyBody?: object): Promise<unknown> {
  const text = await c.req.text()
  if (!text.trim() && emptyBody) return emptyBody
  try {
    return JSON.parse(text)
  } catch {
    throw new RequestError('The request body is not valid JSON.', 400)
  }
}
