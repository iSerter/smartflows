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
  const login = (agentId: string, available: boolean) => ({
    provider: 'claude-code' as const,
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
    expect(find([login('claude-opus', false), login('codex', false)])).toMatchObject({
      severity: 'critical',
      remediation: 'Run `claude setup-token`.'
    })
    const covered = find([login('claude-opus', false), login('codex', true)])
    expect(covered?.severity).toBe('warning')
    expect(covered?.detail).toContain("fall back to 'codex'")
    // Only builders matter here.
    expect(evaluate({ logins: [login('codex', false)] })).toEqual([])
  })
})
