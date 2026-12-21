import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const bootScriptPath = path.resolve(__dirname, '../../public/theme-boot.js')
const bootSource = fs.readFileSync(bootScriptPath, 'utf-8')

function runBootInVm(opts: {
  stored?: string | null
  throwOnStorage?: boolean
  systemDark: boolean
}) {
  const classes = new Set<string>()
  const dataset: Record<string, string> = {}
  const style: Record<string, string> = {}

  const root = {
    classList: {
      add: (c: string) => classes.add(c),
      remove: (c: string) => classes.delete(c),
      contains: (c: string) => classes.has(c)
    },
    dataset,
    style
  }

  const sandbox: Record<string, unknown> = {
    document: { documentElement: root },
    window: {
      localStorage: {
        getItem: () => {
          if (opts.throwOnStorage) throw new Error('Blocked')
          return opts.stored ?? null
        }
      },
      matchMedia: () => ({ matches: opts.systemDark })
    }
  }

  vm.runInNewContext(bootSource, sandbox)
  return { hasDarkClass: classes.has('dark'), dataset, style }
}

describe('web/public/theme-boot.js (node:vm)', () => {
  const matrix: Array<{
    stored: string | null
    systemDark: boolean
    expectedTheme: 'light' | 'dark'
    expectedPref: string
  }> = [
    { stored: 'light', systemDark: false, expectedTheme: 'light', expectedPref: 'light' },
    { stored: 'light', systemDark: true, expectedTheme: 'light', expectedPref: 'light' },
    { stored: 'dark', systemDark: false, expectedTheme: 'dark', expectedPref: 'dark' },
    { stored: 'dark', systemDark: true, expectedTheme: 'dark', expectedPref: 'dark' },
    { stored: 'system', systemDark: false, expectedTheme: 'light', expectedPref: 'system' },
    { stored: 'system', systemDark: true, expectedTheme: 'dark', expectedPref: 'system' }
  ]

  for (const row of matrix) {
    it(`sets ${row.expectedTheme} for pref=${row.stored} and systemDark=${row.systemDark}`, () => {
      const res = runBootInVm({ stored: row.stored, systemDark: row.systemDark })
      expect(res.hasDarkClass).toBe(row.expectedTheme === 'dark')
      expect(res.dataset.theme).toBe(row.expectedTheme)
      expect(res.dataset.themePref).toBe(row.expectedPref)
      expect(res.style.colorScheme).toBe(row.expectedTheme)
    })
  }

  it('defaults to system when storage throws or holds corrupt value', () => {
    const threw = runBootInVm({ throwOnStorage: true, systemDark: true })
    expect(threw.hasDarkClass).toBe(true)
    expect(threw.dataset.theme).toBe('dark')
    expect(threw.dataset.themePref).toBe('system')

    const corrupt = runBootInVm({ stored: 'neon-pink', systemDark: false })
    expect(corrupt.hasDarkClass).toBe(false)
    expect(corrupt.dataset.theme).toBe('light')
    expect(corrupt.dataset.themePref).toBe('system')
  })
})
