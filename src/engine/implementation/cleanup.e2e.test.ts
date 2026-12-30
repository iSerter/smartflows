import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, expect, it, vi } from 'vitest'
import type { CodeFinding } from '../../schemas/implementation'
import { loadImplementationPreview } from '../../server/implementationRoutes'
import { previewBatchCost } from '../configLoader'
import { currentAcknowledgements } from './candidates'
import { SLUG as slug, installLandingFixture, repo, sh } from './testing/landingFixture'
import {
  finding,
  node,
  setupEngine,
  type EngineFixtureOptions,
  type GuestBuild,
  type GuestReview
} from './testing/fixtures'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 180_000 })

const minor = (id: string, over: Partial<CodeFinding> = {}): CodeFinding => ({
  ...finding(id, 'src/T01.ts'),
  severity: 'MINOR',
  title: `Small ${id}`,
  evidence: `Evidence of ${id}.`,
  ...over
})

const RATIONALE = 'The code already handles this case, as the spec of the subtask asks for it.'

/** Rejects every finding of the prompt. */
function reject({ prompt }: GuestBuild) {
  const json = /Open findings[^\n]*\n+`+json\n([\s\S]*?)\n`{3,}/.exec(prompt)?.[1] ?? '[]'
  const open = JSON.parse(json) as Array<{ id: string; title: string }>
  return {
    noChangeReason: 'Nothing has to change.',
    findingsLedgerEntries: open.map((f) => ({
      findingId: f.id,
      sourceId: f.id,
      kind: 'integration_finding' as const,
      title: f.title,
      resolution: 'rejected_false_positive' as const,
      rationale: RATIONALE
    }))
  }
}

interface Script {
  /** The builder of the clean-up. Default: changes `src/T01.ts`. */
  clean?: (call: GuestBuild) => ReturnType<NonNullable<EngineFixtureOptions['build']>>
  /** Integration reviews after the first one. */
  integration?: (call: GuestReview) => CodeFinding[]
}

/** One subtask whose code review leaves one minor finding. */
function setup(script: Script = {}, opts: EngineFixtureOptions = {}) {
  const prompts: Array<{ phase: string; prompt: string }> = []
  return setupEngine({
    subtasks: [node('T01', 0)],
    build: (call) => {
      prompts.push({ phase: `build:${call.scopeId}`, prompt: call.prompt })
      if (call.scopeId === 'T01') return void call.write('src/T01.ts', 'T01\n')
      if (script.clean) return script.clean(call)
      call.write('src/T01.ts', 'cleaned\n')
    },
    review: (call) => {
      prompts.push({ phase: `review:${call.scopeId}`, prompt: call.prompt })
      if (call.scopeId === 'T01') return call.attempt === 1 ? [minor('F-1')] : []
      return call.attempt === 1 ? [] : (script.integration?.(call) ?? [])
    },
    ...opts
  }).then((t) => ({ ...t, prompts }))
}

type Fixture = Awaited<ReturnType<typeof setup>>

const stateOf = async (t: Fixture) => (await t.engine.getTaskStatus(slug)).state.implementation!
const cleanup = (t: Fixture) => t.engine.runImplement({ slug, cleanup: true })
const promptOf = (t: Fixture, phase: string): string =>
  t.prompts.findLast((p) => p.phase === phase)!.prompt

async function ready(script?: Script, opts?: EngineFixtureOptions): Promise<Fixture> {
  const t = await setup(script, opts)
  expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
  t.log.length = 0
  return t
}

describe('findings list', () => {
  it('lists smaller findings and renders the same bytes each time', async () => {
    const t = await ready()
    const state = await stateOf(t)
    expect(state.minorFindings).toMatchObject([
      { scopeId: 'T01', severity: 'MINOR', title: 'Small F-1', file: 'src/T01.ts', maybeFixed: false }
    ])
    const file = path.join(t.taskDir, '04-implementation.md')
    const text = fs.readFileSync(file, 'utf-8')
    expect(text).toContain('## Open findings')
    await t.engine.runImplement({ slug })
    expect(fs.readFileSync(file, 'utf-8')).toBe(text)
  })

  it('refuses a clean-up without findings, before the task is ready, or with a scope', async () => {
    const t = await setup({}, { review: () => [] })
    await expect(cleanup(t)).rejects.toThrow('ready to merge')
    await t.engine.runImplement({ slug })
    await expect(cleanup(t)).rejects.toThrow('no open findings')
    await expect(t.engine.runImplement({ slug, cleanup: true, wave: 0 })).rejects.toThrow('cannot be combined')
  })
})

