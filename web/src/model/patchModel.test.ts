import { describe, expect, it } from 'vitest'
import { computeDiffModel } from './diffModel'
import { parsePatch } from './patchModel'

describe('parsePatch', () => {
  it('keeps the real line numbers across hunks', () => {
    const [file] = parsePatch(
      [
        'diff --git a/src/a.ts b/src/a.ts',
        'index 111..222 100644',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,2 +1,3 @@',
        ' one',
        '+one and a half',
        ' two',
        '@@ -40,2 +41,2 @@ function x() {',
        '--- not a header',
        '+++ not a header either',
        ' forty-one',
        ''
      ].join('\n')
    )
    expect(file).toMatchObject({ path: 'src/a.ts', change: 'modified', withoutLines: false })
    expect(file!.oldText.split('\n')[39]).toBe('-- not a header')
    expect(file!.newText.split('\n')[40]).toBe('++ not a header either')
    expect(computeDiffModel(file!.oldText, file!.newText)).toMatchObject({ addedLines: 2, removedLines: 1 })
  })

  it('reads new, deleted, renamed, binary and unusual files', () => {
    const files = parsePatch(
      [
        'diff --git a/new file.txt b/new file.txt',
        'new file mode 100644',
        '--- /dev/null',
        '+++ b/new file.txt\t',
        '@@ -0,0 +1 @@',
        '+hello',
        '\\ No newline at end of file',
        'diff --git a/gone.txt b/gone.txt',
        'deleted file mode 100644',
        '--- a/gone.txt',
        '+++ /dev/null',
        '@@ -1 +0,0 @@',
        '-bye',
        'diff --git a/old.ts b/moved.ts',
        'similarity index 100%',
        'rename from old.ts',
        'rename to moved.ts',
        'diff --git a/logo.png b/logo.png',
        'Binary files a/logo.png and b/logo.png differ',
        'diff --git "a/caf\\303\\251.ts" "b/caf\\303\\251.ts"',
        '--- "a/caf\\303\\251.ts"',
        '+++ "b/caf\\303\\251.ts"',
        '@@ -1 +1 @@',
        '-a',
        '+b'
      ].join('\n')
    )
    expect(files.map(({ path, change, withoutLines }) => [path, change, withoutLines])).toEqual([
      ['new file.txt', 'added', false],
      ['gone.txt', 'deleted', false],
      ['moved.ts', 'renamed', true],
      ['logo.png', 'modified', true],
      ['café.ts', 'modified', false]
    ])
    expect(files[0]).toMatchObject({ oldText: '', newText: 'hello\n' })
    expect(files[2]!.previousPath).toBe('old.ts')
  })

  it('survives a patch that was cut at the size cap', () => {
    const [file] = parsePatch('diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1,9 +1,9 @@\n one\n-tw')
    expect(file).toMatchObject({ oldText: 'one\ntw\n', newText: 'one\n' })
    expect(parsePatch('')).toEqual([])
  })
})
