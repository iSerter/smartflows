import { describe, expect, it } from 'vitest'
import { findAgentSettingsPaths } from './agentSettingsPaths'

describe('findAgentSettingsPaths', () => {
  it.each([
    '.agents/**',
    '.agents/',
    '.agents/skills/x/SKILL.md',
    './.agents/skills/x/SKILL.md',
    '.claude/settings.json',
    '.claude/*.json',
    'packages/a/.codex/config.toml',
    '**/.gemini/**',
    '.opencode/**',
    '{.claude,src}/**',
    '.mcp.json',
    'opencode.json',
    'opencode.jsonc',
    '**/opencode.json'
  ])('finds %s', (pattern) => {
    expect(findAgentSettingsPaths([pattern])).toEqual([pattern])
  })

  it.each(['src/**', '**', '**/*.md', 'agents/**', 'docs/.agents.md', 'package.json', 'AGENTS.md'])(
    'ignores %s',
    (pattern) => {
      expect(findAgentSettingsPaths([pattern])).toEqual([])
    }
  )

  it('returns only the matching patterns, in their order', () => {
    expect(findAgentSettingsPaths(['src/**', '.mcp.json', 'README.md', '.agents/**'])).toEqual([
      '.mcp.json',
      '.agents/**'
    ])
  })
})
