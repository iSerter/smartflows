# T05: Modules to open results and keep the machine awake, and the author message

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/implementation/openResult.ts`, `src/engine/implementation/openResult.test.ts`, `src/engine/implementation/keepAwake.ts`, `src/engine/implementation/keepAwake.test.ts`, `src/engine/implementation/gitPlumbing.ts`, `src/engine/implementation/gitPlumbing.test.ts`, `src/engine/implementation/buildTrees.ts`, `src/engine/implementation/buildTrees.test.ts`, `src/engine/pairing.ts`, `src/engine/pairing.implementation.test.ts`
- **Verification Commands:**
  - `pnpm test src/engine/implementation/openResult.test.ts src/engine/implementation/keepAwake.test.ts src/engine/implementation/gitPlumbing.test.ts src/engine/implementation/buildTrees.test.ts src/engine/pairing.implementation.test.ts`

---

# T05: Open results, keep awake, reviewer message

This is the second half of work package **D**. Read `Opening the result`, `Keeping the machine awake`, `Reviewer message and documentation` (item 8) and `Untrusted content and host execution`. It is separate from T04 because opening model-written code is a security boundary, and because both can run in parallel.

These are engine modules only. The `open` command is registered in T07, and T06 wraps the schedule with the sleep guard. Do not edit `src/cli/`, `workflows.ts`, `service.ts` or `scheduler.ts`.

## `openResult.ts`
Export functions for opening and removing that take plain parameters (repository root, slug, task folder, home folder, branch and tip or the build record, optional target path). The CLI must be able to call them with public engine methods only.
- **Finished branch:** detached-HEAD worktree under `<home>/open/<repoId>/<slug>`. A clean worktree moves to a new tip; one with changes is refused.
- **Paused subtask:** a standalone copy with its own small repository whose first commit is the build's base tree, and the build's tree as uncommitted edits. No remote, alternates or link to the real repository. It is restored from the checkpoint ref, and refused if that ref is gone or holds another tree.
- Create, move and remove worktrees only through `HardenedGit` (empty `core.hooksPath`, filters disabled). Add the missing methods to `gitPlumbing.ts`. A plain `git worktree add` could run a model-written `post-checkout` hook.
- An index file under `<home>/open/<repoId>/` records the folders that `open` created, also for `--path`. The target must be new or listed there. Nothing is written into the opened folder.
- Removal is never forced: a folder with changes, or one that is not in the index, is refused.
- Run no project code. Return what the CLI prints: path, kind, setup command and failed checks.

## `keepAwake.ts`
A function that wraps an async run and always releases at the end, with an injectable launcher and platform for tests. Use the exact commands of the plan, with argument lists and without a shell. On macOS also end `caffeinate` when the run ends, because a server process outlives it. On Linux hold the `stdin` pipe of `cat`. A missing program, an early exit or another platform causes at most one warning through a callback and never blocks or fails the run.

## `pairing.ts`
- When the requested agent is excluded because it is an author, the error says "`X` wrote this work, and an agent cannot review its own work". An agent that is excluded because it failed earlier keeps a different message.
- `avoidAgentIds` mixes both reasons today. Add an optional list of author IDs to `selectPassReviewers` and `resolveCallableAgentId`, and treat the known `authorAgentId` as an author. Callers without the new parameter keep working. T06 passes all authors.
- One assertion in `pairing.implementation.test.ts` expects the old "unavailable (excluded)" text for this very case. Update it, and add a test for the other reason. Selection results must not change.

## Acceptance criteria
- The rows **Open** and **Keep awake** of `Automated tests` are covered, including the planted `post-checkout` hook, a clean `git status` in the opened folder, and that the integration branch can still be updated while its worktree is open.
- Tests use a temporary `SMARTFLOWS_HOME` and never start the real `caffeinate` or `systemd-inhibit`.
