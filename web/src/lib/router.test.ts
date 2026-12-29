import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatRoute, parseRoute, patchRoute, type Route } from './router'

describe('hash router parseRoute / formatRoute', () => {
  it('round-trips every route shape cleanly', () => {
    const cases: Route[] = [
      { kind: 'home', projectId: 'proj-1' },
      { kind: 'home', projectId: 'proj-1', runsOpen: true },
      { kind: 'runs', projectId: 'proj-1' },
      { kind: 'settings', projectId: 'proj-1', tab: 'workflows' },
      { kind: 'settings', projectId: 'proj-1', tab: 'passes' },
      { kind: 'settings', projectId: 'proj-1', tab: 'implementation' },
      { kind: 'settings', projectId: 'proj-1', tab: 'github' },
      {
        kind: 'task',
        projectId: 'proj-1',
        slug: '02-web-ui-revamp',
        doc: 'master',
        cmp: 'prop:P01',
        mode: 'compare',
        diff: 'split',
        h: 'Proposed Architecture & Data Flow',
        inspector: 'findings',
        runsOpen: true
      },
      {
        kind: 'task',
        projectId: 'proj-1',
        slug: '02-web-ui-revamp',
        clarify: true
      }
    ]

    for (const r of cases) {
      const hash = formatRoute(r)
      expect(parseRoute(hash)).toEqual(r)
    }
  })

  it('handles encoded slugs and headings containing spaces, &, and #', () => {
    const route: Route = {
      kind: 'task',
      projectId: 'my repo/1',
      slug: 'task #2 & auth',
      h: '## 3. Auth & Token #1 Flow'
    }
    const hash = formatRoute(route)
    expect(parseRoute(hash)).toEqual(route)
  })

  it('supports /inbox alias as home', () => {
    expect(parseRoute('#/p/abc123/inbox')).toEqual({
      kind: 'home',
      projectId: 'abc123'
    })
  })

  it('returns null for malformed hashes', () => {
    expect(parseRoute('')).toBeNull()
    expect(parseRoute('#token=abcdef0123456789abcdef0123456789')).toBeNull()
    expect(parseRoute('#/')).toBeNull()
    expect(parseRoute('#/unknown/x')).toBeNull()
    expect(parseRoute('#/p/proj/t/slug/extra/bad')).toBeNull()
    expect(parseRoute('#/p/proj/settings?tab=nonexistent')).toEqual({
      kind: 'settings',
      projectId: 'proj'
    })
  })
})

describe('patchRoute', () => {
  afterEach(() => vi.unstubAllGlobals())

  function at(route: Route): { hash: string } {
    const location = { hash: formatRoute(route), pathname: '/', search: '' }
    vi.stubGlobal('window', {
      location,
      history: {
        replaceState: (_: unknown, __: string, url: string) => {
          location.hash = url.slice(url.indexOf('#'))
        }
      }
    })
    return location
  }
  const task: Route = { kind: 'task', projectId: 'p1', slug: 'a', doc: 'master', runsOpen: true }

  it('changes the current URL and keeps what it does not name', () => {
    const location = at(task)
    // The page has moved on within the task since the caller looked at the route.
    patchRoute({ kind: 'task', projectId: 'p1', slug: 'a' }, { mode: 'read' })
    expect(parseRoute(location.hash)).toEqual({ ...task, mode: 'read' })
    patchRoute({ kind: 'task', projectId: 'p1', slug: 'a' }, { kind: 'home' }, { replace: false })
    expect(parseRoute(location.hash)).toEqual({ kind: 'home', projectId: 'p1', runsOpen: true })
  })

  it.each<[string, Parameters<typeof patchRoute>[0]]>([
    ['another task', { projectId: 'p1', kind: 'task', slug: 'b' }],
    ['another repository', { projectId: 'p2', kind: 'task', slug: 'a' }],
    ['another view', { projectId: 'p1', kind: 'home' }]
  ])('does nothing when the user has moved on from %s', (_, expected) => {
    const location = at(task)
    patchRoute(expected, { mode: 'edit' })
    expect(parseRoute(location.hash)).toEqual(task)
  })
})
