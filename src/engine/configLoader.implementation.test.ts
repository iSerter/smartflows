import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CliAgentRegistry } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createDefaultSandboxRegistry } from '../sandbox/createRegistry'
import { createFakeSandboxDriver, createGate } from '../sandbox/drivers/fake'
import { SandboxOwnership } from '../sandbox/ownership'
import type { ProcessResult, ProcessRunner } from '../sandbox/process'
import { SandboxRegistry } from '../sandbox/registry'
import {
  SandboxTeardownError,
  SecretPayload,
  type CredentialBridge,
  type SandboxDriver,
  type SandboxDriverId,
  type SandboxReadiness
} from '../sandbox/types'
import type { SubtaskNode } from '../schemas/artifacts'
import type { ReviewPassConfig } from '../schemas/config'
import { resolveEffectiveConfig } from '../schemas/presets'
import {
  collectAlertsForProject,
  loadProjectConfig,
  previewBatchCost,
  runDoctor,
  saveProjectConfig,
  type SandboxProbeOptions
} from './configLoader'

let root: string
let repoRoot: string
let homeDir: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-doctor-'))
  repoRoot = path.join(root, 'repo')
  homeDir = path.join(root, 'home')
  fs.mkdirSync(repoRoot)
  // The permission check of the Codex login must not look at the real one.
  vi.stubEnv('CODEX_HOME', path.join(root, 'codex'))
})
afterEach(() => {
  vi.unstubAllEnvs()
  fs.rmSync(root, { recursive: true, force: true })
})

// ── Doctor ─────────────────────────────────────────────────────────────

const SECRET = 'secret-token-value-that-must-not-leak'

function bridge(missing: string[] = []): CredentialBridge & { asked: string[] } {
  const asked: string[] = []
  const stage: CredentialBridge['stage'] = async ({ provider }) => {
    asked.push(provider)
    return missing.includes(provider)
      ? { available: false, reason: 'missing', detail: `No ${provider} login.`, remediation: `Sign in to ${provider}.` }
      : { available: true, payload: new SecretPayload(SECRET), unverified: true }
  }
  return { asked, stage, restage: stage, allowedHosts: () => [] }
}

const driver = (
  id: SandboxDriverId,
  readiness: SandboxReadiness,
  over: Partial<SandboxDriver> = {}
): SandboxDriver => ({ ...createFakeSandboxDriver({ readiness }), id, ...over })

function registryOf(drivers: SandboxDriver[], isOwnerAlive = () => true): SandboxRegistry {
  return new SandboxRegistry({
    drivers: Object.fromEntries(drivers.map((d) => [d.id, () => d])),
    maxConcurrent: 1,
    ownership: new SandboxOwnership({ homeDir }),
    isOwnerAlive
  })
}

const READY: SandboxReadiness = {
  available: true, version: '29', imageDigest: 'sha256:abc', architecture: 'arm64'
}
const NO_IMAGE: SandboxReadiness = {
  available: false,
  detail: "The sandbox image 'x:1' is missing.",
  remediation: 'Run `smartflows sandbox build`.'
}
const NOT_INSTALLED: SandboxReadiness = { available: false, detail: 'Not found.', remediation: 'Install it.' }

function setup(config: object | null, sandbox: SandboxProbeOptions) {
  if (config) {
    fs.writeFileSync(path.join(repoRoot, 'smartflows.json'), JSON.stringify({ version: 1, ...config }))
  }
  const detected = { installed: true, authStatus: 'ok', authMethod: 'oauth' }
  const agentRegistry = {
    detectAll: async () => ({
      'claude-code': detected, antigravity: detected, codex: detected, opencode: detected
    })
  } as unknown as CliAgentRegistry
  return {
    repoRoot,
    homeDir,
    workRootDir: path.join(homeDir, 'work'),
    registry: agentRegistry,
    includeUsageProbe: false,
    ghAuthProbe: async () => ({ installed: true, ok: true, detail: '' }),
    headlessProbe: async () => ({
      platform: 'linux' as const, isHeadless: false, hasDbusSession: true, underSystemd: false
    }),
    gitVersionProbe: async () => ({ ok: true, version: '2.50.0', minimum: '2.41' }),
    credentialBridge: bridge(),
    platform: 'linux' as const,
    ...sandbox
  }
}

