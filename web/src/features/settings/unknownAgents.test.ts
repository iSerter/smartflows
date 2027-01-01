import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BUILTIN_PRESETS } from '../../../../src/schemas/presets'
import {
  computePreviewEffective,
  listAgentOptions,
  type RawConfigObject
} from '../../model/settingsModel'
import { ImplementationTab } from './ImplementationTab'
import { PassesTab } from './PassesTab'
import { PlanningTab } from './PlanningTab'

const noop = () => {}
const pass = { id: 'p', rubric: 'builtin:security', reviewers: ['ghost'], defaultReviseRounds: 1 }
const raw: RawConfigObject = {
  version: 1,
  preset: 'plan-standard',
  planning: {
    clarify: { enabled: true, agent: 'ghost' },
    proposals: { agents: ['ghost'] },
    synthesis: { agent: 'ghost', decomposerAgent: 'ghost' },
    masterReviewPasses: [pass]
  },
  implementation: { enabled: true, codeReviewPasses: [pass], integrationReviewPasses: [pass] }
}
const effective = computePreviewEffective(raw, BUILTIN_PRESETS)
const count = (html: string) => html.match(/ghost \(not defined\)/g)?.length ?? 0

describe('unknown agents', () => {
  it('lists the defined agents first, then the unknown ones, marked', () => {
    expect(listAgentOptions(['a', 'b'], ['z', 'a', 'z', ''])).toEqual([
      { id: 'a', defined: true, label: 'a' },
      { id: 'b', defined: true, label: 'b' },
      { id: 'z', defined: false, label: 'z (not defined)' }
    ])
  })

  it('shows them in every planning select and in the proposal agents', () => {
    const html = renderToStaticMarkup(
      createElement(PlanningTab, { raw, effective, onChangeRaw: noop })
    )
    expect(html.match(/<option value="ghost" selected="">ghost \(not defined\)/g)).toHaveLength(3)
    expect(html).toMatch(/<button[^>]*>ghost \(not defined\)<\/button>/)
    expect(count(html)).toBe(4)
  })

  it('renders the planning tab when the JSON draft holds a string of proposal agents', () => {
    const draft = {
      ...raw,
      planning: { ...raw.planning, proposals: { agents: 'ghost' } }
    } as unknown as RawConfigObject
    const html = renderToStaticMarkup(
      createElement(PlanningTab, {
        raw: draft,
        effective: computePreviewEffective(draft, BUILTIN_PRESETS),
        onChangeRaw: noop
      })
    )
    expect(html).not.toMatch(/<button[^>]*>ghost \(not defined\)<\/button>/)
  })

  it('shows them in the explicit reviewers of a master review pass', () => {
    const html = renderToStaticMarkup(createElement(PassesTab, { raw, effective, onChangeRaw: noop }))
    expect(count(html)).toBe(1)
  })

  it('shows them in both implementation review lists', () => {
    const html = renderToStaticMarkup(
      createElement(ImplementationTab, {
        raw,
        effective,
        onChangeRaw: noop,
        onOpenDoctor: noop,
        onOpenJson: noop
      })
    )
    expect(count(html)).toBe(2)
  })
})
