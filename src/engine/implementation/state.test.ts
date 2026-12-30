import { describe, expect, it } from 'vitest'
import type { TaskGraphArtifact, SubtaskNode } from '../../schemas/artifacts'
import type { ImplementationConfig } from '../../schemas/config'
import {
  IMPLEMENTATION_RECORD_SCHEMAS,
  PauseReasonSchema,
  type DiffAuditResult,
  type ImplementationRecordKind
} from '../../schemas/implementation'
import { resolveEffectiveConfig } from '../../schemas/presets'
import {
  computeFinalGateConfigHash,
  computeGateConfigHash,
  computeSubtaskSpecSha256
} from './hashing'
import { createEmptyRecords, type ImplementationRecords, type RecordDraft } from './records'
import { renderImplementationMarkdown } from './render'
import { evaluateImplementationState, type EvaluateImplementationStateInput } from './state'

const git = (n: number) => n.toString(16).padStart(40, '0')
const sha = (n: number) => n.toString(16).padStart(64, '0')
const GRAPH = sha(1)
const MASTER = sha(2)
const BASE = git(1)
const TIP = git(100)
const TIP_TREE = git(200)

const pass = (id: string, over = {}) => ({
  id,
  rubric: `builtin:${id}`,
  reviewers: 'different-family' as const,
  count: 1,
  defaultReviseRounds: 1,
  ...over
})
const config: ImplementationConfig = {
  ...resolveEffectiveConfig({ version: 1 }).implementation,
  enabled: true,
  codeReviewPasses: [pass('code'), pass('security')],
  integrationReviewPasses: [pass('integration')]
}
const CONFIG_HASH = computeGateConfigHash(config)

const node = (id: string, wave: number, dependsOn: string[] = []): SubtaskNode => ({
  id,
  slug: id.toLowerCase(),
  title: `Subtask ${id}`,
  wave,
  isSharedContractWave0: false,
  dependsOn,
  ownedPaths: [`src/${id}/**`],
  verifyCommands: ['true'],
  specMarkdown: '# spec'
})
const graphOf = (...subtasks: SubtaskNode[]): TaskGraphArtifact => ({
  version: 1,
  generatedAt: 'now',
  decomposerAgentId: 'a',
  approvedMasterSha256: MASTER,
  autoSerializedOverlaps: [],
  subtasks
})
const GRAPH2 = graphOf(node('T01', 0), node('T02', 1, ['T01']))

const cleanAudit: DiffAuditResult = {
  ok: true,
  forbidden: [],
  protected: [],
  unacknowledgedProtected: [],
  owned: [],
  hot: [],
  outOfScope: [],
  reason: null,
  repairMessage: null
}

/** Builds valid records with sequential IDs, as the store would. */
class Fixture {
  records: ImplementationRecords = createEmptyRecords()
  ancestors = new Set([BASE, TIP])
  private clock = 0

