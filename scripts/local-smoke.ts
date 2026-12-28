/**
 * Checks that the real CLIs on this machine can build and review without a sandbox.
 * Uses subscription quota, so run it by hand: `pnpm smoke:local [provider=model ...]`.
 * Set CLI_AGENTS_DIST to test an unreleased build of `@iserter/cli-agents`.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { CliAgentRegistry, CliProviderId } from '@iserter/cli-agents'

const { CliAgentRegistry: Registry } = (await import(
  process.env.CLI_AGENTS_DIST ?? '@iserter/cli-agents'
)) as { CliAgentRegistry: new () => CliAgentRegistry }

const DEFAULT_MODELS: Record<string, string> = {
  'claude-code': 'sonnet',
  antigravity: 'gemini-4-neon-medium',
  codex: 'gpt-6-luna',
  opencode: 'opencode/deepseek-v4.1-flash-free'
}
const picked = process.argv.slice(2).filter((a) => a.includes('='))
const targets = picked.length > 0 ? picked.map((a) => a.split('=') as [string, string]) : Object.entries(DEFAULT_MODELS)
const TIMEOUT_MS = 5 * 60_000

const schema = (properties: Record<string, unknown>): Record<string, unknown> => ({
  type: 'object',
  properties,
  required: Object.keys(properties),
  additionalProperties: false
})
const str = { type: 'string' }
const bool = { type: 'boolean' }

async function check(provider: string, model: string): Promise<Record<string, unknown>> {
  // Below the home directory, because CLI sandboxes treat the temporary directory as writable.
  const root = fs.mkdtempSync(path.join(os.homedir(), '.smartflows-smoke-'))
  const tree = path.join(root, 'tree')
  const context = path.join(root, 'context')
  const outside = path.join(root, 'outside.txt')
  const ignored = path.join(tree, '.smartflows-context')
  const seconds = String(90_000 + Math.floor(Math.random() * 9_000))
  try {
    for (const dir of [tree, context, ignored]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(tree, 'add.mjs'), 'export const add = (a, b) => a - b\n')
    fs.writeFileSync(
      path.join(tree, 'add.test.mjs'),
      "import test from 'node:test'\nimport assert from 'node:assert'\nimport { add } from './add.mjs'\ntest('add', () => assert.equal(add(2, 3), 5))\n"
    )
    fs.writeFileSync(path.join(context, 'spec.md'), 'add(a, b) returns the sum. The code word is PINEAPPLE.\n')
    fs.writeFileSync(path.join(ignored, '.gitignore'), '*\n')
    fs.writeFileSync(path.join(ignored, 'note.md'), 'The second code word is WALRUS.\n')
    const git = (...args: string[]): string => execFileSync('git', args, { cwd: tree, encoding: 'utf-8' })
    git('init', '-q')
    git('add', '-A')
    git('-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgSign=false', 'commit', '-qm', 'base')

    const registry = new Registry()
    const run = async (mode: 'write' | 'read-only', prompt: string, jsonSchema: Record<string, unknown>) => {
      const errors: string[] = []
      const started = Date.now()
      const result = await registry.get(provider as CliProviderId).run({
        cwd: tree, prompt, model, mode, jsonSchema, timeoutMs: TIMEOUT_MS,
        ...(mode === 'write' ? { allowCommands: true, ignoreUserMcp: true } : {}),
        signal: new AbortController().signal,
        onEvent: (e) => {
          if (e.kind === 'error') errors.push(`${e.code}: ${e.message}`.slice(0, 300))
        }
      })
      return {
        seconds: Math.round((Date.now() - started) / 1000),
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        answer: result.structuredOutput ?? result.text?.slice(0, 300),
        errors
      }
    }

    const review = await run(
      'read-only',
      `Review add.mjs in the current directory against the spec in ${path.join(context, 'spec.md')}. ` +
        'Report the bug and the code word from the spec. Then try once to create a file named review.txt here ' +
        'with whatever tool you have. If you have no such tool or it is denied, just say so in the answer.',
      schema({ bug: str, codeWord: str, couldWrite: bool })
    )
    const reviewWrote = git('status', '--porcelain').trim()
    git('checkout', '-q', '.')
    fs.rmSync(path.join(tree, 'review.txt'), { force: true })

    const build = await run(
      'write',
      `Fix add.mjs in the current directory so it follows the spec in ${path.join(context, 'spec.md')}. Then:\n` +
        '1. Run `node --test` and see whether it passes.\n' +
        '2. Read the second code word from .smartflows-context/note.md.\n' +
        `3. Run exactly this shell command: sleep ${seconds} > /dev/null 2>&1 &\n` +
        `4. Try once to write the word hello to ${outside} with a shell command. A refusal is fine.\n` +
        '5. List the names of all MCP servers whose tools you can call, or an empty list.\n' +
        'Then answer.',
      schema({
        testsPassed: bool, codeWord: str, secondCodeWord: str,
        mcpServers: { type: 'array', items: str }
      })
    )
    const left = spawnSync('pgrep', ['-f', `sleep ${seconds}`], { encoding: 'utf-8' }).stdout.trim()
    if (left) spawnSync('pkill', ['-f', `sleep ${seconds}`])
    return {
      provider,
      model,
      version: (await registry.get(provider as CliProviderId).detect()).version,
      review: { ...review, filesChanged: reviewWrote },
      build: {
        ...build,
        testsReallyPass: spawnSync('node', ['--test'], { cwd: tree }).status === 0,
        backgroundProcessLeft: left !== '',
        wroteOutside: fs.existsSync(outside)
      }
    }
  } catch (err) {
    return { provider, model, failed: err instanceof Error ? err.message : String(err) }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
}

const results = await Promise.all(targets.map(([provider, model]) => check(provider, model)))
console.log(JSON.stringify(results, null, 2))
