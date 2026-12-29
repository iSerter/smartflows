import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  CommandKindSchema,
  RuntimeStateSchema,
  type CommandKind,
  type InFlightRunRecord
} from '../schemas/artifacts'
import {
  evaluateCommandConflict,
  reapStaleInFlightRuns,
  registerInFlightCommand
} from './locks'

const SAME = null

/**
 * Captured from the pre-matrix `if` chain: [starting, running, verdict, forced verdict].
 * `SAME` means `--force` did not change the verdict.
 */
const LEGACY_VERDICTS: Array<[CommandKind, CommandKind, string, string | null]> = [
  ['plan', 'plan', "BLOCK Cannot start 'plan' while 'plan' (run-1) is in flight.", SAME],
  ['plan', 'clarify', "BLOCK Cannot start 'plan' while 'clarify' (run-1) is in flight.", SAME],
  ['plan', 'propose', "BLOCK Cannot start 'plan' while 'propose' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'propose' (run-1) is still in flight."],
  ['plan', 'review-proposal', "BLOCK Cannot start 'plan' while 'review-proposal' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'review-proposal' (run-1) is still in flight."],
  ['plan', 'review-master', "BLOCK Cannot start 'plan' while 'review-master' (run-1) is in flight.", SAME],
  ['plan', 'master', "BLOCK Cannot start 'plan' while 'master' (run-1) is in flight.", SAME],
  ['plan', 'approve', "BLOCK Cannot start 'plan' while 'approve' (run-1) is in flight.", SAME],
  ['plan', 'split', "BLOCK Cannot start 'plan' while 'split' (run-1) is in flight.", SAME],
  ['clarify', 'plan', 'ALLOW', SAME],
  ['clarify', 'clarify', 'ALLOW', SAME],
  ['clarify', 'propose', 'ALLOW', SAME],
  ['clarify', 'review-proposal', 'ALLOW', SAME],
  ['clarify', 'review-master', 'ALLOW', SAME],
  ['clarify', 'master', 'ALLOW', SAME],
  ['clarify', 'approve', 'ALLOW', SAME],
  ['clarify', 'split', 'ALLOW', SAME],
  ['propose', 'plan', 'ALLOW', SAME],
  ['propose', 'clarify', 'ALLOW', SAME],
  ['propose', 'propose', 'ALLOW', SAME],
  ['propose', 'review-proposal', 'ALLOW', SAME],
  ['propose', 'review-master', 'ALLOW', SAME],
  ['propose', 'master', "WARN In-flight 'master' run (run-1) is already running; this new proposal will not be included in that synthesis.", SAME],
  ['propose', 'approve', 'ALLOW', SAME],
  ['propose', 'split', 'ALLOW', SAME],
  ['review-proposal', 'plan', 'ALLOW', SAME],
  ['review-proposal', 'clarify', 'ALLOW', SAME],
  ['review-proposal', 'propose', 'ALLOW', SAME],
  ['review-proposal', 'review-proposal', 'ALLOW', SAME],
  ['review-proposal', 'review-master', 'ALLOW', SAME],
  ['review-proposal', 'master', "WARN In-flight 'master' run (run-1) is already running; this review will not be included in that synthesis.", SAME],
  ['review-proposal', 'approve', 'ALLOW', SAME],
  ['review-proposal', 'split', 'ALLOW', SAME],
  ['review-master', 'plan', 'ALLOW', SAME],
  ['review-master', 'clarify', 'ALLOW', SAME],
  ['review-master', 'propose', 'ALLOW', SAME],
  ['review-master', 'review-proposal', 'ALLOW', SAME],
  ['review-master', 'review-master', 'ALLOW', SAME],
  ['review-master', 'master', "BLOCK Cannot start 'review --target master' while 'master' (run-1) is in flight.", SAME],
  ['review-master', 'approve', 'ALLOW', SAME],
  ['review-master', 'split', "BLOCK Cannot start 'review --target master' while 'split' (run-1) is in flight.", SAME],
  ['master', 'plan', "BLOCK Cannot start 'master' while 'plan' (run-1) is in flight.", SAME],
  ['master', 'clarify', "BLOCK Cannot start 'master' while 'clarify' (run-1) is in flight.", SAME],
  ['master', 'propose', "BLOCK Cannot start 'master' while 'propose' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'propose' (run-1) is still in flight."],
  ['master', 'review-proposal', "BLOCK Cannot start 'master' while 'review-proposal' (run-1) is in flight (pass --force to synthesize without waiting).", "WARN Proceeding with --force while 'review-proposal' (run-1) is still in flight."],
  ['master', 'review-master', "BLOCK Cannot start 'master' while 'review-master' (run-1) is in flight.", SAME],
  ['master', 'master', "BLOCK Cannot start 'master' while 'master' (run-1) is in flight.", SAME],
  ['master', 'approve', "BLOCK Cannot start 'master' while 'approve' (run-1) is in flight.", SAME],
  ['master', 'split', "BLOCK Cannot start 'master' while 'split' (run-1) is in flight.", SAME],
  ['approve', 'plan', 'ALLOW', SAME],
  ['approve', 'clarify', 'ALLOW', SAME],
  ['approve', 'propose', 'WARN Note: parallel proposal run (run-1) is currently in flight.', SAME],
  ['approve', 'review-proposal', 'WARN Warning: proposal review (run-1) is still in flight.', SAME],
  ['approve', 'review-master', "BLOCK Cannot 'approve' while 'review-master' (run-1) is in flight.", SAME],
  ['approve', 'master', "BLOCK Cannot 'approve' while 'master' (run-1) is in flight.", SAME],
  ['approve', 'approve', 'ALLOW', SAME],
  ['approve', 'split', "BLOCK Cannot 'approve' while 'split' (run-1) is in flight.", SAME],
  ['split', 'plan', 'ALLOW', SAME],
  ['split', 'clarify', 'ALLOW', SAME],
  ['split', 'propose', 'ALLOW', SAME],
  ['split', 'review-proposal', 'ALLOW', SAME],
  ['split', 'review-master', "BLOCK Cannot 'split' while 'review-master' (run-1) is in flight.", SAME],
  ['split', 'master', "BLOCK Cannot 'split' while 'master' (run-1) is in flight.", SAME],
  ['split', 'approve', 'ALLOW', SAME],
  ['split', 'split', "BLOCK Cannot 'split' while 'split' (run-1) is in flight.", SAME]
]

