import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { realpathSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import type { Duplex, Readable, Writable } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { SecretPayload, type EgressProxyHandle } from './types'

/*
 * Runs in-process on the host and as a standalone file in the Docker sidecar, so it may
 * only depend on Node built-ins and the dependency-free `types.ts`.
 */

const PROXY_USER = 'smartflows'
const DEFAULT_PORT = 443
const MAX_ADDRESSES = 4
const MAX_CONFIG_BYTES = 256 * 1024

export type EgressResolver = (host: string) => Promise<readonly { address: string }[]>

export interface EgressProxyLimits {
  maxHeaderBytes: number
  /** From accepting the client until the tunnel is open. */
  handshakeTimeoutMs: number
  idleTimeoutMs: number
  maxConnections: number
}

export const DEFAULT_EGRESS_LIMITS: Readonly<EgressProxyLimits> = {
  maxHeaderBytes: 8 * 1024,
  handshakeTimeoutMs: 15_000,
  // Model responses can pause for minutes while reasoning.
  idleTimeoutMs: 10 * 60_000,
  maxConnections: 128
}

export type EgressVerdict =
  | 'allowed'
  | 'denied-method'
  | 'denied-auth'
  | 'denied-authority'
  | 'denied-host'
  | 'denied-address'
  | 'malformed'
  | 'handshake-timeout'
  | 'resolve-failed'
  | 'connect-failed'

export interface EgressLogEntry {
  /** Null until the client has authenticated and sent a well-formed host. */
  host: string | null
  verdict: EgressVerdict
  bytesUp: number
  bytesDown: number
}

export interface EgressProxyOptions {
  bindHost: string
  /** Default 0, which picks a free port. */
  port?: number
  /** `host`, `host:port`, `*.host` or `*.host:port`. The port defaults to 443. */
  allowedHosts: readonly string[]
  sessionToken: string | SecretPayload
  resolver?: EgressResolver
  limits?: Partial<EgressProxyLimits>
  signal?: AbortSignal
  onLog?: (entry: EgressLogEntry) => void
  /** Tests only. The standalone entry cannot set it. */
  internalTestOptions?: { allowLoopbackUpstream?: boolean }
}

export function createEgressToken(): SecretPayload {
  return new SecretPayload(randomBytes(32).toString('base64url'))
}

/** For drivers whose guest reaches the proxy under another name than its bind address. */
export function buildProxyUrl(
  host: string,
  port: number,
  token: string | SecretPayload
): SecretPayload {
  const text = token instanceof SecretPayload ? token.reveal() : token
  const authority = net.isIPv6(host) ? `[${host}]` : host
  return new SecretPayload(`http://${PROXY_USER}:${text}@${authority}:${port}`)
}

/** Returns the canonical name, or null for anything that is not a plain DNS name. */
export function normalizeHostName(raw: string): string | null {
  const host = raw.toLowerCase().replace(/\.$/, '')
  if (host.length === 0 || host.length > 253) return null
  const labels = host.split('.')
  if (!labels.every((l) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l))) return null
  // Resolvers read names such as `127.1`, `2130706433` and `0x7f.1` as IPv4 addresses.
  if (/^(?:\d+|0x[0-9a-f]*)$/.test(labels.at(-1)!)) return null
  return host
}

function parsePort(raw: string): number | null {
  if (!/^[1-9]\d{0,4}$/.test(raw)) return null
  const port = Number(raw)
  return port <= 65_535 ? port : null
}

interface HostRule {
  host: string
  wildcard: boolean
  port: number
}

function parseRule(entry: string): HostRule {
  const invalid = (): Error => new Error(`Invalid allowed host '${entry}'`)
  const match = /^(\*\.)?([^:*]+)(?::(.*))?$/.exec(entry.trim())
  if (!match) throw invalid()
  const host = normalizeHostName(match[2]!)
  const port = match[3] === undefined ? DEFAULT_PORT : parsePort(match[3])
  const wildcard = match[1] !== undefined
  if (!host || port === null) throw invalid()
  // `*.com` would allow nearly everything.
  if (wildcard && !host.includes('.')) throw invalid()
  return { host, wildcard, port }
}

function parseAuthority(raw: string): { host: string; port: number } | null {
  const match = /^([^:]+):([^:]+)$/.exec(raw)
  if (!match) return null
  const host = normalizeHostName(match[1]!)
  const port = parsePort(match[2]!)
  return host && port !== null ? { host, port } : null
}