const ENABLED = { preset: 'full-factory', implementation: { sandbox: { backend: 'auto' } } }
const sandboxAlerts = (alerts: { id: string }[]) =>
  alerts.map((a) => a.id).filter((id) => id.startsWith('sandbox-'))

describe('doctor sandbox section', () => {
  it('reports backends, logins, git and disk usage without any secret', async () => {
    const entry = path.join(homeDir, 'cache/dependencies/entries/repo/shared/key')
    fs.mkdirSync(entry, { recursive: true })
    fs.writeFileSync(path.join(entry, 'file'), 'x'.repeat(100))
    const report = await runDoctor(
      setup(ENABLED, { sandboxRegistry: registryOf([driver('docker', READY), driver('bwrap', NOT_INSTALLED)]) })
    )
    expect(report.sandbox).toMatchObject({
      enabled: true,
      configuredBackend: 'auto',
      selected: 'docker',
      tried: ['docker'],
      git: { ok: true, version: '2.50.0', minimum: '2.41' },
      backends: [
        { ...READY, driverId: 'docker', status: 'ready', image: 'present' },
        { ...NOT_INSTALLED, driverId: 'bwrap', status: 'unavailable', image: 'unknown' }
      ],
      disk: { dependencyCacheBytes: 100, buildTreeBytes: 0 },
      reaped: [],
      teardownFailures: [],
      unreadableOwnerRecords: []
    })
    expect(report.sandbox!.logins.map((l) => [l.provider, l.agentIds, l.available])).toEqual([
      ['claude-code', ['claude-opus'], true],
      ['antigravity', ['agy-gemini'], true],
      ['codex', ['codex'], true],
      ['opencode', ['opencode'], true]
    ])
    expect(JSON.stringify(report)).not.toContain(SECRET)
    expect(JSON.stringify(report.sandbox)).not.toContain('payload')
    expect(sandboxAlerts(report.alerts)).toEqual([])
  })

  it('measures build trees of a live owner', async () => {
    const work = path.join(homeDir, 'work', 'other-repo', 'build-1')
    fs.mkdirSync(work, { recursive: true })
    fs.writeFileSync(path.join(work, 'file'), 'x'.repeat(64 * 1024))
    const report = await runDoctor(setup(null, { sandboxRegistry: registryOf([]) }))
    expect(report.sandbox!.disk.buildTreeBytes).toBeGreaterThanOrEqual(64 * 1024)
  })

  it('keeps planning healthy and quiet while implementation is disabled', async () => {
    const credentialBridge = bridge(['claude-code'])
    const probeTart = vi.fn(async () => READY)
    const report = await runDoctor(
      setup(null, {
        credentialBridge,
        platform: 'darwin',
        gitVersionProbe: async () => ({ ok: false, version: '2.30', minimum: '2.41' }),
        sandboxRegistry: registryOf([
          driver('tart', READY, { probe: probeTart }),
          driver('docker', NOT_INSTALLED)
        ])
      })
    )
    expect(report.overallHealthy).toBe(true)
    expect(report.alerts).toEqual([])
    expect(report.sandbox).toMatchObject({ enabled: false, selected: null, logins: [] })
    expect(report.sandbox!.backends[0]).toMatchObject({ driverId: 'tart', status: 'skipped' })
    expect(credentialBridge.asked).toEqual([])
    expect(probeTart).not.toHaveBeenCalled()
  })

  it('raises alerts for an enabled project, but leaves planning health alone', async () => {
    const report = await runDoctor(
      setup(
        { ...ENABLED, implementation: { sandbox: { backend: 'auto', allowUnsafeLocal: true } } },
        {
          credentialBridge: bridge(['claude-code']),
          gitVersionProbe: async () => ({ ok: false, version: '2.30', minimum: '2.41' }),
          sandboxRegistry: registryOf([driver('docker', NOT_INSTALLED)])
        }
      )
    )
    expect(sandboxAlerts(report.alerts).sort()).toEqual([
      'sandbox-builder-login-claude-opus',
      'sandbox-git-version',
      'sandbox-legacy-names',
      'sandbox-no-backend'
    ])
    expect(report.overallHealthy).toBe(true)
  })

  it('counts builders as required agents only when implementation is enabled', async () => {
    const run = (enabled: boolean) => {
      const params = setup(
        {
          agents: {
            planner: { provider: 'claude-code', model: 'opus', family: 'anthropic' },
            maker: { provider: 'codex', model: 'gpt', family: 'openai' }
          },
          fallbacks: { maker: [] },
          planning: {
            clarify: { enabled: false, agent: 'planner' },
            proposals: { agents: ['planner'] },
            synthesis: { agent: 'planner', decomposerAgent: 'planner' }
          },
          implementation: { enabled, builder: { agent: 'maker' } }
        },
        { sandboxRegistry: registryOf([driver('docker', READY)]) }
      )
      const missing = { installed: false, authStatus: 'missing' }
      const ok = { installed: true, authStatus: 'ok' }
      params.registry = {
        detectAll: async () => ({ 'claude-code': ok, antigravity: ok, codex: missing, opencode: ok })
      } as unknown as CliAgentRegistry
      return runDoctor(params)
    }
    expect((await run(false)).overallHealthy).toBe(true)
    const enabled = await run(true)
    expect(enabled.overallHealthy).toBe(false)
    expect(enabled.alerts.map((a) => a.id)).toContain('agent-auth-maker')
  })

  it('stops waiting for a slow probe and says so', async () => {
    const gate = createGate()
    const report = await runDoctor(
      setup(ENABLED, {
        platform: 'darwin',
        sandboxProbeTimeoutMs: 20,
        sandboxRegistry: registryOf([
          driver('tart', READY, { probe: () => gate.wait.then(() => READY) }),
          driver('docker', READY)
        ])
      })
    )
    gate.release()
    expect(report.sandbox!.backends[0]).toEqual({
      driverId: 'tart',
      status: 'timed-out',
      image: 'unknown',
      available: false,
      detail: 'The probe did not finish within 0.02 s.'
    })
    expect(report.sandbox).toMatchObject({ selected: 'docker', tried: ['tart', 'docker'] })
  })

  it('reaps only resources of dead owners and reports failed removals', async () => {
    const reap = (id: SandboxDriverId, fail = false): SandboxDriver =>
      driver(id, READY, {
        async reapOrphans(isAlive) {
          const names = ownership.listOrphans(isAlive, id).map((r) => r.sessionId)
          if (fail) throw new SandboxTeardownError('sf-stuck', new Error('busy'))
          return names
        }
      })
    const ownership = new SandboxOwnership({ homeDir, pid: 1111, processStartTime: 'dead' })
    const live = new SandboxOwnership({ homeDir, pid: 2222, processStartTime: 'live' })
    ownership.claim({ sessionId: 'gone', runId: 'r', driverId: 'docker' })
    ownership.claim({ sessionId: 'stuck', runId: 'r', driverId: 'tart' })
    live.claim({ sessionId: 'working', runId: 'r', driverId: 'docker' })
    fs.writeFileSync(path.join(ownership.dir, 'broken.json'), '{')
    const sandboxRegistry = new SandboxRegistry({
      drivers: { docker: () => reap('docker'), tart: () => reap('tart', true) },
      maxConcurrent: 1,
      ownership,
      isOwnerAlive: (pid) => pid === 2222
    })

    // Reading alerts must not remove anything.
    await collectAlertsForProject(setup(ENABLED, { sandboxRegistry }))
    expect(ownership.list().records).toHaveLength(3)

    const report = await runDoctor(setup(null, { sandboxRegistry }))
    expect(report.sandbox).toMatchObject({
      reaped: ['gone'],
      teardownFailures: [{ driverId: 'tart', message: expect.stringContaining('sf-stuck') }],
      unreadableOwnerRecords: [path.join(ownership.dir, 'broken.json')]
    })
    expect(ownership.list().records.map((r) => r.sessionId)).toEqual(['stuck', 'working'])
    expect(report.warnings.join()).toContain('sf-stuck')
  })

  it('recognizes a missing image from the real drivers', async () => {
    const bundleDir = path.join(root, 'bundles')
    fs.mkdirSync(bundleDir)
    for (const f of ['guest-runner.mjs', 'egress-proxy.mjs']) fs.writeFileSync(path.join(bundleDir, f), '')
    const result = (over: Partial<ProcessResult>): ProcessResult => ({
      status: 'exited', exitCode: 0, signal: null, stdout: '', stderr: '', truncated: false,
      durationMs: 1, ...over
    })
    const run: ProcessRunner = async ([tool, verb]) => {
      if (tool === 'docker' && verb === 'info') {
        return result({
          stdout: JSON.stringify({
            version: '29.0', os: 'linux', cpus: 2, memoryLimit: true, pidsLimit: true, security: []
          })
        })
      }
      if (tool === 'docker') return result({ exitCode: 1, stderr: 'Error: No such image: x' })
      throw Object.assign(new Error('not found'), { code: 'ENOENT' })
    }
    const report = await runDoctor(
      setup(ENABLED, {
        sandboxRegistry: createDefaultSandboxRegistry({ homeDir, bundleDir, run, platform: 'linux' })
      })
    )
    expect(report.sandbox!.backends.find((b) => b.driverId === 'docker')).toMatchObject({
      status: 'unavailable', image: 'missing', version: '29.0'
    })
    expect(report.alerts.find((a) => a.id === 'sandbox-image-missing')?.remediation).toContain(
      'smartflows sandbox build'
    )
  })
})

