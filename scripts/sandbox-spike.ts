/**
 * Slice 0 spike: tests the external assumptions behind the sandboxed factory.
 *
 *   tsx scripts/sandbox-spike.ts                 free probes, updates the report
 *   tsx scripts/sandbox-spike.ts --live          also spends subscription quota
 *   tsx scripts/sandbox-spike.ts --check-report  validates the report, runs nothing
 *
 * A row is `confirmed` or `failed` only if its probe ran. Rows whose probe did not
 * run keep their earlier result.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  CliAgentRegistry,
  RunQueue,
  type CliAgentProvider,
  type CliProviderId,
  type CliRunRequest
} from '@iserter/cli-agents'
import { z } from 'zod'

const run = promisify(execFile)
const DOCS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../docs/dev-guide')
const JSON_PATH = path.join(DOCS, 'sandbox-assumptions.json')
const MD_PATH = path.join(DOCS, 'sandbox-assumptions.md')
const PROVIDERS = ['claude-code', 'antigravity', 'codex', 'opencode'] as const

const RowSchema = z
  .object({
    id: z.string().min(1),
    assumption: z.string().min(1),
    provider: z.enum(PROVIDERS).optional(),
    status: z.enum(['confirmed', 'failed', 'unverified']),
    evidence: z.string().min(1),
    toolVersions: z.record(z.string(), z.string()),
    fallback: z.string().min(1).nullable(),
    probedAt: z.string().nullable()
  })
  .refine((r) => r.status === 'confirmed' || r.fallback !== null, {
    message: 'An unverified or failed row must name its fallback'
  })
  .refine((r) => r.status === 'unverified' || r.probedAt !== null, {
    message: 'A confirmed or failed row must say when its probe ran'
  })
type Row = z.infer<typeof RowSchema>

const ReportSchema = z.object({
  version: z.literal(1),
  host: z.object({ platform: z.string(), arch: z.string() }),
  rows: z.array(RowSchema)
})
type Report = z.infer<typeof ReportSchema>

interface Definition {
  id: string
  assumption: string
  perProvider: boolean
  fallback: string
  pending: string
}

const DEFINITIONS: Definition[] = [
  {
    id: 'registry-overrides',
    assumption: 'CliAgentRegistry overrides work for real provider IDs through RunQueue',
    perProvider: false,
    fallback: 'Small additive cli-agents release',
    pending: 'Not probed yet'
  },
  {
    id: 'write-structured-output',
    assumption: "mode: 'write' works with structured output",
    perProvider: true,
    fallback: 'The builder writes its report to a dedicated output mount',
    pending: 'Needs --live because it spends subscription quota'
  },
  {
    id: 'https-proxy',
    assumption: 'The CLI sends its traffic through HTTPS_PROXY',
    perProvider: true,
    fallback: 'Mark the provider unavailable for building',
    pending: 'Needs the sandbox image'
  },
  {
    id: 'staged-credentials',
    assumption: 'The CLI logs in from staged credentials',
    perProvider: true,
    fallback: 'Mark the provider unavailable for building if its login fails in the guest',
    pending: 'Needs a real login inside the sandbox; run pnpm smoke:sandbox'
  },
  {
    id: 'tart',
    assumption: 'Tart supports streamed exec, read-only mounts and host-only networking',
    perProvider: false,
    fallback: 'Pin a minimum version, or use Docker on macOS until resolved',
    pending: 'Tart is not installed on the probing host'
  },
  {
    id: 'git-plumbing',
    assumption: 'git supports merge-tree --write-tree and --attr-source',
    perProvider: false,
    fallback: 'Doctor enforces a minimum git version (2.41)',
    pending: 'Not probed yet'
  }
]

const keyOf = (id: string, provider?: string): string => (provider ? `${id}:${provider}` : id)

function expectedKeys(): string[] {
  return DEFINITIONS.flatMap((d) =>
    d.perProvider ? PROVIDERS.map((p) => keyOf(d.id, p)) : [keyOf(d.id)]
  )
}

function loadReport(): Report | null {
  if (!fs.existsSync(JSON_PATH)) return null
  return ReportSchema.parse(JSON.parse(fs.readFileSync(JSON_PATH, 'utf-8')))
}

function checkReport(): void {
  const report = loadReport()
  if (!report) throw new Error(`Missing ${JSON_PATH}`)
  const keys = report.rows.map((r) => keyOf(r.id, r.provider))
  const missing = expectedKeys().filter((k) => !keys.includes(k))
  if (missing.length > 0) throw new Error(`Report is missing rows: ${missing.join(', ')}`)
  if (new Set(keys).size !== keys.length) throw new Error('Report has duplicate rows')
  if (fs.readFileSync(MD_PATH, 'utf-8') !== renderMarkdown(report)) {
    throw new Error('sandbox-assumptions.md does not match the JSON report')
  }
  const count = (s: Row['status']) => report.rows.filter((r) => r.status === s).length
  console.log(
    `Report is complete: ${count('confirmed')} confirmed, ${count('failed')} failed, ${count('unverified')} unverified.`
  )
}

type Outcome = { ok: boolean; evidence: string; toolVersions?: Record<string, string> }

function withTempDir<T>(fn: (dir: string) => Promise<T>): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-spike-'))
  return fn(dir).finally(() => fs.rmSync(dir, { recursive: true, force: true }))
}

async function probeRegistry(): Promise<Outcome> {
  return withTempDir(async (dir) => {
    const reached: string[] = []
    const overrides: Partial<Record<CliProviderId, CliAgentProvider>> = {}
    for (const id of PROVIDERS) {
      overrides[id] = {
        id,
        capabilities: { mcp: false, streamJson: true, abortSignal: true },
        minimumVersion: '0',
        detect: async () => ({ installed: true, authStatus: 'ok' }),
        run: async (req: CliRunRequest) => {
          reached.push(`${id}:${req.mode}`)
          return { exitCode: 0, durationMs: 0, structuredOutput: { id } }
        },
        cancel: async () => undefined
      }
    }
    const queue = new RunQueue({ registry: new CliAgentRegistry(overrides), lockDir: dir })
    for (const id of PROVIDERS) {
      const res = await queue.enqueue(id, {
        cwd: dir,
        prompt: 'probe',
        mode: 'write',
        signal: new AbortController().signal,
        onEvent: () => undefined
      })
      if (res.structuredOutput?.id !== id) return { ok: false, evidence: `Wrong result for ${id}` }
    }
    return { ok: true, evidence: `RunQueue called the override for ${reached.join(', ')}` }
  })
}

async function probeGit(): Promise<Outcome> {
  const version = (await run('git', ['--version'])).stdout.trim()
  return withTempDir(async (cwd) => {
    const git = async (...args: string[]) =>
      (
        await run(
          'git',
          ['-c', 'user.name=probe', '-c', 'user.email=probe@localhost', '-c', 'commit.gpgSign=false', ...args],
          { cwd }
        )
      ).stdout.trim()
    try {
      await git('init', '-q', '-b', 'main')
      fs.writeFileSync(path.join(cwd, 'a'), 'a\n')
      await git('add', '.')
      await git('commit', '-qm', 'base')
      await git('checkout', '-qb', 'side')
      fs.writeFileSync(path.join(cwd, 'b'), 'b\n')
      await git('add', '.')
      await git('commit', '-qm', 'side')
      const merged = await git('merge-tree', '--write-tree', 'main', 'side')
      if (merged !== (await git('rev-parse', 'side^{tree}'))) {
        return { ok: false, evidence: 'merge-tree returned an unexpected tree', toolVersions: { git: version } }
      }
      const empty = await git('hash-object', '-t', 'tree', '/dev/null')
      await git(`--attr-source=${empty}`, 'status', '--porcelain')
      return {
        ok: true,
        evidence: 'merge-tree --write-tree and --attr-source both worked in a scratch repository',
        toolVersions: { git: version }
      }
    } catch (err) {
      return { ok: false, evidence: String((err as Error).message).slice(0, 300), toolVersions: { git: version } }
    }
  })
}

async function probeTart(): Promise<Outcome | null> {
  try {
    const version = (await run('tart', ['--version'])).stdout.trim()
    const help = (await run('tart', ['run', '--help'])).stdout
    const exec = await run('tart', ['exec', '--help']).then(
      () => true,
      () => false
    )
    const ok = exec && help.includes('--net-host') && help.includes('--dir')
    return {
      ok,
      evidence: `exec=${exec} net-host=${help.includes('--net-host')} dir=${help.includes('--dir')} (flags only; no VM was started)`,
      toolVersions: { tart: version }
    }
  } catch {
    return null
  }
}

/** Host-side, in a scratch directory. Spends a small amount of quota. */
async function probeWrite(id: (typeof PROVIDERS)[number]): Promise<Outcome | null> {
  const registry = new CliAgentRegistry()
  const detection = await registry.detect(id)
  if (!detection.installed || detection.authStatus === 'missing') return null
  return withTempDir(async (cwd) => {
    const res = await new RunQueue({ registry }).enqueue(id, {
      cwd,
      prompt:
        'Create a file named probe.txt containing the word ready. Then reply with the JSON object {"done": true}.',
      mode: 'write',
      timeoutMs: 180_000,
      jsonSchema: {
        type: 'object',
        additionalProperties: false,
        required: ['done'],
        properties: { done: { type: 'boolean' } }
      },
      signal: new AbortController().signal,
      onEvent: () => undefined
    })
    const wrote = fs.existsSync(path.join(cwd, 'probe.txt'))
    const structured = res.structuredOutput?.done === true
    return {
      ok: wrote && structured,
      evidence: `file written=${wrote}, structured output=${structured}${res.error ? `, error=${res.error.code}` : ''}`,
      toolVersions: detection.version ? { [id]: detection.version } : {}
    }
  })
}

