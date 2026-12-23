import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { z } from 'zod'
import {
  IMPLEMENTATION_RECORD_SCHEMAS,
  ImplementationIndexSchema,
  RecordScopeIdSchema,
  type ImplementationIndex,
  type ImplementationRecordKind,
  type ImplementationRecordOf
} from '../../schemas/implementation'
import { loadManifest, saveManifestUnsafe, withTaskLock } from '../locks'
import { pad2, sha256FileIfExists, sha256Text, writeJsonAtomic } from '../utils'

export const IMPLEMENTATION_DATA_DIR = 'data/04-implementation'
export const IMPLEMENTATION_INDEX_PATH = `${IMPLEMENTATION_DATA_DIR}/index.json`

const KINDS = Object.keys(IMPLEMENTATION_RECORD_SCHEMAS) as ImplementationRecordKind[]

/** Kinds with one directory of their own instead of one directory per scope. */
const FIXED_DIRS: Partial<Record<ImplementationRecordKind, string>> = {
  run: 'runs',
  'run-end': 'runs',
  escalation: 'escalations',
  decision: 'decisions'
}
const RESERVED_SCOPES = new Set(Object.values(FIXED_DIRS))

const ID_PREFIX: Record<ImplementationRecordKind, string> = {
  run: 'run-',
  'run-end': 'run-',
  build: 'build-',
  check: 'check-',
  review: 'review-',
  'findings-ledger': 'findings-ledger-',
  landing: 'landing-',
  gate: 'gate-',
  escalation: 'E',
  decision: 'D'
}

export interface CorruptRecord {
  /** Relative to `data/04-implementation/`. */
  path: string
  /** Null when the file name matches no record kind. */
  kind: ImplementationRecordKind | null
  scopeId: string | null
  number: number | null
  error: string
}

/** Records by kind, ordered by scope and then by number, so the last one is the newest. */
export type ImplementationRecords = {
  [K in ImplementationRecordKind]: ImplementationRecordOf<K>[]
} & { corrupt: CorruptRecord[] }

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** Everything except the fields the store assigns. */
export type RecordDraft<K extends ImplementationRecordKind> = DistributiveOmit<
  z.input<(typeof IMPLEMENTATION_RECORD_SCHEMAS)[K]>,
  'id' | 'version' | 'createdAt'
>

export interface WrittenRecord<K extends ImplementationRecordKind> {
  record: ImplementationRecordOf<K>
  /** Relative to `data/04-implementation/`. */
  path: string
  sha256: string
}

export function createEmptyRecords(): ImplementationRecords {
  return {
    run: [],
    'run-end': [],
    build: [],
    check: [],
    review: [],
    'findings-ledger': [],
    landing: [],
    gate: [],
    escalation: [],
    decision: [],
    corrupt: []
  }
}

export function recordNumber(id: string): number {
  return Number(/\d+/.exec(id)?.[0] ?? 0)
}

/** Path relative to `data/04-implementation/`. */
export function recordRelPath(
  kind: ImplementationRecordKind,
  record: { id: string; scopeId?: string }
): string {
  return `${FIXED_DIRS[kind] ?? record.scopeId}/${record.id}.json`
}

// ── Reading ────────────────────────────────────────────────────────────

function classifyFile(
  dir: string,
  stem: string
): { kind: ImplementationRecordKind; number: number } | null {
  for (const kind of KINDS) {
    if (RESERVED_SCOPES.has(dir) ? FIXED_DIRS[kind] !== dir : FIXED_DIRS[kind]) continue
    const suffix = kind === 'run-end' ? '-end' : ''
    const m = new RegExp(`^${ID_PREFIX[kind]}(\\d{2,})${suffix}$`).exec(stem)
    if (m) return { kind, number: Number(m[1]) }
  }
  return null
}

function readRecord(kind: ImplementationRecordKind, raw: Buffer, dir: string, stem: string) {
  const record = IMPLEMENTATION_RECORD_SCHEMAS[kind].parse(JSON.parse(raw.toString('utf-8')))
  if (record.id !== stem) throw new Error(`Record ID '${record.id}' does not match its file name`)
  if (!FIXED_DIRS[kind] && 'scopeId' in record && record.scopeId !== dir) {
    throw new Error(`Record scope '${record.scopeId}' does not match its directory`)
  }
  if ('runId' in record && kind === 'run-end' && `${record.runId}-end` !== stem) {
    throw new Error(`Record run '${record.runId}' does not match its file name`)
  }
  return record
}

