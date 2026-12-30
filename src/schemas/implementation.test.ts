import { describe, expect, it } from 'vitest'
import { FindingsLedgerArtifactSchema, TaskManifestSchema, type SubtaskNode } from './artifacts'
import {
  AmendSplitPayloadSchema,
  BuilderReportSchema,
  IMPLEMENTATION_RECORD_SCHEMAS,
  ImplementationIndexSchema,
  PauseReasonSchema,
  buildSubtaskSpecHashInput,
  type ImplementationRecordKind
} from './implementation'

const git = 'a'.repeat(40)
const sha = 'b'.repeat(64)
const base = { version: 1 as const, createdAt: '2026-12-22T10:00:00.000Z' }
const tree = { treeSha: git, codeTreeSha: git }
const audit = {
  ok: true,
  forbidden: [],
  protected: [],
  unacknowledgedProtected: [],
  owned: ['src/a.ts'],
  hot: [],
  outOfScope: [],
  reason: null,
  repairMessage: null
}

const samples: Record<ImplementationRecordKind, Record<string, unknown>> = {
  run: {
    ...base,
    id: 'run-01',
    mode: 'local',
    baseSha: git,
    startTipSha: git,
    branch: 'smartflows/x',
    backend: 'fake',
    imageDigest: null,
    graphSha256: sha,
    masterSha256: sha,
    configHash: sha,
    selection: { wave: 0 }
  },
  'run-end': {
    ...base,
    id: 'run-01-end',
    runId: 'run-01',
    outcome: 'paused',
    reasons: [{ reason: 'checks-failed', scopeId: 'T01', message: 'red', evidencePaths: ['T01/check-01.json'] }],
    tipSha: git
  },
  build: {
    ...base,
    id: 'build-01',
    scopeId: 'T01',
    runId: 'run-01',
    cause: 'initial',
    status: 'completed',
    requestedAgentId: 'claude-opus',
    agentId: 'codex',
    family: 'openai',
    configuredModel: 'm',
    baseCommitSha: git,
    baseTreeSha: git,
    startTreeSha: git,
    ...tree,
    checkpointRef: 'refs/smartflows/x/T01/build-01',
    subtaskSpecSha256: sha,
    audit,
    report: { summary: 'did it', testsAdded: [], findingsLedgerEntries: [] }
  },
  check: {
    ...base,
    id: 'check-01',
    scopeId: 'T01',
    kind: 'subtask',
    buildId: 'build-01',
    ...tree,
    graphSha256: sha,
    configHash: sha,
    imageDigest: null,
    audit,
    results: [{ command: 'pnpm test', status: 'timed-out', exitCode: null, durationMs: 1, outputTail: '' }],
    passed: false,
    failureFingerprint: 'fp'
  },
  review: {
    ...base,
    id: 'review-01',
    scopeId: 'T01',
    kind: 'code',
    runId: 'run-01',
    buildId: 'build-01',
    passId: 'code-review',
    rubric: 'builtin:code-review',
    reviewerAgentId: 'agy-gemini',
    family: 'google',
    configuredModel: 'm',
    authorAgentIds: ['codex'],
    sameFamilyWarning: false,
    ...tree,
    reviewerVerdict: true,
    approved: false,
    summary: 's',
    findings: [
      {
        id: 'F1',
        category: 'bug',
        severity: 'MAJOR',
        title: 't',
        evidence: 'e',
        suggestedFix: 'f',
        anchor: { kind: 'code_location', file: 'src/a.ts', startLine: 3 }
      }
    ],
    unresolvedAnchorFindingIds: [],
    nonBlockingNotes: []
  },
  'findings-ledger': {
    ...base,
    id: 'findings-ledger-01',
    scopeId: 'T01',
    buildId: 'build-02',
    ...tree,
    entries: [
      { findingId: 'F1', sourceId: 'review-01', kind: 'code_finding', title: 't', resolution: 'fixed', citedFile: 'src/a.ts' }
    ]
  },
  landing: {
    ...base,
    id: 'landing-01',
    scopeId: 'T01',
    kind: 'subtask',
    runId: 'run-01',
    buildId: 'build-02',
    parentSha: git,
    commitSha: git,
    ...tree,
    patchId: git,
    subtaskSpecSha256: sha,
    rebased: false,
    reviewCarriedOver: false,
    hotFiles: [],
    recovered: false
  },
  gate: {
    ...base,
    id: 'gate-01',
    scopeId: 'W0',
    wave: 0,
    runId: 'run-01',
    tipSha: git,
    ...tree,
    graphSha256: sha,
    configHash: sha,
    subtaskIds: ['T01'],
    checkId: 'check-01',
    reviewIds: ['review-01'],
    approvedPassIds: ['integration-review'],
    final: true,
    passed: true
  },
  escalation: {
    ...base,
    id: 'E01',
    scopeId: 'T01',
    findingIds: ['F1'],
    evidence: 'e',
    affectedHeadings: [{ heading: '## A', resolved: true }],
    proposedPlanDelta: 'd',
    masterSha256: sha,
    source: { kind: 'build', recordPath: 'T01/build-01.json' }
  },
  decision: {
    ...base,
    id: 'D01',
    by: 'human',
    kind: 'dismiss-escalation',
    escalationId: 'E01',
    rationale: 'This is long enough to count.',
    reopenedFindingIds: ['F1']
  }
}

const kinds = Object.keys(samples) as ImplementationRecordKind[]

