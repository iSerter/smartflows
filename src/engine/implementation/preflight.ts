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
import { coveredWaves, shouldReviewWave } from '../../schemas/waves'
import { loadManifest } from '../locks'
import {
  AgentUnavailableError,
  resolveCallableAgentId,
  selectPassReviewers
} from '../pairing'
import { readJsonFile, sha256FileIfExists } from '../utils'
import { findAgentSettingsPaths } from './agentSettingsPaths'
import { combineCheckCommands, runBaselineChecks } from './checks'
import type {
  CheckRunner,
  GateFailure,
  GateOutcome,
  ImplementationState,
  RunContext
} from './contracts'
import { matchPathGlob } from './diffAudit'
import { checkGitVersion, splitNul, type GitVersionCheck, type HardenedGit } from './gitPlumbing'
import { computeFinalGateConfigHash, computeGateConfigHash } from './hashing'
import { recordRelPath, type ImplementationRecords } from './records'
import { assignReviewers, authorRules, collectLandedAuthors } from './reviewerAssignment'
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
  /** Work of this run. Only these need a builder and code reviewers. */
  subtasks: SubtaskNode[]
  /** A clean-up of the last wave: its builder writes, and every integration pass runs. */
  cleanup?: boolean
  /** Waves whose gate this run can reach. Defaults to the waves of `subtasks`. */
  reachableWaves?: number[]
  /** Work that has landed already, which says who the authors are. */
  landed?: { subtaskIds: string[]; records: Pick<ImplementationRecords, 'build' | 'landing'> }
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
  const waves = input.reachableWaves ?? [...new Set(subtasks.map((t) => t.wave))]
  const reviewedWaves =
    config.implementation.integrationReviewPasses.length > 0
      ? waves.filter((wave) => shouldReviewWave(config.implementation, input.graph, wave))
      : []
  if (input.cleanup || subtasks.length > 0 || reviewedWaves.length > 0) {
    const [build, review] = await Promise.all([input.detect.build(), input.detect.review()])
    const { builder } = config.implementation
    const wanted = (t: SubtaskNode): string =>
      input.builderOverride ??
      builder.perSubtask[t.id] ??
      builder.perWave[String(t.wave)] ??
      builder.agent
    const lastWave = Math.max(...input.graph.subtasks.map((t) => t.wave))
    const cleaner = input.cleanup
      ? (input.builderOverride ??
        builder.perSubtask[`W${lastWave}`] ??
        builder.perWave[String(lastWave)] ??
        builder.agent)
      : undefined
    const missing =
      findMissingAgent(config, subtasks.map(wanted), build, review) ??
      (cleaner ? findMissingBuilder(config, cleaner, build) : null) ??
      findMissingIntegrationReviewer(input, reviewedWaves, wanted, build, review, cleaner)
    if (missing) return failure('agent-unavailable', missing)
  }
  return {
    ok: true,
    selection,
    warnings: await collectRepositoryWarnings(input)
  }
}

