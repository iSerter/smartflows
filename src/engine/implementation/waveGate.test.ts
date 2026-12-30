import { describe, expect, it, vi } from 'vitest'
import { computeFinalGateConfigHash } from './hashing'
import { findRedBaseline } from './preflight'
import { writeImplementationRecord } from './records'
import { installLandingFixture, sh, taskDir } from './testing/landingFixture'
import { fixes, gateFailure, pass } from './testing/runnerFixture'
import { THREE_WAVES, setupSchedule } from './testing/scheduleFixture'
import { createFixItem } from './waveGate'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const WAVE_0 = { selection: { wave: 0 } }
const reviewWaves = (mode: string) => ({ integration: { reviewWaves: mode } as never })

describe('createFixItem', () => {
  it.each([
    ['every', ['src/T04.ts']],
    ['multi-and-final', ['src/T04.ts']],
    ['final', ['src/T01.ts', 'src/T02.ts', 'src/T03.ts', 'src/T04.ts']]
  ])('owns the paths of the covered waves with reviewWaves %s', (mode, paths) => {
    const config = { integration: { reviewWaves: mode } } as never
    const item = createFixItem({ graph: THREE_WAVES }, config, 2)
    expect(item.ownedPaths).toEqual(paths)
    expect(item.specMarkdown.match(/^# T0\d:/gm)).toHaveLength(paths.length)
  })
})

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

  it('excludes the builders of skipped waves and lets a fix change their files', async () => {
    const t = await setupSchedule({
      implementation: reviewWaves('final'),
      stepFor: ({ item }) =>
        item.kind === 'subtask'
          ? {
              files: { [`src/${item.scopeId}.ts`]: 'bug\n' },
              ...(item.wave === 0 ? { agent: { id: 'codex', family: 'openai' as const } } : {})
            }
          : {
              files: { 'src/T01.ts': 'fixed\n' },
              report: {
                findingsLedgerEntries: [
                  { ...fixes('F-W2', 'src/T01.ts'), kind: 'integration_finding' as const }
                ]
              }
            },
      verdictFor: (() => {
        let rejected = false
        return (req) => {
          if (req.kind !== 'integration' || rejected) return 'approve'
          rejected = true
          return 'MAJOR'
        }
      })()
    })
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge' })
    const review = t.reviewed.find((r) => r.kind === 'integration')!
    expect(review.authorAgentIds).toContain('codex')
    expect(review.item.specMarkdown).toContain('# T01')
    expect(t.records().landing.at(-1)).toMatchObject({ scopeId: 'W2', kind: 'integration-fix' })
  })

  it('lands a fix without changes as no commit and runs the pass again', async () => {
    const t = await setupSchedule({
      stepFor: ({ item }) =>
        item.kind === 'subtask'
          ? { files: { 'src/T01.ts': 'one\n', 'src/new.ts': 'x\n' } }
          : {
              report: {
                findingsLedgerEntries: [
                  {
                    ...fixes('F-W0', 'src/T01.ts'),
                    kind: 'integration_finding' as const,
                    resolution: 'rejected_false_positive' as const,
                    rationale: 'The value is what the specification asks for, so nothing changes.'
                  }
                ]
              }
            },
      graph: { ...THREE_WAVES, subtasks: [{ ...THREE_WAVES.subtasks[0]!, ownedPaths: ['src/**'] }] },
      verdicts: ['approve', 'MAJOR', 'approve']
    })
    const result = await t.schedule()
    expect(result.reasons).toEqual([])
    const [first, fix] = t.records().landing
    expect(fix).toMatchObject({
      noOp: true,
      patchId: null,
      commitSha: first!.commitSha,
      parentSha: first!.commitSha
    })
    expect(t.tip()).toBe(first!.commitSha)
    expect(t.log.filter((l) => l === 'review:i1')).toHaveLength(2)
  })

  // The shape of wave 5 of task 08: a red gate, and fixes that change nothing about it.
  it.each([
    ['the fix fails the same way', 'true', {}],
    // The fix passes its own checks and lands. Only the gate runs `finalChecks`.
    ['the landed fix leaves the gate red in the same way', 'slow', { finalChecks: ['slow'] }]
  ])('stops after one fix when %s', async (_name, command, implementation) => {
    const t = await setupSchedule({
      implementation,
      graph: { ...THREE_WAVES, subtasks: [THREE_WAVES.subtasks[0]!] },
      stepFor: ({ item }) => ({ files: { 'src/T01.ts': `${item.scopeId}\n` } }),
      checkFor: ({ scopeId, kind, commands }) =>
        scopeId === 'W0' && commands.includes(command) && (command === 'true' || kind === 'wave')
          ? gateFailure({ repairMessage: 'tests fail', fingerprints: { [command]: 'same' } })
          : true
    })
    expect(await t.schedule()).toMatchObject({
      reasons: [{ reason: 'checks-failed', message: expect.stringContaining('same failure') }]
    })
    expect(t.built()).toEqual(['T01:initial', 'W0:integration-fix'])
  })

  it('checks the last wave with finalChecks and the final hash', async () => {
    const inputs: Array<{ scopeId: string; kind: string; commands: string[]; paths?: string[] }> = []
    const t = await setupSchedule({
      implementation: { finalChecks: ['slow'] },
      checkFor: ({ scopeId, kind, commands, changedPaths }) => {
        inputs.push({ scopeId, kind, commands, paths: changedPaths })
        return true
      }
    })
    expect(await t.schedule()).toMatchObject({ outcome: 'ready-to-merge' })
    const hash = computeFinalGateConfigHash(t.config.implementation)
    expect(t.records().gate.at(-1)).toMatchObject({ scopeId: 'W2', configHash: hash })
    expect(t.records().check.findLast((c) => c.scopeId === 'W2')).toMatchObject({
      final: true,
      configHash: hash
    })
    const wave = (id: string) => inputs.find((i) => i.scopeId === id && i.kind === 'wave')!
    expect(wave('W1').commands).toEqual(['true'])
    expect(wave('W1').paths!.sort()).toEqual(['src/T02.ts', 'src/T03.ts'])
    expect(wave('W2').commands).toEqual(['true', 'slow'])
    // The whole build.
    expect(wave('W2').paths!.filter((p) => p.startsWith('src/'))).toHaveLength(4)
  })

  it('starts no repair for a final check that was accepted as already failing', async () => {
    const t = await setupSchedule({
      implementation: { finalChecks: ['slow'] },
      checkFor: ({ commands }) =>
        commands.includes('slow') ? gateFailure({ fingerprints: { slow: 'known' } }) : true
    })
    expect(await t.schedule()).toMatchObject({ reasons: [{ reason: 'baseline-red' }] })
    await writeImplementationRecord(taskDir, 'decision', {
      kind: 'ack-baseline',
      by: 'human:test',
      ...findRedBaseline(t.records())!
    })
    expect(await t.schedule()).toMatchObject({
      outcome: 'paused',
      reasons: [
        { reason: 'checks-failed', scopeId: 'W2', message: expect.stringContaining('no builder caused it') }
      ]
    })
    expect(t.built()).not.toContain('W2:integration-fix')
  })
})
