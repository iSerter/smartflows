import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MasterReviewArtifactSchema,
  TaskManifestSchema,
  type FindingsLedgerArtifact,
  type MasterReviewArtifact,
  type TaskManifest
} from '../schemas/artifacts'
import type { ReviewPassConfig } from '../schemas/config'
import { resolveEffectiveConfig } from '../schemas/presets'
import { REQUIRED_PLAN_HEADINGS } from './headings'
import { evaluatePassProvenance, evaluateTaskState } from './state'
import { sha256Text, writeJsonAtomic } from './utils'

function validPlan(title: string): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, i) => [`## ${i + 1}. ${h}`, '', `Body for ${h}.`, ''])
  ].join('\n')
}

function makePass(id: string, rubric: string): ReviewPassConfig {
  return {
    id,
    rubric,
    reviewers: 'different-family',
    count: 1,
    defaultReviseRounds: 1
  }
}

function makeReview(params: {
  id: string
  passId: string
  rubric: string
  targetSha256: string
  approved: boolean
  blockingIds?: string[]
}): MasterReviewArtifact {
  return MasterReviewArtifactSchema.parse({
    id: params.id,
    createdAt: '2026-12-28T00:00:00.000Z',
    passId: params.passId,
    rubric: params.rubric,
    reviewerAgentId: 'agy-gemini',
    configuredModel: 'gemini-4-neon-medium',
    family: 'google',
    briefSha256: 'brief-sha',
    targetSha256: params.targetSha256,
    approved: params.approved,
    summary: params.approved ? 'Approved' : 'Needs revision',
    blockingIssues: (params.blockingIds ?? []).map((id) => ({
      id,
      category: 'security',
      severity: 'BLOCKER' as const,
      title: `Finding ${id}`,
      evidence: 'evidence',
      suggestedFix: 'fix',
      anchor: {
        kind: 'plan_section' as const,
        targetId: '02-master-plan.md',
        heading: 'Security & Policy Guardrails'
      }
    }))
  })
}

function makeManifestWithHistory(
  shas: Array<{
    sha: string
    revisionCause?: { passId: string; reviewId: string }
  }>
): TaskManifest {
  const latest = shas[shas.length - 1]!
  return TaskManifestSchema.parse({
    slug: 'rubric-test',
    createdAt: '2026-12-28T00:00:00.000Z',
    updatedAt: '2026-12-28T00:00:00.000Z',
    preset: 'plan-standard',
    brief: { path: '00-task-brief.md', sha256: 'brief-sha' },
    masterPlan: {
      path: '02-master-plan.md',
      sha256: latest.sha,
      briefSha256: 'brief-sha',
      revision: shas.length,
      updatedAt: '2026-12-28T00:00:00.000Z',
      lastAuthor: 'agent',
      agentId: 'claude-opus',
      ...(latest.revisionCause ? { revisionCause: latest.revisionCause } : {}),
      findingsLedgerPath: 'data/02-findings-ledger.json',
      decisionsPath: 'data/02-decisions.json',
      history: shas.map((entry, idx) => ({
        revision: idx + 1,
        sha256: entry.sha,
        briefSha256: 'brief-sha',
        historyPath: `data/02-master-plan-history/v0${idx + 1}.md`,
        createdAt: '2026-12-28T00:00:00.000Z',
        author: 'agent' as const,
        agentId: 'claude-opus',
        ...(entry.revisionCause ? { revisionCause: entry.revisionCause } : {}),
        inputNoteIds: []
      }))
    }
  })
}

