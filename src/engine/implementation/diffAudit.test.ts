import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { DiffAuditResultSchema } from '../../schemas/implementation'
import {
  auditDiff,
  isProtectedPath,
  matchPathGlob,
  parseRawDiff,
  type AuditDiffInput,
  type RawDiffEntry
} from './diffAudit'

const ZERO = '0'.repeat(40)
const SHA = 'a'.repeat(40)

function entry(filePath: string, over: Partial<RawDiffEntry> = {}): RawDiffEntry {
  return {
    path: filePath,
    status: 'M',
    oldMode: '100644',
    newMode: '100644',
    oldSha: SHA,
    newSha: SHA,
    ...over
  }
}

function audit(entries: Array<RawDiffEntry | string>, over: Partial<AuditDiffInput> = {}) {
  const result = auditDiff({
    entries: entries.map((e) => (typeof e === 'string' ? entry(e) : e)),
    subtask: { id: 'T01', ownedPaths: ['src/a/**'] },
    config: {
      tasksDir: 'tasks',
      implementation: { integration: { hotFiles: ['pnpm-lock.yaml', '**/package.json'] } }
    },
    trackedHooksDir: null,
    readSymlinkTarget: () => null,
    acknowledgements: [],
    ...over
  })
  expect(DiffAuditResultSchema.parse(result)).toEqual(result)
  return result
}

describe('matchPathGlob', () => {
  it.each<[string, string, boolean]>([
    ['src/a.ts', 'src/a.ts', true],
    ['./src/a.ts', 'src/a.ts', true],
    ['src/a.ts', 'src/a.tsx', false],
    ['src/a.ts', 'lib/src/a.ts', false],
    ['src/a.ts', 'src/A.ts', false],
    ['src/axts', 'src/a.ts', false],
    ['src/?.ts', 'src/é.ts', true],
    ['src/?.ts', 'src/ab.ts', false],
    ['src?a', 'src/a', false],
    ['src/*', 'src/.env', true],
    ['src/*', 'src/a/b', false],
    ['src/*.test.ts', 'src/a.b.test.ts', true],
    ['src/**', 'src/a/b/c', true],
    ['src/**', 'src', false],
    ['src/**', 'srcs/a', false],
    ['src/', 'src/a/b', true],
    ['src/', 'src', false],
    ['src', 'src/a', false],
    ['**', 'a/b', true],
    ['**/package.json', 'package.json', true],
    ['**/package.json', 'packages/a/package.json', true],
    ['**/package.json', 'my-package.json', false],
    ['src/**/x.ts', 'src/x.ts', true],
    ['src/**/x.ts', 'src/a/b/x.ts', true],
    ['a/**/b/**/c', 'a/b/x/b/y/c', true],
    ['src/{a,b}.ts', 'src/b.ts', true],
    ['src/{a,b/{c,d}}/x', 'src/b/d/x', true],
    ['src/{a,b}.ts', 'src/c.ts', false],
    ['src/{a}.ts', 'src/{a}.ts', true],
    ['src/{a', 'src/{a', true],
    ['app/[id]/(x)/page.tsx', 'app/[id]/(x)/page.tsx', true],
    ['app/[id]/page.tsx', 'app/i/page.tsx', false],
    ['my dir/*', 'my dir/a\nb', true]
  ])('%s vs %s is %s', (pattern, target, expected) => {
    expect(matchPathGlob(pattern, target)).toBe(expected)
  })

  it.each(['/etc/passwd', 'C:\\x', '../a', 'src/../a', '{a,/b}', 'x/{..,a}', '', './'])(
    'rejects %j',
    (pattern) => {
      expect(() => matchPathGlob(pattern, 'a')).toThrow(/Invalid path pattern/)
    }
  )

  it('stays fast on hostile patterns', () => {
    expect(matchPathGlob(`${'*a'.repeat(200)}b`, 'a'.repeat(4000))).toBe(false)
    expect(matchPathGlob(`${'**/a/'.repeat(100)}b`, 'a/'.repeat(1000) + 'c')).toBe(false)
    expect(() => matchPathGlob('{a,b}'.repeat(30), 'a')).toThrow(/too many/)
  })
})

