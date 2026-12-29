import { describe, expect, it, vi } from 'vitest'
import { resolveEffectiveConfig } from '../../schemas/presets'
import { loadManifest, saveManifestUnsafe } from '../locks'
import { HardenedGit } from './gitPlumbing'
import {
  applyAcceptedFinalBaseline,
  checkBaseline,
  findReachableWaves,
  findRedBaseline,
  requireApprovedGraph,
  runPreflight,
  type PreflightInput
} from './preflight'
import type { CheckRecord, DecisionRecord } from '../../schemas/implementation'
import type { CheckRunner, RunContext } from './contracts'
import { computeFinalGateConfigHash } from './hashing'
import { createEmptyRecords } from './records'
import { GRAPH, installLandingFixture, put, sh, taskDir, writeApprovedTask, repo } from './testing/landingFixture'
import { pass } from './testing/runnerFixture'

installLandingFixture()

const config = resolveEffectiveConfig({ version: 1, implementation: { enabled: true, codeReviewPasses: [pass('p1')] } })
const editManifest = (edit: (m: ReturnType<typeof loadManifest>) => void) => {
  const manifest = loadManifest(taskDir)
  edit(manifest)
  saveManifestUnsafe(taskDir, manifest)
}

describe('requireApprovedGraph', () => {
  it('returns the graph with the hashes everything is bound to', () => {
    const hashes = writeApprovedTask()
    // The shared fixture does not bind its graph to a plan.
    expect(requireApprovedGraph(taskDir, config)).toMatchObject({ ...hashes, graph: { subtasks: GRAPH.subtasks } })
  })

  it('names the setting when implementation is off', () => {
    expect(() => requireApprovedGraph(taskDir, resolveEffectiveConfig({ version: 1 }))).toThrow(
      /`implementation.enabled`/
    )
  })

  it.each([
    ['a machine approval', (m) => (m.approval!.status = 'APPROVED_AUTO'), /A human has to approve/],
    ['no approval', (m) => delete m.approval, /not approved/],
    ['an approval of an older plan', (m) => (m.approval!.approvedSha256 = 'x'), /not approved/],
    ['a graph of an older plan', (m) => (m.taskGraph!.approvedMasterSha256 = 'x'), /smartflows split/],
    ['an edited graph', (m) => (m.taskGraph!.sha256 = 'x'), /smartflows split/]
  ] as Array<[string, (m: ReturnType<typeof loadManifest>) => void, RegExp]>)(
    'refuses %s',
    (_name, edit, message) => {
      writeApprovedTask()
      editManifest(edit)
      expect(() => requireApprovedGraph(taskDir, config)).toThrow(message)
    }
  )
})

describe('runPreflight', () => {
  const ready = { ok: true as const, driverId: 'docker' as const, readiness: { available: true }, unsandboxed: false, warnings: [] }
  const run = async (over: Partial<PreflightInput> = {}) => {
    const git = await HardenedGit.open(repo)
    return runPreflight({
      git, config, graph: GRAPH, subtasks: GRAPH.subtasks,
      sandbox: { select: async () => ready },
      detect: { build: async () => ({}), review: async () => ({}) },
      tipSha: sh(['rev-parse', 'HEAD']),
      ...over
    })
  }
  const loggedOut = { installed: true, authStatus: 'missing' as const }
  // OpenCode's free models need no login, so it only counts as missing when it is not installed.
  const nobody = { 'claude-code': loggedOut, codex: loggedOut, antigravity: loggedOut, opencode: { installed: false, authStatus: 'unknown' as const } }

  it('passes a healthy repository without warnings', async () => {
    expect(await run()).toMatchObject({ ok: true, warnings: [], selection: { driverId: 'docker' } })
  })

  it('stops before any build when the sandbox, a builder or a reviewer is missing', async () => {
    const select = async () => ({ ok: false as const, reason: 'sandbox-unavailable' as const, detail: 'No Docker.', remediation: 'Start it.', attempts: [] })
    expect(await run({ sandbox: { select } })).toMatchObject({ reason: 'sandbox-unavailable', message: 'No Docker. Start it.' })
    expect(await run({ detect: { build: async () => nobody, review: async () => ({}) } })).toMatchObject({ reason: 'agent-unavailable' })
    expect(await run({ detect: { build: async () => ({}), review: async () => nobody } })).toMatchObject({ reason: 'agent-unavailable' })
    await expect(run({ gitVersionProbe: async () => ({ ok: false, version: '2.30.0', minimum: '2.41' }) })).rejects.toThrow(/git 2\.41/)
  })

  it('looks for agents only when something is left to build', async () => {
    const build = vi.fn(async () => nobody)
    expect(await run({ subtasks: [], detect: { build, review: build } })).toMatchObject({ ok: true })
    expect(build).not.toHaveBeenCalled()
  })

  it('warns about dirty owned paths, submodules and LFS, and leaves the checkout alone', async () => {
    put('.gitattributes', '*.bin filter=lfs diff=lfs\n')
    sh(['add', '.gitattributes'])
    sh(['update-index', '--add', '--cacheinfo', `160000,${sh(['rev-parse', 'HEAD'])},sub`])
    sh(['commit', '-qm', 'more'])
    put('src/a.ts', 'dirty\n')
    put('docs/x.md', 'unowned\n')
    const before = sh(['status', '--porcelain'])
    const { warnings } = (await run()) as { warnings: string[] }
    expect(warnings).toEqual([
      expect.stringContaining('submodules'), expect.stringContaining('LFS'), expect.stringMatching(/: src\/a\.ts$/)
    ])
    expect(sh(['status', '--porcelain'])).toBe(before)
  })
})

