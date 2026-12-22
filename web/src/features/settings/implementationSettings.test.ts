import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, expectTypeOf, it } from 'vitest'
import type { SandboxDoctorSection } from '../../../../src/engine/configLoader'
import { RawSmartFlowsConfigSchema } from '../../../../src/schemas/config'
import { BUILTIN_PRESETS, resolveEffectiveConfig } from '../../../../src/schemas/presets'
import {
  computePreviewEffective,
  resetRawSlot,
  setImplementationSlot,
  updateRawPreset,
  type RawConfigObject
} from '../../model/settingsModel'
import { DoctorTab, SandboxSection, type SandboxReport } from './DoctorTab'
import { findMalformedSlot, ImplementationTab } from './ImplementationTab'
import { parseConfigIssues } from './SettingsView'

const noop = () => {}

function renderTab(raw: RawConfigObject, serverIssues: { path: string; message: string }[] = []) {
  return renderToStaticMarkup(
    createElement(ImplementationTab, {
      raw,
      effective: computePreviewEffective(raw, BUILTIN_PRESETS),
      serverIssues,
      onChangeRaw: noop,
      onOpenDoctor: noop,
      onOpenJson: noop
    })
  )
}

function report(overrides: Partial<SandboxReport> = {}): SandboxReport {
  return {
    enabled: true,
    configuredBackend: 'auto',
    selected: 'docker',
    tried: ['tart', 'docker'],
    backends: [
      {
        driverId: 'tart',
        status: 'unavailable',
        image: 'missing',
        detail: 'Tart image is missing.',
        remediation: 'Run `tart pull example/image`.'
      },
      { driverId: 'docker', status: 'ready', image: 'present', version: '29.0.0' }
    ],
    git: { ok: true, version: '2.50.0', minimum: '2.41' },
    logins: [],
    disk: { dependencyCacheBytes: 0, buildTreeBytes: null },
    reaped: [],
    teardownFailures: [],
    unreadableOwnerRecords: [],
    ...overrides
  }
}

const renderSandbox = (sandbox: SandboxReport | undefined) =>
  renderToStaticMarkup(createElement(SandboxSection, { sandbox }))

describe('ImplementationTab', () => {
  it.each(Object.keys(BUILTIN_PRESETS))('renders preset %s with every slot inherited', (preset) => {
    const html = renderTab({ version: 1, preset })
    expect(html).toContain('Experimental')
    expect(html.match(new RegExp(`From preset ${preset}`, 'g'))).toHaveLength(9)
    expect(html).not.toContain('>Override<')
    expect(html).not.toMatch(/gemini cli|api key/i)
  })

  it('marks only the overridden slot and offers to reset it', () => {
    const html = renderTab({ version: 1, preset: 'full-factory', implementation: { checks: ['make'] } })
    expect(html.match(/>Override</g)).toHaveLength(1)
    expect(html).toContain('aria-label="Reset Checks to preset"')
    expect(html).toContain('aria-label="Remove check make"')
  })

  it('writes only the changed slot and restores the file on reset', () => {
    const raw = updateRawPreset({ version: 1, custom: { keep: true } }, 'quick-build')
    const changed = setImplementationSlot(raw, 'checks', ['pnpm typecheck'])
    expect(changed).toEqual({
      version: 1,
      custom: { keep: true },
      preset: 'quick-build',
      implementation: { checks: ['pnpm typecheck'] }
    })
    expect(resetRawSlot(changed, 'implementation.checks')).toEqual(raw)
  })

  it('keeps advanced limits collapsed', () => {
    const html = renderTab({ version: 1 })
    expect(html).toContain('Advanced limits')
    expect(html).not.toContain('CPUs per sandbox')
  })

  it('never offers unsafe-local as a backend and shows when it is allowed', () => {
    const off = renderTab({ version: 1 })
    expect(off).not.toContain('value="unsafe-local"')
    expect(off).toContain('Dangerous.')
    expect(off).not.toContain('Allowed for this project')
    expect(
      renderTab({ version: 1, implementation: { sandbox: { allowUnsafeLocal: true } } })
    ).toContain('Allowed for this project')
    expect(
      renderTab({ version: 1, implementation: { sandbox: { backend: 'unsafe-local' } } })
    ).toContain('unsafe-local cannot be chosen here')
  })

  it('disables the backends without a driver', () => {
    const html = renderTab({ version: 1 })
    expect(html).toMatch(/<option value="bwrap" disabled="">[^<]*not available in this version/)
    expect(html).toMatch(/<option value="relayrunner" disabled="">[^<]*not available in this version/)
  })

  it('shows a server error next to its field', () => {
    const html = renderTab({ version: 1 }, [
      { path: 'implementation.integration.branchPrefix', message: 'Bad prefix' }
    ])
    expect(html).toMatch(/aria-invalid="true"[^>]*value="smartflows\/"/)
    expect(html).toMatch(/<p id="[^"]*-error"[^>]*>Bad prefix</)
  })

  it('refuses to render values of the wrong type instead of crashing', () => {
    const raw = { version: 1, implementation: { checks: 'make' } } as unknown as RawConfigObject
    expect(renderTab(raw)).toContain('implementation.checks')
    expect(findMalformedSlot(BUILTIN_PRESETS['full-factory'].implementation)).toBeNull()
  })
})