describe('doctor for builds on this machine', () => {
  const local = { preset: 'full-factory' }

  it('needs no sandbox and reads no login file', async () => {
    const probe = vi.fn(async () => READY)
    const credentialBridge = bridge()
    const report = await runDoctor(
      setup(local, {
        credentialBridge,
        sandboxRegistry: registryOf([driver('local', READY), driver('tart', READY, { probe })])
      })
    )
    expect(report.sandbox).toMatchObject({ configuredBackend: 'local', selected: 'local', logins: [] })
    expect(report.sandbox?.agentProblem).toBeUndefined()
    expect(sandboxAlerts(report.alerts)).toEqual([])
    expect(probe).not.toHaveBeenCalled()
    expect(credentialBridge.asked).toEqual([])
  })

  it('says when only one family can build and review', async () => {
    const one = { claude: { provider: 'claude-code', model: 'opus', family: 'anthropic' } }
    const params = setup(
      {
        agents: one,
        planning: {
          clarify: { enabled: false, agent: 'claude' },
          proposals: { agents: ['claude'], blind: true },
          synthesis: { agent: 'claude', decomposerAgent: 'claude' },
          masterReviewPasses: []
        },
        implementation: {
          enabled: true,
          builder: { agent: 'claude' },
          codeReviewPasses: [
            { id: 'code', rubric: 'builtin:code-review', reviewers: 'different-family', count: 1, defaultReviseRounds: 1 }
          ]
        }
      },
      { sandboxRegistry: registryOf([driver('local', READY)]) }
    )
    const report = await runDoctor(params)
    expect(report.sandbox?.agentProblem).toBeTruthy()
    expect(report.alerts.map((a) => a.id)).toContain('local-build-agents')
  })
})

