import { describe, expect, it } from 'vitest'
import { dismissEscalation } from './escalation'
import { installLandingFixture, passingGates, sh, taskDir } from './testing/landingFixture'
import { NEW, NEWER, fixes, gateFailure, pass, paused, setupRunner } from './testing/runnerFixture'

installLandingFixture()

const ESCALATION = { evidence: 'The plan is wrong.', proposedPlanDelta: 'Change it.' }

describe('createSubtaskRunner escalations', () => {
  it('raises a builder escalation, and continues once a human dismissed it', async () => {
    const t = await setupRunner({
      steps: [{ ...NEW, report: { escalation: { findingIds: [], affectedHeadings: [], ...ESCALATION } } }, NEWER]
    })
    expect(await t.run()).toMatchObject({ status: 'escalated', record: { id: 'E01' } })
    expect(t.log).toEqual(['build:initial'])
    // Still open: no agent runs, and no second escalation appears.
    expect(await t.run()).toMatchObject({ status: 'escalated', record: { id: 'E01' } })
    expect(t.log).toEqual([])
    await dismissEscalation({ taskDir, id: 'E01', by: 'h', rationale: 'The plan is right about this.' })
    expect(await t.run()).toMatchObject({ status: 'landed' })
    expect(t.requests.at(-1)).toMatchObject({ cause: 'resume' })
    expect(t.requests.at(-1)!.feedback).toContain('The plan is right about this.')
  })

  it('raises a plan_invalidated findings ledger entry before any further gate', async () => {
    const entry = {
      ...fixes('F-build-01'),
      resolution: 'plan_invalidated' as const,
      rationale: 'The plan contradicts the finding.',
      targetHeading: 'Plan'
    }
    const t = await setupRunner({
      steps: [NEW, { report: { findingsLedgerEntries: [entry] } }],
      verdicts: ['MAJOR']
    })
    expect(await t.run()).toMatchObject({
      status: 'escalated',
      record: { findingIds: ['F-build-01'], source: { kind: 'findings-ledger' } }
    })
    expect(t.log.at(-1)).toBe('build:review-revision')
    expect(t.records().landing).toEqual([])
  })
})

describe('createSubtaskRunner resume', () => {
  it('continues after each gate without repeating paid work', async () => {
    const t = await setupRunner({ steps: [NEW], verdicts: ['approve'] })
    // Stops before the hooks, before the second pass, and before landing.
    t.steps[0]!.before = t.stop
    const passes = [pass('p1'), pass('p2')]
    expect(await t.run({ passes })).toMatchObject(paused('stopped'))
    expect(t.log).toEqual(['build:initial'])

    t.unstop()
    let asked = 0
    const shouldStop = () =>
      ++asked === 5 ? { reason: 'stopped' as const, message: 'stop', evidencePaths: [] } : null
    expect(await t.run({ passes, shouldStop })).toMatchObject(paused('stopped'))
    expect(t.log).toEqual(['hooks', 'checks', 'review:p1'])

    expect(await t.run({ passes })).toMatchObject({ status: 'landed' })
    expect(t.log).toEqual(['hooks', 'review:p2'])
  })

  it('resumes partial work after a timeout', async () => {
    const t = await setupRunner({ steps: [{ ...NEW, status: 'timed-out' }, NEWER] })
    expect(await t.run()).toMatchObject(paused('resource-limit'))
    expect(await t.run()).toMatchObject({ status: 'landed' })
    expect(t.requests[1]).toMatchObject({
      cause: 'resume',
      startTreeSha: t.records().build[0]!.treeSha,
      feedback: 'Builder ran out of time'
    })
  })

  it('revises a tree that was already rejected instead of reviewing it again', async () => {
    const t = await setupRunner({
      steps: [NEW, { ...NEWER, report: { findingsLedgerEntries: [fixes('F-build-01')] } }],
      verdicts: ['MAJOR']
    })
    await t.run({ passes: [pass('p1', 0)] })
    expect(await t.run()).toMatchObject({ status: 'landed' })
    expect(t.log).toEqual(['hooks', 'build:review-revision', 'hooks', 'checks', 'review:p1'])
  })

  it('starts a builder for a human note although a build is waiting', async () => {
    const t = await setupRunner({ steps: [NEW, NEWER], hooks: [gateFailure({ repairable: false })] })
    await t.run()
    expect(await t.run({ note: 'Use two.' })).toMatchObject({ status: 'landed' })
    expect(t.requests[1]!.feedback).toContain('Use two.')
  })

  it('builds from scratch with --fresh and forgets findings about the discarded code', async () => {
    const t = await setupRunner({ steps: [NEW, NEWER], verdicts: ['BLOCKER'] })
    await t.run({ passes: [pass('p1', 0)] })
    const [old] = t.records().build
    expect(await t.run({ fresh: true })).toMatchObject({ status: 'landed', record: { buildId: 'build-02' } })
    expect(t.requests[1]).toMatchObject({
      cause: 'initial', openFindings: [], startTreeSha: old!.baseTreeSha
    })
    expect(sh(['for-each-ref', '--format=%(refname)', 'refs/smartflows'])).not.toContain('build-01')
  })

  it('starts over when the subtask spec changed', async () => {
    const t = await setupRunner({ steps: [NEW, NEWER], checks: [gateFailure({ repairable: false })] })
    await t.run()
    const item = { ...t.item, subtaskSpecSha256: 'd'.repeat(64) }
    await t.run({ item })
    expect(t.requests[1]!.cause).toBe('initial')
  })
})

