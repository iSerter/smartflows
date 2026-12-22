import { spawn } from 'node:child_process'
import net from 'node:net'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildProxyUrl,
  createEgressToken,
  isPublicAddress,
  main,
  normalizeHostName,
  startEgressProxy,
  type EgressLogEntry,
  type EgressProxyOptions
} from './egressProxy'
import type { EgressProxyHandle } from './types'

const TOKEN = 'test-token-0123456789'
const cleanups: (() => unknown)[] = []

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn()
})

function auth(token = TOKEN, user = 'smartflows'): string {
  return `Proxy-Authorization: Basic ${Buffer.from(`${user}:${token}`).toString('base64')}\r\n`
}

async function echoServer(): Promise<{ port: number; connections: () => number }> {
  let connections = 0
  const sockets = new Set<net.Socket>()
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    connections++
    sockets.add(socket)
    socket.on('error', () => {})
    socket.pipe(socket)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  cleanups.push(() => {
    for (const s of sockets) s.destroy()
    server.close()
  })
  return { port: (server.address() as net.AddressInfo).port, connections: () => connections }
}

async function proxy(
  opts: Partial<EgressProxyOptions> = {}
): Promise<{ handle: EgressProxyHandle; logs: EgressLogEntry[] }> {
  const logs: EgressLogEntry[] = []
  const handle = await startEgressProxy({
    bindHost: '127.0.0.1',
    allowedHosts: ['api.example.com'],
    sessionToken: TOKEN,
    resolver: async () => [{ address: '127.0.0.1' }],
    onLog: (e) => logs.push(e),
    ...opts
  })
  cleanups.push(() => handle.close())
  return { handle, logs }
}

/** Proxy whose allowlist reaches a loopback echo server. */
async function tunnelProxy(opts: Partial<EgressProxyOptions> = {}) {
  const echo = await echoServer()
  const started = await proxy({
    allowedHosts: [`api.example.com:${echo.port}`],
    internalTestOptions: { allowLoopbackUpstream: true },
    ...opts
  })
  return { ...started, echo, target: `api.example.com:${echo.port}` }
}

function open(port: number): { socket: net.Socket; closed: Promise<string>; text: () => string } {
  const socket = net.connect({ port, host: '127.0.0.1', allowHalfOpen: true })
  cleanups.push(() => socket.destroy())
  let text = ''
  socket.on('data', (d) => (text += d.toString()))
  socket.on('error', () => {})
  const closed = new Promise<string>((resolve) => {
    socket.once('end', () => socket.end())
    socket.once('close', () => resolve(text))
  })
  return { socket, closed, text: () => text }
}

async function request(port: number, raw: string): Promise<string> {
  const { socket, closed } = open(port)
  socket.write(raw)
  return closed
}

const connect = (authority: string, headers = auth()): string =>
  `CONNECT ${authority} HTTP/1.1\r\n${headers}\r\n`

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5_000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Condition was not met')
    await new Promise((r) => setTimeout(r, 2))
  }
}

describe('host and address rules', () => {
  it('normalizes names and rejects everything that is not a DNS name', () => {
    expect(normalizeHostName('API.Example.COM.')).toBe('api.example.com')
    for (const bad of [
      '',
      '.',
      'a..b',
      'a.b..',
      '-a.com',
      'a_b.com',
      'exämple.com',
      '127.0.0.1',
      '127.1',
      '2130706433',
      '0x7f000001',
      '0x7f.0x1',
      '::1',
      'a b.com',
      `${'a'.repeat(64)}.com`
    ]) {
      expect(normalizeHostName(bad), bad).toBeNull()
    }
  })

  it('accepts only public addresses', () => {
    for (const ok of ['8.8.8.8', '104.18.0.1', '172.32.0.1', '2606:4700::1111']) {
      expect(isPublicAddress(ok), ok).toBe(true)
    }
    for (const bad of [
      '0.0.0.0',
      '10.1.2.3',
      '100.64.0.1',
      '127.0.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      '::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:8.8.8.8',
      '::127.0.0.1',
      '64:ff9b::a00:1',
      'fc00::1',
      'fd12::1',
      'fe80::1',
      'fe80::1%en0',
      'ff02::1',
      '2001::1',
      '2001:db8::1',
      '2002:7f00:1::',
      '2606:4700::1%en0',
      'not-an-address',
      ''
    ]) {
      expect(isPublicAddress(bad), bad).toBe(false)
    }
  })

  it('refuses a bad configuration', async () => {
    for (const allowedHosts of [
      [],
      ['*'],
      ['*.com'],
      ['127.0.0.1'],
      ['[::1]'],
      ['a.com:0'],
      ['a.com:'],
      ['a.*.com'],
      ['https://a.com']
    ]) {
      await expect(proxy({ allowedHosts }), String(allowedHosts)).rejects.toThrow()
    }
    await expect(proxy({ sessionToken: 'short' })).rejects.toThrow(/token/)
    await expect(proxy({ limits: { idleTimeoutMs: 0 } })).rejects.toThrow(/idleTimeoutMs/)
  })
})