describe('collectAlertsForProject', () => {
  it('neither probes nor reads logins while implementation is disabled', async () => {
    const probe = vi.fn(async () => NOT_INSTALLED)
    const credentialBridge = bridge()
    const alerts = await collectAlertsForProject(
      setup(null, {
        credentialBridge,
        sandboxRegistry: registryOf([driver('docker', NOT_INSTALLED, { probe })])
      })
    )
    expect(alerts).toEqual([])
    expect(probe).not.toHaveBeenCalled()
    expect(credentialBridge.asked).toEqual([])
  })

  it('never boots a VM, and makes no claim about a backend it skipped', async () => {
    const probe = vi.fn(async () => READY)
    const drivers = [driver('tart', READY, { probe }), driver('docker', NO_IMAGE)]
    const collect = (platform: NodeJS.Platform) =>
      collectAlertsForProject(setup(ENABLED, { platform, sandboxRegistry: registryOf(drivers) }))
    expect(sandboxAlerts(await collect('darwin'))).toEqual([])
    expect(sandboxAlerts(await collect('linux'))).toEqual(['sandbox-image-missing'])
    expect(probe).not.toHaveBeenCalled()
  })
})

describe('doctor and alerts for named workflows', () => {
  it('warns on a broken named workflow and on uncallable workflow agents while keeping the project healthy', async () => {
    const params = setup(
      {
        preset: 'plan-standard',
        workflows: {
          broken: {
            extends: 'plan-standard',
            planning: { proposals: { agents: ['ghost-agent'] } }
          },
          'uses-codex': {
            extends: 'plan-standard',
            planning: { proposals: { agents: ['claude-opus', 'codex'] } }
          }
        }
      },
      { sandboxRegistry: registryOf([driver('docker', READY)]) }
    )
    const ok = { installed: true, authStatus: 'ok', authMethod: 'oauth' }
    const missing = { installed: false, authStatus: 'missing' }
    params.registry = {
      detectAll: async () => ({
        'claude-code': ok,
        antigravity: ok,
        codex: missing,
        opencode: ok
      })
    } as unknown as CliAgentRegistry

    const report = await runDoctor(params)
    expect(report.overallHealthy).toBe(true)

    const brokenAlert = report.alerts.find((a) => a.id === 'workflow-broken-broken')
    expect(brokenAlert).toMatchObject({ severity: 'warning' })
    expect(brokenAlert?.detail).toContain('ghost-agent')
    expect(report.warnings).toContain(brokenAlert!.title)

    const agentAlert = report.alerts.find((a) => a.id === 'workflow-agents-uses-codex')
    expect(agentAlert).toMatchObject({ severity: 'warning' })
    expect(agentAlert?.detail).toContain('codex')
    expect(report.warnings).toContain(agentAlert!.title)
  })

  it('triggers sandbox readiness checks in runDoctor and collectAlertsForProject when a named workflow builds', async () => {
    const configWithBuildingWorkflow = {
      preset: 'plan-standard',
      implementation: { sandbox: { backend: 'auto' } },
      workflows: {
        ship: { extends: 'quick-build' }
      }
    }
    const probe = vi.fn(async () => NOT_INSTALLED)
    const credentialBridge = bridge(['claude-code'])

    const report = await runDoctor(
      setup(configWithBuildingWorkflow, {
        credentialBridge,
        sandboxRegistry: registryOf([driver('docker', NOT_INSTALLED, { probe })])
      })
    )
    expect(report.overallHealthy).toBe(true)
    expect(report.sandbox?.enabled).toBe(true)
    expect(probe).toHaveBeenCalled()
    expect(sandboxAlerts(report.alerts).sort()).toEqual([
      'sandbox-builder-login-claude-opus',
      'sandbox-no-backend'
    ])

    const alertsProbe = vi.fn(async () => NO_IMAGE)
    const alerts = await collectAlertsForProject(
      setup(configWithBuildingWorkflow, {
        credentialBridge: bridge(),
        sandboxRegistry: registryOf([driver('docker', NO_IMAGE, { probe: alertsProbe })])
      })
    )
    expect(alertsProbe).toHaveBeenCalled()
    expect(sandboxAlerts(alerts)).toEqual(['sandbox-image-missing'])
  })
})

