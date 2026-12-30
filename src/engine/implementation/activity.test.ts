import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ActivityReporter, overlayActivity } from './activity'
import type { ImplementationState } from './contracts'

let taskDir: string
const file = () => path.join(taskDir, '.smartflows', 'implement-activity.json')
const read = () => JSON.parse(fs.readFileSync(file(), 'utf-8'))

beforeEach(() => {
  taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-activity-'))
})
afterEach(() => fs.rmSync(taskDir, { recursive: true, force: true }))

const state = {
  subtasks: [
    { subtaskId: 'T01', status: 'ready' },
    { subtaskId: 'T02', status: 'ready' },
    { subtaskId: 'T03', status: 'blocked' }
  ],
  waves: [{ wave: 0 }, { wave: 1 }]
} as unknown as ImplementationState

const overlay = (leaseRunId: string) =>
  overlayActivity(state, {
    taskDir,
    leases: [{ command: 'implement', runId: leaseRunId }],
    workDir: '/work'
  })

describe('ActivityReporter', () => {
  it('writes complete snapshots, only when something changes, and removes the file', () => {
    const reporter = new ActivityReporter(taskDir, 'lease')
    reporter.set('T01', 'building', { agentId: 'a', agentRunId: 'r1' })
    reporter.set('T02', 'checking')
    expect(read().items.map((i: { scopeId: string }) => i.scopeId)).toEqual(['T01', 'T02'])

    fs.rmSync(file())
    reporter.set('T01', 'building', { agentId: 'a', agentRunId: 'r1' })
    reporter.clear('T09')
    expect(fs.existsSync(file())).toBe(false)
    reporter.clear('T02')
    expect(read().items).toHaveLength(1)
    reporter.close()
    expect(fs.existsSync(file())).toBe(false)
  })
})

describe('overlayActivity', () => {
  it('shows parallel phases and the last output of the agent, and leaves the input alone', () => {
    const reporter = new ActivityReporter(taskDir, 'lease')
    reporter.set('T01', 'building', { agentId: 'a', agentRunId: 'r1' })
    reporter.set('T02', 'checking')
    reporter.set('W1', 'reviewing')
    const log = path.join(taskDir, '.smartflows', 'logs', 'r1.jsonl')
    fs.mkdirSync(path.dirname(log), { recursive: true })
    fs.writeFileSync(log, '{}\n')

    const shown = overlay('lease')
    expect(shown.workDir).toBe('/work')
    expect(shown.subtasks).toMatchObject([
      {
        status: 'in-progress',
        activity: { phase: 'building', lastActivityAt: fs.statSync(log).mtime.toISOString() }
      },
      { status: 'in-progress', activity: { phase: 'checking' } },
      { status: 'blocked' }
    ])
    expect(shown.waves[1]).toMatchObject({ activity: { phase: 'reviewing' } })
    expect(state.subtasks[0]).toEqual({ subtaskId: 'T01', status: 'ready' })
  })

  it('ignores a file of another run, and one that cannot be read', () => {
    new ActivityReporter(taskDir, 'dead').set('T01', 'building')
    expect(overlay('lease').subtasks).toEqual(state.subtasks)
    fs.writeFileSync(file(), '{')
    expect(overlay('dead').subtasks).toEqual(state.subtasks)
  })
})