function matchesRule(rule: HostRule, host: string, port: number): boolean {
  if (rule.port !== port) return false
  return rule.wildcard ? host.endsWith(`.${rule.host}`) : host === rule.host
}

const blockedV4 = new net.BlockList()
for (const [prefix, bits] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4]
] as const) {
  blockedV4.addSubnet(prefix, bits, 'ipv4')
}

/** Only global unicast is allowed, which already excludes mapped, NAT64, ULA and link-local. */
const globalV6 = new net.BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const blockedV6 = new net.BlockList()
for (const [prefix, bits] of [
  // Protocol assignments, including Teredo, which embeds IPv4 addresses.
  ['2001::', 23],
  ['2001:db8::', 32],
  // 6to4 embeds IPv4 addresses too.
  ['2002::', 16],
  ['3fff::', 20]
] as const) {
  blockedV6.addSubnet(prefix, bits, 'ipv6')
}

export function isPublicAddress(address: string): boolean {
  if (net.isIPv4(address)) return !blockedV4.check(address, 'ipv4')
  // A zone index only makes sense for local addresses.
  if (!net.isIPv6(address) || address.includes('%')) return false
  return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
}

const defaultResolver: EgressResolver = (host) => lookup(host, { all: true })

function digest(text: string): Buffer {
  return createHash('sha256').update(text).digest()
}

function readBasicCredentials(headers: string[]): string | null {
  const values = headers.filter((_, i) => i % 2 === 1 && headers[i - 1]!.toLowerCase() === 'proxy-authorization')
  if (values.length !== 1) return null
  const match = /^basic +([A-Za-z0-9+/=]+)$/i.exec(values[0]!.trim())
  return match ? Buffer.from(match[1]!, 'base64').toString('utf-8') : null
}

function connectTo(
  address: string,
  port: number,
  timeoutMs: number,
  sockets: Set<Duplex>
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: address, port, allowHalfOpen: true })
    sockets.add(socket)
    socket.once('close', () => {
      sockets.delete(socket)
      clearTimeout(timer)
      reject(new Error('connect failed'))
    })
    // Stays attached for the life of the tunnel; `close` does the cleanup.
    socket.on('error', () => socket.destroy())
    const timer = setTimeout(() => socket.destroy(), timeoutMs)
    socket.once('connect', () => {
      clearTimeout(timer)
      resolve(socket)
    })
  })
}

const STATUS_TEXT = {
  400: 'Bad Request',
  403: 'Forbidden',
  405: 'Method Not Allowed',
  407: 'Proxy Authentication Required',
  431: 'Request Header Fields Too Large',
  502: 'Bad Gateway'
} as const