// ── Preview ────────────────────────────────────────────────────────────

const subtask = (id: string, wave: number): SubtaskNode => ({
  id, slug: id.toLowerCase(), title: id, wave, isSharedContractWave0: false, dependsOn: [],
  ownedPaths: [`src/${id}/**`], verifyCommands: ['true'], specMarkdown: id
})
/** One subtask, then two that may rebase onto each other. */
const graph = { subtasks: [subtask('T01', 0), subtask('T02', 1), subtask('T03', 1)] }

const implement = (
  preset: 'full-factory' | 'quick-build',
  over: Partial<Parameters<typeof previewBatchCost>[0]> = {}
) =>
  previewBatchCost({
    action: 'implement',
    config: resolveEffectiveConfig({ version: 1, preset }),
    graph,
    ...over
  })

const sum = (counts: object): number => Object.values(counts).reduce((a: number, b: number) => a + b, 0)

describe('previewBatchCost for split', () => {
  it('shows the configured soft target without adding runs', () => {
    const preview = (planning?: object) =>
      previewBatchCost({ action: 'split', config: resolveEffectiveConfig({ version: 1, planning }) })
    expect(preview()).toMatchObject({
      totalPlannedRuns: 1,
      notes: ['Soft target: 3–10 subtasks. A split may exceed it with a justification.']
    })
    const synthesis = {
      agent: 'claude-opus', decomposerAgent: 'claude-opus', targetSubtasks: { min: 2, max: 5 }
    }
    expect(preview({ synthesis }).notes).toEqual([
      'Soft target: 2–5 subtasks. A split may exceed it with a justification.'
    ])
  })
})