describe('parseConfigIssues', () => {
  const messageOf = (fn: () => unknown): string => {
    try {
      fn()
    } catch (err) {
      return (err as Error).message
    }
    throw new Error('expected a failure')
  }

  it('reads the messages of real schema and reference errors', () => {
    const schema = messageOf(() =>
      RawSmartFlowsConfigSchema.parse({ implementation: { sandbox: { cpus: 0 } } })
    )
    expect(parseConfigIssues(schema).map((i) => i.path)).toEqual(['implementation.sandbox.cpus'])

    const reference = messageOf(() =>
      resolveEffectiveConfig(
        RawSmartFlowsConfigSchema.parse({
          implementation: { enabled: true, builder: { agent: 'nobody' } }
        })
      )
    )
    expect(parseConfigIssues(reference)).toEqual([
      {
        path: 'implementation.builder.agent',
        message: expect.stringContaining("references unknown agent 'nobody'")
      }
    ])
  })

  it('ignores other messages', () => {
    expect(parseConfigIssues('Network down')).toEqual([])
    expect(parseConfigIssues('{}')).toEqual([])
  })
})

describe('SandboxSection', () => {
  it('accepts the section of the engine', () => {
    expectTypeOf<SandboxDoctorSection>().toMatchTypeOf<SandboxReport>()
  })

  it('explains an older report', () => {
    expect(renderSandbox(undefined)).toContain('older version of SmartFlows')
    const doctor = { overallHealthy: true, agents: [], alerts: [], warnings: [] }
    const html = renderToStaticMarkup(
      createElement(DoctorTab, { doctor, probing: false, onReprobe: noop })
    )
    expect(html).toContain('older version of SmartFlows')
  })

  it.each(['skipped', 'timed-out'] as const)('treats a %s backend as unknown', (status) => {
    const html = renderSandbox(
      report({
        selected: null,
        tried: ['tart'],
        backends: [{ driverId: 'tart', status, image: 'unknown' }]
      })
    )
    expect(html).toContain('Unknown')
    expect(html).not.toContain('No sandbox ready')
    expect(html).not.toContain('Not ready')
  })

  it('shows one fix when no backend is ready', () => {
    const [tart] = report().backends
    const html = renderSandbox(
      report({
        selected: null,
        tried: ['tart'],
        backends: [tart!],
        detail: 'tart: Tart image is missing.',
        remediation: tart!.remediation
      })
    )
    expect(html).toContain('No sandbox ready')
    expect(html.match(/tart pull example\/image/g)).toHaveLength(1)
  })

  it('presents missing sandboxes as information while implementation is off', () => {
    const html = renderSandbox(
      report({ enabled: false, selected: null, tried: ['tart'], backends: [report().backends[0]!] })
    )
    expect(html).toContain('Implementation is off')
    expect(html).toContain('To use it:')
    expect(html).not.toContain('Fix:')
    expect(html).not.toContain('No sandbox ready')
  })

  it('never shows an unverified login as working', () => {
    const html = renderSandbox(
      report({
        logins: [
          { provider: 'codex', agentIds: ['codex'], available: true, unverified: true },
          {
            provider: 'claude-code',
            agentIds: ['claude-opus'],
            available: false,
            detail: 'No token.',
            remediation: 'Run `claude setup-token` and export the result.'
          }
        ]
      })
    )
    expect(html).toContain('>Unverified<')
    expect(html).not.toContain('>Available<')
    expect(html).toContain('cannot review in the sandbox')
    expect(html).toContain('claude setup-token')
  })
})