function renderMarkdown(report: Report): string {
  const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ')
  const lines = [
    '# Sandbox assumptions',
    '',
    'Generated by `scripts/sandbox-spike.ts`. Do not edit by hand.',
    '',
    `Probed on ${report.host.platform}/${report.host.arch}. "Unverified" means the probe has not run, not that it failed.`,
    '',
    '| Assumption | Provider | Status | Evidence | Fallback |',
    '|---|---|---|---|---|',
    ...report.rows.map(
      (r) =>
        `| ${cell(r.assumption)} | ${r.provider ?? '-'} | ${r.status} | ${cell(r.evidence)} | ${r.status === 'confirmed' ? '-' : cell(r.fallback ?? '-')} |`
    ),
    ''
  ]
  return lines.join('\n')
}

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2))
  if (args.has('--check-report')) return checkReport()

  const previous = new Map((loadReport()?.rows ?? []).map((r) => [keyOf(r.id, r.provider), r]))
  const probe = async (d: Definition, p?: (typeof PROVIDERS)[number]): Promise<Outcome | null> => {
    if (d.id === 'registry-overrides') return probeRegistry()
    if (d.id === 'git-plumbing') return probeGit()
    if (d.id === 'tart') return probeTart()
    if (d.id === 'write-structured-output' && p && args.has('--live')) return probeWrite(p)
    return null
  }

  const rows: Row[] = []
  for (const d of DEFINITIONS) {
    for (const provider of d.perProvider ? PROVIDERS : [undefined]) {
      const outcome = await probe(d, provider)
      const base = {
        id: d.id,
        assumption: d.assumption,
        ...(provider ? { provider } : {}),
        fallback: d.fallback
      }
      if (outcome) {
        rows.push({
          ...base,
          status: outcome.ok ? 'confirmed' : 'failed',
          evidence: outcome.evidence,
          toolVersions: outcome.toolVersions ?? {},
          probedAt: new Date().toISOString()
        })
      } else {
        rows.push(
          previous.get(keyOf(d.id, provider)) ?? {
            ...base,
            status: 'unverified',
            evidence: d.pending,
            toolVersions: {},
            probedAt: null
          }
        )
      }
    }
  }

  const report = ReportSchema.parse({
    version: 1,
    host: { platform: process.platform, arch: process.arch },
    rows
  })
  fs.writeFileSync(JSON_PATH, `${JSON.stringify(report, null, 2)}\n`)
  fs.writeFileSync(MD_PATH, renderMarkdown(report))
  checkReport()
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
