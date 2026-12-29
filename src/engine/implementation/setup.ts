import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { isProcessOwnerAlive } from '@iserter/cli-agents'
import { z } from 'zod'
import type { ImplementationConfig } from '../../schemas/config'
import type { CheckCommandResult } from '../../schemas/implementation'
import { runGuestCommand } from '../../sandbox/guestExec'
import { GUEST_PROTOCOL_VERSION, SafeRelativePathSchema } from '../../sandbox/protocol'
import type { SandboxDriverId, SandboxSession } from '../../sandbox/types'
import type { SnapshotOwnerFile } from '../snapshots'
import { computeRepoId, getSmartFlowsHomeDir, sha256Text } from '../utils'
import {
  captureTree,
  checkoutTreeInto,
  createOwnedDir,
  exportGuestBase,
  removeTree,
  type GuestBase
} from './buildTrees'
import type { DependencyProvisioner, GateFailure, GateOutcome, PhaseSessionOpener } from './contracts'
import { matchPathGlob } from './diffAudit'
import type { HardenedGit, TreeEntry } from './gitPlumbing'
import { formatCommandFailure } from './prompts'
import { redactAndBound } from './records'

const CACHE_FORMAT = 1
const SESSION_GRACE_MS = 60_000
const COPY_BATCH = 64
const MAX_COPY_ATTEMPTS = 3
const DEFAULT_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000
const EVICTED_PREFIX = '.evicted-'

// ── Failure identity ───────────────────────────────────────────────────

const FINGERPRINT_LINES = 2000

