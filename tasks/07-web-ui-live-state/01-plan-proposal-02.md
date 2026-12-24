# Plan Proposal P02: Reliable Live State in the Web UI

## 1. Problem & Constraints

### Problem Statement
The SmartFlows Web UI currently fails to stay synchronized with real task, run, and disk state without manual browser refreshes. Eight bugs were reproduced in Chrome and six additional bugs suspected from code inspection have all been **confirmed** by reading the current implementation (`bfa070e`):

#### Confirmed Bugs (Brief §3)
1. **Stale page after action starts (§3.1)**:
   - `web/src/state/liveEvents.ts:338` triggers `scheduleCoalescedRefetch` on `task-updated`, `agent-run-finished`, and `implementation-updated`, but **not** on `agent-run-started`.
   - `src/engine/workflows.ts:937` (`runPlanBatch`) never acquires a top-level `'plan'` lease via `registerInFlightCommand`; it only acquires child leases inside `executeClarifyCheck`, `runPropose`, and `runCrossReviewsForProposals`. This leaves gaps before `clarify`/`propose` starts (during `buildDeterministicContext`) and between proposals and cross-reviews where `runtime.json -> inFlight[]` is empty.
   - `executeClarifyCheck`, `runPropose`, `runReview`, `runMaster`, `runSplit`, and `runCheck` do not emit `task-updated` when registering their in-flight lease.
   - `src/server/app.ts:716,845-872` and `src/server/implementationRoutes.ts:285` return `{ ok: true, queued: true }` **before** the engine registers its in-flight lease in `runtime.json`, so the UI's immediate refetch races ahead of lease registration and sees the old non-running state.
2. **Duplicate batch on second click (§3.2)**:
   - Because `runPlanBatch` holds no `'plan'` lease and `POST /api/tasks/:slug/actions/plan` returns `queued: true` before `registerInFlightCommand`, a second click (or a click from a second tab) launches a second full batch (4 proposals instead of 2).
   - `HomeView` / `AppShell.handleStartPlanning` has no pending/disabled state on click, and `TaskWorkspace.runAction` relies only on React state (`busyAction`) rather than a synchronous re-entrancy ref.
   - Parallel `propose` runs are intentionally allowed by `COMMAND_CONFLICT_MATRIX.propose.propose === ALLOW` and must remain allowed.
3. **Cross-task and cross-repo data bleed (§3.3)**:
   - `web/src/state/taskDetail.ts:72` intentionally retains task A's `detail` while loading task B; if B fails, A stays rendered under B's URL and `TaskWorkspace.tsx:644` hides the error because `detail` is non-null. Actions use `route.slug` (B) while displaying A.
   - `web/src/state/projectData.ts:62-66` keeps repository A's `tasks`, `unreadableTasks`, `config`, `rawConfig`, and `alerts` while loading repository B (and if B fails).
4. **Failed task list indistinguishable from empty repo (§3.4)**:
   - `AppShell.tsx:396` does not pass `projectData.loading`, `projectData.error`, or a retry handler to `HomeView`. `HomeView.tsx:266` renders "Create your first planning task" whenever `tasks.length === 0`.
5. **External changes never appear (§3.5)**:
   - `addHumanNote` (`src/engine/workflows.ts:800`) writes `00-notes.json` and `00-notes.md` without calling `emitTaskUpdated`.
   - Disk edits (e.g., `00-task-brief.md` or `02-master-plan.md` in an IDE) and CLI `--direct` runs never notify the server or browser, and the UI has no `focus`/`visibilitychange` revalidation.
6. **New Task form resets on background updates (§3.6)**:
   - `NewTaskSheet.tsx:48-55` has `useEffect(..., [open, config, defaultPlanners])`. Any background `projectData` refresh replaces `config` with a new object reference, resetting the user's selected `preset` and `selectedAgents`.
7. **UI hangs with 6+ open tabs (§3.7)**:
   - Every tab opens its own `EventSource('/api/events')`, exhausting the browser's 6-connection-per-origin HTTP/1.1 pool and stalling all `fetch()` calls.
8. **Top loading bar never stops (§3.8)**:
   - Leaving a task route aborts `TaskDetailController` (`taskDetail.ts:48-51,117-126`), causing `load()` to return early on `ac.signal.aborted` without resetting `loading: false, refreshing: false`.

