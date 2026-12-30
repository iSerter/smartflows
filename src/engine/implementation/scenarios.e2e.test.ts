import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { SubtaskNode } from '../../schemas/artifacts'
import { SLUG as slug, installLandingFixture, put, repo, sh, tmp } from './testing/landingFixture'
import {
  finding,
  hashPrimaryCheckout,
  node,
  planMarkdown,
  revisionSteps,
  setupEngine,
  threeWaves,
  type GuestBuild
} from './testing/fixtures'

installLandingFixture()
// Each test starts hundreds of git processes, which takes long on a busy machine.
vi.setConfig({ testTimeout: 120_000 })

const graphOf = (taskDir: string): SubtaskNode[] =>
  JSON.parse(fs.readFileSync(path.join(taskDir, 'data/03-task-graph.json'), 'utf-8')).subtasks

/** Changes one line of the hot `package.json`, which no subtask owns. */
const setVersion = ({ read, write }: GuestBuild, key: string, value: number): void =>
  write('package.json', read('package.json')!.replace(new RegExp(`"${key}": \\d+`), `"${key}": ${value}`))

describe('acceptance', () => {
  it('goes from an approved plan to a merge, through a repair, a collision and an escalation', async () => {
    const REVISED = planMarkdown('Revised after the escalation.')
    let lintRuns = 0
    const t = await setupEngine({
      autoCommit: true,
      implementation: { checks: ['lint'] },
      shell: (command, spec) => {
        // T01 first leaves out a file that its own check wants.
        if (command === 'verify T01') return fs.existsSync(path.join(spec.treePath, 'src/T01.ts')) ? 0 : 1
        lintRuns += command === 'lint' ? 1 : 0
        return 0
      },
      build: (call) => {
        const { scopeId, attempt, prompt, write } = call
        if (scopeId === 'T01' && attempt === 1) return { summary: 'Forgot it.', noChangeReason: 'I think it is done.' }
        write(`src/${scopeId}.ts`, `${scopeId}\n`)
        if (scopeId === 'T01') expect(prompt).toContain('verify T01')
        if (scopeId === 'T02') setVersion(call, 'a', 2)
        if (scopeId === 'T03') setVersion(call, 'e', 2)
        if (scopeId === 'T04' && attempt === 1) {
          return {
            escalation: {
              findingIds: [], evidence: 'The data model cannot express this.',
              affectedHeadings: ['## Proposed Architecture & Data Flow'],
              proposedPlanDelta: 'Add a second table.'
            }
          }
        }
      },
      host: [
        ...revisionSteps(REVISED),
        {
          match: { promptIncludes: 'Amend the DAG' },
          output: {
            changed: [node('T04', 2, ['T02', 'T03'], { specMarkdown: 'Use a second table.' })],
            added: [], removedIds: [], unchangedIds: [], sizeJustification: '', manualWork: []
          }
        }
      ]
    })
    put('src/a.ts', 'my unfinished edit\n')
    put('notes.txt', 'my untracked file\n')
    const before = hashPrimaryCheckout()

    const first = await t.engine.runImplement({ slug })
    expect(first).toMatchObject({
      outcome: 'escalated', escalations: [{ scopeId: 'T04' }], state: { badge: 'PLAN_INVALIDATED' }
    })
    expect(first.state.implementation!.landedSubtaskIds).toEqual(['T01', 'T02', 'T03'])
    expect(t.records().build.find((b) => b.scopeId === 'T01' && b.cause === 'check-repair')).toBeTruthy()
    // The second of the two landings had to combine both edits and pass its checks again.
    // Either one can be second: T02 and T03 build in parallel, and the first to finish lands first.
    const rebased = t.records().landing.filter((l) => l.rebased).map((l) => l.scopeId)
    expect(rebased).toHaveLength(1)
    expect(['T02', 'T03']).toContain(rebased[0])
    expect(sh(['show', 'smartflows/demo:package.json'])).toMatch(/"a": 2,[\s\S]*"e": 2/)
    expect(lintRuns).toBeGreaterThan(0)
    expect(hashPrimaryCheckout()).toBe(before)

    const head = sh(['rev-parse', 'HEAD'])
    await t.engine.runMaster({ slug, fromEscalation: true })
    await t.engine.runApprove({ slug, split: true })
    // `autoCommit` lets planning commit its own files, and only those.
    const committed = sh(['diff', '--name-only', head, 'HEAD']).split('\n')
    expect(committed.every((f) => f.startsWith(`tasks/${slug}/`))).toBe(true)
    const beforeResume = hashPrimaryCheckout()
    const landed = t.records().landing.map((l) => l.commitSha)
    t.log.length = 0
    const done = await t.engine.runImplement({ slug, resume: true })
    expect(done).toMatchObject({ outcome: 'ready-to-merge', state: { badge: 'READY_TO_MERGE' } })
    expect(t.builds()).toEqual(['T04'])
    expect(t.records().landing.map((l) => l.commitSha)).toEqual(expect.arrayContaining(landed))
    expect(hashPrimaryCheckout()).toBe(beforeResume)
    expect(t.host.calls.every((c) => c.mode === 'read-only')).toBe(true)

    // A human merges in another clone.
    const clone = path.join(tmp, 'clone')
    sh(['clone', '-q', repo, clone])
    sh(['config', 'user.name', 'H'], clone)
    sh(['config', 'user.email', 'h@localhost'], clone)
    sh(['fetch', '-q', 'origin', done.branch!], clone)
    expect(sh(['rev-parse', 'FETCH_HEAD'], clone)).toBe(done.tipSha)
    sh(['merge', '-q', '--no-ff', '--no-edit', done.tipSha!], clone)
    for (const id of ['T01', 'T02', 'T03', 'T04']) {
      expect(fs.readFileSync(path.join(clone, `src/${id}.ts`), 'utf-8')).toBe(`${id}\n`)
    }
  })
})