const VOLATILE: Array<[RegExp, string]> = [
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/(?<![\w.])(?:\/private)?\/(?:tmp|var\/tmp|var\/folders)\/[^\s'"`:,;)\]}>]+/g, '<tmp>'],
  [/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<time>'],
  [/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?(?:\s?[AP]M)?/gi, '<time>'],
  [/\b0x[0-9a-f]+\b/gi, '<addr>'],
  // The header of a test file, as in `(13 tests | 1 failed)`. A repair often adds a test.
  [/\(\d+ tests?(?= \||\))/g, '(<n> tests'],
  [/(?<=\(<n> tests(?: \| \d+ [a-z]+)*) \| \d+ (?:passed|skipped|todo)/g, ''],
  // TAP numbers its failures by their position among all tests.
  [/^(\s*not ok) \d+\b/gm, '$1'],
  [/==\d+==/g, '<pid>'],
  [/\((node|bun|deno):\d+\)/g, '($1:<pid>)'],
  // Folders of a work tree, so that the path below them stays readable.
  [/(\.smartflows\/work\/)[^/\s'"`:]+\/[^/\s'"`:]+/g, '$1<repo>/<id>'],
  [/\b(checks|hooks|build|review|setup|lockfile)-[0-9a-f]{8}\b/g, '$1-<id>'],
  [/\btimestamp-\d+-[0-9a-f]+/g, 'timestamp-<id>'],
  [/\b1[5-9]\d{11}\b/g, '<epoch>'],
  [/(?<![\w.])\d+(?:\.\d+)?\s?(?:bytes|[KMG]i?B|kB)(?!\w)/g, '<size>'],
  [/\b(pid|process|worker)(\s*[:=#]?\s*)\d+/gi, '$1$2<pid>'],
  [/((?:localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):)\d+/g, '$1<port>'],
  [
    /(?<![\w.])\d+(?:\.\d+)?\s?(?:ns|[µu]s|ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h)(?:\s?\d+(?:\.\d+)?\s?(?:ms|s|m))*(?!\w)/g,
    '<duration>'
  ]
]

/** Lines that say what passed, how much ran or how long it took. None of them is a failure. */
const NOISE_LINES: RegExp[] = [
  /^[✓✔√] /,
  /^ok \d+\b/,
  /^--- PASS:/,
  /^PASS /,
  /^(?:Test Files|Tests|Test Suites:|Tests:|Snapshots:) +\d/,
  /^(?:Start at|Duration|Time:) +[<\d]/,
  /^(?:ℹ|#) (?:tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) /,
  /^↓ /,
  /^1\.\.\d+$/,
  // pytest and unittest: the summary, the collection count and the progress dots.
  /^(?:=+ )?\d+ (?:failed|passed|skipped|deselected|xfailed|xpassed|warnings?|errors?)\b.* in <duration>(?: \([^)]*\))?(?: =+)?$/,
  /^collect(?:ed|ing \.\.\. collected) \d+ items?\b/,
  /^(?:\S+\.py )?[.FEsxX]+(?: \[ ?\d+%\])?$/,
  /^Ran \d+ tests? /,
  // cargo
  /^running \d+ tests?$/,
  /^test .+ \.\.\. (?:ok|ignored\b.*)$/,
  /^test result: /,
  // mocha and bun
  /^\d+ (?:passing|pending|pass|skip|todo|expect\(\) calls)(?: \(<duration>\))?$/,
  /^(?:<(?:duration|time|size|epoch)> ?)+$/
]

/**
 * Output with everything that differs between two runs of the same failure removed.
 * Lines are sorted, because parallel test runners print in any order.
 */
export function normalizeFailureOutput(output: string, workspacePaths: string[] = []): string {
  let text = stripVTControlCharacters(output)
  for (const p of [...workspacePaths].sort((a, b) => b.length - a.length)) {
    if (p) text = text.replaceAll(p, '<workspace>')
  }
  for (const [pattern, replacement] of VOLATILE) text = text.replace(pattern, replacement)
  const lines = text
    // Stored output starts in the middle of a line, which differs from run to run.
    .replace(/\[… truncated\]\r?\n[^\r\n]*/g, '')
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\s+/g, ' ').trim())
    .filter((line) => line !== '' && !NOISE_LINES.some((noise) => noise.test(line)))
    // Only slow tests print how long they took.
    .map((line) => line.replace(/ <duration>$/, ''))
  // The limit comes last, so that repeated and passing lines do not push a failure out.
  return [...new Set(lines)].sort().slice(-FINGERPRINT_LINES).join('\n')
}

export function fingerprintFailures(
  failures: Array<Pick<CheckCommandResult, 'command' | 'status' | 'exitCode'> & { output: string }>,
  workspacePaths: string[] = []
): string {
  return sha256Text(
    JSON.stringify(
      failures.map((f) => [
        f.command,
        f.status,
        f.exitCode,
        // Redacted first, because a token may differ in every run.
        normalizeFailureOutput(redactAndBound(f.output, Infinity), workspacePaths)
      ])
    )
  )
}

// ── Phase trees and shell commands ─────────────────────────────────────

/** Both spellings of a directory, because tools print the resolved one. */
export function pathSpellings(dir: string): string[] {
  return [...new Set([dir, fs.realpathSync(dir)])]
}

/**
 * Lends a fresh copy of a tree, plus the pack for a guest repository whose only commit is
 * that same tree, so `git status` starts clean. Both are deleted afterwards.
 */
export async function withPhaseTree<T>(
  params: {
    git: HardenedGit
    treeSha: string
    label: string
    workRootDir?: string
    signal: AbortSignal
  },
  fn: (tree: { dir: string; base: GuestBase }) => Promise<T>
): Promise<T> {
  const { git, treeSha, signal } = params
  const owned = createOwnedDir({
    repoRoot: git.repoRoot,
    label: params.label,
    workRootDir: params.workRootDir
  })
  try {
    const dir = path.join(owned.dir, 'tree')
    fs.mkdirSync(dir, { mode: 0o700 })
    // Both must end before the cleanup below, even when one fails.
    const [base, checkout] = await Promise.allSettled([
      exportGuestBase({ git, baseTreeSha: treeSha, dir: path.join(owned.dir, 'base') }),
      checkoutTreeInto(git, treeSha, dir, signal)
    ])
    if (base.status === 'rejected') throw base.reason
    if (checkout.status === 'rejected') throw checkout.reason
    return await fn({ dir, base: base.value })
  } finally {
    owned.cleanup()
  }
}

export interface ShellRun {
  result: CheckCommandResult
  /** Complete output, neither redacted nor bounded. Never store it. */
  output: string
  /** Set when the command did not end by itself. The session must not be used again. */
  stopped: { cancelled: boolean; message: string } | null
}

/** Runs one command line inside the guest. Throws when the sandbox itself fails. */
export async function runShellCommand(params: {
  session: SandboxSession
  base: GuestBase
  command: string
  timeoutMs: number
  signal: AbortSignal
}): Promise<ShellRun> {
  const { session, command } = params
  const started = Date.now()
  const outcome = await runGuestCommand(
    session,
    {
      protocol: GUEST_PROTOCOL_VERSION,
      op: 'shell',
      workspace: session.workspacePath,
      repository: params.base.repositoryFor(session),
      proxyUrl: session.proxyUrl?.reveal() ?? null,
      command,
      timeoutMs: params.timeoutMs
    },
    { signal: params.signal }
  )
  if (outcome.status === 'failed') throw new Error(`The sandbox failed: ${outcome.message}`)
  const { output } = outcome
  const exited = outcome.status === 'exited'
  return {
    result: {
      command,
      status: exited
        ? outcome.exitCode === 0
          ? 'passed'
          : 'failed'
        : outcome.status === 'timed-out'
          ? 'timed-out'
          : 'resource-killed',
      exitCode: exited ? outcome.exitCode : null,
      durationMs: Date.now() - started,
      outputTail: redactAndBound(output)
    },
    output,
    stopped: exited
      ? null
      : { cancelled: outcome.status === 'cancelled', message: outcome.message }
  }
}

// ── Setup failures ─────────────────────────────────────────────────────

/**
 * Setup ran but did not succeed. `DependencyProvisioner` can only reject, so every caller
 * must catch this and return `failure`. Any other rejection is a sandbox or host problem.
 */
export class DependencySetupError extends Error {
  constructor(
    readonly failure: GateFailure,
    readonly result: CheckCommandResult,
    readonly session: { imageDigest: string | null; unsandboxed: boolean }
  ) {
    super(failure.message)
    this.name = 'DependencySetupError'
  }
}

/** Something about the installed files makes them unusable. */
class CacheContentError extends Error {}

// ── Files ──────────────────────────────────────────────────────────────

const lstat = (p: string): fs.Stats | undefined => fs.lstatSync(p, { throwIfNoEntry: false })

/**
 * Resolves `rel` below `root` without passing through a symbolic link. Null when a
 * parent is missing, unless `create` is set.
 */
function resolveInside(root: string, rel: string, create = false): string | null {
  const parts = rel.split('/')
  let dir = root
  for (const part of parts.slice(0, -1)) {
    dir = path.join(dir, part)
    const st = lstat(dir)
    if (!st) {
      if (!create) return null
      fs.mkdirSync(dir)
    } else if (!st.isDirectory()) {
      throw new CacheContentError(`Cache path '${rel}' passes through something that is not a directory`)
    }
  }
  return path.join(dir, parts.at(-1)!)
}

/**
 * True when a link stays inside the root it is copied with. `..` may only lead the target:
 * after another component it could climb out through a second link.
 */
function linkStaysInside(linkRel: string, target: string): boolean {
  if (target === '' || path.posix.isAbsolute(target)) return false
  const parts = target.split('/').filter((s) => s !== '' && s !== '.')
  const firstName = parts.findIndex((s) => s !== '..')
  const ups = firstName < 0 ? parts.length : firstName
  return !parts.slice(ups).includes('..') && ups <= linkRel.split('/').length - 1
}

/** Checks installed files, makes them readable for later copies and returns their size. */
async function inspectInstalled(abs: string, rel: string): Promise<number> {
  const st = fs.lstatSync(abs)
  if (st.isSymbolicLink()) {
    const target = fs.readlinkSync(abs)
    if (!linkStaysInside(rel, target)) {
      throw new CacheContentError(`'${rel}' is a symbolic link that leaves the tree: ${target}`)
    }
    return 0
  }
  if (st.isDirectory()) {
    fs.chmodSync(abs, (st.mode & 0o777) | 0o700)
    let size = 0
    for (const name of await fs.promises.readdir(abs)) {
      size += await inspectInstalled(path.join(abs, name), `${rel}/${name}`)
    }
    return size
  }
  if (!st.isFile()) throw new CacheContentError(`'${rel}' is not a regular file, directory or link`)
  // Also drops set-user-ID bits, which have no place in files kept on the host.
  const mode = (st.mode & 0o777) | 0o400
  if (mode !== (st.mode & 0o7777)) fs.chmodSync(abs, mode)
  return st.size
}

function hasCode(err: unknown, ...codes: string[]): boolean {
  return codes.includes((err as NodeJS.ErrnoException | null)?.code ?? '')
}

/** Copies without following links. Whatever the target already holds stays as it is. */
async function copyInto(from: string, to: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const st = await fs.promises.lstat(from)
  try {
    if (st.isSymbolicLink()) {
      await fs.promises.symlink(await fs.promises.readlink(from), to)
      return
    }
    if (!st.isDirectory()) {
      const { COPYFILE_EXCL, COPYFILE_FICLONE } = fs.constants
      await fs.promises.copyFile(from, to, COPYFILE_EXCL | COPYFILE_FICLONE)
      return
    }
    await fs.promises.mkdir(to)
  } catch (err) {
    if (!hasCode(err, 'EEXIST')) throw err
    if (!st.isDirectory() || !fs.lstatSync(to).isDirectory()) return
  }
  const entries = await fs.promises.readdir(from, { withFileTypes: true })
  const files = entries.filter((e) => !e.isDirectory())
  for (let i = 0; i < files.length; i += COPY_BATCH) {
    await Promise.all(
      files
        .slice(i, i + COPY_BATCH)
        .map((e) => copyInto(path.join(from, e.name), path.join(to, e.name), signal))
    )
  }
  for (const e of entries) {
    if (e.isDirectory()) await copyInto(path.join(from, e.name), path.join(to, e.name), signal)
  }
}

async function moveInto(from: string, to: string, signal: AbortSignal): Promise<void> {
  try {
    fs.renameSync(from, to)
  } catch (err) {
    if (!hasCode(err, 'EXDEV')) throw err
    await copyInto(from, to, signal)
  }
}

// ── Cache entries ──────────────────────────────────────────────────────

/*
 * <root>/entries/<repoId>/<shared | private-…>/<key>/{meta.json, files/<cachePath>}
 * <root>/staging/<repoId>/…   owned directories that become entries through one rename
 */

const CacheMetaSchema = z.object({
  version: z.literal(CACHE_FORMAT),
  /** Tells two entries apart that were published under the same key. */
  id: z.string().min(1),
  sizeBytes: z.number().nonnegative(),
  /** Cache paths the setup command really created. */
  paths: z.array(SafeRelativePathSchema)
})
type CacheMeta = z.infer<typeof CacheMetaSchema>

const metaPath = (entryDir: string): string => path.join(entryDir, 'meta.json')

function readMeta(entryDir: string): CacheMeta | null {
  try {
    return CacheMetaSchema.parse(JSON.parse(fs.readFileSync(metaPath(entryDir), 'utf-8')))
  } catch {
    return null
  }
}

export function defaultCacheRootDir(): string {
  return path.join(getSmartFlowsHomeDir(), 'cache', 'dependencies')
}

/** Takes the entry away in one step, so nobody can start reading a half-deleted one. */
function removeEntry(entryDir: string): void {
  const trash = path.join(path.dirname(entryDir), `${EVICTED_PREFIX}${randomUUID()}`)
  try {
    fs.renameSync(entryDir, trash)
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return
    throw err
  }
  removeTree(trash)
}

/** False when there is no usable entry, or it was evicted while being copied. */
async function copyEntry(entryDir: string, dir: string, signal: AbortSignal): Promise<boolean> {
  const meta = readMeta(entryDir)
  if (!meta) {
    removeEntry(entryDir)
    return false
  }
  const created: string[] = []
  let merged = false
  let error: unknown = null
  try {
    const now = new Date()
    fs.utimesSync(metaPath(entryDir), now, now)
    for (const rel of meta.paths) {
      const target = resolveInside(dir, rel, true)!
      if (lstat(target)) merged = true
      else created.push(target)
      await copyInto(path.join(entryDir, 'files', rel), target, signal)
    }
  } catch (err) {
    error = err
  }
  if (readMeta(entryDir)?.id === meta.id) {
    if (error) throw error
    return true
  }
  signal.throwIfAborted()
  // Files merged into tracked directories cannot be told apart from the tree's own.
  if (merged) throw error ?? new Error('The dependency cache was evicted while it was copied')
  for (const target of created) removeTree(target)
  return false
}

export interface DependencyCacheEntry {
  path: string
  repoId: string
  scope: 'shared' | 'private'
  key: string
  sizeBytes: number
  lastUsedAt: Date
}

function childDirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name)
      .sort()
  } catch (err) {
    if (hasCode(err, 'ENOENT')) return []
    throw err
  }
}

function measure(p: string): number {
  const st = lstat(p)
  if (!st?.isDirectory()) return st?.size ?? 0
  return fs.readdirSync(p).reduce((sum, name) => sum + measure(path.join(p, name)), 0)
}

function* scopeDirs(cacheRootDir: string): Generator<{ repoId: string; name: string; dir: string }> {
  const root = path.join(cacheRootDir, 'entries')
  for (const repoId of childDirs(root)) {
    for (const name of childDirs(path.join(root, repoId))) {
      yield { repoId, name, dir: path.join(root, repoId, name) }
    }
  }
}

/** Every cache of every repository, for size reports. */
export function listDependencyCaches(cacheRootDir = defaultCacheRootDir()): DependencyCacheEntry[] {
  const entries: DependencyCacheEntry[] = []
  for (const { repoId, name, dir } of scopeDirs(cacheRootDir)) {
    for (const key of childDirs(dir)) {
      if (key.startsWith('.')) continue
      const entryDir = path.join(dir, key)
      const st = lstat(metaPath(entryDir)) ?? lstat(entryDir)
      if (!st) continue
      entries.push({
        path: entryDir,
        repoId,
        scope: name === 'shared' ? 'shared' : 'private',
        key,
        sizeBytes: readMeta(entryDir)?.sizeBytes ?? measure(entryDir),
        lastUsedAt: st.mtime
      })
    }
  }
  return entries
}

/**
 * Removes caches unused for `maxAgeMs` (default 14 days), then the least recently used ones
 * until `maxTotalBytes` holds, and what dead processes left behind. Safe during a run: a
 * reader that loses its entry notices and installs again.
 */
export function evictDependencyCaches(
  opts: { cacheRootDir?: string; maxAgeMs?: number; maxTotalBytes?: number } = {}
): { removed: DependencyCacheEntry[]; freedBytes: number } {
  const cacheRootDir = opts.cacheRootDir ?? defaultCacheRootDir()
  const maxTotalBytes = opts.maxTotalBytes ?? Infinity
  const oldest = Date.now() - (opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS)

  const entries = listDependencyCaches(cacheRootDir).sort(
    (a, b) => a.lastUsedAt.getTime() - b.lastUsedAt.getTime()
  )
  let total = entries.reduce((sum, e) => sum + e.sizeBytes, 0)
  const removed: DependencyCacheEntry[] = []
  for (const entry of entries) {
    if (entry.lastUsedAt.getTime() > oldest && total <= maxTotalBytes) continue
    removeEntry(entry.path)
    total -= entry.sizeBytes
    removed.push(entry)
  }

  for (const { dir } of scopeDirs(cacheRootDir)) {
    for (const name of childDirs(dir)) {
      if (name.startsWith(EVICTED_PREFIX)) removeTree(path.join(dir, name))
    }
  }
  const staging = path.join(cacheRootDir, 'staging')
  for (const repoId of childDirs(staging)) {
    const repoDir = path.join(staging, repoId)
    for (const name of fs.readdirSync(repoDir)) {
      const id = /^\.owner-([A-Za-z0-9_-]+)\.json$/.exec(name)?.[1]
      if (!id) continue
      const ownerPath = path.join(repoDir, name)
      try {
        const owner = JSON.parse(fs.readFileSync(ownerPath, 'utf-8')) as SnapshotOwnerFile
        if (isProcessOwnerAlive(owner.pid, owner.processStartTime)) continue
      } catch {
        // Unreadable may mean that its owner is just writing it.
        continue
      }
      removeTree(path.join(repoDir, id))
      fs.rmSync(ownerPath, { force: true })
    }
  }
  return { removed, freedBytes: removed.reduce((sum, e) => sum + e.sizeBytes, 0) }
}

// ── Setup ──────────────────────────────────────────────────────────────

export interface CreateDependencySetupOptions {
  git: HardenedGit
  config: Pick<ImplementationConfig, 'worktreeSetupCmd' | 'setup' | 'sandbox'>
  /** The selected backend and what its probe reported. Installed files depend on all three. */
  environment: { driverId: SandboxDriverId; imageDigest: string | null; architecture: string }
  openSession: PhaseSessionOpener
  /** Trees without unlanded builder changes: the run base and the current integration tip. */
  trustedTreeShas: () => string[] | Promise<string[]>
  /** Owner of the private cache. */
  scope: { slug: string; scopeId: string }
  cacheRootDir?: string
  workRootDir?: string
}

export interface DependencySetup {
  /**
   * Installs once per key, then gives `dir` its own copy of the cache paths. Files the tree
   * itself holds win. Opens and closes its own session, so call it before opening yours:
   * with one sandbox slot, holding a session here would wait forever.
   */
  provision: DependencyProvisioner
  /**
   * Runs `lockfileCmd` when the key files differ from every trusted tree. On `treeChanged`,
   * audit and checkpoint the returned tree before calling `provision` with it.
   */
  refreshLockfile(input: {
    treeSha: string
    signal: AbortSignal
  }): Promise<GateOutcome<{ treeSha: string; treeChanged: boolean }>>
  /** Call when the subtask has landed. Otherwise eviction removes the cache later. */
  discardPrivateCache(): void
}

/** Setups running in this process, so parallel subtasks with the same key install once. */
const populating = new Map<string, Promise<'done' | 'aborted'>>()

function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    if (signal.aborted) onAbort()
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export function createDependencySetup(opts: CreateDependencySetupOptions): DependencySetup {
  const { git, config, workRootDir } = opts
  const { worktreeSetupCmd } = config
  const { lockfileCmd, cacheKeyFiles } = config.setup
  const cacheRootDir = opts.cacheRootDir ?? defaultCacheRootDir()
  const repoEntries = path.join(cacheRootDir, 'entries', computeRepoId(git.repoRoot))
  const privateDir = path.join(
    repoEntries,
    `private-${sha256Text(JSON.stringify([opts.scope.slug, opts.scope.scopeId])).slice(0, 16)}`
  )
  const cachePaths = config.setup.cachePaths.map((p) =>
    SafeRelativePathSchema.parse(p.replace(/^(?:\.\/)+/, '').replace(/\/+$/, ''))
  )
  const timeoutMs = Math.ceil(config.setup.timeoutMinutes * 60_000)

  // ── Key files ────────────────────────────────────────────────────────

  const isKeyFile = (p: string): boolean =>
    cacheKeyFiles.some((pattern) => p === pattern || matchPathGlob(pattern, p))
  const keyFilesByTree = new Map<string, string>()

  /** Identity of the key files. Read from git, because a builder controls directories. */
  const keyFilesOf = async (treeSha: string): Promise<string> => {
    let known = keyFilesByTree.get(treeSha)
    if (known === undefined) {
      const entries = [...(await git.listTree(treeSha))].filter(([p]) => isKeyFile(p))
      known = JSON.stringify(entries.map(([p, e]) => [p, e.mode, e.sha]))
      keyFilesByTree.set(treeSha, known)
    }
    return known
  }

  const findTrustedTree = async (keyFiles: string): Promise<string | null> => {
    for (const trusted of await opts.trustedTreeShas()) {
      if ((await keyFilesOf(trusted)) === keyFiles) return trusted
    }
    return null
  }

  // ── Running ──────────────────────────────────────────────────────────

  /** `collect` runs once the guest is gone, so nothing can change the files any more. */
  const runSetup = async <T>(
    params: { command: string; treeSha: string; canRepair: boolean; signal: AbortSignal },
    collect: (dir: string) => Promise<T>
  ): Promise<T> => {
    const { command, treeSha, canRepair, signal } = params
    const hosts = config.sandbox.setupAllowedHosts
    return withPhaseTree({ git, treeSha, label: 'setup', workRootDir, signal }, async (tree) => {
      const session = await opts.openSession(
        {
          phase: 'setup',
          treePath: tree.dir,
          treeAccess: 'read-write',
          readOnlyMounts: [tree.base.mount],
          network: hosts.length > 0 ? { kind: 'allowlist', hosts } : { kind: 'none' },
          timeoutMs: timeoutMs + SESSION_GRACE_MS
        },
        signal
      )
      let run: ShellRun
      try {
        run = await runShellCommand({ session, base: tree.base, command, timeoutMs, signal })
      } catch (err) {
        await session.close().catch(() => {})
        throw err
      }
      await session.close()
      signal.throwIfAborted()

      const fail = (
        reason: GateFailure['reason'],
        what: string,
        result: CheckCommandResult,
        output: string
      ): never => {
        const repairable = reason === 'checks-failed' && canRepair
        const { exitCode, outputTail } = result
        throw new DependencySetupError(
          {
            ok: false,
            reason,
            message: `Setup command \`${command}\` ${what}`,
            evidencePaths: [],
            repairable,
            ...(repairable
              ? { repairMessage: formatCommandFailure({ command, exitCode, output: outputTail }) }
              : {}),
            fingerprint: fingerprintFailures(
              [{ ...result, output }],
              [session.workspacePath, ...pathSpellings(tree.dir)]
            )
          },
          result,
          { imageDigest: session.imageDigest, unsandboxed: session.unsandboxed }
        )
      }
      const { result, output, stopped } = run
      if (stopped) return fail('resource-limit', `was stopped: ${stopped.message}`, result, output)
      if (result.status !== 'passed') {
        return fail('checks-failed', `failed (exit code ${result.exitCode})`, result, output)
      }
      try {
        return await collect(tree.dir)
      } catch (err) {
        if (!(err instanceof CacheContentError)) throw err
        const { message } = err
        const unusable: CheckCommandResult = { ...result, status: 'failed', outputTail: message }
        return fail('checks-failed', `left unusable files. ${message}`, unusable, message)
      }
    })
  }

  // ── Cache ────────────────────────────────────────────────────────────

  const publish = async (treeDir: string, entryDir: string, signal: AbortSignal): Promise<void> => {
    const staging = createOwnedDir({
      repoRoot: git.repoRoot,
      label: 'entry',
      workRootDir: path.join(cacheRootDir, 'staging')
    })
    try {
      const meta: CacheMeta = { version: CACHE_FORMAT, id: randomUUID(), sizeBytes: 0, paths: [] }
      const files = path.join(staging.dir, 'files')
      fs.mkdirSync(files)
      for (const rel of cachePaths) {
        const from = resolveInside(treeDir, rel)
        if (!from || !lstat(from)) continue
        meta.sizeBytes += await inspectInstalled(from, rel)
        await moveInto(from, resolveInside(files, rel, true)!, signal)
        meta.paths.push(rel)
      }
      fs.writeFileSync(metaPath(staging.dir), JSON.stringify(meta))
      fs.mkdirSync(path.dirname(entryDir), { recursive: true, mode: 0o700 })
      try {
        fs.renameSync(staging.dir, entryDir)
      } catch (err) {
        // Another process published the same key first. Its entry is just as good.
        if (!hasCode(err, 'EEXIST', 'ENOTEMPTY')) throw err
      }
    } finally {
      staging.cleanup()
    }
  }

  const populate = async (
    entryDir: string,
    setup: Parameters<typeof runSetup>[0]
  ): Promise<void> => {
    const { signal } = setup
    for (;;) {
      const running = populating.get(entryDir)
      if (!running) break
      if ((await abortable(running, signal)) === 'done') return
    }
    const work = runSetup(setup, (dir) => publish(dir, entryDir, signal))
    const shared = work.then(
      () => {
        populating.delete(entryDir)
        return 'done' as const
      },
      (err: unknown) => {
        populating.delete(entryDir)
        // Whoever waits still wants the result, so one of them starts over.
        if (signal.aborted) return 'aborted' as const
        throw err
      }
    )
    shared.catch(() => {})
    populating.set(entryDir, shared)
    await work
  }

  const provision: DependencyProvisioner = async ({ dir, treeSha, signal }) => {
    signal.throwIfAborted()
    if (!worktreeSetupCmd || cachePaths.length === 0) return
    const keyFiles = await keyFilesOf(treeSha)
    const trusted = await findTrustedTree(keyFiles)
    const { driverId, imageDigest, architecture } = opts.environment
    const key = sha256Text(
      JSON.stringify([
        CACHE_FORMAT,
        worktreeSetupCmd,
        cacheKeyFiles,
        keyFiles,
        cachePaths,
        driverId,
        imageDigest,
        architecture
      ])
    )
    const entryDir = path.join(trusted ? path.join(repoEntries, 'shared') : privateDir, key)
    for (let attempt = 0; attempt < MAX_COPY_ATTEMPTS; attempt++) {
      if (await copyEntry(entryDir, dir, signal)) return
      await populate(entryDir, {
        command: worktreeSetupCmd,
        // Never the built tree for a shared entry: install scripts can run any file in it,
        // not only the key files that were compared.
        treeSha: trusted ?? treeSha,
        canRepair: !trusted,
        signal
      })
    }
    if (await copyEntry(entryDir, dir, signal)) return
    throw new Error('The dependency cache was evicted repeatedly while it was needed')
  }

  // ── Lockfile ─────────────────────────────────────────────────────────

  /** Key files as the command left them, so the refreshed tree does not run it again. */
  const refreshed = new Set<string>()

  const refreshLockfile: DependencySetup['refreshLockfile'] = async ({ treeSha, signal }) => {
    const unchanged = { ok: true as const, treeSha, treeChanged: false }
    if (!lockfileCmd) return unchanged
    const keyFiles = await keyFilesOf(treeSha)
    if (refreshed.has(keyFiles) || (await findTrustedTree(keyFiles))) return unchanged
    try {
      const newTreeSha = await runSetup(
        { command: lockfileCmd, treeSha, canRepair: true, signal },
        async (dir) => {
          const captured = await git.listTree(
            await captureTree({ git, dir, baseTreeSha: treeSha, signal })
          )
          return git.editTree(treeSha, (current) => {
            const edits: Array<[string, TreeEntry | null]> = []
            for (const p of new Set([...current.keys(), ...captured.keys()])) {
              if (!isKeyFile(p)) continue
              const was = current.get(p)
              const now = captured.get(p)
              if (now?.sha === was?.sha && now?.mode === was?.mode) continue
              // A lockfile that became a link or a repository is not a lockfile.
              if (!now || now.mode.startsWith('100')) edits.push([p, now ?? null])
            }
            return edits
          })
        }
      )
      refreshed.add(await keyFilesOf(newTreeSha))
      return { ok: true, treeSha: newTreeSha, treeChanged: newTreeSha !== treeSha }
    } catch (err) {
      if (err instanceof DependencySetupError) return err.failure
      throw err
    }
  }

  return { provision, refreshLockfile, discardPrivateCache: () => removeTree(privateDir) }
}
