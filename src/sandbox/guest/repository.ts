import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { runProcess, type ProcessResult } from '../process'
import type { GuestRepository } from '../protocol'

const GIT_TIMEOUT_MS = 120_000

export class GuestRepositoryError extends Error {
  constructor(
    readonly code: 'base-tree-mismatch' | 'repository-failed',
    message: string
  ) {
    super(message)
    this.name = 'GuestRepositoryError'
  }
}

/** Runs trusted plumbing inside the guest and throws on any failure. */
export async function guestGit(
  args: string[],
  opts: { cwd: string; env: Record<string, string>; stdin?: string; signal?: AbortSignal }
): Promise<string> {
  const res: ProcessResult = await runProcess(['git', ...args], {
    ...opts,
    timeoutMs: GIT_TIMEOUT_MS
  })
  if (res.status !== 'exited' || res.exitCode !== 0) {
    throw new GuestRepositoryError(
      'repository-failed',
      `git ${args[0]} failed (${res.exitCode ?? res.status}): ${res.stderr.trim().slice(-1000)}`
    )
  }
  return res.stdout.trim()
}

/** Ignores the global and system settings, such as signing or a global hooks directory. */
export const NEUTRAL_GIT_ENV = { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

const GIT_SETTINGS = [
  '[user]',
  '\tname = SmartFlows',
  '\temail = smartflows@localhost',
  '[commit]',
  '\tgpgSign = false',
  '[gc]',
  '\tauto = 0',
  ''
].join('\n')
const LOCAL_GIT_SETTINGS = '[core]\n\thooksPath = .git/hooks\n'

/** Identity and ownership settings for a workspace that belongs to another user ID. */
export function writeGuestGitConfig(home: string): void {
  fs.writeFileSync(
    path.join(home, '.gitconfig'),
    `${GIT_SETTINGS}[safe]\n\tdirectory = *\n`,
    { mode: 0o600 }
  )
}

/**
 * Gives the workspace a repository with one root commit holding the subtask base. There is
 * no remote, no parent and no path to the host. Files on disk are not touched, so work
 * from an earlier attempt shows up as uncommitted changes.
 */
export async function prepareGuestRepository(params: {
  workspace: string
  repository: GuestRepository
  env: Record<string, string>
  /** On a person's machine, their git settings must have no influence on the result. */
  local?: boolean
  signal?: AbortSignal
}): Promise<string> {
  const { workspace, repository, signal } = params
  const env = params.local ? { ...params.env, ...NEUTRAL_GIT_ENV } : params.env
  const run = (args: string[], stdin?: string): Promise<string> =>
    guestGit(args, { cwd: workspace, env, stdin, signal })

  // A `.git` left by an earlier step was writable by the builder, so never reuse it.
  const gitDir = path.join(workspace, '.git')
  fs.rmSync(gitDir, { recursive: true, force: true })
  await run([
    'init', '--quiet', '--template=', '--initial-branch=main',
    `--object-format=${repository.objectFormat}`
  ])
  if (params.local) {
    // Stored in the repository, so that it also covers a `git commit` by the builder.
    fs.appendFileSync(path.join(gitDir, 'config'), GIT_SETTINGS + LOCAL_GIT_SETTINGS)
  }

  const packDir = path.join(gitDir, 'objects', 'pack')
  fs.mkdirSync(packDir, { recursive: true })
  const pack = path.join(packDir, `pack-${randomUUID().replace(/-/g, '')}.pack`)
  fs.copyFileSync(repository.packPath, pack)
  await run(['index-pack', pack])

  let commit: string
  try {
    commit = await run(['commit-tree', repository.baseTreeSha, '-m', 'subtask base'])
    // Fails when any directory of the tree is missing from the pack.
    await run(['read-tree', repository.baseTreeSha])
  } catch (err) {
    if (signal?.aborted) throw err
    throw new GuestRepositoryError(
      'base-tree-mismatch',
      `The pack does not hold the subtask base ${repository.baseTreeSha}`
    )
  }
  await run(['update-ref', 'refs/heads/main', commit])
  const actual = await run(['rev-parse', 'HEAD^{tree}'])
  if (actual !== repository.baseTreeSha) {
    throw new GuestRepositoryError(
      'base-tree-mismatch',
      `Expected base tree ${repository.baseTreeSha}, got ${actual}`
    )
  }
  return commit
}
