import fs from 'node:fs'
import path from 'node:path'
import { beforeEach, describe, expect, it } from 'vitest'
import { snapshotPrimaryState } from '../../github/testing/gitFixtures'
import { stripUrlCredentials } from './hooks'
import {
  commitAll,
  discover,
  hook,
  home,
  installHookFixture,
  put,
  repo,
  sessions,
  setup,
  sh,
  tmp
} from './testing/hookFixture'

installHookFixture()

describe('discoverHooks', () => {
  it('finds the default directory and ignores samples', async () => {
    put(path.join(repo, '.git/hooks/pre-commit.sample'), '#!/bin/sh\nexit 1\n', 0o755)
    const { discovery, commit, treeSha } = await setup()
    expect(discovery).toMatchObject({
      location: { kind: 'repository', scope: 'default', relativePath: null },
      trackedHooksDir: null
    })
    expect(await commit()).toMatchObject({ ok: true, treeSha, treeChanged: false })
    expect(sessions).toEqual([])
  })

  it('reports a tracked directory, also behind the generated husky one', async () => {
    hook(path.join(repo, '.husky'), 'pre-commit', 'true')
    put(path.join(repo, '.gitignore'), '.husky/_/\n')
    commitAll()
    sh(['config', 'core.hooksPath', '.husky'])
    expect(await discover()).toMatchObject({
      location: { kind: 'repository', scope: 'local', relativePath: '.husky' },
      trackedHooksDir: '.husky'
    })
    hook(path.join(repo, '.husky/_'), 'pre-commit', 'true')
    sh(['config', 'core.hooksPath', '.husky/_'])
    expect(await discover()).toMatchObject({
      location: { relativePath: '.husky/_' },
      trackedHooksDir: '.husky'
    })
  })

  it('trusts global hooks only when nothing leads back into the repository', async () => {
    const company = path.join(home, 'company-hooks')
    hook(company, 'pre-commit', 'true')
    sh(['config', '--global', 'core.hooksPath', '~/company-hooks'])
    expect((await discover()).location).toMatchObject({
      kind: 'host', scope: 'global', hostPath: company
    })

    fs.symlinkSync(hook(path.join(repo, 'scripts'), 'msg', 'true'), path.join(company, 'commit-msg'))
    expect((await discover()).location!.kind).toBe('repository')
    fs.rmSync(path.join(company, 'commit-msg'))

    sh(['config', '--global', 'core.hooksPath', 'scripts'])
    expect((await discover()).location).toMatchObject({
      kind: 'repository', relativePath: 'scripts'
    })
    sh(['config', '--global', 'core.hooksPath', '~/link'])
    fs.symlinkSync(path.join(repo, 'scripts'), path.join(home, 'link'))
    expect((await discover()).location!.kind).toBe('repository')

    // The nearest scope wins, as in git.
    sh(['config', 'core.hooksPath', company])
    expect((await discover()).location).toMatchObject({ kind: 'repository', scope: 'local' })
  })
})

describe('host hooks', () => {
  const company = () => path.join(home, 'company-hooks')
  beforeEach(() => void sh(['config', '--global', 'core.hooksPath', company()]))

  it('see the exact change through git, but no built files', async () => {
    const log = path.join(tmp, 'log')
    hook(company(), 'pre-commit', `{ pwd; ls -A; git diff --cached --name-only; git show :src/built.ts; } > '${log}'`)
    hook(company(), 'commit-msg', 'echo "Scanned: yes" >> "$1"')
    // The user's branch moved on; the hook must still compare with the subtask base.
    const { commit, treeSha } = await setup()
    put(path.join(repo, 'unrelated.ts'), 'x\n')
    commitAll()
    const before = snapshotPrimaryState(repo)
    expect(await commit()).toMatchObject({
      ok: true, treeSha, treeChanged: false, message: 'feat: built\nScanned: yes'
    })
    expect(sessions).toEqual([])
    const [cwd, ...rest] = fs.readFileSync(log, 'utf-8').trim().split('\n')
    expect(path.basename(cwd!)).toBe('empty')
    expect(rest).toEqual(['src/built.ts', 'built'])
    expect(snapshotPrimaryState(repo)).toEqual(before)
  })

  it('cannot execute built files and pause when they try', async () => {
    hook(company(), 'pre-commit', 'sh ./src/built.ts')
    expect(await (await setup()).commit()).toMatchObject({
      ok: false, reason: 'hook-blocked', repairable: false
    })
  })
})

describe('pre-push hooks', () => {
  const input = (commitSha: string, signal: AbortSignal) => ({
    commitSha, signal,
    remote: 'origin',
    remoteUrl: 'https://user:s3cret-token@example.com/x.git',
    ref: 'refs/heads/smartflows/x',
    remoteSha: null
  })

  it('get normal arguments and stdin, never the URL credentials, and pass once per SHA', async () => {
    hook(path.join(repo, '.git/hooks'), 'pre-push', 'echo "args $*"; cat')
    const head = sh(['rev-parse', 'HEAD'])
    const { runner, signal } = await setup()
    const res = await runner.runPrePushHooks(input(head, signal))
    if (!res.ok) throw new Error(res.message)
    expect(res.output).toContain('args origin https://example.com/x.git')
    expect(res.output).toContain(`refs/heads/smartflows/x ${head} refs/heads/smartflows/x ${'0'.repeat(40)}`)
    expect(res.output).not.toContain('s3cret')
    expect(await runner.runPrePushHooks(input(head, signal))).toMatchObject({ ok: true, cached: true })
    expect(sessions).toHaveLength(1)

    hook(path.join(repo, '.git/hooks'), 'pre-push', 'echo changed; exit 1')
    expect(await runner.runPrePushHooks(input(head, signal))).toMatchObject({
      ok: false, reason: 'hook-blocked', repairable: false
    })
  })

  it('run on the host for a global hook, with real history', async () => {
    const company = path.join(home, 'company-hooks')
    hook(company, 'pre-push', 'read -r _ sha _ _; git log --format=%s "$sha"; ls -A')
    sh(['config', '--global', 'core.hooksPath', company])
    const { runner, signal } = await setup()
    const res = await runner.runPrePushHooks(input(sh(['rev-parse', 'HEAD']), signal))
    expect(res).toMatchObject({ ok: true, output: 'base\n' })
    expect(sessions).toEqual([])
  })

  it('strips credentials from URLs only', () => {
    expect(stripUrlCredentials('https://tok@h/x')).toBe('https://h/x')
    expect(stripUrlCredentials('git@github.com:a/b.git')).toBe('git@github.com:a/b.git')
    expect(stripUrlCredentials('https://h/x@y')).toBe('https://h/x@y')
  })
})
