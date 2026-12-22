import fs from 'node:fs'
import path from 'node:path'
import { resolveEffectiveConfig } from '../../../schemas/presets'
import {
  commitTaskArtifacts,
  pushVerifiedCommit,
  type CommitTaskArtifactsParams,
  type PushVerifiedCommitParams
} from '../artifactCommit'
import type { HookRunner } from '../contracts'
import type { HardenedGit } from '../gitPlumbing'
import { withLandingLock, type IntegrationTarget } from '../integrationBranch'
import { home, put, setup, sh, tmp } from './hookFixture'

export const SLUG = 'demo'
export const BRANCH = 'smartflows/demo'

/** A GitHub task whose branch holds landed code, with a local bare remote. */
export async function startGithubTask(tasksDir = 'tasks') {
  const remoteDir = path.join(tmp, 'remote.git')
  sh(['init', '-q', '--bare', '-b', 'main', remoteDir])
  sh(['remote', 'add', 'origin', remoteDir])
  sh(['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', 'main'])
  const baseSha = sh(['rev-parse', 'HEAD'])

  const dir = path.join(home, '.smartflows', 'worktrees', 'r', SLUG)
  fs.mkdirSync(path.dirname(dir), { recursive: true })
  const plain = (args: string[]) => sh(['-c', 'core.hooksPath=/dev/null', ...args], dir)
  sh(['-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', '-b', BRANCH, dir])
  put(path.join(dir, 'src/built.ts'), 'built\n')
  plain(['add', '-A'])
  plain(['commit', '-qm', 'feat: landed'])

  const { git, runner, signal } = await setup()
  const tip = () => sh(['rev-parse', `refs/heads/${BRANCH}`])
  const target: IntegrationTarget = {
    mode: 'github',
    branch: BRANCH,
    ref: `refs/heads/${BRANCH}`,
    baseSha,
    tipSha: tip(),
    worktreeDir: dir
  }
  const scope = `${tasksDir.replace(/^\.\//, '')}/${SLUG}`
  const taskDir = path.join(dir, scope)
  const write = (file: string, content: string) => put(path.join(taskDir, file), content)
  write('00-brief.md', '# Brief\n')

  const commit = (over: Partial<CommitTaskArtifactsParams> = {}) =>
    withLandingLock({ taskDir, slug: SLUG }, (token) =>
      commitTaskArtifacts({
        git,
        token,
        slug: SLUG,
        target,
        config: resolveEffectiveConfig({ version: 1, tasksDir }),
        message: 'smartflows(demo): update',
        hooks: runner,
        signal,
        ...over
      })
    )
  const push = (commitSha: string, over: Partial<PushVerifiedCommitParams> = {}) =>
    pushVerifiedCommit({
      git,
      hooks: runner,
      commitSha,
      remote: 'origin',
      branch: BRANCH,
      baseBranch: 'main',
      signal,
      ...over
    })
  return {
    git, runner, signal, target, dir, scope, taskDir, remoteDir,
    tip, write, commit, push, plain,
    status: () => sh(['status', '--porcelain'], dir),
    /** Paths changed by the last commit of the branch. */
    changed: () => sh(['diff-tree', '-r', '--name-only', '--no-commit-id', tip()]).split('\n'),
    remoteTip: (branch = BRANCH) => sh(['for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`], remoteDir)
  }
}

/** Hooks that run `effect` and then pass, optionally with another tree. */
export function passingHooks(effect: (treeSha: string) => string | void | Promise<string | void>) {
  const runArtifactCommitHooks: HookRunner['runCommitHooks'] = async ({ treeSha, message }) => {
    const result = (await effect(treeSha)) ?? treeSha
    return { ok: true, treeSha: result, treeChanged: result !== treeSha, message, output: '' }
  }
  return { runArtifactCommitHooks }
}

/** Creates (does not land) a commit that adds one file, as an outside process would. */
export async function commitOnTop(git: HardenedGit, parentSha: string, file = 'docs.md'): Promise<string> {
  const treeSha = await git.editTree(await git.treeOf(parentSha), (entries) => [
    [file, entries.get('src/a.ts')!]
  ])
  return git.commitTree({ treeSha, parentSha, message: `add ${file}` })
}
