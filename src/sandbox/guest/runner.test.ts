import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry, FakeProvider, type CliRunRequest } from '@iserter/cli-agents'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { HardenedGit } from '../../engine/implementation/gitPlumbing'
import {
  GuestFrameParser,
  HOST_PID_ENV,
  LOCAL_MODE_ENV,
  type GuestFinalFrame,
  type GuestFrame
} from '../protocol'
import { GUEST_HOME_ENV, PROXY_FILE, commandEnv, handleGuestRequest } from './runner'

let tmp: string
let home: string
let workspace: string
let packPath: string
let baseTreeSha: string

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, HOME: home }
  }).trim()
}

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-guest-')))
  home = path.join(tmp, 'home')
  workspace = path.join(tmp, 'workspace')
  packPath = path.join(tmp, 'base.pack')
  const repo = path.join(tmp, 'repo')
  for (const dir of [home, workspace, repo]) fs.mkdirSync(dir)
  git(['init', '-q'], repo)
  for (const root of [repo, workspace]) {
    fs.mkdirSync(path.join(root, 'src'))
    fs.writeFileSync(path.join(root, 'src/a.ts'), 'one\n')
    fs.writeFileSync(path.join(root, '.gitignore'), 'dist/\n')
  }
  git(['add', '-A'], repo)
  git(
    ['-c', 'user.name=x', '-c', 'user.email=x@x', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'host history'],
    repo
  )
  const host = await HardenedGit.open(repo)
  baseTreeSha = await host.treeOf('HEAD')
  await host.writeTreePack(baseTreeSha, packPath)
})

afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }))

async function send(
  request: unknown,
  opts: { fake?: FakeProvider; env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {}
): Promise<{ frames: GuestFrame[]; final: GuestFinalFrame; output: string }> {
  const frames: GuestFrame[] = []
  const parser = new GuestFrameParser((f) => frames.push(f))
  const fake = opts.fake ?? new FakeProvider([])
  await handleGuestRequest(typeof request === 'string' ? request : JSON.stringify(request), {
    env: opts.env ?? { PATH: process.env.PATH, [GUEST_HOME_ENV]: home },
    registry: new CliAgentRegistry({ 'claude-code': fake }),
    write: (line) => parser.push(Buffer.from(line)),
    signal: opts.signal ?? new AbortController().signal
  })
  const output = frames.map((f) => (f.t === 'output' ? f.data : '')).join('')
  return { frames, final: parser.finish(), output }
}

const base = (): Record<string, unknown> => ({
  protocol: 1,
  workspace,
  repository: { packPath, baseTreeSha, objectFormat: 'sha1' },
  proxyUrl: null
})

const agentRequest = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  ...base(),
  op: 'agent',
  credentials: {
    files: [
      { path: '.claude/.credentials.json', contentBase64: Buffer.from('file-secret').toString('base64') }
    ],
    env: { CLAUDE_CODE_OAUTH_TOKEN: 'env-secret' }
  },
  agent: {
    provider: 'claude-code',
    prompt: 'build it',
    mode: 'write',
    guestIsBoundary: true,
    timeoutMs: 1000,
    ...overrides
  }
})