describe('parseRawDiff', () => {
  it('reads real git output with renames, deletes, modes and odd names', () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-diffaudit-'))
    const git = (...args: string[]) =>
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo })
    try {
      git('init', '-q')
      fs.writeFileSync(path.join(repo, 'old.ts'), 'same content\n')
      fs.writeFileSync(path.join(repo, 'run.sh'), 'x\n')
      git('add', '-A')
      git('-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'init')
      fs.renameSync(path.join(repo, 'old.ts'), path.join(repo, 'new name.ts'))
      fs.writeFileSync(path.join(repo, 'a\nb'), 'n\n')
      fs.symlinkSync('run.sh', path.join(repo, 'link'))
      fs.chmodSync(path.join(repo, 'run.sh'), 0o755)
      git('add', '-A')
      const entries = parseRawDiff(git('diff', '--cached', '--raw', '-z', '--no-renames', 'HEAD'))
      const summary = Object.fromEntries(
        entries.map((e) => [e.path, `${e.status} ${e.oldMode} ${e.newMode}`])
      )
      expect(summary).toEqual({
        'a\nb': 'A 000000 100644',
        link: 'A 000000 120000',
        'new name.ts': 'A 000000 100644',
        'old.ts': 'D 100644 000000',
        'run.sh': 'M 100644 100755'
      })
    } finally {
      fs.rmSync(repo, { recursive: true, force: true })
    }
  })

  it('accepts an empty diff and rejects renames and truncated input', () => {
    expect(parseRawDiff('')).toEqual([])
    const head = `:100644 100644 ${SHA} ${SHA}`
    expect(() => parseRawDiff(`${head} R100\0a\0b\0`)).toThrow()
    expect(() => parseRawDiff(`${head} R100\0a\0`)).toThrow()
    expect(() => parseRawDiff(`${head} M\0a`)).toThrow(/Truncated/)
    expect(() => parseRawDiff(`${head} M\0`)).toThrow(/Truncated/)
  })
})

