import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  FakeProvider,
  type CliProviderId,
  type CliRunRequest,
  type CliRunResult,
  type DetectionResult
} from '@iserter/cli-agents'
import { Command } from 'commander'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildId } from '../buildInfo'
import { saveProjectConfig } from '../engine/configLoader'
import { node, writeSplitTask } from '../engine/implementation/testing/fixtures'
import { loadManifest, saveManifestUnsafe } from '../engine/locks'
import { REQUIRED_PLAN_HEADINGS } from '../index'
import { SmartFlowsEngine } from '../engine/workflows'
import { resolveEffectiveConfig, UnknownWorkflowError } from '../schemas/presets'
import type { WorkflowChangePreviewWire } from '../schemas/wireTypes'
import { runCli } from './bin'
import { registerImplementCommands, type CliContext } from './implementCommands'
import { runGlobalInstall, runProjectInit } from './installer'
import {
  delegateSetWorkflowToServer,
  delegateWorkflowPreviewToServer,
  ServerOutcomeUnknownError
} from './serverClient'
import { registerWorkflowCommands } from './workflowCommands'

vi.setConfig({ testTimeout: 60_000 })

function buildValidPlanMarkdown(title: string): string {
  return [
    `# ${title}`,
    '',
    ...REQUIRED_PLAN_HEADINGS.flatMap((h, idx) => [
      `## ${idx + 1}. ${h}`,
      '',
      `Specification content for **${h}** in ${title}.`,
      ''
    ])
  ].join('\n')
}

function initGitRepo(dir: string): void {
  execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'test@smartflows.local'], {
    cwd: dir,
    stdio: 'ignore'
  })
  execFileSync('git', ['config', 'user.name', 'SmartFlows Test'], {
    cwd: dir,
    stdio: 'ignore'
  })
  fs.writeFileSync(
    path.join(dir, 'package.json'),
    JSON.stringify({ name: 'cli-wf-demo', scripts: { test: 'echo ok' } }, null, 2)
  )
  fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'src', 'index.ts'), 'export const V = 1;\n')
  execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'initial commit'], { cwd: dir, stdio: 'ignore' })
}

interface RecordedCall {
  provider: CliProviderId
  model?: string
  effort?: string
  prompt: string
}

function stubAllProvidersWithFake(): { calls: RecordedCall[] } {
  const calls: RecordedCall[] = []
  const script = [
    {
      match: { promptIncludes: 'Determine ONLY whether there are critical product' },
      output: { questions: [] }
    },
    {
      match: { promptIncludes: 'authoring Plan Proposal' },
      output: buildValidPlanMarkdown('Proposal Plan')
    },
    {
      match: { promptIncludes: 'conducting Cross-Review' },
      output: {
        summary: 'Looks clean.',
        findings: [],
        factChecks: [],
        mustAdoptIdeas: [],
        designForks: []
      }
    },
    {
      match: { promptIncludes: 'synthesizing the authoritative `02-master-plan.md`' },
      output: buildValidPlanMarkdown('Master Plan'),
      sessionId: 'master-sess'
    },
    {
      match: { promptIncludes: 'produce Step B' },
      output: {
        executiveSummary: 'Unified master plan.',
        entries: [],
        decisions: [
          {
            id: 'D1',
            topic: 'Architecture',
            chosenDesign: 'Modular design',
            rejectedAlternatives: [],
            rationale: 'Clean separation',
            sourceIds: []
          }
        ]
      }
    },
    {
      match: { promptIncludes: 'Master Plan Review' },
      output: {
        approved: true,
        summary: 'Approved.',
        rubricChecks: [{ criterion: 'Completeness', passed: true, notes: 'Good' }],
        spotChecks: [],
        blockingIssues: [],
        nonBlockingNotes: []
      }
    }
  ]

  const providers: CliProviderId[] = ['claude-code', 'antigravity', 'codex', 'opencode', 'fake']
  const fakeMap = new Map<CliProviderId, FakeProvider>()
  const detections: Record<CliProviderId, DetectionResult> = {} as any

  for (const id of providers) {
    const base = new FakeProvider(script)
    base.run = async (req: CliRunRequest): Promise<CliRunResult> => {
      calls.push({
        provider: id,
        model: req.model,
        effort: req.effort,
        prompt: req.prompt
      })
      return new FakeProvider(script).run(req)
    }
    fakeMap.set(id, base)
    detections[id] = {
      installed: true,
      version: '1.0.0-fake',
      authStatus: 'ok',
      authMethod: 'subscription',
      ...(id === 'opencode' ? { opencodeProviders: ['opencode'] } : {})
    }
  }

  vi.spyOn(CliAgentRegistry.prototype, 'get').mockImplementation((id: CliProviderId) => {
    const p = fakeMap.get(id)
    if (!p) throw new Error(`Unknown provider ${id}`)
    return p
  })
  vi.spyOn(CliAgentRegistry.prototype, 'detectAll').mockResolvedValue(detections)
  return { calls }
}

