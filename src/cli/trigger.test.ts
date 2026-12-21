import { describe, expect, it } from 'vitest'
import { TRIGGER_EXIT } from '../github/types'
import { runTriggerCommand, type TriggerPoster } from './trigger'

describe('CLI smartflows trigger', () => {
  it('returns exit 0 on 202 queued and 202 deduplicated, and never sends actor in body', async () => {
    const seenBodies: unknown[] = []
    const stubPost: TriggerPoster = async (p) => {
      seenBodies.push(p.body)
      return { kind: 'ok', status: 202, json: { queued: true, slug: 'gh-7-demo', deduplicated: false } }
    }
    const out: string[] = []
    const code1 = await runTriggerCommand({
      issue: 7,
      commentId: 99,
      repo: '/tmp/repo',
      postImpl: stubPost,
      stdout: (l) => out.push(l)
    })
    expect(code1).toBe(TRIGGER_EXIT.OK)
    expect(out[0]).toBe('queued gh-7-demo')
    expect(seenBodies[0]).not.toHaveProperty('actor')
    expect(seenBodies[0]).not.toHaveProperty('body')

    const code2 = await runTriggerCommand({
      issue: 7,
      postImpl: async () => ({
        kind: 'ok',
        status: 202,
        json: { queued: true, deduplicated: true }
      }),
      stdout: (l) => out.push(l)
    })
    expect(code2).toBe(TRIGGER_EXIT.OK)
    expect(out[1]).toBe('deduplicated')
  })

  it('returns exit 2 when offline or missing token', async () => {
    expect(
      await runTriggerCommand({
        issue: 1,
        postImpl: async () => ({ kind: 'offline', error: 'ECONNREFUSED' }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.OFFLINE)

    expect(
      await runTriggerCommand({
        issue: 1,
        postImpl: async () => ({ kind: 'no-token' }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.OFFLINE)
  })

  it('returns exit 3 on 403 and 422, and exit 1 on 500 or invalid flags (never 42)', async () => {
    expect(
      await runTriggerCommand({
        issue: 1,
        postImpl: async () => ({ kind: 'http-error', status: 403, json: { rejected: 'actor' } }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.REJECTED)

    expect(
      await runTriggerCommand({
        issue: 1,
        postImpl: async () => ({
          kind: 'http-error',
          status: 422,
          json: { rejected: 'unattributable' }
        }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.REJECTED)

    expect(
      await runTriggerCommand({
        issue: 1,
        postImpl: async () => ({ kind: 'http-error', status: 500, json: { error: 'boom' } }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.ERROR)

    // Both commentId and eventId set -> exit 1
    expect(
      await runTriggerCommand({
        issue: 1,
        commentId: 10,
        eventId: 20,
        postImpl: async () => ({ kind: 'ok', status: 202, json: { queued: true, deduplicated: false } }),
        stderr: () => {}
      })
    ).toBe(TRIGGER_EXIT.ERROR)
  })
})
