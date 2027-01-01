import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  CommandConflictError,
  assertNoLiveMaster,
  assertSameConflict,
  commitMasterPlanWithCas,
  loadLiveRuns,
  loadManifest,
  registerInFlightCommand,
  saveManifestUnsafe,
  type ConflictIdentity
} from './locks'
import { sha256Text, writeJsonAtomic } from './utils'

const HUMAN = '# Plan\n\nHuman edit.\n'

let taskDir: string

const master = () => path.join(taskDir, '02-master-plan.md')

const commit = (expectedTargetSha256: string | null, expectedConflict?: ConflictIdentity) =>
  commitMasterPlanWithCas({
    taskDir,
    expectedTargetSha256,
    expectedConflict,
    briefSha256: 'b',
    newMasterMarkdown: '# Plan\n\nCandidate.\n',
    ledger: { version: 1, updatedAt: 'now', targetMasterSha256: 'x', entries: [] },
    decisions: {
      version: 1,
      updatedAt: 'now',
      targetMasterSha256: 'x',
      executiveSummary: 'Candidate',
      decisions: []
    },
    agentId: 'claude-opus'
  })

/** Every file that a refused commit must leave alone. */
function snapshot(): Record<string, string> {
  const files: Record<string, string> = {}
  for (const rel of fs.readdirSync(taskDir, { recursive: true, encoding: 'utf-8' })) {
    const abs = path.join(taskDir, rel)
    if (rel.endsWith('runtime.json') || !fs.statSync(abs).isFile()) continue
    files[rel] = fs.readFileSync(abs, 'utf-8')
  }
  return files
}

const identity = (): ConflictIdentity => {
  const { detectedAt, candidatePath } = loadManifest(taskDir).conflict!
  return { detectedAt, candidatePath }
}

const editManifest = (edit: (m: ReturnType<typeof loadManifest>) => void) => {
  const manifest = loadManifest(taskDir)
  edit(manifest)
  saveManifestUnsafe(taskDir, manifest)
}

beforeEach(async () => {
  taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-conflict-'))
  fs.writeFileSync(master(), HUMAN)
  writeJsonAtomic(path.join(taskDir, 'data', 'manifest.json'), {
    version: 1,
    slug: 'demo',
    createdAt: 'now',
    updatedAt: 'now',
    preset: 'plan-standard',
    brief: { path: '00-task-brief.md', sha256: 'b' },
    proposals: [],
    proposalReviews: [],
    masterReviews: []
  })
  expect((await commit('stale')).status).toBe('conflict')
})

afterEach(() => fs.rmSync(taskDir, { recursive: true, force: true }))

describe('commitMasterPlanWithCas with an expected conflict', () => {
  const refusals: Array<[string, () => Promise<unknown> | void, RegExp]> = [
    ['resolved', () => editManifest((m) => (m.conflict = undefined)), /already resolved/],
    [
      'replaced',
      () => editManifest((m) => (m.conflict!.detectedAt = '2000-01-01T00:00:00.000Z')),
      /newer conflict/
    ],
    [
      'being merged by a live master run',
      async () => void (await registerInFlightCommand({ taskDir, command: 'master' })),
      /'master' run/
    ]
  ]

  it.each(refusals)('writes nothing when the conflict is %s', async (_name, change, message) => {
    const seen = identity()
    await change()
    const before = snapshot()
    // The file still has the expected text, so compare-and-swap alone would let this pass.
    const refused = commit(sha256Text(HUMAN), seen)
    await expect(refused).rejects.toBeInstanceOf(CommandConflictError)
    await expect(refused).rejects.toThrow(message)
    expect(snapshot()).toEqual(before)
  })

  it('is not blocked by the lease of a dead master run', async () => {
    writeJsonAtomic(path.join(taskDir, '.smartflows', 'runtime.json'), {
      version: 1,
      inFlight: [
        {
          runId: 'master-dead',
          command: 'master',
          agents: [],
          inputs: [],
          outputs: [],
          pid: 999_999_999,
          processStartTime: 'gone',
          startedAt: new Date().toISOString()
        }
      ],
      history: []
    })
    expect((await commit(sha256Text(HUMAN), identity())).status).toBe('committed')
    expect(loadManifest(taskDir).conflict).toBeUndefined()
  })

  it('compares detectedAt and candidatePath', () => {
    const manifest = loadManifest(taskDir)
    const seen = identity()
    expect(() => assertSameConflict(manifest, seen)).not.toThrow()
    expect(() => assertSameConflict(manifest, { ...seen, candidatePath: 'x' })).toThrow(CommandConflictError)
    expect(() => assertSameConflict(manifest, { ...seen, detectedAt: 'x' })).toThrow(CommandConflictError)
    expect(() => assertNoLiveMaster(taskDir)).not.toThrow()
  })
})

describe('registerInFlightCommand with an expected conflict', () => {
  it.each([
    ['gone', () => editManifest((m) => (m.conflict = undefined))],
    ['changed', () => editManifest((m) => (m.conflict!.detectedAt = 'later'))]
  ])('records nothing when the conflict is %s', async (_name, change) => {
    const expectedConflict = identity()
    change()
    await expect(
      registerInFlightCommand({ taskDir, command: 'master', expectedConflict })
    ).rejects.toBeInstanceOf(CommandConflictError)
    expect(loadLiveRuns(taskDir)).toEqual([])
  })
})