describe('clean-up answers', () => {
  it('reviews a no-op clean-up with every integration pass, without running checks again', async () => {
    const t = await ready(
      { clean: reject },
      { implementation: { checks: ['lint'], finalChecks: ['slow'] } }
    )
    const tip = t.tip()
    const result = await cleanup(t)
    expect(result).toMatchObject({ outcome: 'ready-to-merge', tipSha: tip })
    expect(t.log.filter((l) => l !== 'hooks')).toEqual(['build:W0', 'review:W0'])
    expect(t.records().landing.at(-1)).toMatchObject({ scopeId: 'W0', noOp: true })

    const build = promptOf(t, 'build:W0')
    expect(build).toContain('Clean up the smaller findings')
    expect(build).not.toContain('plan_invalidated')
    expect(build).not.toContain('`escalation`')
    const review = promptOf(t, 'review:W0')
    expect(review).toContain('Answered findings')
    expect(review).toContain('"severity": "MINOR"')
    expect(review).toContain('Evidence of F-1.')
    expect((await stateOf(t)).minorFindings).toBeUndefined()
  })

  it('returns a reopened finding to the list', async () => {
    let id = ''
    const t = await ready({
      clean: reject,
      integration: () => [minor('F-9', { reopensFindingId: id })]
    })
    id = (await stateOf(t)).minorFindings![0]!.id
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    expect((await stateOf(t)).minorFindings!.map((f) => f.id)).toContain(id)
  })

  it('keeps the finding IDs through a repair', async () => {
    let failing = false
    const t = await ready(
      {
        clean: (call) => void call.write('src/T01.ts', call.attempt === 1 ? 'broken\n' : 'cleaned\n')
      },
      {
        implementation: { checks: ['lint'] },
        shell: (command, spec) =>
          failing &&
          command === 'lint' &&
          fs.readFileSync(path.join(spec.treePath, 'src/T01.ts'), 'utf-8') === 'broken\n'
            ? 1
            : 0
      }
    )
    failing = true
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    const builds = t.records().build.filter((b) => b.scopeId === 'W0')
    expect(builds.map((b) => b.cause)).toEqual(['integration-fix', 'check-repair'])
    expect(builds.map((b) => b.cleanupFindingIds?.length)).toEqual([1, 1])
    expect(sh(['show', 'smartflows/demo:src/T01.ts'])).toBe('cleaned')
  })
})

describe('clean-up pauses', () => {
  it('stays ready when the builder reports a plan problem, and continues with feedback', async () => {
    const t = await ready({
      clean: (call) => {
        if (call.attempt > 1) return void call.write('src/T01.ts', 'cleaned\n')
        return {
          escalation: {
            findingIds: [], evidence: 'The plan cannot express this.',
            affectedHeadings: [], proposedPlanDelta: 'Change it.'
          }
        }
      }
    })
    const tip = t.tip()
    const milestones: string[] = []
    t.engine.setMilestoneHandler(async (e) => void milestones.push(e.kind))
    const stopped = await cleanup(t)
    expect(stopped).toMatchObject({
      outcome: 'paused',
      reasons: [{ reason: 'review-blocked', scopeId: 'W0' }],
      tipSha: tip
    })
    expect(milestones).toEqual([])
    expect(t.records().escalation).toEqual([])
    expect(t.records()['run-end'].at(-1)).toMatchObject({ outcome: 'paused' })
    expect(stopped.state.badge).toBe('READY_TO_MERGE')
    expect(await stateOf(t)).toMatchObject({
      readyToMerge: true,
      pause: null,
      cleanup: { wave: 0, reason: 'review-blocked', message: expect.stringContaining('cannot express') }
    })

    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    expect(promptOf(t, 'build:W0')).toContain('A clean-up cannot change the plan')
    expect((await stateOf(t)).cleanup).toBeUndefined()
  })

  it('waits for an acceptance of protected paths of the wave', async () => {
    const t = await ready(
      {
        clean: (call) => {
          call.write('.claude/settings.json', '{}\n')
          call.write('src/T01.ts', 'cleaned\n')
        }
      },
      { subtasks: [node('T01', 0, [], { ownedPaths: ['src/T01.ts', '.claude/settings.json'] })] }
    )
    expect(await cleanup(t)).toMatchObject({ outcome: 'paused', reasons: [{ reason: 'protected-path' }] })
    const state = await stateOf(t)
    expect(state.readyToMerge).toBe(true)
    expect(state.waves[0]!.unacknowledgedProtectedPaths).toEqual(['.claude/settings.json'])
    await t.engine.acknowledgeProtectedPaths({ slug, subtaskId: 'W0' })
    t.log.length = 0
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    // The waiting build went on; no second builder ran.
    expect(t.builds()).toEqual([])
  })

  it('pauses after landing like any wave, and names the last verified commit', async () => {
    let red = false
    const t = await ready(
      { clean: (call) => void call.write('src/T01.ts', 'cleaned\n') },
      { implementation: { finalChecks: ['slow'] }, shell: (command) => (red && command === 'slow' ? 1 : 0) }
    )
    const verified = t.tip()
    red = true
    const result = await cleanup(t)
    expect(result.outcome).toBe('paused')
    expect(t.tip()).not.toBe(verified)
    const state = await stateOf(t)
    expect(state).toMatchObject({ readyToMerge: false, lastVerifiedCommitSha: verified })
    expect(state.cleanup).toBeUndefined()
    expect(state.pause).not.toBeNull()
    red = false
    expect(await t.engine.runImplement({ slug, resume: true })).toMatchObject({ outcome: 'ready-to-merge' })
  })
})

