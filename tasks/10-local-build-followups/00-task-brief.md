# Local builds: smaller follow-ups

Found while building task 09 (local implementation) and while planning task 08 with local builds. None of them blocks local builds. Tested with Claude Code 2.1.358, Codex 0.180.0, Antigravity 1.6.4 and OpenCode 2.6.7 on macOS.

## Issues

1. **Antigravity ignores `--mode plan`** when `--disable-slash-commands` is also set. Read-only runs then depend only on the `--settings` allowlist. In our tests no reviewer changed files. Decide whether to drop a flag or to rely on the allowlist, in `@iserter/cli-agents`.
2. **Detached background processes survive.** A process that a builder starts in its own process group outlives the run with Antigravity and OpenCode. The prompt asks builders not to do this. Options: find them by an environment marker, or by their working directory.
3. **Codex still offers its built-in `codex_apps`** although the user's MCP servers are left out. Find a flag that turns it off for builders.
4. **Claude Code has its own command sandbox.** Check whether it can limit writes to the build folder without breaking package managers.
5. **Project settings can loosen CLI permissions.** Before a repair we undo `.claude/`, `.codex/`, `.opencode/`, `.gemini/`, `.agents/`, `.mcp.json` and `opencode.json`. Check for other files that the CLIs read.
6. **pnpm's global store is shared** with the user's other projects. Document it, or set a separate store for setup.
7. **`local` is untested on Linux.** Run `pnpm smoke:local` there, and add the results to `docs/dev-guide/sandboxing.md`.
8. **Doctor and unusual reviewer lists.** With explicit reviewers, no fallbacks and a builder that is also a reviewer, the message says "unavailable (excluded)". It should say that an agent cannot review its own work.
9. **One flaky test.** `scheduler.test.ts` › "runs three waves to the end" expected T02 before T03, but both build in parallel. In the build of task 08 it failed six checks, caused five needless repair rounds and paused the build, although the code was fine every time. Fixed on the branch of task 08. `service.test.ts` has the same assertion on the build order (`t.builds()`), and failed once too.
10. **`wait` right after `--detach` can return too early.** `smartflows master --detach` followed at once by `wait --until-pause` reported the badge from before the run, with exit code `42`, because the detached process had not registered itself yet. `--detach` should return only once the run is registered.
11. **No check for the integrated result only.** `implementation.checks` run for every subtask and every wave. A slow command, such as `pnpm test:browser`, can only be attached to a final subtask. Consider a separate list for the last wave.
12. **Files under `.agents/` cannot be built locally.** Changes there are undone before every repair, and reviewers see the base version. This repository ships `.agents/skills/smartflows/SKILL.md`, so it has to be updated by hand. Say so in the split prompt, or allow a path that a subtask owns and a human accepted.
13. **Non-blocking review notes do not reach the split.** Useful notes of a master plan review are lost unless a human requests a revision.
14. **An outdated `serve` breaks commands.** The CLI passes commands to a running `smartflows serve`, even when that process started before the CLI was rebuilt. `approve` then failed with "Invalid enum value … received 'local'", which does not hint at the cause. Compare the build of both, and suggest a restart or `--direct`.
15. **`implement` shows the run counts only after the local consent.** Without a terminal, the human has to consent before seeing them. Print both together.
16. **"As configured" hides the builder.** The start dialog should name the agent and its effort, and mention overrides for single waves or subtasks.
17. **Effort belongs to the agent, not to the stage.** Using one model at two effort levels needs two entries in `agents`. Consider `{ "agent": "claude-opus", "effort": "medium" }` per stage. Antigravity model names contain the effort, so both have to stay consistent.
18. **Proposal reviews have no agent setting.** `planning.crossReview` only has a number and a pairing rule. Every other stage can name its agents.
19. **The agents of a stage are hard to find.** Those inherited from a preset do not appear in `smartflows.json`. Show one overview of all stages, with the agent and where it comes from, in Settings and in `doctor`.
20. **`builder.perWave` and `builder.perSubtask` are project settings, but their keys belong to one task.** `"T02"` applies to T02 of every task. Store this choice with the task.
21. **Suggest a builder strength per subtask.** The split knows which subtasks are risky. It could propose a stronger builder for them, which the human can change before the build.
22. **The docs forbid same-family reviews, but the code allows them.** `implementation-factory.md` says that an agent never reviews its own family's code. A reviewer named in the config may, and this is intended: a different family is only the default. Correct the docs. An agent must still never review its own work.
23. **No estimate of the duration.** The start dialog shows the number of runs only. The baseline shows how long the checks take, so a rough total is possible.

