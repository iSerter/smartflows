import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { vi } from 'vitest'
import {
  createFakeSandboxDriver,
  fakeAgentResult,
  type FakeExecContext,
  type FakeExecOutcome,
  type FakeSandboxDriverOptions
} from '../../../sandbox/drivers/fake'
import type { GuestAgentResult, GuestRequest } from '../../../sandbox/protocol'
import { createSandboxedRegistry } from '../../../sandbox/sandboxedProvider'
import {
  SecretPayload,
  type CredentialBridge,
  type SandboxSession,
  type SandboxSpec
} from '../../../sandbox/types'
import { resolveEffectiveConfig } from '../../../schemas/presets'
import type { DiffAuditResult } from '../../../schemas/implementation'
import type { SmartFlowsLiveEvent } from '../../workflows'
import { createBuilderInvoker, type CreateBuilderInvokerOptions } from '../builder'
import type { BuildRequest, PhaseSessionRequest, WorkItem } from '../contracts'
import { computeSubtaskSpecSha256 } from '../hashing'
import { loadImplementationRecords } from '../records'
import { GRAPH, sh, startRun, taskDir, tmp } from './landingFixture'

export const REPORT = { summary: 'Built it', testsAdded: [], findingsLedgerEntries: [] }

export const AUDIT_OK: DiffAuditResult = {
  ok: true,
  forbidden: [],
  protected: [],
  unacknowledgedProtected: [],
  owned: [],
  hot: [],
  outOfScope: [],
  reason: null,
  repairMessage: null
}

export interface GuestCall {
  spec: SandboxSpec
  agent: Extract<GuestRequest, { op: 'agent' }>['agent']
  opts: FakeExecContext
  write: FakeExecContext['writeTree']
  /** Host path of a file in the phase tree. */
  file: (rel: string) => string
  context: (name: string) => string
}
export type GuestAgent = (call: GuestCall) => FakeExecOutcome | Promise<FakeExecOutcome>

export const answer = (run: Partial<GuestAgentResult> = {}): FakeExecOutcome => ({
  frames: [fakeAgentResult({ structuredOutput: REPORT, ...run })]
})

export const failed = (
  code: NonNullable<GuestAgentResult['error']>['code'],
  message = 'nope'
): FakeExecOutcome =>
  answer({ exitCode: 1, structuredOutput: undefined, error: { code, message } })

/** Everything about the primary checkout that a build must leave alone. */
export function primaryCheckout(): string[] {
  return [
    sh(['rev-parse', 'HEAD']),
    sh(['symbolic-ref', 'HEAD']),
    sh(['status', '--porcelain', '--', ':!tasks']),
    sh(['ls-files', '--stage']),
    sh(['stash', 'list']),
    sh(['worktree', 'list'])
  ]
}

export async function setupBuilder(
  agents: GuestAgent[],
  over: {
    options?: Partial<CreateBuilderInvokerOptions>
    config?: Record<string, unknown>
    driver?: FakeSandboxDriverOptions
    session?: (session: SandboxSession, request: PhaseSessionRequest) => SandboxSession
  } = {}
) {
  const run = await startRun()
  const { git, ctx, tip } = run
  const queue = [...agents]
  const calls: GuestCall[] = []
  const driver = createFakeSandboxDriver({
    ...over.driver,
    script: async (spec, _cmd, opts) => {
      if (opts.request?.op !== 'agent') throw new Error('Expected an agent request')
      const context = spec.readOnlyMounts.find((m) => m.name === 'context')!.hostPath
      const call: GuestCall = {
        spec,
        agent: opts.request.agent,
        opts,
        write: opts.writeTree,
        file: (rel) => path.join(spec.treePath, rel),
        context: (name) => fs.readFileSync(path.join(context, name), 'utf-8')
      }
      calls.push(call)
      const next = queue.shift()
      if (!next) throw new Error('No scripted agent is left')
      return next(call)
    }
  })

  const credentials = {
    available: true as const,
    payload: new SecretPayload(JSON.stringify({ files: [], env: {} }))
  }
  const bridge = {
    stage: vi.fn<CredentialBridge['stage']>(async () => credentials),
    restage: vi.fn<CredentialBridge['restage']>(async () => ({
      available: false,
      reason: 'expired',
      detail: 'Expired.',
      remediation: 'Log in.'
    })),
    allowedHosts: () => ['vendor.example']
  }
  const hostRegistry = new CliAgentRegistry({
    'claude-code': new FakeProvider(),
    codex: new FakeProvider(),
    antigravity: new FakeProvider(),
    opencode: new FakeProvider()
  })

  const events: SmartFlowsLiveEvent[] = []
  const workRootDir = path.join(tmp, 'work')
  let sessions = 0
  const config = resolveEffectiveConfig({
    version: 1,
    fallbacks: { 'claude-opus': ['codex', 'agy-gemini'], codex: ['agy-gemini'], 'agy-gemini': [] },
    ...over.config
  })
  const invoker = createBuilderInvoker({
    git,
    taskDir,
    config,
    openSession: async (request) => {
      const session = await driver.open({
        ...request,
        runId: ctx.runId,
        sessionId: `s${++sessions}`,
        resources: { cpus: 1, memoryMb: 512, pids: 64 },
        image: null
      })
      return over.session?.(session, request) ?? session
    },
    createRegistry: (openSession) => createSandboxedRegistry({ hostRegistry, bridge, openSession }),
    onEvent: (e) => events.push(e),
    lockDir: path.join(tmp, 'locks'),
    workRootDir,
    ...over.options
  })

  const node = GRAPH.subtasks[0]!
  const item: WorkItem = {
    scopeId: node.id,
    kind: 'subtask',
    wave: 0,
    title: node.title,
    specMarkdown: node.specMarkdown,
    ownedPaths: node.ownedPaths,
    verifyCommands: node.verifyCommands,
    subtaskSpecSha256: computeSubtaskSpecSha256(node),
    node
  }
  const baseCommitSha = tip()
  const baseTreeSha = await git.treeOf(baseCommitSha)
  const audit = vi.fn<BuildRequest['audit']>(async () => AUDIT_OK)
  const build = (req: Partial<BuildRequest> = {}) =>
    invoker.build({
      ctx,
      item,
      cause: 'initial',
      baseCommitSha,
      baseTreeSha,
      startTreeSha: baseTreeSha,
      openFindings: [],
      signal: new AbortController().signal,
      audit,
      ...req
    })

  /** Directories and owner files that a finished build should have removed. */
  const leftovers = (): string[] =>
    fs.existsSync(workRootDir)
      ? fs.readdirSync(workRootDir).flatMap((d) => fs.readdirSync(path.join(workRootDir, d)))
      : []
  const show = (treeSha: string, file: string): string => sh(['show', `${treeSha}:${file}`])
  const files = (treeSha: string): string[] =>
    sh(['ls-tree', '-r', '--name-only', treeSha]).split('\n')

  return {
    ...run, driver, bridge, calls, events, config, invoker, item, build, audit, baseTreeSha,
    baseCommitSha, leftovers, show, files, records: () => loadImplementationRecords(taskDir)
  }
}
