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
import { applyWorkflowEditorRaw, workflowToEditorRaw } from '../../model/workflowSettings'
import { DoctorTab, SandboxSection, type SandboxReport } from './DoctorTab'
import {
  findMalformedSlot,
  ImplementationTab,
  setWorkflowIntegrationReviewWaves
} from './ImplementationTab'
import { parseConfigIssues } from './SettingsView'
import { WorkflowsTab } from './WorkflowsTab'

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
    expect(html.match(new RegExp(`From preset ${preset}`, 'g'))).toHaveLength(10)
    expect(html).not.toContain('>Override<')
    expect(html).not.toMatch(/gemini cli|api key/i)
  })

  it('marks only the overridden slot and offers to reset it', () => {
    const html = renderTab({ version: 1, preset: 'full-factory', implementation: { checks: ['make'] } })
    expect(html.match(/>Override</g)).toHaveLength(1)
    expect(html).toContain('aria-label="Reset Checks to preset"')
    expect(html).toContain('aria-label="Remove check make"')
  })

  it('edits the final checks and says where they run', () => {
    const html = renderTab({
      version: 1,
      preset: 'full-factory',
      implementation: { finalChecks: ['pnpm e2e'] }
    })
    expect(html).toContain('only on the integrated result')
    expect(html).toContain('must not depend on files created by')
    expect(html).toContain('aria-label="Remove final check pnpm e2e"')
    expect(html).toContain('aria-label="Reset Final checks to preset"')
  })

  it('offers and selects the third reviewWaves option', () => {
    const html = renderTab({
      version: 1,
      preset: 'full-factory',
      implementation: { integration: { reviewWaves: 'multi-and-final' } }
    })
    expect(html).toContain('<option value="multi-and-final" selected="">')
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

  it('offers this machine as a backend and says what that means', () => {
    const html = renderTab({ version: 1, implementation: { sandbox: { backend: 'local' } } })
    expect(html).toMatch(/<option value="local" selected="">This machine/)
    expect(html).toContain('runs as your user')
    expect(renderTab({ version: 1, implementation: { sandbox: { backend: 'docker' } } })).not.toContain(
      'runs as your user'
    )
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

  it('in workflow scope hides project-only cards, shows slot sources, and prefixes server issues', () => {
    const projectRaw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      implementation: { checks: ['pnpm test'] },
      workflows: {
        bugfix: {
          extends: 'quick-build',
          implementation: {
            enabled: true,
            integration: { reviewWaves: 'final' }
          }
        }
      }
    }
    const wfEditorRaw = workflowToEditorRaw(projectRaw.workflows!.bugfix)
    const wfEffective = computePreviewEffective(projectRaw, BUILTIN_PRESETS, 'bugfix')
    const html = renderToStaticMarkup(
      createElement(ImplementationTab, {
        scope: 'workflow',
        issuePrefix: 'workflows.bugfix.',
        raw: wfEditorRaw,
        effective: wfEffective,
        slotSources: {
          enabled: 'workflow',
          builder: 'preset',
          checks: 'project',
          codeReviewPasses: 'preset',
          integrationReviewPasses: 'preset',
          integration: 'workflow'
        },
        serverIssues: [
          { path: 'workflows.bugfix.implementation.builder.agent', message: 'Unknown workflow builder' },
          { path: 'implementation.builder.agent', message: 'Project error should be ignored' }
        ],
        onChangeRaw: noop,
        onOpenJson: noop
      })
    )

    // Project-only cards and fields are hidden
    expect(html).not.toContain('Setup command')
    expect(html).not.toContain('Setup cache')
    expect(html).not.toContain('Where to build')
    expect(html).not.toContain('>Branch prefix</label>')
    expect(html).not.toContain('>Hot files</label>')
    expect(html).not.toContain('Check this machine in Doctor')

    // Workflow-allowed cards and slot sources are shown
    expect(html).toContain('Integration reviews')
    expect(html).toContain('Run integration reviews')
    expect(html).toContain('>From workflow<')
    expect(html).toContain('>From project<')
    expect(html).toContain('>From preset quick-build<')

    // Prefixed server issue appears; unprefixed project issue does not
    expect(html).toContain('Unknown workflow builder')
    expect(html).not.toContain('Project error should be ignored')

    // ImplementationTab's workflow-scope write path writes ONLY reviewWaves in integration
    const fromTab = setWorkflowIntegrationReviewWaves(wfEditorRaw, 'every')
    expect(fromTab.implementation?.integration).toEqual({ reviewWaves: 'every' })
    expect('branchPrefix' in (fromTab.implementation?.integration ?? {})).toBe(false)
    expect('hotFiles' in (fromTab.implementation?.integration ?? {})).toBe(false)

    // Also works when workflow had no prior implementation.integration object
    const fromFresh = setWorkflowIntegrationReviewWaves({ version: 1, preset: 'quick-build' }, 'final')
    expect(fromFresh.implementation).toEqual({ integration: { reviewWaves: 'final' } })

    const edited = applyWorkflowEditorRaw(projectRaw, 'bugfix', fromTab)
    expect(edited.workflows?.bugfix?.implementation?.integration).toEqual({ reviewWaves: 'every' })
    expect(() => RawSmartFlowsConfigSchema.parse(edited)).not.toThrow()
  })

  it('in project scope marks slots overridden by the default workflow', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'feature',
      workflows: {
        feature: {
          extends: 'full-factory',
          implementation: { checks: ['pnpm test'], integration: { reviewWaves: 'final' } }
        }
      }
    }
    const html = renderToStaticMarkup(
      createElement(ImplementationTab, {
        raw,
        effective: computePreviewEffective(raw, BUILTIN_PRESETS),
        overriddenByDefaultWorkflow: { checks: 'feature', integration: 'feature' },
        onChangeRaw: noop,
        onOpenDoctor: noop,
        onOpenJson: noop
      })
    )
    expect(html).toContain('Overridden by default workflow feature')
    expect(html).toContain('Review waves overridden by default workflow feature')
  })
})

