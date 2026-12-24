# T08: File watcher for changes on disk and from direct CLI runs

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T04`, `T05`
- **Owned Paths:** `src/server/projectWatcher.ts`, `src/server/projectWatcher.test.ts`, `src/server/app.ts`, `src/server/server.test.ts`, `web/e2e/external-changes.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/server`
  - `pnpm test:browser web/e2e/external-changes.e2e.ts`

---

## Goal

Changes from an IDE, a `--direct` run or another process appear in the open page without polling.

Master Plan sections: "File Watcher for Disk and CLI Changes", "Shallow Watcher Fallback on Linux", "Security & Policy Guardrails" (watcher item). Decision D06.

## Watcher

- `src/server/projectWatcher.ts` implements what is watched, the allowlist, the grouping and the lifetime exactly as in the plan. Make `fs.watch`, the clock and the time limits injectable.
- Use an **allowlist**. A status read creates and deletes `task.lock`, and agents write logs all the time, so a missed exclusion causes a loop.
- Find worktree tasks with `validateIndex` and `getWorktreeIndexPath` from `src/engine/taskWorktrees.ts`. Attach and detach them when the index changes.
- Map a path to its task slug. A change of the task list itself, such as a new or removed task directory, sends `project-updated`.
- Resolve paths before watching, and do not follow links that leave the repository or worktree.
- Handle the `error` event of every watcher, so a failure cannot crash the server. Switch to shallow mode on the listed errors. If that fails too, log one warning per repository.

## Server integration

- Watching starts after the UI has read a repository and while at least one SSE client is connected. It stops 60 seconds after the last client leaves, when the repository is removed, and on shutdown. Timers must not keep the process alive.
- Watcher events go to `sseSubscribers` **only**, never to `broadcastListeners`. Split the delivery in `broadcast()` so that this is explicit.
- A config change clears the alerts cache with `invalidateAlertsCache`.
- Add a server option that turns the watcher off, for tests of the focus resync.

## Tests

- The "Watcher" item of "Engine and Server Tests", with real files in a temporary directory, plus fakes for the errors and the time limits.
- A saved task file that causes an SSE event but no GitHub sync.
- Change `it.fails` to `it` in `external-changes.e2e.ts` and complete each `it.todo`: a brief edited on disk, a note through the API, a `--direct` run, the focus resync with the watcher off, and the draft conflict.
- Run the watcher tests on macOS and Linux. If one platform is not available, say so in the report.

## Acceptance criteria

- A status `GET` and an agent log append cause no event.
- Each change in the browser tests appears within 3 seconds.
- No watcher remains open after shutdown.
