import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getProcessStartTime, isProcessOwnerAlive } from '@iserter/cli-agents'
import { z } from 'zod'
import { getSmartFlowsHomeDir } from '../engine/utils'
import type { OwnerCheck, SandboxDriverId, SandboxPhase } from './types'

export const MANAGED_LABEL = 'smartflows.managed'
export const RUN_LABEL = 'smartflows.run'
export const SESSION_LABEL = 'smartflows.session'
export const PHASE_LABEL = 'smartflows.phase'
export const RESOURCE_PREFIX = 'sf-'

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/

export function assertSessionId(sessionId: string): void {
  if (!SESSION_ID.test(sessionId)) {
    throw new Error('A sandbox session ID may only hold letters, digits, ".", "_" and "-"')
  }
}

export function managedLabels(spec: {
  runId: string
  sessionId: string
  phase?: SandboxPhase
}): Record<string, string> {
  return {
    [MANAGED_LABEL]: 'true',
    [RUN_LABEL]: spec.runId,
    [SESSION_LABEL]: spec.sessionId,
    ...(spec.phase ? { [PHASE_LABEL]: spec.phase } : {})
  }
}

/** Deterministic, at most 63 characters, and valid as a container, network and VM name. */
export function sandboxResourceName(sessionId: string, role?: string): string {
  const clean = (s: string, max: number): string =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, max)
      .replace(/^-+|-+$/g, '')
  const hash = createHash('sha256')
    .update(JSON.stringify([sessionId, role ?? null]))
    .digest('hex')
    .slice(0, 12)
  const parts = [clean(sessionId, 28), hash, role ? clean(role, 16) : '']
  return `${RESOURCE_PREFIX}${parts.filter(Boolean).join('-')}`
}

const OwnedResourceSchema = z.object({
  /** Driver-defined, such as `container`, `network`, `proxy`, `vm` or `directory`. */
  kind: z.string().min(1),
  name: z.string().min(1)
})
export type OwnedResource = z.infer<typeof OwnedResourceSchema>

const OwnerRecordSchema = z.object({
  version: z.literal(1),
  sessionId: z.string().regex(SESSION_ID),
  runId: z.string(),
  driverId: z
    .enum(['docker', 'tart', 'fake', 'local', 'unsafe-local', 'bwrap', 'relayrunner'])
    .transform((id) => (id === 'unsafe-local' ? 'local' : id)),
  pid: z.number().int().positive(),
  processStartTime: z.string(),
  createdAt: z.string(),
  /** Teardown failed, so the owner gave up and anyone may reap, even while it lives. */
  abandoned: z.boolean(),
  resources: z.array(OwnedResourceSchema)
})
export type OwnerRecord = z.infer<typeof OwnerRecordSchema>

export interface SandboxOwnershipOptions {
  /** Defaults to the SmartFlows home directory. */
  homeDir?: string
  pid?: number
  processStartTime?: string
  now?: () => Date
}

/**
 * One private file per session, written before any resource exists. All methods are
 * synchronous so a record can never lag behind the resource it describes.
 */
export class SandboxOwnership {
  readonly dir: string
  private readonly pid: number
  private readonly processStartTime: string
  private readonly now: () => Date

  constructor(opts: SandboxOwnershipOptions = {}) {
    this.dir = path.join(opts.homeDir ?? getSmartFlowsHomeDir(), 'sandbox', 'owners')
    this.pid = opts.pid ?? process.pid
    this.processStartTime = opts.processStartTime ?? getProcessStartTime(this.pid) ?? ''
    this.now = opts.now ?? (() => new Date())
  }

  /** Call before creating anything. Fails if the session already has a record. */
  claim(session: { sessionId: string; runId: string; driverId: SandboxDriverId }): OwnerRecord {
    const record: OwnerRecord = {
      version: 1,
      sessionId: session.sessionId,
      runId: session.runId,
      driverId: session.driverId,
      pid: this.pid,
      processStartTime: this.processStartTime,
      createdAt: this.now().toISOString(),
      abandoned: false,
      resources: []
    }
    const target = this.fileFor(record.sessionId)
    this.ensureDir()
    const tmp = this.writeTemp(record)
    try {
      // Unlike rename, link refuses to replace a record that already exists.
      fs.linkSync(tmp, target)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`Sandbox session '${record.sessionId}' already has an owner record`)
      }
      throw err
    } finally {
      fs.rmSync(tmp, { force: true })
    }
    return record
  }

  /** Call before creating the resource, so a crash in between leaves a trace. */
  addResource(sessionId: string, resource: OwnedResource): void {
    this.update(sessionId, (record) => {
      if (record.resources.some((r) => r.kind === resource.kind && r.name === resource.name)) return
      record.resources.push({ kind: resource.kind, name: resource.name })
    })
  }

  /** Call only after the resource is confirmed gone. */
  removeResource(sessionId: string, resource: OwnedResource): void {
    this.update(sessionId, (record) => {
      record.resources = record.resources.filter(
        (r) => r.kind !== resource.kind || r.name !== resource.name
      )
    })
  }

  markAbandoned(sessionId: string): void {
    this.update(sessionId, (record) => {
      record.abandoned = true
    })
  }

  /** Call only after every resource of the session is gone. */
  release(sessionId: string): void {
    fs.rmSync(this.fileFor(sessionId), { force: true })
  }

  get(sessionId: string): OwnerRecord | null {
    const file = this.fileFor(sessionId)
    return fs.existsSync(file) ? this.read(file) : null
  }

  /** Unreadable records are reported and never treated as orphans. */
  list(): { records: OwnerRecord[]; unreadable: string[] } {
    const records: OwnerRecord[] = []
    const unreadable: string[] = []
    let names: string[]
    try {
      names = fs.readdirSync(this.dir)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { records, unreadable }
      throw err
    }
    for (const name of names.sort()) {
      if (name.startsWith('.') || !name.endsWith('.json')) continue
      const file = path.join(this.dir, name)
      try {
        const record = this.read(file)
        if (`${record.sessionId}.json` !== name) throw new Error('Record does not match its name')
        records.push(record)
      } catch (err) {
        // Released by its owner between the directory listing and the read.
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') unreadable.push(file)
      }
    }
    return { records, unreadable }
  }

  listOrphans(isAlive: OwnerCheck = isProcessOwnerAlive, driverId?: SandboxDriverId): OwnerRecord[] {
    return this.list().records.filter(
      (r) =>
        (driverId === undefined || r.driverId === driverId) &&
        (r.abandoned || !isAlive(r.pid, r.processStartTime))
    )
  }

  private fileFor(sessionId: string): string {
    assertSessionId(sessionId)
    return path.join(this.dir, `${sessionId}.json`)
  }

  private ensureDir(): void {
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 })
    if (!fs.lstatSync(this.dir).isDirectory()) {
      throw new Error(`Sandbox owner directory is not a plain directory: ${this.dir}`)
    }
    fs.chmodSync(this.dir, 0o700)
  }

  private writeTemp(record: OwnerRecord): string {
    const tmp = path.join(this.dir, `.${randomUUID()}.tmp`)
    fs.writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
    return tmp
  }

  private read(file: string): OwnerRecord {
    return OwnerRecordSchema.parse(JSON.parse(fs.readFileSync(file, 'utf-8')))
  }

  private update(sessionId: string, change: (record: OwnerRecord) => void): void {
    const file = this.fileFor(sessionId)
    const record = this.read(file)
    change(record)
    fs.renameSync(this.writeTemp(record), file)
  }
}
