import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { withKeepAwake, type KeepAwakeLauncher } from './keepAwake'

function fakeLauncher() {
  const child = Object.assign(new EventEmitter(), {
    kill: vi.fn(),
    stdin: Object.assign(new EventEmitter(), { end: vi.fn() })
  })
  const launch = vi.fn<KeepAwakeLauncher>(() => child)
  return { child, launch }
}

describe('withKeepAwake', () => {
  it('runs caffeinate for this process on macOS and ends it with the run', async () => {
    const { child, launch } = fakeLauncher()
    const onWarning = vi.fn()
    const value = await withKeepAwake(
      async () => {
        expect(child.kill).not.toHaveBeenCalled()
        return 7
      },
      { launch, platform: 'darwin', onWarning }
    )
    expect(value).toBe(7)
    expect(launch).toHaveBeenCalledWith(
      '/usr/bin/caffeinate',
      ['-i', '-s', '-w', String(process.pid)],
      { stdin: 'ignore' }
    )
    expect(child.kill).toHaveBeenCalledTimes(1)
    child.emit('exit', null)
    expect(onWarning).not.toHaveBeenCalled()
  })

  it('holds the stdin pipe of cat on Linux until the run ends, also after a failure', async () => {
    const { child, launch } = fakeLauncher()
    const run = withKeepAwake(
      async () => {
        expect(child.stdin.end).not.toHaveBeenCalled()
        throw new Error('boom')
      },
      { launch, platform: 'linux' }
    )
    await expect(run).rejects.toThrow('boom')
    expect(launch).toHaveBeenCalledWith(
      'systemd-inhibit',
      [
        '--what=idle:sleep',
        '--who=SmartFlows',
        '--why=A SmartFlows build is running',
        '--mode=block',
        'cat'
      ],
      { stdin: 'pipe' }
    )
    expect(child.stdin.end).toHaveBeenCalledTimes(1)
  })

  it('warns once for a missing program and an early exit, and still runs', async () => {
    const { child, launch } = fakeLauncher()
    const onWarning = vi.fn()
    const value = await withKeepAwake(
      async () => {
        child.emit('error', new Error('spawn ENOENT'))
        child.emit('exit', 1)
        child.stdin.emit('error', new Error('EPIPE'))
        return 'done'
      },
      { launch, platform: 'linux', onWarning }
    )
    expect(value).toBe('done')
    expect(onWarning).toHaveBeenCalledTimes(1)
    expect(onWarning.mock.calls[0]![0]).toContain('spawn ENOENT')
  })

  it('warns about an early exit', async () => {
    const { child, launch } = fakeLauncher()
    const onWarning = vi.fn()
    await withKeepAwake(async () => child.emit('exit', 1), { launch, platform: 'darwin', onWarning })
    expect(onWarning).toHaveBeenCalledTimes(1)
  })

  it('warns when the launcher throws or the platform is not supported', async () => {
    const onWarning = vi.fn()
    const throwing: KeepAwakeLauncher = () => {
      throw new Error('no such program')
    }
    expect(await withKeepAwake(async () => 1, { launch: throwing, platform: 'darwin', onWarning })).toBe(1)
    const { launch } = fakeLauncher()
    expect(await withKeepAwake(async () => 2, { launch, platform: 'win32', onWarning })).toBe(2)
    expect(launch).not.toHaveBeenCalled()
    expect(onWarning).toHaveBeenCalledTimes(2)
  })
})
