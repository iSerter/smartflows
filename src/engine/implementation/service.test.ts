import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadLiveRuns, loadManifest, saveManifestUnsafe } from '../locks'
import type { MilestoneEvent } from './contracts'
import { HardenedGit } from './gitPlumbing'
import { SLUG, installLandingFixture, put, sh } from './testing/landingFixture'
import {
  finding,
  hashPrimaryCheckout,
  node,
  setupEngine,
  writeConfig
} from './testing/fixtures'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const slug = SLUG
const own = (id: string): [string, string] => [`src/${id}.ts`, `${id}\n`]

describe('runImplement', () => {
  it('builds the whole graph through the engine and leaves the checkout alone', async () => {
    const t = await setupEngine({ autoCommit: true })
    put('src/a.ts', 'my unfinished edit\n')
    const before = hashPrimaryCheckout()
    expect((await t.engine.getTaskStatus(slug)).state).toMatchObject({
      canImplement: true, nextRunStep: { action: 'implement' }
    })
    const result = await t.engine.runImplement({ slug })
    expect(result).toMatchObject({
      outcome: 'ready-to-merge',
      runId: 'run-01',
      branch: 'smartflows/demo',
      tipSha: t.tip(),
      unsandboxed: false,
      state: { badge: 'READY_TO_MERGE', nextRunStep: { action: 'done' } }
    })
    const builds = t.builds()
    // T02 and T03 are built in parallel, so either of them may start first.
    expect([builds[0], ...builds.slice(1, 3).sort(), ...builds.slice(3)]).toEqual(['T01', 'T02', 'T03', 'T04'])
    // autoCommit is on, but the user's branch must not move.
    expect(hashPrimaryCheckout()).toBe(before)
    expect(t.driver.live.size).toBe(0)
    expect(loadLiveRuns(t.taskDir)).toEqual([])
    expect(fs.readFileSync(path.join(t.taskDir, '04-implementation.md'), 'utf-8')).toContain('Ready to merge')
    expect(t.events.map((e) => e.type)).toEqual(
      expect.arrayContaining(['implementation-updated', 'task-updated', 'agent-run-started'])
    )

    t.log.length = 0
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge', runId: null })
    expect(t.log).toEqual([])
  })

  it('refuses before it starts anything', async () => {
    const t = await setupEngine()
    const refuse = (options: object, message: RegExp) =>
      expect(t.engine.runImplement({ slug, ...options })).rejects.toThrow(message)
    await refuse({ fresh: true }, /needs a subtask ID/)
    await refuse({ builder: 'nobody' }, /Unknown agent 'nobody'/)
    await refuse({ sandbox: 'nothing' }, /Unknown sandbox backend/)
    await refuse({ subtaskId: 'T04' }, /depends on T02, T03/)
    const manifest = loadManifest(t.taskDir)
    manifest.approval!.status = 'APPROVED_AUTO'
    saveManifestUnsafe(t.taskDir, manifest)
    await refuse({}, /A human has to approve/)
    writeConfig({ implementation: { enabled: false } })
    await refuse({}, /`implementation.enabled`/)
    expect(t.log).toEqual([])
    expect(t.records().run).toEqual([])
    expect(loadLiveRuns(t.taskDir)).toEqual([])
    expect(sh(['branch', '--list', 'smartflows/*'])).toBe('')
  })

  it('gives a note to the builder and keeps it', async () => {
    const prompts: string[] = []
    const t = await setupEngine({
      build: ({ scopeId, prompt, write }) => {
        prompts.push(prompt)
        write(...own(scopeId))
      }
    })
    await t.engine.runImplement({ slug, subtaskId: 'T01', note: 'Use the small parser.' })
    expect(prompts[0]).toContain('Use the small parser.')
    const { notes } = JSON.parse(fs.readFileSync(path.join(t.taskDir, 'data/00-notes.json'), 'utf-8'))
    expect(notes).toMatchObject([{ text: 'Use the small parser.', scope: 'scoped', targetIds: ['T01'] }])
  })

  it('stops after the current step, or cancels at once', async () => {
    let action: (() => unknown) | undefined
    const t = await setupEngine({
      build: async ({ scopeId, write, signal }) => {
        write(...own(scopeId))
        await action?.()
        if (signal.aborted) throw new Error('aborted')
      }
    })
    expect(await t.engine.stopImplementation(slug)).toEqual({ stopping: false })
    action = async () => {
      expect((await t.engine.getTaskStatus(slug)).state.badge).toBe('IMPLEMENTING')
      expect(await t.engine.stopImplementation(slug)).toEqual({ stopping: true })
    }
    expect(await t.engine.runImplement({ slug })).toMatchObject({
      outcome: 'paused', reasons: [{ reason: 'stopped' }], state: { badge: 'IMPLEMENTATION_PAUSED' }
    })
    expect(t.records().build).toHaveLength(1)
    expect(t.records().landing).toEqual([])

    // The task is resolved while the second subtask builds. Branches stay.
    action = undefined
    await t.engine.runImplement({ slug, wave: 0 })
    const tip = t.tip()
    action = () => t.engine.setTaskResolution({ slug, status: 'CANCELLED' })
    expect(await t.engine.runImplement({ slug })).toMatchObject({
      outcome: 'cancelled', state: { badge: 'CANCELLED' }
    })
    expect(t.tip()).toBe(tip)
    expect(t.records().landing).toHaveLength(1)
    expect(t.driver.live.size).toBe(0)
  })

  it('cancels the run when one of its agents is cancelled, and shuts down', async () => {
    const t = await setupEngine({
      build: async () => {
        const started = t.events.find((e) => e.type === 'agent-run-started')
        expect(started && t.engine.cancelAgentRun(started.agentRunId)).toBe(true)
      }
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'cancelled' })
    expect(await t.engine.shutdown()).toBe(true)
  })

  it('lets GitHub-style worktree tasks run through the parent', async () => {
    const t = await setupEngine({ worktree: true, subtasks: [node('T01', 0)] })
    const milestones: MilestoneEvent[] = []
    t.engine.setMilestoneHandler(async (event) => {
      milestones.push(event)
    })
    const before = hashPrimaryCheckout()
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(milestones.map((m) => m.kind)).toEqual(['wave-complete', 'ready-to-merge'])
    expect(milestones[0]!.landingLock).toBeDefined()
    expect(t.records().run[0]).toMatchObject({ mode: 'github', branch: 'smartflows/demo' })
    expect(fs.readFileSync(path.join(t.root, 'src/T01.ts'), 'utf-8')).toBe('T01\n')
    expect(sh(['status', '--porcelain', '--', ':!tasks'], t.root)).toBe('')
    expect(hashPrimaryCheckout()).toBe(before)
    expect(await t.engine.getImplementationDiff(slug, 'T01')).toMatchObject({
      diff: expect.stringContaining('+T01'), truncated: false
    })
  })
})

