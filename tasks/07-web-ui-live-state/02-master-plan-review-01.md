# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `79ff9d5c11de`

## Summary

Approved Master Plan `02-master-plan.md` for `07-web-ui-live-state`. The plan is concrete and complete across server/engine contracts, typed error boundaries, concurrency guards, keyed TanStack Query caching, SharedWorker SSE multiplexing, allowlist file watching with Linux shallow fallback, and browser/unit verification. All sampled adopted findings in `data/02-findings-ledger.json` (10/10 spot-checked, 20/20 verified) appear in substance under their cited headings, and zero BLOCKER or MAJOR issues remain.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Concrete data contracts and file paths for deterministic subtask decomposition | PASS | All new and modified files are explicitly named (`src/server/operations.ts`, `src/server/projectWatcher.ts`, `web/src/state/queries.ts`, `web/src/state/sync.ts`, `web/src/state/sseConnection.ts`, `web/src/state/eventsWorker.ts`, `web/src/state/actions.ts`, `vitest.browser.config.ts`, `web/e2e/harness.ts`), with explicit query keys, wire event types, operation tracker interface, activity token inputs, and typed error codes. |
| Error handling and state separation without hand-waving | PASS | 404 (`PROJECT_NOT_FOUND`, `TASK_NOT_FOUND`), 409 (`STALE_ACTIVITY`, `ALREADY_RUNNING`, `COMMAND_CONFLICT`, `CAS_CONFLICT`, `ImplementRefusedError`), 400, and 500 responses are cleanly separated; UI loading, empty, error, and refresh-failed-with-stale-data banner states are specified; watcher and SharedWorker fallbacks are fully defined. |
| Concurrency, race safety, and multi-tab behavior | PASS | Synchronous token check + operation registration without an intervening `await`, synchronous client action guard map, one-in-flight plus one-follow-up refetch in `sync.ts` (`cancelRefetch: false`), monotonic run status with bounded lists, `patchRoute(expected, patch)`, and SharedWorker single-stream with heartbeat/expiry and single-probe reconnect are all concretely specified. |
| Verification strategy and testability | PASS | Covers failing-first Playwright-via-Vitest browser tests for every confirmed bug (3.1-3.8) plus drafts/CAS and CSP, isolated temp repo/homeDir harness with `FakeProvider` gating, server/engine unit tests, Node-only client unit tests (`QueryClient`/`QueryObserver`), and manual cross-browser/Tailscale checks. |
| Findings ledger adoption spot-check | PASS | Sampled 10 adopted entries across P01-R01 and P02-R01 (and inspected all 20); every sampled entry is substantively present under its cited `targetHeading` in `02-master-plan.md`. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `P02-R01-A01` | `### Start Handshake for Queued Actions` | YES | Specifies recording the operation, passing an `onStarted` callback for the first lease, racing lease registration vs early failure (HTTP error without `ERROR` event) vs 3s timeout, and ending the operation before broadcasting `ERROR` on post-answer failures. |
| `P02-R01-A02` | `### Typed Errors and Status Codes` | YES | Defines the full typed error table (`ProjectNotFoundError` 404, `TaskNotFoundError` 404 only when neither manifest nor brief exists, `CommandConflictError` 409 `COMMAND_CONFLICT`, `CasConflictError` 409 `CAS_CONFLICT`, 400 invalid/refused, 500 other read/parse failures) and client dispatch by `code`. |
| `P02-R01-A03` | `### Bounded Run Lists` | YES | Specifies keeping all running runs plus the latest 200 finished runs on server and client, applying `/api/runs` 100-entry cap to finished runs only, never reverting finished runs to `running`, and marking disappeared pre-existing running runs as failed (`Interrupted`). |
| `P02-R01-A05` | `### Activity Token Against Accidental Duplicates` | YES | Defines the exact `activity.token` hash inputs (excluding brief text and notes), requires `expectedActivity` on action requests, specifies synchronous token build, compare, and operation registration without an `await` in between, and returns 409 `STALE_ACTIVITY` on mismatch. |
| `P02-R01-F01` | `### Operation Tracker for Accepted Work` | YES | Replaces the batch-wide lease with in-memory `src/server/operations.ts` and route-only state/badge decoration so `engine.getTaskStatus`, CLI output, and GitHub gate sync keep unchanged engine badges. |
| `P02-R01-F04` | `### File Watcher for Disk and CLI Changes` | YES | Uses an explicit allowlist where only `runtime.json` counts under `.smartflows/` and agent logs, lock files, staging files, and temp files are ignored; backed by a unit test appending to an agent log. |
| `P01-R01-A01` | `### Strict Project Lookup on Every Route` | YES | Specifies `getEngineForProject` throwing `ProjectNotFoundError` for any unknown explicit `projectId` across `app.ts`, `githubRoutes.ts`, and `implementationRoutes.ts`, triggering a client project-list reload on `PROJECT_NOT_FOUND`. |
| `P01-R01-A03` | `### View Identity and Guarded Navigation` | YES | Keys `TaskWorkspace` by `${projectId}::${slug}` and `SettingsView` by `projectId`, flushes pending unsaved editor drafts on unmount/`pagehide`, and introduces `patchRoute(expected, patch)` in `router.ts` for post-`await` navigation. |
| `P01-R01-A04` | `### Approve and Split` | YES | Records one operation before any `await`, runs `runApprove({ split: false })` synchronously so refusals reach the sheet, returns approval result with `queued: true`, and runs `runSplit` in the background under the same operation (keeping `wait: true` unchanged for CLI). |
| `P01-R01-F01` | `### Shared Event Stream for All Tabs` | YES | Moves `EventSource`, jittered reconnect backoff, and session probing into `SseConnection` inside `eventsWorker.ts` so all tabs share one probe/reconnect, and declares minimal worker interfaces locally in the worker file to avoid `DOM`/`WebWorker` conflicts in `web/tsconfig.json`. |

## Blocking Issues

_None._

## Non-Blocking Notes

- Wire contract naming: use `taskSlug` (matching existing `LiveEventWire` events in `src/schemas/wireTypes.ts`) on `task-activity`, and fix in the server/API subtask whether `activity: { token, operations }` is attached on `state` (`EvaluatedTaskStateDto`) or as a top-level sibling field across `GET /api/tasks`, `GET /api/tasks/:slug`, and `POST /api/tasks`.
- Start handshake early-resolve edge case: if an action promise resolves without firing `onStarted` (for example, `implement` or `check` returning an unrecorded refusal result without throwing), settle the handshake immediately instead of waiting the full 3-second timeout.
- Vite SharedWorker bundling under CSP: confirm `new SharedWorker(new URL('./eventsWorker.ts', import.meta.url), ...)` builds to a standalone same-origin asset under `dist/web/assets/` (no `blob:`/`data:` inlining) so `SPA_CSP` (`script-src 'self'`) holds in production builds.
- Route-level project/task mutations: ensure `POST /api/projects`, `DELETE /api/projects/:id` emit `projects-updated`, and `PUT /api/config` / `POST /api/tasks` emit `project-updated` directly so other tabs update immediately even when the file watcher is unavailable.