describe('record files', () => {
  it('names the spec, the findings ledger and the commit trailer after their new terms', async () => {
    const contexts = new Set<string>()
    const look = ({ spec }: Pick<GuestBuild, 'spec'>): void => {
      const context = spec.readOnlyMounts.find((m) => m.name === 'context')!.hostPath
      for (const file of fs.readdirSync(context)) contexts.add(file)
    }
    const t = await setupEngine({
      subtasks: [node('T01', 0)],
      build: (call) => {
        look(call)
        call.write('src/T01.ts', 'T01\n')
      },
      review: (call) => {
        look(call)
        return call.scopeId === 'T01' && call.attempt === 1 ? [finding('F-1', 'src/T01.ts')] : []
      }
    })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    const files = fs.readdirSync(path.join(t.taskDir, 'data/04-implementation/T01'))
    expect(files.filter((f) => f.includes('ledger'))).toEqual(['findings-ledger-01.json'])
    expect(t.records()['findings-ledger']).toMatchObject([
      { id: 'findings-ledger-01', scopeId: 'T01', entries: [{ resolution: 'fixed' }] }
    ])
    expect([...contexts]).toEqual(expect.arrayContaining(['subtask-spec.md', 'findings-ledger.json']))
    expect(contexts).not.toContain('task-spec.md')
    const body = sh(['log', '-1', '--format=%B', 'smartflows/demo'])
    expect(body).toMatch(/^SmartFlows-Subtask: T01$/m)
    expect(body).not.toContain('SmartFlows-Task')
  })
})

