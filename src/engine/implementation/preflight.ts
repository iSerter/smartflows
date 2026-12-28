import fs from 'node:fs'
import path from 'node:path'
import type { CliProviderId, DetectionResult } from '@iserter/cli-agents'
import type { SandboxRegistry } from '../../sandbox/registry'
import type { SandboxSelection } from '../../sandbox/select'
import {
  TaskGraphArtifactSchema,
  type TaskGraphArtifact,
  type SubtaskNode
} from '../../schemas/artifacts'
import type { EffectiveSmartFlowsConfig, SandboxBackend } from '../../schemas/config'
import { loadManifest } from '../locks'
import {
  AgentUnavailableError,
  resolveCallableAgentId,
  selectPassReviewers
} from '../pairing'
import { readJsonFile, sha256FileIfExists } from '../utils'
import { runBaselineChecks } from './checks'
import type { CheckRunner, GateFailure, GateOutcome, RunContext } from './contracts'
import { matchPathGlob } from './diffAudit'
import { checkGitVersion, splitNul, type GitVersionCheck, type HardenedGit } from './gitPlumbing'
import { computeGateConfigHash } from './hashing'
import { recordRelPath, type ImplementationRecords } from './records'
import { sameEnvironment } from './state'

/** The request makes no sense right now. Nothing was changed, and no run was recorded. */
export class ImplementRefusedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ImplementRefusedError'
  }
}

type Detections = Partial<Record<CliProviderId, DetectionResult>>

export interface ApprovedGraph {
  graph: TaskGraphArtifact
  graphSha256: string
  masterSha256: string
  configHash: string
}

/** The approved, current task graph. Throws `ImplementRefusedError` with the way forward. */
export function requireApprovedGraph(
  taskDir: string,
  config: EffectiveSmartFlowsConfig
): ApprovedGraph {
  if (!config.implementation.enabled) {
    throw new ImplementRefusedError(
      'Implementation is disabled. Set `implementation.enabled` to true in smartflows.json.'
    )
  }
  const { slug, approval, masterPlan, taskGraph, resolution } = loadManifest(taskDir)
  if (resolution) throw new ImplementRefusedError(`Task '${slug}' is closed. Reopen it first.`)
  const masterSha256 = masterPlan && sha256FileIfExists(path.join(taskDir, masterPlan.path))
  if (!masterSha256) throw new ImplementRefusedError(`Task '${slug}' has no master plan yet.`)
  if (approval?.status === 'APPROVED_AUTO') {
    throw new ImplementRefusedError(
      `The plan of '${slug}' was approved by the machine only. A human has to approve it: smartflows approve ${slug}`
    )
  }
  if (approval?.status !== 'APPROVED' || approval.approvedSha256 !== masterSha256) {
    throw new ImplementRefusedError(
      `The current master plan of '${slug}' is not approved. Review it, then run: smartflows approve ${slug}`
    )
  }
  const graphPath = taskGraph && path.join(taskDir, taskGraph.path)
  const graphSha256 = graphPath && sha256FileIfExists(graphPath)
  if (
    !graphSha256 ||
    graphSha256 !== taskGraph?.sha256 ||
    taskGraph.approvedMasterSha256 !== masterSha256
  ) {
    throw new ImplementRefusedError(
      `Task '${slug}' has no task graph for the approved plan. Run: smartflows split ${slug}`
    )
  }
  return {
    graph: readJsonFile(graphPath!, TaskGraphArtifactSchema),
    graphSha256,
    masterSha256,
    configHash: computeGateConfigHash(config.implementation)
  }
}

export interface PreflightInput {
  git: HardenedGit
  config: EffectiveSmartFlowsConfig
  graph: TaskGraphArtifact
  /** Work of this run. Only these need a builder and reviewers. */
  subtasks: SubtaskNode[]
  sandbox: Pick<SandboxRegistry, 'select'>
  /** The explicit `--sandbox` flag. */
  sandboxOverride?: SandboxBackend
  builderOverride?: string
  /** `detectAll` of the sandboxed registries. */
  detect: { build: () => Promise<Detections>; review: () => Promise<Detections> }
  /** Commit whose files the builders will see. */
  tipSha: string
  gitVersionProbe?: () => Promise<GitVersionCheck>
}

