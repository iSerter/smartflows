import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { writeImplementationRecord } from './implementation/records'
import { needsSandboxCleanup, type SandboxCleanupTarget } from './sandboxCleanup'

let root: string
let repoRoot: string

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-sandbox-cleanup-'))
  repoRoot = path.join(root, 'repo')
  fs.mkdirSync(repoRoot, { recursive: true })
})

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function writeConfig(config: object): void {
  fs.writeFileSync(
    path.join(repoRoot, 'smartflows.json'),
    JSON.stringify({ version: 1, ...config }, null, 2)
  )
}

function writeTaskManifest(slug: string, extra: Record<string, unknown> = {}): string {
  const taskDir = path.join(repoRoot, 'tasks', slug)
  fs.mkdirSync(path.join(taskDir, 'data'), { recursive: true })
  fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Brief\n')
  const manifest = {
    version: 1,
    slug,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    preset: 'plan-standard',
    brief: { path: '00-task-brief.md', sha256: 'abc' },
    proposals: [],
    proposalReviews: [],
    masterReviews: [],
    ...extra
  }
  fs.writeFileSync(path.join(taskDir, 'data', 'manifest.json'), JSON.stringify(manifest, null, 2))
  return taskDir
}

function makeTarget(slugs: string[]): SandboxCleanupTarget {
  return {
    configRoot: repoRoot,
    listTaskSlugs: () => slugs,
    getTaskDir: (slug) => path.join(repoRoot, 'tasks', slug)
  }
}

describe('needsSandboxCleanup', () => {
  it('skips a project when none of the four reasons apply', () => {
    writeConfig({
      preset: 'plan-standard',
      workflows: {
        deep: { extends: 'plan-deep' }
      }
    })
    writeTaskManifest('planning-only', { workflow: 'deep' })
    writeTaskManifest('follows-default')

    expect(needsSandboxCleanup(makeTarget(['planning-only', 'follows-default']))).toBe(false)
  })

  it('triggers when the project default builds', () => {
    writeConfig({ preset: 'full-factory' })
    expect(needsSandboxCleanup(makeTarget([]))).toBe(true)
  })

  it('triggers when a named workflow builds', () => {
    writeConfig({
      preset: 'plan-standard',
      workflows: {
        broken: { extends: 'plan-standard', planning: { clarify: { enabled: true, agent: 'nobody' } } },
        ship: { extends: 'quick-build' }
      }
    })
    expect(needsSandboxCleanup(makeTarget([]))).toBe(true)
  })

  it('triggers when an existing task workflow builds', () => {
    writeConfig({ preset: 'plan-standard' })
    writeTaskManifest('builds-via-preset', { workflow: 'quick-build' })
    expect(needsSandboxCleanup(makeTarget(['builds-via-preset']))).toBe(true)
  })

  it('triggers when an existing task has implementation records', async () => {
    writeConfig({ preset: 'plan-standard' })
    const taskDir = writeTaskManifest('has-records', { workflow: 'deleted-workflow' })
    await writeImplementationRecord(taskDir, 'run', {
      mode: 'local',
      branch: 'smartflows/impl/has-records',
      baseSha: 'a'.repeat(40),
      startTipSha: 'a'.repeat(40),
      backend: 'docker',
      imageDigest: null,
      graphSha256: 'b'.repeat(64),
      masterSha256: 'c'.repeat(64),
      configHash: 'd'.repeat(64)
    })
    expect(needsSandboxCleanup(makeTarget(['has-records']))).toBe(true)
  })

  it('continues checking remaining tasks when one task cannot be read', () => {
    writeConfig({ preset: 'plan-standard' })
    const brokenDir = path.join(repoRoot, 'tasks', 'corrupt-task', 'data')
    fs.mkdirSync(brokenDir, { recursive: true })
    fs.writeFileSync(path.join(brokenDir, 'manifest.json'), '{not-json')
    writeTaskManifest('valid-builder', { workflow: 'full-factory' })

    expect(needsSandboxCleanup(makeTarget(['corrupt-task', 'valid-builder']))).toBe(true)
  })
})
