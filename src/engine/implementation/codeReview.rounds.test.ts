import { describe, expect, it } from 'vitest'
import { nextPassToRun } from './codeReview'
import { fails, finding, installReviewFixture, pass, says, setup } from './testing/reviewFixture'

installReviewFixture()

describe('choosing reviewers', () => {
  it('falls back without ever asking an author or its CLI twin', async () => {
    const t = await setup({ reviewers: { gemini: fails('quota-exceeded') } })
    const out = await t.review(t.baseTreeSha)
    expect(out).toMatchObject({ ok: true, records: [{ reviewerAgentId: 'grok', family: 'other' }] })
    expect(t.seen.map((s) => s.agent.model)).toEqual(['gemini', 'grok'])
    expect(t.driver.live.size).toBe(0)
    expect(t.leftovers()).toEqual([])
  })

  it('checks the family rule against every author after a fallback', async () => {
    const t = await setup({ reviewers: { gemini: fails('quota-exceeded') } })
    // Grok wrote an earlier part, so only the other Anthropic CLI is left, with a warning.
    const out = await t.review(t.baseTreeSha, { authorAgentIds: ['claude', 'grok'] })
    expect(out).toMatchObject({
      ok: true, records: [{ reviewerAgentId: 'open', sameFamilyWarning: true }]
    })
  })

  it('replaces a CLI that cannot review in a sandbox', async () => {
    const t = await setup({
      passes: [pass('code', { reviewers: ['codex'], count: undefined })], reviewRegistry: false
    })
    expect(await t.review(t.baseTreeSha)).toMatchObject({
      ok: true, records: [{ reviewerAgentId: 'gemini' }]
    })
  })

  it('prefers a family no author has', async () => {
    const t = await setup()
    await t.review(t.baseTreeSha, { authorAgentIds: ['open', 'gemini'] })
    expect(t.seen.map((s) => s.agent.model)).toEqual(['grok'])
  })

  it('uses the family recorded in the build, not a newer configuration', async () => {
    const t = await setup()
    await t.build(t.baseTreeSha, { family: 'google' })
    await t.review(t.baseTreeSha)
    expect(t.seen.map((s) => s.agent.model)).toEqual(['grok'])
  })

  it('pauses when nobody but an author is left', async () => {
    const t = await setup({ loggedOut: ['antigravity', 'opencode'] })
    expect(await t.review(t.baseTreeSha)).toMatchObject({
      ok: false, reason: 'agent-unavailable', repairable: false, records: []
    })
    expect(t.seen).toEqual([])

    const quota = fails('quota-exceeded')
    const u = await setup({ reviewers: { gemini: quota, grok: quota, open: quota } })
    const out = await u.review(u.baseTreeSha)
    expect(out).toMatchObject({ ok: false, reason: 'agent-unavailable' })
    expect(!out.ok && out.message).toMatch(/gemini.*grok.*open/)
    expect(u.seen.map((s) => s.agent.model)).not.toContain('claude')
  })
})