describe('runCheck', () => {
  it('writes a record without any AI run, landing or repair', async () => {
    let red = false
    const t = await setupEngine({ shell: () => (red ? 1 : 0), implementation: { checks: ['lint'] } })
    await expect(t.engine.runCheck({ slug })).rejects.toThrow(/Nothing was built yet/)
    await t.engine.runImplement({ slug, wave: 0 })
    t.log.length = 0
    const tip = t.tip()
    expect(await t.engine.runCheck({ slug, subtaskId: 'T01' })).toMatchObject({
      passed: true, scopeId: 'T01', source: 'integration-tip', commands: ['lint', 'verify T01'],
      recordPath: 'T01/check-02.json', message: null
    })
    red = true
    expect(await t.engine.runCheck({ slug, wave: 0 })).toMatchObject({
      passed: false, scopeId: 'W0', message: expect.stringContaining('`lint`')
    })
    expect(t.log).toEqual(['checks:lint', 'checks:verify T01', 'checks:lint'])
    expect(t.records().check.filter((c) => c.kind === 'manual').map((c) => c.passed)).toEqual([true, false])
    expect(t.tip()).toBe(tip)
    await expect(t.engine.runCheck({ slug, subtaskId: 'T02' })).rejects.toThrow(/no build to check/)
    await expect(t.engine.runCheck({ slug, subtaskId: 'T99' })).rejects.toThrow(/Unknown subtask/)
  })
})

describe('final checks', () => {
  const implementation = { checks: ['lint'], finalChecks: ['slow'] }

  it('records the chosen builder, and runs none for wave 0 or a single subtask', async () => {
    const t = await setupEngine({ implementation })
    await t.engine.runImplement({ slug, wave: 0, builder: 'codex' })
    await t.engine.runImplement({ slug, subtaskId: 'T02' })
    expect(t.records().run.map((r) => r.selection)).toEqual([
      { wave: 0, builder: 'codex' },
      { subtaskId: 'T02' }
    ])
    expect(t.log).not.toContain('checks:slow')
    expect(t.records().check.some((c) => c.final)).toBe(false)
  })

  it('checks the last wave with both lists and the final hash, and no other scope', async () => {
    const t = await setupEngine({ implementation, subtasks: [node('T01', 0), node('T02', 1, ['T01'])] })
    await t.engine.runImplement({ slug, wave: 0 })
    t.log.length = 0
    expect(await t.engine.runCheck({ slug, wave: 1 })).toMatchObject({ commands: ['lint', 'slow'] })
    expect(await t.engine.runCheck({ slug, wave: 0 })).toMatchObject({ commands: ['lint'] })
    expect(await t.engine.runCheck({ slug, subtaskId: 'T01' })).toMatchObject({
      commands: ['lint', 'verify T01']
    })
    const manual = (scopeId: string) =>
      t.records().check.find((c) => c.kind === 'manual' && c.scopeId === scopeId)!
    const [last, first] = [manual('W1'), manual('W0')]
    expect(last).toMatchObject({ scopeId: 'W1', final: true })
    expect(first!.final).toBeUndefined()
    expect(last!.configHash).not.toBe(first!.configHash)
  })
})