describe('CLI workflow commands, --workflow, and task config previews', () => {
  let tmpRoot: string
  let repoRoot: string
  let sfHome: string
  let prevSfHome: string | undefined
  const closers: Array<() => Promise<void>> = []

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-cli-wf-'))
    repoRoot = path.join(tmpRoot, 'repo')
    sfHome = path.join(tmpRoot, 'home')
    fs.mkdirSync(repoRoot, { recursive: true })
    fs.mkdirSync(sfHome, { recursive: true })
    initGitRepo(repoRoot)
    prevSfHome = process.env.SMARTFLOWS_HOME
    process.env.SMARTFLOWS_HOME = sfHome
    process.exitCode = undefined
  })

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close()
    }
    if (prevSfHome === undefined) delete process.env.SMARTFLOWS_HOME
    else process.env.SMARTFLOWS_HOME = prevSfHome
    process.exitCode = undefined
    vi.restoreAllMocks()
    fs.rmSync(tmpRoot, { recursive: true, force: true })
  })

  async function execCli(
    ...args: string[]
  ): Promise<{ stdout: string; stderr: string; exitCode: unknown }> {
    const out: string[] = []
    const err: string[] = []
    const logSpy = vi.spyOn(console, 'log').mockImplementation((...a) => {
      out.push(a.map(String).join(' '))
    })
    const errSpy = vi.spyOn(console, 'error').mockImplementation((...a) => {
      err.push(a.map(String).join(' '))
    })
    process.exitCode = undefined
    try {
      await runCli(['node', 'smartflows', '-C', repoRoot, ...args])
      return { stdout: out.join('\n'), stderr: err.join('\n'), exitCode: process.exitCode }
    } finally {
      logSpy.mockRestore()
      errSpy.mockRestore()
    }
  }

  function createWorkflowHarness(over: Partial<CliContext> = {}) {
    const out: string[] = []
    const warn: string[] = []
    const state = { exitCode: 0 }
    const program = new Command().exitOverride().option('--direct', '', false)
    const ctx: CliContext = {
      repoRoot: () => repoRoot,
      direct: () => Boolean(program.opts().direct),
      createEngine: (r) => new SmartFlowsEngine({ repoRoot: r }),
      confirm: async () => {},
      ask: async () => null,
      spawnDetached: () => {
        throw new Error('Must not detach')
      },
      signals: new EventEmitter(),
      out: (l) => out.push(l),
      warn: (l) => warn.push(l),
      setExitCode: (code) => {
        state.exitCode = code
      },
      pollMs: 5,
      ...over
    }
    registerWorkflowCommands(program, ctx)
    for (const c of program.commands) {
      c.exitOverride().configureOutput({ writeErr: () => {} })
    }
    const run = async (...args: string[]): Promise<number> => {
      state.exitCode = 0
      out.length = 0
      warn.length = 0
      await program.parseAsync(['node', 'smartflows', ...args])
      return state.exitCode
    }
    return { run, out, warn, state, program, ctx }
  }

  async function startFakeWorkflowServer(
    handler: (
      url: string,
      body: any,
      res: http.ServerResponse
    ) => { status?: number; json: unknown } | void | Promise<void>,
    options: { stopListeningAfterPreview?: boolean } = {}
  ): Promise<{
    port: number
    requests: Array<{ url: string; body: any }>
  }> {
    const requests: Array<{ url: string; body: any }> = []
    let previewed = false
    const server = http.createServer((req, res) => {
      // No pooled sockets, so that the next request after `close` is refused.
      if (options.stopListeningAfterPreview) res.shouldKeepAlive = false
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(c))
      req.on('end', () => {
        const url = req.url ?? ''
        if (url === '/api/health') {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, service: 'smartflows', buildId }))
          return
        }
        const raw = Buffer.concat(chunks).toString('utf-8')
        const body = raw ? JSON.parse(raw) : {}
        if (url === '/api/projects') {
          // The second registration is the one just before the write.
          if (options.stopListeningAfterPreview && previewed) server.close()
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, project: { id: 'proj-fake-1' } }))
          return
        }
        requests.push({ url, body })
        if (url.endsWith('/workflow/preview')) previewed = true
        const reply = handler(url, body, res)
        if (reply && !(reply instanceof Promise)) {
          res.writeHead(reply.status ?? 200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify(reply.json))
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as { port: number }
    fs.writeFileSync(path.join(sfHome, 'server.token'), 'test-token-abcdef123456\n', {
      mode: 0o600
    })
    closers.push(
      () =>
        new Promise<void>((resolve) => {
          server.closeAllConnections()
          server.close(() => resolve())
        })
    )
    return { port, requests }
  }

  it('plan-deep proof through the CLI: new --workflow plan-deep, then plan, in a plan-standard project', async () => {
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })
    const { calls } = stubAllProvidersWithFake()

    const created = await execCli(
      'new',
      'deep-proof',
      '--workflow',
      'plan-deep',
      '--brief',
      '# Brief\nBuild deep feature'
    )
    expect(created.stdout).toContain("Created task 'deep-proof'")

    const taskDir = path.join(repoRoot, 'tasks', 'deep-proof')
    const manifestBefore = loadManifest(taskDir)
    expect(manifestBefore.workflow).toBe('plan-deep')
    expect(manifestBefore.preset).toBe('plan-deep')

    const planned = await execCli('--direct', 'plan', 'deep-proof', '--yes')
    // plan-deep = 1 clarify + 3 planners + 6 peer reviews = 10 runs (plan-standard would be 5)
    expect(planned.stderr).toContain('Batch preview (plan): 10 planned CLI run(s)')
    expect(planned.stdout).toContain('proposals=[P01, P02, P03]')

    const manifestAfter = loadManifest(taskDir)
    expect(manifestAfter.proposals.map((p) => p.agentId)).toEqual([
      'claude-opus',
      'agy-gemini',
      'opencode'
    ])
    expect(manifestAfter.proposalReviews).toHaveLength(6)
    // plan-deep uses high effort on all proposals
    const proposalCalls = calls.filter((c) => c.prompt.includes('authoring Plan Proposal'))
    expect(proposalCalls).toHaveLength(3)
    expect(proposalCalls.every((c) => c.effort === 'high')).toBe(true)
  })

  it('unknown workflow name in new leaves no folder and lists valid names', async () => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        custom: { extends: 'plan-deep', description: 'Custom deep' }
      }
    })

    await expect(execCli('new', 'bad-wf', '--workflow', 'does-not-exist')).rejects.toThrow(
      /Unknown workflow 'does-not-exist'.*custom.*plan-standard.*plan-deep/
    )
    expect(fs.existsSync(path.join(repoRoot, 'tasks', 'bad-wf'))).toBe(false)

    await expect(execCli('new', 'bad-preset', '--preset', 'nonsense')).rejects.toThrow(
      /Unknown workflow 'nonsense'.*plan-standard/
    )
    expect(fs.existsSync(path.join(repoRoot, 'tasks', 'bad-preset'))).toBe(false)
  })

  it('--preset equal to default stores no workflow; another preset stores its name; conflicting --preset and --workflow fail', async () => {
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })

    // --preset equal to default -> follows project (no workflow stored)
    await execCli('new', 'follows-proj', '--preset', 'plan-standard')
    const mFollow = loadManifest(path.join(repoRoot, 'tasks', 'follows-proj'))
    expect(mFollow.workflow).toBeUndefined()

    // --preset different from default -> stores its name
    await execCli('new', 'named-deep', '--preset', 'plan-deep')
    const mNamed = loadManifest(path.join(repoRoot, 'tasks', 'named-deep'))
    expect(mNamed.workflow).toBe('plan-deep')

    // conflicting --preset and --workflow -> fails and creates no folder
    await expect(
      execCli('new', 'conflict-opts', '--workflow', 'plan-deep', '--preset', 'plan-standard')
    ).rejects.toThrow(/Conflicting options/)
    expect(fs.existsSync(path.join(repoRoot, 'tasks', 'conflict-opts'))).toBe(false)
  })

  it('prints hint in new and workflow when naming the current default differs from following the project', async () => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' }
      }
    })

    const created = await execCli('new', 'named-def', '--workflow', 'plan-standard')
    expect(created.stderr).toContain("Naming 'plan-standard' ignores top-level project process overrides")

    // Inspecting with `workflow <slug>` also shows the hint
    const h = createWorkflowHarness()
    await h.run('workflow', 'named-def')
    expect(h.out.join('\n')).toContain('plan-standard (named)')
    expect(h.out.join('\n')).toContain("Naming 'plan-standard' ignores top-level project process overrides")

    // Switching another task to explicitly name the default shows it in the change preview
    await execCli('new', 'switch-def')
    await h.run('--direct', 'workflow', 'switch-def', 'plan-standard', '--yes')
    expect(h.out.join('\n')).toContain("Naming 'plan-standard' ignores top-level project process overrides")
  })

  it('workflows and workflows --json print the catalog including unavailable entries', async () => {
    // Remove opencode from agents so plan-deep and full-factory are unavailable
    saveProjectConfig(repoRoot, {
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
      },
      fallbacks: {
        'claude-opus': ['agy-gemini'],
        'agy-gemini': ['claude-opus']
      }
    })

    const h = createWorkflowHarness()
    await h.run('workflows')
    const text = h.out.join('\n')
    expect(text).toContain('project-default -> plan-standard')
    expect(text).toContain('plan-deep [preset]')
    expect(text).toContain('Unavailable:')

    await h.run('workflows', '--json')
    const parsed = JSON.parse(h.out.join('\n'))
    expect(Array.isArray(parsed)).toBe(true)
    expect(parsed[0].kind).toBe('project-default')
    const deepEntry = parsed.find((e: any) => e.choice === 'plan-deep')
    expect(deepEntry.available).toBe(false)
    expect(deepEntry.unavailableReason).toContain('opencode')
  })

  it('status shows the workflow and any missing workflow problem with valid names', async () => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        ephemeral: { extends: 'plan-deep' }
      }
    })
    await execCli('new', 'broken-wf', '--workflow', 'ephemeral')

    // Remove the workflow from smartflows.json
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })

    const single = await execCli('status', 'broken-wf')
    expect(single.stdout).toContain('Workflow: ephemeral (named)')
    expect(single.stdout).toContain('Workflow issue:')
    expect(single.stdout).toContain('Valid workflows:')
    expect(single.stdout).toContain('plan-standard')

    const all = await execCli('status')
    expect(all.stdout).toContain('broken-wf')
    expect(all.stdout).toContain('workflow=ephemeral (MISSING; valid:')
  })

  it('the preview of each task command (plan, propose, review, master) uses the task config and skipClarify', async () => {
    // Project is plan-standard (2 planners, 1 master pass, clarify off)
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      planning: {
        clarify: { enabled: false, agent: 'claude-opus' }
      }
    })
    stubAllProvidersWithFake()

    // Create a plan-deep task (3 planners, all-peers=6 reviews, clarify on, 2 master passes)
    await execCli('new', 'preview-deep', '--workflow', 'plan-deep', '--brief', '# Brief\nTest')

    // 1. plan preview: 1 clarify + 3 planners + 6 peer reviews = 10 runs
    const planRes = await execCli('--direct', 'plan', 'preview-deep', '--yes')
    expect(planRes.stderr).toContain('Batch preview (plan): 10 planned CLI run(s)')

    // 1b. If clarify is already answered for the current brief, plan preview skips clarify (9 runs)
    const taskDir = path.join(repoRoot, 'tasks', 'preview-deep')
    const manifest = loadManifest(taskDir)
    const clarPath = path.join(taskDir, 'data', '01-clarifications.json')
    fs.writeFileSync(
      clarPath,
      JSON.stringify({
        version: 1,
        generatedAt: new Date().toISOString(),
        agentId: 'claude-opus',
        briefSha256: manifest.brief.sha256,
        questions: [
          {
            id: 'Q01',
            question: 'Q?',
            whyCodeCannotAnswer: 'Product choice',
            options: ['A', 'B'],
            defaultOption: 'A',
            answer: 'A'
          }
        ]
      })
    )
    manifest.clarifications = {
      path: 'data/01-clarifications.json',
      briefSha256: manifest.brief.sha256,
      sha256: 'abc'
    }
    saveManifestUnsafe(taskDir, manifest)
    const planAgain = await execCli('--direct', 'plan', 'preview-deep', '--yes')
    expect(planAgain.stderr).toContain('Batch preview (plan): 9 planned CLI run(s)')

    // 2. propose preview: 3 planners from plan-deep (project has 2)
    const proposeRes = await execCli('--direct', 'propose', 'preview-deep', '--yes')
    expect(proposeRes.stderr).toContain('Batch preview (propose): 3 planned CLI run(s)')

    // 3. review preview: uses task config (1 reviewer)
    const reviewRes = await execCli(
      '--direct',
      'review',
      'preview-deep',
      '--target',
      'P01',
      '--yes'
    )
    expect(reviewRes.stderr).toContain('Batch preview (review): 1 planned CLI run(s)')

    // 4. master preview: 2 synthesis turns + 2 master passes (sufficiency + security) = 4 runs
    // (plan-standard would be 2 + 1 = 3 runs)
    const masterRes = await execCli('--direct', 'master', 'preview-deep', '--yes')
    expect(masterRes.stderr).toContain('Batch preview (master): 4 planned CLI run(s)')
  })

  it('workflow without a terminal and without --yes changes nothing', async () => {
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })
    await execCli('new', 'no-tty-task')

    const h = createWorkflowHarness({ ask: async () => null })
    await expect(h.run('--direct', 'workflow', 'no-tty-task', 'plan-deep')).rejects.toThrow(
      /Pass --yes to confirm in non-interactive mode/
    )

    // Preview was shown, but manifest was not modified
    expect(h.out.join('\n')).toContain('Workflow change preview:')
    expect(loadManifest(path.join(repoRoot, 'tasks', 'no-tty-task')).workflow).toBeUndefined()
  })

  it('a stale token shows the new effects instead of writing', async () => {
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })
    await execCli('new', 'stale-task')
    const taskDir = path.join(repoRoot, 'tasks', 'stale-task')

    // Mutate smartflows.json while the user is answering the confirmation prompt
    const h = createWorkflowHarness({
      ask: async () => {
        saveProjectConfig(repoRoot, {
          version: 1,
          preset: 'plan-standard',
          workflows: {
            'plan-extra': { extends: 'plan-deep', description: 'Extra' }
          },
          planning: {
            clarify: { enabled: false, agent: 'claude-opus' }
          }
        })
        return true
      }
    })

    const code = await h.run('--direct', 'workflow', 'stale-task', 'plan-deep')
    expect(code).toBe(1)
    expect(h.warn.join('\n')).toContain('Workflow change was not applied')
    // Printed preview twice: initial + updated effects
    const previewCount = h.out.filter((l) => l.includes('Workflow change preview:')).length
    expect(previewCount).toBe(2)
    // Manifest was NOT updated
    expect(loadManifest(taskDir).workflow).toBeUndefined()
  })

  it('delegates workflow preview and set-workflow to a running server, and --direct bypasses it', async () => {
    const fakePreview: WorkflowChangePreviewWire = {
      token: 'tok-from-server-123',
      from: {
        choice: null,
        name: 'plan-standard',
        badge: 'NEW',
        nextRunStep: 'plan_batch',
        canSplit: false,
        canImplement: false
      },
      to: {
        choice: 'plan-deep',
        name: 'plan-deep',
        badge: 'NEW',
        nextRunStep: 'plan_batch',
        canSplit: false,
        canImplement: false
      },
      passesBecomingOpen: [],
      passesStayingVerified: [],
      passesDisappearing: [],
      approvalWithdrawn: false,
      notes: ['Delegated preview note']
    }

    const { port, requests } = await startFakeWorkflowServer((url) => {
      if (url.endsWith('/workflow/preview')) {
        return { status: 200, json: { ok: true, preview: fakePreview } }
      }
      if (url.endsWith('/actions/set-workflow')) {
        return {
          status: 200,
          json: {
            ok: true,
            state: { slug: 'srv-task', badge: 'NEW' },
            activity: { token: 'act-1', operations: [] }
          }
        }
      }
      return { status: 404, json: { ok: false, error: 'not found' } }
    })

    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      server: { host: '127.0.0.1', port }
    })
    await execCli('new', 'srv-task')

    // Delegated (no --direct)
    const h = createWorkflowHarness()
    const code = await h.run('workflow', 'srv-task', 'plan-deep', '--yes')
    expect(code).toBe(0)
    expect(h.out.join('\n')).toContain('Delegated preview note')
    expect(h.out.join('\n')).toContain("Updated workflow for 'srv-task' to plan-deep (named) [NEW].")
    expect(requests).toHaveLength(2)
    expect(requests[0]!.url).toBe('/api/tasks/srv-task/workflow/preview')
    expect(requests[0]!.body).toEqual({
      repoRoot,
      projectId: 'proj-fake-1',
      workflow: 'plan-deep'
    })
    expect(requests[1]!.url).toBe('/api/tasks/srv-task/actions/set-workflow')
    expect(requests[1]!.body).toEqual({
      repoRoot,
      projectId: 'proj-fake-1',
      workflow: 'plan-deep',
      token: 'tok-from-server-123'
    })

    // --direct bypasses the server and writes locally
    requests.length = 0
    const directCode = await h.run('--direct', 'workflow', 'srv-task', 'plan-deep', '--yes')
    expect(directCode).toBe(0)
    expect(requests).toHaveLength(0)
    expect(loadManifest(path.join(repoRoot, 'tasks', 'srv-task')).workflow).toBe('plan-deep')

    // --follow-project clears workflow locally with --direct
    const followCode = await h.run('--direct', 'workflow', 'srv-task', '--follow-project', '--yes')
    expect(followCode).toBe(0)
    expect(loadManifest(path.join(repoRoot, 'tasks', 'srv-task')).workflow).toBeUndefined()
  })

  it('handles 400 UNKNOWN_WORKFLOW and 409 stale token from server', async () => {
    let previewCalls = 0
    const makePreview = (token: string, note: string): WorkflowChangePreviewWire => ({
      token,
      from: {
        choice: null,
        name: 'plan-standard',
        badge: 'NEW',
        nextRunStep: 'plan_batch',
        canSplit: false,
        canImplement: false
      },
      to: {
        choice: 'plan-deep',
        name: 'plan-deep',
        badge: 'NEW',
        nextRunStep: 'plan_batch',
        canSplit: false,
        canImplement: false
      },
      passesBecomingOpen: [],
      passesStayingVerified: [],
      passesDisappearing: [],
      approvalWithdrawn: false,
      notes: [note]
    })

    const { port } = await startFakeWorkflowServer((url, body) => {
      if (url.endsWith('/workflow/preview') && body.workflow === 'nope') {
        return {
          status: 400,
          json: {
            ok: false,
            code: 'UNKNOWN_WORKFLOW',
            error: "Unknown workflow 'nope'",
            validNames: ['plan-standard', 'plan-deep']
          }
        }
      }
      if (url.endsWith('/workflow/preview')) {
        previewCalls += 1
        return {
          status: 200,
          json: {
            ok: true,
            preview: makePreview(
              `tok-${previewCalls}`,
              previewCalls === 1 ? 'First preview' : 'Fresh preview after stale token'
            )
          }
        }
      }
      if (url.endsWith('/actions/set-workflow')) {
        return {
          status: 409,
          json: {
            ok: false,
            code: 'WORKFLOW_CHANGE_STALE_TOKEN',
            error: 'Preview token is stale'
          }
        }
      }
      return { status: 404, json: { ok: false, error: 'not found' } }
    })

    const cfg = saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      server: { host: '127.0.0.1', port }
    }).effective
    await execCli('new', 'srv-err-task')

    // 400 UNKNOWN_WORKFLOW maps to UnknownWorkflowError with validNames
    await expect(
      delegateWorkflowPreviewToServer({
        config: cfg,
        repoRoot,
        slug: 'srv-err-task',
        workflow: 'nope',
        homeDir: sfHome
      })
    ).rejects.toThrow(UnknownWorkflowError)

    // 409 WORKFLOW_CHANGE_STALE_TOKEN causes `workflow` to re-preview and show fresh effects
    const h = createWorkflowHarness()
    const code = await h.run('workflow', 'srv-err-task', 'plan-deep', '--yes')
    expect(code).toBe(1)
    expect(h.out.join('\n')).toContain('First preview')
    expect(h.out.join('\n')).toContain('Fresh preview after stale token')
    expect(h.warn.join('\n')).toContain('Workflow change was not applied')

    // Direct test of delegateSetWorkflowToServer 409 refusal
    await expect(
      delegateSetWorkflowToServer({
        config: cfg,
        repoRoot,
        slug: 'srv-err-task',
        workflow: 'plan-deep',
        token: 'tok-1',
        homeDir: sfHome
      })
    ).rejects.toThrow(/Preview token is stale/)
  })

  it('init --preset nonsense and install --init --preset nonsense write nothing', () => {
    const emptyRepo = path.join(tmpRoot, 'empty-repo')
    const fakeUserHome = path.join(tmpRoot, 'user-home')
    fs.mkdirSync(emptyRepo, { recursive: true })
    fs.mkdirSync(fakeUserHome, { recursive: true })

    expect(() =>
      runProjectInit({
        repoRoot: emptyRepo,
        smartFlowsHomeDir: sfHome,
        preset: 'nonsense' as any
      })
    ).toThrow(/Unknown preset 'nonsense'.*plan-standard.*plan-deep.*full-factory.*quick-build/)

    expect(fs.existsSync(path.join(emptyRepo, 'smartflows.json'))).toBe(false)
    expect(fs.existsSync(path.join(emptyRepo, 'tasks'))).toBe(false)
    expect(fs.existsSync(path.join(sfHome, 'projects.json'))).toBe(false)

    expect(() =>
      runGlobalInstall({
        userHomeDir: fakeUserHome,
        smartFlowsHomeDir: sfHome,
        initRepoRoot: emptyRepo,
        preset: 'nonsense' as any
      })
    ).toThrow(/Unknown preset 'nonsense'/)

    expect(fs.existsSync(path.join(fakeUserHome, '.agents'))).toBe(false)
    expect(fs.existsSync(path.join(fakeUserHome, '.claude'))).toBe(false)
    expect(fs.existsSync(path.join(emptyRepo, 'smartflows.json'))).toBe(false)
  })

  it('resolve-conflict exits with 42 when a conflict remains', async () => {
    const resolve = vi.spyOn(SmartFlowsEngine.prototype, 'resolveConflict')
    resolve.mockResolvedValueOnce({
      badge: 'CONFLICT',
      conflict: { candidatePath: 'data/candidate.md' }
    } as never)
    const open = await execCli('resolve-conflict', 'some-task', '--strategy', 'merge')
    expect(open.exitCode).toBe(42)
    expect(open.stderr).toContain('CAS CONFLICT')
    expect(open.stderr).toContain('data/candidate.md')
    expect(open.stdout).not.toContain('Conflict resolved')

    resolve.mockResolvedValueOnce({ badge: 'AWAITING_APPROVAL' } as never)
    const resolved = await execCli('resolve-conflict', 'some-task', '--strategy', 'merge')
    expect(resolved.exitCode).toBeUndefined()
    expect(resolved.stdout).toContain("Conflict resolved via 'merge'")
  })

  it('CLI help lists new commands, --workflow, and all four presets for init and install', async () => {
    const captureHelp = async (args: string[]): Promise<string> => {
      const chunks: string[] = []
      const writeSpy = vi
        .spyOn(process.stdout, 'write')
        .mockImplementation((chunk: any) => {
          chunks.push(String(chunk))
          return true
        })
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('EXIT_HELP')
      }) as never)
      try {
        await runCli(['node', 'smartflows', ...args]).catch((err) => {
          if (!(err instanceof Error && err.message === 'EXIT_HELP')) throw err
        })
      } finally {
        writeSpy.mockRestore()
        exitSpy.mockRestore()
      }
      return chunks.join('')
    }

    const rootHelp = await captureHelp(['--help'])
    expect(rootHelp).toContain('workflows')
    expect(rootHelp).toContain('workflow')

    const newHelp = await captureHelp(['new', '--help'])
    expect(newHelp).toContain('--workflow')
    expect(newHelp).toContain('--preset')

    const initHelp = await captureHelp(['init', '--help'])
    expect(initHelp).toContain('plan-standard')
    expect(initHelp).toContain('plan-deep')
    expect(initHelp).toContain('full-factory')
    expect(initHelp).toContain('quick-build')

    const installHelp = await captureHelp(['install', '--help'])
    expect(installHelp).toContain('plan-standard')
    expect(installHelp).toContain('plan-deep')
    expect(installHelp).toContain('full-factory')
    expect(installHelp).toContain('quick-build')
  })

  /**
   * A task, and a server that previews for real but loses the connection on the write.
   * `lose` ends the response; `applies` says whether the change is made first.
   */
  async function setupLostWrite(options: {
    applies: boolean
    lose?: 'destroy' | 'partial-body'
    stopListeningAfterPreview?: boolean
  }) {
    const engine = new SmartFlowsEngine({ repoRoot })
    let preview: WorkflowChangePreviewWire
    const server = await startFakeWorkflowServer(
      (url, body, res) => {
        if (url.endsWith('/workflow/preview')) {
          res.writeHead(200, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ ok: true, preview }))
          return
        }
        return (async () => {
          if (options.applies) {
            await engine.setTaskWorkflow({ slug: 'lost-task', workflow: body.workflow, token: body.token })
          }
          if (options.lose === 'partial-body') {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.write('{"ok":true,"sta', () => res.destroy())
          } else {
            res.destroy()
          }
        })()
      },
      { stopListeningAfterPreview: options.stopListeningAfterPreview }
    )
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      server: { host: '127.0.0.1', port: server.port }
    })
    await execCli('new', 'lost-task')
    preview = await engine.previewTaskWorkflow('lost-task', 'plan-deep')
    const taskDir = path.join(repoRoot, 'tasks', 'lost-task')
    const writes = () => server.requests.filter((r) => r.url.endsWith('/actions/set-workflow'))
    return { taskDir, writes }
  }

  const unknownOutcome =
    "Lost the connection to smartflows serve while changing the workflow of 'lost-task'. The change may have been applied or may still be in progress. Check it with: smartflows workflow lost-task"

  describe.each(['destroy', 'partial-body'] as const)('a write answered by %s', (lose) => {
    it('reports success with the current badge when the server applied the change', async () => {
      const { taskDir, writes } = await setupLostWrite({ applies: true, lose })
      const localWrite = vi.spyOn(SmartFlowsEngine.prototype, 'setTaskWorkflow')
      const h = createWorkflowHarness()

      expect(await h.run('workflow', 'lost-task', 'plan-deep', '--yes')).toBe(0)

      expect(h.out).toContain("Updated workflow for 'lost-task' to plan-deep (named) [NEW].")
      expect(h.warn).toEqual([])
      expect(writes()).toHaveLength(1)
      // The one call is the fake server's own.
      expect(localWrite).toHaveBeenCalledTimes(1)
      expect(loadManifest(taskDir).workflow).toBe('plan-deep')
    })

    it('reports an unknown outcome and writes nothing more when the change is not there', async () => {
      const { taskDir, writes } = await setupLostWrite({ applies: false, lose })
      const before = fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')
      const localWrite = vi.spyOn(SmartFlowsEngine.prototype, 'setTaskWorkflow')
      const h = createWorkflowHarness()

      expect(await h.run('workflow', 'lost-task', 'plan-deep', '--yes')).toBe(1)

      expect(h.warn).toEqual([unknownOutcome])
      const text = [...h.out, ...h.warn].join('\n')
      expect(text).not.toContain('not applied')
      expect(text).not.toContain('test-token-abcdef123456')
      expect(writes()).toHaveLength(1)
      expect(localWrite).not.toHaveBeenCalled()
      expect(fs.readFileSync(path.join(taskDir, 'data', 'manifest.json'), 'utf-8')).toBe(before)
    })
  })

  it('reports an unknown outcome when reading the task fails after a lost connection', async () => {
    const { writes } = await setupLostWrite({ applies: true })
    vi.spyOn(SmartFlowsEngine.prototype, 'getTaskStatus').mockRejectedValue(new Error('unreadable'))
    const h = createWorkflowHarness()

    expect(await h.run('workflow', 'lost-task', 'plan-deep', '--yes')).toBe(1)

    expect(h.warn).toEqual([unknownOutcome])
    expect(writes()).toHaveLength(1)
  })

  it('applies the change locally when the write is refused after a successful probe', async () => {
    const { taskDir, writes } = await setupLostWrite({
      applies: false,
      stopListeningAfterPreview: true
    })
    const h = createWorkflowHarness()

    expect(await h.run('workflow', 'lost-task', 'plan-deep', '--yes')).toBe(0)

    expect(writes()).toHaveLength(0)
    expect(loadManifest(taskDir).workflow).toBe('plan-deep')
    expect(h.out).toContain("Updated workflow for 'lost-task' to plan-deep (named) [NEW].")
  })

  it('treats a 2xx body without a state as unknown, and ok: false as a refusal', async () => {
    let reply: unknown = { ok: true }
    const { port } = await startFakeWorkflowServer(() => ({ json: reply }))
    const config = resolveEffectiveConfig({ version: 1, server: { host: '127.0.0.1', port } })
    const send = () =>
      delegateSetWorkflowToServer({ config, repoRoot, slug: 's', workflow: null, token: 't' })

    await expect(send()).rejects.toThrow(ServerOutcomeUnknownError)
    reply = { ok: false, error: 'refused by server' }
    const refused = await send().catch((err) => err)
    expect(refused).not.toBeInstanceOf(ServerOutcomeUnknownError)
    expect(refused.message).toBe('refused by server')
  })

  it('the review preview counts the task workflow first agent, not the project one', async () => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      planning: { proposals: { agents: ['claude-opus', 'agy-gemini'] } },
      workflows: {
        'other-reviewer': {
          extends: 'plan-standard',
          planning: { proposals: { agents: ['agy-gemini', 'claude-opus'] } }
        }
      }
    })
    stubAllProvidersWithFake()
    await execCli('new', 'review-wf', '--workflow', 'other-reviewer', '--brief', '# Brief\nTest')
    await execCli('--direct', 'propose', 'review-wf', '--yes')

    const res = await execCli('--direct', 'review', 'review-wf', '--target', 'P01', '--yes')

    // Only the preview line: the review itself picks its reviewer separately.
    expect(res.stderr).toContain('Batch preview (review): 1 planned CLI run(s) [agy-gemini×1]')
  })

  it('the implement preview shows the task workflow builder while the project has implementation off', async () => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      workflows: {
        build: {
          extends: 'quick-build',
          implementation: { builder: { agent: 'agy-gemini' } }
        }
      }
    })
    stubAllProvidersWithFake()
    await execCli('new', 'impl-wf', '--workflow', 'build')
    expect(new SmartFlowsEngine({ repoRoot }).getProjectConfig().implementation.enabled).toBe(false)
    const taskDir = path.join(repoRoot, 'tasks', 'impl-wf')
    writeSplitTask(taskDir, [node('T01', 0)])
    saveManifestUnsafe(taskDir, { ...loadManifest(taskDir), slug: 'impl-wf', workflow: 'build' })
    // A source checkout has no sandbox bundle. The selection comes after the preview is computed.
    vi.spyOn(SmartFlowsEngine.prototype, 'getSandboxRegistry').mockReturnValue({
      select: async () => ({ ok: true, driverId: 'local', unsandboxed: true })
    } as unknown as ReturnType<SmartFlowsEngine['getSandboxRegistry']>)
    const h = createWorkflowHarness()
    registerImplementCommands(h.program, h.ctx)

    // Nobody answers the local-build consent, so this stops after the preview.
    await h.run('--direct', 'implement', 'impl-wf')

    expect(h.warn.join('\n')).toMatch(/Builders:\n +T01 \(wave 0\): agy-gemini/)
  })

  it.each([
    ['split', []],
    ['approve', []],
    ['check', []],
    ['ack-protected-paths', ['--subtask', 'T01']],
    ['ack-baseline', []]
  ])('%s refuses a task whose workflow is missing', async (name, extra) => {
    saveProjectConfig(repoRoot, {
      version: 1,
      preset: 'plan-standard',
      workflows: { ephemeral: { extends: 'plan-deep' } }
    })
    await execCli('new', 'gone-wf', '--workflow', 'ephemeral')
    saveProjectConfig(repoRoot, { version: 1, preset: 'plan-standard' })

    await expect(execCli('--direct', name, 'gone-wf', ...extra)).rejects.toThrow(
      /Unknown workflow 'ephemeral'/
    )
  })
})
