import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, whichBinary } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CasConflictError,
  REQUIRED_PLAN_HEADINGS,
  SmartFlowsEngine,
  assignCrossReviewers,
  auditOutsideSnapshotReads,
  buildDeterministicContext,
  commitMasterPlanWithCas,
  createScrubbedSnapshot,
  evaluateCommandConflict,
  parseMarkdownHeadings,
  previewBatchCost,
  registerInFlightCommand,
  resolveEffectiveConfig,
  saveProjectConfig,
  sha256File,
  validateAndNormalizeTaskGraph,
  validateRequiredPlanHeadings,
  verifyFindingsLedger
} from '../index'
import { TaskGraphArtifactSchema, type SubtaskNode } from '../schemas/artifacts'
import { installLandingFixture, put, SLUG } from './implementation/testing/landingFixture'
import { node, planMarkdown, revisionSteps, setupEngine } from './implementation/testing/fixtures'
import { CommandConflictError, loadLiveRuns, loadManifest, saveManifestUnsafe } from './locks'

function buildValidPlanMarkdown(title: string, extraBody = ''): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, idx) => [
      `## ${idx + 1}. ${h}`,
      '',
      `Concrete specification content for **${h}** in ${title}. ${extraBody}`,
      ''
    ])
  ].join('\n')
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@smartflows.local'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'SmartFlows Test'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'demo-app', scripts: { test: 'vitest run', build: 'tsc' } }, null, 2)
  )
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '# Repo Agent Rules\nUse strict TypeScript.\n')
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const VERSION = 1;\n')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, stdio: 'ignore' })
}

describe('Presets, Slot Override Rules, Heading Parser & FindingsLedgerVerifier', () => {
  it('replaces top-level planning slots as a whole without implicit array merging (§4.1)', () => {
    const cfg = resolveEffectiveConfig({
      version: 1,
      preset: 'plan-deep',
      planning: {
        masterReviewPasses: [
          {
            id: 'custom-only',
            rubric: 'builtin:plan-sufficiency',
            reviewers: 'different-family',
            defaultReviseRounds: 0
          }
        ]
      }
    })
    expect(cfg.planning.masterReviewPasses).toHaveLength(1)
    expect(cfg.planning.masterReviewPasses[0]?.id).toBe('custom-only')
    // Unspecified slots keep preset defaults
    expect(cfg.planning.crossReview.reviewsPerProposal).toBe('all-peers')
    // plan-deep sets effort to high by default
    expect(cfg.agents['claude-opus']?.effort).toBe('high')
    expect(cfg.agents['agy-gemini']?.effort).toBe('high')
    expect(cfg.agents['agy-gemini']?.model).toBe('gemini-4-neon-high')
    expect(cfg.agents.codex?.effort).toBe('high')

    // plan-standard (and omitted effort on custom agents) defaults to medium
    const standardCfg = resolveEffectiveConfig({
      version: 1,
      preset: 'plan-standard'
    })
    expect(standardCfg.agents['claude-opus']?.effort).toBe('medium')
    expect(standardCfg.agents['agy-gemini']?.effort).toBe('medium')
    expect(standardCfg.agents['agy-gemini']?.model).toBe('gemini-4-neon-medium')
    expect(standardCfg.agents.codex?.effort).toBe('medium')

    const customAgentCfg = resolveEffectiveConfig({
      version: 1,
      agents: {
        ...standardCfg.agents,
        'custom-sonnet': {
          provider: 'claude-code',
          model: 'sonnet',
          family: 'anthropic'
        }
      }
    })
    expect(customAgentCfg.agents['custom-sonnet']?.effort).toBe('medium')
  })

  it('pairs only the 2 configured plan-standard planners (claude-opus <-> agy-gemini) without pulling a 3rd catalog agent', () => {
    const cfg = resolveEffectiveConfig({ version: 1, preset: 'plan-standard' })
    const readyDet = {
      installed: true,
      authStatus: 'ok' as const,
      authMethod: 'subscription' as const
    }
    const assignments = assignCrossReviewers({
      proposals: [
        {
          id: 'P01',
          path: '01-plan-proposal-01.md',
          sha256: 'a',
          briefSha256: 'b',
          createdAt: 'now',
          agentId: 'claude-opus',
          configuredModel: 'opus',
          modelSource: 'configured',
          family: 'anthropic',
          status: 'active',
          blind: true,
          blindnessViolated: false,
          outsideReads: [],
          inputNoteIds: [],
          basedOnIds: []
        },
        {
          id: 'P02',
          path: '01-plan-proposal-02.md',
          sha256: 'c',
          briefSha256: 'b',
          createdAt: 'now',
          agentId: 'agy-gemini',
          configuredModel: 'gemini-4-neon-high',
          modelSource: 'configured',
          family: 'google',
          status: 'active',
          blind: true,
          blindnessViolated: false,
          outsideReads: [],
          inputNoteIds: [],
          basedOnIds: []
        }
      ],
      reviewsPerProposal: 1,
      policy: 'different-family',
      config: cfg,
      detections: {
        'claude-code': readyDet,
        antigravity: readyDet,
        codex: readyDet,
        opencode: readyDet
      }
    })

    expect(assignments).toEqual([
      expect.objectContaining({
        targetProposalId: 'P01',
        authorAgentId: 'claude-opus',
        reviewerAgentId: 'agy-gemini'
      }),
      expect.objectContaining({
        targetProposalId: 'P02',
        authorAgentId: 'agy-gemini',
        reviewerAgentId: 'claude-opus'
      })
    ])
  })

  it('ignores # inside fenced code blocks and validates all 7 required ## headings', () => {
    const mdWithCodeFence = [
      '# Plan Draft',
      '```bash',
      '## Explicit Non-Goals',
      '```',
      '## 1. Problem & Constraints',
      'Body'
    ].join('\n')

    const parsed = parseMarkdownHeadings(mdWithCodeFence)
    expect(parsed.map((h) => h.text)).toEqual(['Plan Draft', '1. Problem & Constraints'])

    const invalid = validateRequiredPlanHeadings(mdWithCodeFence)
    expect(invalid.ok).toBe(false)
    expect(invalid.missingHeadings).toContain('Explicit Non-Goals')

    const valid = validateRequiredPlanHeadings(buildValidPlanMarkdown('Complete Plan'))
    expect(valid.ok).toBe(true)
    expect(valid.missingHeadings).toEqual([])
  })

  it('enforces strict FindingsLedgerVerifier rules on targetHeading existence, summary length, rationale length, and noteId', () => {
    const headings = parseMarkdownHeadings(buildValidPlanMarkdown('Master'))
    const required = [
      {
        id: 'F-1',
        sourceId: 'P01-R01',
        kind: 'finding' as const,
        severity: 'BLOCKER' as const,
        title: 'Enforce read-only sandbox',
        detail: 'Must block writes'
      },
      {
        id: 'F-2',
        sourceId: 'P01-R01',
        kind: 'must_adopt' as const,
        title: 'Custom YAML DSL',
        detail: 'Rejected idea'
      },
      {
        id: 'F-3',
        sourceId: 'P02-R01',
        kind: 'finding' as const,
        severity: 'MAJOR' as const,
        title: 'Move CI to Phase 2',
        detail: 'Superseded'
      }
    ]

    // Bad findings ledger: nonexistent heading + short rationale + unknown noteId
    const badCheck = verifyFindingsLedger({
      requiredFindings: required,
      parsedMasterHeadings: headings,
      notes: { version: 1, notes: [{ id: 'NOTE-01', createdAt: 'now', author: 'human', text: 'Phase 2', scope: 'global', targetIds: [] }] },
      entries: [
        {
          findingId: 'F-1',
          sourceId: 'P01-R01',
          kind: 'finding',
          title: 'Enforce read-only sandbox',
          resolution: 'adopted',
          targetHeading: '## Nonexistent Section',
          summaryOfChange: 'Too short'
        },
        {
          findingId: 'F-2',
          sourceId: 'P01-R01',
          kind: 'must_adopt',
          title: 'Custom YAML DSL',
          resolution: 'rejected',
          rationale: 'Too short'
        },
        {
          findingId: 'F-3',
          sourceId: 'P02-R01',
          kind: 'finding',
          title: 'Move CI to Phase 2',
          resolution: 'superseded_by_human_note',
          noteId: 'NOTE-99',
          rationale: 'Human moved CI to Phase 2 explicitly.'
        }
      ]
    })
    expect(badCheck.ok).toBe(false)
    expect(badCheck.violations.map((v) => v.rule)).toEqual(
      expect.arrayContaining([
        'nonexistent_target_heading',
        'summary_too_short',
        'rationale_too_short',
        'invalid_note_id'
      ])
    )

    // Valid findings ledger
    const goodCheck = verifyFindingsLedger({
      requiredFindings: required,
      parsedMasterHeadings: headings,
      notes: { version: 1, notes: [{ id: 'NOTE-01', createdAt: 'now', author: 'human', text: 'Phase 2', scope: 'global', targetIds: [] }] },
      entries: [
        {
          findingId: 'F-1',
          sourceId: 'P01-R01',
          kind: 'finding',
          title: 'Enforce read-only sandbox',
          resolution: 'adopted',
          targetHeading: '## 5. Security & Policy Guardrails',
          summaryOfChange: 'Added enforced read-only tool flags across all four providers.'
        },
        {
          findingId: 'F-2',
          sourceId: 'P01-R01',
          kind: 'must_adopt',
          title: 'Custom YAML DSL',
          resolution: 'rejected',
          rationale: 'A custom YAML expression interpreter adds unnecessary scope creep and runtime fragility compared to deterministic TypeScript.'
        },
        {
          findingId: 'F-3',
          sourceId: 'P02-R01',
          kind: 'finding',
          title: 'Move CI to Phase 2',
          resolution: 'superseded_by_human_note',
          noteId: 'NOTE-01',
          rationale: 'Human note NOTE-01 explicitly deferred GitHub Actions automation to Phase 2.'
        }
      ]
    })
    expect(goodCheck.ok).toBe(true)
    expect(goodCheck.resolvedCount).toBe(3)
  })
})