const failure = (reason: GateFailure['reason'], message: string): GateFailure => ({
  ok: false,
  reason,
  message,
  evidencePaths: [],
  repairable: false
})

/** Checks everything a run needs, so that it does not fail after the first paid build. */
export async function runPreflight(
  input: PreflightInput
): Promise<GateOutcome<{ selection: Extract<SandboxSelection, { ok: true }>; warnings: string[] }>> {
  const version = await (input.gitVersionProbe ?? checkGitVersion)()
  if (!version.ok) {
    throw new ImplementRefusedError(
      `Implementation needs git ${version.minimum} or later. ${version.version ? `Git ${version.version} is installed.` : 'The git version could not be read.'}`
    )
  }
  const { config, subtasks } = input
  const selection = await input.sandbox.select({
    config: config.implementation.sandbox,
    override: input.sandboxOverride
  })
  if (!selection.ok) {
    return failure('sandbox-unavailable', `${selection.detail} ${selection.remediation}`)
  }
  if (subtasks.length > 0) {
    const [build, review] = await Promise.all([input.detect.build(), input.detect.review()])
    const { builder } = config.implementation
    const builderAgentIds = subtasks.map(
      (t) =>
        input.builderOverride ??
        builder.perSubtask[t.id] ??
        builder.perWave[String(t.wave)] ??
        builder.agent
    )
    const missing = findMissingAgent(config, builderAgentIds, build, review)
    if (missing) return failure('agent-unavailable', missing)
  }
  return {
    ok: true,
    selection,
    warnings: await collectRepositoryWarnings(input)
  }
}

/** Why the wanted builders or a reviewer for their work cannot run, or null. */
export function findMissingAgent(
  config: EffectiveSmartFlowsConfig,
  builderAgentIds: string[],
  build: Detections,
  review: Detections
): string | null {
  const { codeReviewPasses } = config.implementation
  try {
    const builders = new Set(
      builderAgentIds.map(
        (requestedAgentId) =>
          resolveCallableAgentId({ requestedAgentId, config, detections: build }).agentId
      )
    )
    for (const authorAgentId of builders) {
      for (const pass of codeReviewPasses) {
        selectPassReviewers({
          pass,
          authorAgentId,
          authorFamily: config.agents[authorAgentId]!.family,
          config,
          detections: review,
          context: { subject: 'code', authorRole: 'builder' }
        })
      }
    }
    return null
  } catch (err) {
    if (err instanceof AgentUnavailableError) return err.message
    throw err
  }
}

async function collectRepositoryWarnings(input: PreflightInput): Promise<string[]> {
  const { git, subtasks } = input
  const warnings: string[] = []
  const files = await git.listTree(await git.treeOf(input.tipSha))
  if ([...files.values()].some((e) => e.type === 'commit')) {
    warnings.push('This repository has submodules. Builders will see them as empty directories.')
  }
  for (const [file, entry] of files) {
    if (path.posix.basename(file) !== '.gitattributes' || entry.type !== 'blob') continue
    if (/\bfilter=lfs\b/.test((await git.readBlob(entry.sha)).toString('utf-8'))) {
      warnings.push('This repository uses Git LFS. Builders will see pointer files instead of the content.')
      break
    }
  }

  const dirty = await findUncommittedOwnedPaths(git, subtasks)
  if (dirty.length > 0) {
    const more = dirty.length > 5 ? ` and ${dirty.length - 5} more` : ''
    warnings.push(
      `Uncommitted changes are not part of the build, but this subtask owns these paths: ${dirty.slice(0, 5).join(', ')}${more}`
    )
  }
  return warnings
}

