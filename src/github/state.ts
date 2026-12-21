import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getSmartFlowsHomeDir, writeJsonAtomic, writeTextAtomic } from '../engine/utils'
import {
  GithubStateSchema,
  PROCESSED_TRIGGERS_CAP,
  type GithubState,
  type IssueRecord,
  type IssueStage,
  type TriggerClassification
} from './types'

export function getGithubStateDir(homeDir = getSmartFlowsHomeDir()): string {
  return path.join(homeDir, 'github')
}

function ensurePrivateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  try {
    fs.chmodSync(dir, 0o700)
  } catch {
    /* ignore */
  }
}

/**
 * Reads or lazily creates `<homeDir>/instance-id` with random UUID and mode `0600`.
 * Never embeds hostnames or paths.
 */
export function getOrCreateInstanceId(homeDir = getSmartFlowsHomeDir()): string {
  const idPath = path.join(homeDir, 'instance-id')
  if (fs.existsSync(idPath)) {
    const existing = fs.readFileSync(idPath, 'utf-8').trim()
    if (existing.length > 0) return existing
  }
  ensurePrivateDir(homeDir)
  const fresh = randomUUID()
  writeTextAtomic(idPath, `${fresh}\n`, 0o600)
  try {
    fs.chmodSync(idPath, 0o600)
  } catch {
    /* ignore */
  }
  return fresh
}

export function pruneProcessedTriggers(
  state: GithubState,
  cap = PROCESSED_TRIGGERS_CAP
): void {
  const keys = Object.keys(state.processedTriggers)
  if (keys.length <= cap) return
  keys.sort((a, b) => {
    const atA = state.processedTriggers[a]?.at ?? ''
    const atB = state.processedTriggers[b]?.at ?? ''
    return atA.localeCompare(atB)
  })
  const dropCount = keys.length - cap
  for (let i = 0; i < dropCount; i++) {
    delete state.processedTriggers[keys[i]!]
  }
}

export function pruneIntakeWindow(state: GithubState, nowMs = Date.now()): void {
  const cutoff = nowMs - 3600_000
  state.intakeTimestamps = state.intakeTimestamps.filter((iso) => {
    const ts = Date.parse(iso)
    return Number.isFinite(ts) && ts > cutoff
  })
}

export interface RecordBatchParams {
  endpoint: 'issueEvents' | 'issueComments'
  classifications: TriggerClassification[]
  newEtag?: string
  newLastId?: number
  seededAt?: string
  nowIso?: string
}

/**
 * Mutates `state` in place to commit trigger outcomes, newly queued issue records,
 * cursor, and ETag together in a single atomic write (§3.4 step 4).
 */
export function recordBatch(state: GithubState, params: RecordBatchParams): void {
  const nowIso = params.nowIso ?? new Date().toISOString()

  for (const item of params.classifications) {
    state.processedTriggers[item.candidate.triggerId] = {
      at: nowIso,
      outcome: item.outcome
    }
    if (item.outcome === 'queued') {
      const issueKey = String(item.candidate.issueNumber)
      if (!state.issues[issueKey]) {
        state.issues[issueKey] = {
          triggerId: item.candidate.triggerId,
          actor: item.candidate.actor,
          stage: 'queued',
          queuedAt: nowIso
        }
      }
    }
  }

  const cursor = state.endpoints[params.endpoint]
  if (params.newEtag !== undefined) {
    cursor.etag = params.newEtag
  }
  if (params.newLastId !== undefined) {
    cursor.lastId = Math.max(cursor.lastId ?? 0, params.newLastId)
  }
  if (params.seededAt !== undefined) {
    cursor.seededAt = params.seededAt
  }

  pruneProcessedTriggers(state)
}

export function setIssueStage(
  state: GithubState,
  issueNumber: number | string,
  stage: IssueStage,
  patch?: Partial<Omit<IssueRecord, 'stage'>>
): IssueRecord | undefined {
  const key = String(issueNumber)
  const rec = state.issues[key]
  if (!rec) return undefined
  Object.assign(rec, patch ?? {}, { stage })
  return rec
}

export class GithubStateStore {
  readonly homeDir: string
  readonly parentRepoId: string
  readonly repo: string
  readonly filePath: string
  private readonly onWarning?: (msg: string) => void
  private queue: Promise<unknown> = Promise.resolve()

  constructor(opts: {
    homeDir?: string
    parentRepoId: string
    repo: string
    onWarning?: (msg: string) => void
  }) {
    this.homeDir = opts.homeDir ?? getSmartFlowsHomeDir()
    this.parentRepoId = opts.parentRepoId
    this.repo = opts.repo
    this.filePath = path.join(getGithubStateDir(this.homeDir), `${this.parentRepoId}.json`)
    this.onWarning = opts.onWarning
  }

  private freshState(instanceId: string): GithubState {
    return {
      version: 1,
      repo: this.repo,
      instanceId,
      endpoints: {
        issueEvents: {},
        issueComments: {}
      },
      processedTriggers: {},
      intakeTimestamps: [],
      issues: {}
    }
  }

  /**
   * Reads host-local state without creating directories or files on disk.
   */
  read(): GithubState {
    const idPath = path.join(this.homeDir, 'instance-id')
    const existingInstanceId = fs.existsSync(idPath)
      ? fs.readFileSync(idPath, 'utf-8').trim() || 'pending'
      : 'pending'

    if (!fs.existsSync(this.filePath)) {
      return this.freshState(existingInstanceId)
    }

    try {
      const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'))
      return GithubStateSchema.parse(raw)
    } catch (err: any) {
      const backupPath = `${this.filePath}.corrupt-${Date.now()}`
      try {
        fs.renameSync(this.filePath, backupPath)
      } catch {
        /* ignore */
      }
      this.onWarning?.(
        `Corrupt GitHub state file backed up to ${path.basename(backupPath)}: ${err?.message ?? String(err)}`
      )
      return this.freshState(existingInstanceId)
    }
  }

  /**
   * Serialized atomic read -> mutate -> validate -> write (`0600`) under an in-process mutex.
   */
  update(mutator: (state: GithubState) => void | Promise<void>): Promise<GithubState> {
    const task = this.queue.then(async () => {
      const instanceId = getOrCreateInstanceId(this.homeDir)
      const state = this.read()
      if (!state.instanceId || state.instanceId === 'pending') {
        state.instanceId = instanceId
      }
      await mutator(state)
      pruneProcessedTriggers(state)
      const validated = GithubStateSchema.parse(state)
      ensurePrivateDir(getGithubStateDir(this.homeDir))
      writeJsonAtomic(this.filePath, validated, 0o600)
      try {
        fs.chmodSync(this.filePath, 0o600)
      } catch {
        /* ignore */
      }
      return validated
    })
    // Keep queue alive even if a mutator throws
    this.queue = task.catch(() => undefined)
    return task
  }

  /**
   * Resolves once all currently queued writes have completed.
   */
  async flush(): Promise<void> {
    await this.queue
  }
}