describe('previewBatchCost for implementation', () => {
  it('counts full-factory runs', () => {
    const p = implement('full-factory')
    // Per subtask: 1 build + 2 reviews. Per wave: 1 integration review.
    expect(p.minRuns).toBe(3 * 3 + 2)
    // Builder 1+2+2 and two passes of 2 rounds, plus one last-pass round for each of the
    // two siblings. Per wave: 2 review rounds, 1 fix and 2 repairs.
    expect(p.maxRuns).toBe(3 * (5 + 4) + 2 + 2 * (2 + 3))
    expect(p.byAgent['claude-opus']).toBe(3 * 5 + 2 * 3)
    expect(p.totalPlannedRuns).toBe(p.maxRuns)
    expect(sum(p.byAgent)).toBe(p.maxRuns)
    expect(sum(p.byProvider)).toBe(p.maxRuns)
    expect(p.requiresConfirmation).toBe(true)
  })

  it('counts quick-build runs with a single final integration review', () => {
    const p = implement('quick-build')
    expect(p.minRuns).toBe(3 * 2 + 1)
    expect(p.maxRuns).toBe(3 * (4 + 2) + 2 + (2 + 3))
  })

  it('leaves out landed subtasks and gates that must have passed', () => {
    const wave1 = implement('full-factory', { landedSubtaskIds: ['T01', 'T02'] })
    expect([wave1.minRuns, wave1.maxRuns]).toEqual([3 + 1, 9 + 1 + 5])
    // Nothing of wave 1 has landed, so the gate of wave 0 may still be open.
    const open = implement('full-factory', { landedSubtaskIds: ['T01'] })
    expect([open.minRuns, open.maxRuns]).toEqual([2 * 3 + 1, 2 * (9 + 1) + 2 * 5])
    const done = implement('full-factory', { landedSubtaskIds: ['T01', 'T02', 'T03'] })
    expect([done.minRuns, done.maxRuns]).toEqual([0, 5])
  })

  it('limits the count to a wave or a subtask', () => {
    const wave0 = implement('full-factory', { wave: 0 })
    expect([wave0.minRuns, wave0.maxRuns]).toEqual([4, 14])
    expect(implement('quick-build', { wave: 0 }).maxRuns).toBe(6)
    // T03 is still missing, so wave 1 does not reach its gate.
    const one = implement('full-factory', { subtaskId: 'T02', landedSubtaskIds: ['T01'] })
    expect([one.minRuns, one.maxRuns]).toEqual([3, 10 + 5])
    expect(() => implement('full-factory', { subtaskId: 'T99' })).toThrow(/Unknown subtask 'T99'/)
    expect(() => implement('full-factory', { wave: 7 })).toThrow(/no wave 7/)
  })

  it('confirms on the worst case, not on the minimum', () => {
    const config = resolveEffectiveConfig({
      version: 1, preset: 'full-factory', safety: { confirmBatchAboveRuns: 13 }
    })
    const at = (confirmBatchAboveRuns: number) =>
      implement('full-factory', {
        wave: 0,
        config: { ...config, safety: { ...config.safety, confirmBatchAboveRuns } }
      }).requiresConfirmation
    expect(at(13)).toBe(true)
    expect(at(14)).toBe(false)
  })

  it('follows builder overrides and never plans agents that cannot run in a sandbox', () => {
    const config = resolveEffectiveConfig({
      version: 1,
      preset: 'full-factory',
      implementation: { builder: { agent: 'claude-opus', perWave: { '0': 'opencode' }, perSubtask: { T02: 'codex' } } }
    })
    const builds = (over: object): Record<string, number> =>
      implement('full-factory', {
        config: { ...config, implementation: { ...config.implementation, codeReviewPasses: [], integrationReviewPasses: [] } },
        ...over
      }).byAgent
    expect(builds({})).toEqual({ opencode: 3, codex: 3, 'claude-opus': 3 })
    expect(builds({ builder: 'codex' })).toEqual({ codex: 9 })
    // Antigravity cannot build in a sandbox, so its first fallback does.
    expect(builds({ builder: 'agy-gemini', sandbox: 'docker' })).toEqual({ 'claude-opus': 9 })
    expect(builds({ builder: 'agy-gemini' })).toEqual({ 'agy-gemini': 9 })

    const full = implement('full-factory', { sandbox: 'docker' })
    expect(Object.keys(full.byAgent).sort()).toEqual(['claude-opus', 'opencode'])
    expect(() => implement('full-factory', { builder: 'nobody' })).toThrow(/Unknown agent/)
  })

  it('counts every reviewer of a pass', () => {
    const config = resolveEffectiveConfig({ version: 1, preset: 'quick-build' })
    config.agents['copilot'] = { ...config.agents['opencode']!, model: 'github-copilot/x' }
    const withPass = (pass: Partial<ReviewPassConfig>) => {
      const codeReviewPasses = [
        { id: 'p', rubric: 'builtin:security', reviewers: 'different-family' as const, defaultReviseRounds: 0, ...pass }
      ]
      return implement('quick-build', {
        config: { ...config, implementation: { ...config.implementation, codeReviewPasses } },
        wave: 0
      })
    }
    expect(withPass({ count: 2 }).minRuns).toBe(1 + 2)
    expect(withPass({ reviewers: ['opencode', 'copilot'] }).minRuns).toBe(1 + 2)
    const none = implement('quick-build', {
      wave: 0,
      config: { ...config, agents: { 'claude-opus': config.agents['claude-opus']! } }
    })
    expect(none.minRuns).toBe(1)
    expect(none.notes.join()).toContain("No configured agent can review pass 'code-review'")
  })

  it('plans no AI runs for checks', () => {
    const p = previewBatchCost({
      action: 'check', config: resolveEffectiveConfig({ version: 1, preset: 'full-factory' })
    })
    expect(p).toMatchObject({ totalPlannedRuns: 0, byAgent: {}, byProvider: {}, requiresConfirmation: false })
  })

  it('names the setting when implementation is disabled, and refuses to guess without a graph', () => {
    const disabled = previewBatchCost({ action: 'implement', config: resolveEffectiveConfig({ version: 1 }) })
    expect(disabled).toMatchObject({ totalPlannedRuns: 0, minRuns: 0, maxRuns: 0, requiresConfirmation: false })
    expect(disabled.notes.join()).toContain('implementation.enabled')
    expect(() => implement('full-factory', { graph: undefined })).toThrow(/smartflows split/)
  })

  it('leaves planning previews unchanged', () => {
    const config = resolveEffectiveConfig({ version: 1 })
    expect(previewBatchCost({ action: 'plan', config })).toEqual({
      action: 'plan',
      totalPlannedRuns: 5,
      requiresConfirmation: false,
      confirmThreshold: 10,
      byAgent: { 'claude-opus': 3, 'agy-gemini': 2 },
      byProvider: { 'claude-code': 3, antigravity: 2 },
      notes: []
    })
    const totals = (['propose', 'review', 'master', 'split'] as const).map((action) => {
      const { minRuns, maxRuns, totalPlannedRuns } = previewBatchCost({ action, config })
      return [minRuns, maxRuns, totalPlannedRuns]
    })
    expect(totals).toEqual([
      [undefined, undefined, 2],
      [undefined, undefined, 1],
      [undefined, undefined, 3],
      [undefined, undefined, 1]
    ])
  })
})