/** A clean-up has no code review, so only the builder itself has to run. */
function findMissingBuilder(
  config: EffectiveSmartFlowsConfig,
  requestedAgentId: string,
  build: Detections
): string | null {
  try {
    resolveCallableAgentId({ requestedAgentId, config, detections: build })
    return null
  } catch (err) {
    if (err instanceof AgentUnavailableError) return err.message
    throw err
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

/**
 * Why nobody could review an integrated result this run can reach, or null. The authors are
 * the real ones of landed work and the planned builders of the rest, over all covered waves.
 */
function findMissingIntegrationReviewer(
  input: PreflightInput,
  waves: number[],
  wantedBuilder: (t: SubtaskNode) => string,
  build: Detections,
  review: Detections,
  cleaner?: string
): string | null {
  const { config, graph } = input
  const records = input.landed?.records ?? { build: [], landing: [] }
  const landed = new Set(input.landed?.subtaskIds)
  try {
    for (const wave of waves) {
      const covered = new Set(coveredWaves(config.implementation, graph, wave))
      const nodes = graph.subtasks.filter((t) => covered.has(t.wave))
      // Most recent first: what is still to be built comes after everything that landed.
      const planned = nodes
        .filter((t) => !landed.has(t.id))
        .sort((a, b) => b.wave - a.wave)
        .map(
          (t) =>
            resolveCallableAgentId({
              requestedAgentId: wantedBuilder(t),
              config,
              detections: build
            }).agentId
        )
      const scopes = [
        ...nodes.filter((t) => landed.has(t.id)).map((t) => t.id),
        ...[...covered].map((w) => `W${w}`)
      ]
      if (cleaner) {
        planned.unshift(
          resolveCallableAgentId({ requestedAgentId: cleaner, config, detections: build }).agentId
        )
      }
      const authorAgentIds = [...new Set([...planned, ...collectLandedAuthors(records, scopes)])]
      if (authorAgentIds.length === 0) continue
      const rules = authorRules(config, records, authorAgentIds)
      for (const pass of config.implementation.integrationReviewPasses) {
        assignReviewers({
          config,
          detections: review,
          pass,
          rules,
          authorAgentIds,
          standing: [],
          subject: `W${wave}`
        })
      }
    }
    return null
  } catch (err) {
    if (err instanceof AgentUnavailableError) return err.message
    throw err
  }
}

/**
 * Waves whose gate a run with this selection can get to. A single subtask reaches the gate
 * only when it is the last one of its wave.
 */
export function findReachableWaves(
  graph: TaskGraphArtifact,
  state: Pick<ImplementationState, 'landedSubtaskIds' | 'waves'>,
  selection: { wave?: number; subtaskId?: string }
): number[] {
  const open = state.waves.filter((w) => w.status !== 'passed').map((w) => w.wave)
  const { wave, subtaskId } = selection
  if (subtaskId !== undefined) {
    const node = graph.subtasks.find((t) => t.id === subtaskId)
    const landed = new Set([...state.landedSubtaskIds, subtaskId])
    const completes = graph.subtasks.every((t) => t.wave !== node?.wave || landed.has(t.id))
    return open.filter((w) => w === node?.wave && completes)
  }
  return wave === undefined ? open : open.filter((w) => w === wave)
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

  for (const { id, ownedPaths } of subtasks) {
    const settings = findAgentSettingsPaths(ownedPaths)
    if (settings.length > 0) {
      warnings.push(
        `${id} owns agent settings, which a local build cannot change: ${settings.join(', ')}. List them as manual work.`
      )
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

type CheckList = ImplementationRecords['check']

/** Normal and final baselines are two separate things, each with its own acceptance. */
const isBaselineKind =
  (final: boolean) =>
  (c: CheckList[number]): boolean =>
    c.scopeId === 'baseline' && (c.final ?? false) === final

/**
 * Runs the configured checks once on the tree the first builders start from, or with `final`
 * the `finalChecks`. A failure there is nobody's fault but the repository's, so only a human
 * can wave it through.
 */
export async function checkBaseline(params: {
  ctx: RunContext
  config: EffectiveSmartFlowsConfig
  records: Pick<ImplementationRecords, 'check' | 'decision'>
  checks: CheckRunner
  treeSha: string
  codeTreeSha: string
  final?: boolean
}): Promise<GateOutcome> {
  const { ctx, records, codeTreeSha } = params
  const final = params.final ?? false
  const { implementation } = params.config
  const commands = combineCheckCommands(final ? implementation.finalChecks : implementation.checks)
  if (commands.length === 0) return { ok: true }
  const configHash = final ? computeFinalGateConfigHash(implementation) : ctx.configHash
  const ofKind = records.check.filter(isBaselineKind(final))
  const acknowledged = ofKind.some(
    (c) =>
      c.codeTreeSha === codeTreeSha &&
      sameEnvironment(c, ctx) &&
      // Edited `finalChecks` are commands the human has not seen fail.
      (!final || c.configHash === configHash) &&
      isAcknowledgedBaseline(records, c)
  )
  if (acknowledged) return { ok: true }
  // The task graph has no influence on these commands, so an amended one changes nothing.
  const known = ofKind.findLast(
    (c) => c.codeTreeSha === codeTreeSha && c.configHash === configHash && sameEnvironment(c, ctx)
  )
  if (known?.passed) return { ok: true }
  const outcome = await runBaselineChecks(params.checks, {
    ctx,
    treeSha: params.treeSha,
    codeTreeSha,
    commands,
    ...(final ? { configHash, final } : {}),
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
  check: CheckList[number]
): boolean {
  const checkPath = recordRelPath('check', check)
  return records.decision.some((d) => d.kind === 'ack-baseline' && d.checkPath === checkPath)
}

/**
 * Evidence for `ack-baseline`: the newest failed baseline check that is open, or null. Both
 * kinds can be open, and the last one written is the one that paused the run.
 */
export function findRedBaseline(
  records: Pick<ImplementationRecords, 'check' | 'decision'>
): { codeTreeSha: string; checkPath: string } | null {
  const open = [false, true].flatMap((final) => {
    const ofKind = records.check.filter(isBaselineKind(final))
    const last = ofKind.at(-1)
    if (!last || last.passed) return []
    const acknowledged = ofKind.some(
      (c) =>
        c.codeTreeSha === last.codeTreeSha &&
        sameEnvironment(c, last) &&
        (!final || c.configHash === last.configHash) &&
        isAcknowledgedBaseline(records, c)
    )
    return acknowledged ? [] : [last]
  })
  // The records of one scope are in the order of their numbers.
  const newest = open.sort((a, b) => records.check.indexOf(a) - records.check.indexOf(b)).at(-1)
  return newest
    ? { codeTreeSha: newest.codeTreeSha, checkPath: recordRelPath('check', newest) }
    : null
}

/**
 * For the final gate: a failure that consists only of commands whose failure a human accepted
 * in the final baseline, with the same fingerprints, is not the builder's to repair. It comes
 * back as not repairable, and every other failure comes back unchanged.
 */
export function applyAcceptedFinalBaseline(params: {
  failure: GateFailure
  records: Pick<ImplementationRecords, 'check' | 'decision'>
  config: EffectiveSmartFlowsConfig
  ctx: Pick<RunContext, 'unsandboxed' | 'branch' | 'slug'>
}): GateFailure {
  const { failure: red, records, config, ctx } = params
  const failed = Object.entries(red.fingerprints ?? {})
  if (red.reason !== 'checks-failed' || failed.length === 0) return red
  const configHash = computeFinalGateConfigHash(config.implementation)
  const baseline = records.check
    .filter(isBaselineKind(true))
    .findLast((c) => c.configHash === configHash && sameEnvironment(c, ctx))
  if (!baseline || baseline.passed || !isAcknowledgedBaseline(records, baseline)) return red
  const known = failed.every(([command, fingerprint]) =>
    baseline.results.some(
      (r) =>
        r.command === command && r.status !== 'passed' && r.failureFingerprint === fingerprint
    )
  )
  if (!known) return red
  const { repairMessage: _, ...rest } = red
  return {
    ...rest,
    repairable: false,
    message: `${red.message}

These checks failed the same way before the build, so no builder caused it. Fix the check on branch '${ctx.branch}' or change \`implementation.finalChecks\`, then run: smartflows implement ${ctx.slug} --resume`
  }
}