describe('WorkflowsTab', () => {
  it('renders project workflows, built-in presets, broken reasons, and workflow-scoped server issues', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        bugfix: { extends: 'quick-build', description: 'Fast bug fixes' }
      }
    }
    const html = renderToStaticMarkup(
      createElement(WorkflowsTab, {
        raw,
        presets: BUILTIN_PRESETS,
        catalog: [
          {
            choice: 'bugfix',
            name: 'bugfix',
            kind: 'workflow',
            basePreset: 'quick-build',
            isDefault: false,
            available: false,
            unavailableReason: 'Unknown agent ghost'
          }
        ],
        tasks: [],
        serverIssues: [
          { path: 'workflows.bugfix.planning.proposals.agents', message: 'Unknown agent ghost' }
        ],
        onChangeRaw: noop,
        onOpenJson: noop
      })
    )
    expect(html).toContain('bugfix')
    expect(html).toContain('plan-standard')
    expect(html).toContain('plan-deep')
    expect(html).toContain('Unknown agent ghost')
    expect(html).toContain('Broken')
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

  it('reads the message of a real reference error', () => {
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
      createElement(DoctorTab, { doctor, error: null, probing: false, onReprobe: noop })
    )
    expect(html).toContain('older version of SmartFlows')
  })

  it('shows one notice per workflow that cannot build', () => {
    const html = renderSandbox(
      report({
        selected: 'local',
        configuredBackend: 'local',
        workflowAgentProblems: [
          { workflow: 'one', detail: 'No builder for one.' },
          { workflow: 'two', detail: 'No builder for two.' }
        ]
      })
    )
    expect(html.match(/role="note"/g)).toHaveLength(2)
    expect(html).toContain('No builder for one.')
    expect(html).toContain('No builder for two.')
    // The summary is about the project only.
    expect(html).toContain('Builds on this machine')
    expect(html).not.toContain('>No agent available<')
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
