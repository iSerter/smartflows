import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  GithubStateStore,
  getGithubStateDir,
  getOrCreateInstanceId,
  pruneProcessedTriggers,
  recordBatch
} from './state'

describe('GithubStateStore', () => {
  let tmpHome: string

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-gh-state-'))
  })

  afterEach(() => {
    fs.rmSync(tmpHome, { recursive: true, force: true })
  })

  it('read() on an empty home creates no directories or files', () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-1',
      repo: 'owner/repo'
    })
    const state = store.read()
    expect(state.version).toBe(1)
    expect(fs.existsSync(getGithubStateDir(tmpHome))).toBe(false)
    expect(fs.existsSync(path.join(tmpHome, 'instance-id'))).toBe(false)
  })

  it('update() writes state with mode 0600 and dir with mode 0700', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-1',
      repo: 'owner/repo'
    })
    await store.update((s) => {
      s.ghLogin = 'alice'
    })
    const dirMode = fs.statSync(getGithubStateDir(tmpHome)).mode & 0o777
    const fileMode = fs.statSync(store.filePath).mode & 0o777
    const idMode = fs.statSync(path.join(tmpHome, 'instance-id')).mode & 0o777
    expect(dirMode).toBe(0o700)
    expect(fileMode).toBe(0o600)
    expect(idMode).toBe(0o600)
  })

  it('serializes concurrent update() calls with zero lost increments', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-2',
      repo: 'owner/repo'
    })
    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        store.update(async (s) => {
          await new Promise((r) => setTimeout(r, 2))
          s.intakeTimestamps.push(`2026-12-21T00:00:${String(idx).padStart(2, '0')}.000Z`)
        })
      )
    )
    expect(store.read().intakeTimestamps).toHaveLength(12)
  })

  it('backs up a corrupt state file and returns fresh state with warning', () => {
    const warnings: string[] = []
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-3',
      repo: 'owner/repo',
      onWarning: (m) => warnings.push(m)
    })
    fs.mkdirSync(getGithubStateDir(tmpHome), { recursive: true, mode: 0o700 })
    fs.writeFileSync(store.filePath, '{not valid json', 'utf-8')

    const recovered = store.read()
    expect(recovered.version).toBe(1)
    expect(warnings).toHaveLength(1)
    const files = fs.readdirSync(getGithubStateDir(tmpHome))
    expect(files.some((f) => f.includes('.corrupt-'))).toBe(true)
  })

  it('prunes oldest processedTriggers past ring cap', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-4',
      repo: 'owner/repo'
    })
    const state = store.read()
    for (let i = 0; i < 10; i++) {
      state.processedTriggers[`label:${i}`] = {
        at: `2026-12-21T00:00:${String(i).padStart(2, '0')}.000Z`,
        outcome: 'rejected-actor'
      }
    }
    pruneProcessedTriggers(state, 4)
    expect(Object.keys(state.processedTriggers).sort()).toEqual([
      'label:6',
      'label:7',
      'label:8',
      'label:9'
    ])
  })

  it('recordBatch persists outcomes, queued issues, cursor, and ETag atomically', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-5',
      repo: 'owner/repo'
    })
    const updated = await store.update((s) => {
      recordBatch(s, {
        endpoint: 'issueEvents',
        newEtag: 'W/"e1"',
        newLastId: 500,
        classifications: [
          {
            candidate: {
              triggerId: 'label:500',
              kind: 'label',
              sourceId: 500,
              issueNumber: 7,
              actor: 'alice',
              actorType: 'User',
              isPullRequest: false,
              createdAt: '2026-12-21T00:00:00.000Z'
            },
            outcome: 'queued'
          }
        ]
      })
    })
    expect(updated.endpoints.issueEvents.etag).toBe('W/"e1"')
    expect(updated.endpoints.issueEvents.lastId).toBe(500)
    expect(updated.processedTriggers['label:500']?.outcome).toBe('queued')
    expect(updated.issues['7']?.stage).toBe('queued')
  })

  it('generates stable random instanceId that does not embed hostname', () => {
    const id1 = getOrCreateInstanceId(tmpHome)
    const id2 = getOrCreateInstanceId(tmpHome)
    expect(id1).toBe(id2)
    expect(id1).not.toContain(os.hostname())
  })

  it('distinguishes undecided (undefined), follow-project (null), and named workflow on IssueRecord', async () => {
    const store = new GithubStateStore({
      homeDir: tmpHome,
      parentRepoId: 'repo-wf',
      repo: 'owner/repo'
    })

    // Simulate legacy state file without workflow field
    fs.mkdirSync(getGithubStateDir(tmpHome), { recursive: true, mode: 0o700 })
    fs.writeFileSync(
      store.filePath,
      JSON.stringify({
        version: 1,
        repo: 'owner/repo',
        instanceId: 'inst-1',
        endpoints: { issueEvents: {}, issueComments: {} },
        processedTriggers: {},
        intakeTimestamps: [],
        issues: {
          '1': {
            triggerId: 'label:1',
            actor: 'alice',
            stage: 'queued',
            queuedAt: '2026-12-21T00:00:00.000Z'
          }
        }
      }),
      'utf-8'
    )

    expect(store.read().issues['1']?.workflow).toBeUndefined()

    await store.update((s) => {
      s.issues['1']!.workflow = null
      s.issues['2'] = {
        triggerId: 'label:2',
        actor: 'alice',
        stage: 'claimed',
        queuedAt: '2026-12-21T00:01:00.000Z',
        workflow: 'plan-deep'
      }
    })

    const reread = store.read()
    expect(reread.issues['1']?.workflow).toBeNull()
    expect(reread.issues['2']?.workflow).toBe('plan-deep')
  })
})