describe('several reviewers', () => {
  const two = [pass('code', { count: 2 })]

  it('must all approve, with distinct finding IDs', async () => {
    const t = await setup({ passes: two, reviewers: { grok: says([finding()]), gemini: says([finding()]) } })
    await t.build(t.baseTreeSha)
    const out = await t.review(t.baseTreeSha)
    expect(out.records.map((r) => r.roundSize)).toEqual([2, 2])
    expect(new Set(out.records.flatMap((r) => r.findings.map((f) => f.id))).size).toBe(2)
    t.reviewers.gemini = says()
    expect((await t.review(t.baseTreeSha)).ok).toBe(false)
    expect(t.badges()[0]!.status).toBe('changes-requested')
    t.reviewers.grok = says()
    expect((await t.review(t.baseTreeSha)).ok).toBe(true)
    expect(t.badges()[0]!.status).toBe('approved')
  })

  it('never look approved when one gives no answer', async () => {
    const listed = [pass('code', { reviewers: ['gemini', 'grok'], count: undefined })]
    const t = await setup({ passes: listed, reviewers: { grok: fails('rate-limited') } })
    await t.build(t.baseTreeSha)
    for (let i = 0; i < 2; i++) {
      expect(await t.review(t.baseTreeSha)).toMatchObject({ ok: false, reason: 'agent-unavailable' })
      expect(t.badges()[0]!.status).toBe('pending')
    }
    // A rejection counts even when the other reviewer is missing.
    t.reviewers.gemini = says([finding()])
    expect(await t.review(t.baseTreeSha)).toMatchObject({ ok: false, reason: 'review-blocked' })
    expect(t.badges()[0]!.status).toBe('changes-requested')
  })

  it('cannot be fewer than configured', async () => {
    const t = await setup({ passes: two, loggedOut: ['opencode'] })
    expect(await t.review(t.baseTreeSha)).toMatchObject({ ok: false, reason: 'agent-unavailable' })
    expect(t.seen).toEqual([])
  })

  it('count a shared fallback once per listed reviewer, but ask it once', async () => {
    const listed = [pass('code', { reviewers: ['claude', 'grok'], count: undefined })]
    const t = await setup({
      passes: listed, loggedOut: ['opencode'], reviewers: { gemini: says([finding()]) }
    })
    await t.build(t.baseTreeSha)
    const out = await t.review(t.baseTreeSha)
    expect(t.seen).toHaveLength(1)
    expect(out.records.map((r) => [r.reviewerAgentId, r.roundSize])).toEqual([['gemini', 2], ['gemini', 2]])
    expect(!out.ok && out.openFindings).toHaveLength(1)
    t.reviewers.gemini = says()
    expect((await t.review(t.baseTreeSha)).ok).toBe(true)
    expect(t.badges()[0]!.status).toBe('approved')
  })

  it('ask whoever rejected this exact tree again', async () => {
    const t = await setup({ reviewers: { gemini: fails('quota-exceeded'), grok: says([finding()]) } })
    await t.build(t.baseTreeSha)
    await t.review(t.baseTreeSha)
    // Gemini is back, but only Grok can withdraw its own rejection.
    t.reviewers.gemini = says()
    t.reviewers.grok = fails('rate-limited')
    expect(await t.review(t.baseTreeSha)).toMatchObject({ ok: false, reason: 'agent-unavailable' })
    t.reviewers.grok = says()
    expect(await t.review(t.baseTreeSha)).toMatchObject({ ok: true, records: [{ reviewerAgentId: 'grok' }] })
    expect(t.badges()[0]!.status).toBe('approved')
  })
})

describe('pass order', () => {
  it('goes forward only, and repeats only the pass that caused a revision', async () => {
    const t = await setup({ passes: [pass('code'), pass('security')] })
    const next = () => nextPassToRun(t.passes, t.badges())?.id ?? null
    const first = await t.tree({ 'src/a.ts': 'v1\n' })
    await t.build(first)
    expect(next()).toBe('code')
    await t.review(first, { buildId: 'build-01', pass: t.passes[0] })
    expect(next()).toBe('security')
    t.reviewers.gemini = says([finding()])
    await t.review(first, { buildId: 'build-01', pass: t.passes[1] })
    expect(next()).toBe('security')

    const second = await t.tree({ 'src/a.ts': 'v2\n' })
    await t.build(second, { cause: 'review-revision', passId: 'security' })
    expect(next()).toBe('security')
    t.reviewers.gemini = says()
    await t.review(second, { buildId: 'build-02', pass: t.passes[1], firstPassTreeSha: first })
    expect(next()).toBeNull()
  })

  it('treats a missing badge as not approved', () => {
    expect(nextPassToRun([pass('a')], [])?.id).toBe('a')
    expect(nextPassToRun([], [])).toBeNull()
  })
})