describe('guest runner', () => {
  it('builds a clean one-commit repository without any host history', async () => {
    const { final } = await send({ ...base(), op: 'shell', command: 'git status --porcelain', timeoutMs: 9000 })
    expect(final).toMatchObject({ t: 'result', result: { op: 'shell', status: 'exited', exitCode: 0 } })
    expect(git(['status', '--porcelain'], workspace)).toBe('')
    expect(git(['rev-parse', 'HEAD^{tree}'], workspace)).toBe(baseTreeSha)
    expect(git(['rev-list', '--all', '--count'], workspace)).toBe('1')
    expect(git(['remote'], workspace)).toBe('')
    expect(git(['log', '--all', '--format=%B'], workspace)).toBe('subtask base')
  })

  it('discards a repository planted by an earlier step', async () => {
    git(['init', '-q'], workspace)
    fs.writeFileSync(path.join(workspace, '.git/config'), '[core]\n\tfsmonitor = touch planted\n')
    await send({ ...base(), op: 'shell', command: 'git status', timeoutMs: 9000 })
    expect(fs.existsSync(path.join(workspace, 'planted'))).toBe(false)
  })

  it('reports a base tree that the pack does not hold', async () => {
    const repository = { packPath, baseTreeSha: 'a'.repeat(40), objectFormat: 'sha1' }
    const { final } = await send({ ...base(), repository, op: 'shell', command: 'true', timeoutMs: 9000 })
    expect(final).toMatchObject({ t: 'error', code: 'base-tree-mismatch' })
  })

  it('stages logins for the agent only while it runs', async () => {
    let seen: { request: CliRunRequest; file: string; mode: number; proxy: string } | undefined
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, [GUEST_HOME_ENV]: home }
    const fake = new FakeProvider([{ output: { ok: true } }])
    const original = fake.run.bind(fake)
    fake.run = async (request) => {
      const file = path.join(home, '.claude/.credentials.json')
      seen = {
        request,
        file: fs.readFileSync(file, 'utf-8'),
        mode: fs.statSync(file).mode & 0o777,
        proxy: fs.readFileSync(path.join(home, PROXY_FILE), 'utf-8').trim()
      }
      expect(env).toMatchObject({ HOME: home, CLAUDE_CODE_OAUTH_TOKEN: 'env-secret' })
      return original(request)
    }
    const { final, frames } = await send({ ...agentRequest(), proxyUrl: 'http://u:t@proxy:3128' }, { fake, env })
    expect(seen).toMatchObject({ file: 'file-secret', mode: 0o600, proxy: 'http://u:t@proxy:3128' })
    expect(seen!.request).toMatchObject({ cwd: workspace, mode: 'write', dangerousSkipPermissions: true })
    expect(final).toMatchObject({ result: { op: 'agent', run: { exitCode: 0, structuredOutput: { ok: true } } } })
    expect(frames.some((f) => f.t === 'event')).toBe(true)
    expect(fs.existsSync(path.join(home, '.claude/.credentials.json'))).toBe(false)
    expect(fs.existsSync(path.join(home, PROXY_FILE))).toBe(false)
  })

  it('keeps CLI permission checks unless the guest is the boundary and may write', async () => {
    for (const overrides of [{ guestIsBoundary: false }, { mode: 'read-only' }]) {
      const fake = new FakeProvider([{ output: 'x' }])
      let request: CliRunRequest | undefined
      const original = fake.run.bind(fake)
      fake.run = (r) => {
        request = r
        return original(r)
      }
      await send(agentRequest(overrides), { fake })
      expect(request).toBeDefined()
      expect(request!.dangerousSkipPermissions).toBeUndefined()
    }
  })

  it('turns an error that a provider only reported as an event into a result error', async () => {
    const fake = new FakeProvider([])
    fake.run = async (req) => {
      req.onEvent({ kind: 'error', code: 'provider-not-installed', message: 'no CLI', recoverable: false })
      return { exitCode: -1, durationMs: 1 }
    }
    const { final } = await send(agentRequest(), { fake })
    expect(final).toMatchObject({ result: { run: { error: { code: 'provider-not-installed' } } } })
  })

  it('refuses to run without a private home and never echoes a bad request', async () => {
    const noHome = await send(agentRequest(), { env: { HOME: home } })
    expect(noHome.final).toMatchObject({ t: 'error', code: 'bad-request' })
    expect(fs.readdirSync(home)).toEqual([])

    const bad = await send({ ...agentRequest(), credentials: { env: { lower: 'super-secret' } } })
    expect(bad.final).toMatchObject({ t: 'error', code: 'bad-request' })
    expect(JSON.stringify(bad.final)).not.toContain('super-secret')
    expect((await send('{')).final).toMatchObject({ code: 'bad-request' })
    expect((await send({ ...agentRequest(), protocol: 2 })).final).toMatchObject({ code: 'bad-request' })
  })

  it('runs shell commands with the proxy but without secrets', async () => {
    const env = commandEnv(
      { PATH: '/bin', CLAUDE_CODE_OAUTH_TOKEN: 'a', NPM_TOKEN: 'b', GIT_DIR: 'c', X_API_KEY: 'd', CI: '1' },
      '/h',
      'http://proxy:1'
    )
    expect(env).toEqual({
      PATH: '/bin', CI: '1', HOME: '/h',
      HTTPS_PROXY: 'http://proxy:1', https_proxy: 'http://proxy:1',
      HTTP_PROXY: 'http://proxy:1', http_proxy: 'http://proxy:1',
      NO_PROXY: 'localhost,127.0.0.1,::1', no_proxy: 'localhost,127.0.0.1,::1'
    })
    const { output, final } = await send({
      ...base(), repository: null, proxyUrl: 'http://proxy:1', op: 'shell',
      command: 'printf "%s" "$HTTPS_PROXY"; echo err >&2; exit 3', timeoutMs: 9000
    })
    expect(output).toContain('http://proxy:1')
    expect(output).toContain('err')
    expect(final).toMatchObject({ result: { op: 'shell', status: 'exited', exitCode: 3 } })
  })

  it('stops the whole process group on timeout and on cancellation', async () => {
    const command = `(sleep 0.8; touch '${tmp}/late') & sleep 30`
    const request = { ...base(), repository: null, op: 'shell', command, timeoutMs: 200 }
    expect((await send(request)).final).toMatchObject({ result: { status: 'timed-out', exitCode: null } })

    const abort = new AbortController()
    setTimeout(() => abort.abort(), 200)
    const cancelled = await send({ ...request, timeoutMs: 60_000 }, { signal: abort.signal })
    expect(cancelled.final).toMatchObject({ t: 'error', code: 'internal', message: 'Cancelled' })
    await new Promise((r) => setTimeout(r, 900))
    expect(fs.existsSync(path.join(tmp, 'late'))).toBe(false)
  })

  it('commits through repository hooks and reports what they changed or rejected', async () => {
    const hooks = path.join(tmp, 'hooks')
    fs.mkdirSync(hooks)
    fs.writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\necho formatted > src/a.ts\ngit add src/a.ts\n', { mode: 0o755 })
    fs.writeFileSync(path.join(hooks, 'commit-msg'), '#!/bin/sh\necho "Checked: yes" >> "$1"\n', { mode: 0o755 })
    fs.writeFileSync(path.join(workspace, 'src/b.ts'), 'new\n')
    const request = {
      ...base(), op: 'commit', message: 'feat: b', hooksSourcePath: hooks, hooksPath: null, timeoutMs: 9000
    }
    const { final } = await send(request)
    expect(final).toMatchObject({
      result: { op: 'commit', exitCode: 0, commit: { message: 'feat: b\nChecked: yes' } }
    })
    expect(fs.readFileSync(path.join(workspace, 'src/a.ts'), 'utf-8')).toBe('formatted\n')
    expect(git(['ls-tree', '-r', '--name-only', 'HEAD'], workspace)).toContain('src/b.ts')

    const tracked = path.join(workspace, '.husky')
    fs.mkdirSync(tracked)
    fs.writeFileSync(path.join(tracked, 'pre-commit'), '#!/bin/sh\necho nope >&2\nexit 1\n', { mode: 0o755 })
    const rejected = await send({ ...request, hooksSourcePath: null, hooksPath: '.husky' })
    expect(rejected.final).toMatchObject({ result: { op: 'commit', exitCode: 1, commit: null } })
    expect(rejected.output).toContain('nope')
  })
})

