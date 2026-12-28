import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ImplementationSandboxConfig } from '../../schemas/config'
import { runGuestCommand, type GuestCommandRequest } from '../../sandbox/guestExec'
import { runProcess } from '../../sandbox/process'
import { GUEST_PROTOCOL_VERSION, type GuestRepository } from '../../sandbox/protocol'
import type { SandboxMount, SandboxSession } from '../../sandbox/types'
import { computeRepoId, getSmartFlowsHomeDir, writeJsonAtomic } from '../utils'
import { captureTree, createOwnedDir, exportGuestBase, materializeTree } from './buildTrees'
import type {
  DependencyProvisioner,
  GateFailure,
  GateOutcome,
  HookRunResult,
  HookRunner,
  PhaseSessionOpener
} from './contracts'
import { sanitizedGitEnv, splitNul, type HardenedGit } from './gitPlumbing'
import { formatCommandFailure } from './prompts'
import { redactAndBound } from './records'
import { DependencySetupError } from './setup'

const COMMIT_HOOKS = ['pre-commit', 'prepare-commit-msg', 'commit-msg', 'post-commit'] as const
const MAX_MESSAGE_BYTES = 16 * 1024
const MAX_HOOK_BYTES = 10 * 1024 * 1024
const IDENTITY = {
  GIT_AUTHOR_NAME: 'SmartFlows',
  GIT_AUTHOR_EMAIL: 'smartflows@localhost',
  GIT_COMMITTER_NAME: 'SmartFlows',
  GIT_COMMITTER_EMAIL: 'smartflows@localhost'
}

// ── Discovery ──────────────────────────────────────────────────────────

export interface HookLocation {
  /**
   * `repository` hooks may contain or run built code, so they only run in a sandbox.
   * `host` hooks belong to the user or company and live outside every tree.
   */
  kind: 'repository' | 'host'
  /** Config scope, or `default` for `.git/hooks`. */
  scope: string
  hostPath: string
  /** Set when the directory lies in the working tree. POSIX, relative to its root. */
  relativePath: string | null
}

export interface HookDiscovery {
  /** Null when the effective directory does not exist anywhere. */
  location: HookLocation | null
  /** Repository directory whose hooks are tracked, which the diff audit must protect. */
  trackedHooksDir: string | null
}

function realOrNull(p: string): string | null {
  try {
    return fs.realpathSync(p)
  } catch {
    return null
  }
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target)
  return rel === '' || (rel.split(path.sep)[0] !== '..' && !path.isAbsolute(rel))
}

async function readHooksPath(
  repoRoot: string
): Promise<{ scope: string; value: string } | null> {
  // Not through HardenedGit, whose own override would hide the user's setting.
  const res = await runProcess(
    [
      'git', '-C', repoRoot, 'config', '-z', '--show-scope', '--show-origin', '--type=path',
      '--get', 'core.hooksPath'
    ],
    { env: sanitizedGitEnv(), timeoutMs: 30_000 }
  )
  if (res.status !== 'exited') throw new Error('Reading core.hooksPath timed out')
  if (res.exitCode === 1) return null
  if (res.exitCode !== 0) {
    throw new Error(`Could not read core.hooksPath: ${res.stderr.trim().slice(-500)}`)
  }
  const [scope, , value] = res.stdout.split('\0')
  // An empty value turns hooks off in git as well.
  return scope && value ? { scope, value } : { scope: scope ?? 'unknown', value: '' }
}