#### Suspected Bugs Verified from Code (Brief §4 — All 6 Confirmed)
- **§4.1 Confirmed**: `GET /api/tasks/:slug` (`src/server/app.ts:610`) catches every error (corrupt JSON, permissions, transient read failure) and returns HTTP `404`, causing `AppShell.tsx:105` to toast "not found" and redirect away from the task.
- **§4.2 Confirmed**: `LiveEventsStore` (`liveEvents.ts:386`) only rehydrates runs/tasks/detail when `wasErrored === true` (reconnect), dropping any events emitted between the initial HTTP fetch and the initial SSE `connected` frame.
- **§4.3 Confirmed**: `mergeHydratedRuns` (`liveEvents.ts:146-150`) spreads `{ ...prev, ...run }`, allowing a late `/api/runs` response with `status: 'running'` to overwrite a terminal `'completed'` or `'failed'` run.
- **§4.4 Confirmed**: Toast "Undo" callbacks in `AppShell.tsx:246`, `TaskWorkspace.tsx:384`, and `TaskWorkspace.tsx:596` chain `.then(...)` with no `.catch(...)`, swallowing undo failures silently.
- **§4.5 Confirmed**: `SettingsView.tsx:104-119` (`probeDoctor`) has no `AbortController`, no sequence guard, and does not clear `doctor` on `projectId` change, allowing a slow probe from Repo A to overwrite Repo B's Doctor report.
- **§4.6 Confirmed**: `liveRuns` in `src/server/app.ts:124` inserts every `agent-run-started` record and never evicts finished runs, leaking memory over server uptime.

#### Additional Same-Cause Bugs Found in Audit
- **`ReviewSheet.tsx:34-44`**: Reset effect depends on `state.masterPlanState.exists`; if a master plan finishes in the background while the sheet is open, user inputs (`target`, `rubric`, `selectedAgents`, `notes`) are wiped.
- **`ClarifySheet.tsx:29-46`**: Reset effect depends on `questions.length`; must initialize at most once per `(open, slug)` when questions first arrive without overwriting user edits on background refresh.
- **`ApproveSheet.tsx:34-36`**: `ackStale` and `confirmedSplit` persist across open/close and task switches.
- **`FindingsTab.tsx:37-51`**: Retains previous task's `implementation` state while fetching the new task's implementation detail, and does not clear `loadError` when `!built`.
- **`GitHubTab.tsx:107-115`**: Retains previous repo's `ghStatus` on `projectId` change and swallows errors silently (`.catch(() => {})`).
- **`SettingsView.tsx:76-102`**: Does not clear `configPath`/`serverError`/`serverIssues` on `projectId` switch before the new fetch settles.
- **`projectData.ts:127-135`**: `refreshAlerts(projectId)` has no `AbortController` or active-project guard, so a slow manual refresh can write Repo A's alerts onto Repo B.
- **`Sidebar.tsx:218`**: Distinguishes `projectUnavailable` and empty, but shows blank space for loading and non-`ENOENT` errors.
- **`src/server/githubRoutes.ts` (`DELETE /api/github/tasks/:slug`)**: Does not broadcast a task/project update when removing a worktree task.
- **`src/engine/workflows.ts` (`runCheck`, `stopImplementation`)**: `runCheck` does not emit `task-updated` on lease start; `stopImplementation` does not emit `task-updated` when writing a stop request.

### Key Constraints
- **One shared refetch/state pattern** across stores/views rather than ad-hoc per-component patches.
- **Preserve security boundaries**: `sf_session` HttpOnly/SameSite=Strict cookie, `Host`/`Origin` guards, `SPA_CSP` (`script-src 'self'; connect-src 'self'`), and `web/src/guards.test.ts` (including `localStorage.setItem` allowlist of `sf.theme` only).
- **Preserve CAS & drafts**: `expectedSha256` conflict protection on brief/master-plan saves and `sessionStorage` draft recovery must remain intact.
- **Low resource usage**: No tight polling loops; multi-repo watching must stay lightweight and idle when unused.
- **Support ≥ 10 simultaneous tabs** without stalling requests.

---

## 2. Existing Repo Primitives to Reuse

- **`src/engine/locks.ts`**:
  - `withTaskLock`, `registerInFlightCommand`, `reapStaleInFlightRuns`, `evaluateCommandConflict`, and `COMMAND_CONFLICT_MATRIX`. Notably, `COMMAND_CONFLICT_MATRIX` **already defines** `plan` as blocking concurrent `plan`/`master`/`implement` while allowing child `clarify`, `propose`, and `review-proposal` commands (`COMMAND_CONFLICT_MATRIX.propose.plan === ALLOW`, `COMMAND_CONFLICT_MATRIX['review-proposal'].plan === ALLOW`, `COMMAND_CONFLICT_MATRIX.clarify.plan === ALLOW`).
- **`src/engine/workflows.ts`**:
  - `SmartFlowsEngine.emitTaskUpdated(taskSlug, badge, reason)`, `this.onEvent`, `withSandboxCommand`, and `CasConflictError` (model for a new typed `TaskNotFoundError` and `CommandConflictError`).
