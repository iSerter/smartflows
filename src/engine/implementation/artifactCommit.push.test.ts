import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { commitOnTop, startGithubTask } from './testing/artifactFixture'
import { hook, home, installHookFixture, put, repo, sessions, sh, tmp } from './testing/hookFixture'

installHookFixture()

const prePush = (body: string) => hook(path.join(repo, '.git/hooks'), 'pre-push', body)

/** Stands in for ssh: runs the server command, which is the last argument, on this machine. */
function fakeSsh(): string {
  const log = path.join(tmp, 'ssh-log')
  const script = `#!/bin/sh\necho "agent=$SSH_AUTH_SOCK" >> '${log}'\nfor c; do :; done\neval "$c"\n`
  vi.stubEnv('GIT_SSH_COMMAND', `'${put(path.join(tmp, 'ssh'), script, 0o755)}'`)
  vi.stubEnv('GIT_SSH_VARIANT', 'simple')
  return log
}

describe('pushVerifiedCommit', () => {
  it('pushes the verified SHA while the branch advances', async () => {
    const sentinel = path.join(tmp, 'sentinel')
    const log = path.join(tmp, 'log')
    prePush(`[ "$IN_SANDBOX" = 1 ] || touch '${sentinel}'; cat >> '${log}'`)
    const t = await startGithubTask()
    const first = t.tip()
    const second = await commitOnTop(t.git, first)
    const runPrePushHooks: typeof t.runner.runPrePushHooks = async (input) => {
      const res = await t.runner.runPrePushHooks(input)
      sh(['update-ref', t.target.ref, second])
      return res
    }
    expect(await t.push(first, { hooks: { runPrePushHooks } })).toEqual({ ok: true, commitSha: first })
    expect(t.remoteTip()).toBe(first)
    expect(t.tip()).toBe(second)

    // Nothing to push, so the hook does not run again.
    expect(await t.push(first)).toEqual({ ok: true, commitSha: first })
    expect(sessions).toHaveLength(1)

    expect(await t.push(second)).toMatchObject({ ok: true })
    expect(t.remoteTip()).toBe(second)
    expect(fs.existsSync(sentinel)).toBe(false)
    const lines = fs.readFileSync(log, 'utf-8').trim().split('\n').map((l) => l.split(' '))
    expect(lines.map(([, local, , remote]) => [local, remote])).toEqual([
      [first, '0'.repeat(40)],
      [second, first]
    ])
  })

  it('never overwrites remote commits, known or unknown', async () => {
    prePush('exit 1')
    const t = await startGithubTask()
    const mine = t.tip()
    const theirs = await commitOnTop(t.git, t.target.baseSha, 'theirs.md')
    sh(['-c', 'core.hooksPath=/dev/null', 'push', '-q', 'origin', `${theirs}:${t.target.ref}`])
    expect(await t.push(mine)).toMatchObject({ ok: false, reason: 'non-fast-forward' })

    const clone = path.join(tmp, 'colleague')
    sh(['clone', '-q', '-b', t.target.branch, t.remoteDir, clone])
    sh(['-c', 'user.name=C', '-c', 'user.email=c@x', 'commit', '-q', '--allow-empty', '-m', 'c'], clone)
    sh(['push', '-q', 'origin', 'HEAD'], clone)
    expect(await t.push(mine)).toMatchObject({ ok: false, reason: 'non-fast-forward' })
    expect(t.remoteTip()).toBe(sh(['rev-parse', 'HEAD'], clone))
    // The hook would have failed, but there was nothing to verify yet.
    expect(sessions).toEqual([])
  })

  it('refuses the base branch, short names and unknown commits', async () => {
    const t = await startGithubTask()
    const main = t.remoteTip('main')
    for (const baseBranch of ['main', 'refs/heads/main']) {
      expect(await t.push(t.tip(), { branch: 'main', baseBranch })).toMatchObject({
        ok: false, reason: 'base-branch'
      })
    }
    for (const sha of [t.target.branch, 'HEAD', t.tip().slice(0, 12), 'f'.repeat(40)]) {
      await expect(t.push(sha)).rejects.toThrow('full SHA')
    }
    await expect(t.push(t.tip(), { remote: '--force' })).rejects.toThrow('remote name')
    expect(t.remoteTip('main')).toBe(main)
    expect(t.remoteTip()).toBe('')
  })

  it('returns a quoted command that pushes the same commit after a blocked hook', async () => {
    prePush('echo "lint failed for $2"; exit 1')
    const t = await startGithubTask()
    const res = await t.push(t.tip())
    expect(res).toEqual({
      ok: false,
      reason: 'hook-blocked',
      message: expect.stringContaining('lint failed'),
      pushCommand: `git -C '${repo}' push -- 'origin' '${t.tip()}:${t.target.ref}'`
    })
    expect(t.remoteTip()).toBe('')
  })

  it('reports a missing remote, a refusing remote and an unreachable one without credentials', async () => {
    const t = await startGithubTask()
    expect(await t.push(t.tip(), { remote: 'nope' })).toMatchObject({
      ok: false, reason: 'remote-failed', message: expect.stringContaining('nope')
    })
    hook(path.join(t.remoteDir, 'hooks'), 'pre-receive', 'echo policy says no; exit 1')
    expect(await t.push(t.tip())).toMatchObject({
      ok: false, reason: 'remote-failed', message: expect.stringContaining('policy says no')
    })
    sh(['remote', 'set-url', 'origin', 'http://me:s3cret@127.0.0.1:1/x.git'])
    const res = await t.push(t.tip())
    expect(res).toMatchObject({ ok: false, reason: 'remote-failed' })
    expect(JSON.stringify(res)).not.toMatch(/s3cret|me:/)
  })

  it('hides URL credentials that a host hook prints', async () => {
    const company = path.join(home, 'company')
    hook(company, 'pre-push', 'echo "pushing to $2"; exit 1')
    sh(['config', '--global', 'core.hooksPath', company])
    const t = await startGithubTask()
    fakeSsh()
    sh(['remote', 'set-url', 'origin', `ssh://me:s3cret@host${t.remoteDir}`])
    const res = await t.push(t.tip())
    expect(res).toMatchObject({ ok: false, reason: 'hook-blocked' })
    expect(JSON.stringify(res)).toContain(`pushing to ssh://host${t.remoteDir}`)
    expect(JSON.stringify(res)).not.toMatch(/s3cret|me:/)
  })

  it('uses the ssh command and extra configuration from the environment', async () => {
    const t = await startGithubTask()
    const log = fakeSsh()
    vi.stubEnv('SSH_AUTH_SOCK', '/agent.sock')
    vi.stubEnv('GIT_CONFIG_COUNT', '2')
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.ssh://host${t.remoteDir}.insteadOf`)
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'work:repo')
    // Must not bring client hooks back.
    vi.stubEnv('GIT_CONFIG_KEY_1', 'core.hooksPath')
    vi.stubEnv('GIT_CONFIG_VALUE_1', path.join(tmp, 'env-hooks'))
    hook(path.join(tmp, 'env-hooks'), 'pre-push', 'exit 1')
    sh(['remote', 'set-url', 'origin', 'work:repo'])
    expect(await t.push(t.tip())).toMatchObject({ ok: true })
    expect(t.remoteTip()).toBe(t.tip())
    expect(fs.readFileSync(log, 'utf-8')).toContain('agent=/agent.sock')
  })
})
