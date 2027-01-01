import { describe, expect, it } from 'vitest'
import { RawSmartFlowsConfigSchema } from '../../../src/schemas/config'
import { BUILTIN_PRESETS } from '../../../src/schemas/presets'
import type { TaskSummaryItem } from '../api'
import type { RawConfigObject } from './settingsModel'
import {
  addWorkflow,
  applyWorkflowEditorRaw,
  duplicateWorkflow,
  findOpenTasksFollowingProject,
  findOpenTasksUsingWorkflow,
  findWorkflowReferences,
  getDefaultWorkflowOverrideForSlot,
  getWorkflowSlotSource,
  hasDefaultWorkflowChanged,
  removeGithubWorkflowLabel,
  removeWorkflow,
  renameWorkflow,
  resolveSelectedWorkflow,
  resetWorkflowSlot,
  setDefaultWorkflow,
  setGithubWorkflow,
  setGithubWorkflowLabel,
  updateWorkflowMeta,
  validateWorkflowName,
  workflowToEditorRaw
} from './workflowSettings'

function assertValidSchema(raw: RawConfigObject) {
  expect(() => RawSmartFlowsConfigSchema.parse(raw)).not.toThrow()
}

function makeTask(
  slug: string,
  badge: TaskSummaryItem['state']['badge'],
  choice: string | null
): TaskSummaryItem {
  return {
    slug,
    manifest: choice ? { workflow: choice } : {},
    workflow: { choice, name: choice ?? 'plan-standard' },
    state: {
      slug,
      badge
    } as any,
    activity: { token: 't', operations: [] }
  }
}