describe('implementation records', () => {
  it.each(kinds)('round-trips a %s record', (kind) => {
    const json = JSON.parse(JSON.stringify(samples[kind]))
    expect(IMPLEMENTATION_RECORD_SCHEMAS[kind].parse(json)).toEqual(samples[kind])
  })

  it('round-trips the optional fields of newer records', () => {
    const result = { command: 'pnpm test', status: 'passed' as const, exitCode: 0, durationMs: 1, outputTail: '' }
    const newer = {
      run: { ...samples.run, selection: { builder: 'codex', cleanup: true } },
      build: { ...samples.build, cleanupFindingIds: ['F1'] },
      check: {
        ...samples.check,
        results: [{ ...result, failureFingerprint: 'fp' }],
        passed: true,
        failureFingerprint: null,
        final: true,
        reused: [{ scopeId: 'T01', checkId: 'check-02', commands: ['pnpm test'] }],
        flaky: [
          {
            command: 'pnpm test',
            files: ['src/a.test.ts'],
            firstResult: { ...result, status: 'failed' as const, exitCode: 1 }
          }
        ]
      },
      landing: { ...samples.landing, patchId: null, noOp: true }
    }
    for (const [kind, record] of Object.entries(newer)) {
      const schema = IMPLEMENTATION_RECORD_SCHEMAS[kind as ImplementationRecordKind]
      expect(schema.parse(record), kind).toEqual(record)
    }
  })

  it('still allows no failed command in a passed check record', () => {
    const failed = { ...samples.check, passed: true }
    expect(IMPLEMENTATION_RECORD_SCHEMAS.check.safeParse(failed).success).toBe(false)
  })

  it.each(kinds)('rejects malformed SHAs in a %s record', (kind) => {
    for (const [key, value] of Object.entries(samples[kind])) {
      if (value !== git && value !== sha) continue
      for (const bad of ['HEAD', 'A'.repeat(40), 'a'.repeat(39), '']) {
        expect(
          IMPLEMENTATION_RECORD_SCHEMAS[kind].safeParse({ ...samples[kind], [key]: bad }).success,
          `${kind}.${key}=${bad}`
        ).toBe(false)
      }
    }
  })

  it('knows exactly seventeen pause reasons and rejects others', () => {
    expect(PauseReasonSchema.options).toHaveLength(17)
    expect(PauseReasonSchema.safeParse('tired').success).toBe(false)
  })

  it('rejects contradictory records', () => {
    const bad = (kind: ImplementationRecordKind, patch: object) =>
      IMPLEMENTATION_RECORD_SCHEMAS[kind].safeParse({ ...samples[kind], ...patch }).success
    expect(bad('run-end', { reasons: [] })).toBe(false)
    expect(bad('check', { passed: true })).toBe(false)
    expect(bad('review', { reviewerVerdict: false, approved: true })).toBe(false)
    expect(bad('landing', { subtaskSpecSha256: null })).toBe(false)
    expect(bad('landing', { subtaskSpecSha256: null, kind: 'integration-fix' })).toBe(true)
    expect(bad('decision', { rationale: `short${' '.repeat(30)}` })).toBe(false)
    expect(bad('build', { scopeId: '../escape' })).toBe(false)
    expect(bad('build', { unsandboxed: false })).toBe(false)
    expect(bad('build', { unsandboxed: true })).toBe(true)
  })

  it('requires code_location anchors on code findings', () => {
    const review = structuredClone(samples.review) as any
    review.findings[0].anchor = { kind: 'plan_section', targetId: '02-master-plan.md' }
    expect(IMPLEMENTATION_RECORD_SCHEMAS.review.safeParse(review).success).toBe(false)
  })

  it('parses the index, report and amend payload', () => {
    expect(
      ImplementationIndexSchema.parse({
        version: 1,
        records: [{ kind: 'build', id: 'build-01', scopeId: 'T01', path: 'T01/build-01.json', sha256: sha }]
      }).records
    ).toHaveLength(1)
    expect(BuilderReportSchema.parse({ summary: 'x' })).toEqual({
      summary: 'x',
      testsAdded: [],
      findingsLedgerEntries: []
    })
    expect(AmendSplitPayloadSchema.parse({})).toEqual({
      changed: [],
      added: [],
      removedIds: [],
      unchangedIds: [],
      manualWork: []
    })
  })

  it('hashes the work of a subtask but not its scheduling', () => {
    const node: SubtaskNode = {
      id: 'T01',
      slug: 'a',
      title: 'A',
      wave: 0,
      isSharedContractWave0: false,
      dependsOn: [],
      ownedPaths: ['src/a.ts'],
      verifyCommands: ['true'],
      specMarkdown: 'spec'
    }
    const input = buildSubtaskSpecHashInput(node)
    expect(buildSubtaskSpecHashInput({ ...node, wave: 3, dependsOn: ['T09'] } as SubtaskNode)).toBe(input)
    for (const patch of [
      { id: 'T02' },
      { slug: 'b' },
      { title: 'B' },
      { specMarkdown: 'x' },
      { ownedPaths: ['src/b.ts'] },
      { verifyCommands: ['false'] }
    ]) {
      expect(buildSubtaskSpecHashInput({ ...node, ...patch })).not.toBe(input)
    }
  })

  it('still parses a pre-implementation manifest and findings ledger', () => {
    const manifest = TaskManifestSchema.parse({
      version: 1,
      slug: 'old',
      createdAt: 'x',
      updatedAt: 'x',
      preset: 'plan-standard',
      brief: { path: '00-task-brief.md', sha256: 'abc' }
    })
    expect('implementation' in manifest).toBe(false)
    expect(
      FindingsLedgerArtifactSchema.parse({
        version: 1,
        updatedAt: 'x',
        targetMasterSha256: 'abc',
        entries: [
          { findingId: 'P01-R01-F01', sourceId: 'P01-R01', kind: 'finding', title: 't', resolution: 'adopted' }
        ]
      }).entries
    ).toHaveLength(1)
  })
})