describe('integration reviewers', () => {
  const two = {
    ...GRAPH,
    subtasks: [
      { ...GRAPH.subtasks[0]!, id: 'T01', wave: 0, ownedPaths: ['.claude/settings.json'] },
      { ...GRAPH.subtasks[0]!, id: 'T02', wave: 1, ownedPaths: ['src/b.ts'] }
    ]
  }
  const fixed = resolveEffectiveConfig({
    version: 1,
    implementation: {
      enabled: true,
      builder: { agent: 'claude-opus', perSubtask: { T02: 'codex' } },
      codeReviewPasses: [],
      integration: { reviewWaves: 'final' },
      integrationReviewPasses: [{ id: 'i1', rubric: 'builtin:code-review', reviewers: 'different-family', defaultReviseRounds: 1 }]
    }
  })
  // Only the CLIs of the two builders are logged in.
  const loggedOut = { installed: true, authStatus: 'missing' as const }
  const onlyBuilders = { antigravity: loggedOut, opencode: { installed: false, authStatus: 'unknown' as const } }
  const run = async (over: Partial<PreflightInput> = {}) => {
    const git = await HardenedGit.open(repo)
    return runPreflight({
      git, config: fixed, graph: two, subtasks: two.subtasks, reachableWaves: [1],
      sandbox: {
        select: async () => ({ ok: true, driverId: 'docker', readiness: { available: true }, unsandboxed: false, warnings: [] })
      },
      detect: { build: async () => ({}), review: async () => onlyBuilders },
      tipSha: sh(['rev-parse', 'HEAD']),
      ...over
    })
  }

  it('pauses when the builders of the covered waves leave nobody to review', async () => {
    expect(await run()).toMatchObject({ ok: false, reason: 'agent-unavailable' })
    // With every wave reviewed, the last one covers only its own builder.
    const every = { ...fixed, implementation: { ...fixed.implementation, integration: { ...fixed.implementation.integration, reviewWaves: 'every' as const } } }
    expect(await run({ config: every })).toMatchObject({ ok: true })
  })

  it('counts who really wrote landed work, not the configured builder', async () => {
    const record = (scopeId: string, agentId: string) => ({
      build: { id: 'build-01', scopeId, agentId, family: agentId === 'codex' ? 'openai' : 'anthropic', cause: 'initial', treeSha: 'a', startTreeSha: 'b', report: null, createdAt: '2026-01-01T00:00:00Z' },
      landing: { scopeId, buildId: 'build-01' }
    })
    const landed = record('T01', 'codex')
    const inputs = {
      subtasks: [two.subtasks[1]!],
      landed: { subtaskIds: ['T01'], records: { build: [landed.build], landing: [landed.landing] } as never }
    }
    // Wave 0 was built by codex after a fallback, so claude-opus is free to review.
    expect(await run(inputs)).toMatchObject({ ok: true })
    const planned = record('T01', 'claude-opus')
    expect(
      await run({ ...inputs, landed: { subtaskIds: ['T01'], records: { build: [planned.build], landing: [planned.landing] } as never } })
    ).toMatchObject({ reason: 'agent-unavailable' })
  })

  it('checks a gate that has nothing left to build, and warns about agent settings', async () => {
    expect(await run({ subtasks: [] })).toMatchObject({ reason: 'agent-unavailable' })
    expect(await run({ reachableWaves: [] })).toMatchObject({
      ok: true,
      warnings: [expect.stringContaining('T01 owns agent settings')]
    })
  })

  it('knows which wave gates a selection can reach', () => {
    const state = (landed: string[]) => ({
      landedSubtaskIds: landed,
      waves: [0, 1].map((wave) => ({ wave, status: 'open' as const, subtaskIds: [], checks: 'none' as const, passes: [] }))
    })
    expect(findReachableWaves(two, state([]), {})).toEqual([0, 1])
    expect(findReachableWaves(two, state([]), { wave: 0 })).toEqual([0])
    expect(findReachableWaves(two, state([]), { subtaskId: 'T01' })).toEqual([0])
    const wide = { ...two, subtasks: [...two.subtasks, { ...two.subtasks[1]!, id: 'T03' }] }
    expect(findReachableWaves(wide, state(['T01']), { subtaskId: 'T02' })).toEqual([])
  })
})

