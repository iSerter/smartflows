import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildAntigravityArgs,
  CliAgentRegistry,
  FakeProvider,
  type FakeStep
} from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { REQUIRED_PLAN_HEADINGS, SmartFlowsEngine } from '../index'

const PLAN = REQUIRED_PLAN_HEADINGS.map((h) => `## ${h}\n\nConcrete content.\n`).join('\n')
const EMPTY: FakeStep = { text: '', sessionId: 'agy-session', tokensIn: 100, tokensOut: 10 }

describe('Antigravity runs that end with an empty response', () => {
  let root: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-agy-empty-'))
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: path.join(root, 'repo'), stdio: 'ignore' })
    fs.mkdirSync(path.join(root, 'repo'))
    git('init')
    git('config', 'user.email', 'test@smartflows.local')
    git('config', 'user.name', 'SmartFlows Test')
    fs.writeFileSync(path.join(root, 'repo', 'a.ts'), 'export const a = 1\n')
    git('add', '.')
    git('commit', '-m', 'init')
  })

  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  async function plan(agySteps: FakeStep[]) {
    const agy = new FakeProvider(agySteps)
    const registry = new CliAgentRegistry({
      'claude-code': new FakeProvider([]),
      antigravity: agy,
      codex: new FakeProvider([]),
      opencode: new FakeProvider([]),
      fake: new FakeProvider([])
    })
    const engine = new SmartFlowsEngine({
      repoRoot: path.join(root, 'repo'),
      workRootDir: path.join(root, 'work'),
      lockDir: path.join(root, 'locks'),
      registry
    })
    await engine.createTask({ slug: '01-empty', briefContent: '# Brief\n' })
    const run = engine.runPropose({
      slug: '01-empty',
      agents: ['agy-gemini'],
      autoReview: false,
      includeWorkingTree: true
    })
    return { agy, run }
  }

  it('resumes the session once and uses the recovered plan', async () => {
    const { agy, run } = await plan([EMPTY, { text: PLAN, sessionId: 'agy-session' }])
    await run
    expect(agy.calls).toHaveLength(2)
    expect(agy.calls[0]?.resumeSessionId).toBeUndefined()
    expect(agy.calls[1]).toMatchObject({ resumeSessionId: 'agy-session', mode: 'read-only' })
    expect(agy.calls[1]?.prompt).toContain(agy.calls[0]!.prompt)
  })

  it('fails with an explanation when the resumed session is empty too', async () => {
    const { agy, run } = await plan([EMPTY, EMPTY])
    await expect(run).rejects.toThrow(/empty response twice.*denied a tool call/)
    expect(agy.calls).toHaveLength(2)
  })

  it('allows only read-only shell commands in read-only runs', () => {
    const req = { cwd: root, prompt: 'x', signal: new AbortController().signal, onEvent: () => {} }
    const args = buildAntigravityArgs({ ...req, mode: 'read-only' }, '/tmp/prompt.txt')
    const { allow } = JSON.parse(args[args.indexOf('--settings') + 1]!).permissions
    expect(allow).toContain('command(grep)')
    expect(allow).not.toContain('command(*)')
    expect(args).toContain('--sandbox')
    expect(args).not.toContain('--dangerously-skip-permissions')
    expect(buildAntigravityArgs({ ...req, mode: 'write' }, '/tmp/p')).not.toContain('--settings')
  })
})