describe('External Scrubbed Snapshots, Read Audit, Deterministic Inventory & ffmpeg Extraction', () => {
  let tmpRoot: string
  let repoRoot: string
  let workRootDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-snap-test-'))
    repoRoot = path.join(tmpRoot, 'repo')
    workRootDir = path.join(tmpRoot, 'work')
    fs.mkdirSync(repoRoot, { recursive: true })
    initGitRepo(repoRoot)
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('scrubs <tasksDir> completely, overlays dirty working-tree code, scopes notes-for-run.md, and flags outside reads', () => {
    // Commit a Round-1 proposal into git to simulate a --blind Round-2 re-plan!
    const taskDir = path.join(repoRoot, 'tasks', '01-demo')
    fs.mkdirSync(path.join(taskDir, 'data'), { recursive: true })
    fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Demo Brief\n')
    fs.writeFileSync(path.join(taskDir, 'data', '00-context.json'), '{"version":1}\n')
    fs.writeFileSync(path.join(taskDir, '01-plan-proposal-01.md'), 'SECRET SIBLING PLAN\n')
    fs.writeFileSync(path.join(taskDir, '00-notes.md'), 'FULL NOTES LEAKING PLAN 01\n')
    execFileSync('git', ['add', '.'], { cwd: repoRoot, stdio: 'ignore' })
    execFileSync('git', ['commit', '-m', 'round 1 artifacts'], { cwd: repoRoot, stdio: 'ignore' })

    // Make an uncommitted dirty edit outside tasks/
    fs.writeFileSync(path.join(repoRoot, 'src', 'dirty-feature.ts'), 'export const DIRTY = true;\n')

    const snap = createScrubbedSnapshot({
      repoRoot,
      tasksDir: 'tasks',
      slug: '01-demo',
      includeWorkingTree: true,
      authorizedTaskRelativePaths: ['00-task-brief.md', 'data/00-context.json'],
      allNotes: [
        { id: 'NOTE-01', createdAt: 't1', author: 'human', text: 'Rework Plan 01 approach', scope: 'global', targetIds: [] },
        { id: 'NOTE-02', createdAt: 't2', author: 'human', text: 'Blind scoped constraint only', scope: 'scoped', targetIds: [] }
      ],
      inputNoteIds: ['NOTE-02'],
      workRootDir
    })

    try {
      // Snapshot lives outside repoRoot with mode 0700
      expect(snap.snapshotDir.startsWith(workRootDir)).toBe(true)
      expect(fs.statSync(snap.snapshotDir).mode & 0o777).toBe(0o700)

      // Dirty non-task file overlaid
      expect(fs.existsSync(path.join(snap.snapshotDir, 'src', 'dirty-feature.ts'))).toBe(true)

      // Committed sibling plan & full 00-notes.md MUST be scrubbed!
      expect(fs.existsSync(path.join(snap.snapshotTaskDir, '01-plan-proposal-01.md'))).toBe(false)
      expect(fs.existsSync(path.join(snap.snapshotTaskDir, '00-notes.md'))).toBe(false)

      // Scoped notes-for-run.md contains ONLY NOTE-02
      const scopedNotes = fs.readFileSync(path.join(snap.snapshotTaskDir, 'notes-for-run.md'), 'utf-8')
      expect(scopedNotes).toContain('NOTE-02')
      expect(scopedNotes).not.toContain('Rework Plan 01')

      // Cooperative blindness read audit catches outside path reads
      const cleanAudit = auditOutsideSnapshotReads(
        [{ kind: 'tool-call', id: '1', tool: 'Read', input: { file_path: path.join(snap.snapshotDir, 'src/index.ts') } }],
        snap.snapshotDir
      )
      expect(cleanAudit.blindnessViolated).toBe(false)

      const violatedAudit = auditOutsideSnapshotReads(
        [{ kind: 'tool-call', id: '2', tool: 'Read', input: { file_path: path.join(taskDir, '01-plan-proposal-01.md') } }],
        snap.snapshotDir
      )
      expect(violatedAudit.blindnessViolated).toBe(true)
      expect(violatedAudit.outsideReads).toHaveLength(1)
    } finally {
      snap.cleanup()
    }
    expect(fs.existsSync(snap.snapshotDir)).toBe(false)
  })

  it('builds deterministic 00-context.json and extracts ffmpeg video keyframes into .smartflows/assets/', async () => {
    const ffmpeg = await whichBinary('ffmpeg')
    const taskDir = path.join(repoRoot, 'tasks', 'video-task')
    fs.mkdirSync(taskDir, { recursive: true })

    if (ffmpeg) {
      const sampleVideo = path.join(taskDir, 'demo.mp4')
      execFileSync(
        ffmpeg,
        [
          '-y',
          '-f',
          'lavfi',
          '-i',
          'color=c=blue:s=64x64:d=1',
          '-pix_fmt',
          'yuv420p',
          sampleVideo
        ],
        { stdio: 'ignore' }
      )
      fs.writeFileSync(
        path.join(taskDir, '00-task-brief.md'),
        '# Video Brief\nReplicate `tasks/video-task/demo.mp4`.\n'
      )
    } else {
      fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), '# Brief\n')
    }

    const ctx = await buildDeterministicContext({
      repoRoot,
      taskDir,
      tasksDir: 'tasks',
      includeWorkingTree: true,
      maxFramesPerVideo: 3
    })

    expect(ctx.generatedBy).toBe('deterministic-code')
    expect(ctx.headSha).toMatch(/^[0-9a-f]{40}$/)
    expect(ctx.agentInstructionFiles).toContain('AGENTS.md')
    expect(ctx.packageManifests[0]?.scripts.test).toBe('vitest run')

    if (ffmpeg) {
      const videoAsset = ctx.mediaAssets.find((a) => a.kind === 'video')
      expect(videoAsset).toBeDefined()
      expect(videoAsset?.width).toBe(64)
      expect(videoAsset?.extractedFrames.length).toBeGreaterThan(0)
      expect(
        fs.existsSync(path.join(taskDir, videoAsset!.extractedFrames[0]!))
      ).toBe(true)
    }
  })
})