describe('config errors', () => {
  const errorOf = (config: object): string => {
    fs.writeFileSync(path.join(repoRoot, 'smartflows.json'), JSON.stringify(config))
    const messages = [() => loadProjectConfig(repoRoot), () => saveProjectConfig(repoRoot, config)].map((run) => {
      try {
        run()
      } catch (err) {
        return (err as Error).message
      }
      throw new Error('expected a failure')
    })
    expect(messages[0]).toBe(messages[1])
    return messages[0]!
  }

  it('names an unknown key at every level in plain text', () => {
    const agent = { provider: 'codex', model: 'm', family: 'openai', modle: 'x' }
    expect(errorOf({ planning: { sugestions: {} } })).toBe(
      "Invalid configuration: planning: Unrecognized key(s) in object: 'sugestions'"
    )
    expect(errorOf({ crossReview: {} })).toBe(
      "Invalid configuration: Unrecognized key(s) in object: 'crossReview'"
    )
    expect(errorOf({ agents: { codex: agent } })).toBe(
      "Invalid configuration: agents.codex: Unrecognized key(s) in object: 'modle'"
    )
  })

  it('rejects outdated keys by name', () => {
    expect(errorOf({ planning: { suggestions: { agents: ['codex'] } } })).toContain("planning: Unrecognized key(s) in object: 'suggestions'")
    expect(
      errorOf({ planning: { synthesis: { agent: 'a', decomposerAgent: 'a', targetTasks: { min: 1, max: 2 } } } })
    ).toContain("planning.synthesis: Unrecognized key(s) in object: 'targetTasks'")
    expect(errorOf({ implementation: { builder: { perTask: { T01: 'codex' } } } })).toContain(
      "implementation.builder: Unrecognized key(s) in object: 'perTask'"
    )
    expect(errorOf({ suggestions: {} })).toContain("Unrecognized key(s) in object: 'suggestions'")
    const review = errorOf({ planning: { crossReview: { reviewsPerSuggestion: 1 } } })
    expect(review).toContain("planning.crossReview: Unrecognized key(s) in object: 'reviewsPerSuggestion'")
    expect(review).toContain('planning.crossReview.reviewsPerProposal: ')
  })

  it('loads the config of this repository', () => {
    const own = path.resolve(import.meta.dirname, '../..')
    expect(loadProjectConfig(own)).toMatchObject({ existsOnDisk: true, raw: { version: 1 } })
  })
})