describe('createSubtaskRunner stop and landing', () => {
  it('lets the running step finish and checkpoint on stop', async () => {
    const t = await setupRunner({ steps: [NEW] })
    t.steps[0]!.before = t.stop
    expect(await t.run()).toMatchObject(paused('stopped'))
    expect(t.records().build).toHaveLength(1)
    expect(t.records().landing).toEqual([])
  })

  it('ends as cancelled on abort, without a landing', async () => {
    const t = await setupRunner({ steps: [NEW] })
    t.steps[0]!.before = t.abort
    expect(await t.run()).toEqual({ status: 'cancelled' })
    expect(t.records().landing).toEqual([])
  })

  /** Finishes every gate of T01, then lets a sibling land first. */
  const reviewedBeforeSibling = async (
    mine: Record<string, string>,
    theirs: Record<string, string>
  ) => {
    const t = await setupRunner({ steps: [{ files: mine }] })
    const item = { ...t.item, ownedPaths: ['src/**', 'package.json'] }
    const land = await t.build('T02', theirs)
    const shouldStop = () =>
      t.log.at(-1) === 'review:p1'
        ? { reason: 'stopped' as const, message: 'stop', evidencePaths: [] }
        : null
    expect(await t.run({ item, shouldStop })).toMatchObject(paused('stopped'))
    expect(await t.lander().land(land(passingGates()))).toMatchObject({ ok: true })
    return { t, item }
  }
  const pkg = (a: number, d: number) => `{\n  "a": ${a},\n  "b": 1,\n  "c": 1,\n  "d": ${d},\n  "e": 1\n}\n`

  it('keeps the review when a sibling landed something unrelated', async () => {
    const { t, item } = await reviewedBeforeSibling({ 'src/new.ts': 'one\n' }, { 'src/b.ts': 'b\n' })
    expect(await t.run({ item })).toMatchObject({
      status: 'landed',
      record: { rebased: true, reviewCarriedOver: true }
    })
    // Hooks of the resumed gates, then hooks and checks of the combined tree.
    expect(t.log).toEqual(['hooks', 'hooks', 'checks'])
  })

  it('reviews again when the sibling changed the patch, and refreshes the lockfile', async () => {
    const { t, item } = await reviewedBeforeSibling({ 'package.json': pkg(2, 1) }, { 'package.json': pkg(1, 2) })
    t.setup.refreshLockfile.mockClear()
    expect(await t.run({ item })).toMatchObject({
      status: 'landed',
      record: { rebased: true, reviewCarriedOver: false }
    })
    expect(t.log).toEqual(['hooks', 'hooks', 'checks', 'review:p1'])
    expect(t.setup.refreshLockfile).toHaveBeenCalledTimes(2)
    expect(sh(['show', `${t.tip()}:package.json`])).toBe(pkg(2, 2).trim())
  })

  it('does not land when the last pass rejects the combined tree', async () => {
    const { t, item } = await reviewedBeforeSibling({ 'package.json': pkg(2, 1) }, { 'package.json': pkg(1, 2) })
    t.verdicts.push('MAJOR')
    const tip = t.tip()
    expect(await t.run({ item })).toMatchObject(paused('review-blocked', /--fresh/))
    expect(t.tip()).toBe(tip)
  })

  it('pauses with a way out when landed work conflicts', async () => {
    const { t, item } = await reviewedBeforeSibling({ 'src/new.ts': 'one\n' }, { 'src/new.ts': 'theirs\n' })
    expect(await t.run({ item })).toMatchObject(paused('rebase-conflict', /--fresh/))
    expect(t.log).toEqual(['hooks'])
  })
})
