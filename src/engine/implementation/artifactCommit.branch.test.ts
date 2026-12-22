import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { LandingLockToken } from './contracts'
import { BRANCH, SLUG, commitOnTop, passingHooks, startGithubTask } from './testing/artifactFixture'
import { installHookFixture, put, sh, tmp } from './testing/hookFixture'

installHookFixture()

describe('commitTaskArtifacts and a moving branch', () => {
  it('keeps an edit made while the hooks ran', async () => {
    const t = await startGithubTask()
    const hooks = passingHooks(async (treeSha) => {
      t.write('00-brief.md', 'user edit\n')
      const other = (await t.git.listTree(treeSha)).get('src/built.ts')!
      return t.git.editTree(treeSha, () => [['tasks/demo/00-brief.md', other]])
    })
    expect(await t.commit({ hooks })).toMatchObject({ ok: true, committed: true })
    expect(sh(['show', `${BRANCH}:tasks/demo/00-brief.md`])).toBe('built')
    expect(fs.readFileSync(path.join(t.taskDir, '00-brief.md'), 'utf-8')).toBe('user edit\n')
    expect(t.status()).toBe('M tasks/demo/00-brief.md')
  })

  it('retries on top of new commits and stops when history was rewritten', async () => {
    const t = await startGithubTask()
    const before = t.tip()
    let calls = 0
    const added = await commitOnTop(t.git, before)
    const move = passingHooks(() => {
      if (++calls === 1) sh(['update-ref', t.target.ref, added])
    })
    expect(await t.commit({ hooks: move })).toMatchObject({ ok: true, committed: true })
    expect(calls).toBe(2)
    expect(sh(['log', '--format=%s', `${before}..${BRANCH}`]).split('\n')).toEqual([
      'smartflows(demo): update', 'add docs.md'
    ])
    expect(fs.existsSync(path.join(t.dir, 'docs.md'))).toBe(true)
    expect(t.status()).toBe('')

    t.write('more.md', 'x')
    const rewrite = passingHooks(() => void sh(['update-ref', t.target.ref, t.target.baseSha]))
    expect(await t.commit({ hooks: rewrite })).toMatchObject({ ok: false, reason: 'branch-diverged' })
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'branch-diverged' })
    expect(t.tip()).toBe(t.target.baseSha)
  })

  it('refreshes the index when a crash came right after the branch moved', async () => {
    const t = await startGithubTask()
    const index = sh(['rev-parse', '--path-format=absolute', '--git-path', 'index'], t.dir)
    fs.copyFileSync(index, path.join(tmp, 'index'))
    await t.commit()
    fs.copyFileSync(path.join(tmp, 'index'), index)
    expect(t.status()).not.toBe('')
    expect(await t.commit()).toMatchObject({ ok: true, committed: false })
    expect(t.status()).toBe('')
  })

  it('stops for an unfinished merge, edited code, another branch and a failed signature', async () => {
    const t = await startGithubTask()
    const tip = t.tip()
    const mergeHead = sh(['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD'], t.dir)
    fs.writeFileSync(mergeHead, `${tip}\n`)
    expect(await t.commit()).toMatchObject({ ok: false, operation: 'merge' })
    fs.rmSync(mergeHead)

    put(path.join(t.dir, 'src/built.ts'), 'edited\n')
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'branch-diverged' })
    put(path.join(t.dir, 'src/built.ts'), 'built\n')

    t.plain(['checkout', '-q', '-b', 'elsewhere'])
    expect(await t.commit()).toMatchObject({
      ok: false, message: expect.stringContaining('checked out')
    })
    t.plain(['checkout', '-q', BRANCH])

    sh(['config', 'commit.gpgSign', 'true'])
    sh(['config', 'gpg.program', '/usr/bin/false'])
    expect(await t.commit()).toMatchObject({ ok: false, reason: 'hook-blocked' })
    expect(t.tip()).toBe(tip)
  })

  it('needs the landing lock of this task, until the end', async () => {
    const t = await startGithubTask()
    const token = (slug: string, isHeld: () => boolean): LandingLockToken => ({ slug, isHeld })
    await expect(t.commit({ token: token('other', () => true) })).rejects.toThrow('not held')
    await expect(t.commit({ token: token(SLUG, () => false) })).rejects.toThrow('not held')
    let held = true
    const hooks = passingHooks(() => void (held = false))
    await expect(t.commit({ token: token(SLUG, () => held), hooks })).rejects.toThrow('not held')
    expect(t.tip()).toBe(t.target.tipSha)
  })
})