- **`src/server/app.ts` & `src/server/implementationRoutes.ts`**:
  - Existing `broadcast(projectId, ev)`, `sseSubscribers`, `broadcastListeners`, `activeSseClosers`, `shutdownAbort`, `refuseEarly` pattern in `implementationRoutes.ts`, and `startSmartFlowsServer` (reusable directly in browser E2E tests).
- **`src/schemas/wireTypes.ts`**:
  - Zero-import shared wire types (`LiveEventWire`, `LiveRunSummaryWire`, `TaskLifecycleBadge`).
- **`web/src/state/taskDetail.ts` & `web/src/state/liveEvents.ts`**:
  - Pure-Node-testable controller pattern (`TaskDetailController`, `LiveEventsStore` with injectable `scheduler`, `createEventSource`, `probeAuth`, `fetchRunsFn`) and `useSyncExternalStore`.
- **`web/src/model/editorSession.ts`**:
  - Existing `EXTERNAL_DISK_UPDATE` action and `sessionStorage` draft persistence (`sf.draft.*`) — external disk edits arriving via SSE/focus refetch will automatically feed into CAS drift detection without losing user typing.
- **`@iserter/cli-agents` `FakeProvider`**:
  - Already used across `src/engine/` and `src/server/` tests for deterministic, zero-token agent runs.

---

## 3. Proposed Architecture & Data Flow

### Store Choice: Extended Local Controllers vs. TanStack Query

| Dimension | Option A: Extend Existing Stores (`KeyedResourceController` + `LiveSyncCoordinator`) | Option B: Adopt `@tanstack/react-query` |
| --- | --- | --- |
| **Bundle & Dependencies** | Zero new runtime dependencies. | Adds `@tanstack/react-query` (~14 kB gz) and `QueryClientProvider` boilerplate. |
| **Pure-Node Unit Tests** | Controllers are plain TS classes testable directly in `vitest` (`environment: 'node'`), matching `taskDetail.test.ts` & `liveEvents.test.ts`. | Requires `jsdom` + `@testing-library/react` or custom wrappers to test query hooks. |
| **SmartFlows-Specific Semantics** | Directly enforces strict key-clearing on task/repo switch, monotonic run status merging, and rAF-batched CLI event streaming. | Still requires custom `LiveEventsStore`, custom cross-tab SSE multiplexing, and explicit cache-isolation rules so stale task A never renders under task B. |
| **Blast Radius** | Small, surgical extension of `web/src/state/` reused by `projectData`, `taskDetail`, `SettingsView`, `GitHubTab`, `FindingsTab`, `SubtaskDiffSheet`. | Broad rewrite of every data-fetching hook and view in `web/src/`. |

**Decision**: Choose **Option A** — introduce a small, shared `KeyedResourceController<T>` (and React hook `useKeyedResource`) plus a unified `LiveSyncCoordinator` inside `web/src/state/`. This gives every view one consistent refetch, abort, sequence-guard, loading/error/empty state machine, and focus/SSE invalidation path without adding runtime dependencies or disrupting pure-Node unit tests.

---

### Layer 1: Engine & Server Lease/Event Guarantees (`src/engine/`, `src/server/`)

1. **Typed Error Classes (`src/engine/workflows.ts`, `src/engine/locks.ts`)**:
   - Add `TaskNotFoundError` (thrown in `getTaskStatus` and `requireTaskDir` **only** when neither `manifest.json` nor `00-task-brief.md` exists).
   - Add `CommandConflictError` (thrown by `registerInFlightCommand` when `evaluateCommandConflict` returns `decision: 'block'`).
   - Update `GET /api/tasks/:slug` (`src/server/app.ts:610`): return `404` **only** for `TaskNotFoundError`, `400` for invalid slug, and `500` for all other read/parse failures.
   - Update action routes (`src/server/app.ts` and `src/server/implementationRoutes.ts`): map `CommandConflictError` / `ImplementRefusedError` to HTTP `409 Conflict`.

