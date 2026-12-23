import { describe, expect, it } from 'vitest'
import { formatRoute, parseRoute, type Route } from './router'

describe('hash router parseRoute / formatRoute', () => {
  it('round-trips every route shape cleanly', () => {
    const cases: Route[] = [
      { kind: 'home', projectId: 'proj-1' },
      { kind: 'home', projectId: 'proj-1', runsOpen: true },
      { kind: 'runs', projectId: 'proj-1' },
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
