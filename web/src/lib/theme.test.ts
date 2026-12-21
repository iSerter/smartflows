import { describe, expect, it } from 'vitest'
import {
  parseThemePreference,
  readStoredThemePreference,
  resolveTheme,
  writeStoredThemePreference
} from './theme'

describe('theme preference resolution & storage safety', () => {
  it('resolves all preference x systemDark combinations', () => {
    expect(resolveTheme('light', false)).toBe('light')
    expect(resolveTheme('light', true)).toBe('light')
    expect(resolveTheme('dark', false)).toBe('dark')
    expect(resolveTheme('dark', true)).toBe('dark')
    expect(resolveTheme('system', false)).toBe('light')
    expect(resolveTheme('system', true)).toBe('dark')
  })

  it('falls back to system for absent or invalid stored values', () => {
    expect(parseThemePreference(null)).toBe('system')
    expect(parseThemePreference('')).toBe('system')
    expect(parseThemePreference('sepia')).toBe('system')
  })

  it('handles throwing localStorage gracefully', () => {
    const throwingStore = {
      getItem: () => {
        throw new Error('SecurityError')
      },
      setItem: () => {
        throw new Error('QuotaExceededError')
      }
    }
    expect(readStoredThemePreference(throwingStore)).toBe('system')
    expect(() => writeStoredThemePreference('dark', throwingStore)).not.toThrow()
  })
})
