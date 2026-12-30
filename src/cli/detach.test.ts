import { spawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveProjectConfig } from '../engine/configLoader'
import { getProcessStartTime } from '../engine/processIdentity'
import { SmartFlowsEngine } from '../engine/workflows'
import { runCli } from './bin'
import { detachAndWait, hasRegisteredRun, type DetachIo } from './detach'

let tmp: string
let repo: string
let taskDir: string

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-detach-')))
  repo = path.join(tmp, 'repo')
  taskDir = path.join(repo, 'tasks', 'demo')
  fs.mkdirSync(taskDir, { recursive: true })
  vi.stubEnv('SMARTFLOWS_HOME', path.join(tmp, 'home'))
  process.exitCode = undefined
})

afterEach(() => {
  process.exitCode = undefined
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true })
})

const run = (pid: number | undefined, startedAt: number) => ({
  runId: `plan-${startedAt}`,
  command: 'plan',
  startedAt: new Date(startedAt).toISOString(),
  ...(pid === undefined ? {} : { pid })
})

const finished = (pid: number | undefined, startedAt = Date.now()) => ({
  ...run(pid, startedAt),
  finishedAt: new Date(startedAt).toISOString(),
  durationMs: 0,
  status: 'completed'
})

function writeRuntime(dir: string, runtime: { inFlight?: unknown[]; history?: unknown[] }): void {
  fs.mkdirSync(path.join(dir, '.smartflows'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.smartflows', 'runtime.json'), JSON.stringify({ version: 1, ...runtime }))
}

const fakeChild = (pid = 4242) => Object.assign(new EventEmitter(), { pid })

function io(spawnDetached: DetachIo['spawnDetached']) {
  const out: string[] = []
  const warn: string[] = []
  const state = { exitCode: 0 }
  const value: DetachIo = {
    spawnDetached,
    out: (l) => out.push(l),
    warn: (l) => warn.push(l),
    setExitCode: (code) => {
      state.exitCode = code
    },
    pollMs: 5
  }
  return { value, out, warn, state, text: () => out.join('\n') }
}

const detach = (h: ReturnType<typeof io>, timeoutMs?: number) =>
  detachAndWait(h.value, {
    slug: 'demo',
    taskDir,
    name: 'plan',
    waitCommand: 'smartflows wait demo --until-pause',
    isRegistered: (child) => hasRegisteredRun(taskDir, child),
    timeoutMs
  })

describe('hasRegisteredRun', () => {
  const spawnedAt = Date.now()
  const child = { pid: process.pid, spawnedAt }
  const lease = (pid: number, processStartTime: string) => ({ ...run(pid, spawnedAt), pid, processStartTime })

  it('accepts a live lease or a new history entry of the child', () => {
    expect(hasRegisteredRun(taskDir, child)).toBe(false)
    writeRuntime(taskDir, { inFlight: [lease(process.pid, getProcessStartTime(process.pid) ?? '')] })
    expect(hasRegisteredRun(taskDir, child)).toBe(true)
    writeRuntime(taskDir, { history: [finished(process.pid, spawnedAt)] })
    expect(hasRegisteredRun(taskDir, child)).toBe(true)
  })

  it('rejects other processes, a dead lease, an older run with the same PID and entries without a PID', () => {
    writeRuntime(taskDir, {
      inFlight: [lease(process.pid + 1, ''), lease(process.pid, 'Thu Jan  1 00:00:00 1970')],
      history: [finished(process.pid, spawnedAt - 1), finished(process.pid + 1, spawnedAt), finished(undefined, spawnedAt)]
    })
    expect(hasRegisteredRun(taskDir, child)).toBe(false)
    expect(hasRegisteredRun(taskDir, { pid: undefined, spawnedAt })).toBe(false)
  })
})

describe('detachAndWait', () => {
  it('returns once a real child has registered itself, with a private log', async () => {
    let logFile = ''
    const script = `
      const fs = require('node:fs')
      const now = new Date().toISOString()
      const entry = { runId: 'r', command: 'plan', startedAt: now, finishedAt: now, durationMs: 0, status: 'completed', pid: process.pid }
      fs.mkdirSync('.smartflows', { recursive: true })
      fs.writeFileSync('.smartflows/runtime.json', JSON.stringify({ version: 1, history: [entry] }))
    `
    const h = io((file) => {
      logFile = file
      return spawn(process.execPath, ['-e', script], { cwd: taskDir, stdio: 'ignore' })
    })
    await detach(h)
    expect(JSON.parse(h.text())).toMatchObject({
      detached: true,
      slug: 'demo',
      logFile,
      waitCommand: 'smartflows wait demo --until-pause'
    })
    expect(h.warn).toEqual([])
    expect(fs.statSync(logFile).mode & 0o777).toBe(0o600)
    expect(h.state.exitCode).toBe(0)
  })

  it('prints the redacted end of the log and passes on the exit code of a child that ends first', async () => {
    const secret = `ghp_${'a1B2'.repeat(9)}`
    const h = io((logFile) => {
      fs.writeFileSync(logFile, `\u001b[31mError: no login\u0007 ${secret}`)
      const child = fakeChild()
      setImmediate(() => child.emit('exit', 7))
      return child as never
    })
    await detach(h)
    expect(h.state.exitCode).toBe(7)
    expect(h.text()).toContain('Error: no login')
    expect(h.text()).not.toContain(secret)
    expect(h.text()).not.toMatch(/[\u0007\u001b]/)
    expect(h.warn.join()).toContain('already ended')
  })

  it('reports a child that could not be started', async () => {
    const h = io(() => {
      const child = fakeChild()
      setImmediate(() => child.emit('error', new Error('ENOENT')))
      return child as never
    })
    await detach(h)
    expect(h.state.exitCode).toBe(1)
  })

  it('returns with a warning when nothing registers in time', async () => {
    const h = io(() => fakeChild() as never)
    await detach(h, 20)
    expect(h.warn.join()).toContain('has not registered')
    expect(JSON.parse(h.text())).toMatchObject({ detached: true, pid: 4242 })
    expect(h.state.exitCode).toBe(0)
  })
})

describe('--detach on the command line', () => {
  const planning = [
    ['plan', 'demo'],
    ['propose', 'demo'],
    ['review', 'demo', '--target', 'P01', '--agents', 'claude-opus,agy-gemini'],
    ['master', 'demo']
  ]
  const all = [...planning, ['run', 'demo']]

  beforeEach(async () => {
    fs.rmSync(taskDir, { recursive: true })
    vi.spyOn(CliAgentRegistry.prototype, 'detectAll').mockResolvedValue({} as never)
    await new SmartFlowsEngine({ repoRoot: repo }).createTask({ slug: 'demo', briefContent: '# Brief\n' })
  })

  async function cli(args: string[], register = true) {
    const spawned: string[] = []
    const out: string[] = []
    vi.spyOn(console, 'log').mockImplementation((l) => void out.push(String(l)))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    await runCli(['node', 'smartflows', '-C', repo, ...args, '--detach'], {
      spawnDetached: (logFile) => {
        spawned.push(logFile)
        if (register) writeRuntime(taskDir, { history: [finished(4242)] })
        return fakeChild() as never
      },
      pollMs: 5
    })
    return { spawned, out: out.join('\n') }
  }

  it.each(all)('%s waits until the child is registered', async (...args) => {
    const res = await cli(args)
    expect(res.spawned).toHaveLength(1)
    expect(path.dirname(res.spawned[0]!)).toBe(path.join(taskDir, '.smartflows', 'logs'))
    expect(JSON.parse(res.out)).toMatchObject({ detached: true, pid: 4242, slug: 'demo' })
  })

  it.each(all)('%s creates no folder for an unknown task', async (command, _slug, ...rest) => {
    await expect(cli([command!, 'unknown', ...rest])).rejects.toThrow(/unknown/)
    expect(fs.existsSync(path.join(repo, 'tasks', 'unknown'))).toBe(false)
  })

  it.each(planning)('%s still needs the batch confirmation', async (...args) => {
    saveProjectConfig(repo, { version: 1, safety: { confirmBatchAboveRuns: 1 } })
    const tty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY')
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true })
    try {
      await expect(cli(args)).rejects.toThrow(/Pass --yes to confirm/)
      const logs = path.join(taskDir, '.smartflows', 'logs')
      expect(fs.existsSync(logs) ? fs.readdirSync(logs) : []).toEqual([])
      expect((await cli([...args, '--yes'])).spawned).toHaveLength(1)
    } finally {
      if (tty) Object.defineProperty(process.stdin, 'isTTY', tty)
      else delete (process.stdin as { isTTY?: boolean }).isTTY
    }
  })
})
