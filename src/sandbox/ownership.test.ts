import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { managedLabels, SandboxOwnership, sandboxResourceName } from './ownership'

let homeDir: string
beforeEach(() => {
  homeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-own-'))
})
afterEach(() => {
  fs.rmSync(homeDir, { recursive: true, force: true })
})

const session = (sessionId: string) => ({ sessionId, runId: 'run', driverId: 'docker' as const })
const container = { kind: 'container', name: 'sf-a' }
const network = { kind: 'network', name: 'sf-a' }

it('keeps private records with several resources per session', () => {
  const owners = new SandboxOwnership({ homeDir, pid: 42, processStartTime: 'then' })
  owners.claim(session('s1'))
  owners.addResource('s1', container)
  owners.addResource('s1', container)
  owners.addResource('s1', network)
  expect(owners.get('s1')).toMatchObject({
    pid: 42,
    processStartTime: 'then',
    abandoned: false,
    resources: [container, network]
  })
  expect(fs.statSync(owners.dir).mode & 0o777).toBe(0o700)
  expect(fs.statSync(path.join(owners.dir, 's1.json')).mode & 0o777).toBe(0o600)
  owners.removeResource('s1', container)
  expect(owners.get('s1')?.resources).toEqual([network])
  owners.release('s1')
  owners.release('s1')
  expect(fs.readdirSync(owners.dir)).toEqual([])
})

it('refuses duplicate sessions, unknown sessions and path tricks', () => {
  const owners = new SandboxOwnership({ homeDir })
  owners.claim(session('s1'))
  expect(() => owners.claim(session('s1'))).toThrow(/already has/)
  expect(() => owners.addResource('s2', container)).toThrow()
  for (const bad of ['', '../x', 'a/b', '.hidden', 'a'.repeat(200)]) {
    expect(() => owners.claim(session(bad)), bad).toThrow(/session ID/)
  }
  expect(fs.readdirSync(owners.dir)).toEqual(['s1.json'])
})

it('lists dead and abandoned owners, and only those', () => {
  const mine = new SandboxOwnership({ homeDir })
  const dead = new SandboxOwnership({ homeDir, pid: 1234, processStartTime: 'x' })
  mine.claim(session('live'))
  mine.claim(session('gave-up'))
  mine.markAbandoned('gave-up')
  dead.claim(session('dead'))
  dead.claim({ ...session('dead-tart'), driverId: 'tart' })
  const isAlive = (pid: number): boolean => pid === process.pid
  const ids = (driver?: 'docker'): string[] =>
    mine.listOrphans(isAlive, driver).map((r) => r.sessionId)
  expect(ids()).toEqual(['dead-tart', 'dead', 'gave-up'])
  expect(ids('docker')).toEqual(['dead', 'gave-up'])
  // The default check uses the real process table.
  expect(mine.listOrphans().map((r) => r.sessionId)).not.toContain('live')
})

it('reports unreadable records instead of reaping them', () => {
  const owners = new SandboxOwnership({ homeDir })
  expect(owners.list()).toEqual({ records: [], unreadable: [] })
  owners.claim(session('s1'))
  fs.copyFileSync(path.join(owners.dir, 's1.json'), path.join(owners.dir, 'other.json'))
  fs.writeFileSync(path.join(owners.dir, 'bad.json'), '{')
  expect(owners.list().unreadable.map((f) => path.basename(f))).toEqual(['bad.json', 'other.json'])
  expect(owners.listOrphans(() => false).map((r) => r.sessionId)).toEqual(['s1'])
})

it('builds safe, distinct names and labels', () => {
  const name = sandboxResourceName('Run_1.Task/T01'.repeat(10), 'proxy')
  expect(name).toMatch(/^sf-[a-z0-9-]+$/)
  expect(name.length).toBeLessThanOrEqual(63)
  expect(sandboxResourceName('a.b')).not.toBe(sandboxResourceName('a-b'))
  expect(sandboxResourceName('a', 'net')).not.toBe(sandboxResourceName('a', 'proxy'))
  expect(managedLabels({ runId: 'r', sessionId: 's', phase: 'build' })).toEqual({
    'smartflows.managed': 'true',
    'smartflows.run': 'r',
    'smartflows.session': 's',
    'smartflows.phase': 'build'
  })
})
