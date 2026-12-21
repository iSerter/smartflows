import { useCallback, useEffect, useState } from 'react'

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

export const THEME_STORAGE_KEY = 'sf.theme'

export function parseThemePreference(raw: string | null | undefined): ThemePreference {
  if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  return 'system'
}

export function resolveTheme(pref: ThemePreference, systemDark: boolean): ResolvedTheme {
  if (pref === 'system') return systemDark ? 'dark' : 'light'
  return pref
}

export function readStoredThemePreference(storage?: Pick<Storage, 'getItem'>): ThemePreference {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    if (!store) return 'system'
    return parseThemePreference(store.getItem(THEME_STORAGE_KEY))
  } catch {
    return 'system'
  }
}

export function writeStoredThemePreference(
  pref: ThemePreference,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.localStorage : undefined)
    store?.setItem(THEME_STORAGE_KEY, pref)
  } catch {
    /* keep preference in memory when storage is unavailable */
  }
}

function getSystemDark(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches
  } catch {
    return false
  }
}

export function applyThemeToDocument(pref: ThemePreference, resolved: ResolvedTheme, suppressTransition = false): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (suppressTransition) {
    root.classList.add('sf-theme-switching')
  }
  root.classList.toggle('dark', resolved === 'dark')
  root.dataset.theme = resolved
  root.dataset.themePref = pref
  root.style.colorScheme = resolved

  if (suppressTransition && typeof requestAnimationFrame !== 'undefined') {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        root.classList.remove('sf-theme-switching')
      })
    })
  }
}

export function useTheme(): {
  preference: ThemePreference
  resolved: ResolvedTheme
  setPreference: (next: ThemePreference) => void
} {
  const [preference, setPreferenceState] = useState<ThemePreference>(() =>
    readStoredThemePreference()
  )
  const [systemDark, setSystemDark] = useState<boolean>(() => getSystemDark())

  const resolved = resolveTheme(preference, systemDark)

  // Apply on change
  useEffect(() => {
    applyThemeToDocument(preference, resolved, false)
  }, [preference, resolved])

  // Listen to OS media query ONLY when in system mode
  useEffect(() => {
    if (preference !== 'system' || typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    setSystemDark(mq.matches)
    const onChange = (ev: MediaQueryListEvent) => {
      setSystemDark(ev.matches)
    }
    mq.addEventListener('change', onChange)
    return () => mq.removeEventListener('change', onChange)
  }, [preference])

  // Sync across tabs via storage event
  useEffect(() => {
    if (typeof window === 'undefined') return
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === THEME_STORAGE_KEY) {
        setPreferenceState(parseThemePreference(ev.newValue))
      }
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  const setPreference = useCallback((next: ThemePreference) => {
    writeStoredThemePreference(next)
    const nextSys = getSystemDark()
    setSystemDark(nextSys)
    const nextResolved = resolveTheme(next, nextSys)
    applyThemeToDocument(next, nextResolved, true)
    setPreferenceState(next)
  }, [])

  return { preference, resolved, setPreference }
}