function refuse(socket: Duplex, status: keyof typeof STATUS_TEXT): void {
  if (socket.destroyed) return
  const challenge = status === 407 ? 'Proxy-Authenticate: Basic realm="smartflows"\r\n' : ''
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status]}\r\n${challenge}Connection: close\r\nContent-Length: 0\r\n\r\n`,
    () => socket.destroy()
  )
}

export async function startEgressProxy(opts: EgressProxyOptions): Promise<EgressProxyHandle> {
  const token =
    opts.sessionToken instanceof SecretPayload ? opts.sessionToken.reveal() : opts.sessionToken
  if (!/^[A-Za-z0-9_-]{16,}$/.test(token)) {
    throw new Error('The egress proxy token must be at least 16 URL-safe characters')
  }
  if (opts.allowedHosts.length === 0) throw new Error('The egress proxy needs an allowed host')
  if (opts.signal?.aborted) throw new Error('The egress proxy was aborted before it started')

  const rules = opts.allowedHosts.map(parseRule)
  const limits: EgressProxyLimits = { ...DEFAULT_EGRESS_LIMITS, ...opts.limits }
  for (const [name, value] of Object.entries(limits)) {
    // A zero or NaN would silently switch the limit off.
    if (!Number.isInteger(value) || value <= 0 || value > 2 ** 31 - 1) {
      throw new Error(`Invalid egress proxy limit '${name}'`)
    }
  }
  const resolver = opts.resolver ?? defaultResolver
  const expected = digest(`${PROXY_USER}:${token}`)
  const allowLoopback = opts.internalTestOptions?.allowLoopbackUpstream === true

  const sockets = new Set<Duplex>()
  const handshakes = new Map<Duplex, NodeJS.Timeout>()
  let closing: Promise<void> | null = null

  const log = (
    verdict: EgressVerdict,
    host: string | null = null,
    bytesUp = 0,
    bytesDown = 0
  ): void => {
    try {
      opts.onLog?.({ host, verdict, bytesUp, bytesDown })
    } catch {
      /* logging must not affect traffic */
    }
  }

  const endHandshake = (socket: Duplex): void => {
    clearTimeout(handshakes.get(socket))
    handshakes.delete(socket)
  }

  const isAllowedAddress = (address: string): boolean =>
    isPublicAddress(address) || (allowLoopback && (address === '127.0.0.1' || address === '::1'))

  const handleConnect = async (
    req: http.IncomingMessage,
    client: net.Socket,
    head: Buffer
  ): Promise<void> => {
    const deny = (
      status: keyof typeof STATUS_TEXT,
      verdict: EgressVerdict,
      host?: string
    ): void => {
      if (client.destroyed) return
      log(verdict, host)
      refuse(client, status)
    }

    // First, so that an unauthenticated client learns nothing about the allowlist.
    const credentials = readBasicCredentials(req.rawHeaders)
    if (!timingSafeEqual(digest(credentials ?? ''), expected)) return deny(407, 'denied-auth')

    const target = parseAuthority(req.url ?? '')
    if (!target) return deny(400, 'denied-authority')
    const { host, port } = target
    if (!rules.some((r) => matchesRule(r, host, port))) return deny(403, 'denied-host', host)

    let addresses: string[]
    try {
      addresses = (await resolver(host)).map((a) => a.address)
    } catch {
      return deny(502, 'resolve-failed', host)
    }
    if (client.destroyed) return
    if (addresses.length === 0) return deny(502, 'resolve-failed', host)
    // One bad answer rejects all of them, because it signals a rebinding attempt.
    if (!addresses.every(isAllowedAddress)) return deny(403, 'denied-address', host)

    // Containers often have no IPv6 route, so IPv4 goes first.
    const ordered = [...addresses]
      .sort((a, b) => net.isIP(a) - net.isIP(b))
      .slice(0, MAX_ADDRESSES)
    let upstream: net.Socket | null = null
    for (const address of ordered) {
      try {
        upstream = await connectTo(
          address,
          port,
          Math.ceil(limits.handshakeTimeoutMs / ordered.length),
          sockets
        )
        break
      } catch {
        if (client.destroyed) return
      }
    }
    if (!upstream) return deny(502, 'connect-failed', host)
    if (client.destroyed || closing) {
      upstream.destroy()
      return
    }

    const remote = upstream
    endHandshake(client)
    const onIdle = (): void => {
      client.destroy()
      remote.destroy()
    }
    client.setTimeout(limits.idleTimeoutMs, onIdle)
    remote.setTimeout(limits.idleTimeoutMs, onIdle)
    // destroySoon flushes data that is still queued for a slow peer.
    client.once('close', () => remote.destroySoon())
    remote.once('close', () => {
      log('allowed', host, remote.bytesWritten, remote.bytesRead)
      client.destroySoon()
    })
    client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    if (head.length > 0) remote.write(head)
    client.pipe(remote)
    remote.pipe(client)
  }

  const server = http.createServer({
    maxHeaderSize: limits.maxHeaderBytes,
    requireHostHeader: false,
    // The per-socket handshake timer covers slow requests.
    headersTimeout: 0,
    requestTimeout: 0
  })
  server.maxConnections = limits.maxConnections
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => {
      sockets.delete(socket)
      endHandshake(socket)
    })
    handshakes.set(
      socket,
      setTimeout(() => {
        log('handshake-timeout')
        socket.destroy()
      }, limits.handshakeTimeoutMs)
    )
  })
  server.on('connect', (req, socket, head) => {
    handleConnect(req, socket as net.Socket, head).catch(() => socket.destroy())
  })
  server.on('request', (req) => {
    log('denied-method')
    refuse(req.socket, 405)
  })
  server.on('clientError', (err: NodeJS.ErrnoException, socket) => {
    if (socket.destroyed || !socket.writable) {
      socket.destroy()
      return
    }
    log('malformed')
    refuse(socket, err.code === 'HPE_HEADER_OVERFLOW' ? 431 : 400)
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen({ host: opts.bindHost, port: opts.port ?? 0 }, () => {
      server.off('error', reject)
      resolve()
    })
  })
  server.on('error', () => {})

  const close = (): Promise<void> => {
    closing ??= new Promise<void>((resolve) => {
      opts.signal?.removeEventListener('abort', onAbort)
      server.close(() => resolve())
      for (const socket of sockets) socket.destroy()
    })
    return closing
  }
  const onAbort = (): void => void close()
  opts.signal?.addEventListener('abort', onAbort, { once: true })
  if (opts.signal?.aborted) {
    await close()
    throw new Error('The egress proxy was aborted while it started')
  }

  const { port } = server.address() as net.AddressInfo
  return { host: opts.bindHost, port, url: buildProxyUrl(opts.bindHost, port, token), close }
}

interface StandaloneConfig {
  token: string
  allowedHosts: string[]
  bindHost: string
  port: number
}

function parseConfig(line: string): StandaloneConfig {
  // Parse errors quote their input, which holds the token.
  let raw: unknown
  try {
    raw = JSON.parse(line)
  } catch {
    throw new Error('The configuration is not valid JSON')
  }
  const config = (raw ?? {}) as Record<string, unknown>
  const { token, allowedHosts, bindHost, port, ...unknown } = config
  if (Object.keys(unknown).length > 0) throw new Error('The configuration has unknown keys')
  if (
    typeof token !== 'string' ||
    typeof bindHost !== 'string' ||
    bindHost === '' ||
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 0 ||
    port > 65_535 ||
    !Array.isArray(allowedHosts) ||
    !allowedHosts.every((h): h is string => typeof h === 'string')
  ) {
    throw new Error('The configuration needs token, allowedHosts, bindHost and port')
  }
  return { token, allowedHosts, bindHost, port }
}

function readFirstLine(input: Readable): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    const finish = (fn: () => void): void => {
      input.off('data', onData)
      input.off('end', onEnd)
      input.off('error', onEnd)
      fn()
    }
    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.from(chunk)
      const nl = buf.indexOf(0x0a)
      const part = nl === -1 ? buf : buf.subarray(0, nl)
      chunks.push(part)
      size += part.length
      if (size > MAX_CONFIG_BYTES) {
        finish(() => reject(new Error('The configuration is too large')))
      } else if (nl !== -1) {
        finish(() => resolve(Buffer.concat(chunks).toString('utf-8')))
      }
    }
    const onEnd = (): void =>
      finish(() => reject(new Error('Input closed before a configuration line arrived')))
    input.on('data', onData)
    input.once('end', onEnd)
    input.once('error', onEnd)
  })
}

/**
 * Standalone mode. The first stdin line is the JSON configuration. Keep stdin open
 * afterwards: its end means that the owner is gone and stops the proxy. Resolves with
 * the process exit code.
 */
export async function main(
  io: { stdin: Readable; stdout: Writable; stderr: Writable } = process,
  signal?: AbortSignal
): Promise<number> {
  const stopped = new Promise<void>((resolve) => {
    const stop = (): void => resolve()
    io.stdin.once('end', stop)
    io.stdin.once('close', stop)
    io.stdin.once('error', stop)
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) stop()
  })
  try {
    const line = await Promise.race([readFirstLine(io.stdin), stopped.then(() => null)])
    if (line === null) throw new Error('Stopped before a configuration line arrived')
    const config = parseConfig(line)
    io.stdin.resume()
    const proxy = await startEgressProxy({
      bindHost: config.bindHost,
      port: config.port,
      allowedHosts: config.allowedHosts,
      sessionToken: config.token,
      onLog: (entry) => void io.stderr.write(`${JSON.stringify(entry)}\n`)
    })
    io.stdout.write(`${JSON.stringify({ ready: true, host: proxy.host, port: proxy.port })}\n`)
    await stopped
    await proxy.close()
    return 0
  } catch (err) {
    io.stderr.write(`egress proxy: ${err instanceof Error ? err.message : 'failed'}\n`)
    return 1
  }
}

/**
 * The name check matters when a bundler inlines this module into another entry, where
 * `import.meta.url` is that entry's own URL.
 */
function isProcessEntry(): boolean {
  const script = process.argv[1]
  if (!script) return false
  try {
    const entry = realpathSync(script)
    return (
      /^(?:egressProxy|egress-proxy)\.[cm]?[jt]s$/.test(path.basename(entry)) &&
      entry === realpathSync(fileURLToPath(import.meta.url))
    )
  } catch {
    return false
  }
}

if (isProcessEntry()) {
  const stop = new AbortController()
  process.once('SIGTERM', () => stop.abort())
  process.once('SIGINT', () => stop.abort())
  void main(process, stop.signal).then((code) => process.exit(code))
}
