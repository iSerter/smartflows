# T05: Keyed query cache, central resync, view identity and visible load states

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `package.json`, `pnpm-lock.yaml`, `web/src/App.tsx`, `web/src/main.tsx`, `web/src/api.ts`, `web/src/app/**`, `web/src/state/**`, `web/src/lib/router.ts`, `web/src/lib/router.test.ts`, `web/src/model/editorSession.ts`, `web/src/model/editorSession.test.ts`, `web/src/features/home/HomeView.tsx`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/workbench/inspector/InfoTab.tsx`, `web/src/features/workbench/inspector/NotesTab.tsx`, `web/e2e/isolation.e2e.ts`, `web/e2e/failures.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm test:browser web/e2e/smoke.e2e.ts web/e2e/isolation.e2e.ts web/e2e/failures.e2e.ts`

---

## Goal

Replace the single-slot stores with a cache keyed by repository and task, and with one place that decides what to refetch.

Master Plan sections: "Keyed Query Cache", "Central Invalidation and Resync", "View Identity and Guarded Navigation", "Loading, Empty and Failed States", "Bounded Run Lists" (client part). Decision D03.

## State

- Add `@tanstack/react-query` v5 as a dev dependency.
- `web/src/state/queries.ts` defines **all** keys and fetchers in the plan, including doctor, GitHub, implementation, diff and preview. T06 and T07 use them without editing this file. Hooks for them sit beside it.
- Apply the four settings in the plan. Fetchers reject a response with another `projectId`, where the response has one.
- `useProjectData` and `useTaskDetail` stay as wrappers. Tasks, config and alerts load and fail separately.
- `web/src/state/sync.ts` implements the event table, the one follow-up request per key, resync, its limit of once per second, and hidden tabs. It also exports a refetch for the user's own actions, which always runs and resolves when the data has arrived.
- `api.ts`: errors carry `status` and `code`, and the task types carry `activity`. On `PROJECT_NOT_FOUND`, reload the project list.
- Move the stream wiring out of `AppShell` into `web/src/state/useLiveSync.ts`, including the resume after sign-in. T09 then does not need to edit `AppShell`.

## Live events

Keep the current one-stream-per-tab transport, which T09 replaces. Change this:

- Bind the three new event types. They must not change the runs map.
- Resync on every `connected` event, including the first. Move refetch decisions to `sync.ts`.
- A finished run never becomes `running` again. A late response only fills in missing details.
- After a full refresh, mark a missing running run as failed with "Interrupted", only if it was known before the request began.
- Keep all running runs and the latest 200 finished ones.

## Views

- Add the two `key` props in the plan, and remove the reset effect in `TaskWorkspace` that they replace.
- The editor writes a pending draft on unmount and on `pagehide`, only for unsaved changes. A saved draft must not return. Mind the order of cleanup and of the 300 ms timer.
- Add `patchRoute(expected, patch)` to `router.ts`. Use it wherever code navigates after an `await`: `AppShell`, `TaskWorkspace`, `InfoTab` and the callback of `NewTaskSheet`.
- `HomeView`, `Sidebar` and `TaskWorkspace` show loading, empty and failed as separate states, and the banner when a refresh fails with data on screen. Check the data before the query status.
- Failed alerts and a failed project list show the messages in the plan, with **Retry**.
- Only `TASK_NOT_FOUND` returns to Home. With unsaved edits, the page stays and says that the task is gone.
- The editor treats an error as an edit conflict only for the code `CAS_CONFLICT`.
- The top bar reads the state of active queries. Slow Doctor and preview requests do not count.

## Not in this subtask

The action guard, sheets and previews are T06. Settings, GitHub, findings and subtask diff are T07.

## Tests

- The query, `sync.ts`, runs and `patchRoute` items of "Client Unit Tests". Move the `TaskDetailController` race test to the query cache.
- Change `it.fails` to `it` in `isolation.e2e.ts` and `failures.e2e.ts`. Tests in `start-and-duplicates.e2e.ts` may begin to pass early. T06 updates that file, so leave it alone.

## Acceptance criteria

- Data of one task or repository never appears under the URL of another.
- Steady events cannot starve a slow request, and the last event is always followed by a refetch.
- `guards.test.ts` passes unchanged, and query data is never persisted.
