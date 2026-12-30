import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { version } from '../package.json'

/** Set by `tsup.config.ts`. Absent when running from source. */
declare const __SMARTFLOWS_BUILD_ID__: string | undefined

/** Folders that hold only fixtures and helpers of tests. */
const TEST_DIRS = new Set(['testing', '__tests__'])
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/

/** Paths relative to `root`, with `/`. Dot files are left out, because they differ by machine. */
function sourceFiles(root: string, dir = ''): string[] {
  return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((entry) => {
    const relative = dir ? `${dir}/${entry.name}` : entry.name
    if (entry.name.startsWith('.')) return []
    if (entry.isDirectory()) return TEST_DIRS.has(entry.name) ? [] : sourceFiles(root, relative)
    return TEST_FILE.test(entry.name) ? [] : [relative]
  })
}

/** A hash of the content of all non-test files under `srcDir`. */
export function computeBuildId(srcDir: string): string {
  const hash = createHash('sha256')
  // The default sort compares code units, so it does not depend on the locale.
  for (const file of sourceFiles(srcDir).sort()) {
    // A checkout may convert line endings.
    const content = fs.readFileSync(path.join(srcDir, file), 'utf-8').replace(/\r\n/g, '\n')
    hash.update(`${file}\0${createHash('sha256').update(content).digest('hex')}\n`)
  }
  return hash.digest('hex').slice(0, 16)
}

export { version }

export const buildId: string =
  typeof __SMARTFLOWS_BUILD_ID__ === 'string'
    ? __SMARTFLOWS_BUILD_ID__
    : computeBuildId(path.dirname(fileURLToPath(import.meta.url)))
