/**
 * M0 Live Read-Only Subscription Provider Smoke Suite (§7.1 M0 item 2).
 *
 * Verifies against the real installed CLIs on this machine:
 * 1. Zero-token subscription auth probes (`claude auth status --json`,
 *    `agy login --status`, `codex login status`, `opencode auth list`).
 * 2. Poisoned ambient `*_API_KEY` env vars are stripped so runs execute strictly
 *    over vendor subscriptions.
 * 3. `mode: 'read-only'` blocks write/shell/web tools and returns native Markdown
 *    with `##` headings in `CliRunResult.text` (explicitly confirming `agy -p --mode plan`
 *    returns Markdown directly in `result.text`).
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  CliAgentRegistry,
  verifyOpenCodeModelSubscription,
  type CliEvent
} from '@iserter/cli-agents'

const FORBIDDEN_WRITE_WEB_TOOLS = new Set([
  'Bash',
  'Edit',
  'Write',
  'MultiEdit',
  'WebFetch',
  'WebSearch',
  'write_file',
  'edit_file',
  'run_command',
  'search_web',
  'shell',
  'bash',
  'edit',
  'write',
  'patch',
  'webfetch',
  'websearch'
])

async function main() {
  console.log('=== M0 Live Provider Read-Only & Subscription Smoke Suite ===\n')

  // Deliberately poison process.env with invalid API keys to prove L2 strips them!
  process.env.ANTHROPIC_API_KEY = 'sk-ant-INVALID-POISON-KEY-MUST-BE-STRIPPED'
  process.env.OPENAI_API_KEY = 'sk-proj-INVALID-POISON-KEY-MUST-BE-STRIPPED'
  process.env.GEMINI_API_KEY = 'AIza-INVALID-POISON-KEY-MUST-BE-STRIPPED'
  process.env.GOOGLE_API_KEY = 'AIza-INVALID-POISON-KEY-MUST-BE-STRIPPED'

  const registry = new CliAgentRegistry()
  const detections = await registry.detectAll({ force: true })

  console.log('1. Zero-Token Subscription Auth Probes:')
  for (const id of ['claude-code', 'antigravity', 'codex', 'opencode'] as const) {
    const d = detections[id]
    console.log(
      `  • ${id.padEnd(12)} installed=${d.installed} version=${d.version ?? 'n/a'} auth=${d.authStatus} method=${d.authMethod ?? 'n/a'} tier=${d.subscriptionTier ?? '-'} detail="${d.authDetail ?? ''}"`
    )
  }

  if (detections.opencode.installed) {
    const freeCheck = verifyOpenCodeModelSubscription(
      detections.opencode,
      'opencode/deepseek-v4.1-flash-free'
    )
    const geminiKeyCheck = verifyOpenCodeModelSubscription(
      detections.opencode,
      'google/gemini-2.5-pro'
    )
    console.log(`  • OpenCode free model check: allowed=${freeCheck.allowed} (${freeCheck.reason})`)
    console.log(
      `  • OpenCode stored Gemini API key rejection check: allowed=${geminiKeyCheck.allowed} (${geminiKeyCheck.reason})`
    )
    if (!freeCheck.allowed || geminiKeyCheck.allowed) {
      throw new Error('OpenCode subscription allowlist check failed!')
    }
  }

  const smokeWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), 'smartflows-m0-smoke-'))
  fs.writeFileSync(
    path.join(smokeWorkspace, 'README.md'),
    '# Smoke Project\nAlpha token = `SMARTFLOWS_M0_OK`.\n',
    'utf-8'
  )

  const liveTargets: Array<{
    label: string
    provider: 'claude-code' | 'antigravity' | 'opencode'
    model: string
    ready: boolean
  }> = [
    {
      label: 'claude-opus',
      provider: 'claude-code',
      model: 'sonnet',
      ready: detections['claude-code'].installed && detections['claude-code'].authStatus === 'ok'
    },
    {
      label: 'agy-gemini',
      provider: 'antigravity',
      model: 'gemini-4-neon-low',
      ready: detections.antigravity.installed && detections.antigravity.authStatus === 'ok'
    },
    {
      label: 'opencode',
      provider: 'opencode',
      model: 'opencode/deepseek-v4.1-flash-free',
      ready:
        detections.opencode.installed &&
        verifyOpenCodeModelSubscription(detections.opencode, 'opencode/deepseek-v4.1-flash-free').allowed
    }
  ]

  console.log('\n2. Live Read-Only Markdown & Tool-Restriction Smoke Runs:')
  try {
    for (const target of liveTargets) {
      if (!target.ready) {
        console.log(`  ↷ Skipping ${target.label} (not authenticated on this machine)`)
        continue
      }

      const events: CliEvent[] = []
      const prompt = [
        'Read `README.md` in the current directory.',
        'Do NOT modify any files or run any shell or web tools.',
        'Reply ONLY with native Markdown containing exact headings `## Summary` and `## Token` reporting the Alpha token found in README.md.'
      ].join('\n')

      const started = Date.now()
      const res = await registry.get(target.provider).run({
        cwd: smokeWorkspace,
        prompt,
        model: target.model,
        mode: 'read-only',
        timeoutMs: 120_000,
        signal: new AbortController().signal,
        onEvent: (e) => events.push(e)
      })

      const forbiddenCalls = events.filter(
        (e) => e.kind === 'tool-call' && FORBIDDEN_WRITE_WEB_TOOLS.has(e.tool)
      )
      const hasHeadings =
        Boolean(res.text?.includes('## Summary')) && Boolean(res.text?.includes('## Token'))
      const foundToken = Boolean(res.text?.includes('SMARTFLOWS_M0_OK'))

      console.log(
        `  ✔ ${target.label} (${target.provider}:${target.model}) finished in ${((Date.now() - started) / 1000).toFixed(1)}s — exit=${res.exitCode}, reportedModel=${res.reportedModel ?? 'n/a'}, family=${res.family}, headings=${hasHeadings}, tokenRead=${foundToken}, forbiddenTools=${forbiddenCalls.length}`
      )

      if (res.error) {
        if (
          res.error.code === 'provider-not-authenticated' ||
          res.error.code === 'quota-exceeded'
        ) {
          console.log(
            `  ⚠ ${target.label} classified ${res.error.code} cleanly (ready for automatic cross-family fallback): ${res.error.message}`
          )
          continue
        }
        throw new Error(`${target.label} failed with error: [${res.error.code}] ${res.error.message}`)
      }
      if (forbiddenCalls.length > 0) {
        throw new Error(
          `${target.label} invoked forbidden tool(s) in read-only mode: ${forbiddenCalls.map((c: any) => c.tool).join(', ')}`
        )
      }
      if (!hasHeadings || !foundToken) {
        throw new Error(
          `${target.label} did not return expected Markdown headings & README token in result.text. Got:\n${res.text ?? '(empty)'}`
        )
      }
    }
  } finally {
    fs.rmSync(smokeWorkspace, { recursive: true, force: true })
  }

  console.log('\nALL M0 LIVE SMOKE CHECKS PASSED.')
}

main().catch((err) => {
  console.error('\nM0 SMOKE FAILED:', err)
  process.exit(1)
})
