import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliAgentRegistry } from '@iserter/cli-agents'
import { afterEach, beforeEach, vi } from 'vitest'
import { GUEST_HOME_ENV, handleGuestRequest } from '../../../sandbox/guest/runner'
import { SecretPayload, type SandboxSession } from '../../../sandbox/types'
import type { PhaseSessionRequest } from '../contracts'
import { HardenedGit } from '../gitPlumbing'
import { createHookRunner, discoverHooks, type CreateHookRunnerOptions } from '../hooks'

/** State of the current test. Live bindings, reset by `installHookFixture`. */
export let tmp: string
export let repo: string
export let home: string
export let sessions: PhaseSessionRequest[]

export function sh(args: string[], cwd = repo): string {
  return execFileSync('git', args, { cwd, encoding: 'utf-8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function put(file: string, content: string, mode = 0o644): string {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
  fs.chmodSync(file, mode)
  return file
}

export const hook = (dir: string, name: string, body: string): string =>
  put(path.join(dir, name), `#!/bin/sh\n${body}\n`, 0o755)

export function commitAll(): void {
  sh(['add', '-A'])
  sh(['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'base'])
}

/** Runs the real guest runner in-process, where a container would run it. */
const openSession: CreateHookRunnerOptions['openSession'] = async (request) => {
  sessions.push(request)
  const guestHome = path.join(tmp, `guest-home-${sessions.length}`)
  const session: Partial<SandboxSession> = {
    workspacePath: request.treePath,
    runnerCommand: ['runner'],
    proxyUrl: request.network.kind === 'none' ? null : new SecretPayload('http://u:tok@proxy:1'),
    mountPath: (name) => request.readOnlyMounts.find((m) => m.name === name)!.hostPath,
    close: async () => {},
    exec: async (_cmd, opts = {}) => {
      await handleGuestRequest((opts.stdin as SecretPayload).reveal(), {
        env: { PATH: process.env.PATH, IN_SANDBOX: '1', [GUEST_HOME_ENV]: guestHome },
        registry: new CliAgentRegistry(),
        write: (line) => opts.onStdout?.(Buffer.from(line)),
        signal: opts.signal ?? new AbortController().signal
      })
      return { status: 'exited', exitCode: 0, stdout: '', stderr: '', truncated: false, durationMs: 1 }
    }
  }
  return session as SandboxSession
}

export async function setup(over: Partial<CreateHookRunnerOptions> = {}) {
  const git = await HardenedGit.open(repo)
  const baseTreeSha = await git.treeOf('HEAD')
  const workRootDir = path.join(tmp, 'work')
  const discovery = await discoverHooks({ git, treeSha: baseTreeSha, buildRoots: [workRootDir] })
  const runner = createHookRunner({
    git,
    discovery,
    openSession,
    sandbox: { hookAllowedHosts: [], checkTimeoutMinutes: 1 },
    workRootDir,
    stateDir: path.join(tmp, 'state'),
    ...over
  })
  /** The base plus one new source file. */
  const blob = execFileSync('git', ['hash-object', '-w', '--stdin'], { cwd: repo, input: 'built\n' })
  const treeSha = await git.editTree(baseTreeSha, () => [
    ['src/built.ts', { mode: '100644', type: 'blob', sha: blob.toString().trim() }]
  ])
  const signal = new AbortController().signal
  const commit = (message = 'feat: built') =>
    runner.runCommitHooks({ baseTreeSha, treeSha, message, signal })
  return { git, discovery, runner, baseTreeSha, treeSha, commit, signal, workRootDir }
}

export function installHookFixture(): void {
  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sf-hooks-')))
    repo = path.join(tmp, 'repo')
    home = path.join(tmp, 'home')
    sessions = []
    fs.mkdirSync(home)
    fs.mkdirSync(repo)
    vi.stubEnv('HOME', home)
    vi.stubEnv('XDG_CONFIG_HOME', path.join(home, '.config'))
    vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
    sh(['init', '-q', '-b', 'main'])
    sh(['config', 'user.name', 'Test'])
    sh(['config', 'user.email', 'test@localhost'])
    put(path.join(repo, 'src/a.ts'), 'one\n')
    commitAll()
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
}

/** Only discovery, which needs none of the runner setup. */
export async function discover() {
  const git = await HardenedGit.open(repo)
  return discoverHooks({ git, treeSha: await git.treeOf('HEAD') })
}
