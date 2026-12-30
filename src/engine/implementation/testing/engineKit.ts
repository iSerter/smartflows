import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, type CliRunRequest, type FakeStep } from '@iserter/cli-agents'
import {
  createFakeSandboxDriver,
  fakeAgentResult,
  fakeCommitResult,
  fakeShellResult,
  type FakeExecContext,
  type FakeSandboxDriver
} from '../../../sandbox/drivers/fake'
import { SandboxOwnership } from '../../../sandbox/ownership'
import { SandboxRegistry } from '../../../sandbox/registry'
import {
  SecretPayload,
  type CredentialBridge,
  type SandboxDriver,
  type SandboxSpec
} from '../../../sandbox/types'
import type { BuilderReport, CodeFinding } from '../../../schemas/implementation'
import {
  SmartFlowsEngine,
  type SmartFlowsEngineOptions,
  type SmartFlowsLiveEvent
} from '../../workflows'

/** The parts of the engine fixture that a child process can load, so nothing from vitest. */

export interface GuestBuild {
  /** `T02`, or `W1` for an integration fix. */
  scopeId: string
  /** 1 for the first build of this scope in this test. */
  attempt: number
  prompt: string
  spec: SandboxSpec
  signal: AbortSignal
  write: FakeExecContext['writeTree']
  read: (file: string) => string | null
}
export type GuestReview = Pick<GuestBuild, 'scopeId' | 'attempt' | 'prompt' | 'spec'>

export interface GuestScript {
  /** Default: writes the subtask's own file. Open findings are answered as fixed. */
  build?: (call: GuestBuild) => Partial<BuilderReport> | void | Promise<Partial<BuilderReport> | void>
  /** Default: approves. */
  review?: (call: GuestReview) => CodeFinding[] | Promise<CodeFinding[]>
  /** Exit code of a check or setup command. Default: 0. */
  shell?: (command: string, spec: SandboxSpec) => number | Promise<number>
  /** Default: the hooks accept the commit as it is. */
  commit?: (spec: SandboxSpec) => number
}

function answerFindings(prompt: string, scopeId: string): BuilderReport['findingsLedgerEntries'] {
  const json = /Open findings[^\n]*\n+`+json\n([\s\S]*?)\n`{3,}/.exec(prompt)?.[1]
  const open = JSON.parse(json ?? '[]') as Array<{
    id: string
    sourceId?: string
    title: string
    anchor: { file: string }
  }>
  return open.map((f) => ({
    findingId: f.id,
    sourceId: f.sourceId ?? f.id,
    kind: scopeId.startsWith('W') ? 'integration_finding' : 'code_finding',
    title: f.title,
    resolution: 'fixed',
    summaryOfChange: 'Corrected the value that was wrong.',
    citedFile: f.anchor.file
  }))
}

export function createGuestDriver(script: GuestScript, log: string[]): FakeSandboxDriver {
  const attempts = new Map<string, number>()
  return createFakeSandboxDriver({
    async script(spec, _cmd, opts) {
      const { request } = opts
      if (request?.op === 'shell') {
        log.push(`${spec.phase}:${request.command}`)
        return { frames: [fakeShellResult((await script.shell?.(request.command, spec)) ?? 0)] }
      }
      if (request?.op === 'commit') {
        log.push('hooks')
        const exitCode = script.commit?.(spec) ?? 0
        const commit = exitCode === 0
          ? { treeSha: request.repository.baseTreeSha, message: request.message }
          : null
        return { frames: [fakeCommitResult(commit, exitCode)] }
      }
      if (request?.op !== 'agent') throw new Error('Unexpected guest request')
      const { prompt } = request.agent
      const wave = /(?:fix for|result of) wave (\d+)/.exec(prompt)?.[1]
      const scopeId = wave ? `W${wave}` : /subtask `(T\d+)`/.exec(prompt)![1]!
      const key = `${spec.phase}:${scopeId}`
      const attempt = (attempts.get(key) ?? 0) + 1
      attempts.set(key, attempt)
      log.push(key)
      if (spec.phase === 'review') {
        const findings = (await script.review?.({ scopeId, attempt, prompt, spec })) ?? []
        const structuredOutput = {
          // Smaller findings do not block an approval.
          approved: findings.every((f) => f.severity === 'MODERATE' || f.severity === 'MINOR'),
          summary: 'Checked.', findings, nonBlockingNotes: []
        }
        return { frames: [fakeAgentResult({ structuredOutput })] }
      }
      const report = script.build
        ? await script.build({
            scopeId,
            attempt,
            prompt,
            spec,
            signal: opts.signal,
            write: opts.writeTree,
            read: (file) => {
              const abs = path.join(spec.treePath, file)
              return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf-8') : null
            }
          })
        : opts.writeTree(`src/${scopeId}.ts`, `${scopeId}\n`)
      const structuredOutput = {
        summary: `Built ${scopeId}`,
        testsAdded: [],
        findingsLedgerEntries: answerFindings(prompt, scopeId),
        ...(report ?? {})
      }
      return { frames: [fakeAgentResult({ structuredOutput })] }
    }
  })
}

const bridge: CredentialBridge = {
  stage: async () => ({
    available: true,
    payload: new SecretPayload(JSON.stringify({ files: [], env: {} }))
  }),
  restage: async () => ({
    available: false, reason: 'expired', detail: 'Expired.', remediation: 'Log in.'
  }),
  allowedHosts: () => ['vendor.example']
}

/** The same script and logs, but its sessions claim to run on this machine. */
function asLocalDriver(driver: FakeSandboxDriver): SandboxDriver {
  return {
    id: 'local',
    probe: () => driver.probe(),
    reapOrphans: async () => [],
    open: async (spec) => ({
      ...(await driver.open(spec)),
      driverId: 'local',
      unsandboxed: true,
      imageDigest: null,
      workspacePath: spec.treePath
    })
  }
}

export interface CreateEngineOptions {
  host?: FakeStep[]
  /** Sees each planning run on the host while its snapshot still exists. */
  onHostRun?: (req: CliRunRequest) => void
  maxConcurrent?: number
  /** Default: a launcher that does nothing. */
  keepAwake?: SmartFlowsEngineOptions['keepAwake']
}

export function createEngineAt(
  where: { repo: string; homeDir: string },
  driver: FakeSandboxDriver,
  over: CreateEngineOptions = {}
) {
  const { repo, homeDir } = where
  const events: SmartFlowsLiveEvent[] = []
  const host = new FakeProvider(over.host ?? [])
  const run = host.run.bind(host)
  host.run = (req) => {
    over.onHostRun?.(req)
    return run(req)
  }
  const engine = new SmartFlowsEngine({
    repoRoot: repo,
    homeDir,
    registry: new CliAgentRegistry({
      'claude-code': host, codex: host, antigravity: host, opencode: host
    }),
    sandboxRegistry: new SandboxRegistry({
      drivers: { fake: () => driver, local: () => asLocalDriver(driver) },
      maxConcurrent: over.maxConcurrent ?? 2,
      ownership: new SandboxOwnership({ homeDir })
    }),
    credentialBridge: bridge,
    // Stands for the sleep inhibitor, which no test may start.
    keepAwake: over.keepAwake ?? {
      platform: 'darwin',
      launch: () => ({ on: () => undefined, kill: () => undefined, stdin: null })
    },
    onEvent: (e) => events.push(e)
  })
  return { engine, host, events, homeDir }
}
