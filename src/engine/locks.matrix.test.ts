import { describe, expect, it } from 'vitest'
import { CommandKindSchema, type CommandKind, type InFlightRunRecord } from '../schemas/artifacts'
import { evaluateCommandConflict } from './locks'

const SAME = null

/**
 * Captured from the pre-matrix `if` chain: [starting, running, verdict, forced verdict].
 * `SAME` means `--force` did not change the verdict.
 */
const LEGACY_VERDICTS: Array<[CommandKind, CommandKind, string, string | null]> = [
  ['plan', 'plan', "BLOCK Cannot start 'plan' while 'plan' (run-1) is in flight.", SAME],
  ['plan', 'clarify', "BLOCK Cannot start 'plan' while 'clarify' (run-1) is in flight.", SAME],
  ['plan', 'suggest', "BLOCK Cannot start 'plan' while 'suggest' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'suggest' (run-1) is still in flight."],
  ['plan', 'review-suggestion', "BLOCK Cannot start 'plan' while 'review-suggestion' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'review-suggestion' (run-1) is still in flight."],
  ['plan', 'review-master', "BLOCK Cannot start 'plan' while 'review-master' (run-1) is in flight.", SAME],
  ['plan', 'master', "BLOCK Cannot start 'plan' while 'master' (run-1) is in flight.", SAME],
  ['plan', 'approve', "BLOCK Cannot start 'plan' while 'approve' (run-1) is in flight.", SAME],
  ['plan', 'split', "BLOCK Cannot start 'plan' while 'split' (run-1) is in flight.", SAME],
  ['clarify', 'plan', 'ALLOW', SAME],
  ['clarify', 'clarify', 'ALLOW', SAME],
  ['clarify', 'suggest', 'ALLOW', SAME],
  ['clarify', 'review-suggestion', 'ALLOW', SAME],
  ['clarify', 'review-master', 'ALLOW', SAME],
  ['clarify', 'master', 'ALLOW', SAME],
  ['clarify', 'approve', 'ALLOW', SAME],
  ['clarify', 'split', 'ALLOW', SAME],
  ['suggest', 'plan', 'ALLOW', SAME],
  ['suggest', 'clarify', 'ALLOW', SAME],
  ['suggest', 'suggest', 'ALLOW', SAME],
  ['suggest', 'review-suggestion', 'ALLOW', SAME],
  ['suggest', 'review-master', 'ALLOW', SAME],
  ['suggest', 'master', "WARN In-flight 'master' run (run-1) is already running; this new suggestion will not be included in that synthesis.", SAME],
  ['suggest', 'approve', 'ALLOW', SAME],
  ['suggest', 'split', 'ALLOW', SAME],
  ['review-suggestion', 'plan', 'ALLOW', SAME],
  ['review-suggestion', 'clarify', 'ALLOW', SAME],
  ['review-suggestion', 'suggest', 'ALLOW', SAME],
  ['review-suggestion', 'review-suggestion', 'ALLOW', SAME],
  ['review-suggestion', 'review-master', 'ALLOW', SAME],
  ['review-suggestion', 'master', "WARN In-flight 'master' run (run-1) is already running; this review will not be included in that synthesis.", SAME],
  ['review-suggestion', 'approve', 'ALLOW', SAME],
  ['review-suggestion', 'split', 'ALLOW', SAME],
  ['review-master', 'plan', 'ALLOW', SAME],
  ['review-master', 'clarify', 'ALLOW', SAME],
  ['review-master', 'suggest', 'ALLOW', SAME],
  ['review-master', 'review-suggestion', 'ALLOW', SAME],
  ['review-master', 'review-master', 'ALLOW', SAME],
  ['review-master', 'master', "BLOCK Cannot start 'review --target master' while 'master' (run-1) is in flight.", SAME],
  ['review-master', 'approve', 'ALLOW', SAME],
  ['review-master', 'split', "BLOCK Cannot start 'review --target master' while 'split' (run-1) is in flight.", SAME],
  ['master', 'plan', "BLOCK Cannot start 'master' while 'plan' (run-1) is in flight.", SAME],
  ['master', 'clarify', "BLOCK Cannot start 'master' while 'clarify' (run-1) is in flight.", SAME],
  ['master', 'suggest', "BLOCK Cannot start 'master' while 'suggest' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'suggest' (run-1) is still in flight."],
  ['master', 'review-suggestion', "BLOCK Cannot start 'master' while 'review-suggestion' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'review-suggestion' (run-1) is still in flight."],
  ['master', 'review-master', "BLOCK Cannot start 'master' while 'review-master' (run-1) is in flight.", SAME],
  ['master', 'master', "BLOCK Cannot start 'master' while 'master' (run-1) is in flight.", SAME],
  ['master', 'approve', "BLOCK Cannot start 'master' while 'approve' (run-1) is in flight.", SAME],
  ['master', 'split', "BLOCK Cannot start 'master' while 'split' (run-1) is in flight.", SAME],
  ['approve', 'plan', 'ALLOW', SAME],
  ['approve', 'clarify', 'ALLOW', SAME],
  ['approve', 'suggest', 'WARN Note: parallel suggestion run (run-1) is currently in flight.', SAME],
  ['approve', 'review-suggestion', 'WARN Warning: suggestion review (run-1) is still in flight.', SAME],
  ['approve', 'review-master', "BLOCK Cannot 'approve' while 'review-master' (run-1) is in flight.", SAME],
  ['approve', 'master', "BLOCK Cannot 'approve' while 'master' (run-1) is in flight.", SAME],
  ['approve', 'approve', 'ALLOW', SAME],
  ['approve', 'split', "BLOCK Cannot 'approve' while 'split' (run-1) is in flight.", SAME],
  ['split', 'plan', 'ALLOW', SAME],
  ['split', 'clarify', 'ALLOW', SAME],
  ['split', 'suggest', 'ALLOW', SAME],
  ['split', 'review-suggestion', 'ALLOW', SAME],
  ['split', 'review-master', "BLOCK Cannot 'split' while 'review-master' (run-1) is in flight.", SAME],
  ['split', 'master', "BLOCK Cannot 'split' while 'master' (run-1) is in flight.", SAME],
  ['split', 'approve', 'ALLOW', SAME],
  ['split', 'split', "BLOCK Cannot 'split' while 'split' (run-1) is in flight.", SAME]
]

