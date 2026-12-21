import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const webSrcDir = __dirname
const webPublicDir = path.resolve(__dirname, '../public')

function walkFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return []
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...walkFiles(full))
    } else if (entry.isFile()) {
      out.push(full)
    }
  }
  return out
}

describe('web/src static security and boundary guards', () => {
  const prodSourceFiles = walkFiles(webSrcDir).filter(
    (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.(ts|tsx)$/.test(f)
  )

  it('contains zero dangerous HTML sinks, node:* imports, or disallowed engine imports', () => {
    expect(prodSourceFiles.length).toBeGreaterThan(10)

    for (const file of prodSourceFiles) {
      const rel = path.relative(webSrcDir, file)
      const content = fs.readFileSync(file, 'utf-8')

      expect(content, `${rel} must not use dangerouslySetInnerHTML`).not.toContain(
        'dangerouslySetInnerHTML'
      )
      expect(content, `${rel} must not use rehype-raw`).not.toContain('rehype-raw')
      expect(content, `${rel} must not import node:*`).not.toMatch(/from\s+['"]node:/)

      // Value imports from src/engine/ may ONLY reference headings
      const engineImports = [...content.matchAll(/import\s+(type\s+)?[\s\S]*?from\s+['"]([^'"]*src\/engine\/[^'"]+)['"]/g)]
      for (const match of engineImports) {
        const isTypeOnly = Boolean(match[1])
        const target = match[2]!
        expect(target, `${rel} must not import src/engine/state or workflows`).not.toMatch(
          /src\/engine\/(state|workflows)/
        )
        if (!isTypeOnly) {
          expect(
            target,
            `${rel} value-imports disallowed engine module: ${target}`
          ).toMatch(/src\/engine\/headings(?:\.ts)?$/)
        }
      }

      // localStorage.setItem allowlist: sf.theme only
      const lsCalls = [...content.matchAll(/localStorage\.setItem\(\s*(['"`])([^'"`]+)\1/g)]
      for (const m of lsCalls) {
        expect(m[2], `${rel} writes disallowed localStorage key ${m[2]}`).toBe('sf.theme')
      }
    }
  })

  it('keeps web/public free of any *.test.* files', () => {
    const publicFiles = walkFiles(webPublicDir)
    const testFiles = publicFiles.filter((f) => /\.test\./.test(path.basename(f)))
    expect(testFiles).toEqual([])
  })
})