describe('startEgressProxy', () => {
  it('tunnels both ways, including early data and half-close', async () => {
    const { handle, target, logs } = await tunnelProxy()
    const { socket, closed } = open(handle.port)
    socket.end(`${connect(target.replace('api', 'API').replace(':', '.:'))}early `)
    const text = await closed
    expect(text).toMatch(/^HTTP\/1\.1 200 /)
    expect(text.endsWith('\r\n\r\nearly ')).toBe(true)
    await until(() => logs.length === 1)
    expect(logs[0]).toEqual({ host: 'api.example.com', verdict: 'allowed', bytesUp: 6, bytesDown: 6 })
  })

  it('denies hosts, ports and authority forms outside the allowlist', async () => {
    const { handle, logs } = await proxy({
      allowedHosts: ['api.example.com', '*.wild.example', 'other.example:8443']
    })
    for (const authority of [
      'evil.com:443',
      'api.example.com.evil.com:443',
      'xapi.example.com:443',
      'api.example.com:80',
      'other.example:443',
      'wild.example:443',
      'notwild.example:443'
    ]) {
      expect(await request(handle.port, connect(authority)), authority).toMatch(/^HTTP\/1\.1 403/)
    }
    for (const authority of [
      '127.0.0.1:443',
      '2130706433:443',
      '[::1]:443',
      'user@api.example.com:443',
      'api.example.com',
      'api.example.com:',
      'api.example.com:99999',
      'api.example.com:443:443'
    ]) {
      expect(await request(handle.port, connect(authority)), authority).toMatch(/^HTTP\/1\.1 400/)
    }
    // These reach address validation, which proves that the name was allowed.
    for (const authority of ['a.wild.example:443', 'a.b.wild.example:443', 'other.example:8443']) {
      logs.length = 0
      await request(handle.port, connect(authority))
      expect(logs[0]?.verdict, authority).toBe('denied-address')
    }
  })

  it('requires the exact token before it reveals anything', async () => {
    const { handle, logs } = await proxy()
    for (const header of [
      '',
      auth('wrong-token-0123456789'),
      auth(TOKEN, 'other'),
      auth(''),
      `Proxy-Authorization: Bearer ${TOKEN}\r\n`,
      auth() + auth()
    ]) {
      const text = await request(handle.port, connect('api.example.com:443', header))
      expect(text).toMatch(/^HTTP\/1\.1 407/)
      expect(text).toContain('Proxy-Authenticate: Basic')
    }
    expect(new Set(logs.map((l) => l.verdict))).toEqual(new Set(['denied-auth']))
    expect(JSON.stringify(logs)).not.toContain('token')
  })

  it('rejects plain proxy requests and malformed input', async () => {
    const { handle } = await proxy()
    const plain = `GET http://api.example.com/ HTTP/1.1\r\nHost: api.example.com\r\n${auth()}\r\n`
    expect(await request(handle.port, plain)).toMatch(/^HTTP\/1\.1 405/)
    expect(await request(handle.port, 'garbage\r\n\r\n')).toMatch(/^HTTP\/1\.1 400/)
  })

  it('caps the header size', async () => {
    const { handle } = await proxy({ limits: { maxHeaderBytes: 1024 } })
    const raw = connect('api.example.com:443', `X-Big: ${'a'.repeat(4096)}\r\n${auth()}`)
    expect(await request(handle.port, raw)).toMatch(/^HTTP\/1\.1 431/)
  })

  it('rejects a name when any resolved address is not public', async () => {
    const answers = [
      ['127.0.0.1'],
      ['93.184.216.34', '10.0.0.1'],
      ['::ffff:127.0.0.1'],
      ['::1'],
      ['fe80::1%lo0']
    ]
    for (const answer of answers) {
      const { handle, logs } = await proxy({ resolver: async () => answer.map((address) => ({ address })) })
      expect(await request(handle.port, connect('api.example.com:443'))).toMatch(/^HTTP\/1\.1 403/)
      expect(logs[0]?.verdict).toBe('denied-address')
    }
  })

  it('looks a name up once per connection', async () => {
    let lookups = 0
    const { handle, target, echo } = await tunnelProxy({
      resolver: async () => [{ address: lookups++ === 0 ? '127.0.0.1' : '10.0.0.1' }]
    })
    const { socket, closed } = open(handle.port)
    socket.end(connect(target))
    expect(await closed).toMatch(/ 200 /)
    expect(lookups).toBe(1)
    expect(echo.connections()).toBe(1)
  })

  it('reports resolver and connect failures without details', async () => {
    const failing = await proxy({
      resolver: async () => {
        throw new Error('internal detail')
      }
    })
    const text = await request(failing.handle.port, connect('api.example.com:443'))
    expect(text).toMatch(/^HTTP\/1\.1 502/)
    expect(text).not.toContain('internal')

    const { handle, logs } = await proxy({
      allowedHosts: ['api.example.com:1'],
      internalTestOptions: { allowLoopbackUpstream: true }
    })
    expect(await request(handle.port, connect('api.example.com:1'))).toMatch(/^HTTP\/1\.1 502/)
    expect(logs[0]?.verdict).toBe('connect-failed')
  })

  it('times out slow handshakes and stuck lookups', async () => {
    const { handle, logs } = await proxy({
      limits: { handshakeTimeoutMs: 40 },
      resolver: () => new Promise(() => {})
    })
    expect(await request(handle.port, 'CONNECT api')).toBe('')
    expect(await request(handle.port, connect('api.example.com:443'))).toBe('')
    expect(logs.map((l) => l.verdict)).toEqual(['handshake-timeout', 'handshake-timeout'])
  })

  it('closes idle tunnels', async () => {
    const { handle, target } = await tunnelProxy({ limits: { idleTimeoutMs: 40 } })
    expect(await request(handle.port, connect(target))).toMatch(/ 200 /)
  })

  it('caps concurrent connections', async () => {
    const { handle, target } = await tunnelProxy({ limits: { maxConnections: 1 } })
    const first = open(handle.port)
    first.socket.write(connect(target))
    await until(() => first.text().includes(' 200 '))
    expect(await request(handle.port, connect(target))).toBe('')
    first.socket.destroy()
  })

  it('closes active tunnels on close() and on abort', async () => {
    const aborter = new AbortController()
    for (const stop of ['close', 'abort'] as const) {
      const { handle, target } = await tunnelProxy({ signal: aborter.signal })
      const client = open(handle.port)
      client.socket.write(connect(target))
      await until(() => client.text().includes(' 200 '))
      if (stop === 'close') await Promise.all([handle.close(), handle.close()])
      else aborter.abort()
      await client.closed
      await handle.close()
      expect(await request(handle.port, connect(target))).toBe('')
    }
    await expect(proxy({ signal: aborter.signal })).rejects.toThrow(/aborted/)
  })

  it('hides the token in its URL', async () => {
    const { handle } = await proxy()
    expect(handle.url.reveal()).toBe(`http://smartflows:${TOKEN}@127.0.0.1:${handle.port}`)
    expect(inspect(handle) + JSON.stringify(handle) + String(handle.url)).not.toContain(TOKEN)
    expect(buildProxyUrl('::1', 1, createEgressToken()).reveal()).toMatch(/@\[::1\]:1$/)
  })
})