describe('human decisions', () => {
  it('continues after protected paths were accepted', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0, [], { ownedPaths: ['AGENTS.md'] })],
      build: ({ write }) => write('AGENTS.md', 'new rules\n')
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ reasons: [{ reason: 'protected-path' }] })
    const accept = (paths?: string[]) => t.engine.acknowledgeProtectedPaths({ slug, subtaskId: 'T01', paths })
    await expect(accept(['CLAUDE.md'])).rejects.toThrow(/Not among them: CLAUDE.md/)
    expect(await accept()).toMatchObject({ decision: { paths: ['AGENTS.md'] } })
    await expect(accept()).rejects.toThrow(/no protected paths/)
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).toEqual(['T01'])
  })

  it('continues after a red baseline was accepted', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      implementation: { checks: ['lint'] },
      shell: (_c, spec) => (fs.existsSync(path.join(spec.treePath, 'src/T01.ts')) ? 0 : 1)
    })
    await expect(t.engine.acknowledgeBaseline({ slug })).rejects.toThrow(/no failed baseline/)
    expect(await t.engine.runImplement({ slug })).toMatchObject({ reasons: [{ reason: 'baseline-red' }] })
    await t.engine.acknowledgeBaseline({ slug })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
  })
})

describe('reads', () => {
  it('costs no git call while a task is only planned', async () => {
    const t = await setupEngine()
    const open = vi.spyOn(HardenedGit, 'open')
    await t.engine.getTaskStatus(slug)
    expect(await t.engine.getImplementation(slug)).toEqual({
      state: null, records: [], findingsLedgerEntries: [], openFindings: [],
      unresolvedAnchorFindingIds: [], openEscalations: []
    })
    expect(open).not.toHaveBeenCalled()
    writeConfig({ implementation: { enabled: false } })
    const { state } = await t.engine.getTaskStatus(slug)
    expect(state).not.toHaveProperty('implementation')
    expect(state).not.toHaveProperty('canImplement')
    expect(state.nextRunStep.action).toBe('done')
    open.mockRestore()
  })

  it('lists findings that block the build, and marks those that point nowhere', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      review: () => [finding('F-1', 'src/T01.ts'), finding('F-2', 'src/nowhere.ts')],
      build: ({ attempt, write }) => {
        write('src/T01.ts', `T01 ${attempt}\n`)
        if (attempt > 1) throw new Error('the container vanished')
      }
    })
    await t.engine.runImplement({ slug })
    const { openFindings, unresolvedAnchorFindingIds } = await t.engine.getImplementation(slug)
    expect(openFindings).toMatchObject([
      { scopeId: 'T01', anchor: { file: 'src/T01.ts' } },
      { scopeId: 'T01', anchor: { file: 'src/nowhere.ts' } }
    ])
    expect(unresolvedAnchorFindingIds).toEqual([openFindings[1]!.id])
  })

  it('returns record summaries, answered findings and a capped diff', async () => {
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      review: ({ scopeId, attempt }) =>
        scopeId === 'T01' && attempt === 1 ? [finding('F-1', 'src/T01.ts')] : [],
      build: ({ attempt, write }) => write('src/T01.ts', `T01 ${attempt}\n`)
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    const detail = await t.engine.getImplementation(slug)
    expect(detail.records[0]).toMatchObject({ kind: 'run', id: 'run-01', path: 'runs/run-01.json' })
    expect(detail.records.map((r) => r.kind)).toEqual(expect.arrayContaining(['build', 'review', 'landing', 'gate']))
    expect(detail.findingsLedgerEntries).toMatchObject([{ scopeId: 'T01', resolution: 'fixed' }])
    expect(detail.openFindings).toEqual([])
    expect(await t.engine.getImplementationDiff(slug, 'T01', 40)).toMatchObject({ truncated: true })
    await expect(t.engine.getImplementationDiff(slug, 'HEAD')).rejects.toThrow(/Unknown subtask/)
  })
})