/** A = allow, W = allow with warning, B = block, F = block unless --force. Columns follow KINDS. */
const KINDS: CommandKind[] = [
  'plan',
  'clarify',
  'suggest',
  'review-suggestion',
  'review-master',
  'master',
  'approve',
  'split',
  'implement',
  'check'
]
const EXPECTED: Record<CommandKind, string> = {
  plan: 'BBFFBBBBBB',
  clarify: 'AAAAAAAABA',
  suggest: 'AAAAAWAAAA',
  'review-suggestion': 'AAAAAWAAAA',
  'review-master': 'AAAAABABAA',
  master: 'BBFFBBBBBB',
  approve: 'AAWWBBABBA',
  split: 'AAAABBABBB',
  implement: 'BBAAABBBBB',
  check: 'AAAAAAABBB'
}

function run(command: CommandKind, runId = 'run-1'): InFlightRunRecord {
  return {
    runId,
    command,
    agents: [],
    inputs: [],
    outputs: [],
    pid: 1,
    processStartTime: '',
    startedAt: '2026-01-01T00:00:00.000Z'
  }
}

function describeVerdict(starting: CommandKind, running: CommandKind, force: boolean): string {
  const verdict = evaluateCommandConflict(starting, [run(running)], force)
  if (verdict.decision === 'block') return `BLOCK ${verdict.reason}`
  return verdict.warnings.length > 0 ? `WARN ${verdict.warnings.join('|')}` : 'ALLOW'
}

describe('command conflict matrix', () => {
  it('covers every command kind', () => {
    expect([...KINDS].sort()).toEqual([...CommandKindSchema.options].sort())
    expect(LEGACY_VERDICTS).toHaveLength(64)
  })

  it.each(LEGACY_VERDICTS)(
    'keeps the original verdict for %s while %s runs',
    (starting, running, plain, forced) => {
      expect(describeVerdict(starting, running, false)).toBe(plain)
      expect(describeVerdict(starting, running, true)).toBe(forced ?? plain)
    }
  )

  it.each(KINDS.flatMap((s) => KINDS.map((r, i) => [s, r, EXPECTED[s][i]!] as const)))(
    '%s while %s runs is %s',
    (starting, running, code) => {
      const plain = { A: 'ALLOW', W: 'WARN', B: 'BLOCK', F: 'BLOCK' }[code]
      const forced = { A: 'ALLOW', W: 'WARN', B: 'BLOCK', F: 'WARN' }[code]
      expect(describeVerdict(starting, running, false).split(' ')[0]).toBe(plain)
      expect(describeVerdict(starting, running, true).split(' ')[0]).toBe(forced)
    }
  )

  it('names both commands and the run in new block messages', () => {
    expect(describeVerdict('implement', 'check', true)).toBe(
      "BLOCK Cannot start 'implement' while 'check' (run-1) is in flight."
    )
    expect(describeVerdict('approve', 'implement', true)).toBe(
      "BLOCK Cannot 'approve' while 'implement' (run-1) is in flight."
    )
  })

  it('accumulates warnings and lets any block win across several runs', () => {
    const warned = evaluateCommandConflict('approve', [run('suggest', 'a'), run('review-suggestion', 'b')])
    expect(warned).toMatchObject({ decision: 'allow' })
    expect(warned.decision === 'allow' && warned.warnings).toHaveLength(2)

    expect(evaluateCommandConflict('master', [run('suggest', 'a'), run('implement', 'b')], true)).toEqual({
      decision: 'block',
      reason: "Cannot start 'master' while 'implement' (b) is in flight."
    })
  })
})