2. **Top-Level `'plan'` Lease & Unified Lease-Start Emission (`src/engine/workflows.ts`)**:
   - Add a helper on `SmartFlowsEngine`:
     ```ts
     private async acquireCommandLease(params: {
       slug: string
       taskDir: string
       command: CommandKind
       agents?: string[]
       force?: boolean
       onAcquired?: () => void
     }): Promise<RegisteredRunLease>
     ```
     - Calls `registerInFlightCommand(...)`.
     - Immediately calls `this.emitTaskUpdated(slug, command === 'implement' ? 'IMPLEMENTING' : 'RUNNING', `Started ${command}`)` (and invokes `params.onAcquired?.()`).
     - Wraps `lease.complete(outcome)` so if `outcome.status` is `'failed'` or `'cancelled'`, it emits `task-updated` with the re-evaluated badge (preventing tasks from sticking in `RUNNING` on crash/cancel).
   - **`runPlanBatch`**: Acquire a top-level `'plan'` lease as the **very first step** (before `buildDeterministicContext`), releasing it in a `finally` block after cross-reviews complete (or when pausing at Clarify Gate). Because `COMMAND_CONFLICT_MATRIX` allows `clarify`, `propose`, and `review-proposal` while `'plan'` is in flight, child phases run seamlessly with **zero gap** in `inFlight[]`, while any duplicate `plan` (or `master`/`implement`) is blocked with `CommandConflictError`.
   - Use `acquireCommandLease` in `executeClarifyCheck`, `runPropose`, `runReview` (both proposal & master), `runMaster`, `runSplit`, and `withSandboxCommand` (`implement`, `check`).
   - **`addHumanNote`**: Call `this.emitTaskUpdated(slug, 'NOTE_ADDED', `Added ${note.id}`)` after writing `00-notes.json`.
   - **`stopImplementation`**: Call `this.emitTaskUpdated(slug, 'IMPLEMENTING', 'Stop requested')` when `writeStopRequest` succeeds.
   - **`DELETE /api/github/tasks/:slug`** (`src/server/githubRoutes.ts`): Broadcast `task-updated` (reason `'Worktree removed'`) when `res.removed` is true.

3. **Synchronous Lease Handshake Before Returning `queued: true` (`src/server/app.ts`, `src/server/implementationRoutes.ts`)**:
   - For all queued actions (`plan`, `propose`, `review`, `master`, `split`, `resolve-conflict` with `strategy === 'merge'`, `clarify` with `continuePlan: true`, `implement`, `check`):
     - Pass an `onLeaseAcquired` callback (resolving a `started` Promise) into the engine method.
     - In the HTTP route handler, `await Promise.race([leaseAcquiredPromise, workPromise])`:
       - If `workPromise` rejects before `leaseAcquired` (e.g., `CommandConflictError` -> `409`, `TaskNotFoundError` -> `404`, validation error -> `400`), return the error synchronously.
       - Once `leaseAcquired` resolves, detach `workPromise` with its existing `.catch()` error broadcaster and return `{ ok: true, queued: true, slug, action }`.
     - **Guarantee**: By the time the client receives `queued: true`, `runtime.json -> inFlight[]` already contains the active run and `task-updated` has already been broadcast.

4. **Bounded `liveRuns` Eviction (`src/server/app.ts`)**:
   - Cap `liveRuns` at `MAX_LIVE_RUNS = 200` finished runs (never evicting `status === 'running'` entries). Evict oldest finished runs by `finishedAt ?? startedAt` whenever `liveRuns.size > MAX_LIVE_RUNS`.

5. **Low-Overhead Filesystem Watcher (`src/server/fsWatcher.ts`)**:
   - Create a focused `ProjectFsWatcher` managed by `createSmartFlowsApp`:
     - Lazily watches each registered project's `tasksDir` (and `smartflows.json`) **only while `sseSubscribers.size > 0`** (stopping watchers after a short idle grace period, e.g., 30s with 0 SSE clients, and always closing on `removeProject` and `shutdown()`).
     - Uses `fs.watch(..., { recursive: true })` on macOS/Windows, with a shallow per-task fallback (`tasks/`, `tasks/<slug>`, `tasks/<slug>/data`, `tasks/<slug>/.smartflows`) if `recursive: true` throws `ERR_FEATURE_UNAVAILABLE_ON_PLATFORM` on Linux.
     - Ignores noisy/ephemeral paths: `task.lock`, `.tmp*`, `.smartflows/staging/`, `node_modules/`.
     - Debounces changes per `(projectId, slug ?? '__project__')` over `300ms`.
     - Broadcasts `{ type: 'task-updated', taskSlug: slug, badge: 'DISK_CHANGED', reason: 'Updated on disk' }` (or `{ type: 'project-updated', reason: 'Config or task list changed on disk' }` for `smartflows.json` or top-level `tasks/` directory changes).
   - In `src/github/manager.ts:423` (`onBroadcast`): ignore `badge === 'RUNNING'`, `badge === 'DISK_CHANGED'`, and `badge === 'NOTE_ADDED'` so external disk edits / start notifications do not trigger spurious GitHub PR sync calls.

---

### Layer 2: Shared Client State & Cross-Tab Live Sync (`web/src/state/`)

```mermaid
flowchart LR
  subgraph Server["Node Server (127.0.0.1:4317)"]
    ENG[SmartFlowsEngine + Locks] -->|broadcast| BUS[Server Event Hub]
    FSW[ProjectFsWatcher] -->|debounced 300ms| BUS
    BUS -->|1 SSE stream per browser| SSE["/api/events"]
  end

  subgraph Browser["Browser (10+ Tabs)"]
    subgraph Leader["Leader Tab (holds Web Lock 'sf-sse-leader')"]
      ES[EventSource] -->|events| BC["BroadcastChannel('sf-live-events')"]
      ES --> LSTORE[LiveEventsStore]
    end
    subgraph Follower["Follower Tabs (N-1 tabs, 0 SSE connections)"]
      BC -->|relay events & status| FSTORE[LiveEventsStore]
    end
    LSTORE --> COORD[Coalesced Refetch + Focus Revalidate]
    FSTORE --> COORD
    COORD --> KRC["KeyedResourceController (ProjectData, TaskDetail, Settings, GitHub, Findings)"]
  end
```