  add<K extends ImplementationRecordKind>(kind: K, draft: RecordDraft<K>): this {
    const list = this.records[kind] as Array<{ id: string; scopeId?: string }>
    const scopeId = (draft as { scopeId?: string }).scopeId
    const fixed = ['run', 'escalation', 'decision'].includes(kind)
    const n = list.filter((r) => fixed || r.scopeId === scopeId).length + 1
    const num = String(n).padStart(2, '0')
    const prefix = { escalation: 'E', decision: 'D' }[kind as string] ?? `${kind}-`
    const id =
      kind === 'run-end' ? `${(draft as { runId: string }).runId}-end` : `${prefix}${num}`
    const createdAt = new Date(Date.UTC(2026, 0, 1) + this.clock++ * 1000).toISOString()
    list.push(
      IMPLEMENTATION_RECORD_SCHEMAS[kind].parse({ ...draft, id, version: 1, createdAt }) as any
    )
    return this
  }
  run() {
    return this.add('run', {
      mode: 'local',
      baseSha: BASE,
      startTipSha: BASE,
      branch: 'smartflows/x',
      backend: 'fake',
      imageDigest: null,
      graphSha256: GRAPH,
      masterSha256: MASTER,
      configHash: CONFIG_HASH
    })
  }
  end(over: Partial<RecordDraft<'run-end'>> = {}) {
    return this.add('run-end', {
      runId: this.records.run.at(-1)!.id,
      outcome: 'paused',
      reasons: [{ reason: 'stopped', message: 'stopped' }],
      tipSha: TIP,
      ...over
    })
  }
  build(scopeId: string, tree: number, over: Partial<RecordDraft<'build'>> = {}) {
    return this.add('build', {
      scopeId,
      runId: 'run-01',
      cause: 'initial',
      status: 'completed',
      requestedAgentId: 'claude-opus',
      agentId: 'claude-opus',
      family: 'anthropic',
      configuredModel: 'opus',
      baseCommitSha: BASE,
      baseTreeSha: BASE,
      startTreeSha: BASE,
      treeSha: git(tree),
      codeTreeSha: git(tree),
      checkpointRef: 'refs/smartflows/x/y',
      subtaskSpecSha256: null,
      audit: cleanAudit,
      report: null,
      ...over
    } as RecordDraft<'build'>)
  }
  check(scopeId: string, tree: string, passed = true, over: Partial<RecordDraft<'check'>> = {}) {
    return this.add('check', {
      scopeId,
      kind: 'subtask',
      treeSha: tree,
      codeTreeSha: tree,
      graphSha256: GRAPH,
      configHash: CONFIG_HASH,
      imageDigest: null,
      results: [],
      passed,
      failureFingerprint: null,
      ...over
    })
  }
  review(
    scopeId: string,
    passId: string,
    tree: string,
    approved = true,
    over: Partial<RecordDraft<'review'>> = {}
  ) {
    return this.add('review', {
      scopeId,
      kind: scopeId.startsWith('W') ? 'integration' : 'code',
      runId: 'run-01',
      passId,
      rubric: `builtin:${passId}`,
      reviewerAgentId: 'codex',
      family: 'openai',
      configuredModel: 'gpt',
      authorAgentIds: ['claude-opus'],
      treeSha: tree,
      codeTreeSha: tree,
      reviewerVerdict: approved,
      approved,
      summary: 's',
      findings: approved
        ? []
        : [
            {
              id: `${scopeId}-${passId}-1`,
              category: 'bug',
              severity: 'MAJOR',
              title: 't',
              evidence: 'e',
              suggestedFix: 'f',
              anchor: { kind: 'code_location', file: 'a.ts' }
            }
          ],
      ...over
    } as RecordDraft<'review'>)
  }
  land(subtask: SubtaskNode, commit: number, over: Partial<RecordDraft<'landing'>> = {}) {
    this.ancestors.add(git(commit))
    return this.add('landing', {
      scopeId: subtask.id,
      kind: 'subtask',
      runId: 'run-01',
      buildId: 'build-01',
      parentSha: BASE,
      commitSha: git(commit),
      treeSha: git(commit),
      codeTreeSha: git(commit),
      patchId: null,
      subtaskSpecSha256: computeSubtaskSpecSha256(subtask),
      ...over
    })
  }
  gate(wave: number, subtaskIds: string[], over: Partial<RecordDraft<'gate'>> = {}) {
    return this.add('gate', {
      scopeId: `W${wave}`,
      wave,
      runId: 'run-01',
      tipSha: TIP,
      treeSha: TIP_TREE,
      codeTreeSha: TIP_TREE,
      graphSha256: GRAPH,
      configHash: CONFIG_HASH,
      subtaskIds,
      checkId: null,
      approvedPassIds: ['integration'],
      final: false,
      passed: true,
      ...over
    })
  }
  eval(over: Partial<EvaluateImplementationStateInput> = {}) {
    return evaluateImplementationState({
      graph: GRAPH2,
      graphSha256: GRAPH,
      masterSha256: MASTER,
      records: this.records,
      gitFacts: {
        branch: 'smartflows/x',
        tipSha: TIP,
        tipTreeSha: TIP_TREE,
        tipCodeTreeSha: TIP_TREE,
        ancestorShas: this.ancestors
      },
      config,
      leases: [],
      ...over
    })
  }
}

const [T01, T02] = GRAPH2.subtasks as [SubtaskNode, SubtaskNode]
const running = { leases: [{ command: 'implement' as const }] }
/** Everything landed and verified. */
const finished = () =>
  new Fixture()
    .run()
    .land(T01, 11)
    .gate(0, ['T01'])
    .land(T02, 12)
    .gate(1, ['T02'], { final: true })