describe('End-to-End SmartFlowsEngine Lifecycle (Multi-Pass Provenance, CAS Conflict, Human Diff Approval, DAG Split)', () => {
  let tmpRoot: string
  let repoRoot: string
  let workRootDir: string
  let lockDir: string

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-e2e-'))
    repoRoot = path.join(tmpRoot, 'repo')
    workRootDir = path.join(tmpRoot, 'work')
    lockDir = path.join(tmpRoot, 'locks')
    fs.mkdirSync(repoRoot, { recursive: true })
    initGitRepo(repoRoot)
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  it('runs clarify -> blind plans -> cross-reviews -> 2-pass master synthesis (provenance without ping-pong) -> human diff approve -> split with overlap serialization', async () => {
    // Configure two cross-family fake-backed agents + two ordered masterReviewPasses: [sufficiency, security]
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'fake-opus': {
          provider: 'fake',
          model: 'claude-opus-fake',
          family: 'anthropic',
          effort: 'high',
          requireSubscriptionAuth: true
        },
        'fake-gemini': {
          provider: 'fake',
          model: 'gemini-neon-fake',
          family: 'google',
          effort: 'high',
          requireSubscriptionAuth: true
        }
      },
      planning: {
        clarify: { enabled: true, agent: 'fake-opus' },
        proposals: { agents: ['fake-opus', 'fake-gemini'], blind: true },
        crossReview: {
          reviewsPerProposal: 1,
          policy: 'different-family',
          rubric: 'builtin:cross-review'
        },
        synthesis: {
          agent: 'fake-opus',
          decomposerAgent: 'fake-opus',
          allowAutoApproveForSplit: false,
          maxAutoRevisionsPerInvocation: 2
        },
        masterReviewPasses: [
          {
            id: 'sufficiency',
            rubric: 'builtin:plan-sufficiency',
            reviewers: 'different-family',
            count: 1,
            defaultReviseRounds: 1
          },
          {
            id: 'security',
            rubric: 'builtin:security',
            reviewers: 'different-family',
            count: 1,
            defaultReviseRounds: 1
          }
        ]
      }
    })

    const fake = new FakeProvider([
      // 1. Clarify check returns 1 question -> pauses at Clarify Gate!
      {
        match: { promptIncludes: 'Determine ONLY whether there are critical product' },
        output: {
          questions: [
            {
              id: 'Q1',
              question: 'Should sessions persist on disk?',
              whyCodeCannotAnswer: 'Greenfield product decision',
              options: ['File-backed JSON', 'In-memory only'],
              defaultOption: 'File-backed JSON'
            }
          ]
        }
      },
      // 2. Plan Proposal P01 (missing 1 heading first -> tests automatic heading retry!)
      {
        match: { model: 'claude-opus-fake', promptIncludes: 'authoring Plan Proposal' },
        output: '# Incomplete Plan\n\n## Problem & Constraints\nOnly one heading.',
        sessionId: 'p01-sess'
      },
      {
        match: { model: 'claude-opus-fake', promptIncludes: 'IMPORTANT RETRY FIX' },
        output: buildValidPlanMarkdown('Plan P01 by Opus')
      },
      // 3. Plan Proposal P02 (also simulates an outside-snapshot tool read to test blindnessViolated!)
      {
        match: { model: 'gemini-neon-fake', promptIncludes: 'authoring Plan Proposal' },
        output: buildValidPlanMarkdown('Plan P02 by Gemini'),
        toolCalls: [{ tool: 'Read', input: { file_path: '/etc/hosts' } }]
      },
      // 4. Cross-review of P01 (by fake-gemini)
      {
        match: { model: 'gemini-neon-fake', promptIncludes: 'conducting Cross-Review `P01-R01`' },
        output: {
          summary: 'Solid architecture with one major lock gap.',
          findings: [
            {
              id: 'P01-R01-F01',
              category: 'concurrency',
              severity: 'MAJOR',
              title: 'Use short metadata task.lock',
              evidence: 'Long lock blocks workbench',
              suggestedFix: 'Split task.lock from runtime.json inFlight[]',
              anchor: { kind: 'plan_section', targetId: 'P01', heading: 'Proposed Architecture & Data Flow' }
            }
          ],
          factChecks: [{ claim: 'package.json has test script', verdict: 'verified', evidence: 'Checked package.json' }],
          mustAdoptIdeas: [
            {
              id: 'P01-R01-A01',
              sourceProposalId: 'P01',
              title: 'Pure artifact-hash state evaluator',
              rationale: 'Eliminates fragile stage cursors'
            }
          ],
          designForks: []
        }
      },
      // 5. Cross-review of P02 (by fake-opus)
      {
        match: { model: 'claude-opus-fake', promptIncludes: 'conducting Cross-Review `P02-R01`' },
        output: {
          summary: 'Good isolation model.',
          findings: [],
          factChecks: [],
          mustAdoptIdeas: [],
          designForks: []
        }
      },
      // 6. Master Synthesis v1 — Step A
      {
        match: { promptIncludes: 'synthesizing the authoritative `02-master-plan.md`' },
        output: buildValidPlanMarkdown('Master Plan v1'),
        sessionId: 'synth-v1'
      },
      // 7. Master Synthesis v1 — Step B (Findings Ledger + Decisions)
      {
        match: { promptIncludes: 'produce Step B' },
        output: {
          executiveSummary: 'Unified master plan v1.',
          entries: [
            {
              findingId: 'P01-R01-F01',
              sourceId: 'P01-R01',
              kind: 'finding',
              title: 'Use short metadata task.lock',
              resolution: 'adopted',
              targetHeading: '## 3. Proposed Architecture & Data Flow',
              summaryOfChange: 'Adopted millisecond task.lock paired with runtime.json inFlight[] conflict table.'
            },
            {
              findingId: 'P01-R01-A01',
              sourceId: 'P01-R01',
              kind: 'must_adopt',
              title: 'Pure artifact-hash state evaluator',
              resolution: 'adopted',
              targetHeading: '## 3. Proposed Architecture & Data Flow',
              summaryOfChange: 'Adopted evaluateTaskState pure SHA-256 precondition computation.'
            }
          ],
          decisions: [
            {
              id: 'D1',
              topic: 'State Machine',
              chosenDesign: 'Pure SHA-256 evaluateTaskState',
              rejectedAlternatives: ['Mutable stage cursor'],
              rationale: 'Supports unbounded Workbench actions',
              sourceIds: ['P01-R01-A01']
            }
          ]
        }
      },
      // 8. Pass 1 (`sufficiency`) APPROVES Master Plan v1!
      {
        match: { promptIncludes: '(Pass `sufficiency`)' },
        output: {
          approved: true,
          summary: 'Sufficiency verified on v1.',
          rubricChecks: [{ criterion: 'Completeness', passed: true, notes: 'All contracts present' }],
          spotChecks: [
            {
              findingId: 'P01-R01-F01',
              targetHeading: '## 3. Proposed Architecture & Data Flow',
              verifiedInSubstance: true,
              notes: 'Confirmed in section 3'
            }
          ],
          blockingIssues: [],
          nonBlockingNotes: []
        }
      },
      // 9. Pass 2 (`security`) REJECTS Master Plan v1 with a MAJOR finding!
      {
        match: { promptIncludes: '(Pass `security`)' },
        output: {
          approved: false,
          summary: 'Missing Host header DNS-rebinding check.',
          rubricChecks: [{ criterion: 'Localhost CSRF/DNS', passed: false, notes: 'Add Host check' }],
          spotChecks: [],
          blockingIssues: [
            {
              id: 'M-R02-B01',
              category: 'security',
              severity: 'MAJOR',
              title: 'Validate Host and Origin headers on 127.0.0.1:4317',
              evidence: 'Prevent browser DNS rebinding',
              suggestedFix: 'Add strict Host allowlist middleware',
              anchor: { kind: 'plan_section', targetId: '02-master-plan.md', heading: 'Security & Policy Guardrails' }
            }
          ],
          nonBlockingNotes: []
        }
      },
      // 10. Auto-Revision v2 by synthesizer (`fake-opus`) — Step A
      {
        match: { promptIncludes: "Auto-revision triggered by Master Review Pass 'security'" },
        output: buildValidPlanMarkdown('Master Plan v2 (Hardened Host/Origin Guard)'),
        sessionId: 'synth-v2'
      },
      // 11. Auto-Revision v2 — Step B (includes M-R02-B01 in findings ledger!)
      {
        match: { promptIncludes: 'produce Step B' },
        output: {
          executiveSummary: 'Unified master plan v2 with localhost Host/Origin guard.',
          entries: [
            {
              findingId: 'M-R02-B01',
              sourceId: 'M-R02',
              kind: 'master_blocking',
              title: 'Validate Host and Origin headers on 127.0.0.1:4317',
              resolution: 'adopted',
              targetHeading: '## 5. Security & Policy Guardrails',
              summaryOfChange: 'Added Host allowlist and Origin CSRF verification middleware on every request.'
            }
          ],
          decisions: [
            {
              id: 'D1',
              topic: 'State Machine',
              chosenDesign: 'Pure SHA-256 evaluateTaskState',
              rejectedAlternatives: ['Mutable stage cursor'],
              rationale: 'Supports unbounded Workbench actions',
              sourceIds: ['P01-R01-A01']
            }
          ]
        }
      },
      // 12. Pass 2 (`security`) re-runs on v2 (receiving diffSincePass1!) and APPROVES!
      // Notice Pass 1 (`sufficiency`) MUST NOT re-run — it stays valid via provenance!
      {
        match: { promptIncludes: '(Pass `security`)' },
        output: {
          approved: true,
          summary: 'Security verified on v2.',
          rubricChecks: [{ criterion: 'Localhost CSRF/DNS', passed: true, notes: 'Host & Origin checked' }],
          spotChecks: [],
          blockingIssues: [],
          nonBlockingNotes: []
        }
      },
      // 13. Subtask DAG Split (`03-task-graph.json`) — intentionally places T02 and T03 in wave 1 with overlapping `src/server/**` ownedPaths to test auto-serialization!
      {
        match: { promptIncludes: 'Decompose the APPROVED Master Plan' },
        output: {
          subtasks: [
            {
              id: 'T01',
              slug: 'shared-contracts',
              title: 'Lock shared Zod schemas',
              wave: 0,
              isSharedContractWave0: true,
              dependsOn: [],
              ownedPaths: ['src/schemas/**'],
              verifyCommands: ['pnpm typecheck'],
              specMarkdown: 'Define shared contracts.'
            },
            {
              id: 'T02',
              slug: 'server-core',
              title: 'Build HTTP server',
              wave: 1,
              isSharedContractWave0: false,
              dependsOn: ['T01'],
              ownedPaths: ['src/server/**'],
              verifyCommands: ['pnpm test'],
              specMarkdown: 'Implement Hono server.'
            },
            {
              id: 'T03',
              slug: 'server-security',
              title: 'Add security middleware',
              wave: 1,
              isSharedContractWave0: false,
              dependsOn: ['T01'],
              ownedPaths: ['src/server/security.ts'],
              verifyCommands: ['pnpm test'],
              specMarkdown: 'Implement Host/Origin guard.'
            }
          ],
          sizeJustification: '', manualWork: []
        }
      }
    ])

    const registry = new CliAgentRegistry({ fake })
    const engine = new SmartFlowsEngine({ repoRoot, registry, workRootDir, lockDir })

    // Create task
    await engine.createTask({
      slug: '01-factory',
      briefContent: '# Build SmartFlows\nCreate multi-agent planning engine.\n'
    })

    // First `plan` call pauses at Clarify Gate
    const planPause = await engine.runPlanBatch({ slug: '01-factory' })
    expect(planPause.pausedAtClarify).toBe(true)
    expect(planPause.state.badge).toBe('NEEDS_CLARIFICATION')

    // Answer clarifications & continue plan batch
    await engine.answerClarifications({
      slug: '01-factory',
      answers: { Q1: 'File-backed JSON' }
    })
    const planDone = await engine.runPlanBatch({ slug: '01-factory' })
    expect(planDone.pausedAtClarify).toBe(false)
    expect(planDone.proposalsCreated).toEqual(['P01', 'P02'])
    expect(planDone.reviewsCreated).toEqual(['P01-R01', 'P02-R01'])
    expect(planDone.state.badge).toBe('WORKBENCH_READY')

    // Verify P02's outside read was flagged by cooperative blindness audit
    const statusAfterPlan = await engine.getTaskStatus('01-factory')
    const p02 = statusAfterPlan.manifest.proposals.find((s) => s.id === 'P02')!
    expect(p02.blindnessViolated).toBe(true)
    expect(p02.outsideReads).toContain('/etc/hosts')

    // Synthesize Master Plan + ordered 2-pass verification (with `--approve-if-clean` setting APPROVED_AUTO)
    const masterRes = await engine.runMaster({
      slug: '01-factory',
      approveIfClean: true
    })
    expect(masterRes.status).toBe('verified')
    expect(masterRes.revision).toBe(2)
    expect(masterRes.autoApproved).toBe(true)

    // Verify Pass 1 stayed valid via provenance (only 1 sufficiency review + 2 security reviews = 3 total master reviews, zero backward ping-pong!)
    const afterMaster = await engine.getTaskStatus('01-factory')
    expect(afterMaster.manifest.masterReviews).toHaveLength(3)
    const suffStatus = afterMaster.state.masterPlanState.passStatuses.find(
      (p) => p.passId === 'sufficiency'
    )!
    const secStatus = afterMaster.state.masterPlanState.passStatuses.find(
      (p) => p.passId === 'security'
    )!
    expect(suffStatus.verified).toBe(true)
    expect(suffStatus.verifiedVia).toBe('provenance')
    expect(secStatus.verified).toBe(true)
    expect(secStatus.verifiedVia).toBe('exact_sha')

    // Verify `split` refuses machine `APPROVED_AUTO` without human `APPROVED` (§5.2 seam #4)
    await expect(engine.runSplit({ slug: '01-factory' })).rejects.toThrow(/APPROVED_AUTO/)

    // Simulate a direct human typo/prose tweak in IDE on `02-master-plan.md` (§3.3 item 5)
    const masterPath = path.join(afterMaster.taskDir, '02-master-plan.md')
    fs.appendFileSync(masterPath, '\n> Human review note: confirmed ready for build.\n', 'utf-8')

    const afterHumanEdit = await engine.getTaskStatus('01-factory')
    expect(afterHumanEdit.state.badge).toBe('HUMAN_EDITED_DIFF_READY')
    expect(afterHumanEdit.state.masterPlanState.humanEditedOnDisk).toBe(true)
    expect(afterHumanEdit.state.masterPlanState.diffSinceLastVerified).toContain(
      '+> Human review note'
    )
    expect(afterHumanEdit.state.canApproveDirectly).toBe(true)

    // Approve directly against diff & split into Subtask DAG!
    const approved = await engine.runApprove({
      slug: '01-factory',
      approvedBy: 'human:iserter',
      split: true
    })
    expect(approved.diffApproved).toBe(true)
    expect(approved.passesVerifiedOnSha256).toBe(masterRes.masterSha256)
    expect(approved.state.badge).toBe('SPLIT_COMPLETE')
    expect(approved.splitGraph?.subtasks).toHaveLength(3)

    // Verify overlapping `ownedPaths` (`src/server/**` vs `src/server/security.ts`) were auto-serialized into waves 1 -> 2!
    expect(approved.splitGraph?.autoSerializedOverlaps).toHaveLength(1)
    const t02 = approved.splitGraph!.subtasks.find((t) => t.id === 'T02')!
    const t03 = approved.splitGraph!.subtasks.find((t) => t.id === 'T03')!
    expect(t02.wave).toBe(1)
    expect(t03.wave).toBe(2)
    expect(t03.dependsOn).toContain('T02')

    // Every generated file and JSON key uses the current names. Paths are relative to the
    // task folder, because the top-level `tasks/` folder keeps its name.
    const { taskDir } = afterMaster
    const files = fs
      .readdirSync(taskDir, { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => path.relative(taskDir, path.join(e.parentPath, e.name)).split(path.sep).join('/'))
      .filter((f) => !f.startsWith('.smartflows/logs/'))
    expect(files).toEqual(
      expect.arrayContaining([
        '01-plan-proposal-01.md',
        '01-plan-proposal-01-review-01.md',
        'data/01-plan-proposal-01-review-01.json',
        '02-findings-ledger.md',
        'data/02-findings-ledger.json',
        'data/03-task-graph.json',
        'subtasks/T01-shared-contracts.md',
        'subtasks/T02-server-core.md',
        'subtasks/T03-server-security.md'
      ])
    )
    expect(files.filter((f) => /suggestion|02-ledger|(^|\/)tasks\//.test(f))).toEqual([])

    const OLD_KEY =
      /[sS]uggestion|^(ledger\w*|candidateLedgerPath|tasks|splitTasks|targetTasks|perTask|taskSpecSha256|renderedTaskPaths|taskIds?|\w+TaskIds?)$/
    const oldKeys: string[] = []
    const walk = (value: unknown, at: string): void => {
      if (typeof value !== 'object' || value === null) return
      for (const [key, child] of Object.entries(value)) {
        if (!Array.isArray(value) && OLD_KEY.test(key)) oldKeys.push(`${at}.${key}`)
        walk(child, `${at}.${key}`)
      }
    }
    for (const file of files.filter((f) => f.endsWith('.json'))) {
      walk(JSON.parse(fs.readFileSync(path.join(taskDir, file), 'utf-8')), file)
    }
    expect(oldKeys).toEqual([])
  })

  it('protects concurrent human IDE edits via Compare-and-Swap (.candidate-vN.md + CONFLICT) and enforces Command Conflict Matrix', async () => {
    const engine = new SmartFlowsEngine({ repoRoot, workRootDir, lockDir })
    const { taskDir } = await engine.createTask({
      slug: '02-cas-locks',
      briefContent: '# CAS Test\n'
    })

    // Write initial 02-master-plan.md
    const masterAbs = path.join(taskDir, '02-master-plan.md')
    const v1Text = buildValidPlanMarkdown('Initial Master')
    fs.writeFileSync(masterAbs, v1Text, 'utf-8')
    const expectedSha = sha256File(masterAbs)

    // Simulate human saving an IDE edit while synthesis is running
    const humanText = buildValidPlanMarkdown('Human Edited Master in IDE')
    fs.writeFileSync(masterAbs, humanText, 'utf-8')
    const humanSha = sha256File(masterAbs)

    const casOutcome = await commitMasterPlanWithCas({
      taskDir,
      expectedTargetSha256: expectedSha,
      briefSha256: sha256File(path.join(taskDir, '00-task-brief.md')),
      newMasterMarkdown: buildValidPlanMarkdown('Agent Synthesis Candidate'),
      ledger: { version: 1, updatedAt: new Date().toISOString(), targetMasterSha256: 'x', entries: [] },
      decisions: {
        version: 1,
        updatedAt: new Date().toISOString(),
        targetMasterSha256: 'x',
        executiveSummary: 'Candidate',
        decisions: []
      },
      agentId: 'claude-opus'
    })

    // Must NOT overwrite human's file!
    expect(casOutcome.status).toBe('conflict')
    expect(fs.readFileSync(masterAbs, 'utf-8')).toBe(humanText)
    expect(sha256File(masterAbs)).toBe(humanSha)

    const conflictStatus = await engine.getTaskStatus('02-cas-locks')
    expect(conflictStatus.state.badge).toBe('CONFLICT')

    // Resolve conflict by accepting candidate
    const resolvedState = await engine.resolveConflict({
      slug: '02-cas-locks',
      strategy: 'accept-candidate'
    })
    expect(resolvedState.conflict).toBeNull()
    expect(fs.readFileSync(masterAbs, 'utf-8')).toContain('Agent Synthesis Candidate')

    // Command Conflict Matrix (§6.2): parallel `propose` + `review-proposal` allowed, `master` blocked!
    const proposeLease = await registerInFlightCommand({
      taskDir,
      command: 'propose',
      agents: ['claude-opus']
    })
    const revLease = await registerInFlightCommand({
      taskDir,
      command: 'review-proposal',
      targetId: 'P01',
      agents: ['agy-gemini']
    })

    await expect(
      registerInFlightCommand({ taskDir, command: 'master', agents: ['claude-opus'] })
    ).rejects.toThrow(/Cannot start 'master' while 'propose'/)

    expect(
      evaluateCommandConflict('propose', [
        {
          runId: 'm1',
          command: 'master',
          agents: [],
          inputs: [],
          outputs: [],
          pid: process.pid,
          processStartTime: '',
          startedAt: new Date().toISOString()
        }
      ])
    ).toMatchObject({ decision: 'allow' })

    await proposeLease.complete({ status: 'completed' })
    await revLease.complete({ status: 'completed' })
  })

  it('detects dependency cycles in TaskGraph validation', () => {
    expect(() =>
      validateAndNormalizeTaskGraph([
        {
          id: 'T01',
          slug: 'a',
          title: 'A',
          wave: 1,
          isSharedContractWave0: false,
          dependsOn: ['T02'],
          ownedPaths: ['src/a.ts'],
          verifyCommands: ['pnpm test'],
          specMarkdown: 'A'
        },
        {
          id: 'T02',
          slug: 'b',
          title: 'B',
          wave: 1,
          isSharedContractWave0: false,
          dependsOn: ['T01'],
          ownedPaths: ['src/b.ts'],
          verifyCommands: ['pnpm test'],
          specMarkdown: 'B'
        }
      ])
    ).toThrow(/Cycle detected/)
  })

  it('enforces atomic brief CAS via CasConflictError and supports previewBatchCost skipInitialSynthesis', async () => {
    const engine = new SmartFlowsEngine({
      repoRoot,
      lockDir,
      workRootDir
    })
    const created = await engine.createTask({
      slug: '09-brief-cas',
      briefContent: '# Original Brief\n'
    })
    const baseSha = created.manifest.brief.sha256

    // Stale expectedSha256 throws CasConflictError with currentSha256
    await expect(
      engine.updateBrief('09-brief-cas', '# Bad\n', { expectedSha256: '00000000' })
    ).rejects.toSatisfy((err: unknown) => {
      return err instanceof CasConflictError && err.code === 'CAS_CONFLICT' && err.currentSha256 === baseSha
    })

    // Matching expectedSha256 succeeds
    const updated = await engine.updateBrief('09-brief-cas', '# Updated\n', {
      expectedSha256: baseSha
    })
    expect(updated.briefSha256).not.toBe(baseSha)

    // previewBatchCost skipInitialSynthesis omits the 2 synthesis turns
    const cfg = resolveEffectiveConfig({ version: 1, preset: 'plan-deep' })
    const full = previewBatchCost({ action: 'master', config: cfg })
    const passesOnly = previewBatchCost({
      action: 'master',
      config: cfg,
      skipInitialSynthesis: true
    })
    expect(passesOnly.totalPlannedRuns).toBe(full.totalPlannedRuns - 2)
  })

  it('supports manual task resolution (COMPLETED, CANCELLED) and reopening back to computed artifact state', async () => {
    const engine = new SmartFlowsEngine({
      repoRoot,
      lockDir,
      workRootDir
    })
    const { taskDir } = await engine.createTask({
      slug: '10-manual-resolution',
      briefContent: '# Manual Resolution Test\n'
    })

    // Simulate an incomplete draft master plan on disk (evaluates to MASTER_NEEDS_REVISION)
    fs.writeFileSync(
      path.join(taskDir, '02-master-plan.md'),
      '# Draft Master Without Required Headings\n',
      'utf-8'
    )
    const before = await engine.getTaskStatus('10-manual-resolution')
    expect(before.state.badge).toBe('MASTER_NEEDS_REVISION')

    // Mark completed manually
    const completed = await engine.setTaskResolution({
      slug: '10-manual-resolution',
      status: 'COMPLETED',
      note: 'Implemented directly',
      resolvedBy: 'human:iserter'
    })
    expect(completed.badge).toBe('COMPLETED')
    expect(completed.resolution?.status).toBe('COMPLETED')
    expect(completed.resolution?.note).toBe('Implemented directly')
    expect(completed.nextRunStep.action).toBe('done')

    // Cancel manually
    const cancelled = await engine.setTaskResolution({
      slug: '10-manual-resolution',
      status: 'CANCELLED',
      note: 'No longer needed'
    })
    expect(cancelled.badge).toBe('CANCELLED')
    expect(cancelled.resolution?.status).toBe('CANCELLED')
    expect(cancelled.nextRunStep.action).toBe('done')

    // Reopen -> immediately reverts to computed artifact-hash readiness (MASTER_NEEDS_REVISION)
    const reopened = await engine.setTaskResolution({
      slug: '10-manual-resolution',
      status: 'OPEN'
    })
    expect(reopened.badge).toBe('MASTER_NEEDS_REVISION')
    expect(reopened.resolution).toBeNull()
  })
})