function scanRecords(taskDir: string): {
  records: ImplementationRecords
  index: ImplementationIndex
} {
  const root = path.join(taskDir, IMPLEMENTATION_DATA_DIR)
  const records = createEmptyRecords()
  const index: ImplementationIndex = { version: 1, records: [] }
  if (!fs.existsSync(root)) return { records, index }

  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort()
  for (const dir of dirs) {
    const files = fs
      .readdirSync(path.join(root, dir), { withFileTypes: true })
      .filter((f) => f.isFile() && f.name.endsWith('.json') && !f.name.startsWith('.'))
      .map((f) => {
        const stem = f.name.slice(0, -'.json'.length)
        return { stem, type: classifyFile(dir, stem) }
      })
      .sort(
        (a, b) =>
          (a.type?.number ?? 0) - (b.type?.number ?? 0) ||
          (a.stem < b.stem ? -1 : a.stem > b.stem ? 1 : 0)
      )
    for (const { stem, type } of files) {
      const relPath = `${dir}/${stem}.json`
      const scopeId = RESERVED_SCOPES.has(dir) ? null : dir
      try {
        if (!type) throw new Error('Unrecognised record file name')
        const raw = fs.readFileSync(path.join(root, relPath))
        const record = readRecord(type.kind, raw, dir, stem)
        ;(records[type.kind] as unknown[]).push(record)
        index.records.push({
          kind: type.kind,
          id: record.id,
          ...(scopeId ? { scopeId } : {}),
          path: relPath,
          sha256: sha256Text(raw)
        })
      } catch (err) {
        records.corrupt.push({
          path: relPath,
          kind: type?.kind ?? null,
          scopeId,
          number: type?.number ?? null,
          error:
            err instanceof z.ZodError
              ? err.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; ')
              : err instanceof Error
                ? err.message
                : String(err)
        })
      }
    }
  }
  return { records, index }
}

/** Reads the record files, never the index. Unreadable records are listed in `corrupt`. */
export function loadImplementationRecords(taskDir: string): ImplementationRecords {
  return scanRecords(taskDir).records
}

/**
 * Without the reviews and findings ledgers of builds that a later `initial` build replaced. They
 * judged code that was thrown away, so nobody has to answer them any more.
 */
export function sinceFreshStart<T extends Pick<ImplementationRecords, 'build' | 'review' | 'findings-ledger'>>(
  records: T,
  scopeId: string
): T {
  const start = records.build.findLast((b) => b.scopeId === scopeId && b.cause === 'initial')
  if (!start) return records
  const first = recordNumber(start.id)
  const counts = (r: { scopeId: string; buildId?: string }): boolean =>
    r.scopeId !== scopeId || !r.buildId || recordNumber(r.buildId) >= first
  return {
    ...records,
    review: records.review.filter(counts),
    'findings-ledger': records['findings-ledger'].filter(counts)
  }
}

// ── Index ──────────────────────────────────────────────────────────────

function saveIndexUnsafe(taskDir: string, index: ImplementationIndex): void {
  const indexAbs = path.join(taskDir, IMPLEMENTATION_INDEX_PATH)
  const serialized = `${JSON.stringify(index, null, 2)}\n`
  const sha256 = sha256Text(serialized)
  if (sha256FileIfExists(indexAbs) !== sha256) writeJsonAtomic(indexAbs, index)
  if (!fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))) return
  const manifest = loadManifest(taskDir)
  if (
    manifest.implementation?.sha256 === sha256 &&
    manifest.implementation.indexPath === IMPLEMENTATION_INDEX_PATH
  ) {
    return
  }
  manifest.implementation = { indexPath: IMPLEMENTATION_INDEX_PATH, sha256 }
  saveManifestUnsafe(taskDir, manifest)
}

/** Rebuilds `index.json` and the manifest pointer if they are missing or stale. */
export async function ensureImplementationIndex(taskDir: string): Promise<ImplementationIndex> {
  if (!fs.existsSync(path.join(taskDir, IMPLEMENTATION_DATA_DIR))) {
    return { version: 1, records: [] }
  }
  return withTaskLock(taskDir, () => {
    const index = ImplementationIndexSchema.parse(scanRecords(taskDir).index)
    saveIndexUnsafe(taskDir, index)
    return index
  })
}

// ── Writing ────────────────────────────────────────────────────────────

/** Counts every file with the prefix, so a corrupt record or stray `.md` keeps its number. */
function nextNumber(dirAbs: string, prefix: string): number {
  if (!fs.existsSync(dirAbs)) return 1
  const pattern = new RegExp(`^${prefix}(\\d+)(?!\\d)`)
  const used = fs.readdirSync(dirAbs).map((name) => Number(pattern.exec(name)?.[1] ?? 0))
  return Math.max(0, ...used) + 1
}