/** Finds the one hooks directory git would use for a commit in this repository. */
export async function discoverHooks(params: {
  git: HardenedGit
  /** Any tree of the repository, normally the integration tip or the run's base. */
  treeSha: string
  /** Directories that hold built code, besides the repository and its worktrees. */
  buildRoots?: string[]
}): Promise<HookDiscovery> {
  const { git } = params
  const configured = await readHooksPath(git.repoRoot)
  if (configured?.value === '') return { location: null, trackedHooksDir: null }

  const repoRoot = realOrNull(git.repoRoot) ?? git.repoRoot
  const gitDir = realOrNull(git.gitDir) ?? git.gitDir
  const wanted = configured ? path.resolve(repoRoot, configured.value) : path.join(gitDir, 'hooks')
  const scope = configured?.scope ?? 'default'
  const real = realOrNull(wanted)

  // Compare both forms: a link inside the tree still names a repository path.
  const inTree = isInside(repoRoot, wanted) && !isInside(gitDir, real ?? wanted)
  const relativePath = inTree ? path.relative(repoRoot, wanted).split(path.sep).join('/') : null

  let trackedHooksDir: string | null = null
  if (relativePath) {
    // husky points git at a generated `.husky/_`; the hooks people edit are one level up.
    const candidates = [relativePath, relativePath.replace(/\/_$/, '')]
    const paths = [...(await git.listTree(params.treeSha)).keys()]
    trackedHooksDir = candidates.find((dir) => paths.some((p) => p.startsWith(`${dir}/`))) ?? null
  }
  if (!real && !trackedHooksDir) return { location: null, trackedHooksDir: null }

  const worktrees = splitNul((await git.run(['worktree', 'list', '--porcelain', '-z'])).stdout)
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length))
  const untrusted = [
    repoRoot,
    gitDir,
    path.join(getSmartFlowsHomeDir(), 'work'),
    ...worktrees,
    ...(params.buildRoots ?? [])
  ].map((p) => realOrNull(p) ?? p)
  const isOutside = (p: string | null): boolean =>
    p !== null && !untrusted.some((root) => isInside(root, p))
  const onHost =
    (scope === 'global' || scope === 'system') &&
    isOutside(real) &&
    // A hook in a company directory may itself be a link into the repository.
    listHookFiles(real!).every((name) => isOutside(realOrNull(path.join(real!, name))))

  return {
    location: {
      kind: onHost ? 'host' : 'repository',
      scope,
      hostPath: real ?? wanted,
      relativePath
    },
    trackedHooksDir
  }
}

/** Names of executable files git would accept as hooks. */
function listHookFiles(dir: string): string[] {
  let names: string[]
  try {
    names = fs.readdirSync(dir)
  } catch {
    return []
  }
  return names.filter((name) => {
    if (name.endsWith('.sample')) return false
    const st = fs.statSync(path.join(dir, name), { throwIfNoEntry: false })
    return Boolean(st?.isFile() && st.mode & 0o111)
  })
}

/** Copies hook files and their helpers. The source is the user's own, never a built tree. */
function copyHookFiles(source: string, target: string): void {
  let bytes = 0
  const copy = (from: string, to: string): void => {
    fs.mkdirSync(to, { recursive: true, mode: 0o755 })
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      if (entry.name.endsWith('.sample')) continue
      const src = path.join(from, entry.name)
      const dest = path.join(to, entry.name)
      if (entry.isDirectory()) {
        copy(src, dest)
        continue
      }
      // Linking a hook to a script elsewhere is common, so files are followed.
      const st = fs.statSync(src, { throwIfNoEntry: false })
      if (!st?.isFile()) continue
      bytes += st.size
      if (bytes > MAX_HOOK_BYTES) throw new Error(`The hooks in ${source} are too large to copy`)
      fs.copyFileSync(src, dest)
      fs.chmodSync(dest, st.mode & 0o111 ? 0o755 : 0o644)
    }
  }
  copy(source, target)
}

// ── Running ────────────────────────────────────────────────────────────

export interface CreateHookRunnerOptions {
  git: HardenedGit
  /** Fixed for a run, so a builder cannot move the hooks. */
  discovery: HookDiscovery
  sandbox: Pick<ImplementationSandboxConfig, 'hookAllowedHosts' | 'checkTimeoutMinutes'>
  openSession: PhaseSessionOpener
  /** Hooks such as lint-staged need the project's dependencies. */
  provisionDependencies?: DependencyProvisioner
  workRootDir?: string
  /** Holds pre-push passes. Outside the repository, so a pass never changes what is pushed. */
  stateDir?: string
}

export interface PrePushInput {
  commitSha: string
  /** Remote name, such as `origin`. */
  remote: string
  remoteUrl: string
  /** Full ref on the remote, such as `refs/heads/smartflows/x`. */
  ref: string
  /** Current SHA of that ref on the remote, or null when it does not exist. */
  remoteSha: string | null
  signal: AbortSignal
}

export interface ImplementationHookRunner extends HookRunner {
  /** Same routing for commits that only hold `tasks/<slug>/`. No builder can repair these. */
  runArtifactCommitHooks: HookRunner['runCommitHooks']
  runPrePushHooks(input: PrePushInput): Promise<GateOutcome<{ output: string; cached: boolean }>>
}

type CommitInput = Parameters<HookRunner['runCommitHooks']>[0]

