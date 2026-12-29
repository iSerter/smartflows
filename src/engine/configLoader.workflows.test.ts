import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { UnknownWorkflowError, WorkflowUnavailableError } from '../schemas/presets'
import { describeWorkflows } from '../schemas/workflowCatalog'
import { ConfigValidationError, loadProjectConfig, saveProjectConfig } from './configLoader'

let repoRoot: string

beforeEach(() => {
  repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-workflows-cfg-'))
})

afterEach(() => {
  fs.rmSync(repoRoot, { recursive: true, force: true })
})

function writeRaw(config: object): void {
  fs.writeFileSync(path.join(repoRoot, 'smartflows.json'), JSON.stringify(config, null, 2))
}

describe('configLoader workflow validation', () => {
  it('tolerates a broken named workflow on load, but refuses it on save with its full path', () => {
    const config = {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        bugfix: {
          extends: 'quick-build',
          planning: {
            proposals: { agents: ['ghost-agent'] }
          }
        }
      }
    }
    writeRaw(config)

    const loaded = loadProjectConfig(repoRoot)
    expect(loaded.existsOnDisk).toBe(true)
    expect(loaded.effective.preset).toBe('plan-standard')

    const catalog = describeWorkflows(loaded.raw)
    const bugfix = catalog.find((e) => e.choice === 'bugfix')!
    expect(bugfix.available).toBe(false)
    expect(bugfix.unavailableReason).toContain('ghost-agent')

    expect(() => saveProjectConfig(repoRoot, config)).toThrow(ConfigValidationError)
    try {
      saveProjectConfig(repoRoot, config)
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigValidationError)
      expect((err as ConfigValidationError).issues).toEqual([
        expect.objectContaining({
          path: 'workflows.bugfix.planning.proposals.agents',
          message: expect.stringContaining("unknown agent 'ghost-agent'")
        })
      ])
    }
  })

  it('allows saving when a built-in preset needs an agent that the project removed', () => {
    const config = {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'claude-opus': { provider: 'claude-code', model: 'opus', family: 'anthropic' },
        'agy-gemini': { provider: 'antigravity', model: 'gemini', family: 'google' }
      },
      workflows: {
        quick: { extends: 'quick-build' }
      }
    }
    // plan-deep and full-factory require opencode, which is not defined, but saving succeeds
    const saved = saveProjectConfig(repoRoot, config)
    expect(saved.effective.preset).toBe('plan-standard')

    const catalog = describeWorkflows(config)
    expect(catalog.find((e) => e.choice === 'plan-deep')?.available).toBe(false)
    expect(catalog.find((e) => e.choice === 'quick')?.available).toBe(true)
  })

  it('refuses an unknown or unusable defaultWorkflow on both load and save', () => {
    const unknownDefault = { version: 1, defaultWorkflow: 'does-not-exist' }
    writeRaw(unknownDefault)
    expect(() => loadProjectConfig(repoRoot)).toThrow(UnknownWorkflowError)
    expect(() => saveProjectConfig(repoRoot, unknownDefault)).toThrow(ConfigValidationError)

    const brokenDefault = {
      version: 1,
      defaultWorkflow: 'broken',
      workflows: {
        broken: {
          extends: 'plan-standard',
          planning: { clarify: { enabled: true, agent: 'nobody' } }
        }
      }
    }
    writeRaw(brokenDefault)
    expect(() => loadProjectConfig(repoRoot)).toThrow(WorkflowUnavailableError)
    try {
      saveProjectConfig(repoRoot, brokenDefault)
      expect.unreachable()
    } catch (err) {
      expect(err).toBeInstanceOf(ConfigValidationError)
      expect((err as ConfigValidationError).issues[0]?.path).toBe(
        'workflows.broken.planning.clarify.agent'
      )
    }
  })

  it('disables GitHub automation on load and refuses on save for unknown workflow targets or preset mismatch', () => {
    const unknownTarget = {
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        workflow: 'missing-wf',
        workflowLabels: { 'wf:bad': 'also-missing' }
      }
    }
    writeRaw(unknownTarget)

    const loaded = loadProjectConfig(repoRoot)
    expect(loaded.githubRawEnabled).toBe(true)
    expect(loaded.effective.github.enabled).toBe(false)
    expect(loaded.githubSafetyIssues.map((i) => i.path)).toEqual([
      'github.workflow',
      'github.workflowLabels.wf:bad'
    ])

    expect(() => saveProjectConfig(repoRoot, unknownTarget)).toThrow(ConfigValidationError)

    const mismatch = {
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        preset: 'plan-deep',
        workflow: 'quick-build'
      }
    }
    writeRaw(mismatch)
    const loadedMismatch = loadProjectConfig(repoRoot)
    expect(loadedMismatch.effective.github.enabled).toBe(false)
    expect(loadedMismatch.githubSafetyIssues.some((i) => i.path === 'github.workflow')).toBe(true)
    expect(() => saveProjectConfig(repoRoot, mismatch)).toThrow(ConfigValidationError)
  })
})
