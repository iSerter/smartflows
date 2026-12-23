import { describe, expect, it, vi } from 'vitest'
import { resolveEffectiveConfig } from '../../schemas/presets'
import { loadManifest, saveManifestUnsafe } from '../locks'
import { HardenedGit } from './gitPlumbing'
import { requireApprovedGraph, runPreflight, type PreflightInput } from './preflight'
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