const NETWORK_ERROR =
  /ENOTFOUND|EAI_AGAIN|ENETUNREACH|getaddrinfo|could not resolve (?:host|proxy)|network is unreachable|temporary failure in name resolution/i
const MISSING_TOOL = /command not found|: not found$/im

function blocked(params: {
  hook: string
  exitCode: number | null
  output: string
  /** `trusted` hooks run directly, away from the built files. */
  ranIn: 'sandbox' | 'local' | 'trusted'
  canRepair: boolean
}): GateFailure {
  const output = redactAndBound(params.output)
  const network = NETWORK_ERROR.test(output)
  const missingTool = params.exitCode === 127 || MISSING_TOOL.test(output)
  const guidance =
    params.ranIn === 'trusted'
      ? 'It ran on this machine without access to the built files.'
      : params.ranIn === 'local'
        ? ''
        : network
          ? 'It seems to need network access. Add its hosts to `implementation.sandbox.hookAllowedHosts`.'
          : missingTool
            ? 'It seems to need a tool or file the sandbox lacks. Extend the sandbox image or `worktreeSetupCmd`.'
            : ''
  const repairable = params.canRepair && params.ranIn !== 'trusted' && !network && !missingTool
  const message = `The ${params.hook} rejected the change (exit code ${params.exitCode ?? 'none'}). ${guidance}`
  return {
    ok: false,
    reason: 'hook-blocked',
    message: `${message.trim()}${output.trim() ? `\n\n${output.trim()}` : ''}`,
    evidencePaths: [],
    repairable,
    ...(repairable
      ? {
          repairMessage: formatCommandFailure({
            command: `git commit (${params.hook})`,
            exitCode: params.exitCode,
            output
          })
        }
      : {})
  }
}

function resourceLimit(hook: string, message: string, output: string): GateFailure {
  const tail = redactAndBound(output).trim()
  return {
    ok: false,
    reason: 'resource-limit',
    message: `The ${hook} was stopped: ${message}.${tail ? `\n\n${tail}` : ''}`,
    evidencePaths: [],
    repairable: false
  }
}

/** Returns an explanation when a hook left a message that must not be committed. */
function messageProblem(message: string): string | null {
  if (!message.trim()) return 'A hook left an empty commit message.'
  if (message.includes('\0')) return 'A hook left a commit message with a NUL byte.'
  if (Buffer.byteLength(message) > MAX_MESSAGE_BYTES) {
    return `A hook left a commit message above ${MAX_MESSAGE_BYTES / 1024} KiB.`
  }
  return null
}

const shellQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

/** Remote URLs can hold a password or token, which must not enter a sandbox. */
export function stripUrlCredentials(url: string): string {
  return url.replace(/^([a-z][a-z0-9+.-]*:\/\/)[^/@]*@/i, '$1')
}