/** Creates the file complete or not at all, and fails if it already exists. */
function createFileExclusive(filePath: string, content: string): void {
  const tmpPath = path.join(path.dirname(filePath), `.${randomUUID()}.tmp`)
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', flag: 'wx', mode: 0o644 })
  try {
    fs.linkSync(tmpPath, filePath)
  } catch (err: any) {
    // Some file systems have no hard links.
    if (!['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(err?.code)) throw err
    fs.writeFileSync(filePath, content, { encoding: 'utf-8', flag: 'wx', mode: 0o644 })
  } finally {
    fs.rmSync(tmpPath, { force: true })
  }
}

function draftScope(kind: ImplementationRecordKind, draft: object): string {
  const scope =
    kind === 'run-end'
      ? (draft as { runId?: unknown }).runId
      : FIXED_DIRS[kind]
        ? undefined
        : (draft as { scopeId?: unknown }).scopeId
  return typeof scope === 'string' ? scope : ''
}

async function writeUnsafe<K extends ImplementationRecordKind>(
  taskDir: string,
  kind: K,
  scope: string,
  makeDraft: (id: string) => RecordDraft<K> | Promise<RecordDraft<K>>
): Promise<WrittenRecord<K>> {
  // Fail on a broken manifest now, not after the record exists.
  if (fs.existsSync(path.join(taskDir, 'data', 'manifest.json'))) loadManifest(taskDir)

  const fixedDir = FIXED_DIRS[kind]
  const dir = fixedDir ?? RecordScopeIdSchema.parse(scope)
  if (!fixedDir && RESERVED_SCOPES.has(dir.toLowerCase())) {
    throw new Error(`'${dir}' is reserved and cannot be a record scope`)
  }
  const dirAbs = path.join(taskDir, IMPLEMENTATION_DATA_DIR, dir)
  const prefix = ID_PREFIX[kind]
  const id =
    kind === 'run-end' ? `${scope}-end` : `${prefix}${pad2(nextNumber(dirAbs, prefix))}`

  const draft = await makeDraft(id)
  if (draftScope(kind, draft) !== (fixedDir && kind !== 'run-end' ? '' : scope)) {
    throw new Error(`Draft for ${kind} '${id}' names a different scope than '${scope}'`)
  }
  const record = IMPLEMENTATION_RECORD_SCHEMAS[kind].parse({
    ...draft,
    id,
    version: 1,
    createdAt: new Date().toISOString()
  }) as ImplementationRecordOf<K>

  const content = `${JSON.stringify(record, null, 2)}\n`
  const relPath = `${dir}/${id}.json`
  fs.mkdirSync(dirAbs, { recursive: true })
  try {
    createFileExclusive(path.join(dirAbs, `${id}.json`), content)
  } catch (err: any) {
    if (err?.code !== 'EEXIST') throw err
    throw new Error(`Implementation record ${relPath} already exists and is write-once`)
  }
  saveIndexUnsafe(taskDir, scanRecords(taskDir).index)
  return { record, path: relPath, sha256: sha256Text(content) }
}

/** Allocates the next ID and writes one record. Takes `task.lock`, which is not re-entrant. */
export async function writeImplementationRecord<K extends ImplementationRecordKind>(
  taskDir: string,
  kind: K,
  draft: RecordDraft<K>
): Promise<WrittenRecord<K>> {
  return withTaskLock(taskDir, () => writeImplementationRecordUnsafe(taskDir, kind, draft))
}

/** For callers that already hold `withTaskLock`. */
export async function writeImplementationRecordUnsafe<K extends ImplementationRecordKind>(
  taskDir: string,
  kind: K,
  draft: RecordDraft<K>
): Promise<WrittenRecord<K>> {
  return writeUnsafe(taskDir, kind, draftScope(kind, draft), () => draft)
}

/**
 * For records that contain their own ID, such as a build's checkpoint ref. `makeDraft`
 * runs under `task.lock`, so it must be quick and must not take the lock itself.
 */
export async function writeImplementationRecordWithId<
  K extends 'build' | 'check' | 'review' | 'findings-ledger' | 'landing' | 'gate'
>(
  taskDir: string,
  kind: K,
  scopeId: string,
  makeDraft: (id: string) => RecordDraft<K> | Promise<RecordDraft<K>>
): Promise<WrittenRecord<K>> {
  return withTaskLock(taskDir, () => writeUnsafe(taskDir, kind, scopeId, makeDraft))
}

// ── Redaction ──────────────────────────────────────────────────────────

const REDACTED = '[REDACTED]'
const TRUNCATED = '[… truncated]\n'
const SECRET_NAME =
  '(?:TOKEN|SECRET|PASSWORD|PASSWD|PASSPHRASE|API[_-]?KEY|ACCESS[_-]?KEY|PRIVATE[_-]?KEY|CREDENTIAL)'
// Bounded repeats keep matching linear on hostile build output.
const SECRET_KEY = `(?<![A-Za-z0-9_.-])[A-Za-z0-9_.-]{0,128}${SECRET_NAME}[A-Za-z0-9_.-]{0,128}`
const QUOTED_OR_WORD = `(?:"(?:[^"\\\\\\r\\n]|\\\\.)*"|'(?:[^'\\\\\\r\\n]|\\\\.)*'|[^\\s"']\\S*)`

const REDACTIONS: Array<[RegExp, string]> = [
  [
    /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
    REDACTED
  ],
  [/((?:proxy-)?authorization["']?[ \t]*[:=][ \t]*["']?)[^\r\n"']+/gi, `$1${REDACTED}`],
  [/\b(bearer[ \t]+)[A-Za-z0-9._~+/=-]{6,}/gi, `$1${REDACTED}`],
  [/(:\/\/[^\s/:@"']*:)[^\s/"']+@/g, `$1${REDACTED}@`],
  [/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{12,}/g, REDACTED],
  [/gh[pousr]_[A-Za-z0-9]{16,}/g, REDACTED],
  [/github_pat_[A-Za-z0-9_]{16,}/g, REDACTED],
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA|AROA|AIDA)[A-Z0-9]{16}(?![A-Za-z0-9])/g, REDACTED],
  [/(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{30,}/g, REDACTED],
  [/(?<![A-Za-z0-9])(?:npm_[A-Za-z0-9]{20,}|xox[a-z]-[A-Za-z0-9-]{10,})/g, REDACTED],
  [/(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{5,2048}\.[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]*)?/g, REDACTED],
  [/(aws_(?:secret_access_key|session_token)["']?[ \t]*[:=][ \t]*)\S+/gi, `$1${REDACTED}`],
  // An environment dump: the value may contain spaces, so drop the rest of the line.
  [
    new RegExp(
      `^([ \\t]*(?:export[ \\t]+)?[A-Z0-9_]{0,128}${SECRET_NAME}[A-Z0-9_]{0,128}(?:=|:[ \\t]))[^\\r\\n]+`,
      'gm'
    ),
    `$1${REDACTED}`
  ],
  [new RegExp(`(${SECRET_KEY}=)(?!=)${QUOTED_OR_WORD}`, 'gi'), `$1${REDACTED}`],
  [new RegExp(`("${SECRET_KEY}"[ \\t]*:[ \\t]*)"(?:[^"\\\\]|\\\\.)*"`, 'gi'), `$1"${REDACTED}"`]
]

// Colour codes can sit inside or directly before a token and hide it from the patterns.
const ANSI_ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\))/g

/**
 * Removes credential-looking values, then keeps at most `maxBytes` of the tail.
 * Pass the complete text: a token cut in half before this call may not be recognised.
 */
export function redactAndBound(text: string, maxBytes = 16_384): string {
  let clean = text.replace(ANSI_ESCAPES, '')
  for (const [pattern, replacement] of REDACTIONS) clean = clean.replace(pattern, replacement)

  const bytes = Buffer.from(clean, 'utf-8')
  if (bytes.length <= maxBytes) return bytes.toString('utf-8')
  const markerBytes = Buffer.byteLength(TRUNCATED)
  const marker = maxBytes > markerBytes ? TRUNCATED : ''
  let start = bytes.length - (marker ? maxBytes - markerBytes : Math.max(0, maxBytes))
  while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1
  return marker + bytes.subarray(start).toString('utf-8')
}

// ── Stop request ───────────────────────────────────────────────────────

const StopRequestSchema = z.object({
  version: z.literal(1),
  requestedAt: z.string(),
  by: z.string().optional()
})
export type StopRequest = z.infer<typeof StopRequestSchema>

function stopRequestPath(taskDir: string): string {
  return path.join(taskDir, '.smartflows', 'implement-stop.json')
}

export function writeStopRequest(taskDir: string, by?: string): StopRequest {
  const request: StopRequest = {
    version: 1,
    requestedAt: new Date().toISOString(),
    ...(by ? { by } : {})
  }
  writeJsonAtomic(stopRequestPath(taskDir), request)
  return request
}

/** An unreadable request still means stop. */
export function readStopRequest(taskDir: string): StopRequest | null {
  const filePath = stopRequestPath(taskDir)
  let raw: string
  try {
    raw = fs.readFileSync(filePath, 'utf-8')
  } catch (err: any) {
    if (err?.code === 'ENOENT') return null
    throw err
  }
  try {
    return StopRequestSchema.parse(JSON.parse(raw))
  } catch {
    return { version: 1, requestedAt: new Date(0).toISOString() }
  }
}

export function clearStopRequest(taskDir: string): void {
  fs.rmSync(stopRequestPath(taskDir), { force: true })
}
