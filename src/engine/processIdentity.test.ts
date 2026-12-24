import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as cliAgents from '@iserter/cli-agents'
import { expect, it, vi } from 'vitest'
import { getProcessStartTime, isProcessOwnerAlive } from './processIdentity'

vi.mock('@iserter/cli-agents', async (load) => {
  const real = await load<typeof cliAgents>()
  return {
    ...real,
    getProcessStartTime: vi.fn(real.getProcessStartTime),
    isProcessOwnerAlive: vi.fn(real.isProcessOwnerAlive)
  }
})

it('looks up this process once, and still notices an earlier one with the same ID', () => {
  const start = getProcessStartTime(process.pid)!
  expect(start).toBeTruthy()
  for (let i = 0; i < 5; i++) expect(getProcessStartTime(process.pid)).toBe(start)
  expect(isProcessOwnerAlive(process.pid, start)).toBe(true)
  expect(isProcessOwnerAlive(process.pid, '')).toBe(true)
  expect(isProcessOwnerAlive(process.pid, 'Thu Jan  1 00:00:00 1970')).toBe(false)
  expect(cliAgents.getProcessStartTime).toHaveBeenCalledTimes(1)
})

it('looks up another process every time', async () => {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
  await once(child, 'spawn')
  const start = getProcessStartTime(child.pid!)!
  expect(isProcessOwnerAlive(child.pid!, start)).toBe(true)
  child.kill('SIGKILL')
  await once(child, 'exit')
  expect(isProcessOwnerAlive(child.pid!, start)).toBe(false)
})
