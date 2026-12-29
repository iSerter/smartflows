import fs from 'node:fs'
import path from 'node:path'
import {
  CliAgentRegistry,
  FakeProvider,
  type CliProviderId,
  type CliRunRequest,
  type FakeStep
} from '@iserter/cli-agents'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { REQUIRED_PLAN_HEADINGS } from '../engine/headings'
import { node, setupEngine } from '../engine/implementation/testing/fixtures'
import { SLUG, installLandingFixture, put, repo } from '../engine/implementation/testing/landingFixture'
import { createSmartFlowsApp } from './app'

installLandingFixture()
vi.setConfig({ testTimeout: 60_000 })

type Json = Record<string, any>

const PLAN_MD = `# Plan\n\n${REQUIRED_PLAN_HEADINGS.map((h) => `## ${h}\nDetails.\n`).join('\n')}`
const PROPOSAL_REVIEW = {
  summary: 'Looks good.',
  findings: [],
  factChecks: [],
  mustAdoptIdeas: [],
  designForks: []
}
const CLARIFY_NONE = {
  questions: []
}
const CLARIFY_ONE = {
  questions: [
    {
      id: 'Q1',
      question: 'Output format?',
      whyCodeCannotAnswer: 'Product preference.',
      options: ['JSON', 'YAML'],
      defaultOption: 'JSON'
    }
  ]
}

interface RecordedRun {
  provider: CliProviderId
  model?: string
  effort?: string
}

/** Fake registry that answers clarify, proposal, and proposal-review prompts and records every run. */
function makeRecordingRegistry(opts: { clarifyQuestions?: boolean } = {}) {
  const recorded: RecordedRun[] = []
  let heldResolvers: Array<(step: FakeStep) => void> = []
  let holdNext = false

  const makeProvider = (providerId: CliProviderId): FakeProvider => {
    const fake = new FakeProvider([])
    fake.run = async (req: CliRunRequest) => {
      recorded.push({
        provider: providerId,
        model: req.model,
        effort: req.effort
      })
      if (holdNext) {
        const step = await new Promise<FakeStep>((resolve) => {
          heldResolvers.push(resolve)
          const cancel = () =>
            resolve({ error: { code: 'cancelled', message: 'Cancelled' }, exitCode: 130 } as FakeStep)
          if (req.signal.aborted) cancel()
          else req.signal.addEventListener('abort', cancel, { once: true })
        })
        return new FakeProvider([step]).run(req)
      }
      let step: FakeStep
      if (req.prompt.includes('Determine ONLY whether there are critical product')) {
        step = { output: opts.clarifyQuestions ? CLARIFY_ONE : CLARIFY_NONE }
      } else if (req.prompt.includes('conducting Cross-Review')) {
        step = { output: PROPOSAL_REVIEW }
      } else {
        step = { output: PLAN_MD }
      }
      return new FakeProvider([step]).run(req)
    }
    return fake
  }

  const registry = new CliAgentRegistry({
    'claude-code': makeProvider('claude-code'),
    antigravity: makeProvider('antigravity'),
    codex: makeProvider('codex'),
    opencode: makeProvider('opencode'),
    fake: makeProvider('fake')
  })

  return {
    registry,
    recorded,
    clearRecorded: () => {
      recorded.length = 0
    },
    setHoldNext: (hold: boolean) => {
      holdNext = hold
    },
    waitForHeld: async (count: number) => {
      await vi.waitFor(() => expect(heldResolvers.length).toBeGreaterThanOrEqual(count), {
        timeout: 15_000
      })
    },
    releaseAll: (step: FakeStep = { output: PLAN_MD }) => {
      for (const resolve of heldResolvers.splice(0)) resolve(step)
    }
  }
}

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

