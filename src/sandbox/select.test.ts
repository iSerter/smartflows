import { describe, expect, it } from 'vitest'
import type { SandboxBackend } from '../schemas/config'
import { createBubblewrapDriver, createRelayRunnerDriver, SandboxUnavailableError } from './drivers/unavailable'
import { requireSandbox, selectSandbox } from './select'
import type { SandboxDriverId, SandboxSpec } from './types'

async function select(opts: {
  ready?: SandboxDriverId[]
  backend?: SandboxBackend
  override?: SandboxBackend
  platform?: NodeJS.Platform
}) {
  const probed: SandboxDriverId[] = []
  const selection = await selectSandbox({
    config: { backend: opts.backend ?? 'auto' },
    override: opts.override,
    platform: opts.platform ?? 'darwin',
    probe: async (id) => {
      probed.push(id)
      return opts.ready?.includes(id)
        ? { available: true }
        : { available: false, detail: `${id} is missing.`, remediation: `Install ${id}.` }
    }
  })
  return { selection, probed }
}

describe('selectSandbox', () => {
  const everything: SandboxDriverId[] = ['tart', 'docker', 'fake', 'local', 'bwrap', 'relayrunner']

  it.each<[NodeJS.Platform, SandboxDriverId[], SandboxDriverId | null, SandboxDriverId[]]>([
    ['darwin', everything, 'tart', ['tart']],
    ['darwin', ['docker'], 'docker', ['tart', 'docker']],
    ['darwin', ['fake', 'local', 'bwrap'], null, ['tart', 'docker']],
    ['linux', everything, 'docker', ['docker']],
    ['linux', ['tart', 'fake', 'local'], null, ['docker']],
    ['win32', everything, null, []]
  ])('auto on %s with %j picks %s', async (platform, ready, expected, expectedProbes) => {
    const { selection, probed } = await select({ platform, ready })
    expect(selection.ok ? selection.driverId : null).toBe(expected)
    expect(probed).toEqual(expectedProbes)
    if (!selection.ok) {
      expect(selection.reason).toBe('sandbox-unavailable')
      expect(selection.remediation).not.toBe('')
      expect(() => requireSandbox(selection)).toThrow(SandboxUnavailableError)
    }
  })

  it('does not fall back from an explicit backend', async () => {
    const { selection, probed } = await select({ backend: 'tart', ready: ['docker'] })
    expect(selection).toMatchObject({ ok: false, remediation: 'Install tart.' })
    expect(probed).toEqual(['tart'])
    const override = await select({ backend: 'tart', override: 'docker', ready: ['docker'] })
    expect(override.selection).toMatchObject({ ok: true, driverId: 'docker', unsandboxed: false })
  })

  it('builds on this machine only when asked by name', async () => {
    const ready: SandboxDriverId[] = ['local']
    for (const opts of [{ backend: 'local' }, { backend: 'docker', override: 'local' }] as const) {
      const { selection, probed } = await select({ ...opts, ready })
      expect(selection).toMatchObject({ ok: true, driverId: 'local', unsandboxed: true })
      expect(probed).toEqual(['local'])
    }
    for (const opts of [{ backend: 'docker' }, { backend: 'local', override: 'auto' }] as const) {
      expect((await select({ ...opts, ready })).selection.ok).toBe(false)
    }
  })

  it('explains the local backend when auto finds no sandbox', async () => {
    const { selection } = await select({ ready: [] })
    expect(selection).toMatchObject({ remediation: expect.stringContaining('to `local`') })
  })

  it('treats a throwing probe as unavailable', async () => {
    const selection = await selectSandbox({
      config: { backend: 'docker' },
      platform: 'linux',
      probe: async () => {
        throw new Error('boom')
      }
    })
    expect(selection).toMatchObject({ ok: false, detail: expect.stringContaining('boom') })
  })
})

describe('unavailable drivers', () => {
  it('detects the tool but never opens', async () => {
    const driver = createBubblewrapDriver({
      platform: 'linux',
      run: async () => ({
        status: 'exited',
        exitCode: 0,
        signal: null,
        stdout: 'bubblewrap 0.9.0',
        stderr: '',
        truncated: false,
        durationMs: 1
      })
    })
    expect(await driver.probe()).toMatchObject({ available: false, version: '0.9.0' })
    await expect(driver.open({} as SandboxSpec)).rejects.toThrow(/sandboxing\.md/)
  })

  it('survives a missing tool', async () => {
    const driver = createRelayRunnerDriver({
      platform: 'linux',
      run: async () => {
        throw new Error('ENOENT')
      }
    })
    expect(await driver.probe()).toMatchObject({ available: false })
    await expect(driver.open({} as SandboxSpec)).rejects.toThrow(SandboxUnavailableError)
  })
})