describe('final baseline', () => {
  const config = resolveEffectiveConfig({
    version: 1,
    implementation: { enabled: true, checks: ['lint'], finalChecks: ['slow'] }
  })
  const ctx = { slug: 'demo', branch: 'smartflows/demo', configHash: 'b'.repeat(64), graphSha256: 'a'.repeat(64), unsandboxed: false, signal: new AbortController().signal } as RunContext
  const finalHash = computeFinalGateConfigHash(config.implementation)
  const record = (id: string, over: Partial<CheckRecord> = {}) =>
    ({ id, scopeId: 'baseline', codeTreeSha: 'c', configHash: ctx.configHash, passed: false, results: [], ...over }) as CheckRecord
  const red = record('check-01')
  const redFinal = record('check-02', {
    final: true,
    configHash: finalHash,
    results: [{ command: 'slow', status: 'failed', exitCode: 1, durationMs: 1, outputTail: '', failureFingerprint: 'f1' }]
  })
  const ack = (id: string) => ({ kind: 'ack-baseline', checkPath: `baseline/${id}.json` }) as DecisionRecord
  const records = (check: CheckRecord[], ...decision: DecisionRecord[]) => ({ ...createEmptyRecords(), check, decision })

  it('accepts each kind on its own', () => {
    expect(findRedBaseline(records([red, redFinal]))).toMatchObject({ checkPath: 'baseline/check-02.json' })
    expect(findRedBaseline(records([red, redFinal], ack('check-01')))).toMatchObject({ checkPath: 'baseline/check-02.json' })
    expect(findRedBaseline(records([red, redFinal], ack('check-02')))).toMatchObject({ checkPath: 'baseline/check-01.json' })
    expect(findRedBaseline(records([red, redFinal], ack('check-01'), ack('check-02')))).toBeNull()
  })

  it('names the newer final record, not an older normal one that is still open', () => {
    const newer = record('check-03', { final: true, configHash: finalHash })
    expect(findRedBaseline(records([red, newer]))).toMatchObject({ checkPath: 'baseline/check-03.json' })
  })

  it('does not let one acceptance stand for the other kind', async () => {
    const run = vi.fn<CheckRunner['run']>(async () => ({ ok: true, record: red, recordPath: 'x' }))
    const params = { ctx, config, checks: { run }, treeSha: 'c', codeTreeSha: 'c', records: records([red, redFinal], ack('check-01')) }
    expect(await checkBaseline(params)).toEqual({ ok: true })
    expect(run).not.toHaveBeenCalled()
    // The red final record is known but not accepted, so it runs again.
    await checkBaseline({ ...params, final: true })
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ commands: ['slow'], configHash: finalHash, final: true }))
  })

  it('leaves no repair for failures that were all accepted, and only then', () => {
    const failure = {
      ok: false as const, reason: 'checks-failed' as const, message: 'red', evidencePaths: [],
      repairable: true, repairMessage: 'fix', fingerprints: { slow: 'f1' }
    }
    const apply = (over: object = {}, decision = [ack('check-02')]) =>
      applyAcceptedFinalBaseline({ failure: { ...failure, ...over }, records: records([redFinal], ...decision), config, ctx })
    const known = apply()
    expect(known).toMatchObject({ repairable: false, reason: 'checks-failed', message: expect.stringContaining('--resume') })
    expect(known).not.toHaveProperty('repairMessage')
    expect(apply({ fingerprints: { slow: 'f2' } }).repairable).toBe(true)
    expect(apply({ fingerprints: { slow: 'f1', lint: 'f3' } }).repairable).toBe(true)
    expect(apply({}, [ack('check-01')]).repairable).toBe(true)
  })
})