describe('build problems per workflow', () => {
  const ok = { installed: true, authStatus: 'ok', authMethod: 'oauth' }
  const withoutCodex = (config: object) => {
    const params = setup(config, { sandboxRegistry: registryOf([]) })
    params.registry = {
      detectAll: async () => ({
        'claude-code': ok,
        antigravity: ok,
        codex: { installed: false, authStatus: 'missing' },
        opencode: ok
      })
    } as unknown as CliAgentRegistry
    return params
  }
  const codexOnly = {
    extends: 'full-factory',
    implementation: { builder: { agent: 'codex' } },
    fallbacks: { codex: [] }
  }
  const buildAlerts = (alerts: { id: string }[]) =>
    alerts.filter((a) => a.id.startsWith('local-build-agents'))

  it('names every broken workflow of a healthy project', async () => {
    const params = withoutCodex({
      preset: 'full-factory',
      workflows: { one: codexOnly, two: codexOnly }
    })
    const report = await runDoctor(params)
    expect(report.sandbox!.agentProblem).toBeUndefined()
    expect(report.sandbox!.workflowAgentProblems?.map((p) => p.workflow)).toEqual(['one', 'two'])
    for (const alerts of [report.alerts, await collectAlertsForProject(params)]) {
      expect(buildAlerts(alerts)).toMatchObject([
        { id: 'local-build-agents-one', severity: 'warning' },
        { id: 'local-build-agents-two', severity: 'warning' }
      ])
    }
  })

  it('names a broken default workflow once', async () => {
    const params = withoutCodex({ defaultWorkflow: 'mine', workflows: { mine: codexOnly } })
    const report = await runDoctor(params)
    expect(report.sandbox!.agentProblem).toMatch(/^Default workflow 'mine': /)
    expect(report.sandbox).not.toHaveProperty('workflowAgentProblems')
    for (const alerts of [report.alerts, await collectAlertsForProject(params)]) {
      expect(buildAlerts(alerts)).toMatchObject([
        {
          id: 'local-build-agents',
          severity: 'critical',
          detail: expect.stringMatching(/^Default workflow 'mine': /)
        }
      ])
    }
  })
})
