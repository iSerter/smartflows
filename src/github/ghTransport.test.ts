import { describe, expect, it } from 'vitest'
import {
  FakeGhTransport,
  GhCliTransport,
  parseIncludeOutput,
  type ExecFileLike
} from './ghTransport'
import { GhTransportError } from './types'

describe('parseIncludeOutput and GhCliTransport', () => {
  it('parses 200 OK with ETag, Link, and JSON body while filtering sensitive headers', () => {
    const raw = [
      'HTTP/2.0 200 OK',
      'Content-Type: application/json; charset=utf-8',
      'ETag: W/"abc123"',
      'X-RateLimit-Remaining: 4990',
      'X-Poll-Interval: 60',
      'Authorization: secret-should-be-dropped',
      'Link: <https://api.github.com/repos/o/r/issues/events?page=2>; rel="next", <https://api.github.com/repos/o/r/issues/events?page=5>; rel="last"',
      '',
      '[{"id":1}]'
    ].join('\r\n')

    const parsed = parseIncludeOutput(raw)
    expect(parsed.status).toBe(200)
    expect(parsed.etag).toBe('W/"abc123"')
    expect(parsed.headers['x-ratelimit-remaining']).toBe('4990')
    expect(parsed.headers['x-poll-interval']).toBe('60')
    expect(parsed.headers['authorization']).toBeUndefined()
    expect(parsed.link).toEqual({
      next: 'https://api.github.com/repos/o/r/issues/events?page=2',
      last: 'https://api.github.com/repos/o/r/issues/events?page=5'
    })
    expect(parsed.json).toEqual([{ id: 1 }])
  })

  it('parses 304 Not Modified even when gh exits non-zero', async () => {
    const calls: Array<{ file: string; args: string[] }> = []
    const mockExec: ExecFileLike = async (file, args) => {
      calls.push({ file, args })
      return {
        exitCode: 1,
        stdout: 'HTTP/2.0 304 Not Modified\r\nETag: W/"abc123"\r\nX-RateLimit-Remaining: 4990\r\n\r\n',
        stderr: 'gh: HTTP 304'
      }
    }

    const transport = new GhCliTransport({ execFileImpl: mockExec })
    const res = await transport.api({
      method: 'GET',
      path: '/repos/o/r/issues/events?per_page=100',
      etag: 'W/"abc123"'
    })
    expect(res.status).toBe(304)
    expect(res.json).toBeNull()
    expect(res.etag).toBe('W/"abc123"')

    // Verify argv hygiene: never --cache, never --paginate
    expect(calls).toHaveLength(1)
    expect(calls[0]!.args).not.toContain('--cache')
    expect(calls[0]!.args).not.toContain('--paginate')
    expect(calls[0]!.args).toContain('If-None-Match: W/"abc123"')
  })

  it('parses 403/429 with rate-limit headers from non-zero exit', async () => {
    const mockExec: ExecFileLike = async () => ({
      exitCode: 1,
      stdout:
        'HTTP/2.0 429 Too Many Requests\r\nRetry-After: 120\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 1700000000\r\n\r\n{"message":"rate limit"}',
      stderr: ''
    })
    const transport = new GhCliTransport({ execFileImpl: mockExec })
    const res = await transport.api({ method: 'GET', path: '/repos/o/r/issues/events' })
    expect(res.status).toBe(429)
    expect(res.headers['retry-after']).toBe('120')
    expect(res.headers['x-ratelimit-remaining']).toBe('0')
    expect(res.headers['x-ratelimit-reset']).toBe('1700000000')
  })

  it('throws GhTransportError(parse) on garbage stdout and never maps it to 304', async () => {
    const mockExec: ExecFileLike = async () => ({
      exitCode: 1,
      stdout: 'not an http response at all',
      stderr: 'network error'
    })
    const transport = new GhCliTransport({ execFileImpl: mockExec })
    await expect(
      transport.api({ method: 'GET', path: '/repos/o/r/issues/events' })
    ).rejects.toMatchObject({ name: 'GhTransportError', kind: 'parse' })
    expect(() => parseIncludeOutput('garbage')).toThrow(GhTransportError)
  })

  it('supports ETag 304 round-trip and pagination in FakeGhTransport', async () => {
    const fake = new FakeGhTransport({ login: 'alice' })
    fake.addIssue('o/r', { number: 1, title: 'One' })
    for (let i = 1; i <= 5; i++) {
      fake.addLabelEvent('o/r', { id: i, issueNumber: 1, label: 'smartflows:plan', actor: 'alice' })
    }

    const p1 = await fake.api({
      method: 'GET',
      path: '/repos/o/r/issues/events?per_page=2'
    })
    expect(p1.status).toBe(200)
    expect((p1.json as any[]).length).toBe(2)
    expect(p1.etag).toBeTruthy()
    expect(p1.link?.next).toContain('page=2')

    const idle = await fake.api({
      method: 'GET',
      path: '/repos/o/r/issues/events?per_page=2',
      etag: p1.etag
    })
    expect(idle.status).toBe(304)
    expect(idle.json).toBeNull()

    const p2 = await fake.api({
      method: 'GET',
      path: p1.link!.next!
    })
    expect(p2.status).toBe(200)
    expect((p2.json as any[]).length).toBe(2)
    expect(p2.link?.next).toContain('page=3')
  })
})
