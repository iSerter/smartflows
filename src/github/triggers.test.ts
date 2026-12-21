import { describe, expect, it } from 'vitest'
import {
  candidatesFromComments,
  candidatesFromIssueEvents,
  classifyCandidates,
  deriveSlugBase,
  isAuthorAllowed,
  matchesSlashCommand,
  nextFreeSlug
} from './triggers'

describe('triggers', () => {
  it('matches slash commands only at line start outside fences and quotes as exact tokens', () => {
    expect(matchesSlashCommand('/smartflows plan', '/smartflows plan')).toBe(true)
    expect(matchesSlashCommand('hello\r\n  /smartflows plan  \r\nworld', '/smartflows plan')).toBe(true)
    expect(matchesSlashCommand('/smartflows plan extra args', '/smartflows plan')).toBe(true)

    // Reject mid-line, prefix token, fenced, and quoted
    expect(matchesSlashCommand('please run /smartflows plan', '/smartflows plan')).toBe(false)
    expect(matchesSlashCommand('/smartflows planner', '/smartflows plan')).toBe(false)
    expect(matchesSlashCommand('```\n/smartflows plan\n```', '/smartflows plan')).toBe(false)
    expect(matchesSlashCommand('~~~\n/smartflows plan\n~~~', '/smartflows plan')).toBe(false)
    expect(matchesSlashCommand('> /smartflows plan', '/smartflows plan')).toBe(false)
  })

  it('extracts label events and respects null trigger', () => {
    const events = [
      {
        id: 10,
        event: 'labeled',
        actor: { login: 'Alice', type: 'User' },
        label: { name: 'smartflows:plan' },
        created_at: '2026-12-21T00:00:00Z',
        issue: { number: 42 }
      },
      {
        id: 11,
        event: 'labeled',
        actor: { login: 'Alice', type: 'User' },
        label: { name: 'other' },
        created_at: '2026-12-21T00:00:01Z',
        issue: { number: 42 }
      }
    ]
    const cands = candidatesFromIssueEvents(events, {
      triggers: { label: 'smartflows:plan', slashCommand: null }
    })
    expect(cands).toHaveLength(1)
    expect(cands[0]!.triggerId).toBe('label:10')
    expect(cands[0]!.actor).toBe('Alice')

    expect(
      candidatesFromIssueEvents(events, { triggers: { label: null, slashCommand: '/smartflows plan' } })
    ).toEqual([])
  })

  it('classifies actors case-insensitively, rejects bots and PRs, and dedupes triggers and issues', () => {
    const comments = candidatesFromComments(
      [
        {
          id: 1,
          body: '/smartflows plan',
          user: { login: 'ALICE', type: 'User' },
          issue_url: 'https://api.github.com/repos/o/r/issues/5',
          html_url: 'https://github.com/o/r/issues/5#issuecomment-1'
        },
        {
          id: 2,
          body: '/smartflows plan',
          user: { login: 'alice', type: 'User' },
          issue_url: 'https://api.github.com/repos/o/r/issues/5',
          html_url: 'https://github.com/o/r/issues/5#issuecomment-2'
        },
        {
          id: 3,
          body: '/smartflows plan',
          user: { login: 'alice', type: 'Bot' },
          issue_url: 'https://api.github.com/repos/o/r/issues/6',
          html_url: 'https://github.com/o/r/issues/6#issuecomment-3'
        },
        {
          id: 4,
          body: '/smartflows plan',
          user: { login: 'mallory', type: 'User' },
          issue_url: 'https://api.github.com/repos/o/r/issues/7',
          html_url: 'https://github.com/o/r/issues/7#issuecomment-4'
        },
        {
          id: 5,
          body: '/smartflows plan',
          user: { login: 'alice', type: 'User' },
          issue_url: 'https://api.github.com/repos/o/r/issues/8',
          html_url: 'https://github.com/o/r/pull/8#issuecomment-5'
        }
      ],
      { triggers: { label: null, slashCommand: '/smartflows plan' } }
    )

    const out = classifyCandidates(
      comments,
      { processedTriggers: {}, issues: {} },
      { allowedActors: ['alice'] }
    )

    expect(out.map((c) => [c.candidate.triggerId, c.outcome])).toEqual([
      ['comment:1', 'queued'],
      ['comment:2', 'duplicate-issue'],
      ['comment:3', 'rejected-actor'],
      ['comment:4', 'rejected-actor'],
      ['comment:5', 'not-a-trigger']
    ])
  })

  it('enforces author allowlist rule', () => {
    expect(isAuthorAllowed('bob', { allowedActors: ['alice'], requireAllowlistedAuthor: true })).toBe(
      false
    )
    expect(
      isAuthorAllowed('ALICE', { allowedActors: ['alice'], requireAllowlistedAuthor: true })
    ).toBe(true)
    expect(isAuthorAllowed('bob', { allowedActors: ['alice'], requireAllowlistedAuthor: false })).toBe(
      true
    )
  })

  it('derives and deduplicates slugs cleanly', () => {
    expect(deriveSlugBase(12, 'Add Dark Mode & Theme Toggle!')).toBe(
      'gh-12-add-dark-mode-theme-toggle'
    )
    const taken = new Set(['gh-12-foo', 'gh-12-foo-2'])
    expect(nextFreeSlug('gh-12-foo', (s) => taken.has(s))).toBe('gh-12-foo-3')
  })
})
