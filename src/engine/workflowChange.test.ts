import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CommandConflictError,
  ImplementRefusedError,
  MasterReviewArtifactSchema,
  REQUIRED_PLAN_HEADINGS,
  SmartFlowsEngine,
  UnknownWorkflowError,
  WorkflowChangeRefusedError,
  WorkflowUnavailableError,
  computeRepoId,
  indexPath,
  loadManifest,
  registerInFlightCommand,
  requireApprovedGraph,
  saveManifestUnsafe,
  saveProjectConfig,
  sha256Text,
  writeImplementationRecord,
  writeJsonAtomic,
  type MasterReviewArtifact,
  type SmartFlowsLiveEvent
} from '../index'

function buildValidPlanMarkdown(title: string, extra = ''): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, idx) => [
      `## ${idx + 1}. ${h}`,
      '',
      `Content for ${h} in ${title}.${extra ? ` ${extra}` : ''}`,
      ''
    ])
  ].join('\n')
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@smartflows.local'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'SmartFlows Test'], { cwd: dir, stdio: 'ignore' })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'wf-change-demo' }))
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' })
}

function writeMasterReview(params: {
  taskDir: string
  id: string
  passId: string
  rubric: string
  targetSha256: string
  briefSha256: string
  approved: boolean
  blockingIds?: string[]
}): MasterReviewArtifact {
  const rev = MasterReviewArtifactSchema.parse({
    id: params.id,
    createdAt: '2026-12-28T00:00:00.000Z',
    passId: params.passId,
    rubric: params.rubric,
    reviewerAgentId: 'agy-gemini',
    configuredModel: 'gemini-4-neon-medium',
    family: 'google',
    briefSha256: params.briefSha256,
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
  const num = params.id.replace(/^M-R/, '')
  const jsonPath = `data/02-master-plan-review-${num}.json`
  writeJsonAtomic(path.join(params.taskDir, jsonPath), rev)
  const manifest = loadManifest(params.taskDir)
  manifest.masterReviews.push({
    id: rev.id,
    passId: rev.passId,
    rubric: rev.rubric,
    jsonPath,
    markdownPath: `02-master-plan-review-${num}.md`,
    sha256: sha256Text(JSON.stringify(rev)),
    targetSha256: rev.targetSha256,
    briefSha256: rev.briefSha256,
    reviewerAgentId: rev.reviewerAgentId,
    family: rev.family,
    approved: rev.approved,
    createdAt: rev.createdAt
  })
  saveManifestUnsafe(params.taskDir, manifest)
  return rev
}

function seedMasterPlan(params: {
  taskDir: string
  planText: string
  author?: 'agent' | 'human'
  revision?: number
  revisionCause?: { passId: string; reviewId: string }
  ledgerEntries?: Array<{
    findingId: string
    sourceId: string
    kind: 'master_blocking'
    title: string
    resolution: 'adopted'
    targetHeading: string
    summaryOfChange: string
  }>
}): string {
  const manifest = loadManifest(params.taskDir)
  const sha = sha256Text(params.planText)
  const rev = params.revision ?? (manifest.masterPlan?.revision ?? 0) + 1
  const author = params.author ?? 'agent'
  const histRel = `data/02-master-plan-history/v0${rev}.md`
  fs.mkdirSync(path.join(params.taskDir, 'data', '02-master-plan-history'), { recursive: true })
  fs.writeFileSync(path.join(params.taskDir, '02-master-plan.md'), params.planText)
  fs.writeFileSync(path.join(params.taskDir, histRel), params.planText)

  writeJsonAtomic(path.join(params.taskDir, 'data', '02-findings-ledger.json'), {
    version: 1,
    updatedAt: '2026-12-28T00:00:00.000Z',
    targetMasterSha256: sha,
    entries: params.ledgerEntries ?? []
  })
  writeJsonAtomic(path.join(params.taskDir, 'data', '02-decisions.json'), {
    version: 1,
    updatedAt: '2026-12-28T00:00:00.000Z',
    targetMasterSha256: sha,
    executiveSummary: 'Summary',
    decisions: []
  })

  const priorHistory = manifest.masterPlan?.history ?? []
  manifest.masterPlan = {
    path: '02-master-plan.md',
    sha256: sha,
    briefSha256: manifest.brief.sha256,
    revision: rev,
    updatedAt: '2026-12-28T00:00:00.000Z',
    lastAuthor: author,
    ...(author === 'agent' ? { agentId: 'claude-opus' } : {}),
    ...(params.revisionCause ? { revisionCause: params.revisionCause } : {}),
    findingsLedgerPath: 'data/02-findings-ledger.json',
    decisionsPath: 'data/02-decisions.json',
    history: [
      ...priorHistory,
      {
        revision: rev,
        sha256: sha,
        briefSha256: manifest.brief.sha256,
        historyPath: histRel,
        createdAt: '2026-12-28T00:00:00.000Z',
        author,
        ...(author === 'agent' ? { agentId: 'claude-opus' } : {}),
        ...(params.revisionCause ? { revisionCause: params.revisionCause } : {}),
        inputNoteIds: []
      }
    ]
  }
  saveManifestUnsafe(params.taskDir, manifest)
  return sha
}

function seedTaskGraph(taskDir: string, approvedMasterSha256: string): void {
  const graph = {
    version: 1,
    generatedAt: '2026-12-28T00:00:00.000Z',
    decomposerAgentId: 'claude-opus',
    approvedMasterSha256,
    autoSerializedOverlaps: [],
    subtasks: [
      {
        id: 'T01',
        slug: 't01-work',
        title: 'Do work',
        wave: 0,
        isSharedContractWave0: false,
        dependsOn: [],
        ownedPaths: ['src/index.ts'],
        verifyCommands: ['pnpm test'],
        specMarkdown: '# T01\nWork.'
      }
    ]
  }
  const rel = 'data/03-task-graph.json'
  writeJsonAtomic(path.join(taskDir, rel), graph)
  const manifest = loadManifest(taskDir)
  manifest.taskGraph = {
    path: rel,
    sha256: sha256Text(fs.readFileSync(path.join(taskDir, rel), 'utf-8')),
    approvedMasterSha256,
    renderedSubtaskPaths: []
  }
  saveManifestUnsafe(taskDir, manifest)
}

function setApproval(
  taskDir: string,
  approvedSha256: string,
  status: 'APPROVED' | 'APPROVED_AUTO' = 'APPROVED'
): void {
  const manifest = loadManifest(taskDir)
  manifest.approval = {
    status,
    approvedBy: status === 'APPROVED' ? 'human:tester' : 'auto',
    approvedAt: '2026-12-28T00:00:00.000Z',
    approvedSha256
  }
  saveManifestUnsafe(taskDir, manifest)
}

describe('Workflow change preview and apply', () => {
  let tmpRoot: string
  let repoDir: string
  let homeDir: string
  let prevHome: string | undefined
  let events: SmartFlowsLiveEvent[]

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-wfchange-'))
    repoDir = path.join(tmpRoot, 'repo')
    homeDir = path.join(tmpRoot, 'home')
    fs.mkdirSync(repoDir, { recursive: true })
    fs.mkdirSync(homeDir, { recursive: true })
    initGitRepo(repoDir)
    prevHome = process.env.SMARTFLOWS_HOME
    process.env.SMARTFLOWS_HOME = homeDir
    events = []
  })

  afterEach(() => {
    if (prevHome === undefined) delete process.env.SMARTFLOWS_HOME
    else process.env.SMARTFLOWS_HOME = prevHome
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  function makeEngine() {
    return new SmartFlowsEngine({
      repoRoot: repoDir,
      homeDir,
      onEvent: (ev) => events.push(ev)
    })
  }

  it('keeps approval on a human-edited plan approved with open passes when the passes stay the same', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'same-passes': {
          extends: 'quick-build',
          implementation: { enabled: true }
        }
      }
    })
    const engine = makeEngine()
    const { taskDir } = await engine.createTask({ slug: 'human-kept', briefContent: '# Brief\n' })
    seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Agent v1'), author: 'agent' })
    // Human edits plan on disk without verifying sufficiency pass
    const humanPlan = buildValidPlanMarkdown('Human Edited v2')
    fs.writeFileSync(path.join(taskDir, '02-master-plan.md'), humanPlan)
    const humanSha = sha256Text(humanPlan)
    setApproval(taskDir, humanSha, 'APPROVED')

    // Both plan-standard and same-passes have the single pass (sufficiency, builtin:plan-sufficiency)
    const preview = await engine.previewTaskWorkflow('human-kept', 'same-passes')
    expect(preview.passesBecomingOpen).toEqual([])
    expect(preview.passesStayingVerified).toEqual([])
    expect(preview.passesDisappearing).toEqual([])
    expect(preview.approvalWithdrawn).toBe(false)
    expect(preview.to.badge).toBe('APPROVED')

    const nextState = await engine.setTaskWorkflow({
      slug: 'human-kept',
      workflow: 'same-passes',
      token: preview.token
    })
    expect(nextState.badge).toBe('APPROVED')
    const manifest = loadManifest(taskDir)
    expect(manifest.workflow).toBe('same-passes')
    expect(manifest.preset).toBe('quick-build')
    expect(manifest.approval?.approvedSha256).toBe(humanSha)
    expect(events.some((e) => e.type === 'task-updated' && e.taskSlug === 'human-kept')).toBe(true)
  })

  it('withdraws approval -> MASTER_NEEDS_REVISION for agent-written plan, HUMAN_EDITED_DIFF_READY for human-edited plan, and requireApprovedGraph sees it', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      implementation: {
        enabled: true,
        integration: { hotFiles: ['package.json'] }
      },
      workflows: {
        'deep-build': {
          extends: 'full-factory'
        }
      }
    })
    const engine = makeEngine()

    // 1. Agent-written plan approved under plan-standard (sufficiency verified), switched to deep-build (+security)
    const { taskDir: agentDir, manifest: agentInit } = await engine.createTask({
      slug: 'agent-withdrawn',
      workflow: 'plan-standard',
      briefContent: '# Brief\n'
    })
    const agentSha = seedMasterPlan({
      taskDir: agentDir,
      planText: buildValidPlanMarkdown('Agent Plan'),
      author: 'agent'
    })
    writeMasterReview({
      taskDir: agentDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: agentSha,
      briefSha256: agentInit.brief.sha256,
      approved: true
    })
    setApproval(agentDir, agentSha, 'APPROVED')
    seedTaskGraph(agentDir, agentSha)

    const previewAgent = await engine.previewTaskWorkflow('agent-withdrawn', 'deep-build')
    expect(previewAgent.passesStayingVerified).toEqual([
      { id: 'sufficiency', rubric: 'builtin:plan-sufficiency' }
    ])
    expect(previewAgent.passesBecomingOpen).toEqual([
      { id: 'security', rubric: 'builtin:security' }
    ])
    expect(previewAgent.approvalWithdrawn).toBe(true)
    expect(previewAgent.from.badge).toBe('SPLIT_COMPLETE')
    expect(previewAgent.to.badge).toBe('MASTER_NEEDS_REVISION')
    expect(previewAgent.to.canSplit).toBe(false)
    expect(previewAgent.to.canImplement).toBe(false)
    expect(previewAgent.notes.some((n) => n.includes('hot files'))).toBe(true)

    const nextAgentState = await engine.setTaskWorkflow({
      slug: 'agent-withdrawn',
      workflow: 'deep-build',
      token: previewAgent.token
    })
    expect(nextAgentState.badge).toBe('MASTER_NEEDS_REVISION')
    expect(loadManifest(agentDir).approval).toBeUndefined()
    // Artifacts stay intact
    expect(fs.existsSync(path.join(agentDir, '02-master-plan.md'))).toBe(true)
    expect(fs.existsSync(path.join(agentDir, 'data', '03-task-graph.json'))).toBe(true)
    // requireApprovedGraph sees the withdrawn approval with no changes to preflight.ts
    const { config: deepBuildCfg } = await engine.requireTaskConfig('agent-withdrawn')
    expect(() => requireApprovedGraph(agentDir, deepBuildCfg)).toThrow(ImplementRefusedError)

    // 2. Human-edited plan approved under plan-standard, switched to deep-build (+security)
    const { taskDir: humanDir } = await engine.createTask({
      slug: 'human-withdrawn',
      workflow: 'plan-standard',
      briefContent: '# Brief\n'
    })
    seedMasterPlan({
      taskDir: humanDir,
      planText: buildValidPlanMarkdown('Agent Base'),
      author: 'agent'
    })
    const humanPlanText = buildValidPlanMarkdown('Human Edited Plan')
    fs.writeFileSync(path.join(humanDir, '02-master-plan.md'), humanPlanText)
    setApproval(humanDir, sha256Text(humanPlanText), 'APPROVED')

    const previewHuman = await engine.previewTaskWorkflow('human-withdrawn', 'deep-build')
    expect(previewHuman.approvalWithdrawn).toBe(true)
    expect(previewHuman.to.badge).toBe('HUMAN_EDITED_DIFF_READY')

    const nextHumanState = await engine.setTaskWorkflow({
      slug: 'human-withdrawn',
      workflow: 'deep-build',
      token: previewHuman.token
    })
    expect(nextHumanState.badge).toBe('HUMAN_EDITED_DIFF_READY')
    expect(loadManifest(humanDir).approval).toBeUndefined()
  })

  it('reflects APPROVED_AUTO under a workflow without allowAutoApproveForSplit and notes builds turning off', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'auto-build': {
          extends: 'quick-build',
          planning: {
            synthesis: {
              agent: 'claude-opus',
              decomposerAgent: 'claude-opus',
              allowAutoApproveForSplit: true,
              maxAutoRevisionsPerInvocation: 1
            }
          }
        },
        'strict-plan': {
          extends: 'plan-standard'
        }
      }
    })
    const engine = makeEngine()
    const { taskDir, manifest } = await engine.createTask({
      slug: 'auto-task',
      workflow: 'auto-build',
      briefContent: '# Brief\n'
    })
    const sha = seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Auto Plan') })
    writeMasterReview({
      taskDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: sha,
      briefSha256: manifest.brief.sha256,
      approved: true
    })
    setApproval(taskDir, sha, 'APPROVED_AUTO')

    const preview = await engine.previewTaskWorkflow('auto-task', 'strict-plan')
    expect(preview.approvalWithdrawn).toBe(false)
    expect(preview.from.badge).toBe('APPROVED')
    expect(preview.from.canSplit).toBe(true)
    expect(preview.to.badge).toBe('APPROVED')
    expect(preview.to.canSplit).toBe(false)
    expect(preview.to.canImplement).toBe(false)
    expect(preview.notes.some((n) => n.includes('approved automatically'))).toBe(true)
    expect(preview.notes.some((n) => n.includes('Builds are now off'))).toBe(true)
  })

  it('opens an earlier pass that relied on provenance from a later pass dropped by the new workflow', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const engine = makeEngine()
    const { taskDir, manifest } = await engine.createTask({
      slug: 'prov-drop',
      workflow: 'plan-deep',
      briefContent: '# Brief\n'
    })
    const sha1 = seedMasterPlan({
      taskDir,
      planText: buildValidPlanMarkdown('Plan v1'),
      revision: 1
    })
    writeMasterReview({
      taskDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: sha1,
      briefSha256: manifest.brief.sha256,
      approved: true
    })
    writeMasterReview({
      taskDir,
      id: 'M-R02',
      passId: 'security',
      rubric: 'builtin:security',
      targetSha256: sha1,
      briefSha256: manifest.brief.sha256,
      approved: false,
      blockingIds: ['SEC-1']
    })
    const sha2 = seedMasterPlan({
      taskDir,
      planText: buildValidPlanMarkdown('Plan v2', 'hardened'),
      revision: 2,
      revisionCause: { passId: 'security', reviewId: 'M-R02' },
      ledgerEntries: [
        {
          findingId: 'SEC-1',
          sourceId: 'M-R02',
          kind: 'master_blocking',
          title: 'Finding SEC-1',
          resolution: 'adopted',
          targetHeading: 'Security & Policy Guardrails',
          summaryOfChange: 'Hardened'
        }
      ]
    })
    writeMasterReview({
      taskDir,
      id: 'M-R03',
      passId: 'security',
      rubric: 'builtin:security',
      targetSha256: sha2,
      briefSha256: manifest.brief.sha256,
      approved: true
    })
    setApproval(taskDir, sha2, 'APPROVED')

    // Switching from plan-deep (sufficiency + security) to plan-standard (sufficiency only)
    // drops `security`, breaking `sufficiency`'s provenance on sha2 -> sufficiency becomes open!
    const preview = await engine.previewTaskWorkflow('prov-drop', 'plan-standard')
    expect(preview.passesDisappearing).toEqual([{ id: 'security', rubric: 'builtin:security' }])
    expect(preview.passesBecomingOpen).toEqual([
      { id: 'sufficiency', rubric: 'builtin:plan-sufficiency' }
    ])
    expect(preview.passesStayingVerified).toEqual([])
    expect(preview.approvalWithdrawn).toBe(true)
    expect(preview.to.badge).toBe('MASTER_NEEDS_REVISION')
  })

  it('rejects stale tokens after a second change, after a config edit, and after a new review without writing anything', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'wf-a': { extends: 'plan-standard' },
        'wf-b': { extends: 'plan-deep' }
      }
    })
    const engine = makeEngine()
    const { taskDir, manifest } = await engine.createTask({
      slug: 'stale-token',
      workflow: 'wf-a',
      briefContent: '# Brief\n'
    })
    const sha = seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Plan') })

    // 1. Stale after a second change (two tabs racing)
    const p1 = await engine.previewTaskWorkflow('stale-token', 'wf-b')
    const p2 = await engine.previewTaskWorkflow('stale-token', 'plan-deep')
    await engine.setTaskWorkflow({ slug: 'stale-token', workflow: 'wf-b', token: p1.token })
    const manifestBeforeStale1 = fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')
    await expect(
      engine.setTaskWorkflow({ slug: 'stale-token', workflow: 'plan-deep', token: p2.token })
    ).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_STALE_TOKEN'
    })
    expect(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')).toBe(
      manifestBeforeStale1
    )

    // 2. Stale after an edit of smartflows.json
    const pCfg = await engine.previewTaskWorkflow('stale-token', 'wf-a')
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'wf-a': {
          extends: 'plan-standard',
          planning: { clarify: { enabled: false, agent: 'claude-opus' } }
        },
        'wf-b': { extends: 'plan-deep' }
      }
    })
    const manifestBeforeStale2 = fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')
    await expect(
      engine.setTaskWorkflow({ slug: 'stale-token', workflow: 'wf-a', token: pCfg.token })
    ).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_STALE_TOKEN'
    })
    expect(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')).toBe(
      manifestBeforeStale2
    )

    // 3. Stale after a new review is recorded
    const pRev = await engine.previewTaskWorkflow('stale-token', 'wf-a')
    writeMasterReview({
      taskDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: sha,
      briefSha256: manifest.brief.sha256,
      approved: true
    })
    const manifestBeforeStale3 = fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')
    await expect(
      engine.setTaskWorkflow({ slug: 'stale-token', workflow: 'wf-a', token: pRev.token })
    ).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_STALE_TOKEN'
    })
    expect(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')).toBe(
      manifestBeforeStale3
    )
  })

  it('refuses when racing with a starting command (either direction)', async () => {
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const engine = makeEngine()
    const { taskDir } = await engine.createTask({ slug: 'race-cmd', briefContent: '# Brief\n' })

    // Case A: command leases first -> workflow change is refused
    const previewA = await engine.previewTaskWorkflow('race-cmd', 'plan-deep')
    const lease = await registerInFlightCommand({
      taskDir,
      command: 'propose',
      expectedWorkflow: null
    })
    try {
      await expect(
        engine.setTaskWorkflow({ slug: 'race-cmd', workflow: 'plan-deep', token: previewA.token })
      ).rejects.toMatchObject({
        name: 'WorkflowChangeRefusedError',
        code: 'WORKFLOW_CHANGE_REFUSED'
      })
      await expect(engine.previewTaskWorkflow('race-cmd', 'plan-deep')).rejects.toMatchObject({
        name: 'WorkflowChangeRefusedError',
        code: 'WORKFLOW_CHANGE_REFUSED'
      })
    } finally {
      await lease.complete({ status: 'completed' })
    }

    // Case B: workflow change lands first -> starting command with old expectedWorkflow is refused
    const resolved = await engine.requireTaskConfig('race-cmd')
    expect(resolved.workflow.choice).toBeNull()
    const previewB = await engine.previewTaskWorkflow('race-cmd', 'plan-deep')
    await engine.setTaskWorkflow({ slug: 'race-cmd', workflow: 'plan-deep', token: previewB.token })
    await expect(
      registerInFlightCommand({
        taskDir,
        command: 'propose',
        expectedWorkflow: resolved.workflow.choice
      })
    ).rejects.toBeInstanceOf(CommandConflictError)
  })

  it('refuses after the first implementation record, with a corrupt record, on a closed task, and for unknown/unavailable workflows', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'claude-opus': {
          provider: 'claude-code',
          model: 'opus',
          family: 'anthropic',
          effort: 'medium',
          requireSubscriptionAuth: true
        },
        'agy-gemini': {
          provider: 'antigravity',
          model: 'gemini-4-neon-medium',
          family: 'google',
          effort: 'medium',
          requireSubscriptionAuth: true
        }
      }
    })
    const engine = makeEngine()

    // Unknown and unavailable workflows
    await engine.createTask({ slug: 'bad-target', briefContent: '# Brief\n' })
    await expect(engine.previewTaskWorkflow('bad-target', 'nope')).rejects.toBeInstanceOf(
      UnknownWorkflowError
    )
    // plan-deep requires opencode, which was removed from project agents
    await expect(engine.previewTaskWorkflow('bad-target', 'plan-deep')).rejects.toBeInstanceOf(
      WorkflowUnavailableError
    )

    // Closed task
    await engine.setTaskResolution({ slug: 'bad-target', status: 'COMPLETED' })
    await expect(engine.previewTaskWorkflow('bad-target', 'quick-build')).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_REFUSED'
    })

    // First implementation record
    const { taskDir: implDir } = await engine.createTask({
      slug: 'has-impl',
      briefContent: '# Brief\n'
    })
    const gitSha = 'a'.repeat(40)
    const sha256 = 'b'.repeat(64)
    await writeImplementationRecord(implDir, 'run', {
      mode: 'local',
      baseSha: gitSha,
      startTipSha: gitSha,
      branch: 'smartflows/impl/has-impl',
      backend: 'fake',
      imageDigest: null,
      graphSha256: sha256,
      masterSha256: sha256,
      configHash: sha256,
      selection: {}
    })
    await expect(engine.previewTaskWorkflow('has-impl', 'quick-build')).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_REFUSED'
    })

    // Corrupt implementation record
    const { taskDir: corruptDir } = await engine.createTask({
      slug: 'corrupt-impl',
      briefContent: '# Brief\n'
    })
    const recDir = path.join(corruptDir, 'data', '04-implementation', 'runs')
    fs.mkdirSync(recDir, { recursive: true })
    fs.writeFileSync(path.join(recDir, 'run-01.json'), '{not-valid-json')
    await expect(engine.previewTaskWorkflow('corrupt-impl', 'quick-build')).rejects.toMatchObject({
      name: 'WorkflowChangeRefusedError',
      code: 'WORKFLOW_CHANGE_REFUSED'
    })
  })

  it('recovers a task with a missing workflow by restoring the entry or by changing the workflow', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        ephemeral: { extends: 'plan-standard' }
      }
    })
    const engine = makeEngine()
    const { taskDir } = await engine.createTask({
      slug: 'recover-me',
      workflow: 'ephemeral',
      briefContent: '# Brief\n'
    })
    const sha = seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Plan') })
    setApproval(taskDir, sha, 'APPROVED')

    // Delete `ephemeral`
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const broken = await engine.getTaskStatus('recover-me')
    expect(broken.state.workflowIssue?.name).toBe('ephemeral')

    // Recovery option 1: restore `ephemeral` in smartflows.json
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        ephemeral: { extends: 'plan-standard' }
      }
    })
    const restored = await engine.getTaskStatus('recover-me')
    expect(restored.state.workflowIssue).toBeUndefined()
    expect(restored.state.badge).toBe('APPROVED')

    // Delete `ephemeral` again -> recovery option 2: change the task's workflow
    // Because old workflow is missing and `sufficiency` is unverified, approval MUST be withdrawn
    saveProjectConfig(repoDir, { version: 1, preset: 'plan-standard' })
    const preview = await engine.previewTaskWorkflow('recover-me', null)
    expect(preview.from.choice).toBe('ephemeral')
    expect(preview.to.choice).toBeNull()
    expect(preview.passesBecomingOpen).toEqual([
      { id: 'sufficiency', rubric: 'builtin:plan-sufficiency' }
    ])
    expect(preview.approvalWithdrawn).toBe(true)
    expect(preview.notes.some((n) => n.includes('Recovers task'))).toBe(true)

    const recovered = await engine.setTaskWorkflow({
      slug: 'recover-me',
      workflow: null,
      token: preview.token
    })
    expect(recovered.workflowIssue).toBeUndefined()
    expect(recovered.badge).toBe('MASTER_NEEDS_REVISION')
    const manifest = loadManifest(taskDir)
    expect(manifest.workflow).toBeUndefined()
    expect(manifest.approval).toBeUndefined()
  })

  it('distinguishes naming the current default from following the project when project process overrides exist', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' },
        masterReviewPasses: []
      }
    })
    const engine = makeEngine()
    const { taskDir } = await engine.createTask({
      slug: 'default-vs-named',
      briefContent: '# Brief\n'
    })
    const sha = seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Plan') })
    setApproval(taskDir, sha, 'APPROVED')

    // Following the project has masterReviewPasses: [].
    // Explicitly naming 'plan-standard' ignores top-level process overrides, so `sufficiency` is required!
    const preview = await engine.previewTaskWorkflow('default-vs-named', 'plan-standard')
    expect(preview.from.choice).toBeNull()
    expect(preview.from.name).toBe('plan-standard')
    expect(preview.to.choice).toBe('plan-standard')
    expect(preview.to.name).toBe('plan-standard')
    expect(preview.passesBecomingOpen).toEqual([
      { id: 'sufficiency', rubric: 'builtin:plan-sufficiency' }
    ])
    expect(preview.approvalWithdrawn).toBe(true)
    expect(
      preview.notes.some((n) => n.includes('ignores top-level project process overrides'))
    ).toBe(true)

    const nextState = await engine.setTaskWorkflow({
      slug: 'default-vs-named',
      workflow: 'plan-standard',
      token: preview.token
    })
    expect(nextState.badge).toBe('MASTER_NEEDS_REVISION')
    expect(loadManifest(taskDir).workflow).toBe('plan-standard')
  })

  it('compares passes by (id, rubric) when changing workflows with the same pass ID and a different rubric', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'alt-rubric': {
          extends: 'plan-standard',
          planning: {
            masterReviewPasses: [
              {
                id: 'sufficiency',
                rubric: 'builtin:security',
                reviewers: 'different-family',
                count: 1,
                defaultReviseRounds: 1
              }
            ]
          }
        }
      }
    })
    const engine = makeEngine()
    const { taskDir, manifest } = await engine.createTask({
      slug: 'same-id-diff-rubric',
      briefContent: '# Brief\n'
    })
    const sha = seedMasterPlan({ taskDir, planText: buildValidPlanMarkdown('Plan') })
    writeMasterReview({
      taskDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: sha,
      briefSha256: manifest.brief.sha256,
      approved: true
    })
    setApproval(taskDir, sha, 'APPROVED')

    const preview = await engine.previewTaskWorkflow('same-id-diff-rubric', 'alt-rubric')
    expect(preview.passesDisappearing).toEqual([
      { id: 'sufficiency', rubric: 'builtin:plan-sufficiency' }
    ])
    expect(preview.passesBecomingOpen).toEqual([
      { id: 'sufficiency', rubric: 'builtin:security' }
    ])
    expect(preview.passesStayingVerified).toEqual([])
    expect(preview.approvalWithdrawn).toBe(true)
    expect(preview.to.badge).toBe('MASTER_NEEDS_REVISION')
  })

  it('delegates previewTaskWorkflow and setTaskWorkflow to a GitHub worktree engine and resolves workflows from configRoot', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'parent-only-wf': { extends: 'plan-deep' }
      }
    })

    const worktreeDir = path.join(tmpRoot, 'wt-gh-42')
    fs.mkdirSync(worktreeDir, { recursive: true })
    initGitRepo(worktreeDir)
    // Worktree has its own stale smartflows.json without `parent-only-wf`
    saveProjectConfig(worktreeDir, { version: 1, preset: 'plan-standard' })

    const slug = 'gh-42-worktree-wf'
    const wtEngine = new SmartFlowsEngine({
      repoRoot: worktreeDir,
      configRoot: repoDir,
      homeDir,
      isWorktreeDelegate: true
    })
    const { taskDir } = await wtEngine.createTask({ slug, briefContent: '# Issue 42\n' })

    const idxFile = indexPath(homeDir, computeRepoId(repoDir))
    writeJsonAtomic(idxFile, {
      version: 1,
      entries: [
        {
          slug,
          worktreeDir,
          branch: 'smartflows/gh-42-worktree-wf',
          baseBranch: 'main',
          baseSha: 'a'.repeat(40),
          issueNumber: 42,
          createdAt: '2026-12-28T00:00:00.000Z',
          source: 'github'
        }
      ]
    })

    const parentEngine = makeEngine()
    const preview = await parentEngine.previewTaskWorkflow(slug, 'parent-only-wf')
    expect(preview.to.choice).toBe('parent-only-wf')
    expect(preview.to.name).toBe('parent-only-wf')

    const nextState = await parentEngine.setTaskWorkflow({
      slug,
      workflow: 'parent-only-wf',
      token: preview.token
    })
    expect(nextState.slug).toBe(slug)
    expect(loadManifest(taskDir).workflow).toBe('parent-only-wf')
    expect(loadManifest(taskDir).preset).toBe('plan-deep')
    expect(fs.existsSync(path.join(repoDir, 'tasks', slug))).toBe(false)
  })

  it('withdraws a recorded approval even when the plan on disk currently differs, so restoring the old plan text cannot revive approval', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        'deep-build': {
          extends: 'full-factory'
        }
      }
    })
    const engine = makeEngine()
    const { taskDir, manifest: initManifest } = await engine.createTask({
      slug: 'stale-approval-revive',
      workflow: 'plan-standard',
      briefContent: '# Brief\n'
    })

    // 1. Under plan-standard, sufficiency is verified on text A, human approves A, and plan is split
    const planTextA = buildValidPlanMarkdown('Plan Text A')
    const shaA = seedMasterPlan({ taskDir, planText: planTextA, author: 'agent' })
    writeMasterReview({
      taskDir,
      id: 'M-R01',
      passId: 'sufficiency',
      rubric: 'builtin:plan-sufficiency',
      targetSha256: shaA,
      briefSha256: initManifest.brief.sha256,
      approved: true
    })
    setApproval(taskDir, shaA, 'APPROVED')
    seedTaskGraph(taskDir, shaA)

    // 2. Human edits plan on disk to text B; manifest.approval still holds shaA
    const planTextB = buildValidPlanMarkdown('Plan Text B', 'temporary edit')
    fs.writeFileSync(path.join(taskDir, '02-master-plan.md'), planTextB)

    // 3. Change to deep-build (adds `security` pass)
    const preview = await engine.previewTaskWorkflow('stale-approval-revive', 'deep-build')
    expect(preview.passesBecomingOpen).toEqual([{ id: 'security', rubric: 'builtin:security' }])
    expect(preview.approvalWithdrawn).toBe(true)
    expect(preview.notes.some((n) => n.includes('withdrawn'))).toBe(true)

    await engine.setTaskWorkflow({
      slug: 'stale-approval-revive',
      workflow: 'deep-build',
      token: preview.token
    })
    expect(loadManifest(taskDir).approval).toBeUndefined()

    // 4. Human undoes the edit so disk holds text A again -> must NOT be approved
    fs.writeFileSync(path.join(taskDir, '02-master-plan.md'), planTextA)
    const restoredStatus = await engine.getTaskStatus('stale-approval-revive')
    expect(restoredStatus.state.badge).toBe('MASTER_NEEDS_REVISION')
    expect(restoredStatus.state.canImplement).toBe(false)

    const { config: deepCfg } = await engine.requireTaskConfig('stale-approval-revive')
    expect(() => requireApprovedGraph(taskDir, deepCfg)).toThrow(ImplementRefusedError)
  })

  it('emits task-updated before autoCommitTask when git.autoCommit is true and a commit hook fails', async () => {
    saveProjectConfig(repoDir, {
      version: 1,
      preset: 'plan-standard',
      git: { autoCommit: true }
    })

    const hooksDir = path.join(repoDir, '.githooks')
    fs.mkdirSync(hooksDir, { recursive: true })
    fs.writeFileSync(
      path.join(hooksDir, 'pre-commit'),
      '#!/bin/sh\necho "pre-commit hook rejected workflow commit" >&2\nexit 1\n',
      { mode: 0o755 }
    )
    execFileSync('git', ['config', 'core.hooksPath', hooksDir], { cwd: repoDir, stdio: 'ignore' })

    const engine = makeEngine()
    const { taskDir } = await engine.createTask({
      slug: 'autocommit-hook-fail',
      briefContent: '# Brief\n'
    })
    events.length = 0

    const preview = await engine.previewTaskWorkflow('autocommit-hook-fail', 'plan-deep')
    await expect(
      engine.setTaskWorkflow({
        slug: 'autocommit-hook-fail',
        workflow: 'plan-deep',
        token: preview.token
      })
    ).rejects.toThrow(/pre-commit hook rejected workflow commit/)

    // The manifest write was already committed to disk and task-updated was emitted
    expect(loadManifest(taskDir).workflow).toBe('plan-deep')
    expect(loadManifest(taskDir).preset).toBe('plan-deep')
    expect(
      events.some(
        (e) =>
          e.type === 'task-updated' &&
          e.taskSlug === 'autocommit-hook-fail' &&
          e.reason.includes('plan-deep')
      )
    ).toBe(true)
  })
})