describe('auditDiff', () => {
  it('passes owned and hot files and reports nothing to repair', () => {
    const res = audit(['src/a/z.ts', 'src/a/b.ts', 'package.json', 'web/package.json'])
    expect(res).toMatchObject({
      ok: true,
      owned: ['src/a/b.ts', 'src/a/z.ts'],
      hot: ['package.json', 'web/package.json'],
      reason: null,
      repairMessage: null
    })
  })

  it('classifies an owned hot file as owned', () => {
    const res = audit(['package.json'], { subtask: { id: 'T01', ownedPaths: ['package.json'] } })
    expect(res).toMatchObject({ ok: true, owned: ['package.json'], hot: [] })
  })

  it.each<[string, RawDiffEntry]>([
    ['tasksDir', entry('tasks/x/data/manifest.json')],
    ['tasksDir replaced by a symlink', entry('tasks', { newMode: '120000' })],
    ['.git segment', entry('src/a/.git/config')],
    ['.GIT segment', entry('src/a/.GIT/config')],
    ['added submodule', entry('src/a/sub', { newMode: '160000' })],
    ['removed submodule', entry('src/a/sub', { oldMode: '160000', newMode: '000000' })]
  ])('forbids %s even when owned', (_name, e) => {
    const res = audit([e], { subtask: { id: 'T01', ownedPaths: ['**'] } })
    expect(res).toMatchObject({ ok: false, forbidden: [e.path], owned: [], outOfScope: [] })
    expect(res.reason).toBe('scope-violation')
  })

  it('honours a nested tasksDir', () => {
    const config = { tasksDir: './docs/tasks/', implementation: { integration: { hotFiles: [] } } }
    const subtask = { id: 'T01', ownedPaths: ['**'] }
    const res = audit(['docs/tasks/a', 'docs', 'docs/tasks2/a'], { config, subtask })
    expect(res.forbidden).toEqual(['docs', 'docs/tasks/a'])
    expect(res.owned).toEqual(['docs/tasks2/a'])
  })

  it.each<[string | null, boolean]>([
    ['b.ts', true],
    ['../../README.md', true],
    ['./x/y', true],
    ['../../..', false],
    ['../../../x', false],
    ['/etc/passwd', false],
    ['dir/../../x', false],
    ['../../.git/hooks', false],
    [null, false]
  ])('symlink src/a/link to %s allowed: %s', (target, ok) => {
    const link = entry('src/a/link', { status: 'A', oldMode: '000000', newMode: '120000' })
    expect(audit([link], { readSymlinkTarget: () => target }).ok).toBe(ok)
  })

  it('does not resolve a deleted symlink', () => {
    const gone = entry('src/a/link', { status: 'D', oldMode: '120000', newMode: '000000' })
    expect(audit([gone]).ok).toBe(true)
  })

  it('needs both ownership and an acknowledgement for protected paths', () => {
    const file = '.github/workflows/ci.yml'
    const subtask = { id: 'T01', ownedPaths: [file] }
    const waiting = audit([file], { subtask })
    expect(waiting).toMatchObject({
      ok: false,
      protected: [file],
      unacknowledgedProtected: [file],
      owned: [],
      outOfScope: [],
      reason: 'protected-path'
    })
    expect(waiting.repairMessage).toContain(file)

    const other = [
      { subtaskId: 'T02', path: file },
      { subtaskId: 'T01', path: '.github/workflows/other.yml' }
    ]
    expect(audit([file], { subtask, acknowledgements: other }).ok).toBe(false)

    const acknowledgements = [{ subtaskId: 'T01', path: file }]
    expect(audit([file], { subtask, acknowledgements })).toMatchObject({
      ok: true,
      protected: [file],
      unacknowledgedProtected: []
    })
    expect(audit([file], { acknowledgements })).toMatchObject({
      ok: false,
      protected: [file],
      unacknowledgedProtected: [],
      outOfScope: [file],
      reason: 'scope-violation'
    })
  })

  it('prefers scope-violation when both problems occur', () => {
    const res = audit(['CLAUDE.md', 'other.ts'], { subtask: { id: 'T01', ownedPaths: ['CLAUDE.md'] } })
    expect(res.reason).toBe('scope-violation')
    expect(res.unacknowledgedProtected).toEqual(['CLAUDE.md'])
    expect(res.repairMessage).toContain('- other.ts')
  })

  it('accepts an explicit owned-path union', () => {
    expect(audit(['src/b/x.ts']).ok).toBe(false)
    expect(audit(['src/b/x.ts'], { ownedPaths: ['src/a/**', 'src/b/**'] }).ok).toBe(true)
  })

  it('writes a deterministic message that a file name cannot forge', () => {
    const a = audit(['z.ts', 'a.ts', 'x\n- ok.ts'])
    expect(a).toEqual(audit(['x\n- ok.ts', 'a.ts', 'z.ts', 'a.ts']))
    expect(a.repairMessage).toBe(
      [
        'The change touches paths this subtask may not modify. Revert every path listed below and keep the rest of the work.',
        '',
        'Outside the paths this subtask owns:',
        '- a.ts',
        '- "x\\n- ok.ts"',
        '- z.ts'
      ].join('\n')
    )
  })

  it('never matches an invalid owned pattern and names it', () => {
    const res = audit(['a.ts'], { subtask: { id: 'T01', ownedPaths: ['/a.ts'] } })
    expect(res.ok).toBe(false)
    expect(res.repairMessage).toContain('- /a.ts')
  })

  it('judges a rename as a delete plus an add', () => {
    const res = audit([
      entry('lib/x.ts', { status: 'D', newMode: '000000', newSha: ZERO }),
      entry('src/a/x.ts', { status: 'A', oldMode: '000000', oldSha: ZERO })
    ])
    expect(res).toMatchObject({ owned: ['src/a/x.ts'], outOfScope: ['lib/x.ts'] })
  })
})

describe('isProtectedPath', () => {
  it.each<[string, string | null, boolean]>([
    ['.husky/pre-commit', null, true],
    ['.claude', null, true],
    ['.github', null, true],
    ['.github/CODEOWNERS', null, false],
    ['claude.md', null, true],
    ['docs/readme.md', null, false],
    ['.githooks/pre-commit', '.githooks', true],
    ['.githooks/pre-commit', './.githooks/', true],
    ['githooks/pre-commit', '.githooks', false],
    ['.githooks/pre-commit', null, false]
  ])('%s with hooks dir %s is %s', (target, hooksDir, expected) => {
    expect(isProtectedPath(target, hooksDir)).toBe(expected)
  })
})
