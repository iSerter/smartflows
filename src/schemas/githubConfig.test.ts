import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { GithubConfigBaseSchema } from './config'
import { effectiveGithubEnabled, validateGithubSafety } from './githubSafety'
import { resolveEffectiveConfig } from './presets'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

describe('GitHub config schema, defaults, safety validator, and JSON Schema parity', () => {
  it('resolves default effective config with github.enabled === false and all expected defaults', () => {
    const effective = resolveEffectiveConfig({ version: 1 })
    expect(effective.github).toEqual({
      enabled: false,
      repo: null,
      remote: 'origin',
      baseBranch: null,
      pollIntervalSeconds: 60,
      triggers: {
        label: 'smartflows:plan',
        slashCommand: '/smartflows plan'
      },
      allowedActors: [],
      requireAllowlistedAuthor: true,
      pollerHosts: [],
      maxIntakesPerHour: 4,
      maxConcurrentIssueTasks: 1,
      branchPrefix: 'smartflows/',
      createDraftPr: true,
      workbenchBaseUrl: null,
      preset: null
    })
  })

  it('deep-merges raw partial github config and respects explicit null triggers', () => {
    const effective = resolveEffectiveConfig({
      version: 1,
      github: {
        enabled: true,
        allowedActors: ['alice'],
        triggers: {
          slashCommand: null
        }
      }
    })
    expect(effective.github.enabled).toBe(true)
    expect(effective.github.allowedActors).toEqual(['alice'])
    expect(effective.github.triggers).toEqual({
      label: 'smartflows:plan',
      slashCommand: null
    })
    expect(effective.github.pollIntervalSeconds).toBe(60)
    expect(effective.github.branchPrefix).toBe('smartflows/')
  })

  it('rejects unsafe configurations with accurate field paths', () => {
    const base = resolveEffectiveConfig({ version: 1 }).github

    const emptyActors = validateGithubSafety({ ...base, enabled: true, allowedActors: [] })
    expect(emptyActors.ok).toBe(false)
    if (!emptyActors.ok) {
      expect(emptyActors.issues.some((i) => i.path === 'github.allowedActors')).toBe(true)
    }

    const dotDotPrefix = validateGithubSafety({ ...base, branchPrefix: 'smartflows/../bad/' })
    expect(dotDotPrefix.ok).toBe(false)
    if (!dotDotPrefix.ok) {
      expect(dotDotPrefix.issues.some((i) => i.path === 'github.branchPrefix')).toBe(true)
    }

    const noTrailingSlash = validateGithubSafety({ ...base, branchPrefix: 'smartflows' })
    expect(noTrailingSlash.ok).toBe(false)
    if (!noTrailingSlash.ok) {
      expect(noTrailingSlash.issues.some((i) => i.path === 'github.branchPrefix')).toBe(true)
    }

    const badRepo = validateGithubSafety({ ...base, repo: 'not-a-valid-repo' })
    expect(badRepo.ok).toBe(false)
    if (!badRepo.ok) {
      expect(badRepo.issues.some((i) => i.path === 'github.repo')).toBe(true)
    }

    const ftpUrl = validateGithubSafety({ ...base, workbenchBaseUrl: 'ftp://example.com' })
    expect(ftpUrl.ok).toBe(false)
    if (!ftpUrl.ok) {
      expect(ftpUrl.issues.some((i) => i.path === 'github.workbenchBaseUrl')).toBe(true)
    }

    const bothTriggersNull = validateGithubSafety({
      ...base,
      enabled: true,
      allowedActors: ['alice'],
      triggers: { label: null, slashCommand: null }
    })
    expect(bothTriggersNull.ok).toBe(false)
    if (!bothTriggersNull.ok) {
      expect(bothTriggersNull.issues.some((i) => i.path === 'github.triggers')).toBe(true)
    }
  })

  it('treats an unsafe enabled config as disabled in effectiveGithubEnabled', () => {
    const base = resolveEffectiveConfig({ version: 1 }).github
    expect(effectiveGithubEnabled(base)).toBe(false)
    expect(effectiveGithubEnabled({ ...base, enabled: true, allowedActors: [] })).toBe(false)
    expect(effectiveGithubEnabled({ ...base, enabled: true, allowedActors: ['alice'] })).toBe(true)
  })

  it('maintains exact key parity and if/then rule between Zod schema and smartflows.schema.json', () => {
    const schemaPath = path.resolve(__dirname, '../../schemas/smartflows.schema.json')
    const jsonSchema = JSON.parse(fs.readFileSync(schemaPath, 'utf-8'))

    expect(jsonSchema.additionalProperties).toBe(false)
    expect(jsonSchema.properties.github).toBeDefined()
    expect(jsonSchema.properties.github.additionalProperties).toBe(false)

    const zodKeys = Object.keys(GithubConfigBaseSchema.shape).sort()
    const jsonKeys = Object.keys(jsonSchema.properties.github.properties).sort()
    expect(jsonKeys).toEqual(zodKeys)

    expect(jsonSchema.properties.github.if).toEqual({
      properties: { enabled: { const: true } },
      required: ['enabled']
    })
    expect(jsonSchema.properties.github.then).toEqual({
      properties: { allowedActors: { minItems: 1 } },
      required: ['allowedActors']
    })
  })
})
