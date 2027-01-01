import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveEffectiveConfig } from '../schemas/presets'
import { classifyBindHost, collectAuthAlerts } from './alerts'
import {
  ConfigValidationError,
  loadProjectConfig,
  saveProjectConfig,
  type SandboxReadinessSection
} from './configLoader'
import type { HeadlessProbeResult } from './headless'

const BASE_HEADLESS: HeadlessProbeResult = {
  platform: 'darwin',
  isHeadless: false,
  hasDbusSession: false,
  underSystemd: false
}

describe('collectAuthAlerts and config safety', () => {
  it('classifies bind hosts across loopback, Tailscale, wildcard, and exposed ranges', () => {
    expect(classifyBindHost('127.0.0.1')).toBe('loopback')
    expect(classifyBindHost('::1')).toBe('loopback')
    expect(classifyBindHost('localhost')).toBe('loopback')
    expect(classifyBindHost('100.101.1.2')).toBe('tailscale')
    expect(classifyBindHost('fd7a:115c:a1e0::1')).toBe('tailscale')
    expect(classifyBindHost('devbox.my-tailnet.ts.net')).toBe('tailscale')
    expect(classifyBindHost('0.0.0.0')).toBe('wildcard')
    expect(classifyBindHost('::')).toBe('wildcard')
    expect(classifyBindHost('192.168.1.5')).toBe('exposed')
  })

  it('enforces 24h critical, 7d warning, >7d clean, and expired agent thresholds', () => {
    const now = Date.parse('2026-12-21T12:00:00.000Z')
    const cfg = resolveEffectiveConfig({ version: 1 })
    const makeAgent = (id: string, offsetHours: number) => ({
      agentId: id,
      provider: 'claude-code',
      callable: true,
      installed: true,
      authStatus: 'ok',
      subscriptionCompliant: true,
      detail: 'ok',
      loginExpiresAt: new Date(now + offsetHours * 3600 * 1000).toISOString()
    })

    const alerts = collectAuthAlerts({
      config: cfg,
      agents: [
        makeAgent('a-past', -2),
        makeAgent('a-23h', 23),
        makeAgent('a-6d', 6 * 24),
        makeAgent('a-8d', 8 * 24)
      ],
      ghInstalled: false,
      headless: BASE_HEADLESS,
      hostname: 'laptop',
      now
    })

    expect(alerts.find((a) => a.id === 'agent-expiry-critical-a-past')?.severity).toBe('critical')
    expect(alerts.find((a) => a.id === 'agent-expiry-critical-a-23h')?.severity).toBe('critical')
    expect(alerts.find((a) => a.id === 'agent-expiry-warning-a-6d')?.severity).toBe('warning')
    expect(alerts.some((a) => a.id.includes('a-8d'))).toBe(false)
    // gh is disabled -> no gh alert
    expect(alerts.some((a) => a.id === 'github-gh-auth')).toBe(false)
  })

  it('emits gh, pollerHosts, multi-actor, unsafe config, and systemd PATH alerts appropriately', () => {
    const cfg = resolveEffectiveConfig({
      version: 1,
      server: { host: '0.0.0.0', port: 4317 },
      github: {
        enabled: true,
        allowedActors: ['alice', 'bob'],
        pollerHosts: []
      }
    })

    const alerts = collectAuthAlerts({
      config: cfg,
      agents: [
        {
          agentId: 'claude-opus',
          provider: 'claude-code',
          callable: false,
          installed: false,
          authStatus: 'unauthenticated',
          subscriptionCompliant: true,
          detail: 'not found'
        }
      ],
      ghInstalled: false,
      ghAuth: { installed: false, ok: false, detail: 'missing' },
      headless: {
        platform: 'linux',
        isHeadless: true,
        hasDbusSession: false,
        underSystemd: true
      },
      hostname: 'devbox'
    })

    expect(alerts.some((a) => a.id === 'github-gh-auth' && a.severity === 'critical')).toBe(true)
    expect(alerts.some((a) => a.id === 'github-poller-hosts-empty' && a.severity === 'warning')).toBe(true)
    expect(alerts.some((a) => a.id === 'github-multiple-actors' && a.severity === 'warning')).toBe(true)
    expect(alerts.some((a) => a.id === 'server-unsafe-bind' && a.severity === 'critical')).toBe(true)
    expect(alerts.some((a) => a.id === 'systemd-missing-path-binaries' && a.severity === 'critical')).toBe(true)
    expect(alerts.some((a) => a.id === 'github-loopback-workbench-url' && a.severity === 'info')).toBe(true)
  })

  it('loadProjectConfig never throws on unsafe github config and disables it; saveProjectConfig throws ConfigValidationError', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cfg-safety-'))
    try {
      const unsafeRaw = {
        version: 1,
        github: {
          enabled: true,
          allowedActors: []
        }
      }
      fs.writeFileSync(path.join(tmp, 'smartflows.json'), JSON.stringify(unsafeRaw), 'utf-8')

      const loaded = loadProjectConfig(tmp)
      expect(loaded.effective.github.enabled).toBe(false)
      expect(loaded.githubSafetyIssues.some((i) => i.path === 'github.allowedActors')).toBe(true)

      expect(() => saveProjectConfig(tmp, unsafeRaw)).toThrow(ConfigValidationError)
      try {
        saveProjectConfig(tmp, unsafeRaw)
      } catch (err) {
        expect(err).toBeInstanceOf(ConfigValidationError)
        expect((err as ConfigValidationError).issues[0]?.path).toBe('github.allowedActors')
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('names the setting and lists valid workflow names for unknown GitHub workflow targets', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cfg-gh-wf-'))
    try {
      const raw = {
        version: 1,
        workflows: {
          feature: { extends: 'plan-deep' }
        },
        github: {
          enabled: true,
          allowedActors: ['alice'],
          workflow: 'missing-wf',
          workflowLabels: { 'wf:ship': 'also-missing' }
        }
      }
      fs.writeFileSync(path.join(tmp, 'smartflows.json'), JSON.stringify(raw), 'utf-8')
      const loaded = loadProjectConfig(tmp)
      const alerts = collectAuthAlerts({
        config: loaded.effective,
        agents: [],
        ghInstalled: true,
        headless: BASE_HEADLESS,
        hostname: 'laptop',
        githubRawEnabled: loaded.githubRawEnabled,
        githubSafetyIssues: loaded.githubSafetyIssues
      })
      const unsafe = alerts.find((a) => a.id === 'github-unsafe-config')
      expect(unsafe?.severity).toBe('critical')
      expect(unsafe?.detail).toContain('github.workflow')
      expect(unsafe?.detail).toContain('github.workflowLabels.wf:ship')
      expect(unsafe?.detail).toContain('feature')
      expect(unsafe?.detail).toContain('plan-standard')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe('sandbox alerts', () => {
  const evaluate = (sandbox: Partial<SandboxReadinessSection>, raw: object = { preset: 'full-factory' }) =>
    collectAuthAlerts({
      config: resolveEffectiveConfig({ version: 1, ...raw }),
      agents: [],
      ghInstalled: false,
      headless: BASE_HEADLESS,
      hostname: 'laptop',
      sandbox: {
        enabled: true,
        configuredBackend: 'auto',
        selected: 'docker',
        tried: ['docker'],
        backends: [{ driverId: 'docker', status: 'ready', image: 'present', available: true }],
        git: { ok: true, version: '2.50', minimum: '2.41' },
        logins: [],
        ...sandbox
      }
    })
  const login = (
    agentId: string,
    available: boolean,
    provider: 'claude-code' | 'codex' | 'opencode' = 'claude-code'
  ) => ({
    provider,
    agentIds: [agentId],
    available,
    ...(available ? {} : { detail: 'In the Keychain.', remediation: 'Run `claude setup-token`.' })
  })
  const broken: Partial<SandboxReadinessSection> = {
    selected: null,
    detail: 'docker: not found.',
    remediation: 'Install Docker.',
    backends: [{ driverId: 'docker', status: 'unavailable', image: 'unknown', available: false }],
    git: { ok: false, version: null, minimum: '2.41' },
    logins: [login('claude-opus', false)]
  }

  it('stays silent when everything is ready or implementation is disabled', () => {
    expect(evaluate({})).toEqual([])
    expect(evaluate(broken, { implementation: { enabled: false } })).toEqual([])
  })

  it('names the backend problem and its fix', () => {
    expect(evaluate(broken).find((a) => a.id === 'sandbox-no-backend')).toMatchObject({
      severity: 'critical',
      detail: 'docker: not found.',
      remediation: 'Install Docker.'
    })
    expect(evaluate(broken).find((a) => a.id === 'sandbox-git-version')?.severity).toBe('critical')
  })

  it('names the token setup of a builder, less urgently when a fallback has a login', () => {
    const find = (logins: SandboxReadinessSection['logins']) =>
      evaluate({ logins }).find((a) => a.id === 'sandbox-builder-login-claude-opus')
    expect(find([login('claude-opus', false), login('codex', false, 'codex')])).toMatchObject({
      severity: 'critical',
      remediation: 'Run `claude setup-token`.'
    })
    const covered = find([login('claude-opus', false), login('codex', true, 'codex')])
    expect(covered?.severity).toBe('warning')
    expect(covered?.detail).toContain("fall back to 'codex'")
    // Only builders matter here.
    expect(evaluate({ logins: [login('codex', false, 'codex')] })).toEqual([])
  })

  const factory = () => resolveEffectiveConfig({ version: 1, preset: 'full-factory' })
  /** A full factory whose `claude-opus` runs on another provider or model. */
  const rebound = (provider: 'codex' | 'opencode', model: string, fallbacks: string[] = []) => {
    const config = factory()
    config.agents['claude-opus'] = { ...config.agents['claude-opus']!, provider, model }
    config.fallbacks['claude-opus'] = fallbacks
    return config
  }
  const evaluateConfigs = (
    configs: ReturnType<typeof factory>[],
    logins: SandboxReadinessSection['logins']
  ) =>
    collectAuthAlerts({
      config: factory(),
      agents: [],
      ghInstalled: false,
      headless: BASE_HEADLESS,
      hostname: 'laptop',
      buildingConfigs: configs.map((config, i) => ({ workflow: i === 0 ? null : `w${i}`, config })),
      sandbox: {
        enabled: true,
        configuredBackend: 'auto',
        selected: 'docker',
        tried: ['docker'],
        backends: [],
        git: { ok: true, version: '2.50', minimum: '2.41' },
        logins
      }
    })

  it('names the login of the provider that the config binds the agent to', () => {
    const alerts = evaluateConfigs(
      [rebound('codex', 'gpt')],
      [login('claude-opus', true), login('claude-opus', false, 'codex')]
    )
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ id: 'sandbox-builder-login-claude-opus' })
    expect(alerts[0]!.title).toContain('(codex)')
  })

  it('tells two OpenCode models of one agent apart', () => {
    const alerts = evaluateConfigs(
      [rebound('opencode', 'a/one'), rebound('opencode', 'b/two')],
      [
        { ...login('claude-opus', true, 'opencode'), model: 'a/one' },
        { ...login('claude-opus', false, 'opencode'), model: 'b/two' }
      ]
    )
    expect(alerts.map((a) => a.id)).toEqual(['sandbox-builder-login-claude-opus-opencode-b/two'])
    expect(alerts[0]!.title).toContain('b/two')
  })

  it('lets the worst severity win, whatever the order', () => {
    const covered = factory()
    covered.fallbacks['claude-opus'] = ['codex']
    const bare = factory()
    bare.fallbacks['claude-opus'] = []
    const logins = [login('claude-opus', false), login('codex', true, 'codex')]
    for (const configs of [[covered, bare], [bare, covered]]) {
      const alerts = evaluateConfigs(configs, logins)
      expect(alerts).toHaveLength(1)
      expect(alerts[0]).toMatchObject({ severity: 'critical' })
      expect(alerts[0]!.detail).not.toContain('fall back')
    }
  })

  it('keeps the alert ID of one binding while another one starts to work', () => {
    const configs = [factory(), rebound('codex', 'gpt')]
    const ids = (claudeWorks: boolean) =>
      evaluateConfigs(configs, [
        login('claude-opus', claudeWorks),
        login('claude-opus', false, 'codex')
      ]).map((a) => a.id)
    expect(ids(false)).toEqual([
      'sandbox-builder-login-claude-opus-claude-code',
      'sandbox-builder-login-claude-opus-codex'
    ])
    expect(ids(true)).toEqual(['sandbox-builder-login-claude-opus-codex'])
  })

  it('skips fallbacks that the config does not define', () => {
    const config = factory()
    delete config.agents['agy-gemini']
    delete config.agents['opencode']
    const logins = [login('claude-opus', false), login('codex', true, 'codex')]
    expect(evaluateConfigs([config], logins)[0]?.detail).toContain("fall back to 'codex'")
    expect(evaluateConfigs([config], [login('claude-opus', false)])[0]?.severity).toBe('critical')
  })

  it('warns about each workflow that cannot build', () => {
    const alerts = evaluate({
      workflowAgentProblems: [
        { workflow: 'a', detail: 'No builder.' },
        { workflow: 'b', detail: 'No reviewer.' }
      ]
    })
    expect(alerts.map((a) => [a.id, a.severity, a.detail])).toEqual([
      ['local-build-agents-a', 'warning', 'No builder.'],
      ['local-build-agents-b', 'warning', 'No reviewer.']
    ])
    expect(alerts[0]!.title).toContain("'a'")
  })
})
