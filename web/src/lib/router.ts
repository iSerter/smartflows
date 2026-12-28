import { useSyncExternalStore } from 'react'

export type TaskViewMode = 'read' | 'compare' | 'diff' | 'edit'
export type DiffLayoutMode = 'unified' | 'split'
export type InspectorTabId = 'outline' | 'findings' | 'notes' | 'info'
export type SettingsTabId =
  | 'doctor'
  | 'workflows'
  | 'agents'
  | 'planning'
  | 'passes'
  | 'implementation'
  | 'safety'
  | 'github'
  | 'json'

export type Route =
  | {
      kind: 'home'
      projectId: string
      runsOpen?: boolean
    }
  | {
      kind: 'task'
      projectId: string
      slug: string
      clarify?: boolean
      doc?: string
      cmp?: string
      mode?: TaskViewMode
      diff?: DiffLayoutMode
      h?: string
      inspector?: InspectorTabId
      runsOpen?: boolean
    }
  | {
      kind: 'runs'
      projectId: string
    }
  | {
      kind: 'settings'
      projectId: string
      tab?: SettingsTabId
      runsOpen?: boolean
    }

const DOC_KEY_RE = /^[\w:.\-\/@]+$/
const VALID_MODES = new Set<TaskViewMode>(['read', 'compare', 'diff', 'edit'])
const VALID_DIFFS = new Set<DiffLayoutMode>(['unified', 'split'])
const VALID_INSPECTOR_TABS = new Set<InspectorTabId>(['outline', 'findings', 'notes', 'info'])
const VALID_SETTINGS_TABS = new Set<SettingsTabId>([
  'doctor',
  'workflows',
  'agents',
  'planning',
  'passes',
  'implementation',
  'safety',
  'github',
  'json'
])

function safeDecode(seg: string): string | null {
  try {
    return decodeURIComponent(seg)
  } catch {
    return null
  }
}

export function isValidDocKey(key: string | null | undefined): key is string {
  return Boolean(key && DOC_KEY_RE.test(key))
}

export function parseRoute(hash: string): Route | null {
  if (!hash || !hash.startsWith('#/')) return null
  const body = hash.slice(2)
  const qIdx = body.indexOf('?')
  const pathPart = qIdx >= 0 ? body.slice(0, qIdx) : body
  const queryPart = qIdx >= 0 ? body.slice(qIdx + 1) : ''

  const rawSegments = pathPart.split('/').filter((s) => s.length > 0)
  if (rawSegments.length < 2 || rawSegments[0] !== 'p') return null

  const projectId = safeDecode(rawSegments[1]!)
  if (!projectId) return null

  const params = new URLSearchParams(queryPart)
  const runsOpen = params.get('runs') === '1' ? true : undefined

  // #/p/:projectId or #/p/:projectId/inbox
  if (rawSegments.length === 2 || (rawSegments.length === 3 && rawSegments[2] === 'inbox')) {
    return {
      kind: 'home',
      projectId,
      ...(runsOpen ? { runsOpen } : {})
    }
  }

  // #/p/:projectId/runs
  if (rawSegments.length === 3 && rawSegments[2] === 'runs') {
    return { kind: 'runs', projectId }
  }

  // #/p/:projectId/settings
  if (rawSegments.length === 3 && rawSegments[2] === 'settings') {
    const rawTab = params.get('tab') as SettingsTabId | null
    const tab = rawTab && VALID_SETTINGS_TABS.has(rawTab) ? rawTab : undefined
    return {
      kind: 'settings',
      projectId,
      ...(tab ? { tab } : {}),
      ...(runsOpen ? { runsOpen } : {})
    }
  }

  // #/p/:projectId/t/:slug[/clarify]
  if (rawSegments[2] === 't' && (rawSegments.length === 4 || (rawSegments.length === 5 && rawSegments[4] === 'clarify'))) {
    const slug = safeDecode(rawSegments[3]!)
    if (!slug) return null
    const clarify = rawSegments.length === 5 ? true : undefined
    const rawDoc = params.get('doc')
    const rawCmp = params.get('cmp')
    const rawMode = params.get('mode') as TaskViewMode | null
    const rawDiff = params.get('diff') as DiffLayoutMode | null
    const rawH = params.get('h')
    const rawInspector = params.get('inspector') as InspectorTabId | null

    return {
      kind: 'task',
      projectId,
      slug,
      ...(clarify ? { clarify } : {}),
      ...(isValidDocKey(rawDoc) ? { doc: rawDoc } : {}),
      ...(isValidDocKey(rawCmp) ? { cmp: rawCmp } : {}),
      ...(rawMode && VALID_MODES.has(rawMode) ? { mode: rawMode } : {}),
      ...(rawDiff && VALID_DIFFS.has(rawDiff) ? { diff: rawDiff } : {}),
      ...(rawH && rawH.trim() ? { h: rawH } : {}),
      ...(rawInspector && VALID_INSPECTOR_TABS.has(rawInspector)
        ? { inspector: rawInspector }
        : {}),
      ...(runsOpen ? { runsOpen } : {})
    }
  }

  return null
}

