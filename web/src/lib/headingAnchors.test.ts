import { describe, expect, it } from 'vitest'
import { buildAnchoredHeadings, resolveTargetHeading } from './headingAnchors'

describe('headingAnchors (direct src/engine/headings.ts reuse)', () => {
  it('matches numbered headings against un-numbered targetHeading and covers h1-h4', () => {
    const md = [
      '# Master Plan',
      '## 1. Problem & Constraints',
      '## 3. Proposed Architecture & Data Flow',
      '### 3.1 Token Bootstrap',
      '#### Deep Detail'
    ].join('\n')

    const anchored = buildAnchoredHeadings(md)
    expect(anchored.map((h) => h.level)).toEqual([1, 2, 2, 3, 4])

    const match = resolveTargetHeading('Proposed Architecture & Data Flow', anchored)
    expect(match.matched?.rawLine).toBe('## 3. Proposed Architecture & Data Flow')
    expect(match.matched?.id).toBe('h-proposed-architecture-data-flow')

    const h4Match = resolveTargetHeading('Deep Detail', anchored)
    expect(h4Match.matched?.level).toBe(4)
  })

  it('deduplicates repeated heading titles with -2, -3 suffixes', () => {
    const md = ['## Notes', '### Details', '## Notes', '## Notes'].join('\n')
    const anchored = buildAnchoredHeadings(md)
    expect(anchored.map((h) => h.id)).toEqual([
      'h-notes',
      'h-details',
      'h-notes-2',
      'h-notes-3'
    ])
  })

  it('suggests closest prefix match when exact heading is missing', () => {
    const md = '## Security & Policy Guardrails\n'
    const anchored = buildAnchoredHeadings(md)
    const lookup = resolveTargetHeading('Security', anchored)
    expect(lookup.matched).toBeNull()
    expect(lookup.closestSuggestion?.rawLine).toBe('## Security & Policy Guardrails')
  })
})
