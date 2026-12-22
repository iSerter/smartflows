import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { snapshotPrimaryState } from '../../github/testing/gitFixtures'
import { DependencySetupError } from './setup'
import {
  commitAll,
  hook,
  installHookFixture,
  put,
  repo,
  sessions,
  setup,
  sh,
  tmp
} from './testing/hookFixture'

installHookFixture()

describe('repository hooks', () => {
  it('run only in the sandbox, without network, and leave the primary checkout alone', async () => {
    const sentinel = path.join(tmp, 'host-sentinel')
    hook(
      path.join(repo, '.git/hooks'),
      'pre-commit',
      `[ -n "$IN_SANDBOX" ] || touch '${sentinel}'\ngit diff --cached --name-only\ntest -f src/built.ts`
    )
    const before = snapshotPrimaryState(repo)
    const { commit, treeSha, workRootDir } = await setup()
    const res = await commit()
    expect(res).toMatchObject({ ok: true, treeSha, treeChanged: false, message: 'feat: built' })
    expect((res as { output: string }).output).toContain('src/built.ts')
    expect(sessions).toHaveLength(1)
    expect(sessions[0]).toMatchObject({ phase: 'hooks', network: { kind: 'none' } })
    expect(fs.existsSync(sentinel)).toBe(false)
    expect(snapshotPrimaryState(repo)).toEqual(before)
    const left = fs.readdirSync(workRootDir).flatMap((d) => fs.readdirSync(path.join(workRootDir, d)))
    expect(left).toEqual([])
  })

  it('signal a new audit when a hook reformats, but not for unstaged leftovers', async () => {
    const hooks = path.join(repo, '.git/hooks')
    hook(hooks, 'pre-commit', 'echo formatted > src/built.ts; git add src/built.ts')
    const first = await setup()
    const res = await first.commit()
    if (!res.ok) throw new Error(res.message)
    expect(res.treeChanged).toBe(true)
    const blob = (await first.git.listTree(res.treeSha)).get('src/built.ts')!.sha
    expect((await first.git.readBlob(blob)).toString()).toBe('formatted\n')

    hook(hooks, 'pre-commit', 'echo leftover > src/built.ts; echo x > junk.txt')
    const second = await setup()
    expect(await second.commit()).toMatchObject({
      ok: true, treeChanged: false, treeSha: second.treeSha
    })
  })

  it('run a tracked hook from the candidate tree and a generated husky directory in place', async () => {
    hook(path.join(repo, '.husky'), 'pre-commit', 'echo from-tracked')
    put(path.join(repo, '.gitignore'), '.husky/_/\n')
    commitAll()
    sh(['config', 'core.hooksPath', '.husky'])
    hook(path.join(repo, '.husky'), 'pre-commit', 'echo local-edit')
    expect(await (await setup()).commit()).toMatchObject({
      ok: true, output: expect.stringContaining('from-tracked')
    })

    hook(path.join(repo, '.husky/_'), 'pre-commit', '. "$(dirname "$0")/h"')
    put(path.join(repo, '.husky/_/h'), 'sh "$(dirname "$(dirname "$0")")/pre-commit"\n')
    sh(['config', 'core.hooksPath', '.husky/_'])
    const { commit, treeSha } = await setup()
    expect(await commit()).toMatchObject({
      ok: true, treeSha, treeChanged: false, output: expect.stringContaining('from-tracked')
    })
  })

  it('block with usable feedback, and tell network and tool problems apart', async () => {
    const hooks = path.join(repo, '.git/hooks')
    hook(hooks, 'pre-commit', 'echo "lint: src/built.ts is bad" >&2; exit 1')
    const { commit, runner, baseTreeSha, treeSha, signal } = await setup()
    expect(await commit()).toMatchObject({
      ok: false, reason: 'hook-blocked', repairable: true,
      repairMessage: expect.stringContaining('src/built.ts is bad')
    })
    expect(
      await runner.runArtifactCommitHooks({ baseTreeSha, treeSha, message: 'docs', signal })
    ).toMatchObject({ ok: false, repairable: false })

    hook(hooks, 'pre-commit', 'echo "getaddrinfo ENOTFOUND x.dev" >&2; exit 1')
    expect(await (await setup()).commit()).toMatchObject({
      repairable: false, message: expect.stringContaining('hookAllowedHosts')
    })
    hook(hooks, 'pre-commit', 'definitely-not-a-tool')
    expect(await (await setup()).commit()).toMatchObject({
      repairable: false, message: expect.stringContaining('sandbox image')
    })
  })

  it('reject an oversized message and accept an edited one', async () => {
    const hooks = path.join(repo, '.git/hooks')
    hook(hooks, 'commit-msg', 'echo "Ticket: 1" >> "$1"')
    expect(await (await setup()).commit()).toMatchObject({
      ok: true, message: 'feat: built\nTicket: 1'
    })
    hook(hooks, 'commit-msg', 'head -c 20000 /dev/zero | tr "\\0" x >> "$1"')
    expect(await (await setup()).commit()).toMatchObject({
      ok: false, reason: 'hook-blocked', message: expect.stringContaining('16 KiB')
    })
  })

  it('map a timeout to a resource limit, let sandbox failures through, use allowed hosts', async () => {
    const hooks = path.join(repo, '.git/hooks')
    hook(hooks, 'pre-commit', 'sleep 20')
    const slow = await setup({ sandbox: { hookAllowedHosts: ['x.dev'], checkTimeoutMinutes: 0.005 } })
    expect(await slow.commit()).toMatchObject({ reason: 'resource-limit', repairable: false })
    expect(sessions[0]!.network).toEqual({ kind: 'allowlist', hosts: ['x.dev'] })
    const failure = {
      ok: false as const, reason: 'checks-failed' as const, message: 'install failed',
      evidencePaths: [], repairable: true, repairMessage: 'fix package.json'
    }
    const result = { command: 'i', status: 'failed' as const, exitCode: 1, durationMs: 1, outputTail: '' }
    const setupError = new DependencySetupError(failure, result, { imageDigest: null, unsandboxed: false })
    const unprovisioned = await setup({ provisionDependencies: () => Promise.reject(setupError) })
    expect(await unprovisioned.commit()).toEqual(failure)
    const broken = await setup({ openSession: async () => { throw new Error('no docker') } })
    await expect(broken.commit()).rejects.toThrow('no docker')
  })
})