describe('clean-up environment', () => {
  it('refuses the configured environment when the build ran in the other one', async () => {
    const t = await setup({
      clean: () => ({
        escalation: {
          findingIds: [], evidence: 'The plan cannot express this.',
          affectedHeadings: [], proposedPlanDelta: 'Change it.'
        }
      })
    })
    await t.engine.allowLocalBuild({ slug })
    expect(await t.engine.runImplement({ slug, sandbox: 'local' })).toMatchObject({
      outcome: 'ready-to-merge'
    })
    const runs = t.records().run.length
    await expect(cleanup(t)).rejects.toThrow('add --sandbox local')
    await expect(
      loadImplementationPreview({
        engine: t.engine, slug, action: 'implement', options: { cleanup: true }
      })
    ).rejects.toThrow('add --sandbox local')
    // Naming the other environment is refused before anything is shown or recorded.
    await expect(
      loadImplementationPreview({
        engine: t.engine, slug, action: 'implement',
        options: { cleanup: true, sandbox: 'docker' }
      })
    ).rejects.toThrow("the request selects 'docker'")
    await expect(
      t.engine.runImplement({ slug, cleanup: true, sandbox: 'docker' })
    ).rejects.toThrow('add --sandbox local')
    expect(t.records().run).toHaveLength(runs)

    const stopped = await t.engine.runImplement({ slug, cleanup: true, sandbox: 'local' })
    expect(stopped).toMatchObject({ outcome: 'paused', reasons: [{ reason: 'review-blocked' }] })
    expect(await stateOf(t)).toMatchObject({
      readyToMerge: true, pause: null, cleanup: { reason: 'review-blocked' }
    })
  })
})

describe('stopped clean-up', () => {
  it('is forgotten after a later run verifies a new commit without a landing', async () => {
    const t = await ready({
      clean: () => ({
        escalation: {
          findingIds: [], evidence: 'The plan cannot express this.',
          affectedHeadings: [], proposedPlanDelta: 'Change it.'
        }
      })
    })
    await cleanup(t)
    expect((await stateOf(t)).cleanup).toBeDefined()
    const clone = path.join(path.dirname(repo), 'clone')
    sh(['clone', '-q', '-b', 'smartflows/demo', repo, clone])
    fs.writeFileSync(path.join(clone, 'src/human.ts'), 'human\n')
    sh(['add', '-A'], clone)
    sh(['-c', 'user.name=H', '-c', 'user.email=h@localhost', 'commit', '-qm', 'more'], clone)
    sh(['push', '-q', 'origin', 'HEAD:smartflows/demo'], clone)
    const landings = t.records().landing.length

    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.records().landing).toHaveLength(landings)
    expect((await stateOf(t)).cleanup).toBeUndefined()
  })
})

