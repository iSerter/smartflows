# T32: CLI implement, check and sandbox commands with SKILL.md

- **Wave:** 7
- **Depends On:** `T01`, `T02`, `T03`, `T17`, `T26`, `T30`
- **Owned Paths:** `src/cli/bin.ts`, `src/cli/implementCommands.ts`, `src/cli/implementCommands.test.ts`, `src/cli/sandboxCommands.ts`, `src/cli/sandboxCommands.test.ts`, `.agents/skills/smartflows/SKILL.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/cli`
  - `pnpm exec tsx src/cli/bin.ts implement --help`

---

## Goal
Make the factory usable from a terminal and safely usable by host agents.

## Commands
Register from separate modules so `bin.ts` changes stay small.
- `implement <slug> [--wave <N>] [--task <TXX>] [--builder <agent>] [--sandbox <driver>] [--resume] [--fresh] [--note <text>] [--detach] [--yes]`
- `check <slug> [--task <TXX>] [--wave <N>]`
- `sandbox build [--backend docker|tart]` prepares the image. `sandbox prune` removes stale resources and unused caches, never anything with a live owner.

## Behaviour
- `--resume` continues all remaining work and combines with `--task` or `--wave`. `--fresh` requires `--task`. Validate wave numbers and task IDs before starting.
- Show minimum and worst-case runs, dirty-path overlap and sandbox warnings, then confirm through `confirmBatchIfRequired`.
- Delegate to `serve` like existing commands, with the same action names and body fields as T31: `wave`, `taskId`, `builder`, `sandbox`, `resume`, `fresh`, `note`. `--direct` and `--detach` keep working.
- First interrupt requests a clean stop; a second aborts sessions.
- Print the typed pause reason, evidence path and one suggested next command. Exit 42 for a pause or invalidated plan, 0 for `READY_TO_MERGE` or a passing check, and 1 for errors. A failed check must not exit 0.
- `wait` returns 0 for `READY_TO_MERGE` and 42 for paused or invalidated tasks.
- `run` sets `allowImplement` and confirms the implementation batch before building.
- On `READY_TO_MERGE`, print the branch, SHA and safely quoted merge commands. Never run the merge.
- `doctor` prints sandbox readiness. `status` shows wave progress and pause reason. Mark `implement` as experimental in help.

## `SKILL.md`
Document the commands and exit codes. Tell host agents to ask the human before starting `implement`, never to approve a plan or acknowledge protected paths on their own, and never to use `unsafe-local` unasked.

## Tests
Parsing and invalid combinations, delegated payloads, exit codes for each final badge, confirmation in non-interactive mode, quoting, interrupt handling and live-owner protection in prune.
