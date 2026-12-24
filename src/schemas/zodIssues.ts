import { ZodError } from 'zod'

export const toIssues = (err: ZodError): Array<{ path: string; message: string }> =>
  err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))

/** One line for a list. Zod's own message is its whole issue list as JSON. */
export const describeReadError = (err: unknown): string => {
  if (!(err instanceof ZodError)) return err instanceof Error ? err.message : String(err)
  const [first] = toIssues(err)
  return first
    ? `Its files do not match this version of SmartFlows (${first.path || 'root'}: ${first.message})`
    : err.message
}
