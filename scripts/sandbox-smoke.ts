/**
 * Live check of one sandbox backend on this machine. See docs/dev-guide/sandboxing.md.
 *
 * Every row ends as pass, fail or skipped. A skipped row was not tested and never
 * counts as a pass. Uses its own temporary folders and touches only sandboxes it made.
 */
import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import type { SandboxedProviderId, SandboxNetworkPolicy, SandboxSession } from '../src/sandbox/types'

const HELP = `Checks a sandbox backend on this machine.

  pnpm smoke:sandbox [options]

  --backend <docker|tart>   Backend to check (default: the one SmartFlows would pick)
  --only <ids>              Only these CLIs: claude-code,codex,opencode,antigravity
  --model <cli=model>       Model for one CLI. Repeatable
  --no-ai                   Skip the AI runs. Uses no subscription quota
  --yes                     Do not ask before the AI runs
  --help                    Show this text and do nothing else

Without --no-ai, each CLI that is logged in gets one small task, which USES YOUR
SUBSCRIPTION QUOTA. Exits with 1 when a check failed, and with 0 otherwise.
Skipped checks were not tested, so read the table.
`

const PROVIDERS = ['claude-code', 'codex', 'opencode', 'antigravity'] as const
const DEFAULT_MODELS: Partial<Record<SandboxedProviderId, string>> = {
  'claude-code': 'sonnet',
  opencode: 'opencode/deepseek-v4.1-flash-free'
}
const RESOURCES = { cpus: 2, memoryMb: 2048, pids: 512 }
const SCRIPT = fileURLToPath(import.meta.url)
const run = promisify(execFile)

type Backend = 'docker' | 'tart'
type Status = 'pass' | 'fail' | 'skipped'
const rows: Array<{ check: string; status: Status; detail: string }> = []
const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err))

function record(check: string, status: Status, detail: string): void {
  rows.push({ check, status, detail: detail.replace(/\s+/g, ' ').slice(0, 300) })
  console.log(`  ${status.padEnd(7)} ${check}`)
}

/** A problem list is a failure, and an empty one is a pass. */
async function check(name: string, passed: string, work: () => Promise<string[]>): Promise<void> {
  try {
    const problems = await work()
    record(name, problems.length === 0 ? 'pass' : 'fail', problems.join('; ') || passed)
  } catch (err) {
    record(name, 'fail', errorText(err))
  }
}

/** Every value reaches the guest over stdin, because one of them holds the proxy token. */
const PROBE = `
import dns from 'node:dns/promises'
import fs from 'node:fs'
import net from 'node:net'
const input = JSON.parse(fs.readFileSync(0, 'utf-8'))
const connect = (port, host, talk) => new Promise((resolve) => {
  const socket = net.connect({ port, host, timeout: 8000 })
  const end = (value) => { socket.destroy(); resolve(value) }
  socket.on('error', (err) => end('error ' + err.code))
  socket.on('timeout', () => end('timeout'))
  socket.on('connect', () => talk ? socket.write(talk) : setTimeout(end, 1500, 'connected'))
  socket.on('data', (d) => end(d.toString('latin1').split('\\r\\n')[0]))
})
const out = { visible: input.files.filter((f) => fs.existsSync(f)) }
const server = net.createServer((s) => s.on('error', () => {}).end('hello\\r\\n')).listen(0, '127.0.0.1')
await new Promise((r) => server.once('listening', r))
out.loopback = await connect(server.address().port, '127.0.0.1')
server.close()
out.direct = await connect(443, '1.1.1.1')
out.host = await Promise.all(input.hostAddresses.map((a) => connect(input.hostPort, a)))
out.dns = await dns.lookup('example.com').then(() => 'resolved', () => 'failed')
if (input.proxyUrl) {
  const { hostname, port, username, password } = new URL(input.proxyUrl)
  const auth = Buffer.from(decodeURIComponent(username) + ':' + decodeURIComponent(password)).toString('base64')
  const ask = (target) => connect(Number(port), hostname,
    'CONNECT ' + target + ':443 HTTP/1.1\\r\\nHost: ' + target + ':443\\r\\nProxy-Authorization: Basic ' + auth + '\\r\\n\\r\\n')
  out.allowed = await ask(input.allowedHost)
  out.forbidden = await ask('example.com')
}
fs.writeFileSync('from-guest.txt', 'written in the guest\\n')
console.log('RESULT ' + JSON.stringify(out))
process.exit(0)
`