export function createHookRunner(opts: CreateHookRunnerOptions): ImplementationHookRunner {
  const { git, discovery } = opts
  const { location } = discovery
  const timeoutMs = Math.ceil(opts.sandbox.checkTimeoutMinutes * 60_000)
  const { hookAllowedHosts } = opts.sandbox
  const stateDir =
    opts.stateDir ?? path.join(getSmartFlowsHomeDir(), 'pre-push', computeRepoId(git.repoRoot))

  /** Hook files that apply to a tree: tracked ones come from it, others from the host. */
  const hookNames = async (treeSha: string): Promise<{ names: string[]; fromTree: boolean }> => {
    if (!location) return { names: [], fromTree: false }
    if (location.kind === 'repository' && location.relativePath) {
      const prefix = `${location.relativePath}/`
      const inTree = [...(await git.listTree(treeSha))].filter(([p]) => p.startsWith(prefix))
      if (inTree.length > 0) {
        const names = inTree.filter(([, e]) => e.mode !== '100644').map(([p]) => p.slice(prefix.length))
        return { names, fromTree: true }
      }
    }
    return { names: listHookFiles(location.hostPath), fromTree: false }
  }

  // ── In the sandbox ───────────────────────────────────────────────────

  const inSandbox = async <R extends GuestCommandRequest>(params: {
    baseTreeSha: string
    treeSha: string
    /** Copy the hook files in, because the tree does not hold them. */
    copyHooks: boolean
    inputFiles?: Record<string, string>
    signal: AbortSignal
    request: (guest: {
      session: SandboxSession
      hooksDir: string | null
      base: {
        protocol: typeof GUEST_PROTOCOL_VERSION
        workspace: string
        repository: GuestRepository
        proxyUrl: string | null
        timeoutMs: number
      }
    }) => R
  }) => {
    const { workRootDir } = opts
    const { signal } = params
    const inputs = createOwnedDir({ repoRoot: git.repoRoot, label: 'hook-input', workRootDir })
    let tree: Awaited<ReturnType<typeof materializeTree>> | null = null
    try {
      const guestBase = await exportGuestBase({
        git,
        baseTreeSha: params.baseTreeSha,
        dir: path.join(inputs.dir, 'base')
      })
      const mounts: SandboxMount[] = [guestBase.mount]
      if (params.copyHooks) {
        const hostPath = path.join(inputs.dir, 'hooks')
        copyHookFiles(location!.hostPath, hostPath)
        mounts.push({ name: 'hooks', hostPath })
      }
      if (params.inputFiles) {
        const hostPath = path.join(inputs.dir, 'files')
        fs.mkdirSync(hostPath, { mode: 0o755 })
        for (const [name, content] of Object.entries(params.inputFiles)) {
          fs.writeFileSync(path.join(hostPath, name), content, { mode: 0o644 })
        }
        mounts.push({ name: 'hook-input', hostPath })
      }
      tree = await materializeTree({
        git,
        treeSha: params.treeSha,
        label: 'hooks',
        workRootDir,
        signal
      })
      await opts.provisionDependencies?.({ dir: tree.dir, treeSha: params.treeSha, signal })

      const session = await opts.openSession(
        {
          phase: 'hooks',
          treePath: tree.dir,
          treeAccess: 'read-write',
          readOnlyMounts: mounts,
          network:
            hookAllowedHosts.length > 0
              ? { kind: 'allowlist', hosts: hookAllowedHosts }
              : { kind: 'none' },
          timeoutMs: timeoutMs + 60_000
        },
        signal
      )
      let outcome
      try {
        const request = params.request({
          session,
          hooksDir: params.copyHooks ? session.mountPath('hooks') : null,
          base: {
            protocol: GUEST_PROTOCOL_VERSION,
            workspace: session.workspacePath,
            repository: guestBase.repositoryFor(session),
            proxyUrl: session.proxyUrl?.reveal() ?? null,
            timeoutMs
          }
        })
        outcome = await runGuestCommand(session, request, { signal })
      } finally {
        // A guest that cannot be removed stays recorded for doctor to reap.
        await session.close().catch(() => {})
      }
      signal.throwIfAborted()
      if (outcome.status === 'cancelled') throw new Error('The hook session was cancelled')
      if (outcome.status === 'failed') throw new Error(`Hook sandbox failed: ${outcome.message}`)
      // Only after the session ended can nothing write to the tree any more.
      const capturedTreeSha = await captureTree({
        git,
        dir: tree.dir,
        baseTreeSha: params.treeSha,
        signal
      })
      const ranIn = session.unsandboxed ? ('local' as const) : ('sandbox' as const)
      return { outcome, capturedTreeSha, ranIn }
    } finally {
      tree?.cleanup()
      inputs.cleanup()
    }
  }

  const commitInSandbox = async (
    input: CommitInput,
    fromTree: boolean,
    canRepair: boolean
  ): Promise<GateOutcome<HookRunResult>> => {
    const { outcome, capturedTreeSha, ranIn } = await inSandbox({
      ...input,
      copyHooks: !fromTree,
      request: ({ base, hooksDir }) => ({
        ...base,
        op: 'commit' as const,
        message: input.message,
        hooksSourcePath: hooksDir,
        hooksPath: location!.relativePath
      })
    })
    if (outcome.status !== 'exited') {
      return resourceLimit('commit hook', outcome.message, outcome.output)
    }
    const { commit } = outcome.result
    if (outcome.exitCode !== 0 || !commit) {
      const { exitCode, output } = outcome
      return blocked({ hook: 'commit hook', exitCode, output, ranIn, canRepair })
    }
    const problem = messageProblem(commit.message)
    if (problem) {
      return blocked({ hook: 'commit hook', exitCode: 0, output: problem, ranIn, canRepair: false })
    }
    // Files a hook changed without staging are not part of a real commit either. When the
    // guest did commit something else, take the host's own capture and check it again.
    const treeChanged = commit.treeSha !== input.treeSha && capturedTreeSha !== input.treeSha
    return {
      ok: true,
      treeSha: treeChanged ? capturedTreeSha : input.treeSha,
      treeChanged,
      message: commit.message,
      output: redactAndBound(outcome.output)
    }
  }

  // ── On the host ──────────────────────────────────────────────────────

  /**
   * Runs a user or company hook in an empty directory. Its private git directory shares
   * the repository's objects, with `HEAD` at the subtask base, so `git diff --cached` shows
   * exactly the change and nothing can touch the primary checkout's index or `HEAD`.
   */
  const onHost = async <T>(
    headSha: string,
    signal: AbortSignal,
    fn: (ctx: {
      gitDir: string
      indexFile: string
      run: (
        hook: string,
        args: string[],
        stdinFile?: string
      ) => Promise<{ failure: GateFailure | null; output: string }>
    }) => Promise<T>
  ): Promise<T> => {
    const owned = createOwnedDir({
      repoRoot: git.repoRoot,
      label: 'host-hooks',
      workRootDir: opts.workRootDir
    })
    try {
      const cwd = path.join(owned.dir, 'empty')
      const gitDir = path.join(owned.dir, 'git')
      fs.mkdirSync(cwd, { mode: 0o700 })
      fs.mkdirSync(gitDir, { mode: 0o700 })
      fs.writeFileSync(path.join(gitDir, 'HEAD'), `${headSha}\n`)
      fs.writeFileSync(path.join(gitDir, 'commondir'), `${git.gitDir}\n`)
      const indexFile = path.join(gitDir, 'index')
      return await fn({
        gitDir,
        indexFile,
        run: async (hook, args, stdinFile) => {
          const command = git.hookCommand({
            hooksPath: location!.hostPath,
            hook,
            args,
            stdinFile,
            gitDir,
            indexFile
          })
          const res = await runProcess(command.argv, { env: command.env, cwd, signal, timeoutMs })
          signal.throwIfAborted()
          const output = `${res.stdout}${res.stderr}`
          const label = `${hook} hook from your ${location!.scope} git configuration`
          if (res.status !== 'exited') {
            const limit = `exceeded ${Math.round(timeoutMs / 1000)}s`
            return { failure: resourceLimit(label, limit, output), output }
          }
          const { exitCode } = res
          return {
            failure:
              exitCode === 0
                ? null
                : blocked({ hook: label, exitCode, output, ranIn: 'trusted', canRepair: false }),
            output
          }
        }
      })
    } finally {
      owned.cleanup()
    }
  }

  const commitOnHost = async (input: CommitInput): Promise<GateOutcome<HookRunResult>> => {
    const { baseTreeSha, treeSha, signal } = input
    const head = (
      await git.text(['commit-tree', baseTreeSha, '-m', 'subtask base'], { env: IDENTITY, signal })
    ).trim()
    return onHost(head, signal, async ({ gitDir, indexFile, run }) => {
      await git.run(['read-tree', treeSha], { gitDir, indexFile, signal })
      const messageFile = path.join(gitDir, 'COMMIT_EDITMSG')
      fs.writeFileSync(messageFile, `${input.message.trimEnd()}\n`)
      let output = ''
      for (const [hook, args] of [
        ['pre-commit', []],
        ['prepare-commit-msg', [messageFile, 'message']],
        ['commit-msg', [messageFile]]
      ] as Array<[string, string[]]>) {
        const res = await run(hook, args)
        output += res.output
        if (res.failure) return res.failure
      }
      // Checked before reading, so a runaway hook cannot fill memory.
      const oversized = fs.statSync(messageFile).size > MAX_MESSAGE_BYTES
      const message = oversized ? '' : fs.readFileSync(messageFile, 'utf-8')
      const problem = oversized
        ? `A hook left a commit message above ${MAX_MESSAGE_BYTES / 1024} KiB.`
        : messageProblem(message)
      if (problem) {
        return blocked({ hook: 'commit hook', exitCode: 0, output: problem, ranIn: 'trusted', canRepair: false })
      }
      const result = (await git.text(['write-tree'], { gitDir, indexFile, signal })).trim()
      return {
        ok: true,
        treeSha: result,
        treeChanged: result !== treeSha,
        message: message.trim(),
        output: redactAndBound(output)
      }
    })
  }

  const runCommit = async (
    input: CommitInput,
    canRepair: boolean
  ): Promise<GateOutcome<HookRunResult>> => {
    const { names, fromTree } = await hookNames(input.treeSha)
    if (!COMMIT_HOOKS.some((h) => names.includes(h))) {
      const { treeSha, message } = input
      return { ok: true, treeSha, treeChanged: false, message, output: '' }
    }
    return location!.kind === 'host'
      ? commitOnHost(input)
      : commitInSandbox(input, fromTree, canRepair)
  }

  // ── Pre-push ─────────────────────────────────────────────────────────

  const runPrePushHooks = async (
    input: PrePushInput
  ): Promise<GateOutcome<{ output: string; cached: boolean }>> => {
    const { commitSha, remote, ref, signal } = input
    const treeSha = await git.treeOf(commitSha)
    const { names, fromTree } = await hookNames(treeSha)
    if (!names.includes('pre-push')) return { ok: true, output: '', cached: false }

    const url = stripUrlCredentials(input.remoteUrl)
    // The commit already fixes tracked hooks; others can change between two pushes.
    const hookIdentity = fromTree
      ? 'tracked'
      : createHash('sha256')
          .update(fs.readFileSync(path.join(location!.hostPath, 'pre-push')))
          .digest('hex')
    const key = createHash('sha256')
      .update(JSON.stringify([remote, url, ref, input.remoteSha, hookIdentity, hookAllowedHosts]))
      .digest('hex')
      .slice(0, 16)
    const passFile = path.join(stateDir, `${commitSha}-${key}.json`)
    if (fs.existsSync(passFile)) return { ok: true, output: '', cached: true }

    const zero = '0'.repeat(commitSha.length)
    const stdin = `${ref} ${commitSha} ${ref} ${input.remoteSha ?? zero}\n`
    let failure: GateFailure | null = null
    let output = ''
    if (location!.kind === 'host') {
      const res = await onHost(commitSha, signal, async ({ gitDir, indexFile, run }) => {
        await git.run(['read-tree', treeSha], { gitDir, indexFile, signal })
        const stdinFile = path.join(gitDir, 'pre-push-input')
        fs.writeFileSync(stdinFile, stdin)
        return run('pre-push', [remote, input.remoteUrl], stdinFile)
      })
      failure = res.failure
      output = res.output
    } else {
      const { relativePath } = location!
      const { outcome, ranIn } = await inSandbox({
        baseTreeSha: treeSha,
        treeSha,
        copyHooks: !fromTree,
        inputFiles: { 'pre-push-input': stdin },
        signal,
        request: ({ session, hooksDir, base }) => {
          const install =
            hooksDir && relativePath
              ? [
                  `mkdir -p ${shellQuote(path.posix.dirname(relativePath))}`,
                  `cp -R ${shellQuote(hooksDir)} ${shellQuote(relativePath)}`
                ]
              : []
          const hook = relativePath ? `./${relativePath}/pre-push` : `${hooksDir}/pre-push`
          const stdinPath = `${session.mountPath('hook-input')}/pre-push-input`
          const command = [
            ...install,
            `exec ${[hook, remote, url].map(shellQuote).join(' ')} < ${shellQuote(stdinPath)}`
          ].join(' && ')
          return { ...base, op: 'shell' as const, command }
        }
      })
      output = outcome.output
      if (outcome.status !== 'exited') {
        failure = resourceLimit('pre-push hook', outcome.message, output)
      } else if (outcome.exitCode !== 0) {
        const { exitCode } = outcome
        failure = blocked({ hook: 'pre-push hook', exitCode, output, ranIn, canRepair: false })
      }
    }
    if (failure) return failure
    writeJsonAtomic(passFile, {
      version: 1,
      commitSha,
      remote,
      ref,
      passedAt: new Date().toISOString()
    })
    return { ok: true, output: redactAndBound(output), cached: false }
  }

  /** A broken dependency is the builder's to repair, unlike a broken sandbox. */
  const withSetupFailures = async <T extends object>(
    run: Promise<GateOutcome<T>>,
    canRepair: boolean
  ): Promise<GateOutcome<T>> => {
    try {
      return await run
    } catch (err) {
      if (!(err instanceof DependencySetupError)) throw err
      if (canRepair) return err.failure
      const { repairMessage: _, ...failure } = err.failure
      return { ...failure, repairable: false }
    }
  }

  return {
    runCommitHooks: (input) => withSetupFailures(runCommit(input, true), true),
    runArtifactCommitHooks: (input) => withSetupFailures(runCommit(input, false), false),
    runPrePushHooks: (input) => withSetupFailures(runPrePushHooks(input), false)
  }
}