const facts = (f: Fixture, tipCodeTreeSha: string) => ({
  branch: 'smartflows/x',
  tipSha: git(101),
  tipTreeSha: git(999),
  tipCodeTreeSha,
  ancestorShas: f.ancestors
})
const T1 = (f: Fixture, over: Partial<EvaluateImplementationStateInput> = {}) =>
  f.eval(over).subtasks[0]!

describe('evaluateImplementationState', () => {
  it('reports an unstarted task without records, git facts or a graph', () => {
    const state = new Fixture().eval({ gitFacts: null })
    expect(state).toMatchObject({
      started: false,
      running: false,
      readyToMerge: false,
      currentWave: 0,
      pause: null,
      readySubtaskIds: ['T01']
    })
    expect(state.subtasks.map((t) => t.status)).toEqual(['ready', 'blocked'])
    expect(state.waves.map((w) => w.status)).toEqual(['open', 'blocked'])
    expect(new Fixture().eval({ graph: null, gitFacts: null })).toMatchObject({
      started: false,
      readyToMerge: false,
      subtasks: []
    })
  })

  describe('landing', () => {
    it('needs a record, the current spec and an ancestor commit', () => {
      expect(new Fixture().run().land(T01, 11).eval().landedSubtaskIds).toEqual(['T01'])

      const changed = graphOf({ ...T01, specMarkdown: '# new' }, T02)
      const stale = new Fixture().run().land(T01, 11).eval({ graph: changed })
      expect(stale.landedSubtaskIds).toEqual([])
      expect(stale.warnings.join()).toContain('T01')

      const lost = new Fixture().run().land(T01, 11)
      lost.ancestors.delete(git(11))
      expect(lost.eval().landedSubtaskIds).toEqual([])
    })

    it('survives wave and dependency changes and different base SHAs', () => {
      const moved = graphOf({ ...T01, wave: 3, dependsOn: ['T00'] }, node('T00', 0))
      const state = new Fixture()
        .run()
        .land(T01, 11, { parentSha: git(77) })
        .eval({ graph: moved, graphSha256: sha(9) })
      expect(state.landedSubtaskIds).toEqual(['T01'])
    })
  })

  describe('checks', () => {
    it('match tree, graph and config exactly, and the latest one wins', () => {
      const f = new Fixture().run().build('T01', 20)
      expect(T1(f).checks).toBe('none')
      f.check('T01', git(20))
      expect(T1(f).checks).toBe('passed')
      expect(T1(f, { graphSha256: sha(9) }).checks).toBe('stale')
      expect(T1(f, { config: { ...config, checks: ['new'] } }).checks).toBe('stale')
      f.check('T01', git(20), false)
      expect(T1(f).checks).toBe('failed')
      f.check('T01', git(20)).check('T01', git(21), false)
      expect(T1(f).checks).toBe('passed')
      expect(T1(f.build('T01', 22)).checks).toBe('stale')
    })

    it('count only in the environment they ran in', () => {
      const results = [
        { command: 'test', status: 'passed' as const, exitCode: 0, durationMs: 1, outputTail: '' }
      ]
      const f = new Fixture().run().build('T01', 20).check('T01', git(20), true, { results })
      expect(T1(f).checks).toBe('passed')
      expect(T1(f, { unsandboxed: true }).checks).toBe('stale')
      f.check('T01', git(20), false, { results, unsandboxed: true })
      expect(T1(f).checks).toBe('passed')
      expect(T1(f, { unsandboxed: true }).checks).toBe('failed')
      // The last run decides when nobody asks for an environment.
      f.run()
      f.records.run.at(-1)!.unsandboxed = true
      expect(T1(f).checks).toBe('failed')
      // Without commands there is nothing that could differ.
      f.check('T01', git(20))
      expect(T1(f).checks).toBe('passed')
    })

    it('keep a finished sandbox task ready, but not for the other environment', () => {
      expect(finished().eval().readyToMerge).toBe(true)
      const state = finished().eval({ unsandboxed: true })
      expect(state.readyToMerge).toBe(false)
      expect(state.waves.map((w) => w.status)).toEqual(['passed', 'gate-pending'])
      expect(state.waves[1]!.passes.every((p) => p.status !== 'changes-requested')).toBe(true)
    })

    it('do not pass when a newer check is unreadable', () => {
      const f = new Fixture().run().build('T01', 20).check('T01', git(20))
      f.records.corrupt.push({
        path: 'T01/check-02.json',
        kind: 'check',
        scopeId: 'T01',
        number: 2,
        error: 'bad'
      })
      expect(T1(f).checks).toBe('stale')
      expect(f.eval().warnings[0]).toContain('T01/check-02.json')
    })
  })

  describe('review passes', () => {
    const statuses = (f: Fixture, over = {}) => T1(f, over).passes.map((p) => p.status)

    it('keep an approval through builds made for later passes only', () => {
      const f = new Fixture()
        .run()
        .build('T01', 20)
        .review('T01', 'code', git(20), true, { buildId: 'build-01' })
      expect(statuses(f)).toEqual(['approved', 'pending'])
      f.review('T01', 'security', git(20), false, { buildId: 'build-01' })
      expect(statuses(f)).toEqual(['approved', 'changes-requested'])
      expect(T1(f).passes[1]!.openFindingCount).toBe(1)
      f.build('T01', 21, { cause: 'review-revision', passId: 'security' })
      expect(statuses(f)).toEqual(['approved', 'stale'])
      f.review('T01', 'security', git(21), true, { buildId: 'build-02' })
      expect(statuses(f)).toEqual(['approved', 'approved'])

      f.build('T01', 22, { passId: 'code' })
      expect(statuses(f)).toEqual(['stale', 'stale'])
      f.build('T01', 21, { passId: 'code' })
      expect(statuses(f)).toEqual(['stale', 'approved'])
    })

    it('go stale after a build with no pass, and ignore failed builds', () => {
      const base = () => new Fixture().run().build('T01', 20).review('T01', 'code', git(20))
      expect(statuses(base().build('T01', 21))[0]).toBe('stale')
      expect(statuses(base().build('T01', 21, { status: 'failed' }))[0]).toBe('approved')
    })

    it('need every reviewer of the pass', () => {
      const two = { ...config, codeReviewPasses: [pass('code', { count: 2 })] }
      const f = new Fixture().run().build('T01', 20).review('T01', 'code', git(20))
      expect(statuses(f, { config: two })).toEqual(['pending'])
      f.review('T01', 'code', git(20), false, { reviewerAgentId: 'agy' })
      expect(statuses(f, { config: two })).toEqual(['changes-requested'])
      f.review('T01', 'code', git(20), true, { reviewerAgentId: 'agy' })
      expect(statuses(f, { config: two })).toEqual(['approved'])
    })
  })

  describe('waves', () => {
    it('open the next wave only after a passing gate', () => {
      const f = new Fixture().run().land(T01, 11)
      expect(f.eval().waves.map((w) => w.status)).toEqual(['gate-pending', 'blocked'])
      expect(f.eval().readySubtaskIds).toEqual([])
      f.gate(0, ['T01'], { passed: false, approvedPassIds: [] })
      expect(f.eval().currentWave).toBe(0)
      f.gate(0, ['T01'], { graphSha256: sha(8), configHash: sha(8), codeTreeSha: git(5) })
      expect(f.eval()).toMatchObject({ currentWave: 1, readySubtaskIds: ['T02'] })
    })

    it('reject a gate for other subtasks or a commit off the branch', () => {
      const other = new Fixture().run().land(T01, 11).gate(0, ['T01', 'T09'])
      expect(other.eval().currentWave).toBe(0)
      const off = new Fixture().run().land(T01, 11).gate(0, ['T01'], { tipSha: git(55) })
      expect(off.eval().currentWave).toBe(0)
    })

    it('follow reviewWaves for earlier gates', () => {
      const f = new Fixture().run().land(T01, 11).gate(0, ['T01'], { approvedPassIds: [] })
      expect(f.eval().currentWave).toBe(0)
      const final = {
        ...config,
        integration: { ...config.integration, reviewWaves: 'final' as const }
      }
      expect(f.eval({ config: final }).currentWave).toBe(1)
      f.land(T02, 12).gate(1, ['T02'], { final: true, approvedPassIds: [] })
      expect(f.eval({ config: final })).toMatchObject({ currentWave: 1, readyToMerge: false })
    })

    it('drop integration approvals when an unknown commit moved the tip', () => {
      const f = new Fixture().run().land(T01, 11).review('W0', 'integration', TIP_TREE)
      expect(f.eval().waves[0]!.passes[0]!.status).toBe('approved')
      expect(f.eval({ gitFacts: facts(f, git(201)) }).waves[0]!.passes[0]!.status).toBe('stale')
    })
  })

  describe('final checks', () => {
    const withFinal: ImplementationConfig = { ...config, checks: ['test'], finalChecks: ['slow'] }
    const FINAL_HASH = computeFinalGateConfigHash(withFinal)
    const GATE_HASH = computeGateConfigHash(withFinal)
    const results = (...commands: string[]) =>
      commands.map((command) => ({
        command,
        status: 'passed' as const,
        exitCode: 0,
        durationMs: 1,
        outputTail: ''
      }))
    const landed = () =>
      new Fixture()
        .run()
        .land(T01, 11)
        .check('W0', TIP_TREE, true, { kind: 'wave', configHash: GATE_HASH, results: results('test') })
        .gate(0, ['T01'])
        .land(T02, 12)
    const gated = (hash: string, commands: string[]) =>
      landed()
        .check('W1', TIP_TREE, true, { kind: 'wave', configHash: hash, results: results(...commands) })
        .gate(1, ['T02'], { final: true, configHash: hash, checkId: 'check-01' })
        .eval({ config: withFinal })

    it('need both lists under the final hash for the last wave only', () => {
      const state = gated(FINAL_HASH, ['test', 'slow'])
      expect(state.waves.map((w) => w.status)).toEqual(['passed', 'passed'])
      expect(state.readyToMerge).toBe(true)
    })

    it('are not satisfied by the checks of a wave fix', () => {
      expect(gated(GATE_HASH, ['test']).readyToMerge).toBe(false)
      expect(gated(FINAL_HASH, ['test']).readyToMerge).toBe(false)
    })

    it('are not satisfied by a partial record when both hashes are equal', () => {
      const f = landed().check('W1', TIP_TREE, true, { results: results('lint') })
      const state = f.gate(1, ['T02'], { final: true }).eval({ config: { ...config, checks: [] } })
      expect(state.waves[1]!.checks).toBe('passed')
      expect(f.eval({ config: { ...config, checks: ['test'] } }).waves[1]!.checks).toBe('stale')
    })

    it('leave old gates green while the list is empty', () => {
      const checks = { ...config, checks: ['test'] }
      const old = landed().gate(1, ['T02'], { final: true, configHash: computeGateConfigHash(checks) })
      expect(old.eval({ config: checks }).readyToMerge).toBe(true)
    })
  })

  it('reviews a wave with several subtasks, and always the last, in multi-and-final mode', () => {
    const graph = graphOf(node('T01', 0), node('T02', 1), node('T03', 1), node('T04', 2))
    const mode: ImplementationConfig = {
      ...config,
      integration: { ...config.integration, reviewWaves: 'multi-and-final' }
    }
    const state = new Fixture().run().eval({ graph, config: mode })
    expect(state.waves.map((w) => w.passes.length)).toEqual([0, 1, 1])
  })

  describe('derived fields', () => {
    const flaky = {
      flaky: [
        {
          command: 'test',
          files: ['a.test.ts'],
          firstResult: {
            command: 'test',
            status: 'failed' as const,
            exitCode: 1,
            durationMs: 1,
            outputTail: ''
          }
        }
      ]
    }

    it('lists flaky checks of subtasks and waves', () => {
      const f = new Fixture().run().build('T01', 20).check('T01', git(20), true, flaky)
      f.check('W0', TIP_TREE, true, flaky)
      const state = f.eval()
      expect(state.subtasks[0]!.flakyChecks).toEqual([
        { scopeId: 'T01', command: 'test', files: ['a.test.ts'], recordPath: 'T01/check-01.json' }
      ])
      expect(state.waves[0]!.flakyChecks).toMatchObject([{ recordPath: 'W0/check-01.json' }])
      expect(state.subtasks[1]).not.toHaveProperty('flakyChecks')
    })

    it('lists protected paths of a wave fix until accepted, ignoring acceptances before a landing', () => {
      const audit = { ...cleanAudit, unacknowledgedProtected: ['AGENTS.md'] }
      const accept = (f: Fixture) =>
        f.add('decision', {
          kind: 'ack-protected-paths',
          by: 'h',
          subtaskId: 'W0',
          paths: ['AGENTS.md']
        })
      const open = (f: Fixture) => f.eval().waves[0]!.unacknowledgedProtectedPaths
      const f = new Fixture().run().build('W0', 20, { audit })
      expect(open(f)).toEqual(['AGENTS.md'])
      expect(open(accept(f))).toBeUndefined()
      f.land(T01, 11, { scopeId: 'W0', kind: 'integration-fix' }).build('W0', 21, { audit })
      expect(open(f)).toEqual(['AGENTS.md'])
    })

    it('names the builder of the asked subtask, and of a wave with nothing left to build', () => {
      const perWave = { ...config.builder.perWave, '0': 'codex' }
      const perSubtask = { ...config.builder.perSubtask, T02: 'agy-gemini' }
      const builder = { ...config.builder, perWave, perSubtask }
      const active = (f: Fixture) => f.eval({ ...running, config: { ...config, builder } }).activeBuilder
      const f = new Fixture().run()
      expect(active(f)).toBe('codex')
      f.records.run[0]!.selection = { subtaskId: 'T02' }
      expect(active(f)).toBe('agy-gemini')
      expect(active(new Fixture().run().land(T01, 11).land(T02, 12))).toBe('codex')
    })

    it('names the builder configured for the wave scope when no subtask is left', () => {
      const perSubtask = { ...config.builder.perSubtask, W0: 'agy-gemini' }
      const builder = { ...config.builder, perSubtask }
      const f = new Fixture().run().land(T01, 11).land(T02, 12)
      expect(f.eval({ ...running, config: { ...config, builder } }).activeBuilder).toBe('agy-gemini')
    })

    it('names the builder at work, the last verified commit and the manual work', () => {
      const f = new Fixture().run()
      expect(f.eval()).not.toHaveProperty('activeBuilder')
      expect(f.eval(running).activeBuilder).toBe(config.builder.agent)
      f.records.run[0]!.selection = { builder: 'codex' }
      expect(f.eval(running).activeBuilder).toBe('codex')
      expect(f.eval()).not.toHaveProperty('lastVerifiedCommitSha')
      expect(finished().eval().lastVerifiedCommitSha).toBe(TIP)
      const manualWork = [{ path: '.agents/x.md', instructions: 'do it' }]
      expect(f.eval({ graph: { ...GRAPH2, manualWork } }).manualWork).toEqual(manualWork)
      expect(f.eval()).not.toHaveProperty('manualWork')
    })
  })

  describe('ready to merge', () => {
    it('needs the final gate on the current code tree, graph and config', () => {
      const f = finished()
      expect(f.eval()).toMatchObject({ readyToMerge: true, currentWave: null, pause: null })
      // Artifact commits move the tip but not the code tree.
      expect(f.eval({ gitFacts: facts(f, TIP_TREE) }).readyToMerge).toBe(true)
      expect(f.eval({ gitFacts: facts(f, git(201)) }).readyToMerge).toBe(false)
      expect(f.eval({ graphSha256: sha(9) }).readyToMerge).toBe(false)
      expect(f.eval({ config: { ...config, checks: ['x'] } }).readyToMerge).toBe(false)
      const more = [...config.integrationReviewPasses, pass('extra')]
      expect(f.eval({ config: { ...config, integrationReviewPasses: more } }).readyToMerge).toBe(
        false
      )
    })

    it('is withdrawn by a later failure or a non-final gate', () => {
      expect(finished().check('W1', TIP_TREE, false, { kind: 'manual' }).eval().readyToMerge).toBe(
        false
      )
      expect(finished().gate(1, ['T02']).eval().readyToMerge).toBe(false)
    })

    it('explains why a finished run is no longer ready', () => {
      const f = finished().end({ outcome: 'ready-to-merge', reasons: [] })
      expect(f.eval().pause).toBeNull()
      expect(f.eval({ graphSha256: sha(9) }).pause?.reason).toBe('stopped')
    })
  })

  describe('escalations', () => {
    const escalate = (f: Fixture) =>
      f.add('escalation', {
        scopeId: 'T01',
        evidence: 'e',
        proposedPlanDelta: 'd',
        masterSha256: MASTER,
        source: { kind: 'build', recordPath: 'T01/build-01.json' }
      })

    it('stay open until the plan changes or a human dismisses them', () => {
      const f = escalate(new Fixture().run())
      expect(f.eval()).toMatchObject({ readySubtaskIds: [], openEscalations: [{ id: 'E01' }] })
      expect(T1(f).status).toBe('escalated')
      expect(f.eval({ masterSha256: sha(3) }).openEscalations).toEqual([])
      f.add('decision', {
        kind: 'dismiss-escalation',
        by: 'human',
        escalationId: 'E01',
        rationale: 'The plan already covers this case.'
      })
      expect(f.eval()).toMatchObject({ openEscalations: [], readySubtaskIds: ['T01'] })
    })

    it('block merging, also when the record is unreadable', () => {
      expect(escalate(finished()).eval().readyToMerge).toBe(false)
      const f = finished()
      f.records.corrupt.push({
        path: 'escalations/E01.json',
        kind: 'escalation',
        scopeId: null,
        number: 1,
        error: 'bad'
      })
      expect(f.eval().readyToMerge).toBe(false)
    })
  })

  describe('pause', () => {
    it.each(PauseReasonSchema.options)('reports %s from the run-end record', (reason) => {
      const state = new Fixture()
        .run()
        .build('T01', 20)
        .end({ reasons: [{ reason, message: 'm', scopeId: 'T01', evidencePaths: ['T01/x'] }] })
        .eval()
      const expected = { reason, message: 'm', scopeId: 'T01', evidencePaths: ['T01/x'] }
      expect(state.pause).toEqual(expected)
      expect(state.subtasks[0]).toMatchObject({ status: 'paused', pause: expected })
    })

    it('is interrupted without a run-end, and null while running', () => {
      const f = new Fixture().run().end().run().build('T01', 20)
      expect(f.eval().pause).toMatchObject({
        reason: 'interrupted',
        evidencePaths: ['runs/run-02.json']
      })
      expect(f.eval({ leases: [{ command: 'check' }] }).pause?.reason).toBe('interrupted')
      expect(f.eval(running)).toMatchObject({ running: true, pause: null })
      expect(T1(f, running).status).toBe('in-progress')
      expect(new Fixture().eval(running)).toMatchObject({ started: false, running: true })
    })
  })

  it('waits for every reviewer assigned to an all-peers round', () => {
    const peers = { ...config, codeReviewPasses: [pass('code', { reviewers: 'all-peers' })] }
    const f = new Fixture().run().build('T01', 20)
    f.review('T01', 'code', git(20), true, { roundSize: 2 })
    expect(T1(f, { config: peers }).passes[0]!.status).toBe('pending')
    f.review('T01', 'code', git(20), true, { roundSize: 2, reviewerAgentId: 'opencode' })
    expect(T1(f, { config: peers }).passes[0]!.status).toBe('approved')
  })

  it('lists protected paths until each is acknowledged for this subtask', () => {
    const paths = ['CLAUDE.md', 'AGENTS.md']
    const audit = {
      ...cleanAudit,
      ok: false,
      protected: paths,
      unacknowledgedProtected: paths,
      reason: 'protected-path' as const,
      repairMessage: 'm'
    }
    const ack = (f: Fixture, subtaskId: string, acked: string[]) =>
      f.add('decision', { kind: 'ack-protected-paths', by: 'h', subtaskId, paths: acked })
    const f = new Fixture().run().build('T01', 20, { audit })
    ack(f, 'T02', paths)
    ack(f, 'T01', ['CLAUDE.md'])
    expect(T1(f)).toMatchObject({ audit: 'failed', unacknowledgedProtectedPaths: ['AGENTS.md'] })
    ack(f, 'T01', ['AGENTS.md'])
    expect(T1(f)).toMatchObject({ audit: 'passed', unacknowledgedProtectedPaths: [] })
  })

  it('renders deterministic Markdown that record text cannot break', () => {
    const graph = graphOf({ ...T01, title: 'a | b\n# <script>x</script> [l](u)' })
    const state = new Fixture().run().build('T01', 20, { unsandboxed: true }).end().eval({ graph })
    const markdown = renderImplementationMarkdown(state)
    expect(renderImplementationMarkdown(structuredClone(state))).toBe(markdown)
    expect(markdown).toContain('a \\| b # &lt;script&gt;x&lt;/script&gt; \\[l\\](u)')
    expect(markdown).toContain('- **Paused:** `stopped`')
    expect(markdown).toContain('(built on this machine)')
  })
})
