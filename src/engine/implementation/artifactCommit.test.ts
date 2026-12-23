import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveEffectiveConfig } from '../../schemas/presets'
import { BRANCH, startGithubTask } from './testing/artifactFixture'
import { installHookFixture, put, sh, tmp } from './testing/hookFixture'

installHookFixture()

describe('commitTaskArtifacts', () => {
  it.each(['tasks', './docs/plans'])('commits only the task directory in %s', async (tasksDir) => {
    const t = await startGithubTask(tasksDir)
    t.write('.smartflows/staging/x.json', '{}')
    t.write('data/a b.json', '{}\n')
    const before = t.tip()
    const res = await t.commit({ message: 'docs\n\nSmartFlows-Subtask: T01\nSmartFlows-Build: build-01' })
    expect(res).toEqual({ ok: true, committed: true, commitSha: t.tip() })
    expect(sh(['rev-parse', `${t.tip()}^`])).toBe(before)
    expect(t.changed()).toEqual(['.gitignore', '00-brief.md', 'data/a b.json'].map((f) => `${t.scope}/${f}`))
    expect(sh(['log', '-1', '--format=%B', BRANCH])).toBe('docs')
    expect(t.status()).toBe('')

    expect(await t.commit()).toEqual({ ok: true, committed: false, commitSha: t.tip() })
    fs.rmSync(path.join(t.taskDir, '00-brief.md'))
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(t.changed()).toEqual([`${t.scope}/00-brief.md`])
    expect(t.status()).toBe('')
  })

  it('leaves another task and its staged files alone', async () => {
    const t = await startGithubTask()
    put(path.join(t.dir, 'tasks/other/a.md'), 'a\n')
    sh(['add', 'tasks/other'], t.dir)
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(t.changed().every((p) => p.startsWith('tasks/demo/'))).toBe(true)
    expect(t.status()).toBe('A  tasks/other/a.md')
  })

  it('follows ignore rules, also for runtime files that were tracked before', async () => {
    const t = await startGithubTask()
    t.write('.smartflows/old.json', '{}')
    t.plain(['add', '-f', 'tasks/demo/.smartflows/old.json'])
    put(path.join(t.dir, '.gitignore'), '*.log\n')
    t.plain(['add', '.gitignore'])
    t.plain(['commit', '-qm', 'tracked runtime file'])
    t.write('debug.log', 'x')
    t.write('01-plan-proposal-a.md', 'x')
    const config = resolveEffectiveConfig({ version: 1, git: { ignoreIntermediateArtifacts: true } })
    expect(await t.commit({ config })).toMatchObject({ ok: true, committed: true })
    expect(sh(['ls-tree', '-r', '--name-only', BRANCH, 'tasks/']).split('\n')).toEqual([
      'tasks/demo/.gitignore', 'tasks/demo/00-brief.md'
    ])
    expect(fs.existsSync(path.join(t.taskDir, '.smartflows/old.json'))).toBe(true)
    expect(t.status()).toBe('')

    put(path.join(t.dir, '.gitignore'), 'tasks/\n')
    t.plain(['commit', '-qam', 'hide tasks'])
    t.write('new.md', 'x')
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'scope-violation' })
  })

  it('stores links as links and refuses nested repositories and a linked task directory', async () => {
    const t = await startGithubTask()
    const secret = put(path.join(tmp, 'outside/secret.txt'), 'secret\n')
    fs.symlinkSync(path.dirname(secret), path.join(t.taskDir, 'data'))
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(sh(['ls-tree', '-r', BRANCH, 'tasks/demo/data'])).toMatch(/^120000 blob/)
    expect(t.status()).toBe('')

    const tip = t.tip()
    const nested = path.join(t.taskDir, 'nested')
    sh(['init', '-q', nested])
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'scope-violation' })
    sh(['-c', 'user.name=T', '-c', 'user.email=t@x', 'commit', '-q', '--allow-empty', '-m', 'n'], nested)
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'scope-violation' })
    fs.rmSync(nested, { recursive: true })

    fs.renameSync(t.taskDir, path.join(tmp, 'moved'))
    fs.symlinkSync(path.join(tmp, 'moved'), t.taskDir)
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'scope-violation' })
    expect(t.tip()).toBe(tip)
  })
})