export function formatRoute(route: Route): string {
  const pid = encodeURIComponent(route.projectId)
  const params = new URLSearchParams()

  if (route.kind === 'home') {
    if (route.runsOpen) params.set('runs', '1')
    const qs = params.toString()
    return `#/p/${pid}${qs ? `?${qs}` : ''}`
  }

  if (route.kind === 'runs') {
    return `#/p/${pid}/runs`
  }

  if (route.kind === 'settings') {
    if (route.tab) params.set('tab', route.tab)
    if (route.runsOpen) params.set('runs', '1')
    const qs = params.toString()
    return `#/p/${pid}/settings${qs ? `?${qs}` : ''}`
  }

  const slug = encodeURIComponent(route.slug)
  const suffix = route.clarify ? '/clarify' : ''
  if (route.doc && isValidDocKey(route.doc)) params.set('doc', route.doc)
  if (route.cmp && isValidDocKey(route.cmp)) params.set('cmp', route.cmp)
  if (route.mode && VALID_MODES.has(route.mode)) params.set('mode', route.mode)
  if (route.diff && VALID_DIFFS.has(route.diff)) params.set('diff', route.diff)
  if (route.h && route.h.trim()) params.set('h', route.h)
  if (route.inspector && VALID_INSPECTOR_TABS.has(route.inspector)) {
    params.set('inspector', route.inspector)
  }
  if (route.runsOpen) params.set('runs', '1')

  const qs = params.toString()
  return `#/p/${pid}/t/${slug}${suffix}${qs ? `?${qs}` : ''}`
}

const listeners = new Set<() => void>()

function notifyHashListeners(): void {
  for (const fn of listeners) fn()
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', notifyHashListeners)
  window.addEventListener('popstate', notifyHashListeners)
}

function subscribeHash(callback: () => void): () => void {
  listeners.add(callback)
  return () => {
    listeners.delete(callback)
  }
}

function getHashSnapshot(): string {
  return typeof window === 'undefined' ? '' : window.location.hash
}

export function navigate(route: Route, opts?: { replace?: boolean }): void {
  if (typeof window === 'undefined') return
  const nextHash = formatRoute(route)
  if (window.location.hash === nextHash) return
  if (opts?.replace) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search + nextHash)
    notifyHashListeners()
  } else {
    window.location.hash = nextHash
  }
}

export type RoutePatch = Partial<Omit<Extract<Route, { kind: 'task' }>, 'kind'>> & {
  kind?: Route['kind']
  tab?: SettingsTabId
}

/** Fields that are left out are not compared. */
export interface ExpectedRoute {
  projectId: string
  kind?: Route['kind']
  slug?: string
}

function currentRouteIf(expected: ExpectedRoute): Route | null {
  const current = parseRoute(getHashSnapshot())
  if (!current || current.projectId !== expected.projectId) return null
  if (expected.kind && current.kind !== expected.kind) return null
  if (expected.slug && (current.kind !== 'task' || current.slug !== expected.slug)) return null
  return current
}

export function isAtRoute(expected: ExpectedRoute): boolean {
  return currentRouteIf(expected) !== null
}

/**
 * Changes parts of the current URL. Does nothing if the user is no longer at `expected`, so
 * code that has waited for something cannot pull them back.
 */
export function patchRoute(
  expected: ExpectedRoute,
  patch: RoutePatch,
  opts: { replace: boolean } = { replace: true }
): void {
  const current = currentRouteIf(expected)
  if (current) navigate({ ...current, ...patch } as Route, opts)
}

export function useHash(): string {
  return useSyncExternalStore(subscribeHash, getHashSnapshot, () => '')
}

export function useRoute(): Route | null {
  const hash = useHash()
  return parseRoute(hash)
}