describe('workflowSettings', () => {
  it('validates workflow names against pattern, reserved names, presets and duplicates', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        bugfix: { extends: 'quick-build' }
      }
    }

    expect(validateWorkflowName('feature-1', raw, BUILTIN_PRESETS)).toBeNull()
    expect(validateWorkflowName('a', raw, BUILTIN_PRESETS)).toBeNull()

    expect(validateWorkflowName('', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('Uppercase', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('-leading-hyphen', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('a'.repeat(41), raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('constructor', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('prototype', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('plan-deep', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('quick-build', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(validateWorkflowName('bugfix', raw, BUILTIN_PRESETS)).toBeTruthy()
    expect(
      validateWorkflowName('bugfix', raw, BUILTIN_PRESETS, { allowExisting: 'bugfix' })
    ).toBeNull()
  })

  it('switches between named and built-in defaults without leaving stale keys', () => {
    const base: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        feature: { extends: 'full-factory' }
      }
    }
    assertValidSchema(base)

    const namedDefault = setDefaultWorkflow(base, 'feature', BUILTIN_PRESETS)
    expect(namedDefault.defaultWorkflow).toBe('feature')
    assertValidSchema(namedDefault)

    const backToBuiltin = setDefaultWorkflow(namedDefault, 'plan-deep', BUILTIN_PRESETS)
    expect(backToBuiltin.preset).toBe('plan-deep')
    expect('defaultWorkflow' in backToBuiltin).toBe(false)
    assertValidSchema(backToBuiltin)

    // Unknown keys are never dropped
    const withUnknown: RawConfigObject = { ...namedDefault, customKeep: 42 }
    const switched = setDefaultWorkflow(withUnknown, 'quick-build', BUILTIN_PRESETS)
    expect(switched.customKeep).toBe(42)
    expect('defaultWorkflow' in switched).toBe(false)
  })

  it('adds, duplicates (preset and workflow), and updates workflow metadata', () => {
    const start: RawConfigObject = { version: 1, preset: 'plan-standard' }

    const added = addWorkflow(start, 'bugfix', 'quick-build', BUILTIN_PRESETS, 'Fast fixes')
    expect(added.ok).toBe(true)
    if (!added.ok) return
    expect(added.raw.workflows?.bugfix).toEqual({
      extends: 'quick-build',
      description: 'Fast fixes'
    })
    assertValidSchema(added.raw)

    const dupPreset = duplicateWorkflow(added.raw, 'plan-deep', 'deep-custom', BUILTIN_PRESETS)
    expect(dupPreset.ok).toBe(true)
    if (!dupPreset.ok) return
    expect(dupPreset.raw.workflows?.['deep-custom']).toEqual({ extends: 'plan-deep' })
    assertValidSchema(dupPreset.raw)

    const dupWf = duplicateWorkflow(dupPreset.raw, 'bugfix', 'bugfix-2', BUILTIN_PRESETS)
    expect(dupWf.ok).toBe(true)
    if (!dupWf.ok) return
    expect(dupWf.raw.workflows?.['bugfix-2']).toEqual({
      extends: 'quick-build',
      description: 'Fast fixes'
    })
    assertValidSchema(dupWf.raw)

    const withTrailingSpace = updateWorkflowMeta(dupWf.raw, 'bugfix-2', {
      description: 'New '
    })
    expect(withTrailingSpace.workflows?.['bugfix-2']?.description).toBe('New ')
    assertValidSchema(withTrailingSpace)

    const multiWord = updateWorkflowMeta(withTrailingSpace, 'bugfix-2', {
      description: 'New features'
    })
    expect(multiWord.workflows?.['bugfix-2']?.description).toBe('New features')
    assertValidSchema(multiWord)

    const blankOnly = updateWorkflowMeta(multiWord, 'bugfix-2', {
      description: '   '
    })
    expect(blankOnly.workflows?.['bugfix-2']).toEqual({ extends: 'quick-build' })
    assertValidSchema(blankOnly)

    const updated = updateWorkflowMeta(dupWf.raw, 'bugfix-2', {
      extends: 'full-factory',
      description: ''
    })
    expect(updated.workflows?.['bugfix-2']).toEqual({ extends: 'full-factory' })
    assertValidSchema(updated)
  })

  it('renames a workflow and updates defaultWorkflow, github.workflow and github.workflowLabels together', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'bugfix',
      workflows: {
        bugfix: {
          extends: 'quick-build',
          description: 'Fixes',
          planning: { masterReviewPasses: [] }
        },
        feature: {
          extends: 'full-factory'
        }
      },
      github: {
        workflow: 'bugfix',
        workflowLabels: {
          'workflow:bug': 'bugfix',
          'workflow:feat': 'feature',
          'kind:bug': 'bugfix'
        }
      }
    }
    assertValidSchema(raw)

    const renamed = renameWorkflow(raw, 'bugfix', 'hotfix', BUILTIN_PRESETS)
    expect(renamed.ok).toBe(true)
    if (!renamed.ok) return

    expect(Object.hasOwn(renamed.raw.workflows!, 'bugfix')).toBe(false)
    expect(renamed.raw.workflows!.hotfix).toEqual(raw.workflows!.bugfix)
    expect(renamed.raw.defaultWorkflow).toBe('hotfix')
    expect(renamed.raw.github?.workflow).toBe('hotfix')
    expect(renamed.raw.github?.workflowLabels).toEqual({
      'workflow:bug': 'hotfix',
      'workflow:feat': 'feature',
      'kind:bug': 'hotfix'
    })
    assertValidSchema(renamed.raw)

    // Rejects invalid/duplicate names
    expect(renameWorkflow(raw, 'bugfix', 'feature', BUILTIN_PRESETS).ok).toBe(false)
    expect(renameWorkflow(raw, 'bugfix', 'plan-deep', BUILTIN_PRESETS).ok).toBe(false)
    expect(renameWorkflow(raw, 'bugfix', 'constructor', BUILTIN_PRESETS).ok).toBe(false)
  })

  it('blocks removing a referenced workflow and names every reference', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'bugfix',
      workflows: {
        bugfix: { extends: 'quick-build' }
      },
      github: {
        workflow: 'bugfix',
        workflowLabels: {
          'workflow:bug': 'bugfix'
        }
      }
    }

    expect(findWorkflowReferences(raw, 'bugfix')).toEqual([
      'defaultWorkflow',
      'github.workflow',
      'github.workflowLabels.workflow:bug'
    ])

    const blocked = removeWorkflow(raw, 'bugfix')
    expect(blocked.ok).toBe(false)
    if (blocked.ok) return
    expect(blocked.references).toEqual([
      'defaultWorkflow',
      'github.workflow',
      'github.workflowLabels.workflow:bug'
    ])

    // Clear all references and remove
    let cleared = setDefaultWorkflow(raw, 'plan-standard', BUILTIN_PRESETS)
    cleared = setGithubWorkflow(cleared, null)
    cleared = removeGithubWorkflowLabel(cleared, 'workflow:bug')
    assertValidSchema(cleared)

    const removed = removeWorkflow(cleared, 'bugfix')
    expect(removed.ok).toBe(true)
    if (!removed.ok) return
    expect(removed.raw.workflows).toBeUndefined()
    assertValidSchema(removed.raw)
  })

  it('reports slot sources (preset, project, workflow) and marks project slots overridden by defaultWorkflow', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      defaultWorkflow: 'feature',
      agents: {
        'claude-opus': { provider: 'claude-code', model: 'claude-opus-4-6', family: 'anthropic' }
      },
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' }
      },
      implementation: {
        enabled: true,
        checks: ['pnpm test']
      },
      workflows: {
        feature: {
          extends: 'full-factory',
          planning: {
            masterReviewPasses: []
          },
          implementation: {
            integration: { reviewWaves: 'final' }
          }
        }
      }
    }
    assertValidSchema(raw)

    // Facts inherit from project when not set on workflow
    expect(getWorkflowSlotSource(raw, 'feature', 'agents')).toBe('project')
    expect(getWorkflowSlotSource(raw, 'feature', 'implementation.checks')).toBe('project')
    expect(getWorkflowSlotSource(raw, 'feature', 'fallbacks')).toBe('preset')

    // Process slots ignore project overrides and come from workflow or preset
    expect(getWorkflowSlotSource(raw, 'feature', 'planning.clarify')).toBe('preset')
    expect(getWorkflowSlotSource(raw, 'feature', 'implementation.enabled')).toBe('preset')
    expect(getWorkflowSlotSource(raw, 'feature', 'planning.masterReviewPasses')).toBe('workflow')
    expect(getWorkflowSlotSource(raw, 'feature', 'implementation.integration')).toBe('workflow')

    // Resetting a workflow slot removes it from the workflow
    const reset = resetWorkflowSlot(raw, 'feature', 'implementation.integration')
    expect(reset.workflows?.feature?.implementation).toBeUndefined()
    expect(getWorkflowSlotSource(reset, 'feature', 'implementation.integration')).toBe('preset')
    assertValidSchema(reset)

    // Project slots overridden by defaultWorkflow
    expect(getDefaultWorkflowOverrideForSlot(raw, 'planning.masterReviewPasses')).toBe('feature')
    expect(getDefaultWorkflowOverrideForSlot(raw, 'implementation.integration')).toBe('feature')
    expect(getDefaultWorkflowOverrideForSlot(raw, 'planning.clarify')).toBeNull()
    expect(getDefaultWorkflowOverrideForSlot(raw, 'agents')).toBeNull()

    const builtinDefault = setDefaultWorkflow(raw, 'plan-standard', BUILTIN_PRESETS)
    expect(getDefaultWorkflowOverrideForSlot(builtinDefault, 'planning.masterReviewPasses')).toBeNull()
  })

  it('applies workflow editor changes with only workflow-allowed keys and reviewWaves-only integration', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        bugfix: { extends: 'quick-build' }
      }
    }
    const editorRaw = workflowToEditorRaw(raw.workflows!.bugfix)
    editorRaw.implementation = {
      enabled: true,
      // Even if a project-only key slipped in, applyWorkflowEditorRaw strips it
      worktreeSetupCmd: 'pnpm install',
      sandbox: { backend: 'docker' },
      integration: {
        branchPrefix: 'evil/',
        hotFiles: ['a'],
        reviewWaves: 'final'
      }
    }

    const applied = applyWorkflowEditorRaw(raw, 'bugfix', editorRaw)
    expect(applied.workflows?.bugfix?.implementation).toEqual({
      enabled: true,
      integration: { reviewWaves: 'final' }
    })
    assertValidSchema(applied)
  })

  it('preserves unknown implementation keys on a workflow when editing planning or resetting slots', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        bugfix: {
          extends: 'quick-build',
          implementation: {
            enabled: true,
            customFlag: 'keep-me'
          }
        }
      }
    }

    // Edit in the planning section without touching implementation
    const editorRaw = workflowToEditorRaw(raw.workflows!.bugfix)
    editorRaw.planning = {
      clarify: { enabled: false, agent: 'claude-opus' }
    }
    const afterPlanningEdit = applyWorkflowEditorRaw(raw, 'bugfix', editorRaw)
    expect(afterPlanningEdit.workflows?.bugfix?.planning).toEqual({
      clarify: { enabled: false, agent: 'claude-opus' }
    })
    expect(afterPlanningEdit.workflows?.bugfix?.implementation).toEqual({
      enabled: true,
      customFlag: 'keep-me'
    })

    // Resetting an allowed implementation slot keeps unknown implementation keys intact
    const editorReset = workflowToEditorRaw(afterPlanningEdit.workflows!.bugfix)
    delete editorReset.implementation?.enabled
    const afterReset = applyWorkflowEditorRaw(afterPlanningEdit, 'bugfix', editorReset)
    expect(afterReset.workflows?.bugfix?.implementation).toEqual({
      customFlag: 'keep-me'
    })
  })

  it('writes github.workflow without leaving legacy github.preset behind', () => {
    const raw: RawConfigObject = {
      version: 1,
      preset: 'plan-standard',
      workflows: { feature: { extends: 'full-factory' } },
      github: { preset: 'plan-deep' }
    }
    assertValidSchema(raw)

    const next = setGithubWorkflow(raw, 'feature')
    expect(next.github?.workflow).toBe('feature')
    expect('preset' in (next.github ?? {})).toBe(false)
    assertValidSchema(next)

    const withLabel = setGithubWorkflowLabel(next, 'workflow:feature', 'feature')
    expect(withLabel.github?.workflowLabels).toEqual({ 'workflow:feature': 'feature' })
    assertValidSchema(withLabel)

    const cleared = setGithubWorkflow(withLabel, null)
    expect(cleared.github?.workflow).toBeNull()
    expect('preset' in (cleared.github ?? {})).toBe(false)
    assertValidSchema(cleared)
  })

  it('finds affected open tasks for workflow changes and default workflow changes', () => {
    const tasks: TaskSummaryItem[] = [
      makeTask('open-follow', 'WORKBENCH_READY', null),
      makeTask('open-bugfix', 'APPROVED', 'bugfix'),
      makeTask('done-bugfix', 'COMPLETED', 'bugfix'),
      makeTask('cancelled-follow', 'CANCELLED', null)
    ]

    expect(findOpenTasksUsingWorkflow(tasks, 'bugfix').map((t) => t.slug)).toEqual(['open-bugfix'])
    expect(findOpenTasksFollowingProject(tasks).map((t) => t.slug)).toEqual(['open-follow'])

    expect(
      hasDefaultWorkflowChanged(
        { version: 1, preset: 'plan-standard' },
        { version: 1, preset: 'plan-deep' }
      )
    ).toBe(true)
    expect(
      hasDefaultWorkflowChanged(
        { version: 1, preset: 'plan-standard' },
        { version: 1, preset: 'plan-standard' }
      )
    ).toBe(false)
  })
})

