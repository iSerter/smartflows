import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const tokensCss = fs.readFileSync(path.resolve(__dirname, './tokens.css'), 'utf-8')

function extractVars(css: string, selector: ':root' | '.dark'): Record<string, string> {
  const escaped = selector.replace('.', '\\.')
  const re = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`, 'm')
  const match = re.exec(css)
  if (!match) throw new Error(`Block ${selector} not found in tokens.css`)
  const vars: Record<string, string> = {}
  for (const line of match[1]!.split('\n')) {
    const m = /^\s*(--[\w-]+)\s*:\s*([^;]+);/.exec(line)
    if (m) vars[m[1]!] = m[2]!.trim()
  }
  return vars
}

function parseHex(hex: string): [number, number, number] {
  const clean = hex.replace(/^#/, '')
  if (clean.length !== 6) throw new Error(`Expected 6-digit hex, got ${hex}`)
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16)
  ]
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHex(hex).map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4)
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex)
  const l2 = relativeLuminance(bgHex)
  const lighter = Math.max(l1, l2)
  const darker = Math.min(l1, l2)
  return (lighter + 0.05) / (darker + 0.05)
}

describe('tokens.css WCAG 2.1 AA contrast gate', () => {
  for (const theme of [':root', '.dark'] as const) {
    it(`meets >= 4.5:1 text contrast and >= 3:1 UI/focus contrast in ${theme}`, () => {
      const v = extractVars(tokensCss, theme)
      const surfaces = ['--sf-canvas', '--sf-surface', '--sf-surface-subtle'] as const
      const textTokens = ['--sf-fg', '--sf-fg-secondary', '--sf-fg-muted'] as const

      for (const bg of surfaces) {
        for (const fg of textTokens) {
          const ratio = contrastRatio(v[fg]!, v[bg]!)
          expect(ratio, `${theme} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5)
        }
        // Accent links on all surfaces
        expect(
          contrastRatio(v['--sf-accent-link']!, v[bg]!),
          `${theme} --sf-accent-link on ${bg}`
        ).toBeGreaterThanOrEqual(4.5)
      }

      // Accent button text
      expect(
        contrastRatio(v['--sf-accent-fg']!, v['--sf-accent']!),
        `${theme} --sf-accent-fg on --sf-accent`
      ).toBeGreaterThanOrEqual(4.5)

      // Diff pairs
      expect(
        contrastRatio(v['--sf-diff-add-fg']!, v['--sf-diff-add-bg']!),
        `${theme} diff-add`
      ).toBeGreaterThanOrEqual(4.5)
      expect(
        contrastRatio(v['--sf-diff-del-fg']!, v['--sf-diff-del-bg']!),
        `${theme} diff-del`
      ).toBeGreaterThanOrEqual(4.5)

      // Semantic badge pairs
      for (const sem of ['attention', 'danger', 'success', 'info', 'human'] as const) {
        expect(
          contrastRatio(v[`--sf-${sem}-fg`]!, v[`--sf-${sem}-bg`]!),
          `${theme} ${sem} badge`
        ).toBeGreaterThanOrEqual(4.5)
      }

      // Code block pair
      expect(
        contrastRatio(v['--sf-code-fg']!, v['--sf-code-bg']!),
        `${theme} code`
      ).toBeGreaterThanOrEqual(4.5)

      // >= 3:1 UI & focus ring contrast on canvas & surface
      for (const bg of ['--sf-canvas', '--sf-surface'] as const) {
        expect(
          contrastRatio(v['--sf-focus-ring']!, v[bg]!),
          `${theme} focus-ring on ${bg}`
        ).toBeGreaterThanOrEqual(3.0)
        expect(
          contrastRatio(v['--sf-border-strong']!, v[bg]!),
          `${theme} border-strong on ${bg}`
        ).toBeGreaterThanOrEqual(3.0)
      }
    })
  }
})
