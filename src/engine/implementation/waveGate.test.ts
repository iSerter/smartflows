import { describe, expect, it, vi } from 'vitest'
import { installLandingFixture, sh } from './testing/landingFixture'
import { fixes, gateFailure, pass } from './testing/runnerFixture'
import { setupSchedule } from './testing/scheduleFixture'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const WAVE_0 = { selection: { wave: 0 } }

describe('runWaveGate', () => {
  it('lands a fix for integration findings as its own commit, then reviews the result', async () => {
    const t = await setupSchedule({
      stepFor: ({ item }) =>
        item.kind === 'subtask'
          ? { files: { 'src/T01.ts': 'bug\n' } }
          : {
              files: { 'src/T01.ts': 'fixed\n' },
              report: { findingsLedgerEntries: [{ ...fixes('F-W0', 'src/T01.ts'), kind: 'integration_finding' }] }
            },
      verdicts: ['approve', 'MAJOR', 'approve']
    })
    expect(await t.schedule(WAVE_0)).toMatchObject({ reasons: [{ reason: 'wave-complete' }] })
    expect(t.built()).toEqual(['T01:initial', 'W0:integration-fix'])
    expect(t.log.filter((l) => l.startsWith('review'))).toEqual(['review:p1', 'review:i1', 'review:i1'])
    const fix = t.requests[1]!
    expect(fix).toMatchObject({ passId: 'i1', openFindings: [{ id: 'F-W0' }] })
    expect(fix.item.ownedPaths).toEqual(['src/T01.ts'])
    expect(t.records().landing.map((l) => l.kind)).toEqual(['subtask', 'integration-fix'])
    expect(t.records().gate).toMatchObject([{ passed: true, approvedPassIds: ['i1'] }])
    expect(t.message()).toMatch(/^fix: integration of wave 0/)
    // Both reviews cover the whole wave, from the commit before its first landing.
    const base = sh(['rev-parse', `${t.target.baseSha}^{tree}`])
    expect(t.reviewed.slice(1).map((r) => r.baseTreeSha)).toEqual([base, base])
    expect(t.reviewed[2]).toMatchObject({ buildId: 'build-01', authorAgentIds: ['claude-opus'] })
  })

  it('pauses when the revision rounds are used, and starts with a fix on resume', async () => {
    const t = await setupSchedule({
      verdicts: ['approve', 'MAJOR'],
      implementation: { integrationReviewPasses: [pass('i1', 0)] }
    })
    expect(await t.schedule(WAVE_0)).toMatchObject({
      reasons: [{ reason: 'review-blocked', scopeId: 'W0', evidencePaths: ['W0/review-01.json'] }]
    })
    t.log.length = 0
    // Still no round: it pauses again without paying for the same review.
    expect(await t.schedule(WAVE_0)).toMatchObject({ reasons: [{ reason: 'review-blocked' }] })
    expect(t.log).toEqual([])
  })

  it('repairs red wave checks from the shared repair budget and calls no reviewer meanwhile', async () => {
    let red = 2
    const t = await setupSchedule({
      autoRepairRounds: 1,
      stepFor: ({ item }) => ({ files: { 'src/T01.ts': `${item.scopeId}\n` } }),
      checkFor: ({ scopeId }) => (scopeId === 'W0' && red-- > 0 ? gateFailure({ repairMessage: 'tests fail' }) : true)
    })
    // The first failure takes the only round. The fix then fails its own checks.
    expect(await t.schedule(WAVE_0)).toMatchObject({
      reasons: [{ reason: 'checks-failed', scopeId: 'W0', message: expect.stringContaining('All 1 repair') }]
    })
    expect(t.requests[1]).toMatchObject({ cause: 'integration-fix', feedback: 'tests fail' })
    expect(t.log).not.toContain('review:i1')
    // The unlanded fix is picked up again instead of being built twice.
    expect(await t.schedule(WAVE_0)).toMatchObject({ reasons: [{ reason: 'wave-complete' }] })
    expect(t.built()).toEqual(['T01:initial', 'W0:integration-fix'])
  })

  it('reviews only the last wave in final mode, but then covers the whole build', async () => {
    const t = await setupSchedule({ implementation: { integration: { reviewWaves: 'final' } as never } })
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge' })
    const reviews = t.reviewed.filter((r) => r.kind === 'integration')
    expect(reviews.map((r) => r.item.scopeId)).toEqual(['W2'])
    expect(reviews[0]!.baseTreeSha).toBe(sh(['rev-parse', `${t.target.baseSha}^{tree}`]))
    expect(t.records().check.filter((c) => c.kind === 'wave').map((c) => c.scopeId)).toEqual(['W0', 'W1', 'W2'])
  })

  it('runs the final gate again after a human commit, without any builder', async () => {
    const t = await setupSchedule()
    await t.schedule()
    const tree = await t.edit(await t.git.treeOf(t.tip()), { 'src/human.ts': 'h\n' })
    const commit = await t.git.commitTree({ treeSha: tree, parentSha: t.tip(), message: 'human' })
    await t.git.updateRef(t.target.ref, commit, t.tip())
    t.log.length = 0
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge', tipSha: commit })
    expect(t.log).toEqual(['checks', 'review:i1'])
  })
})