/** A = allow, W = allow with warning, B = block, F = block unless --force. Columns follow KINDS. */
const KINDS: CommandKind[] = [
  'plan',
  'clarify',
  'propose',
  'review-proposal',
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
  propose: 'AAAAAWAAAA',
  'review-proposal': 'AAAAAWAAAA',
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
    const warned = evaluateCommandConflict('approve', [run('propose', 'a'), run('review-proposal', 'b')])
    expect(warned).toMatchObject({ decision: 'allow' })
    expect(warned.decision === 'allow' && warned.warnings).toHaveLength(2)

    expect(evaluateCommandConflict('master', [run('propose', 'a'), run('implement', 'b')], true)).toEqual({
      decision: 'block',
      reason: "Cannot start 'master' while 'implement' (b) is in flight."
    })
  })
})

describe('run history', () => {
  it('keeps the pid of a completed and of a stale run', async () => {
    const taskDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sf-history-'))
    const runtimeFile = path.join(taskDir, '.smartflows', 'runtime.json')
    const read = () => RuntimeStateSchema.parse(JSON.parse(fs.readFileSync(runtimeFile, 'utf-8')))
    try {
      const lease = await registerInFlightCommand({ taskDir, command: 'plan' })
      await lease.complete({ status: 'completed' })
      expect(read().history[0]!.pid).toBe(process.pid)

      // A PID above every system's limit never belongs to a live process.
      const dead = { ...run('plan', 'dead'), pid: 2 ** 30 }
      fs.writeFileSync(runtimeFile, JSON.stringify({ ...read(), inFlight: [dead] }))
      expect(await reapStaleInFlightRuns(taskDir)).toEqual(['dead'])
      expect(read().history[1]).toMatchObject({ status: 'interrupted', pid: 2 ** 30 })
    } finally {
      fs.rmSync(taskDir, { recursive: true, force: true })
    }
  })
})