describe('evaluatePassProvenance rubric identity', () => {
  it('requires both passId and rubric to match for exact SHA and for latest review reporting', () => {
    const manifest = makeManifestWithHistory([{ sha: 'sha-v1' }])
    const review = makeReview({
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: 'sha-v1',
      approved: true
    })

    // Matching passId + matching rubric -> exact_sha verified
    const matched = evaluatePassProvenance({
      passes: [makePass('sufficiency', 'builtin:plan-sufficiency')],
      manifest,
      masterReviews: [review],
      ledger: null,
      targetAgentSha256: 'sha-v1'
    })
    expect(matched).toEqual([
      {
        passId: 'sufficiency',
        rubric: 'builtin:plan-sufficiency',
        verified: true,
        verifiedVia: 'exact_sha',
        verifiedOnSha256: 'sha-v1',
        latestReviewId: 'M-R01',
        approved: true
      }
    ])

    // Same passId with a different rubric -> unverified, and latestReviewId is NOT reported from the mismatched review
    const mismatched = evaluatePassProvenance({
      passes: [makePass('sufficiency', 'builtin:security')],
      manifest,
      masterReviews: [review],
      ledger: null,
      targetAgentSha256: 'sha-v1'
    })
    expect(mismatched).toEqual([
      {
        passId: 'sufficiency',
        rubric: 'builtin:security',
        verified: false,
        verifiedVia: 'unverified'
      }
    ])
  })

  it('requires rubric match for provenance verification of an earlier pass', () => {
    const manifest = makeManifestWithHistory([
      { sha: 'sha-v1' },
      { sha: 'sha-v2', revisionCause: { passId: 'security', reviewId: 'M-R02' } }
    ])
    const r1 = makeReview({
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: 'sha-v1',
      approved: true
    })
    const r2Fail = makeReview({
      id: 'M-R02',
      passId: 'security',
      rubric: 'builtin:security',
      targetSha256: 'sha-v1',
      approved: false,
      blockingIds: ['F1']
    })
    const r3Pass = makeReview({
      id: 'M-R03',
      passId: 'security',
      rubric: 'builtin:security',
      targetSha256: 'sha-v2',
      approved: true
    })
    const ledger: FindingsLedgerArtifact = {
      version: 1,
      updatedAt: '2026-12-28T00:00:00.000Z',
      targetMasterSha256: 'sha-v2',
      entries: [
        {
          findingId: 'F1',
          sourceId: 'M-R02',
          kind: 'master_blocking',
          title: 'Finding F1',
          resolution: 'adopted',
          targetHeading: 'Security & Policy Guardrails',
          summaryOfChange: 'Fixed'
        }
      ]
    }

    // Matching rubrics: pass 1 is verified via provenance, pass 2 via exact_sha
    const ok = evaluatePassProvenance({
      passes: [
        makePass('sufficiency', 'builtin:plan-sufficiency'),
        makePass('security', 'builtin:security')
      ],
      manifest,
      masterReviews: [r1, r2Fail, r3Pass],
      ledger,
      targetAgentSha256: 'sha-v2'
    })
    expect(ok[0]).toMatchObject({ passId: 'sufficiency', verified: true, verifiedVia: 'provenance' })
    expect(ok[1]).toMatchObject({ passId: 'security', verified: true, verifiedVia: 'exact_sha' })

    // Pass 1 has same passId but a different rubric -> NOT provenance verified
    const diffEarlierRubric = evaluatePassProvenance({
      passes: [
        makePass('sufficiency', 'custom/other.md'),
        makePass('security', 'builtin:security')
      ],
      manifest,
      masterReviews: [r1, r2Fail, r3Pass],
      ledger,
      targetAgentSha256: 'sha-v2'
    })
    expect(diffEarlierRubric[0]).toEqual({
      passId: 'sufficiency',
      rubric: 'custom/other.md',
      verified: false,
      verifiedVia: 'unverified'
    })
    expect(diffEarlierRubric[1]).toMatchObject({ passId: 'security', verified: true })
  })

  it('requires the causing later pass to match by rubric too', () => {
    const manifest = makeManifestWithHistory([
      { sha: 'sha-v1' },
      { sha: 'sha-v2', revisionCause: { passId: 'security', reviewId: 'M-R02' } }
    ])
    const r1 = makeReview({
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: 'sha-v1',
      approved: true
    })
    const r2Fail = makeReview({
      id: 'M-R02',
      passId: 'security',
      rubric: 'builtin:security',
      targetSha256: 'sha-v1',
      approved: false,
      blockingIds: ['F1']
    })
    const ledger: FindingsLedgerArtifact = {
      version: 1,
      updatedAt: '2026-12-28T00:00:00.000Z',
      targetMasterSha256: 'sha-v2',
      entries: [
        {
          findingId: 'F1',
          sourceId: 'M-R02',
          kind: 'master_blocking',
          title: 'Finding F1',
          resolution: 'adopted',
          targetHeading: 'Security & Policy Guardrails',
          summaryOfChange: 'Fixed'
        }
      ]
    }

    // Later pass `security` now uses a different rubric -> M-R02 no longer matches the causing pass
    const statuses = evaluatePassProvenance({
      passes: [
        makePass('sufficiency', 'builtin:plan-sufficiency'),
        makePass('security', 'custom/new-security.md')
      ],
      manifest,
      masterReviews: [r1, r2Fail],
      ledger,
      targetAgentSha256: 'sha-v2'
    })
    expect(statuses[0]).toMatchObject({
      passId: 'sufficiency',
      verified: false,
      verifiedVia: 'unverified',
      latestReviewId: 'M-R01',
      approved: true
    })
    expect(statuses[1]).toEqual({
      passId: 'security',
      rubric: 'custom/new-security.md',
      verified: false,
      verifiedVia: 'unverified'
    })
  })

  describe('findLastFullyVerifiedSha via evaluateTaskState', () => {
    let taskDir: string

    beforeEach(() => {
      taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-rubric-state-'))
    })

    afterEach(() => {
      fs.rmSync(taskDir, { recursive: true, force: true })
    })

    it('drops lastVerifiedSha256 when a pass rubric changes', () => {
      const briefText = '# Brief\n'
      const planText = validPlan('Master Plan')
      const briefSha = sha256Text(briefText)
      const planSha = sha256Text(planText)

      fs.mkdirSync(path.join(taskDir, 'data', '02-master-plan-history'), { recursive: true })
      fs.writeFileSync(path.join(taskDir, '00-task-brief.md'), briefText)
      fs.writeFileSync(path.join(taskDir, '02-master-plan.md'), planText)
      fs.writeFileSync(path.join(taskDir, 'data', '02-master-plan-history', 'v01.md'), planText)
      writeJsonAtomic(path.join(taskDir, 'data', '02-findings-ledger.json'), {
        version: 1,
        updatedAt: '2026-12-28T00:00:00.000Z',
        targetMasterSha256: planSha,
        entries: []
      })

      const rev = makeReview({
        id: 'M-R01',
        passId: 'sufficiency',
        rubric: 'builtin:plan-sufficiency',
        targetSha256: planSha,
        approved: true
      })
      const revPath = 'data/02-master-plan-review-01.json'
      writeJsonAtomic(path.join(taskDir, revPath), rev)

      const manifest = TaskManifestSchema.parse({
        slug: 'rubric-last-sha',
        createdAt: '2026-12-28T00:00:00.000Z',
        updatedAt: '2026-12-28T00:00:00.000Z',
        preset: 'plan-standard',
        brief: { path: '00-task-brief.md', sha256: briefSha },
        masterPlan: {
          path: '02-master-plan.md',
          sha256: planSha,
          briefSha256: briefSha,
          revision: 1,
          updatedAt: '2026-12-28T00:00:00.000Z',
          lastAuthor: 'agent',
          agentId: 'claude-opus',
          findingsLedgerPath: 'data/02-findings-ledger.json',
          decisionsPath: 'data/02-decisions.json',
          history: [
            {
              revision: 1,
              sha256: planSha,
              briefSha256: briefSha,
              historyPath: 'data/02-master-plan-history/v01.md',
              createdAt: '2026-12-28T00:00:00.000Z',
              author: 'agent',
              agentId: 'claude-opus',
              inputNoteIds: []
            }
          ]
        },
        masterReviews: [
          {
            id: 'M-R01',
            passId: 'sufficiency',
            rubric: 'builtin:plan-sufficiency',
            jsonPath: revPath,
            markdownPath: '02-master-plan-review-01.md',
            sha256: sha256Text(JSON.stringify(rev)),
            targetSha256: planSha,
            briefSha256: briefSha,
            reviewerAgentId: 'agy-gemini',
            family: 'google',
            approved: true,
            createdAt: '2026-12-28T00:00:00.000Z'
          }
        ]
      })

      const matchingConfig = resolveEffectiveConfig({ version: 1, preset: 'plan-standard' })
      const matchingState = evaluateTaskState({ taskDir, manifest, config: matchingConfig })
      expect(matchingState.masterPlanState.lastVerifiedSha256).toBe(planSha)
      expect(matchingState.badge).toBe('MASTER_VERIFIED')

      const changedRubricConfig = resolveEffectiveConfig({
        version: 1,
        preset: 'plan-standard',
        planning: {
          masterReviewPasses: [makePass('sufficiency', 'builtin:security')]
        }
      })
      const changedState = evaluateTaskState({ taskDir, manifest, config: changedRubricConfig })
      expect(changedState.masterPlanState.lastVerifiedSha256).toBeNull()
      expect(changedState.badge).toBe('MASTER_NEEDS_REVISION')
    })
  })
})