describe('split sizing', () => {
  installLandingFixture()

  const SPLIT = 'Decompose the APPROVED Master Plan'
  const nodes = (count: number, wave = 1): SubtaskNode[] =>
    Array.from({ length: count }, (_, i) => node(`T${String(i + 1).padStart(2, '0')}`, wave))

  async function split(outputs: object[], targetSubtasks?: { min: number; max: number }) {
    const t = await setupEngine({
      host: outputs.map((output, i) => ({ ...(i === 0 ? { match: { promptIncludes: SPLIT } } : {}), output }))
    })
    if (targetSubtasks) {
      put(
        'smartflows.json',
        JSON.stringify({
          version: 1,
          planning: { synthesis: { agent: 'claude-opus', decomposerAgent: 'claude-opus', targetSubtasks } }
        })
      )
    }
    const { taskGraph } = await t.engine.runSplit({ slug: SLUG })
    const saved = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/03-task-graph.json'), 'utf-8'))
    expect(saved).toEqual(taskGraph)
    return { ...t, saved }
  }

  it('saves the target and the trimmed justification when over target', async () => {
    const t = await split(
      [{ subtasks: nodes(3), sizeJustification: '  Independent adapters.\n', manualWork: [] }],
      { min: 1, max: 2 }
    )
    expect(t.saved.sizing).toEqual({ targetSubtasks: { min: 1, max: 2 }, justification: 'Independent adapters.' })
    expect(t.host.calls[0]!.prompt).toContain('Aim for 1–2 subtasks')
    expect(t.events).toContainEqual(expect.objectContaining({ reason: 'Split into 3 subtasks (target 1–2)' }))
  })

  it('accepts an over-target split without a justification in one agent call', async () => {
    const t = await split([{ subtasks: nodes(11), sizeJustification: ' ', manualWork: [] }])
    expect(t.saved.subtasks).toHaveLength(11)
    expect(t.saved.sizing).toEqual({ targetSubtasks: { min: 3, max: 10 } })
    expect(t.host.calls).toHaveLength(1)
  })

  it('recovers an omitted field through the repair attempt', async () => {
    const t = await split([{ subtasks: nodes(1), manualWork: [] }, { subtasks: nodes(1), sizeJustification: '', manualWork: [] }])
    expect(t.saved.subtasks).toHaveLength(1)
    expect(t.host.calls).toHaveLength(2)
  })

  it('saves the list of manual work, and a new split starts a new one', async () => {
    const manualWork = [{ path: '.mcp.json', instructions: 'Add the server.' }]
    const answer = { subtasks: nodes(1), sizeJustification: '' }
    const t = await setupEngine({
      host: [{ output: { ...answer, manualWork } }, { output: { ...answer, manualWork: [] } }]
    })
    expect((await t.engine.runSplit({ slug: SLUG })).taskGraph.manualWork).toEqual(manualWork)
    expect((await t.engine.runSplit({ slug: SLUG })).taskGraph.manualWork).toEqual([])
  })

  it('warns when a subtask owns agent settings', async () => {
    const owner = node('T01', 1, [], { ownedPaths: ['.claude/settings.json', 'src/a.ts'] })
    const t = await split([{ subtasks: [owner], sizeJustification: '', manualWork: [] }])
    expect(t.events).toContainEqual(
      expect.objectContaining({ reason: expect.stringContaining('owned by T01 (.claude/settings.json)') })
    )
  })

  it('passes on remarks from reviews of the approved plan only', async () => {
    const t = await setupEngine({
      host: [{ output: { subtasks: nodes(1), sizeJustification: '', manualWork: [] } }]
    })
    const manifestFile = path.join(t.taskDir, 'data/manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf-8'))
    const approved: string = manifest.approval.approvedSha256
    const finding = (severity: string, title: string) => ({
      id: title,
      category: 'correctness',
      severity,
      title,
      evidence: 'e',
      suggestedFix: 's',
      anchor: { kind: 'plan_section', targetId: 'master', heading: 'Verification Strategy' }
    })
    const review = (id: string, targetSha256: string, tag: string) => {
      const data = {
        version: 1,
        id,
        createdAt: '2026-01-01T00:00:00.000Z',
        rubric: 'r',
        reviewerAgentId: 'a',
        configuredModel: 'm',
        family: 'anthropic',
        briefSha256: 'b',
        targetSha256,
        approved: true,
        summary: 's',
        blockingIssues: [
          finding('MODERATE', `${tag} moderate`),
          finding('MINOR', `${tag} minor`),
          finding('MAJOR', `${tag} major`)
        ],
        nonBlockingNotes: [`${tag} note`]
      }
      const jsonPath = `data/${id}.json`
      fs.writeFileSync(path.join(t.taskDir, jsonPath), JSON.stringify(data))
      manifest.masterReviews = [
        ...(manifest.masterReviews ?? []),
        {
        id,
        rubric: 'r',
        jsonPath,
        markdownPath: `${id}.md`,
        sha256: 'c',
        targetSha256,
        briefSha256: 'b',
        reviewerAgentId: 'a',
        family: 'anthropic',
        approved: true,
        createdAt: data.createdAt
        }
      ]
    }
    review('M-R01', 'f'.repeat(64), 'Outdated')
    review('M-R02', approved, 'Current')
    fs.writeFileSync(manifestFile, JSON.stringify(manifest))

    await t.engine.runSplit({ slug: SLUG })
    const prompt = t.host.calls[0]!.prompt
    for (const text of ['Current moderate', 'Current minor', 'Current note']) expect(prompt).toContain(text)
    expect(prompt).not.toContain('Current major')
    expect(prompt).not.toContain('Outdated')
  })

  it('discards a justification within target', async () => {
    const t = await split([{ subtasks: nodes(10), sizeJustification: 'Not needed.', manualWork: [] }])
    expect(t.saved.sizing).toEqual({ targetSubtasks: { min: 3, max: 10 } })
    expect(t.events).toContainEqual(expect.objectContaining({ reason: 'Split into 10 subtasks' }))
  })

  it('adds no dependencies when the graph starts at Wave 1', async () => {
    const t = await split([{ subtasks: nodes(3), sizeJustification: '', manualWork: [] }])
    expect(t.saved.subtasks.map((n: SubtaskNode) => [n.wave, n.dependsOn])).toEqual([[1, []], [1, []], [1, []]])
  })

  it('accepts a single ordinary subtask in Wave 0', async () => {
    const t = await split([{ subtasks: nodes(1, 0), sizeJustification: '', manualWork: [] }])
    expect(t.saved.subtasks[0]).toMatchObject({ wave: 0, isSharedContractWave0: false, dependsOn: [] })
  })

  it('names spec files by subtask ID, replaces old ones and leaves a nested tasks folder alone', async () => {
    const t = await setupEngine({
      host: [
        { match: { promptIncludes: SPLIT }, output: { subtasks: [node('T02', 2, ['T09']), node('T09', 1)], sizeJustification: '', manualWork: [] } }
      ]
    })
    const old = path.join(t.taskDir, 'tasks/01-old.md')
    const stale = path.join(t.taskDir, 'subtasks/T77-stale.md')
    for (const file of [old, stale]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'old\n')
    }
    const { renderedFiles } = await t.engine.runSplit({ slug: SLUG })
    // The list keeps wave order. The names carry the ID, not the position.
    expect(renderedFiles.map((f) => path.basename(f).slice(0, 4))).toEqual(['T09-', 'T02-'])
    for (const file of renderedFiles) {
      const id = path.basename(file).slice(0, 3)
      expect(file).toMatch(/^subtasks\//)
      expect(fs.readFileSync(path.join(t.taskDir, file), 'utf-8')).toMatch(new RegExp(`^# ${id}: `))
    }
    expect(fs.existsSync(old)).toBe(true)
    expect(fs.existsSync(stale)).toBe(false)
  })

  it.each(['T1', 'task-1', '../T01'])('rejects the subtask ID %s before writing files', async (id) => {
    const output = { subtasks: [node(id, 1)], sizeJustification: '', manualWork: [] }
    const t = await setupEngine({ host: [{ output, repeat: true }] })
    const listing = () => fs.readdirSync(t.taskDir, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).sort()
    const graphFile = path.join(t.taskDir, 'data/03-task-graph.json')
    const before = [listing(), fs.existsSync(graphFile) && fs.readFileSync(graphFile, 'utf-8')]
    await expect(t.engine.runSplit({ slug: SLUG })).rejects.toThrow()
    expect([listing(), fs.existsSync(graphFile) && fs.readFileSync(graphFile, 'utf-8')]).toEqual(before)
  })

  it('loads a graph without a saved target as it is', () => {
    const graph = {
      version: 1,
      generatedAt: '2026-01-01T00:00:00.000Z',
      decomposerAgentId: 'a',
      approvedMasterSha256: 'b',
      autoSerializedOverlaps: [],
      subtasks: nodes(21)
    }
    expect(TaskGraphArtifactSchema.parse(graph)).toEqual(graph)
    expect(TaskGraphArtifactSchema.parse(graph)).not.toHaveProperty('sizing')
  })
})

