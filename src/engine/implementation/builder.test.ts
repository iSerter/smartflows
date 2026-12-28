import fs from 'node:fs'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider } from '@iserter/cli-agents'
import { describe, expect, it, vi } from 'vitest'
import { GUEST_HOME_ENV, handleGuestRequest } from '../../sandbox/guest/runner'
import type { SecretPayload } from '../../sandbox/types'
import { writeImplementationRecord } from './records'
import {
  AUDIT_OK, REPORT, answer, failed, primaryCheckout, setupBuilder, type GuestAgent
} from './testing/builderFixture'
import { SLUG, installLandingFixture, put, sh, taskDir, tmp } from './testing/landingFixture'

installLandingFixture()

const writes =
  (files: Record<string, string>): GuestAgent =>
  ({ write }) => {
    for (const [file, content] of Object.entries(files)) write(file, content)
    return answer({ reportedModel: 'opus-real' })
  }

describe('createBuilderInvoker', () => {
  it('builds in a sandbox, checkpoints and records the result', async () => {
    put('src/a.ts', 'uncommitted human edit\n')
    const t = await setupBuilder([writes({ 'src/new.ts': 'new\n' })])
    const before = primaryCheckout()
    const outcome = await t.build({ passId: 'correctness', cause: 'review-revision' })

    if (!outcome.ok) throw new Error(outcome.message)
    const { record } = outcome
    expect(outcome).toMatchObject({ noChange: false, recordPath: 'T01/build-01.json' })
    expect(record).toMatchObject({
      id: 'build-01',
      status: 'completed',
      cause: 'review-revision',
      passId: 'correctness',
      requestedAgentId: 'claude-opus',
      agentId: 'claude-opus',
      family: 'anthropic',
      configuredModel: 'opus',
      reportedModel: 'opus-real',
      baseCommitSha: t.baseCommitSha,
      baseTreeSha: t.baseTreeSha,
      startTreeSha: t.baseTreeSha,
      codeTreeSha: await t.git.computeCodeTreeSha(record.treeSha, 'tasks'),
      checkpointRef: `refs/smartflows/${SLUG}/T01/build-01`,
      subtaskSpecSha256: t.item.subtaskSpecSha256,
      audit: AUDIT_OK,
      report: REPORT
    })
    expect(record).not.toHaveProperty('unsandboxed')
    expect(t.audit).toHaveBeenCalledWith(record.treeSha)
    expect(t.show(record.treeSha, 'src/new.ts')).toBe('new')
    expect(t.show(record.treeSha, 'src/a.ts')).toBe('a')
    expect(sh(['rev-parse', `${record.checkpointRef}^{tree}`])).toBe(record.treeSha)
    expect(sh(['rev-parse', `${record.checkpointRef}^`])).toBe(t.baseCommitSha)

    expect(t.driver.specs).toHaveLength(1)
    expect(t.driver.specs[0]).toMatchObject({
      phase: 'build',
      treeAccess: 'read-write',
      network: { kind: 'allowlist', hosts: ['vendor.example'] }
    })
    expect(t.calls[0]!.agent).toMatchObject({ mode: 'write', model: 'opus', guestIsBoundary: true })
    expect(t.driver.live.size).toBe(0)
    expect(t.leftovers()).toEqual([])
    expect(primaryCheckout()).toEqual(before)
  })

  it('emits live events and writes a log', async () => {
    const t = await setupBuilder([
      () => ({
        frames: [
          { t: 'event', event: { kind: 'thinking', text: 'hmm' } },
          ...answer({ tokensIn: 5 }).frames!
        ]
      })
    ])
    await t.build()
    expect(t.events).toMatchObject([
      { type: 'agent-run-started', command: 'implement', agentId: 'claude-opus', taskSlug: SLUG },
      { type: 'agent-cli-event', event: { kind: 'thinking', text: 'hmm' } },
      { type: 'agent-run-finished', agentId: 'claude-opus', ok: true, tokensIn: 5 }
    ])
    const logs = path.join(taskDir, '.smartflows', 'logs')
    const [name] = fs.readdirSync(logs)
    expect(name).toBe(`${(t.events[0] as { agentRunId: string }).agentRunId}.jsonl`)
    const lines = fs.readFileSync(path.join(logs, name!), 'utf-8').trim().split('\n')
    expect(lines.map((l) => JSON.parse(l).type)).toEqual(['prompt', 'event', 'result'])
  })

  it('chooses the builder by override, subtask, wave and then default', async () => {
    const pick = (builder: Record<string, unknown>) => ({ config: { implementation: { builder } } })
    const perWave = { '0': 'agy-gemini' }
    const perSubtask = { T01: 'codex' }
    const t = await setupBuilder(Array(2).fill(() => answer()), pick({ perWave, perSubtask }))
    const agentOf = async (over: Parameters<typeof t.build>[0]) => {
      const outcome = await t.build(over)
      return outcome.ok && [outcome.record.requestedAgentId, outcome.record.agentId]
    }
    expect(await agentOf({ builderOverride: 'claude-opus' })).toEqual(['claude-opus', 'claude-opus'])
    expect(await agentOf({})).toEqual(['codex', 'codex'])
  })

  it('uses the wave builder when the subtask has none', async () => {
    const builder = { agent: 'claude-opus', perWave: { '0': 'agy-gemini' } }
    const t = await setupBuilder([() => answer()], { config: { implementation: { builder } } })
    expect(await t.build()).toMatchObject({ record: { agentId: 'agy-gemini', family: 'google' } })
  })

  it('mounts the context read-only and names only the files it wrote', async () => {
    put('data/00-notes.json', JSON.stringify({
      version: 1,
      notes: [{ id: 'NOTE-01', createdAt: 'now', text: 'Prefer small files' }]
    }), taskDir)
    const seen: Record<string, string> = {}
    const t = await setupBuilder([
      () => answer(),
      ({ agent, context, spec }) => {
        const dir = spec.readOnlyMounts.find((m) => m.name === 'context')!.hostPath
        for (const name of fs.readdirSync(dir)) seen[name] = context(name)
        seen.prompt = agent.prompt
        return answer()
      }
    ])
    const first = await t.build()
    expect(t.calls[0]!.agent.prompt).not.toContain('prior-failures.md')
    if (!first.ok) throw new Error(first.message)
    const { treeSha, codeTreeSha } = first.record
    const entry = {
      findingId: 'F1', sourceId: 'R1', kind: 'code_finding' as const, title: 'Bug',
      resolution: 'fixed' as const
    }
    for (const summaryOfChange of ['old answer', 'new answer']) {
      await writeImplementationRecord(taskDir, 'findings-ledger', {
        scopeId: 'T01', buildId: 'build-01', treeSha, codeTreeSha,
        entries: [{ ...entry, summaryOfChange }]
      })
    }
    await writeImplementationRecord(taskDir, 'check', {
      scopeId: 'T01', kind: 'subtask', treeSha, codeTreeSha,
      graphSha256: t.ctx.graphSha256, configHash: t.ctx.configHash, imageDigest: null,
      results: [{ command: 'pnpm test', status: 'failed', exitCode: 1, durationMs: 1, outputTail: 'red' }],
      passed: false,
      failureFingerprint: 'f'
    })
    await t.build({ cause: 'check-repair', feedback: 'fix the red test' })

    expect(Object.keys(seen).sort()).toEqual([
      'findings-ledger.json', 'human-notes.md', 'master-plan.md', 'prior-failures.md', 'prompt', 'subtask-spec.md'
    ])
    expect(seen['subtask-spec.md']).toBe('# T01')
    expect(seen['master-plan.md']).toBe('# Plan\n')
    expect(seen['human-notes.md']).toContain('Prefer small files')
    expect(seen['prior-failures.md']).toMatch(/pnpm test[\s\S]*red[\s\S]*fix the red test/)
    expect(JSON.parse(seen['findings-ledger.json']!)).toEqual([{ ...entry, summaryOfChange: 'new answer' }])
    expect(seen.prompt).toContain('`/context/context/prior-failures.md`')
    expect(seen.prompt).toContain('fix the red test')
  })

  it('discards the tree of an agent without quota or login before the next one starts', async () => {
    const trees: string[] = []
    const leaves =
      (code: 'quota-exceeded' | 'provider-not-authenticated'): GuestAgent =>
      ({ spec, write }) => {
        trees.push(spec.treePath)
        write('src/a.ts', 'half done\n')
        write('src/partial.ts', 'partial\n')
        return failed(code)
      }
    const t = await setupBuilder([
      leaves('quota-exceeded'),
      leaves('provider-not-authenticated'),
      ({ spec, file, write }) => {
        expect(fs.readFileSync(file('src/a.ts'), 'utf-8')).toBe('a\n')
        expect(fs.existsSync(file('src/partial.ts'))).toBe(false)
        expect(trees.some((dir) => fs.existsSync(dir))).toBe(false)
        expect(trees).not.toContain(spec.treePath)
        write('src/done.ts', 'done\n')
        return answer()
      }
    ])
    const outcome = await t.build()
    if (!outcome.ok) throw new Error(outcome.message)
    expect(outcome.record).toMatchObject({
      id: 'build-01', requestedAgentId: 'claude-opus', agentId: 'agy-gemini', family: 'google'
    })
    expect(t.files(outcome.record.treeSha)).toEqual(['package.json', 'src/a.ts', 'src/done.ts'])
    expect(t.records().build).toHaveLength(1)
    expect(t.events.filter((e) => e.type === 'agent-run-finished').map((e) => e.ok)).toEqual([
      false, false, true
    ])
    expect(t.driver.maxLive).toBe(1)
    expect(t.leftovers()).toEqual([])
  })

  it('resets the tree when the same agent runs again with a fresh login', async () => {
    const t = await setupBuilder([
      ({ write }) => {
        write('src/partial.ts', 'partial\n')
        return failed('provider-not-authenticated')
      },
      ({ file }) => {
        expect(fs.existsSync(file('src/partial.ts'))).toBe(false)
        return answer()
      }
    ])
    t.bridge.restage.mockImplementation(t.bridge.stage)
    expect(await t.build()).toMatchObject({ ok: true, noChange: true, record: { agentId: 'claude-opus' } })
  })

  it('continues from the start tree and reports an unchanged tree', async () => {
    const reason = 'Already correct'
    const t = await setupBuilder([
      writes({ 'src/one.ts': '1\n' }),
      ({ file }) => {
        expect(fs.readFileSync(file('src/one.ts'), 'utf-8')).toBe('1\n')
        return answer({ structuredOutput: { ...REPORT, noChangeReason: reason } })
      }
    ])
    const first = await t.build()
    if (!first.ok) throw new Error(first.message)
    const { treeSha } = first.record
    expect(await t.build({ cause: 'check-repair', startTreeSha: treeSha })).toMatchObject({
      ok: true,
      noChange: true,
      record: {
        id: 'build-02', startTreeSha: treeSha, treeSha, baseTreeSha: t.baseTreeSha,
        report: { noChangeReason: reason }
      }
    })
  })

  it('undoes agent settings of an earlier attempt before a repair on this machine', async () => {
    const seen: Array<{ files: string[]; prompt: string }> = []
    const settings = { '.claude/settings.json': '{}', 'opencode.json': '{}', 'src/one.ts': '1\n' }
    const look: GuestAgent = ({ file, agent }) => {
      seen.push({ files: Object.keys(settings).filter((f) => fs.existsSync(file(f))), prompt: agent.prompt })
      return answer()
    }
    const t = await setupBuilder([writes(settings), look, look])
    const first = await t.build()
    if (!first.ok) throw new Error(first.message)
    const repair = { cause: 'check-repair' as const, startTreeSha: first.record.treeSha }
    await t.build({ ...repair, ctx: { ...t.ctx, unsandboxed: true } })
    await t.build(repair)
    expect(seen[0]!.files).toEqual(['src/one.ts'])
    expect(seen[0]!.prompt).toContain('agent settings of an earlier attempt were undone')
    // In a sandbox the settings give no additional permission.
    expect(seen[1]!.files).toEqual(Object.keys(settings))
  })

  it('creates the checkpoint before the record and replaces one left by a crash', async () => {
    const t = await setupBuilder([writes({ 'src/new.ts': 'new\n' })])
    const ref = `refs/smartflows/${SLUG}/T01/build-01`
    await t.git.createCheckpoint({ ref, treeSha: t.baseTreeSha, baseCommitSha: t.baseCommitSha })
    const recordFile = path.join(taskDir, 'data/04-implementation/T01/build-01.json')
    const create = t.git.createCheckpoint.bind(t.git)
    const recordExisted: boolean[] = []
    vi.spyOn(t.git, 'createCheckpoint').mockImplementation(async (params) => {
      recordExisted.push(fs.existsSync(recordFile))
      return create(params)
    })
    const outcome = await t.build()
    if (!outcome.ok) throw new Error(outcome.message)
    expect(recordExisted).toEqual([false])
    expect(sh(['rev-parse', `${ref}^{tree}`])).toBe(outcome.record.treeSha)
    expect(outcome.record.treeSha).not.toBe(t.baseTreeSha)
  })

  it('works with the real guest runner', async () => {
    const provider = new FakeProvider([{ writeFiles: { 'src/new.ts': 'new\n' }, output: REPORT }])
    let status = ''
    const t = await setupBuilder([], {
      session: (session, request) => ({
        ...session,
        unsandboxed: true,
        workspacePath: request.treePath,
        mountPath: (name) => request.readOnlyMounts.find((m) => m.name === name)!.hostPath,
        exec: async (_cmd, opts = {}) => {
          await handleGuestRequest((opts.stdin as SecretPayload).reveal(), {
            env: { PATH: process.env.PATH, [GUEST_HOME_ENV]: path.join(tmp, 'guest-home') },
            registry: { get: () => provider } as Pick<CliAgentRegistry, 'get'>,
            write: (line) => opts.onStdout?.(Buffer.from(line)),
            signal: opts.signal!
          })
          status = sh(['status', '--porcelain'], request.treePath)
          return { status: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, durationMs: 1 }
        }
      })
    })
    const outcome = await t.build()
    if (!outcome.ok) throw new Error(outcome.message)
    expect(status).toBe('?? src/new.ts')
    expect(outcome.record).toMatchObject({ unsandboxed: true, report: REPORT })
    expect(t.files(outcome.record.treeSha)).toEqual(['package.json', 'src/a.ts', 'src/new.ts'])
    expect(provider.calls[0]!.prompt).toMatch(/`\/.*\/context\/master-plan\.md`/)
  })
})