/** Changes in the checkout that no builder will see, although one of `subtasks` owns the file. */
export async function findUncommittedOwnedPaths(
  git: HardenedGit,
  subtasks: Array<Pick<SubtaskNode, 'ownedPaths'>>
): Promise<string[]> {
  // A linked worktree has its own index and HEAD.
  const dotGit = path.join(git.repoRoot, '.git')
  const gitDir = fs.statSync(dotGit).isDirectory()
    ? dotGit
    : path.resolve(git.repoRoot, /^gitdir: (.+)$/m.exec(fs.readFileSync(dotGit, 'utf-8'))![1]!)
  const status = await git.run(
    ['--no-optional-locks', 'status', '--porcelain=v1', '-z', '--no-renames', '--untracked-files=all'],
    { workTree: git.repoRoot, gitDir, indexFile: path.join(gitDir, 'index') }
  )
  const owned = subtasks.flatMap((t) => t.ownedPaths)
  return splitNul(status.stdout)
    .map((line) => line.slice(3))
    .filter((p) => owned.some((pattern) => matchesQuietly(pattern, p)))
}

function matchesQuietly(pattern: string, file: string): boolean {
  try {
    return matchPathGlob(pattern, file)
  } catch {
    return false
  }
}

// ── Baseline ───────────────────────────────────────────────────────────

/**
 * Runs the configured checks once on the tree the first builders start from. A failure
 * there is nobody's fault but the repository's, so only a human can wave it through.
 */
export async function checkBaseline(params: {
  ctx: RunContext
  config: EffectiveSmartFlowsConfig
  records: Pick<ImplementationRecords, 'check' | 'decision'>
  checks: CheckRunner
  treeSha: string
  codeTreeSha: string
}): Promise<GateOutcome> {
  const { ctx, records, codeTreeSha } = params
  const commands = params.config.implementation.checks
  if (commands.length === 0) return { ok: true }
  const acknowledged = records.check.some(
    (c) =>
      c.codeTreeSha === codeTreeSha && sameEnvironment(c, ctx) && isAcknowledgedBaseline(records, c)
  )
  if (acknowledged) return { ok: true }
  // The task graph has no influence on these commands, so an amended one changes nothing.
  const known = records.check.findLast(
    (c) =>
      c.scopeId === 'baseline' &&
      c.codeTreeSha === codeTreeSha &&
      c.configHash === ctx.configHash &&
      sameEnvironment(c, ctx)
  )
  if (known?.passed) return { ok: true }
  const outcome = await runBaselineChecks(params.checks, {
    ctx,
    treeSha: params.treeSha,
    codeTreeSha,
    commands,
    signal: ctx.signal
  })
  if (outcome.ok || outcome.reason !== 'baseline-red') return outcome
  return {
    ...outcome,
    message: `${outcome.message} Commit a fix to branch '${ctx.branch}', or acknowledge the failure to continue anyway.`
  }
}

/** The human saw this very check. Failures of another environment were not part of it. */
function isAcknowledgedBaseline(
  records: Pick<ImplementationRecords, 'decision'>,
  check: ImplementationRecords['check'][number]
): boolean {
  const checkPath = recordRelPath('check', check)
  return records.decision.some((d) => d.kind === 'ack-baseline' && d.checkPath === checkPath)
}

/** Evidence for `ack-baseline`: the newest failed baseline check, or null. */
export function findRedBaseline(
  records: Pick<ImplementationRecords, 'check' | 'decision'>
): { codeTreeSha: string; checkPath: string } | null {
  const last = records.check.findLast((c) => c.scopeId === 'baseline')
  if (!last || last.passed) return null
  const acknowledged = records.check.some(
    (c) =>
      c.codeTreeSha === last.codeTreeSha &&
      sameEnvironment(c, last) &&
      isAcknowledgedBaseline(records, c)
  )
  if (acknowledged) return null
  return { codeTreeSha: last.codeTreeSha, checkPath: recordRelPath('check', last) }
}