describe('resolveSelectedWorkflow', () => {
  const raw = { version: 1 as const, workflows: { bugfix: { extends: 'quick-build' } } }

  it('follows the config until the user picks an entry', () => {
    expect(resolveSelectedWorkflow(null, { version: 1 })).toBe('plan-standard')
    // The config that arrives later decides, not the empty one of the first render.
    expect(resolveSelectedWorkflow(null, raw)).toBe('bugfix')
    expect(resolveSelectedWorkflow(null, { version: 1, preset: 'plan-deep' })).toBe('plan-deep')
  })

  it('keeps a pick while it exists', () => {
    expect(resolveSelectedWorkflow('full-factory', raw)).toBe('full-factory')
    expect(resolveSelectedWorkflow('bugfix', raw)).toBe('bugfix')
    expect(resolveSelectedWorkflow('removed', raw)).toBe('bugfix')
  })
})

describe('resolveSelectedWorkflow with names that do not exist', () => {
  const workflows = { bugfix: { extends: 'quick-build' } }

  it('never selects an unknown default', () => {
    expect(resolveSelectedWorkflow(null, { version: 1, defaultWorkflow: 'gone' })).toBe('plan-standard')
    expect(resolveSelectedWorkflow(null, { version: 1, defaultWorkflow: 'gone', workflows })).toBe(
      'bugfix'
    )
  })

  it('falls back to a valid raw.preset, then to the first preset', () => {
    const raw = { version: 1 as const, defaultWorkflow: 'gone', preset: 'plan-deep' }
    expect(resolveSelectedWorkflow(null, raw)).toBe('plan-deep')
    expect(resolveSelectedWorkflow(null, { version: 1, preset: 'gone' })).toBe('plan-standard')
    const odd = { version: 1, defaultWorkflow: 5, preset: {} } as unknown as RawConfigObject
    expect(resolveSelectedWorkflow(null, odd)).toBe('plan-standard')
  })

  it('selects an existing entry after a removal', () => {
    const removed = removeWorkflow({ version: 1, preset: 'gone', workflows }, 'bugfix')
    if (!removed.ok) throw new Error(removed.error)
    expect(resolveSelectedWorkflow(null, removed.raw)).toBe('plan-standard')
    expect(resolveSelectedWorkflow('bugfix', removed.raw)).toBe('plan-standard')
  })
})
