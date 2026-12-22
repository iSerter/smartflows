import { inspect } from 'node:util'
import { describe, expect, it } from 'vitest'
import {
  GuestFrameParser,
  GuestRequestSchema,
  encodeFrame,
  type GuestFrame,
  type GuestProtocolErrorCode
} from './protocol'
import { SecretPayload } from './types'

const event: GuestFrame = { t: 'event', event: { kind: 'message', text: 'héllo → 🌍' } }
const final: GuestFrame = {
  t: 'result',
  protocol: 1,
  result: { op: 'shell', status: 'exited', exitCode: 0 }
}

function collect(limit?: number) {
  const frames: GuestFrame[] = []
  return { frames, parser: new GuestFrameParser((f) => frames.push(f), limit) }
}

function codeOf(fn: () => unknown): GuestProtocolErrorCode | undefined {
  try {
    fn()
  } catch (err) {
    return (err as { code?: GuestProtocolErrorCode }).code
  }
  return undefined
}

describe('guest protocol', () => {
  it('round-trips frames split at every byte boundary', () => {
    const { frames, parser } = collect()
    for (const byte of Buffer.from(encodeFrame(event) + encodeFrame(final))) {
      parser.push(Buffer.from([byte]))
    }
    expect(parser.finish()).toEqual(final)
    expect(frames).toEqual([event, final])
  })

  it('accepts a final frame without a trailing newline', () => {
    const { parser } = collect()
    parser.push(Buffer.from(encodeFrame(final).trimEnd()))
    expect(parser.finish()).toEqual(final)
  })

  it('rejects oversized frames before a newline arrives', () => {
    const { parser } = collect(64)
    parser.push(Buffer.alloc(60, 0x20))
    expect(codeOf(() => parser.push(Buffer.alloc(10, 0x20)))).toBe('oversized-frame')
  })

  it('rejects malformed, mismatched, trailing and missing frames', () => {
    const push = (text: string) => codeOf(() => collect().parser.push(Buffer.from(`${text}\n`)))
    expect(push('not json')).toBe('malformed-frame')
    expect(push('null')).toBe('malformed-frame')
    expect(push('{"t":"nope"}')).toBe('malformed-frame')
    expect(push('{"t":"result","protocol":2,"result":{}}')).toBe('version-mismatch')
    expect(push(encodeFrame(final) + encodeFrame(event).trimEnd())).toBe('frame-after-final')

    const { parser } = collect()
    parser.push(Buffer.from(encodeFrame(event)))
    expect(codeOf(() => parser.finish())).toBe('missing-final')
  })

  it('rejects credential paths that leave the guest home', () => {
    const request = (path: string) =>
      GuestRequestSchema.safeParse({
        protocol: 1,
        op: 'agent',
        workspace: '/workspace',
        repository: null,
        proxyUrl: null,
        credentials: { files: [{ path, contentBase64: '' }], env: {} },
        agent: {
          provider: 'codex',
          prompt: 'x',
          mode: 'read-only',
          guestIsBoundary: true,
          timeoutMs: 1000
        }
      }).success
    expect(request('.codex/auth.json')).toBe(true)
    for (const bad of ['/etc/passwd', '../x', 'a/../../b', 'a//b', './a', 'a\\b']) {
      expect(request(bad), bad).toBe(false)
    }
  })

  it('never prints a secret payload by accident', () => {
    const secret = new SecretPayload('hunter2')
    const printed = [
      String(secret),
      `${secret}`,
      JSON.stringify({ secret }),
      inspect({ secret }, { showHidden: true, depth: 9 }),
      new Error(`failed with ${secret}`).message
    ].join('\n')
    expect(printed).not.toContain('hunter2')
    expect(secret.reveal()).toBe('hunter2')
  })
})
