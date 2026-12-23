import type { ZodError } from 'zod'

export const toIssues = (err: ZodError): Array<{ path: string; message: string }> =>
  err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }))