describe('standalone entry', () => {
  const config = { token: TOKEN, allowedHosts: ['api.example.com'], bindHost: '127.0.0.1', port: 0 }

  function streams() {
    const io = { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() }
    let out = ''
    let err = ''
    io.stdout.on('data', (d) => (out += d))
    io.stderr.on('data', (d) => (err += d))
    return { io, out: () => out, err: () => err }
  }

  it('prints one ready line, then stops on signal or closed stdin', async () => {
    for (const how of ['signal', 'stdin'] as const) {
      const s = streams()
      const stop = new AbortController()
      const exit = main(s.io, stop.signal)
      const text = JSON.stringify(config)
      s.io.stdin.write(text.slice(0, 10))
      s.io.stdin.write(`${text.slice(10)}\n`)
      await until(() => s.out().endsWith('\n'))
      const ready = JSON.parse(s.out()) as { ready: boolean; port: number }
      expect(ready.ready).toBe(true)
      expect(await request(ready.port, connect('evil.com:443'))).toMatch(/ 403 /)
      if (how === 'signal') stop.abort()
      else s.io.stdin.end()
      expect(await exit).toBe(0)
      expect(s.err()).toContain('denied-host')
      expect(s.out() + s.err()).not.toContain(TOKEN)
    }
  })

  it('fails without quoting its input', async () => {
    for (const line of [
      `{"token":"${TOKEN}" oops\n`,
      `${JSON.stringify({ ...config, internalTestOptions: { allowLoopbackUpstream: true } })}\n`,
      `${JSON.stringify({ ...config, allowedHosts: [] })}\n`,
      JSON.stringify(config)
    ]) {
      const s = streams()
      const exit = main(s.io)
      s.io.stdin.end(line)
      expect(await exit).toBe(1)
      expect(s.out()).toBe('')
      expect(s.err()).not.toContain(TOKEN)
    }
  })

  it('runs as a process and exits when stdin closes', async () => {
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', path.join(import.meta.dirname, 'egressProxy.ts')],
      { stdio: ['pipe', 'pipe', 'ignore'] }
    )
    cleanups.push(() => child.kill('SIGKILL'))
    child.stdin.write(`${JSON.stringify(config)}\n`)
    const line = await new Promise<string>((r) => child.stdout.once('data', (d) => r(String(d))))
    expect(JSON.parse(line)).toMatchObject({ ready: true, host: '127.0.0.1' })
    const code = new Promise((r) => child.once('exit', r))
    child.stdin.end()
    expect(await code).toBe(0)
  })
})
