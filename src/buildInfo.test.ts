import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { buildId, computeBuildId, version } from './buildInfo'

const dirs: string[] = []
afterEach(() => {
  dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true }))
})

function tree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-build-id-'))
  dirs.push(root)
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), content)
  }
  return root
}

const base = { 'a.ts': 'a\n', 'sub/b.ts': 'b\n' }

describe('build info', () => {
  it('takes the version from package.json', () => {
    const pkg = fileURLToPath(new URL('../package.json', import.meta.url))
    expect(version).toBe(JSON.parse(fs.readFileSync(pkg, 'utf-8')).version)
  })

  it('computes the ID of this source tree when running from source', () => {
    expect(buildId).toBe(computeBuildId(path.dirname(fileURLToPath(import.meta.url))))
    expect(buildId).toMatch(/^[0-9a-f]{16}$/)
  })

  it('depends only on names and content, not on the place, order or line endings', () => {
    const id = computeBuildId(tree(base))
    expect(computeBuildId(tree({ 'sub/b.ts': 'b\r\n', 'a.ts': 'a\r\n' }))).toBe(id)
  })

  it('ignores tests, test helpers and dot files', () => {
    const extra = {
      'a.test.ts': 'x',
      'sub/c.test.tsx': 'x',
      'sub/testing/fixtures.ts': 'x',
      '.DS_Store': 'x'
    }
    expect(computeBuildId(tree({ ...base, ...extra }))).toBe(computeBuildId(tree(base)))
  })

  it('changes with the content, a name or a new file', () => {
    const id = computeBuildId(tree(base))
    expect(computeBuildId(tree({ ...base, 'a.ts': 'changed\n' }))).not.toBe(id)
    expect(computeBuildId(tree({ 'c.ts': 'a\n', 'sub/b.ts': 'b\n' }))).not.toBe(id)
    expect(computeBuildId(tree({ ...base, 'new.ts': '' }))).not.toBe(id)
  })
})
