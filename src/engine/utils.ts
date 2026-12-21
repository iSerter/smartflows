import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createTwoFilesPatch } from 'diff'
import type { ZodType } from 'zod'

export function sha256Text(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

export function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath)
  return createHash('sha256').update(buf).digest('hex')
}

export function sha256FileIfExists(filePath: string): string | null {
  if (!fs.existsSync(filePath)) return null
  return sha256File(filePath)
}

export function writeTextAtomic(filePath: string, content: string, mode = 0o644): void {
  const dir = path.dirname(filePath)
  fs.mkdirSync(dir, { recursive: true })
  const tmpPath = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${randomUUID()}.tmp`)
  fs.writeFileSync(tmpPath, content, { encoding: 'utf-8', mode })
  fs.renameSync(tmpPath, filePath)
}

export function writeJsonAtomic(filePath: string, value: unknown, mode = 0o644): string {
  const serialized = `${JSON.stringify(value, null, 2)}\n`
  writeTextAtomic(filePath, serialized, mode)
  return sha256Text(serialized)
}

export function readJsonFile<T>(filePath: string, schema: ZodType<T, any, any>): T {
  const raw = fs.readFileSync(filePath, 'utf-8')
  const parsed = JSON.parse(raw)
  return schema.parse(parsed)
}

export function readJsonIfExists<T>(filePath: string, schema: ZodType<T, any, any>): T | null {
  if (!fs.existsSync(filePath)) return null
  return readJsonFile(filePath, schema)
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

export function formatSuggestionId(index1: number): string {
  return `S${pad2(index1)}`
}

export function formatNoteId(index1: number): string {
  return `NOTE-${pad2(index1)}`
}

export function parseSuggestionNumber(id: string): number {
  const m = /^S(\d+)$/i.exec(id.trim())
  if (!m) throw new Error(`Invalid suggestion ID '${id}' (expected S01..SNN)`)
  return parseInt(m[1]!, 10)
}

export function getSmartFlowsHomeDir(): string {
  return process.env.SMARTFLOWS_HOME || path.join(os.homedir(), '.smartflows')
}

export function computeRepoId(repoRoot: string): string {
  let canonical = path.resolve(repoRoot)
  try {
    canonical = fs.realpathSync(canonical)
  } catch {
    /* directory may not exist yet in tests */
  }
  const base = path.basename(canonical).replace(/[^a-zA-Z0-9._-]/g, '-') || 'repo'
  const hash = sha256Text(canonical).slice(0, 12)
  return `${base}-${hash}`
}

export function computeUnifiedDiff(
  oldLabel: string,
  oldText: string,
  newLabel: string,
  newText: string
): string {
  if (oldText === newText) return ''
  return createTwoFilesPatch(oldLabel, newLabel, oldText, newText, '', '', { context: 3 })
}

export function sanitizeSlug(slug: string): string {
  const cleaned = slug.trim().replace(/[^a-zA-Z0-9._-]/g, '-')
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`Invalid task slug '${slug}'`)
  }
  return cleaned
}
