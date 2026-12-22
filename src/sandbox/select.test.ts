import { describe, expect, it } from 'vitest'
import type { SandboxBackend } from '../schemas/config'
import { createBubblewrapDriver, createRelayRunnerDriver, SandboxUnavailableError } from './drivers/unavailable'
import { requireSandbox, selectSandbox, UNSAFE_LOCAL_WARNING } from './select'
import type { SandboxDriverId, SandboxSpec } from './types'

async function select(opts: {
  ready?: SandboxDriverId[]
  backend?: SandboxBackend
  override?: SandboxBackend
  allowUnsafeLocal?: boolean
  platform?: NodeJS.Platform
}) {
  const probed: SandboxDriverId[] = []
  const selection = await selectSandbox({
    config: { backend: opts.backend ?? 'auto', allowUnsafeLocal: opts.allowUnsafeLocal ?? false },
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
  const everything: SandboxDriverId[] = ['tart', 'docker', 'fake', 'unsafe-local', 'bwrap', 'relayrunner']

  it.each<[NodeJS.Platform, SandboxDriverId[], SandboxDriverId | null, SandboxDriverId[]]>([
    ['darwin', everything, 'tart', ['tart']],
    ['darwin', ['docker'], 'docker', ['tart', 'docker']],
    ['darwin', ['fake', 'unsafe-local', 'bwrap'], null, ['tart', 'docker']],
    ['linux', everything, 'docker', ['docker']],
    ['linux', ['tart', 'fake', 'unsafe-local'], null, ['docker']],
    ['win32', everything, null, []]
  ])('auto on %s with %j picks %s', async (platform, ready, expected, expectedProbes) => {
    const { selection, probed } = await select({ platform, ready, allowUnsafeLocal: true })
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
    expect(override.selection).toMatchObject({ ok: true, driverId: 'docker', unsandboxed: false, warnings: [] })
  })

  it.each([
    [{ backend: 'unsafe-local', allowUnsafeLocal: true }, false],
    [{ backend: 'unsafe-local', allowUnsafeLocal: false }, false],
    [{ override: 'unsafe-local', allowUnsafeLocal: false }, false],
    [{ backend: 'unsafe-local', override: 'auto', allowUnsafeLocal: true }, false],
    [{ override: 'unsafe-local', allowUnsafeLocal: true }, true]
  ] as const)('needs both unsafe opt-ins: %j', async (opts, ok) => {
    const { selection } = await select({ ...opts, ready: ['unsafe-local'] })
    expect(selection.ok).toBe(ok)
    if (selection.ok) {
      expect(selection).toMatchObject({ unsandboxed: true, warnings: [UNSAFE_LOCAL_WARNING] })
    }
  })

  it('treats a throwing probe as unavailable', async () => {
    const selection = await selectSandbox({
      config: { backend: 'docker', allowUnsafeLocal: false },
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