1. **Cross-Tab SSE Multiplexing (`web/src/state/liveEvents.ts`)**:
   - Use **Web Locks API (`navigator.locks.request('sf-sse-leader', ...)`) + `BroadcastChannel('sf-live-events')`** (zero `localStorage` usage, zero extra worker bundles, works under `SPA_CSP` and `guards.test.ts`):
     - On `start()`, every tab opens `BroadcastChannel('sf-live-events')` and requests the exclusive `'sf-sse-leader'` lock.
     - Only the lock holder creates `new EventSource('/api/events')`. It forwards all SSE events (`connected`, `agent-run-started`, `agent-cli-event`, `agent-run-finished`, `task-updated`, `implementation-updated`, `project-updated`), status transitions, and `unauthorized` signals over `BroadcastChannel`.
     - Follower tabs immediately send `{ kind: 'hello' }` so the leader replies with its current `status`; if the leader closes or crashes, the browser automatically releases the lock and a follower takes over immediately.
     - When `BroadcastChannel` or `navigator.locks` is unavailable (e.g., Node tests), fall back cleanly to direct `EventSource`.
     - Expose `notifyLocalMutation(projectId, taskSlug?)` so any tab that completes a direct HTTP mutation (e.g., `createTask`, `saveBrief`, `addNote`, `saveConfig`) broadcasts an invalidation hint to sibling tabs immediately.
   - **Refetch triggers in `LiveEventsStore.handleEvent`**:
     - Trigger `scheduleCoalescedRefetch` on `agent-run-started`, `agent-run-finished`, `task-updated`, `implementation-updated`, and `project-updated`.
     - On **every** `connected` event (both initial connect AND reconnect — fixing §4.2), call `refreshRuns()` and trigger a coalesced background refetch of active project tasks and open task detail.
   - **Monotonic `mergeHydratedRuns` (fixing §4.3)**:
     - If `prev.status !== 'running'` and `run.status === 'running'`, preserve `prev.status`, `prev.finishedAt`, `prev.durationMs`, `prev.tokensIn`, `prev.tokensOut`, and `prev.errorMessage` while only backfilling missing metadata (`provider`, `model`, `command`).
     - Cap client `runs` map to `MAX_CLIENT_RUNS = 200` finished runs (keeping all `'running'` runs).

2. **Focus & Visibility Revalidation (`web/src/state/liveEvents.ts` or `AppShell.tsx`)**:
   - Attach `window.addEventListener('focus', ...)` and `document.addEventListener('visibilitychange', ...)` while authenticated.
   - When the tab becomes visible/focused, throttle to at most once every `2000ms` and trigger a background refresh of `projectData`, `taskDetail` (if on a task), and `liveEventsStore.refreshRuns()`.

3. **Shared `KeyedResourceController<T>` (`web/src/state/resourceController.ts`)**:
   - A small (~90 lines), pure-Node-testable class parameterized by a string `key` (e.g., `projectId` or `${projectId}::${slug}`):
     - Holds `{ key, data, loading, refreshing, error, statusCode }`.
     - Uses `AbortController` + monotonic `seq`.
     - **Strict key isolation**: Whenever `load(nextKey)` is called with `nextKey !== this.key`, it **immediately** resets `data: null, loading: true, refreshing: false, error: null, statusCode: null` before fetching. It never displays `key A`'s data under `key B`.
     - **Same-key background refresh**: Sets `refreshing: true` while keeping `data` visible; if a background refresh fails, sets `error` while keeping `data` visible so the user sees a retryable error banner without losing their screen.
     - **Clean `abort()` / `reset()` (fixing §3.8)**: Explicitly clears `loading: false, refreshing: false` (and resets `data: null, key: ''` on `reset()`) so leaving a route never leaves `TopBar`'s loading hairline stuck.
   - Migrate `useTaskDetail` (`taskDetail.ts`), `useProjectData` (`projectData.ts`, including `refreshAlerts` sequence/abort guard), `SettingsView` (`loadConfigAndPresets` + `probeDoctor`), `GitHubTab` (`fetchGithubStatus`), `FindingsTab` (`fetchImplementation`), and `SubtaskDiffSheet` (`fetchImplementationDiff`) onto `KeyedResourceController` (or the identical `key`-clearing + `AbortController` + `seq` contract).

---

