# Local builds: smaller follow-ups

Found while building task 09 (local implementation). None of them blocks local builds. Tested with Claude Code 2.1.358, Codex 0.180.0, Antigravity 1.6.4 and OpenCode 2.6.7 on macOS.

## Issues

1. **Antigravity ignores `--mode plan`** when `--disable-slash-commands` is also set. Read-only runs then depend only on the `--settings` allowlist. In our tests no reviewer changed files. Decide whether to drop a flag or to rely on the allowlist, in `@iserter/cli-agents`.
2. **Detached background processes survive.** A process that a builder starts in its own process group outlives the run with Antigravity and OpenCode. The prompt asks builders not to do this. Options: find them by an environment marker, or by their working directory.
3. **Codex still offers its built-in `codex_apps`** although the user's MCP servers are left out. Find a flag that turns it off for builders.
4. **Claude Code has its own command sandbox.** Check whether it can limit writes to the build folder without breaking package managers.
5. **Project settings can loosen CLI permissions.** Before a repair we undo `.claude/`, `.codex/`, `.opencode/`, `.gemini/`, `.agents/`, `.mcp.json` and `opencode.json`. Check for other files that the CLIs read.
6. **pnpm's global store is shared** with the user's other projects. Document it, or set a separate store for setup.
7. **`local` is untested on Linux.** Run `pnpm smoke:local` there, and add the results to `docs/dev-guide/sandboxing.md`.
8. **Doctor and unusual reviewer lists.** With explicit reviewers, no fallbacks and a builder that is also a reviewer, the message says "unavailable (excluded)". It should say that an agent cannot review its own work.
9. **One flaky test.** `scheduler.test.ts` › "runs three waves to the end" expected T02 before T03, but both build in parallel. It failed once on a busy machine.

## Out of scope

- New sandbox backends.
- Named workflows (task 08).
