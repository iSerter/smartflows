# T21: End-to-end integration tests: full intake-to-PR flow, safety invariants, UI model

- **Wave:** 6
- **Depends On:** `T17`, `T18`, `T20`, `T01`, `T02`
- **Owned Paths:** `src/server/githubAutomation.e2e.test.ts`
- **Verification Commands:**
  - `pnpm exec vitest run src/server/githubAutomation.e2e.test.ts`
  - `pnpm typecheck && pnpm test && pnpm build`

---

## Goal
The cross-module integration matrix from the master plan's Verification Strategy, items 1–14, run against the real app. Then the full gate: `pnpm typecheck && pnpm test && pnpm build`.

## Harness
- `createSmartFlowsApp` with a temp `homeDir`, an injected registry, `FakeProvider` agents, a `FakeGhTransport` and a fake clock.
- A temp primary repo plus a local bare remote, built with `src/github/testing/gitFixtures.ts`.
- Drive the poller with an exported tick method, or with fake timers.

## Scenarios
1. **ETag idle.** Seed, then idle polls return 304. Request URLs are byte-identical and the state file mtime is unchanged.
2. **Dirty-checkout safety (critical).**
   - Put the primary on `feature-x` with staged, unstaged and untracked changes, and capture `snapshotPrimaryState`.
   - An allowlisted label event leads to a claim comment, a worktree, a task, a planning run via `FakeProvider`, and a first gate.
   - Assert that the primary state is identical (HEAD, branch, porcelain, index SHA, stash list).
   - The bare remote has `refs/heads/smartflows/<slug>`, and `git diff --name-only origin/main..smartflows/<slug>` contains only `tasks/<slug>/**`.
   - Exactly one `POST /pulls` with `draft:true`, made **after** the first gate and not before.
3. **Single-project UI model.**
   - `GET /api/tasks?projectId=<parent>` includes the slug with `origin.issueNumber` and `prUrl`.
   - A task action on that slug routes to the delegate (the artifact appears in the worktree).
   - SSE events carry the parent `projectId`.
   - `projects.json` is byte-identical.
4. **Restart dedupe.** Close the app and recreate it on the same `homeDir`, then replay the same events. Still one task, one claim, one status comment. A record killed at `worktree-ready` resumes.
5. **Allowlist.** An outsider label or comment produces zero GitHub writes, no worktree and no task. An outsider-authored issue labeled by an allowlisted user gives `rejected-author` plus an alert in `/api/alerts`.
6. **Gate sync over HTTP.** Answering clarifications via the API leads to the next gate: PATCH of the same status comment plus a ping on badge change. A same-badge review update pushes with no ping.
7. **Hook failure.** Install a failing `pre-commit` in the shared hooks (`core.hooksPath` within the repo). The result is `push-blocked`, an alert in `/api/alerts`, `syncState` in `origin`, and no push. Remove the hook, then `POST /api/github/tasks/:slug/sync` pushes.
8. **Multi-host.** Two apps with separate homes and one shared fake GitHub. Exactly one task. A host not in `pollerHosts` makes zero poll calls.
9. **Caps.** A burst of 6 triggers on 6 issues with `maxIntakesPerHour:4` gives 4 ingested and 2 queued, each with exactly one note. Advancing the clock lets the rest proceed, with concurrency honoured.
10. **CLI trigger against the live app.** Run `runTriggerCommand` with `serverUrl` pointed at the listening app (use `@hono/node-server` on an ephemeral port):
    - an allowlisted comment ID exits 0
    - an outsider exits 3
    - unattributable exits 3
    - a stopped server exits 2
    - a duplicate exits 0
11. **Disabled means inert.** A default config runs the full existing flow with no manager, no dirs and no transport calls.
12. **Remove worktree.** `DELETE` on a clean worktree removes the dir and index entry while the remote branch and PR remain. A dirty worktree gives 409.
13. **Snapshot pruning.** Boot prunes orphaned `work/<worktreeRepoId>/<runId>` dirs with a dead PID and leaves `~/.smartflows/worktrees/` intact.
14. **SIGTERM.** `close()` mid-tick resolves in under 1 s and the state file parses.

## Global argv assertion
Collect every git and gh argv from the injected exec spies and from `FakeGhTransport.calls`. Assert that none of them contains `--no-verify`, `--force`, `-B`, `--cache` or `auth token`, and that no GitHub request body contains `#token=`, the temp home path or `os.hostname()`.

## Final gate
Run `pnpm typecheck && pnpm test && pnpm build`, and fix any fallout in this task's own file. Report any failures in other modules back to the owning task.