### Layer 3: View, Form & Error-Handling Fixes (`web/src/app/`, `web/src/features/`)

1. **Loading / Empty / Failed States (§3.3, §3.4)**:
   - `AppShell.tsx` passes `loading={projectData.loading}`, `error={projectData.error}`, and `onRetry={() => void projectData.refreshProjectData(activeProjectId)}` to `HomeView` (and `loading`/`error` to `Sidebar`).
   - `HomeView.tsx`:
     - `loading && tasks.length === 0` → dedicated loading state ("Loading tasks…").
     - `error && tasks.length === 0` → dedicated error card with message + "Retry" button.
     - `error && tasks.length > 0` → non-blocking retryable error banner above the task list.
     - `!loading && !error && tasks.length === 0 && unreadableTasks.length === 0` → empty state ("Create your first planning task").
   - `TaskWorkspace.tsx`:
     - Verify `detail && detail.projectId === route.projectId && detail.manifest?.slug === route.slug` before rendering workspace content.
     - Show a Retry button on the full-page error state (`!detail && error`) AND a non-blocking error banner with Retry when `detail && error` (background refresh failed).
   - `Sidebar.tsx`: Show distinct loading indicator and error message (with retry) when `!tasksKnown && !projectUnavailable`.

2. **Form Stability Under Background Updates (§3.6)**:
   - `NewTaskSheet.tsx`: Track `wasOpenRef`. Only initialize `selectedAgents`, `preset`, `confirmAck`, and `error` on the `false → true` transition of `open` (or `projectId` change while open, if ever possible), never when `config` / `defaultPlanners` identity changes during background refreshes.
   - `ReviewSheet.tsx`: Initialize form defaults only on `open` transitioning `false → true` or `slug` change — remove `state.masterPlanState.exists` from the reset dependency array.
   - `ClarifySheet.tsx`: Track `initializedKeyRef` (`${projectId}::${slug}`) so defaults populate once per open session when questions load, never overwriting answers the user has clicked or typed.
   - `ApproveSheet.tsx`: Reset `ackStale` and `confirmedSplit` only when `open` transitions `false → true` or `slug` changes.

3. **Immediate Click Feedback & Double-Click Guard (§3.2)**:
   - `AppShell.tsx` / `HomeView.tsx`: Track `startingSlugs: Set<string>` (with synchronous ref guard) in `AppShell.handleStartPlanning`, passing `startingSlugs` to `HomeView` so "Start planning" immediately disables and shows "Starting…" on click.
   - `TaskWorkspace.tsx`: Add a synchronous `busyActionRef` alongside `busyAction` in `runAction` and `handleResolutionChange` so a double-click within one animation frame cannot dispatch two `triggerTaskAction` calls.
   - When `triggerTaskAction` returns `409 Conflict`, show an informative toast and immediately trigger a background refetch so the UI reconciles with the running batch.

4. **Toast Undo Error Handling (§4.4)**:
   - Wrap the `onAction` Undo handlers in `AppShell.tsx:246`, `TaskWorkspace.tsx:384`, and `TaskWorkspace.tsx:596` in `async () => { try { ... } catch (err) { pushToast({ title: 'Undo failed', description: err?.message ?? String(err), tone: 'danger' }) } }`.

---

## 4. Edge Cases & Failure Modes

- **Fast command that finishes before SSE connects or before `leaseAcquired` returns**:
  - In `Promise.race([leaseAcquiredPromise, workPromise])`, if `workPromise` resolves immediately without ever acquiring a lease (e.g., a fast no-op), the route still returns `{ ok: true, queued: true }` (or `{ ok: true, result }`) cleanly.
  - Because `LiveEventsStore` rehydrates on initial `connected`, any event fired in the narrow window before SSE opens is recovered immediately.
- **Leader tab crashes, sleeps, or is throttled by browser background-tab timer clamping**:
  - Web Locks are released immediately by the browser when a tab closes or crashes; a follower acquires `'sf-sse-leader'` within milliseconds and opens `/api/events`.
  - SSE messages arrive via network I/O (not `setTimeout`), so background leader tabs still receive and relay `BroadcastChannel` messages promptly.
  - If the user focuses a follower tab while the leader is stalled/reconnecting, the follower's `focus` handler still refreshes HTTP state directly.
- **Unauthenticated / 401 session expiry across 10 tabs**:
  - When the leader detects `401` via `probeAuth()`, it broadcasts `{ kind: 'unauthorized' }` over `BroadcastChannel` so all tabs transition cleanly to `ReauthOverlaySheet`. When any tab re-authenticates, it broadcasts `{ kind: 'reauthenticated' }` so the leader reconnects SSE and all tabs refresh.
