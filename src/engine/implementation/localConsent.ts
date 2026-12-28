import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import { readIndex } from '../taskWorktrees'
import { computeRepoId, getSmartFlowsHomeDir, readJsonIfExists, writeJsonAtomic } from '../utils'
import type { ImplementationEnv } from './service'

/*
 * Whether a human agreed to build on this machine. Kept outside the repository, because a
 * pull request or a cloned project must not be able to grant it.
 */

const GrantSchema = z.object({ at: z.string().min(1), by: z.string().min(1) })
const LocalConsentSchema = z.object({
  version: z.literal(1),
  /** The notice about builds without a sandbox, shown once per project. */
  notice: GrantSchema.optional(),
  /** Tasks from GitHub, each bound to its issue, so that a reused slug asks again. */
  githubTasks: z
    .record(z.string(), GrantSchema.extend({ issueNumber: z.number().int().positive() }))
    .default({})
})
type LocalConsent = z.infer<typeof LocalConsentSchema>

export type LocalConsentEnv = Pick<
  ImplementationEnv,
  'slug' | 'taskDir' | 'repoRoot' | 'worktree' | 'homeDir'
>

export interface MissingLocalConsent {
  /** What the human has to know before they agree. */
  text: string
  /** False when the origin of the task is unclear, and only a sandbox is left. */
  recordable: boolean
}

export class LocalConsentRequiredError extends Error {
  readonly reason = 'local-consent' as const
  constructor(readonly missing: MissingLocalConsent) {
    super(missing.text)
    this.name = 'LocalConsentRequiredError'
  }
}

const NOTICE =
  'This project builds directly on this machine, without a sandbox. Code written by a model, its tests ' +
  'and its install scripts run as your user, with access to your files and network. That is the same ' +
  'trust as running a coding agent yourself. For a sandbox, set `implementation.sandbox.backend` to ' +
  '`docker` or `tart`.'

const consentPath = (env: LocalConsentEnv): string =>
  // For GitHub tasks too, `repoRoot` is the user's checkout and not the worktree.
  path.join(env.homeDir ?? getSmartFlowsHomeDir(), 'local-mode', `${computeRepoId(env.repoRoot)}.json`)

/** An unreadable file counts as no consent. */
function readConsent(env: LocalConsentEnv): LocalConsent {
  try {
    return LocalConsentSchema.parse(JSON.parse(fs.readFileSync(consentPath(env), 'utf-8')))
  } catch {
    return { version: 1, githubTasks: {} }
  }
}

/** Undefined for a local task, null when a GitHub task does not say which issue it is from. */
function findIssueNumber(env: LocalConsentEnv): number | null | undefined {
  const intakePath = path.join(env.taskDir, 'data', '00-github-intake.json')
  if (!env.worktree && !fs.existsSync(intakePath)) return undefined
  try {
    const parentRepoId = computeRepoId(env.repoRoot)
    const entry = readIndex({ homeDir: env.homeDir, parentRepoId }).entries.find(
      (e) => e.slug === env.slug
    )
    if (entry) return entry.issueNumber
  } catch {
    /* the intake file may still know */
  }
  try {
    const intake = z.object({ issueNumber: z.number().int().positive() })
    return readJsonIfExists(intakePath, intake)?.issueNumber ?? null
  } catch {
    return null
  }
}

/** Null when nothing is missing. Reads the file every time, so a server sees new consent at once. */
export function findMissingLocalConsent(
  env: LocalConsentEnv,
  selection: { unsandboxed: boolean },
  /** Backend of earlier runs, if they used a sandbox. */
  earlierBackend?: string
): MissingLocalConsent | null {
  if (!selection.unsandboxed) return null
  const consent = readConsent(env)
  const issueNumber = findIssueNumber(env)
  const granted = Object.hasOwn(consent.githubTasks, env.slug)
    ? consent.githubTasks[env.slug]!.issueNumber
    : undefined
  const texts: string[] = []
  if (!consent.notice) {
    texts.push(NOTICE)
    if (earlierBackend) {
      texts.push(`Earlier builds used ${earlierBackend}. To keep that, set the backend to \`${earlierBackend}\`.`)
    }
  }
  if (issueNumber === null) {
    texts.push('It is unclear which GitHub issue this task comes from, so it can only be built in a sandbox.')
  } else if (issueNumber !== undefined && granted !== issueNumber) {
    texts.push(
      `This task comes from GitHub issue #${issueNumber}, which someone else may have written. ` +
        'Read its plan before you allow it to be built on this machine.'
    )
  }
  if (texts.length === 0) return null
  return { text: texts.join('\n\n'), recordable: issueNumber !== null }
}

/** Records what is missing for this task. Call only for a human who saw the text. */
export function recordLocalConsent(env: LocalConsentEnv, by: string): void {
  const issueNumber = findIssueNumber(env)
  if (issueNumber === null) {
    throw new Error(findMissingLocalConsent(env, { unsandboxed: true })!.text)
  }
  const grant = { at: new Date().toISOString(), by }
  const current = readConsent(env)
  const file = consentPath(env)
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  writeJsonAtomic(file, {
    version: 1,
    notice: current.notice ?? grant,
    githubTasks: {
      ...current.githubTasks,
      ...(issueNumber === undefined ? {} : { [env.slug]: { issueNumber, ...grant } })
    }
  } satisfies LocalConsent)
  fs.chmodSync(file, 0o600)
}