### Build time

Measured in the build of task 08. Its first two waves had one subtask each and took 81 minutes: 65% building, 21% checks, 14% reviews. No repair was needed.

24. **Do not check the same code twice.** The wave check runs again even when the wave has one subtask and its code has just passed the same commands. That cost 8 minutes in two waves. Reuse the result when the code tree, the commands, the gate settings and the environment are identical.
25. **Let builders run only the relevant tests.** The builder prompt lists the full checks and says to run what is possible. T01 was written after about 7 minutes, and its builder then spent about 13 more, mostly on the full test suite, which the engine runs again anyway. Ask for the typecheck and the tests of the changed files, and leave the full suite to the engine. Watch whether this leads to more repair rounds.
26. **Skip the integration review of small waves.** In a wave with one subtask, it reviews the code that the code review has just approved. In task 08 it found nothing new in the first two waves, but those of waves 4 to 6 led to three smaller findings, so this is a trade-off. Consider a value for `integration.reviewWaves` that covers only waves with several subtasks, and the last one.
27. **Plan for parallel work.** Five of the seven waves of task 08 have one subtask. Ask the split to keep the longest chain of dependencies short, not only to limit the number of subtasks, and show the chain before the build.

### Findings and progress

28. **Smaller findings are lost.** Only `BLOCKER` and `MAJOR` findings go back to the builder. `MODERATE` and `MINOR` ones are recorded, the code lands, and nobody is told. One of them in task 08 was a real regression. Pass them to a later subtask that owns the file or to a final clean-up step, and list the open ones with `READY_TO_MERGE`.
29. **`status` shows a subtask as "ready" while it is being built.** Show "building", "checking" or "in review", with the agent and the elapsed time.
30. **The run record does not contain the chosen builder.** `runs/run-01.json` has an empty `selection` although another builder was picked in the start dialog. Record the override, and show the active builder in the UI.

### Looking at the work

Builds use a separate copy per step and a branch that is not checked out anywhere. Keep this: a copy without the real `.git` protects the user's branches from model-written commands.

31. **Offer an easy way to open the result.** For example `smartflows open <slug>`, which creates a git worktree of the build branch, so that the human can run it before merging.
32. **Keep the copy of a paused subtask**, or offer to restore it, so that the failing state can be inspected.
33. **Say in the UI where the work happens:** the branch, the location of the copies, and that the checkout does not change.

### Interruptions and flaky checks

34. **Keep the machine awake during a local build.** The Mac went to sleep twice during task 08, although it was plugged in, and the build stood still for 31 minutes. Hold a sleep assertion while a run is active (`caffeinate -i -s -w <pid>` on macOS, `systemd-inhibit` on Linux).
35. **Say when a builder is silent.** A sleeping or hanging builder looks the same as a working one. Show the time since its last output, and a warning after several minutes.
36. **Run a failed test again before starting a repair.** If the failing test is in a file that the subtask did not touch, repeat the check once. If it passes, record it as flaky and tell the human, instead of asking a builder to repair correct code.
37. **The early stop for repeated failures did not work.** Three wave checks in a row failed with the same assertion, but each had a different `failureFingerprint`, so all repair rounds were used. Find out which changing part of the output gets into the fingerprint.
38. **A repair without changes still creates a commit.** "fix: integration of wave 3" and "wave 4" are empty. Record the result without a commit.

## Out of scope

- New sandbox backends.
- Named workflows (task 08).