describe('primary checkout', () => {
  it.each([false, true])('stays the same after an error and a cancel (remote: %s)', async (remote) => {
    let mode: 'crash' | 'cancel' = 'crash'
    const t = await setupEngine({
      autoCommit: true,
      build: () => {
        if (mode === 'crash') throw new Error('the container vanished')
        t.engine.cancelTaskRuns(slug)
      }
    })
    if (remote) {
      sh(['init', '-q', '--bare', path.join(tmp, 'origin.git')], tmp)
      sh(['remote', 'add', 'origin', path.join(tmp, 'origin.git')])
      sh(['push', '-q', 'origin', 'main'])
    }
    put('src/a.ts', 'staged\n')
    sh(['add', 'src/a.ts'])
    put('src/a.ts', 'and edited again\n')
    const before = hashPrimaryCheckout()
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'paused', runId: 'run-01' })
    mode = 'cancel'
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'cancelled' })
    expect(hashPrimaryCheckout()).toBe(before)
    expect((await t.engine.getTaskStatus(slug)).taskDir).toBe(t.taskDir)
    if (remote) expect(sh(['ls-remote', '--heads', 'origin'])).not.toContain('smartflows')
  })
})

describe('hot files', () => {
  it('pauses on a real conflict and recovers with a fresh build', async () => {
    const t = await setupEngine({
      subtasks: threeWaves().slice(0, 3),
      build: (call) => {
        call.write(`src/${call.scopeId}.ts`, `${call.scopeId}\n`)
        if (call.scopeId === 'T02') setVersion(call, 'c', 2)
        if (call.scopeId === 'T03') setVersion(call, 'c', 3)
      }
    })
    const paused = await t.engine.runImplement({ slug })
    expect(paused).toMatchObject({
      outcome: 'paused',
      reasons: [{ reason: 'rebase-conflict', message: expect.stringContaining('package.json') }]
    })
    // T02 and T03 build in parallel. The first to finish lands, and the other one conflicts.
    const conflicted = paused.reasons[0]!.scopeId!
    expect(['T02', 'T03']).toContain(conflicted)
    expect(await t.engine.runImplement({ slug, subtaskId: conflicted })).toMatchObject({
      reasons: [{ reason: 'rebase-conflict' }]
    })
    expect(t.builds()).toEqual(expect.arrayContaining(['T01', 'T02', 'T03']))
    expect(t.builds()).toHaveLength(3)
    await t.engine.runImplement({ slug, subtaskId: conflicted, fresh: true })
    expect(await t.engine.runImplement({ slug })).toMatchObject({ outcome: 'ready-to-merge' })
    expect(sh(['show', 'smartflows/demo:package.json'])).toContain(`"c": ${conflicted === 'T02' ? 2 : 3}`)
  })
})

describe('amend', () => {
  const reword = (t: SubtaskNode): SubtaskNode => ({ ...t, title: `Better ${t.title}`, specMarkdown: 'Better.' })

  it.each(['split', 'approve --split'])('%s never changes landed subtasks', async (route) => {
    const subtasks = threeWaves()
    const everything = { changed: subtasks.map(reword), added: [], removedIds: [], unchangedIds: [], sizeJustification: '', manualWork: [] }
    const unlanded = { ...everything, changed: subtasks.slice(1).map(reword) }
    const t = await setupEngine({
      host: [
        { match: { promptIncludes: 'Your previous answer was rejected' }, output: unlanded },
        { match: { promptIncludes: 'Amend the DAG' }, output: everything, repeat: true },
        ...revisionSteps(planMarkdown('Better.'))
      ]
    })
    await t.engine.runImplement({ slug, wave: 0 })
    const [landed] = graphOf(t.taskDir)
    if (route === 'split') {
      await t.engine.runSplit({ slug })
    } else {
      await t.engine.runMaster({ slug })
      await t.engine.runApprove({ slug, split: true })
    }
    const after = graphOf(t.taskDir)
    expect(after[0]).toEqual(landed)
    expect(after.slice(1).every((n) => n.title.startsWith('Better'))).toBe(true)
    expect((await t.engine.getTaskStatus(slug)).state.implementation!.landedSubtaskIds).toEqual(['T01'])
  })
})