describe('runUntilPause', () => {
  it('builds only when the caller allows it', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    expect(await t.engine.runUntilPause(slug)).toMatchObject({ paused: false, exitCode: 0 })
    expect(t.log).toEqual([])
    expect(await t.engine.runUntilPause(slug, { allowImplement: true })).toMatchObject({
      paused: false, exitCode: 0, state: { badge: 'READY_TO_MERGE' }
    })
  })
})

describe('builds on this machine', () => {
  const local = { implementation: { sandbox: { backend: 'local' as const } } }
  const paused = { outcome: 'paused', runId: null, reasons: [{ reason: 'local-consent' }] }

  it('waits for a human, remembers the answer, and then builds everything', async () => {
    const t = await setupEngine(local)
    expect(await t.engine.runImplement({ slug })).toMatchObject(paused)
    expect(t.engine.getMissingLocalConsent(slug)).toMatchObject({
      recordable: true, text: expect.stringContaining('without a sandbox')
    })
    expect(t.log).toEqual([])
    expect(t.records().run).toEqual([])

    await t.engine.allowLocalBuild({ slug })
    expect(t.engine.getMissingLocalConsent(slug)).toBeNull()
    const [file] = fs.readdirSync(path.join(t.homeDir, 'local-mode'))
    expect(fs.statSync(path.join(t.homeDir, 'local-mode', file!)).mode & 0o777).toBe(0o600)

    expect(await t.engine.runImplement({ slug })).toMatchObject({
      outcome: 'ready-to-merge', unsandboxed: true
    })
    expect(t.builds()).toEqual(expect.arrayContaining(['T01', 'T02', 'T03', 'T04']))
    expect(new Set(t.driver.specs.map((s) => s.network.kind))).toEqual(new Set(['host']))
    expect(await t.engine.runCheck({ slug, subtaskId: 'T01' })).toMatchObject({ passed: true })
  })

  it('asks for each task from GitHub, also when the project already agreed', async () => {
    const t = await setupEngine({ ...local, worktree: true })
    expect(t.engine.getMissingLocalConsent(slug)?.text).toMatch(/without a sandbox[\s\S]*issue #7/)
    await t.engine.allowLocalBuild({ slug })
    const dir = path.join(t.homeDir, 'local-mode')
    const file = path.join(dir, fs.readdirSync(dir)[0]!)
    const consent = JSON.parse(fs.readFileSync(file, 'utf-8'))
    expect(consent.githubTasks[slug]).toMatchObject({ issueNumber: 7 })

    // The slug now belongs to another issue.
    consent.githubTasks[slug].issueNumber = 6
    fs.writeFileSync(file, JSON.stringify(consent))
    expect(t.engine.getMissingLocalConsent(slug)?.text).toMatch(/^This task comes from GitHub issue #7/)
    expect(await t.engine.runImplement({ slug })).toMatchObject(paused)
    expect(t.log).toEqual([])
  })

  it('needs no consent in a sandbox, and does not run sandbox code here after a switch', async () => {
    const t = await setupEngine({ subtasks: [node('T01', 0)] })
    expect(t.engine.getMissingLocalConsent(slug)).toBeNull()
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    writeConfig(local)
    expect(t.engine.getMissingLocalConsent(slug)?.text).toContain('Earlier builds used fake')
    expect(await t.engine.runCheck({ slug, subtaskId: 'T01' })).toMatchObject({
      passed: false, pause: { reason: 'local-consent' }
    })
  })
})

describe('live activity and keeping awake', () => {
  it('shows what a run does, without writing it into the summary', async () => {
    const seen: unknown[] = []
    const t = await setupEngine({
      build: async ({ scopeId, write }) => {
        const detail = await t.engine.getImplementation(slug)
        const subtask = detail.state!.subtasks.find((s) => s.subtaskId === scopeId)!
        seen.push([subtask.status, subtask.activity?.phase, Boolean(detail.state!.workDir)])
        write(`src/${scopeId}.ts`, `${scopeId}\n`)
      }
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(seen).toEqual(Array.from({ length: 4 }, () => ['in-progress', 'building', true]))
    expect(fs.existsSync(path.join(t.taskDir, '.smartflows/implement-activity.json'))).toBe(false)
    const summary = fs.readFileSync(path.join(t.taskDir, '04-implementation.md'), 'utf-8')
    expect(summary).not.toContain(path.join(t.homeDir, 'work'))
  })

  it('reports a missing sleep inhibitor as a warning and builds anyway', async () => {
    const t = await setupEngine({
      keepAwake: {
        platform: 'darwin',
        launch: () => {
          throw new Error('not found')
        }
      }
    })
    const result = await t.engine.runImplement({ slug })
    expect(result.outcome).toBe('ready-to-merge')
    expect(result.warnings).toContainEqual(expect.stringContaining('may go to sleep'))
  })
})