describe('clean-up scope', () => {
  it('owns the paths of all subtasks', async () => {
    const t = await ready(
      {},
      {
        subtasks: [node('T01', 0), node('T02', 1, ['T01'])],
        build: (call) => {
          if (call.scopeId === 'W1') return void call.write('src/T01.ts', 'cleaned\n')
          call.write(`src/${call.scopeId}.ts`, `${call.scopeId}\n`)
        }
      }
    )
    expect((await stateOf(t)).minorFindings).toMatchObject([{ scopeId: 'T01' }])
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    expect(sh(['show', 'smartflows/demo:src/T01.ts'])).toBe('cleaned')
    expect(t.log).toContain('review:W1')
  })

  it('never lets a normal fix continue an abandoned clean-up', async () => {
    let broken = false
    const t = await ready(
      {
        clean: (call) => {
          if (!call.prompt.includes('Clean up the smaller findings')) {
            broken = false
            return void call.write('src/T01.ts', 'repaired\n')
          }
          call.write('.claude/settings.json', '{}\n')
        }
      },
      {
        subtasks: [node('T01', 0, [], { ownedPaths: ['src/T01.ts', '.claude/settings.json'] })],
        implementation: { checks: ['lint'] },
        shell: (command) => (broken && command === 'lint' ? 1 : 0)
      }
    )
    expect(await cleanup(t)).toMatchObject({ reasons: [{ reason: 'protected-path' }] })
    // Someone commits to the branch, and the combined result is red.
    const commit = sh(['commit-tree', `${t.tip()}^{tree}`, '-p', t.tip(), '-m', 'by hand'])
    sh(['update-ref', 'refs/heads/smartflows/demo', commit])
    broken = true
    // The same code tree would keep the old pass, so change it.
    const clone = path.join(path.dirname(repo), 'clone')
    sh(['clone', '-q', '-b', 'smartflows/demo', repo, clone])
    fs.writeFileSync(path.join(clone, 'src/human.ts'), 'human\n')
    sh(['add', '-A'], clone)
    sh(['-c', 'user.name=H', '-c', 'user.email=h@localhost', 'commit', '-qm', 'more'], clone)
    sh(['push', '-q', 'origin', 'smartflows/demo'], clone)

    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    const fixes = t.records().build.filter((b) => b.scopeId === 'W0')
    expect(fixes.map((b) => Boolean(b.cleanupFindingIds))).toEqual([true, false])
    // The abandoned clean-up answered nothing.
    expect((await stateOf(t)).minorFindings).toHaveLength(1)
  })

  it('counts the clean-up builder and every integration pass in the preview', async () => {
    const t = await ready()
    const preview = previewBatchCost({
      ...(await loadImplementationPreview({
        engine: t.engine, slug, action: 'implement', options: { cleanup: true }
      })),
      action: 'implement',
      config: (await t.engine.requireTaskConfig(slug)).config
    })
    expect(preview).toMatchObject({
      cleanupFindingCount: 1,
      minRuns: 2,
      builders: [{ scopeId: 'W0' }]
    })
  })
})

describe('acceptances of a wave', () => {
  const at = (minute: number): string => `2026-01-01T00:0${minute}:00.000Z`
  const ack = (subtaskId: string, minute: number) =>
    ({ kind: 'ack-protected-paths', subtaskId, paths: [`p${minute}`], createdAt: at(minute) }) as never

  it('drops those from before its latest landing, and keeps those of subtasks', () => {
    const landing = (scopeId: string) => ({ scopeId, createdAt: at(2) }) as never
    expect(
      currentAcknowledgements({
        decision: [ack('W0', 1), ack('W0', 3), ack('T01', 1)],
        landing: [landing('W0'), landing('T01')]
      })
    ).toEqual([
      { subtaskId: 'W0', path: 'p3' },
      { subtaskId: 'T01', path: 'p1' }
    ])
  })
})

describe('crash points', () => {
  const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href
  const CHILD = fileURLToPath(new URL('./testing/crashChild.ts', import.meta.url))

  function runAndDie(homeDir: string, killAt: string, mode: string): void {
    const child = spawnSync(
      process.execPath,
      ['--import', TSX, CHILD, repo, homeDir, slug, killAt, mode],
      { encoding: 'utf-8', timeout: 90_000 }
    )
    expect({ signal: child.signal, stdout: child.stdout, stderr: child.stderr }).toEqual({
      signal: 'SIGKILL', stdout: '', stderr: ''
    })
  }

  const landed = (t: Fixture) => t.records().landing.filter((l) => l.scopeId === 'W0')

  it('repeats a landing whose commit was only created', async () => {
    const t = await ready()
    runAndDie(t.homeDir, 'commit', 'cleanup')
    expect((await stateOf(t)).readyToMerge).toBe(true)
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).toEqual([])
    expect(landed(t)).toHaveLength(1)
  })

  it('recovers a moved branch, and the old gate no longer counts', async () => {
    const t = await ready()
    runAndDie(t.homeDir, 'ref', 'cleanup')
    expect((await stateOf(t)).readyToMerge).toBe(false)
    expect(await t.engine.runImplement({ slug, resume: true })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(t.builds()).toEqual([])
    expect(landed(t)).toHaveLength(1)
    expect(t.log).toContain('review:W0')
  })

  it('repeats a no-op landing whose record is missing', async () => {
    const t = await ready()
    runAndDie(t.homeDir, 'before:landing', 'cleanup-noop')
    expect((await stateOf(t)).readyToMerge).toBe(true)
    const tip = t.tip()
    expect(await cleanup(t)).toMatchObject({ outcome: 'ready-to-merge', tipSha: tip })
    expect(landed(t)).toMatchObject([{ noOp: true }])
  })
})