- **External disk edit while user is actively editing Brief or Master Plan in `MarkdownEditor`**:
  - `TaskDetailController` refreshes `detail` in the background; `TaskWorkspace.tsx:178` dispatches `EXTERNAL_DISK_UPDATE` to `editorSessionReducer`, which sets drift/conflict state **without** mutating `draftContent` or `baseSha256`, preserving both the user's draft and CAS conflict protection.
- **`fs.watch` noise, atomic writes, and platform differences**:
  - Atomic writes (`writeTextAtomic` / `writeJsonAtomic`) create temp files and rename; `ProjectFsWatcher` ignores `task.lock`, `.smartflows/staging/`, and `*.tmp*` files, and debounces `300ms` per `(projectId, slug)` so a multi-file engine commit collapses into at most one notification (and client-side `REFETCH_COALESCE_MS = 250ms` coalesces it further with the engine's own `task-updated`).
  - If `fs.watch` fails (e.g., `EMFILE` or unsupported FS), log a single warning and rely gracefully on `focus`/`visibilitychange` revalidation — never crash the server.
- **Corrupt task directory vs. missing task directory**:
  - `GET /api/tasks/:slug` returns `500` (not `404`) if `manifest.json` exists but fails JSON/Zod parsing, so `AppShell` does NOT redirect to Home; `TaskWorkspace` stays on the task URL and shows the parse error + Retry.
- **Rapid switching A → B → A on a slow connection**:
  - `KeyedResourceController` aborts A's request on switch to B, clears `data`, aborts B's request on switch back to A, and validates `mySeq === this.seq && this.key === key` on settlement. Out-of-order responses are unconditionally discarded.
- **Server shutdown during active SSE or active `fs.watch`**:
  - `shutdown()` closes all `ProjectFsWatcher` handles alongside `activeSseClosers` so server teardown never hangs tests or CLI exit.

---

## 5. Security & Policy Guardrails

- **Authentication & CSRF**:
  - No changes to `sf_session` (`HttpOnly; SameSite=Strict`), `Host` allowlist (DNS-rebinding guard), `Origin`/`Sec-Fetch-Site` CSRF guard, or `X-SmartFlows-Token` CLI auth.
  - `BroadcastChannel('sf-live-events')` and `navigator.locks` are strictly same-origin browser primitives; no tokens or secrets are transmitted over `BroadcastChannel` (only already-authenticated wire events and invalidation hints).
- **Content Security Policy (`SPA_CSP`)**:
  - No `SharedWorker`, no inline scripts, no `eval`, no external origins. `SPA_CSP` (`default-src 'self'; script-src 'self'; connect-src 'self'; ...`) remains unchanged and strictly enforced.
- **Static Security Guards (`web/src/guards.test.ts`)**:
  - Zero `localStorage.setItem` calls added (preserves the `sf.theme`-only allowlist).
  - Zero `dangerouslySetInnerHTML`, `node:*` imports, or disallowed `src/engine/` imports in `web/src/`.
- **CAS & Draft Integrity**:
  - `saveTaskBrief` and `saveTaskMasterPlan` continue sending `expectedSha256`, and `sessionStorage` drafts (`sf.draft.*`) remain intact across background refreshes and 401 re-auth.
- **Filesystem Watcher Path Safety**:
  - `ProjectFsWatcher` watches only registered project roots from `ProjectsRegistry` (specifically `tasksDir` and `smartflows.json`), never traverses symlinks outside the repo, and never exposes raw filesystem paths or file contents over SSE (only `{ projectId, taskSlug, badge, reason }`).

---

## 6. Verification Strategy

### 1. Automated Unit & Integration Tests (`pnpm test` — Vitest, Node environment)
Every bug in Brief §3 and §4 gets a regression test that fails before the fix and passes after:
- **Engine & Lock Tests (`src/engine/engine.test.ts` / `src/engine/locks.matrix.test.ts`)**:
  - `runPlanBatch` acquires a `'plan'` lease before context build and holds it across clarify → propose → cross-review; a concurrent `runPlanBatch` is rejected with `CommandConflictError`, while concurrent `runPropose` calls remain allowed.
  - `addHumanNote`, `runPlanBatch`, `runPropose`, `runReview`, `runMaster`, `runSplit`, `runCheck`, and `resolveConflict(merge)` emit `task-updated` on lease acquisition / mutation.
  - `getTaskStatus` throws `TaskNotFoundError` for missing tasks and a distinct non-not-found error for corrupt `manifest.json`.
- **Server Tests (`src/server/server.test.ts`, `src/server/implementationRoutes.test.ts`)**:
  - Queued actions (`plan`, `propose`, `review`, `master`, `split`, `merge`, `clarify+continue`, `implement`, `check`) wait for lease registration before returning `queued: true`; immediate `GET /api/tasks/:slug` returns `RUNNING`/`IMPLEMENTING`.
  - Concurrent `POST /api/tasks/:slug/actions/plan` returns `409 Conflict`; concurrent `propose` succeeds.
  - `GET /api/tasks/:slug` returns `404` for missing task and `500` for corrupt `manifest.json`.
  - `liveRuns` evicts finished runs past `MAX_LIVE_RUNS` while retaining running entries.
  - `ProjectFsWatcher` emits debounced `task-updated` when `00-task-brief.md` is modified on disk (and cleans up cleanly on `server.close()`).
- **Web State Controller Tests (`web/src/state/liveEvents.test.ts`, `web/src/state/taskDetail.test.ts`, new `web/src/state/resourceController.test.ts`)**:
  - `LiveEventsStore`: refetches on `agent-run-started`, rehydrates on initial `connected` (not only reconnect), preserves terminal status in `mergeHydratedRuns` against stale `'running'` `/api/runs` responses, caps stored runs, and multiplexes via injected fake `BroadcastChannel` + Web Lock so only the leader creates an `EventSource` and follower failover works on lock release.
  - `KeyedResourceController` / `TaskDetailController`: clears `detail` immediately on `(projectId, slug)` switch, never leaves stale A on B's failure, resets `loading: false, refreshing: false` on `abort()`, and preserves same-task `detail` alongside `error` on background refresh failure.

### 2. Real Browser E2E Tests (`pnpm test:browser` — Playwright + Chromium)
- **Tooling Decision**: Use **`@playwright/test`** (`playwright.config.ts`, tests under `tests/browser/*.spec.ts`), invoked via a dedicated `pnpm test:browser` script (separate from `pnpm test` so `pnpm test` and `prepublishOnly` stay fast and work in offline/headless environments without requiring a 200 MB Chromium binary, while CI and developers run `pnpm test:browser` explicitly).
- **Test Harness (`tests/browser/harness.ts`)**:
  - Creates a temporary git repository and temporary `homeDir` under `os.tmpdir()` (never touching `~/.smartflows`).
  - Starts the real `startSmartFlowsServer({ defaultRepoRoot, homeDir, port: 0, registry: fakeRegistry, staticWebDir: 'dist/web' })` backed by `FakeProvider` (with configurable deterministic delays per agent run so in-flight states are reliably observable, zero tokens spent).
  - Opens `server.bootstrapUrl` to authenticate via the real `sf_session` cookie.
- **Required Browser Scenarios**:
  1. **End-to-end planning without refresh**: Click "Start planning" → button immediately disables & badge flips to `RUNNING` within 1s → proposals & cross-reviews complete → page advances to `WORKBENCH_READY` automatically with zero reloads.
  2. **Double-click & two-tab duplicate prevention**: Rapidly double-click "Start planning" (and click from a second tab) → only 1 batch runs (2 proposals, not 4); intentional parallel `Propose` from sheet still succeeds.
  3. **Slow task & repository switching**: Use `page.route()` to delay `/api/tasks/:slug` and `/api/tasks` → switch Task A → Task B (and Repo 1 → Repo 2) → A's data disappears immediately (never shown under B's URL); aborting mid-load by navigating back to Home clears the TopBar loading bar; failing B's load shows an error + Retry instead of A.
  4. **Failed task list vs. empty repo**: Intercept `/api/tasks` with HTTP `500` → Home shows an error state with Retry (never "Create your first planning task"); removing interception and clicking Retry loads tasks.
  5. **External disk edit & New Task form stability**: Edit `00-task-brief.md` directly on disk via `fs.writeFileSync` → open task page reflects updated brief content and stale-brief indicator within seconds (and immediately on focus) without refreshing; meanwhile an open `NewTaskSheet` with `plan-deep` selected does **not** reset when a background update arrives.
  6. **10 simultaneous open tabs**: Open 10 tabs in one `BrowserContext` → assert all 10 tabs load tasks, receive live updates when a task changes, and respond to API requests promptly without hanging (verifying only 1 `/api/events` stream is held open).

### 3. Build & Static Checks
- `pnpm typecheck && pnpm test && pnpm build` must pass cleanly.
- `web/src/guards.test.ts` and `src/server/security.test.ts` must pass with zero regressions.
- `pnpm test:browser` passes against the built `dist/web` bundle.

---

## 7. Explicit Non-Goals

- No visual redesign, layout overhaul, or new user-facing features beyond required loading/error/retry states and disabled pending buttons.
- No changes to planning, cross-review, synthesis, approval, or implementation workflow semantics (only lease lifecycle, event emission, and conflict enforcement).
- No remote multi-user collaboration, server-side database, or WebSocket protocol migration (SSE over HTTP/1.1 multiplexed via Web Locks + `BroadcastChannel` solves the 6-connection limit cleanly).
- No relaxing of `sf_session`, `Host`/`Origin`, `SPA_CSP`, CAS `expectedSha256`, or `web/src/guards.test.ts` rules.
