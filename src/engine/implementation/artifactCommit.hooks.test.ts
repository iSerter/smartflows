import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRANCH, passingHooks, startGithubTask } from './testing/artifactFixture'
import { hook, home, installHookFixture, put, repo, sessions, sh, tmp } from './testing/hookFixture'

installHookFixture()

describe('commit hooks of commitTaskArtifacts', () => {
  it('runs built hooks in the sandbox and built filters nowhere', async () => {
    const sentinel = path.join(tmp, 'sentinel')
    hook(path.join(repo, '.husky'), 'pre-commit', 'true')
    sh(['config', 'core.hooksPath', '.husky'])
    sh(['config', 'filter.evil.clean', `touch '${sentinel}'; cat`])
    sh(['config', 'filter.evil.smudge', `touch '${sentinel}'; cat`])
    const t = await startGithubTask()
    hook(path.join(t.dir, '.husky'), 'pre-commit', `[ "$IN_SANDBOX" = 1 ] || touch '${sentinel}'`)
    t.plain(['add', '-A', '.husky'])
    put(path.join(t.dir, '.gitattributes'), '* filter=evil\n')
    t.plain(['add', '.gitattributes'])
    t.plain(['commit', '-qm', 'hostile'])
    // Ordinary git runs the filter, so the bait works.
    expect(fs.existsSync(sentinel)).toBe(true)
    fs.rmSync(sentinel)
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(sessions).toHaveLength(1)
    expect(fs.existsSync(sentinel)).toBe(false)
  })

  it('runs a global hook on the host', async () => {
    const company = path.join(home, 'company')
    const log = path.join(tmp, 'log')
    hook(company, 'pre-commit', `git diff --cached --name-only > '${log}'`)
    sh(['config', '--global', 'core.hooksPath', company])
    const t = await startGithubTask()
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(sessions).toEqual([])
    expect(fs.readFileSync(log, 'utf-8').trim().split('\n')).toEqual(t.changed())

    hook(company, 'pre-commit', 'echo no secrets please; exit 1')
    t.write('more.md', 'x')
    const tip = t.tip()
    expect(await t.commit()).toMatchObject({
      ok: false, reason: 'hook-blocked', message: expect.stringContaining('no secrets please')
    })
    expect(t.tip()).toBe(tip)
  })

  it('accepts a hook that formats task files', async () => {
    hook(path.join(repo, '.git/hooks'), 'pre-commit', 'echo formatted > tasks/demo/00-brief.md; git add tasks')
    const t = await startGithubTask()
    expect(await t.commit()).toMatchObject({ ok: true, committed: true })
    expect(sh(['show', `${BRANCH}:tasks/demo/00-brief.md`])).toBe('formatted')
    expect(fs.readFileSync(path.join(t.taskDir, '00-brief.md'), 'utf-8')).toBe('formatted\n')
    expect(t.status()).toBe('')

    // The hook undoes this edit, so nothing is left to commit.
    t.write('00-brief.md', 'edited\n')
    expect(await t.commit()).toMatchObject({ ok: true, committed: false })
    expect(t.status()).toBe('')
  })

  it('rejects a hook that edits code and passes on a broken sandbox', async () => {
    hook(path.join(repo, '.git/hooks'), 'pre-commit', 'echo x >> src/built.ts; git add src')
    const t = await startGithubTask()
    const tip = t.tip()
    expect(await t.commit()).toMatchObject({
      ok: false, reason: 'hook-blocked', message: expect.stringContaining('src/built.ts')
    })
    const hooks = passingHooks(() => {
      throw new Error('Hook sandbox failed')
    })
    await expect(t.commit({ hooks })).rejects.toThrow('Hook sandbox failed')
    expect(t.tip()).toBe(tip)
  })
})
