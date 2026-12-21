import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  createPrimaryRepoWithBareRemote,
  makeDirty,
  snapshotPrimaryState
} from '../github/testing/gitFixtures'
import { saveProjectConfig } from './configLoader'
import { ensureTaskWorktree, readIndex } from './taskWorktrees'
import { computeRepoId, writeJsonAtomic } from './utils'
import {
  SmartFlowsEngine,
  WorktreeSlugConflictError,
  type SmartFlowsLiveEvent
} from './workflows'

const VALID_PLAN_MD = `# Plan

## Problem & Constraints
Clear problem statement.

## Existing Repo Primitives to Reuse
Uses existing repo utilities.

## Proposed Architecture & Data Flow
Clean architecture.

## Edge Cases & Failure Modes
Handled cleanly.

## Security & Policy Guardrails
No secrets leaked.

## Verification Strategy
Unit and integration tests.

## Explicit Non-Goals
Out of scope items.
`

describe('SmartFlowsEngine parent-project worktree facade', () => {
  let tmpDir: string
  let homeDir: string
  let primary: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-facade-'))
    homeDir = path.join(tmpDir, 'home')
    const fixture = createPrimaryRepoWithBareRemote(path.join(tmpDir, 'repos'))
    primary = fixture.primary
  })

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('routes worktree slugs to delegate engine, reads live parent config, emits parent events, populates origin, and leaves dirty primary untouched', async () => {
    makeDirty(primary)
    const primaryBefore = snapshotPrimaryState(primary)

    const parentRepoId = computeRepoId(primary)
    const entry = await ensureTaskWorktree({
      primaryRepoRoot: primary,
      homeDir,
      parentRepoId,
      slug: 'gh-9-facade',
      branch: 'smartflows/gh-9-facade',
      remote: 'origin',
      baseBranch: 'main',
      issueNumber: 9
    })

    const fakeClaude = new FakeProvider([
      // Clarify returns 0 questions
      { output: { questions: [] } },
      // Suggestion S01
      { output: VALID_PLAN_MD },
      // Cross-review of S02
      {
        output: {
          summary: 'Looks good',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      }
    ])
    const fakeAgy = new FakeProvider([
      // Suggestion S02
      { output: VALID_PLAN_MD },
      // Cross-review of S01
      {
        output: {
          summary: 'Looks good',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      }
    ])
    const registry = new CliAgentRegistry({
      'claude-code': fakeClaude,
      antigravity: fakeAgy,
      codex: new FakeProvider([]),
      opencode: new FakeProvider([]),
      fake: new FakeProvider([])
    })

    const events: Array<SmartFlowsLiveEvent & { projectId: string }> = []
    const engine = new SmartFlowsEngine({
      repoRoot: primary,
      homeDir,
      registry,
      onEvent: (ev) => events.push({ ...ev, projectId: parentRepoId })
    })

    // Primary createTask without internal flag must reject indexed slug
    await expect(
      engine.createTask({ slug: 'gh-9-facade', briefContent: '# Conflict\n' })
    ).rejects.toThrow(WorktreeSlugConflictError)

    // Internal intake path creates task inside worktree
    const created = await engine.createTask({
      slug: 'gh-9-facade',
      briefContent: '# GitHub Issue 9\n',
      allowIndexedWorktree: true
    })
    expect(created.taskDir).toBe(path.join(entry.worktreeDir, 'tasks', 'gh-9-facade'))

    // Write immutable provenance
    writeJsonAtomic(path.join(created.taskDir, 'data', '00-github-intake.json'), {
      repo: 'acme/app',
      issueNumber: 9,
      issueUrl: 'https://github.com/acme/app/issues/9',
      triggerId: 'label:1',
      actor: 'alice',
      author: 'alice',
      capturedAt: '2026-12-21T00:00:00.000Z',
      titleSha256: 'a'.repeat(64),
      bodySha256: 'b'.repeat(64),
      baseBranch: 'main',
      baseSha: entry.baseSha
    })

    engine.setOriginEnricher((slug) =>
      slug === 'gh-9-facade'
        ? { prUrl: 'https://github.com/acme/app/pull/42', syncState: 'paused' }
        : undefined
    )

    // listTaskSlugs includes the worktree task
    expect(engine.listTaskSlugs()).toContain('gh-9-facade')
    expect(engine.getTaskDir('gh-9-facade')).toBe(created.taskDir)

    // Parent config edit after worktree creation is reflected live in delegate
    saveProjectConfig(primary, { version: 1, preset: 'quick-build' })
    const loc = engine.resolveTaskLocation('gh-9-facade')
    expect(loc.kind).toBe('worktree')
    expect(loc.engine.getConfig().preset).toBe('quick-build')

    // Restore plan-standard so clarify+suggestions run, then snapshot primary right before runPlanBatch
    saveProjectConfig(primary, { version: 1, preset: 'plan-standard' })
    const primaryBeforeRun = snapshotPrimaryState(primary)

    // Run plan batch through parent facade
    const batch = await engine.runPlanBatch({ slug: 'gh-9-facade', includeWorkingTree: true })
    expect(batch.pausedAtClarify).toBe(false)
    expect(batch.suggestionsCreated).toHaveLength(2)
    expect(fs.existsSync(path.join(entry.worktreeDir, 'tasks', 'gh-9-facade', '01-plan-suggestion-01.md'))).toBe(true)

    // Events emitted with parent projectId
    expect(events.length).toBeGreaterThan(0)
    expect(events.every((e) => e.projectId === parentRepoId)).toBe(true)

    // getTaskStatus populates origin from provenance + enricher
    const status = await engine.getTaskStatus('gh-9-facade')
    expect(status.origin).toEqual({
      kind: 'github',
      issueNumber: 9,
      issueUrl: 'https://github.com/acme/app/issues/9',
      prUrl: 'https://github.com/acme/app/pull/42',
      branch: 'smartflows/gh-9-facade',
      syncState: 'paused'
    })

    // Primary checkout was never touched by worktree planning
    expect(snapshotPrimaryState(primary)).toEqual(primaryBeforeRun)
    expect(snapshotPrimaryState(primary).head).toBe(primaryBefore.head)
    expect(snapshotPrimaryState(primary).branch).toBe(primaryBefore.branch)
    expect(snapshotPrimaryState(primary).indexSha).toBe(primaryBefore.indexSha)

    // Manually deleting the worktree dir removes slug from list and prunes index
    fs.rmSync(entry.worktreeDir, { recursive: true, force: true })
    expect(engine.listTaskSlugs()).not.toContain('gh-9-facade')
    // Allow async removeEntry to settle
    await new Promise((r) => setTimeout(r, 50))
    expect(readIndex({ homeDir, parentRepoId }).entries).toHaveLength(0)
    expect(engine.getWorktreeIndexWarnings().length).toBeGreaterThan(0)
  })
})
