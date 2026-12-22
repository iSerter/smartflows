import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createDefaultSandboxRegistry, resolveSandboxBundleDir } from './createRegistry'
import type { ProcessResult, ProcessRunner } from './process'
import type { SandboxSpec } from './types'

const DIGEST = `sha256:${'b'.repeat(64)}`

const ok = (stdout: string): ProcessResult => ({
  status: 'exited',
  exitCode: 0,
  signal: null,
  stdout,
  stderr: '',
  truncated: false,
  durationMs: 1
})

let root: string
let bundleDir: string
let calls: string[][]

/** A healthy Docker daemon. Every other tool is not installed. */
const run: ProcessRunner = async (argv) => {
  calls.push([...argv])
  if (argv[0] !== 'docker') throw Object.assign(new Error('not found'), { code: 'ENOENT' })
  if (argv[1] === 'info') {
    return ok(
      JSON.stringify({
        version: '29.0.1', os: 'linux', cpus: 4, memoryLimit: true, pidsLimit: true, security: []
      })
    )
  }
  return ok(argv[1] === 'image' ? `${DIGEST} arm64\n` : '')
}

const create = (over: Parameters<typeof createDefaultSandboxRegistry>[0] = {}) =>
  createDefaultSandboxRegistry({ homeDir: root, bundleDir, platform: 'linux', run, ...over })

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-create-registry-'))
  bundleDir = path.join(root, 'bundles')
  fs.mkdirSync(bundleDir)
  for (const name of ['guest-runner.mjs', 'egress-proxy.mjs']) {
    fs.writeFileSync(path.join(bundleDir, name), '')
  }
  calls = []
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

describe('createDefaultSandboxRegistry', () => {
  it('registers the production drivers and no fake', () => {
    expect(create().driverIds.sort()).toEqual(['bwrap', 'docker', 'relayrunner', 'tart', 'unsafe-local'])
  })

  it('probes the configured image', async () => {
    const readiness = await create({ config: { image: 'my/guest:1', maxConcurrent: 1 } }).probe('docker')
    expect(readiness).toMatchObject({ available: true, imageDigest: DIGEST, architecture: 'arm64' })
    expect(calls.find((c) => c[1] === 'image')?.at(-1)).toBe('my/guest:1')
  })

  it('never reports Bubblewrap or RelayRunner as available', async () => {
    const registry = create()
    for (const id of ['bwrap', 'relayrunner'] as const) {
      expect(await registry.probe(id)).toMatchObject({ available: false, remediation: expect.any(String) })
    }
  })

  it('keeps unsafe-local behind both opt-ins', async () => {
    const registry = create()
    const select = (allowUnsafeLocal: boolean, override?: 'unsafe-local') =>
      registry.select({ config: { backend: 'unsafe-local', allowUnsafeLocal }, override })
    expect((await select(true)).ok).toBe(false)
    expect((await select(false, 'unsafe-local')).ok).toBe(false)
    expect(await select(true, 'unsafe-local')).toMatchObject({ ok: true, unsandboxed: true })
  })

  it('explains a missing bundle without starting any tool, but still reaps', async () => {
    fs.rmSync(path.join(bundleDir, 'guest-runner.mjs'))
    const registry = create({ isOwnerAlive: () => false })
    for (const id of ['docker', 'tart', 'unsafe-local'] as const) {
      expect(await registry.probe(id)).toEqual({
        available: false,
        detail: "The sandbox bundle 'guest-runner.mjs' is missing from this installation.",
        remediation: expect.stringContaining('pnpm build:node')
      })
    }
    expect(calls).toEqual([])

    registry.ownership.claim({ sessionId: 'dead', runId: 'r', driverId: 'docker' })
    registry.ownership.addResource('dead', { kind: 'container', name: 'sf-dead' })
    expect((await registry.reapOrphans()).reaped).toEqual(['sf-dead'])
    expect(registry.ownership.get('dead')).toBeNull()
  })

  it('needs the proxy bundle for Docker only, also when a session opens', async () => {
    const registry = create()
    const selection = await registry.select({ config: { backend: 'docker', allowUnsafeLocal: false } })
    fs.rmSync(path.join(bundleDir, 'egress-proxy.mjs'))
    const spec: SandboxSpec = {
      runId: 'r', sessionId: 's1', phase: 'checks', treePath: root, treeAccess: 'read-write',
      readOnlyMounts: [], network: { kind: 'none' },
      resources: { cpus: 1, memoryMb: 512, pids: 64 }, timeoutMs: 1000, image: null
    }
    await expect(registry.open(selection, spec)).rejects.toMatchObject({
      reason: 'sandbox-unavailable',
      detail: expect.stringContaining('egress-proxy.mjs')
    })
    expect((await registry.probe('tart')).detail).not.toContain('bundle')
  })
})

describe('resolveSandboxBundleDir', () => {
  it.each([
    ['dist', 'dist/sandbox'],
    ['dist/cli', 'dist/sandbox'],
    ['src/sandbox', 'dist/sandbox']
  ])('finds the bundles from %s', (from, expected) => {
    const target = path.join(root, expected)
    fs.mkdirSync(target, { recursive: true })
    fs.writeFileSync(path.join(target, 'guest-runner.mjs'), '')
    expect(resolveSandboxBundleDir(path.join(root, from))).toBe(target)
  })

  it('names the build output of a source checkout that was never built', () => {
    expect(resolveSandboxBundleDir(path.join(root, 'src/sandbox'))).toBe(path.join(root, 'dist/sandbox'))
  })
})
