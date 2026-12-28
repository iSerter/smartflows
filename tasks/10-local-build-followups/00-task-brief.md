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
10. **`wait` right after `--detach` can return too early.** `smartflows master --detach` followed at once by `wait --until-pause` reported the badge from before the run, with exit code `42`, because the detached process had not registered itself yet. `--detach` should return only once the run is registered.
11. **No check for the integrated result only.** `implementation.checks` run for every subtask and every wave. A slow command, such as `pnpm test:browser`, can only be attached to a final subtask. Consider a separate list for the last wave.
12. **Files under `.agents/` cannot be built locally.** Changes there are undone before every repair, and reviewers see the base version. This repository ships `.agents/skills/smartflows/SKILL.md`, so it has to be updated by hand. Say so in the split prompt, or allow a path that a subtask owns and a human accepted.
13. **Non-blocking review notes do not reach the split.** Useful notes of a master plan review are lost unless a human requests a revision.
14. **An outdated `serve` breaks commands.** The CLI passes commands to a running `smartflows serve`, even when that process started before the CLI was rebuilt. `approve` then failed with "Invalid enum value … received 'local'", which does not hint at the cause. Compare the build of both, and suggest a restart or `--direct`.
15. **`implement` shows the run counts only after the local consent.** Without a terminal, the human has to consent before seeing them. Print both together.

## Out of scope

- New sandbox backends.
- Named workflows (task 08).