async function setupServer(opts: {
  config?: Record<string, unknown>
  clarifyQuestions?: boolean
  approvedTask?: boolean
} = {}) {
  const t = await setupEngine({ subtasks: [node('T01', 0)] })
  if (opts.config) {
    put('smartflows.json', JSON.stringify(opts.config, null, 2))
  } else {
    put(
      'smartflows.json',
      JSON.stringify(
        {
          version: 1,
          preset: 'plan-standard',
          planning: {
            clarify: { enabled: false, agent: 'claude-opus' }
          }
        },
        null,
        2
      )
    )
  }
  const contextPath = path.join(repo, 'tasks', SLUG, 'data/00-context.json')
  if (fs.existsSync(contextPath)) fs.rmSync(contextPath)

  const rec = makeRecordingRegistry({ clarifyQuestions: opts.clarifyQuestions })
  const server = createSmartFlowsApp({
    defaultRepoRoot: repo,
    homeDir: t.homeDir,
    registry: rec.registry,
    startLimitMs: 20_000,
    watchFiles: false,
    sandbox: {
      sandboxRegistry: t.engine.getSandboxRegistry(),
      credentialBridge: t.engine['credentialBridge']
    }
  })

  cleanups.push(async () => {
    server.getEngineForProject().engine.cancelAllRuns()
    rec.releaseAll()
    await server.shutdown()
  })

  const headers = {
    Host: '127.0.0.1:4317',
    'X-SmartFlows-Token': server.bootstrapToken,
    'Content-Type': 'application/json'
  }

  const send = async (
    method: string,
    url: string,
    body?: unknown
  ): Promise<{ status: number; json: Json }> => {
    const res = await server.app.request(`http://127.0.0.1:4317${url}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    })
    return { status: res.status, json: (await res.json()) as Json }
  }

  return { ...t, server, rec, send }
}

describe('POST /api/tasks and plan-deep proof', () => {
  it('runs plan-deep (clarify, 3 high-effort planners, all-peers reviews) in a plan-standard project', async () => {
    const { send, rec } = await setupServer()

    const created = await send('POST', '/api/tasks', {
      slug: 'deep-proof',
      workflow: 'plan-deep',
      briefContent: '# Deep Proof\nBuild a reliable feature.\n'
    })
    expect(created.status).toBe(200)
    expect(created.json.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })

    const planned = await send('POST', '/api/tasks/deep-proof/actions/plan', { wait: true })
    expect(planned.status).toBe(200)

    // plan-deep: 1 clarify + 3 planners + 6 all-peers cross reviews = 10 runs
    expect(rec.recorded).toHaveLength(10)
    expect(rec.recorded.every((r) => r.effort === 'high')).toBe(true)

    const detail = await send('GET', '/api/tasks/deep-proof')
    expect(detail.status).toBe(200)
    expect(detail.json.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })
    expect(detail.json.manifest.proposals).toHaveLength(3)
    expect(detail.json.manifest.proposalReviews).toHaveLength(6)

    const list = await send('GET', '/api/tasks')
    expect(list.status).toBe(200)
    const entry = list.json.tasks.find((t: Json) => t.slug === 'deep-proof')
    expect(entry.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })
  })

  it('starts the same runs from the form sequence and the task page, including after a Clarify pause', async () => {
    const { send, rec } = await setupServer({ clarifyQuestions: true })

    // Form sequence: create with workflow, then plan with empty payload
    expect(
      (
        await send('POST', '/api/tasks', {
          slug: 'from-form',
          workflow: 'plan-deep',
          briefContent: '# Form Task\nNeeds clarification.\n'
        })
      ).status
    ).toBe(200)

    rec.clearRecorded()
    const formPlan1 = await send('POST', '/api/tasks/from-form/actions/plan', { wait: true })
    expect(formPlan1.status).toBe(200)
    const formRunsBeforePause = [...rec.recorded]
    expect((await send('GET', '/api/tasks/from-form')).json.state.badge).toBe('NEEDS_CLARIFICATION')

    // Answer clarify and continue via /clarify with continuePlan: true
    rec.clearRecorded()
    const formResume = await send('POST', '/api/tasks/from-form/clarify', {
      answers: { Q1: 'JSON' },
      continuePlan: true
    })
    expect(formResume.status).toBe(200)
    await vi.waitFor(
      async () => {
        const d = await send('GET', '/api/tasks/from-form')
        expect(d.json.activity.operations).toEqual([])
        expect(d.json.manifest.proposalReviews).toHaveLength(6)
      },
      { timeout: 15_000 }
    )
    const formRunsAfterPause = [...rec.recorded]

    // Task page sequence: create with workflow, then plan from task page, answer clarify, then plan again
    expect(
      (
        await send('POST', '/api/tasks', {
          slug: 'from-page',
          workflow: 'plan-deep',
          briefContent: '# Page Task\nNeeds clarification.\n'
        })
      ).status
    ).toBe(200)

    rec.clearRecorded()
    const pagePlan1 = await send('POST', '/api/tasks/from-page/actions/plan', { wait: true })
    expect(pagePlan1.status).toBe(200)
    const pageRunsBeforePause = [...rec.recorded]
    expect((await send('GET', '/api/tasks/from-page')).json.state.badge).toBe('NEEDS_CLARIFICATION')

    expect(
      (
        await send('POST', '/api/tasks/from-page/clarify', {
          answers: { Q1: 'JSON' },
          continuePlan: false
        })
      ).status
    ).toBe(200)

    rec.clearRecorded()
    const pagePlan2 = await send('POST', '/api/tasks/from-page/actions/plan', { wait: true })
    expect(pagePlan2.status).toBe(200)
    const pageRunsAfterPause = [...rec.recorded]

    expect(formRunsBeforePause).toEqual(pageRunsBeforePause)
    expect(formRunsBeforePause).toHaveLength(1)
    expect(formRunsAfterPause).toHaveLength(9) // 3 planners + 6 peer reviews
    expect(pageRunsAfterPause).toHaveLength(9)
    const summarize = (runs: RecordedRun[]) =>
      runs.map((r) => `${r.provider}:${r.model}:${r.effort}`).sort()
    expect(summarize(formRunsAfterPause)).toEqual(summarize(pageRunsAfterPause))
  })

  it('refuses unknown workflow names with 400 UNKNOWN_WORKFLOW, validNames, and creates no folder', async () => {
    const { send } = await setupServer()

    const bad = await send('POST', '/api/tasks', {
      slug: 'bad-wf',
      workflow: 'nonexistent-wf',
      briefContent: '# Bad\n'
    })
    expect(bad.status).toBe(400)
    expect(bad.json.code).toBe('UNKNOWN_WORKFLOW')
    expect(bad.json.validNames).toEqual(
      expect.arrayContaining(['plan-standard', 'plan-deep', 'full-factory', 'quick-build'])
    )
    expect(fs.existsSync(path.join(repo, 'tasks/bad-wf'))).toBe(false)

    // Unknown preset alias also refused cleanly with no folder
    const badAlias = await send('POST', '/api/tasks', {
      slug: 'bad-alias',
      preset: 'nonexistent-wf',
      briefContent: '# Bad Alias\n'
    })
    expect(badAlias.status).toBe(400)
    expect(badAlias.json.code).toBe('UNKNOWN_WORKFLOW')
    expect(fs.existsSync(path.join(repo, 'tasks/bad-alias'))).toBe(false)

    // Two different values refused
    const diff = await send('POST', '/api/tasks', {
      slug: 'diff-wf',
      workflow: 'plan-deep',
      preset: 'plan-standard',
      briefContent: '# Diff\n'
    })
    expect(diff.status).toBe(400)
    expect(fs.existsSync(path.join(repo, 'tasks/diff-wf'))).toBe(false)

    // Unknown body field refused
    const extra = await send('POST', '/api/tasks', {
      slug: 'extra-field',
      workflow: 'plan-deep',
      bogus: true
    })
    expect(extra.status).toBe(400)
    expect(fs.existsSync(path.join(repo, 'tasks/extra-field'))).toBe(false)
  })

  it('refuses an unavailable workflow with 400 and its reason', async () => {
    const { send } = await setupServer({
      config: {
        version: 1,
        preset: 'plan-standard',
        agents: {
          'claude-opus': {
            provider: 'claude-code',
            model: 'opus',
            family: 'anthropic',
            effort: 'medium'
          },
          'agy-gemini': {
            provider: 'antigravity',
            model: 'gemini-4-neon-medium',
            family: 'google',
            effort: 'medium'
          }
        },
        fallbacks: {
          'claude-opus': ['agy-gemini'],
          'agy-gemini': ['claude-opus']
        }
      }
    })

    // plan-deep needs codex, which was removed from agents
    const res = await send('POST', '/api/tasks', {
      slug: 'unavail-task',
      workflow: 'plan-deep',
      briefContent: '# Unavailable\n'
    })
    expect(res.status).toBe(400)
    expect(typeof res.json.reason).toBe('string')
    expect(res.json.reason).toContain('opencode')
    expect(fs.existsSync(path.join(repo, 'tasks/unavail-task'))).toBe(false)
  })
})

describe('POST /api/tasks/:slug/preview', () => {
  it('handles given workflow, null, preset alias, two different values, no value, _new, and skipClarify', async () => {
    const { send } = await setupServer({ clarifyQuestions: true })

    // 1. Given workflow on a slug that does not exist yet -> works without touching task
    const givenWf = await send('POST', '/api/tasks/does-not-exist/preview', {
      action: 'plan',
      workflow: 'plan-deep'
    })
    expect(givenWf.status).toBe(200)
    expect(givenWf.json.preview.totalPlannedRuns).toBe(10) // 1 clarify + 3 planners + 6 peer reviews
    expect(fs.existsSync(path.join(repo, 'tasks/does-not-exist'))).toBe(false)

    // 2. Given workflow: null on a slug that does not exist yet -> project config (clarify disabled -> 4 runs)
    const givenNull = await send('POST', '/api/tasks/does-not-exist/preview', {
      action: 'plan',
      workflow: null
    })
    expect(givenNull.status).toBe(200)
    expect(givenNull.json.preview.totalPlannedRuns).toBe(4) // 2 planners + 2 reviews
    expect(fs.existsSync(path.join(repo, 'tasks/does-not-exist'))).toBe(false)

    // 3. Preset alias: non-default ('plan-deep') -> 10 runs; default ('plan-standard') -> follows project (4 runs); null -> 4 runs
    const aliasDeep = await send('POST', '/api/tasks/does-not-exist/preview', {
      action: 'plan',
      preset: 'plan-deep'
    })
    expect(aliasDeep.status).toBe(200)
    expect(aliasDeep.json.preview.totalPlannedRuns).toBe(10)

    const aliasDefault = await send('POST', '/api/tasks/does-not-exist/preview', {
      action: 'plan',
      preset: 'plan-standard'
    })
    expect(aliasDefault.status).toBe(200)
    expect(aliasDefault.json.preview.totalPlannedRuns).toBe(4)

    const aliasNull = await send('POST', '/api/tasks/does-not-exist/preview', {
      action: 'plan',
      preset: null
    })
    expect(aliasNull.status).toBe(200)
    expect(aliasNull.json.preview.totalPlannedRuns).toBe(4)

    // 4. Two different values -> refused 400
    const twoDifferent = await send('POST', '/api/tasks/_new/preview', {
      action: 'plan',
      workflow: 'plan-deep',
      preset: 'plan-standard'
    })
    expect(twoDifferent.status).toBe(400)

    const nullVsName = await send('POST', '/api/tasks/_new/preview', {
      action: 'plan',
      workflow: null,
      preset: 'plan-standard'
    })
    expect(nullVsName.status).toBe(400)

    // 5. _new with no value -> uses project config (4 runs)
    const newNoValue = await send('POST', '/api/tasks/_new/preview', {
      action: 'plan'
    })
    expect(newNoValue.status).toBe(200)
    expect(newNoValue.json.preview.totalPlannedRuns).toBe(4)

    // 6. Existing task with no value -> uses task config (plan-deep -> 10 runs), and respects skipClarify after answers
    expect(
      (
        await send('POST', '/api/tasks', {
          slug: 'deep-preview',
          workflow: 'plan-deep',
          briefContent: '# Preview Task\n'
        })
      ).status
    ).toBe(200)

    const beforeClarify = await send('POST', '/api/tasks/deep-preview/preview', {
      action: 'plan'
    })
    expect(beforeClarify.status).toBe(200)
    expect(beforeClarify.json.preview.totalPlannedRuns).toBe(10)

    // Run plan -> pauses at Clarify, then answer Clarify
    expect(
      (await send('POST', '/api/tasks/deep-preview/actions/plan', { wait: true })).status
    ).toBe(200)
    expect(
      (
        await send('POST', '/api/tasks/deep-preview/clarify', {
          answers: { Q1: 'JSON' },
          continuePlan: false
        })
      ).status
    ).toBe(200)

    const afterClarify = await send('POST', '/api/tasks/deep-preview/preview', {
      action: 'plan'
    })
    expect(afterClarify.status).toBe(200)
    expect(afterClarify.json.preview.totalPlannedRuns).toBe(9) // Clarify skipped!

    // 7. Unknown field refused
    const unknownField = await send('POST', '/api/tasks/_new/preview', {
      action: 'plan',
      unknownKey: 123
    })
    expect(unknownField.status).toBe(400)
  })
})

describe('workflow/preview and actions/set-workflow', () => {
  it('supports preview + set-workflow, and refuses stale token, stale expectedActivity, active operation, and unknown fields', async () => {
    const { send, rec } = await setupServer()

    const created = await send('POST', '/api/tasks', {
      slug: 'wf-change',
      briefContent: '# Change Workflow\n'
    })
    expect(created.status).toBe(200)
    expect(created.json.workflow).toEqual({ choice: null, name: 'plan-standard' })

    // Unknown fields refused in both routes
    expect(
      (
        await send('POST', '/api/tasks/wf-change/workflow/preview', {
          workflow: 'plan-deep',
          extra: true
        })
      ).status
    ).toBe(400)
    expect(
      (
        await send('POST', '/api/tasks/wf-change/actions/set-workflow', {
          workflow: 'plan-deep',
          token: 'abc',
          extra: true
        })
      ).status
    ).toBe(400)

    // Preview change to plan-deep
    const previewRes = await send('POST', '/api/tasks/wf-change/workflow/preview', {
      workflow: 'plan-deep'
    })
    expect(previewRes.status).toBe(200)
    expect(previewRes.json.preview.from.choice).toBeNull()
    expect(previewRes.json.preview.to.choice).toBe('plan-deep')
    const token = previewRes.json.preview.token as string
    expect(typeof token).toBe('string')

    // Stale token -> 409
    const staleToken = await send('POST', '/api/tasks/wf-change/actions/set-workflow', {
      workflow: 'plan-deep',
      token: 'wrong-token'
    })
    expect(staleToken.status).toBe(409)
    expect(staleToken.json.code).toBe('WORKFLOW_CHANGE_STALE_TOKEN')

    // Stale expectedActivity -> 409
    const staleActivity = await send('POST', '/api/tasks/wf-change/actions/set-workflow', {
      workflow: 'plan-deep',
      token,
      expectedActivity: 'stale-activity-token'
    })
    expect(staleActivity.status).toBe(409)
    expect(staleActivity.json.code).toBe('STALE_ACTIVITY')

    // Active operation -> 409
    rec.setHoldNext(true)
    const proposeStart = await send('POST', '/api/tasks/wf-change/actions/propose', {
      agents: ['claude-opus']
    })
    expect(proposeStart.status).toBe(200)
    await rec.waitForHeld(1)

    const duringOp = await send('POST', '/api/tasks/wf-change/actions/set-workflow', {
      workflow: 'plan-deep',
      token
    })
    expect(duringOp.status).toBe(409)
    expect(duringOp.json.code).toBe('ALREADY_RUNNING')

    rec.setHoldNext(false)
    rec.releaseAll()
    await vi.waitFor(
      async () => {
        const d = await send('GET', '/api/tasks/wf-change')
        expect(d.json.activity.operations).toEqual([])
      },
      { timeout: 15_000 }
    )

    // Re-preview after the propose run changed task state, then apply with valid expectedActivity
    const detailBefore = await send('GET', '/api/tasks/wf-change')
    const freshPreview = await send('POST', '/api/tasks/wf-change/workflow/preview', {
      workflow: 'plan-deep'
    })
    expect(freshPreview.status).toBe(200)

    const applied = await send('POST', '/api/tasks/wf-change/actions/set-workflow', {
      workflow: 'plan-deep',
      token: freshPreview.json.preview.token,
      expectedActivity: detailBefore.json.activity.token
    })
    expect(applied.status).toBe(200)
    expect(applied.json.state.badge).not.toBe('RUNNING')
    expect(applied.json.activity.operations).toEqual([])
    expect(applied.json.activity.token).not.toBe(detailBefore.json.activity.token)

    const detailAfter = await send('GET', '/api/tasks/wf-change')
    expect(detailAfter.json.workflow).toEqual({ choice: 'plan-deep', name: 'plan-deep' })
  })

  it('refuses preview and set-workflow when implementation has already started (409)', async () => {
    const { send } = await setupServer()

    // Create an implementation run record for the fixture task SLUG
    const runsDir = path.join(repo, 'tasks', SLUG, 'data', '04-implementation', 'runs')
    fs.mkdirSync(runsDir, { recursive: true })
    fs.writeFileSync(
      path.join(runsDir, 'run-01.json'),
      JSON.stringify({
        version: 1,
        id: 'run-01',
        createdAt: '2026-12-28T00:00:00.000Z',
        branch: `smartflows/impl/${SLUG}`,
        baseSha: 'abc123',
        backend: 'local',
        graphSha256: 'deadbeef'
      })
    )

    const prev = await send('POST', `/api/tasks/${SLUG}/workflow/preview`, {
      workflow: 'plan-deep'
    })
    expect(prev.status).toBe(409)
    expect(prev.json.code).toBe('WORKFLOW_CHANGE_REFUSED')

    const setRes = await send('POST', `/api/tasks/${SLUG}/actions/set-workflow`, {
      workflow: 'plan-deep',
      token: 'any-token'
    })
    expect(setRes.status).toBe(409)
    expect(setRes.json.code).toBe('WORKFLOW_CHANGE_REFUSED')
  })
})

describe('missing workflow and config catalog', () => {
  it('lists and shows a task with a missing workflow, and keeps stop, implementation details and diff usable', async () => {
    const { send } = await setupServer({
      config: {
        version: 1,
        preset: 'plan-standard',
        workflows: {
          'temp-wf': {
            extends: 'full-factory',
            description: 'Temporary custom workflow'
          }
        }
      }
    })

    // Point the fixture task SLUG at temp-wf, then remove temp-wf from smartflows.json
    const prev = await send('POST', `/api/tasks/${SLUG}/workflow/preview`, { workflow: 'temp-wf' })
    expect(prev.status).toBe(200)
    expect(
      (
        await send('POST', `/api/tasks/${SLUG}/actions/set-workflow`, {
          workflow: 'temp-wf',
          token: prev.json.preview.token
        })
      ).status
    ).toBe(200)

    put('smartflows.json', JSON.stringify({ version: 1, preset: 'plan-standard' }, null, 2))

    // List and detail still return 200 with workflow.issue
    const list = await send('GET', '/api/tasks')
    expect(list.status).toBe(200)
    const listed = list.json.tasks.find((t: Json) => t.slug === SLUG)
    expect(listed.workflow).toMatchObject({
      choice: 'temp-wf',
      name: 'temp-wf',
      issue: {
        name: 'temp-wf',
        canChange: true
      }
    })

    const detail = await send('GET', `/api/tasks/${SLUG}`)
    expect(detail.status).toBe(200)
    expect(detail.json.workflow).toEqual(listed.workflow)
    expect(detail.json.state.workflowIssue).toEqual(listed.workflow.issue)

    // Preview without override and implement refuse with 400 UNKNOWN_WORKFLOW
    const prevMissing = await send('POST', `/api/tasks/${SLUG}/preview`, { action: 'implement' })
    expect(prevMissing.status).toBe(400)
    expect(prevMissing.json.code).toBe('UNKNOWN_WORKFLOW')

    const implMissing = await send('POST', `/api/tasks/${SLUG}/actions/implement`, {})
    expect(implMissing.status).toBe(400)
    expect(implMissing.json.code).toBe('UNKNOWN_WORKFLOW')

    // Stop, implementation details, and diff stay usable (do not fail with UNKNOWN_WORKFLOW)
    const stopRes = await send('POST', `/api/tasks/${SLUG}/actions/stop-implementation`, {})
    expect(stopRes.status).toBe(200)

    const implDetail = await send('GET', `/api/tasks/${SLUG}/implementation`)
    expect(implDetail.status).toBe(200)

    const implDiff = await send('GET', `/api/tasks/${SLUG}/implementation/diff?subtask=T01`)
    expect(implDiff.status).not.toBe(400)
    expect(implDiff.json.code).not.toBe('UNKNOWN_WORKFLOW')
  })

  it('returns the workflow catalog in GET and PUT /api/config, including unavailable workflows with their reason', async () => {
    const configWithoutCodex = {
      version: 1,
      preset: 'plan-standard',
      agents: {
        'claude-opus': {
          provider: 'claude-code',
          model: 'opus',
          family: 'anthropic',
          effort: 'medium'
        },
        'agy-gemini': {
          provider: 'antigravity',
          model: 'gemini-4-neon-medium',
          family: 'google',
          effort: 'medium'
        }
      },
      fallbacks: {
        'claude-opus': ['agy-gemini'],
        'agy-gemini': ['claude-opus']
      }
    }

    const { send } = await setupServer({ config: configWithoutCodex })

    const getRes = await send('GET', '/api/config')
    expect(getRes.status).toBe(200)
    expect(Array.isArray(getRes.json.workflows)).toBe(true)
    const deepEntry = getRes.json.workflows.find(
      (w: Json) => w.kind === 'preset' && w.name === 'plan-deep'
    )
    expect(deepEntry).toMatchObject({
      choice: 'plan-deep',
      name: 'plan-deep',
      available: false,
      unavailableReason: expect.stringContaining('opencode')
    })

    const putRes = await send('PUT', '/api/config', { config: configWithoutCodex })
    expect(putRes.status).toBe(200)
    expect(Array.isArray(putRes.json.workflows)).toBe(true)
    const putDeepEntry = putRes.json.workflows.find(
      (w: Json) => w.kind === 'preset' && w.name === 'plan-deep'
    )
    expect(putDeepEntry).toMatchObject({
      choice: 'plan-deep',
      name: 'plan-deep',
      available: false,
      unavailableReason: expect.stringContaining('opencode')
    })
  })
})
