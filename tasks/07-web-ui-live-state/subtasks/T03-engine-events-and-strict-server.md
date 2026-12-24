# T03: Engine lease events, typed errors, strict project lookup and bounded runs

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/workflows.ts`, `src/engine/locks.ts`, `src/engine/engine.test.ts`, `src/engine/engineEvents.test.ts`, `src/engine/worktreeFacade.test.ts`, `src/engine/locks.matrix.test.ts`, `src/server/**`, `src/github/manager.ts`, `src/github/manager.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/engineEvents.test.ts src/engine/engine.test.ts src/engine/worktreeFacade.test.ts src/engine/locks.matrix.test.ts`
  - `pnpm exec vitest run src/server src/github`

---

## Goal

Make the engine announce every change, and make the server answer with truthful errors for the right repository. The operation tracker and the start handshake follow in T04.

Master Plan sections: "Engine Lease and Note Events", "Typed Errors and Status Codes", "Strict Project Lookup on Every Route", "Bounded Run Lists" (server part).

## Engine

- Extend `SmartFlowsLiveEvent` in `workflows.ts` with the three event types from T01, without `projectId` where `broadcast()` adds it.
- Add a private `startCommand()` that wraps **every** `registerInFlightCommand` call in `workflows.ts`, including the one used for `implement` and `check` near line 3289. It sends `task-activity` after the lease is registered and after each completion, whatever the outcome. A second `complete` call sends nothing.
- `addHumanNote` and `stopImplementation` send `task-activity`. Send after the write, not before.
- Worktree delegates must reach the same `onEvent`. Existing `task-updated` events stay where they are.
- Beside `CasConflictError`, add `TaskNotFoundError` (`TASK_NOT_FOUND`) and `CommandConflictError` (`COMMAND_CONFLICT`). `registerInFlightCommand` throws the second one with the same message as today.
- `getTaskStatus` throws `TaskNotFoundError` only when neither the manifest nor the brief exists. A folder with only a brief is still adopted.
- Task writes check that the task exists before they take a lock, because the lock creates the directory.

## Server

- `getEngineForProject` throws `ProjectNotFoundError` for an explicit unknown ID. Without an ID it uses the default repository, and `repoRoot` still registers its repository. This covers all routes in `app.ts`, `githubRoutes.ts` and `implementationRoutes.ts`, including routes that call it outside a `try`.
- Move `findProject` and `requireTaskDir` into shared server code. `refuseEarly` stays.
- One shared function maps errors to the table in "Typed Errors and Status Codes". Zod errors and other parse failures of files on disk are 500, not 400. Invalid request bodies stay 400. `ConfigValidationError` keeps its `issues`, and `ImplementRefusedError` keeps 409.
- A master plan save answers 409 only for a CAS conflict.
- `DELETE /api/github/tasks/:slug` and a successful `PUT /api/config` send `project-updated`. Adding or removing a repository sends `projects-updated`.
- `liveRuns` keeps all running runs and the latest 200 finished ones. The limit of 100 in `/api/runs` applies to finished runs only.

## Edge cases

- GitHub sync must ignore all three new types. `GithubPollerManager.onBroadcast` already filters by type, so add a test and change code only if needed.
- The server start loop skips a project with a broken config. Strict lookup must not change that.
- The CLI uses these routes too. Check `src/cli/serverClient.ts` for code that depends on the old status codes, and report a needed change outside the owned files.

## Tests

The "Routes", "Events" and "Runs" items of "Engine and Server Tests", with one case per read and write route for an unknown project. Add a test that `COMMAND_CONFLICT_MATRIX` verdicts are unchanged.

## Acceptance criteria

- No write can reach another repository through an unknown ID.
- A damaged `manifest.json` gives 500 and a missing task 404 with `TASK_NOT_FOUND`.
- A write to an unknown task leaves no directory behind.
