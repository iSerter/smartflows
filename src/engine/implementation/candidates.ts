import type { BuildRecord, DiffAuditResult } from '../../schemas/implementation'
import type { WorkItem } from './contracts'
import { auditDiff, parseRawDiff } from './diffAudit'
import { HardenedGit } from './gitPlumbing'
import {
  loadImplementationRecords,
  writeImplementationRecordWithId,
  type ImplementationRecords,
  type RecordDraft,
  type WrittenRecord
} from './records'

const SYMLINK_MODE = '120000'

/** Audits one tree against its base, with the acknowledgements recorded right now. */
export async function auditTree(params: {
  git: HardenedGit
  taskDir: string
  item: Pick<WorkItem, 'scopeId' | 'ownedPaths'>
  config: Parameters<typeof auditDiff>[0]['config']
  trackedHooksDir: string | null
  baseTreeSha: string
  treeSha: string
}): Promise<DiffAuditResult> {
  const { git, item } = params
  const entries = parseRawDiff(await git.rawDiff(params.baseTreeSha, params.treeSha))
  const links = new Map<string, string>()
  for (const { newMode, newSha } of entries) {
    if (newMode !== SYMLINK_MODE) continue
    // An unreadable link counts as one that leaves the repository.
    const target = await git.readBlob(newSha, 64 * 1024).catch(() => null)
    if (target) links.set(newSha, target.toString('utf-8'))
  }
  return auditDiff({
    entries,
    subtask: { id: item.scopeId, ownedPaths: item.ownedPaths },
    config: params.config,
    trackedHooksDir: params.trackedHooksDir,
    readSymlinkTarget: (entry) => links.get(entry.newSha) ?? null,
    acknowledgements: currentAcknowledgements(loadImplementationRecords(params.taskDir))
  })
}

/**
 * Accepted protected paths. For a wave scope, an acceptance from before its latest landing
 * does not count: the human has not seen what came after.
 */
export function currentAcknowledgements(
  records: Pick<ImplementationRecords, 'decision' | 'landing'>
): Array<{ subtaskId: string; path: string }> {
  return records.decision.flatMap((d) => {
    if (d.kind !== 'ack-protected-paths') return []
    const landed = /^W\d+$/.test(d.subtaskId)
      ? records.landing.findLast((l) => l.scopeId === d.subtaskId)
      : undefined
    if (landed && Date.parse(d.createdAt) < Date.parse(landed.createdAt)) return []
    return d.paths.map((path) => ({ subtaskId: d.subtaskId, path }))
  })
}

/** Records a build together with the checkpoint ref that keeps its tree alive. */
export async function writeBuildWithCheckpoint(params: {
  git: HardenedGit
  taskDir: string
  slug: string
  draft: Omit<RecordDraft<'build'>, 'checkpointRef'>
}): Promise<WrittenRecord<'build'>> {
  const { git, draft } = params
  const { scopeId, treeSha, baseCommitSha } = draft
  return writeImplementationRecordWithId(params.taskDir, 'build', scopeId, async (id) => {
    const checkpointRef = HardenedGit.checkpointRef(params.slug, scopeId, id)
    // A ref without a record comes from a crash between the two steps below.
    if (await git.resolveCommit(checkpointRef)) await git.deleteCheckpoint(checkpointRef)
    await git.createCheckpoint({ ref: checkpointRef, treeSha, baseCommitSha })
    return { ...draft, checkpointRef }
  })
}

/** The checkpoint still exists and holds exactly the recorded tree. */
export async function hasCheckpoint(git: HardenedGit, build: BuildRecord): Promise<boolean> {
  const commit = await git.resolveCommit(build.checkpointRef)
  return commit !== null && (await git.treeOf(commit)) === build.treeSha
}
