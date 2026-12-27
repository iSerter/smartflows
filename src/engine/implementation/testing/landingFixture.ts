import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, vi } from 'vitest'
import type { TaskGraphArtifact, SubtaskNode } from '../../../schemas/artifacts'
import { computeRepoId, sha256Text, writeJsonAtomic } from '../../utils'
import type { LandingGates, LandingRequest, RunContext, WorkItem } from '../contracts'
import { HardenedGit } from '../gitPlumbing'
import { computeSubtaskSpecSha256 } from '../hashing'
import { ensureIntegrationBranch, resolveIntegrationTarget } from '../integrationBranch'
import { createLander, type LandingStep } from '../landing'
import { loadImplementationRecords, writeImplementationRecord } from '../records'

export const SLUG = 'demo'
export const BRANCH = 'smartflows/demo'

export let tmp: string
export let repo: string
export let taskDir: string

export function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function put(file: string, content: string, root = repo): void {
  const abs = path.join(root, file)
  fs.mkdirSync(path.dirname(abs), { recursive: true })
  fs.writeFileSync(abs, content)
}

export function installLandingFixture(): void {
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-land-')))
    repo = path.join(tmp, 'repo')
    taskDir = path.join(repo, 'tasks', SLUG)
    fs.mkdirSync(repo)
    vi.stubEnv('HOME', path.join(tmp, 'home'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    sh(['init', '-q', '-b', 'main'])
    sh(['config', 'user.name', 'Test'])
    sh(['config', 'user.email', 'test@localhost'])
    put('src/a.ts', 'a\n')
    put('package.json', '{\n  "a": 1,\n  "b": 1,\n  "c": 1,\n  "d": 1,\n  "e": 1\n}\n')
    sh(['add', '-A'])
    sh(['commit', '-qm', 'base'])
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
}

const subtask = (id: string): SubtaskNode => ({
  id,
  slug: id.toLowerCase(),
  title: `Subtask ${id}`,
  wave: 0,
  isSharedContractWave0: false,
  dependsOn: [],
  ownedPaths: ['src/**'],
  verifyCommands: ['true'],
  specMarkdown: `# ${id}`
})

export const GRAPH: TaskGraphArtifact = {
  version: 1,
  generatedAt: 'now',
  decomposerAgentId: 'a',
  approvedMasterSha256: 'x',
  autoSerializedOverlaps: [],
  subtasks: [subtask('T01'), subtask('T02')]
}

/** Writes an approved, split task as the planning engine leaves it. */
export function writeApprovedTask(): Pick<RunContext, 'graphSha256' | 'masterSha256'> {
  const now = new Date().toISOString()
  put('02-master-plan.md', '# Plan\n', taskDir)
  const masterSha256 = sha256Text('# Plan\n')
  const graphPath = 'data/03-task-graph.json'
  const graphSha256 = writeJsonAtomic(path.join(taskDir, graphPath), GRAPH)
  writeJsonAtomic(path.join(taskDir, 'data/manifest.json'), {
    version: 1,
    slug: SLUG,
    createdAt: now,
    updatedAt: now,
    preset: 'full-factory',
    brief: { path: '00-brief.md', sha256: 'b' },
    masterPlan: {
      path: '02-master-plan.md',
      sha256: masterSha256,
      briefSha256: 'b',
      revision: 1,
      updatedAt: now,
      lastAuthor: 'agent',
      findingsLedgerPath: 'l',
      decisionsPath: 'd'
    },
    approval: { status: 'APPROVED', approvedBy: 'h', approvedAt: now, approvedSha256: masterSha256 },
    taskGraph: {
      path: graphPath,
      sha256: graphSha256,
      approvedMasterSha256: masterSha256,
      renderedSubtaskPaths: []
    }
  })
  return { graphSha256, masterSha256 }
}

/** A run whose branch exists, ready to land subtasks built from its tip. */
export async function startRun(worktreeDir: string | null = null) {
  const git = await HardenedGit.open(repo)
  const hashes = writeApprovedTask()
  const worktree = worktreeDir ? { branch: BRANCH, worktreeDir } : null
  const resolve = () =>
    resolveIntegrationTarget({
      git,
      slug: SLUG,
      branchPrefix: 'smartflows/',
      records: loadImplementationRecords(taskDir),
      worktree
    })
  const resolved = await resolve()
  if (!resolved.ok) throw new Error(resolved.message)
  const { target } = resolved
  const { record: run } = await writeImplementationRecord(taskDir, 'run', {
    mode: target.mode,
    baseSha: target.baseSha,
    startTipSha: target.baseSha,
    branch: BRANCH,
    backend: 'fake',
    imageDigest: null,
    ...hashes,
    configHash: 'c'.repeat(64),
    selection: {}
  })
  const ensured = await ensureIntegrationBranch(git, target)
  if (!ensured.ok) throw new Error(ensured.message)

  const ctx: RunContext = {
    slug: SLUG,
    runId: run.id,
    graph: GRAPH,
    ...hashes,
    configHash: 'c'.repeat(64),
    baseSha: target.baseSha,
    branch: BRANCH,
    unsandboxed: false,
    signal: new AbortController().signal
  }
  const tip = () => sh(['rev-parse', `refs/heads/${BRANCH}`])

  let builds = 0
  /** Records a build that changes `files` on top of `from`. */
  const build = async (id: string, files: Record<string, string>, from = tip()) => {
    const node = GRAPH.subtasks.find((t) => t.id === id)!
    const baseTreeSha = await git.treeOf(from)
    const edits = Object.entries(files).map(([file, content]) => {
      const sha = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: content })
      return [file, { mode: '100644', type: 'blob', sha: sha.toString().trim() }] as const
    })
    const treeSha = await git.editTree(baseTreeSha, () => edits as never)
    const codeTreeSha = await git.computeCodeTreeSha(treeSha, 'tasks')
    const checkpointRef = `refs/smartflows/${SLUG}/${id}/build-${String(++builds).padStart(2, '0')}`
    await git.createCheckpoint({ ref: checkpointRef, treeSha, baseCommitSha: from })
    const { record } = await writeImplementationRecord(taskDir, 'build', {
      scopeId: id,
      runId: run.id,
      cause: 'initial',
      status: 'completed',
      requestedAgentId: 'claude',
      agentId: 'claude',
      family: 'anthropic',
      configuredModel: 'm',
      baseCommitSha: from,
      baseTreeSha,
      startTreeSha: baseTreeSha,
      treeSha,
      codeTreeSha,
      checkpointRef,
      subtaskSpecSha256: computeSubtaskSpecSha256(node),
      audit: null,
      report: null
    })
    const item = {
      kind: 'subtask',
      scopeId: id,
      node,
      subtaskSpecSha256: computeSubtaskSpecSha256(node)
    } as unknown as WorkItem
    return (gates: LandingGates, message = `feat: ${id}`): LandingRequest => ({
      ctx,
      item,
      build: record,
      message,
      gates,
      candidate: {
        scopeId: id,
        buildId: record.id,
        checkpointRef,
        baseCommitSha: from,
        baseTreeSha,
        treeSha,
        codeTreeSha
      }
    })
  }
  const landerOptions = { git, taskDir, tasksDir: 'tasks', target, keyFiles: ['**/package.json'] }
  const lander = (onStep?: (s: LandingStep) => void) => createLander({ ...landerOptions, onStep })
  return { git, target, ctx, tip, build, lander, landerOptions, resolve }
}

/** Gates that approve everything and count their calls. */
export function passingGates() {
  const recheck = vi.fn<LandingGates['recheck']>(async ({ treeSha }) => ({ ok: true, treeSha }))
  const rereview = vi.fn<LandingGates['rereview']>(async () => ({ ok: true }))
  return { recheck, rereview }
}

/** Creates the Phase 2 style worktree of a GitHub task. */
export function addTaskWorktree(): string {
  const dir = path.join(tmp, 'home', '.smartflows', 'worktrees', computeRepoId(repo), SLUG)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  sh(['worktree', 'add', '-q', '-b', BRANCH, dir])
  return dir
}