interface ProbeResult {
  visible: string[]
  loopback: string
  direct: string
  host: string[]
  dns: string
  allowed?: string
  forbidden?: string
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      backend: { type: 'string' },
      only: { type: 'string' },
      model: { type: 'string', multiple: true },
      'no-ai': { type: 'boolean' },
      yes: { type: 'boolean' },
      help: { type: 'boolean' },
      hold: { type: 'string' }
    }
  })
  if (values.help) return void process.stdout.write(HELP)

  // Loaded late, so `--help` does nothing at all.
  const { CliAgentRegistry } = await import('@iserter/cli-agents')
  const { createDefaultSandboxRegistry } = await import('../src/sandbox/createRegistry')
  const { createCredentialBridge } = await import('../src/sandbox/authBridge')
  const { SandboxedProvider } = await import('../src/sandbox/sandboxedProvider')
  const { SecretPayload } = await import('../src/sandbox/types')
  const { RUN_LABEL } = await import('../src/sandbox/ownership')

  if (values.backend && values.backend !== 'docker' && values.backend !== 'tart') {
    throw new Error(`Unknown backend '${values.backend}'`)
  }
  const only = values.only?.split(',') ?? [...PROVIDERS]
  const unknown = only.filter((id) => !PROVIDERS.includes(id as SandboxedProviderId))
  if (unknown.length > 0) throw new Error(`Unknown CLI: ${unknown.join(', ')}`)
  const models: Partial<Record<string, string>> = { ...DEFAULT_MODELS }
  for (const entry of values.model ?? []) {
    const at = entry.indexOf('=')
    if (at < 1) throw new Error(`Expected --model <cli=model>, got '${entry}'`)
    models[entry.slice(0, at)] = entry.slice(at + 1)
  }

  const held = values.hold ? (JSON.parse(values.hold) as { root: string; runId: string }) : null
  // Not the temp folder, which Docker Desktop and Tart may not share with guests.
  const root = held?.root ?? fs.mkdtempSync(path.join(os.homedir(), '.smartflows-smoke-'))
  const runId = held?.runId ?? `smoke-${randomBytes(4).toString('hex')}`
  const teardownErrors: string[] = []
  const registry = createDefaultSandboxRegistry({
    homeDir: path.join(root, 'home'),
    onTeardownError: (err) => teardownErrors.push(err.message)
  })
  const selection = await registry.select({
    config: { backend: (values.backend as Backend | undefined) ?? 'auto', allowUnsafeLocal: false }
  })

  const newTree = (): string => {
    const dir = fs.mkdtempSync(path.join(root, 'tree-'))
    fs.writeFileSync(path.join(dir, 'README.md'), '# Smoke test\n')
    return dir
  }
  const open = (
    phase: 'build' | 'checks',
    treePath: string,
    network: SandboxNetworkPolicy,
    signal?: AbortSignal
  ): Promise<SandboxSession> =>
    registry.open(
      selection,
      {
        runId,
        sessionId: `smoke-${randomBytes(6).toString('hex')}`,
        phase, treePath, network,
        treeAccess: 'read-write',
        readOnlyMounts: [],
        resources: RESOURCES,
        timeoutMs: 10 * 60_000,
        image: null
      },
      { signal }
    )

  if (held) {
    const session = await open('checks', newTree(), { kind: 'none' })
    process.stdout.write('READY\n')
    await session.exec(['sleep', '300'])
    return
  }

  let interrupted = false
  const onInterrupt = (): void => {
    if (interrupted) return
    interrupted = true
    console.error('\nInterrupted. Removing sandboxes...')
    void registry.closeAll().catch((err) => console.error(errorText(err)))
  }
  process.on('SIGINT', onInterrupt)
  process.on('SIGTERM', onInterrupt)

  try {
    if (!selection.ok) {
      throw new Error(`No sandbox is ready. ${selection.detail} ${selection.remediation}`)
    }
    const backend = selection.driverId as Backend
    console.log(
      `Host: ${os.platform()} ${os.release()} ${os.arch()}\nBackend: ${backend} ${selection.readiness.version ?? ''}, image ${selection.readiness.imageDigest ?? 'unknown'}\n`
    )

    const leftovers = async (): Promise<string[]> => {
      if (backend === 'tart') {
        const { stdout } = await run('tart', ['list', '--source=local', '--quiet'])
        // VM names hold the session ID, and all sessions of this script start alike.
        return stdout.split('\n').filter((l) => l.includes('smoke-'))
      }
      const found = await Promise.all(
        [['ps', '--all', '--format={{.Names}}'], ['network', 'ls', '--format={{.Name}}'], ['volume', 'ls', '--format={{.Name}}']].map(
          async (args) =>
            (await run('docker', [...args, `--filter=label=${RUN_LABEL}=${runId}`])).stdout.split('\n')
        )
      )
      return found.flat().filter(Boolean)
    }
    const nothingLeft = async (): Promise<string[]> => [
      ...(await leftovers()).map((name) => `${name} was not removed`),
      ...registry.ownership.list().records.map((r) => `${r.sessionId} still has an owner record`),
      ...teardownErrors.splice(0)
    ]

    // ── Isolation ──
    const secret = path.join(root, 'host-secret.txt')
    fs.writeFileSync(secret, 'host only\n')
    const otherTree = newTree()
    const listener = net.createServer((s) => s.on('error', () => {}).end('host service\r\n')).listen(0, '0.0.0.0')
    await new Promise((resolve) => listener.once('listening', resolve))
    const probe = async (phase: 'build' | 'checks', network: SandboxNetworkPolicy) => {
      const tree = newTree()
      const session = await open(phase, tree, network)
      try {
        const input = {
          files: [secret, path.join(otherTree, 'README.md'), path.join(os.homedir(), '.ssh'), path.join(os.homedir(), '.claude')],
          hostPort: (listener.address() as net.AddressInfo).port,
          hostAddresses: [
            'host.docker.internal',
            ...Object.values(os.networkInterfaces())
              .flatMap((list) => list ?? [])
              .filter((a) => a.family === 'IPv4' && !a.internal)
              .map((a) => a.address)
          ],
          allowedHost: network.kind === 'allowlist' ? network.hosts[0] : null,
          proxyUrl: session.proxyUrl?.reveal() ?? null
        }
        const res = await session.exec(['node', '--input-type=module', '--eval', PROBE], {
          stdin: new SecretPayload(JSON.stringify(input)),
          timeoutMs: 90_000
        })
        const line = res.stdout.split('\n').find((l) => l.startsWith('RESULT '))
        if (!line) throw new Error(`The probe ended as ${res.status}: ${res.stderr.slice(-300)}`)
        return { tree, result: JSON.parse(line.slice('RESULT '.length)) as ProbeResult }
      } finally {
        await session.close()
      }
    }
    const reached = (r: ProbeResult): string[] => [
      ...r.visible.map((f) => `The guest sees ${f}`),
      ...(r.direct === 'connected' ? ['The guest reached 1.1.1.1 directly'] : []),
      ...(r.host.includes('host service') || r.host.includes('connected')
        ? ['The guest reached a service of the host']
        : [])
    ]

    await check('checks have no network, loopback works', 'only loopback answered', async () => {
      const { result } = await probe('checks', { kind: 'none' })
      return [
        ...reached(result),
        ...(result.dns === 'resolved' ? ['DNS works'] : []),
        ...(result.loopback === 'hello' ? [] : [`Loopback gave '${result.loopback}'`])
      ]
    })
    let written: string | undefined
    await check('builders reach only allowed domains', 'the proxy refused example.com', async () => {
      const { tree, result } = await probe('build', { kind: 'allowlist', hosts: ['api.anthropic.com'] })
      written = path.join(tree, 'from-guest.txt')
      return [
        ...reached(result),
        ...(/ 200 /.test(`${result.allowed} `) ? [] : [`The allowed domain gave '${result.allowed}'`]),
        ...(/ 403 /.test(`${result.forbidden} `) ? [] : [`A forbidden domain gave '${result.forbidden}'`])
      ]
    })
    listener.close()
    await check('files of the guest belong to you', 'readable, with your user ID', async () => {
      if (!written) return ['The guest wrote no file']
      const { uid } = fs.statSync(written)
      return [
        ...(uid === process.getuid?.() ? [] : [`The owner is user ${uid}`]),
        ...(fs.readFileSync(written, 'utf-8') === 'written in the guest\n' ? [] : ['The content differs'])
      ]
    })

    // ── Cleanup ──
    await check('nothing is left after success', 'no guest, network or volume', nothingLeft)
    await check('nothing is left after a timeout', 'the command was ended', async () => {
      const session = await open('checks', newTree(), { kind: 'none' })
      const res = await session.exec(['sleep', '120'], { timeoutMs: 3_000 })
      await session.close()
      return [...(res.status === 'timed-out' ? [] : [`The command ended as ${res.status}`]), ...(await nothingLeft())]
    })
    await check('nothing is left after a cancel', 'the command was ended', async () => {
      const abort = new AbortController()
      const session = await open('checks', newTree(), { kind: 'none' }, abort.signal)
      const res = await session
        .exec(['sh', '-c', 'echo ready; sleep 120'], { signal: abort.signal, onStdout: () => abort.abort() })
        .catch((err: unknown) => ({ status: errorText(err) }))
      await session.close()
      return [...(res.status === 'exited' ? ['The command was not ended'] : []), ...(await nothingLeft())]
    })
    await check('nothing is left after SmartFlows is killed', 'the next start removed the guest', async () => {
      const child = spawn(
        process.execPath,
        ['--import', 'tsx', SCRIPT, '--backend', backend, '--hold', JSON.stringify({ root, runId })],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      )
      const exited = new Promise((resolve) => child.once('exit', resolve))
      const ready = await Promise.race([
        new Promise<boolean>((resolve) => child.stdout.on('data', (d) => String(d).includes('READY') && resolve(true))),
        exited.then(() => false)
      ])
      child.kill('SIGKILL')
      await exited
      if (!ready) return ['The second process could not open a sandbox']
      const before = await leftovers()
      const report = await registry.reapOrphans()
      return [
        ...(before.length > 0 ? [] : ['There was no guest to remove, so this proves nothing']),
        ...report.failures.map((f) => f.error.message),
        ...(await nothingLeft())
      ]
    })

    // ── Logins ──
    const host = new CliAgentRegistry()
    const bridge = createCredentialBridge()
    const candidates: SandboxedProviderId[] = []
    for (const id of PROVIDERS) {
      const name = `${id} completes a task`
      if (!only.includes(id)) record(name, 'skipped', 'Left out with --only')
      else if (values['no-ai']) record(name, 'skipped', 'Left out with --no-ai')
      else {
        const login = await bridge.stage({ provider: id, model: models[id] ?? '', stepTimeoutMs: 5 * 60_000 })
        if (login.available) candidates.push(id)
        else record(name, 'skipped', `${login.detail} ${login.remediation}`)
      }
    }
    let agreed = Boolean(values.yes)
    if (candidates.length > 0 && !agreed && process.stdin.isTTY) {
      const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
      const answer = await rl.question(
        `\nRun one small task each with ${candidates.join(', ')}? This uses your subscription quota. [y/N] `
      )
      rl.close()
      agreed = /^y(es)?$/i.test(answer.trim())
    }
    for (const id of candidates) {
      if (!agreed) {
        record(`${id} completes a task`, 'skipped', 'Not confirmed. Pass --yes, or answer yes')
        continue
      }
      const before = await host.detect(id, { force: true })
      await check(`${id} completes a task`, `model ${models[id] ?? 'default'}`, async () => {
        const tree = newTree()
        const provider = new SandboxedProvider({
          id,
          bridge,
          hostRegistry: host,
          phase: 'build',
          openSession: async (req) => ({
            session: await open('build', req.treePath, { kind: 'allowlist', hosts: req.allowedHosts }, req.signal),
            repository: null
          })
        })
        const res = await provider.run({
          cwd: tree,
          prompt:
            'Create a file named smoke.txt that contains only the word ready. Then reply with the JSON object {"done": true}.',
          ...(models[id] ? { model: models[id] } : {}),
          mode: 'write',
          timeoutMs: 5 * 60_000,
          jsonSchema: {
            type: 'object',
            additionalProperties: false,
            required: ['done'],
            properties: { done: { type: 'boolean' } }
          },
          signal: AbortSignal.timeout(6 * 60_000),
          onEvent: () => undefined
        })
        const file = path.join(tree, 'smoke.txt')
        const content = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim() : null
        return [
          ...(res.error ? [`${res.error.code}: ${res.error.message}`] : []),
          ...(content === 'ready' ? [] : [content === null ? 'It wrote no file' : 'The file has other content']),
          ...(res.structuredOutput?.done === true ? [] : ['It returned no structured result']),
          ...(await nothingLeft())
        ]
      })
      await check(`${id} is still logged in on the host`, 'same status as before', async () => {
        const after = await host.detect(id, { force: true })
        return after.authStatus === before.authStatus
          ? []
          : [`The status changed from ${before.authStatus} to ${after.authStatus}`]
      })
    }
  } finally {
    await registry.closeAll().catch((err) => console.error(errorText(err)))
    const report = await registry.reapOrphans()
    process.off('SIGINT', onInterrupt)
    process.off('SIGTERM', onInterrupt)
    if (report.failures.length > 0) {
      // Its owner records are the only trace of what is left.
      console.error(`Some sandboxes could not be removed. Their records are in ${root}`)
      process.exitCode = 1
    } else if (!held) fs.rmSync(root, { recursive: true, force: true })
  }

  const width = Math.max(...rows.map((r) => r.check.length))
  console.log(`\n${'Check'.padEnd(width)}  Result   Detail`)
  for (const r of rows) console.log(`${r.check.padEnd(width)}  ${r.status.padEnd(7)}  ${r.detail}`)
  const count = (s: Status): number => rows.filter((r) => r.status === s).length
  console.log(`\n${count('pass')} passed, ${count('fail')} failed, ${count('skipped')} skipped (not tested).`)
  if (count('fail') > 0 || interrupted) process.exitCode = 1
}

main().catch((err) => {
  console.error(errorText(err))
  process.exitCode = 1
})