describe('guest runner on a person\'s machine', () => {
  const localEnv = (over: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv => ({
    PATH: process.env.PATH, HOME: home, [LOCAL_MODE_ENV]: '1', [HOST_PID_ENV]: '1', ...over
  })
  const localAgent = (overrides: Record<string, unknown> = {}) => ({
    ...agentRequest({ guestIsBoundary: false, ...overrides }),
    credentials: { files: [], env: {} }
  })

  it('uses the real home, writes nothing into it and lets a builder run commands', async () => {
    const seen: CliRunRequest[] = []
    const fake = new FakeProvider([{ output: { ok: true } }, { output: { ok: true } }])
    const original = fake.run.bind(fake)
    fake.run = async (request) => {
      seen.push(request)
      return original(request)
    }
    expect((await send(localAgent(), { fake, env: localEnv() })).final.t).toBe('result')
    await send(localAgent({ mode: 'read-only' }), { fake, env: localEnv() })
    expect(seen[0]).toMatchObject({ mode: 'write', allowCommands: true, ignoreUserMcp: true })
    expect(seen[0]!.dangerousSkipPermissions).toBeUndefined()
    expect(seen[1]!.allowCommands).toBeUndefined()
    expect(fs.readdirSync(home)).toEqual([])
  })

  it('refuses logins, a proxy and skipped permissions', async () => {
    const refused = async (request: unknown) =>
      expect((await send(request, { env: localEnv() })).final).toMatchObject({ t: 'error' })
    await refused(agentRequest({ guestIsBoundary: false }))
    await refused(localAgent({ guestIsBoundary: true }))
    await refused({ ...localAgent(), proxyUrl: 'http://proxy:1' })
    expect(fs.readdirSync(home)).toEqual([])
  })

  it('keeps the proxy and SSH agent of the person, but no secrets', () => {
    const env = commandEnv(
      localEnv({ HTTPS_PROXY: 'http://corp:1', SSH_AUTH_SOCK: '/s', OPENAI_API_KEY: 'x' }), home, null, true
    )
    expect(env).toMatchObject({ HTTPS_PROXY: 'http://corp:1', SSH_AUTH_SOCK: '/s', GIT_TERMINAL_PROMPT: '0' })
    for (const key of ['OPENAI_API_KEY', LOCAL_MODE_ENV, HOST_PID_ENV]) expect(env).not.toHaveProperty(key)
  })

  it('is independent of the git settings of the person', async () => {
    fs.writeFileSync(
      path.join(home, '.gitconfig'),
      `[user]\n\tname = Person\n[commit]\n\tgpgSign = true\n[gpg]\n\tprogram = false\n[core]\n\thooksPath = ${home}/hooks\n\texcludesFile = ${home}/ignore\n`
    )
    fs.mkdirSync(path.join(home, 'hooks'))
    fs.writeFileSync(path.join(home, 'hooks/pre-commit'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const command = 'echo two > src/a.ts && git commit -qam work && git log -1 --format=%an'
    const { final, output } = await send(
      { ...base(), op: 'shell', command, timeoutMs: 9000 },
      { env: localEnv() }
    )
    expect(output.trim()).toBe('SmartFlows')
    expect(final).toMatchObject({ result: { exitCode: 0 } })
  })
})
