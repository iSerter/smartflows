import type { GitFacts } from './contracts'
import type { HardenedGit } from './gitPlumbing'
import type { IntegrationTarget } from './integrationBranch'
import type { ImplementationRecords } from './records'
import { collectRecordedCommitShas } from './state'

/** Reads what state evaluation has to know about the integration branch. */
export async function collectGitFacts(params: {
  git: HardenedGit
  target: Pick<IntegrationTarget, 'branch' | 'ref'>
  records: ImplementationRecords
  tasksDir: string
}): Promise<GitFacts> {
  const { git, target } = params
  const tipSha = await git.resolveCommit(target.ref)
  if (!tipSha) {
    return {
      branch: target.branch,
      tipSha: null,
      tipTreeSha: null,
      tipCodeTreeSha: null,
      ancestorShas: new Set()
    }
  }
  const tipTreeSha = await git.treeOf(tipSha)
  return {
    branch: target.branch,
    tipSha,
    tipTreeSha,
    tipCodeTreeSha: await git.computeCodeTreeSha(tipTreeSha, params.tasksDir),
    ancestorShas: await git.filterAncestors(collectRecordedCommitShas(params.records), tipSha)
  }
}