describe('conflict choices are tied to the seen conflict', () => {
  installLandingFixture()

  async function conflicted(
    opts: Parameters<typeof setupEngine>[0] = {},
    prepare: (masterAbs: string) => void = (abs) => fs.appendFileSync(abs, '\nHuman edit.\n')
  ) {
    const t = await setupEngine({ host: revisionSteps(planMarkdown('Merged.')), ...opts })
    const masterAbs = path.join(t.taskDir, '02-master-plan.md')
    const expected = sha256File(masterAbs)
    prepare(masterAbs)
    const outcome = await commitMasterPlanWithCas({
      taskDir: t.taskDir,
      expectedTargetSha256: expected === 'x' ? null : 'stale',
      briefSha256: sha256File(path.join(t.taskDir, '00-task-brief.md')),
      newMasterMarkdown: planMarkdown('Candidate.'),
      ledger: { version: 1, updatedAt: 'now', targetMasterSha256: 'x', entries: [] },
      decisions: {
        version: 1,
        updatedAt: 'now',
        targetMasterSha256: 'x',
        executiveSummary: 'Candidate',
        decisions: []
      },
      agentId: 'claude-opus'
    })
    expect(outcome.status).toBe('conflict')
    const conflict = () => loadManifest(t.taskDir).conflict
    const resolve = (strategy: 'keep-human' | 'accept-candidate' | 'merge') =>
      t.engine.resolveConflict({ slug: SLUG, strategy })
    return { ...t, masterAbs, conflict, resolve }
  }

  /** Stages the conflict again right after the `nth` read of the manifest from now. */
  function replaceConflictAfterRead(taskDir: string, nth: number): void {
    const manifestPath = path.join(taskDir, 'data', 'manifest.json')
    const read = fs.readFileSync
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((file: any, options: any) => {
      const content = read(file, options)
      if (file === manifestPath && --nth === 0) {
        spy.mockRestore()
        const manifest = loadManifest(taskDir)
        manifest.conflict!.detectedAt = '2000-01-01T00:00:00.000Z'
        saveManifestUnsafe(taskDir, manifest)
      }
      return content
    }) as typeof fs.readFileSync)
  }

  it('keeps the conflict when the merge synthesis fails', async () => {
    const t = await conflicted({ host: [{ error: { code: 'unknown', message: 'agent broke' } }] as never })
    const before = t.conflict()
    await expect(t.resolve('merge')).rejects.toThrow('agent broke')
    expect(t.conflict()).toEqual(before)
    expect(loadLiveRuns(t.taskDir)).toEqual([])
  })

  it('merges and clears the conflict with the commit', async () => {
    const t = await conflicted()
    const state = await t.resolve('merge')
    expect(state.conflict).toBeNull()
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toContain('Merged.')
  })

  it('stages a new candidate when the plan is edited during a merge', async () => {
    const t = await conflicted()
    const first = t.conflict()!
    const run = t.host.run.bind(t.host)
    let edited: string | undefined
    t.host.run = (req) => {
      if (!edited) {
        fs.appendFileSync(t.masterAbs, '\nEdited during the merge.\n')
        edited = fs.readFileSync(t.masterAbs, 'utf-8')
      }
      return run(req)
    }
    const state = await t.resolve('merge')
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toBe(edited)
    expect(state.conflict).not.toBeNull()
    expect(t.conflict()!.humanSha256).not.toBe(first.humanSha256)
  })

  it('does not overwrite an edit made after the conflict was detected', async () => {
    const t = await conflicted()
    fs.appendFileSync(t.masterAbs, '\nLater edit.\n')
    const edited = fs.readFileSync(t.masterAbs, 'utf-8')
    t.events.length = 0

    const refused = t.resolve('accept-candidate')
    await expect(refused).rejects.toBeInstanceOf(CommandConflictError)
    await expect(refused).rejects.toThrow('Nothing was overwritten')
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toBe(edited)
    expect(t.conflict()!.humanSha256).toBe(sha256File(t.masterAbs))
    expect(t.events).toContainEqual(expect.objectContaining({ type: 'task-updated', badge: 'CONFLICT' }))

    expect((await t.resolve('accept-candidate')).conflict).toBeNull()
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toContain('Candidate.')
  })

  // `accept-candidate` reads the manifest once more, to resolve the task's workflow.
  it.each([['keep-human', 1], ['accept-candidate', 2]] as const)(
    'refuses %s for a conflict that was replaced',
    async (strategy, read) => {
      const t = await conflicted()
      const text = fs.readFileSync(t.masterAbs, 'utf-8')
      replaceConflictAfterRead(t.taskDir, read)
      await expect(t.resolve(strategy)).rejects.toBeInstanceOf(CommandConflictError)
      expect(fs.readFileSync(t.masterAbs, 'utf-8')).toBe(text)
      expect(loadManifest(t.taskDir).masterPlan!.lastAuthor).toBe('agent')
      expect(t.conflict()!.detectedAt).toBe('2000-01-01T00:00:00.000Z')
    }
  )

  it('accepts the candidate for a plan that the human deleted', async () => {
    const t = await conflicted({}, (abs) => fs.rmSync(abs))
    expect(t.conflict()!.humanSha256).toBe('(deleted)')
    const before = t.conflict()
    await expect(t.resolve('merge')).rejects.toThrow('ENOENT')
    expect(t.conflict()).toEqual(before)
    expect((await t.resolve('accept-candidate')).conflict).toBeNull()
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toContain('Candidate.')
  })

  it('does not overwrite a deleted plan that was created again', async () => {
    const t = await conflicted({}, (abs) => fs.rmSync(abs))
    fs.writeFileSync(t.masterAbs, '# Written again\n')
    await expect(t.resolve('accept-candidate')).rejects.toBeInstanceOf(CommandConflictError)
    expect(fs.readFileSync(t.masterAbs, 'utf-8')).toBe('# Written again\n')
    expect(t.conflict()).toBeDefined()
  })
})
