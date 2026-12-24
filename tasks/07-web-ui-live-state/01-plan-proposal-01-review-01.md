# Cross-Review `P01-R01` of Plan Proposal `P01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `a98b8b5532bb`
- **Sibling Plans Compared:** `P02`

## Executive Summary

Plan P01 is deeply grounded in the repository: every cited file path, line number, and symbol was verified accurate, and P01 surfaced several high-impact same-cause bugs missed by P02 (unknown projectId falling back to the default repo in app.ts:223, approve+split holding the HTTP request open, GithubPollerManager.onBroadcast side effects on task-updated, getTaskStatus writing task.lock, and COMMAND_CONFLICT_MATRIX blocking master --force if a top-level 'plan' lease is held). Its main gaps are (1) under-specifying SharedWorker reconnect/auth-probe coordination across 10 tabs and web/tsconfig.json WebWorker typing, (2) proposing to move TaskDetailController's race test to a React hook even though Vitest runs in pure Node with no jsdom/RTL, (3) missing an explicit duplicate-'plan' check in OperationTracker and a pre-begin() lock on approve+split, and (4) omitting a Linux shallow-watcher fallback and dynamic GitHub worktree watcher attachment.

## Findings

### `P01-R01-F01` [MAJOR] SharedWorker reconnect/auth stampede across tabs and web/tsconfig.json WebWorker typing gap
- **Category:** `concurrency-and-tooling` · **Anchor:** `P01 → Phase 4: One connection for all tabs`
- **Evidence:** In web/src/state/liveEvents.ts:404-445, LiveEventsStore owns its own reconnect backoff timer, probeAuth() call, and createEventSource() invocation on error. Wrapping a SharedWorker port in SharedEventSource while leaving LiveEventsStore unchanged means that when the server restarts or a session expires (401), all 10 tabs will simultaneously fire GET /api/session and attempt reconnects after 1000ms. Furthermore, web/tsconfig.json:4 sets "lib": ["ES2023", "DOM", "DOM.Iterable"] without WebWorker types (which conflict with DOM in a single tsconfig), so web/src/state/eventsWorker.ts will fail pnpm typecheck unless typed with local minimal interfaces or isolated in its own tsconfig.
- **Suggested Fix:** Have the SharedWorker itself own the single EventSource lifecycle, reconnect backoff with jitter, and auth-probe deduplication (broadcasting 'connecting'/'connected'/'reconnecting'/'unauthorized' state to all connected ports), so N tabs never stampede /api/session or open duplicate streams. Declare minimal local SharedWorkerGlobalScope/MessagePort types inside eventsWorker.ts (or give it a dedicated tsconfig) so web/tsconfig.json typechecks cleanly.

### `P01-R01-F02` [MODERATE] Removing TaskDetailController breaks pure-Node hook testing under vitest.config.ts
- **Category:** `verification-gap` · **Anchor:** `P01 → Phase 3: Keyed client state`
- **Evidence:** vitest.config.ts:5 configures environment: 'node', and package.json has no jsdom, happy-dom, or @testing-library/react dependency. P01 states "TaskDetailController is removed and its race test moves to the new hook" while Explicit Non-Goals says "No general component test setup beyond the small browser suite." A React hook calling useQuery cannot be unit-tested in pure Node.
- **Suggested Fix:** Keep unit tests pure-Node by testing the query definitions and race/invalidation behavior directly through @tanstack/query-core's QueryClient and QueryObserver (or a thin non-React adapter), rather than invoking React hooks in Vitest.

### `P01-R01-F03` [MODERATE] OperationTracker lacks explicit duplicate-'plan' guard and approve+split has a pre-begin() race window
- **Category:** `concurrency-race` · **Anchor:** `P01 → Phase 1: The server knows about accepted work`
- **Evidence:** P01 relies solely on expectedActivity token comparison to reject duplicate starts and rejects holding a 'plan' lease in locks.ts. If a second 'plan' request arrives during the pre-lease context-build or inter-phase gap with a refreshed token (or without expectedActivity, e.g., CLI delegation), neither OperationTracker nor locks.ts blocks it. Additionally, for 'approve' with split: true, if operations.begin() is called only after awaiting synchronous runApprove({ split: false }), two simultaneous requests with the same token can both pass the token check and queue two splits.
- **Suggested Fix:** 1) In OperationTracker.begin(), explicitly reject a concurrent 'plan' operation when a 'plan' operation is already active on (projectId, slug) with 409 (preserving parallel 'propose' and leaving locks.ts/COMMAND_CONFLICT_MATRIX untouched). 2) For approve+split, call begin({ action: 'approve-split' }) synchronously after the token check and before awaiting runApprove({ split: false }), ending the operation in finally if approval fails or after runSplit finishes.

### `P01-R01-F04` [MODERATE] Project watcher lacks Linux shallow fallback and dynamic GitHub worktree discovery
- **Category:** `edge-case` · **Anchor:** `P01 → Phase 2: Changes on disk`
- **Evidence:** On Linux, fs.watch(..., { recursive: true }) allocates one inotify watch per subdirectory (risking ENOSPC/EMFILE on repos with many task/history/staging directories or ERR_FEATURE_UNAVAILABLE_ON_PLATFORM on older runtimes). Also, GitHub worktree tasks are tracked in ~/.smartflows/worktrees/<repoId>.json (src/server/app.ts:273) outside tasksDir, so P01's watcher will not attach to newly created GitHub worktree tasks unless it watches the worktree index or hooks into worktree creation/discovery.
- **Suggested Fix:** Add a shallow per-task directory watcher fallback (tasks/, tasks/<slug>, tasks/<slug>/data, tasks/<slug>/.smartflows) when recursive fs.watch fails on Linux, and refresh worktree task watchers whenever the worktree index file changes or a worktree task is read/created.

### `P01-R01-F05` [MINOR] Running pnpm test:browser inside prepublishOnly double-builds and couples publishing to Chromium
- **Category:** `build-and-release` · **Anchor:** `P01 → Verification Strategy`
- **Evidence:** package.json currently defines "prepublishOnly": "pnpm typecheck && pnpm test && pnpm build". Adding pnpm test:browser (which also invokes pnpm build) to prepublishOnly causes a redundant build during publish and makes npm publish fail on any headless/offline machine where Playwright's Chromium binary is not installed.
- **Suggested Fix:** Keep pnpm test:browser as an explicit script (outside prepublishOnly), or if kept in release checks, run it after pnpm build without re-invoking build and document the CHROME/Playwright prerequisite clearly.

### `P01-R01-F06` [MINOR] Undelimited React key on TaskWorkspace and minor RUNNING-to-IMPLEMENTING badge flicker
- **Category:** `correctness` · **Anchor:** `P01 → Phase 5: Views, actions and forms`
- **Evidence:** P01 specifies key={projectId + slug} for TaskWorkspace (without a delimiter) and decorateState() setting badge to 'RUNNING' for any active operation unless already IMPLEMENTING/COMPLETED/CANCELLED. Concatenating without a delimiter is fragile, and setting RUNNING for an active 'implement' operation before the engine registers its 'implement' lease causes a brief RUNNING -> IMPLEMENTING badge flicker.
- **Suggested Fix:** Use key={`${projectId}::${slug}`} on TaskWorkspace, and in decorateState() set the badge to 'IMPLEMENTING' when an active 'implement' operation is present (unless COMPLETED/CANCELLED).

## Must-Adopt Ideas

- **`P01-R01-A01` (P01) — Enforce strict projectId lookup (404 PROJECT_NOT_FOUND) across every server route:** Closes a confirmed silent data-corruption bug in src/server/app.ts:223 where a tab open on a removed repository falls back to the default repository and can create tasks or run actions in the wrong repo.
- **`P01-R01-A02` (P01) — Separate non-syncing 'task-activity' SSE event and allowlist only .smartflows/runtime.json in fs watcher:** Prevents both the getTaskStatus -> reapStaleInFlightRuns -> task.lock infinite watcher loop and spurious GithubPollerManager.onBroadcast GitHub PR syncs on IDE saves or run-start signals.
- **`P01-R01-A03` (P01) — Key TaskWorkspace and SettingsView by identity and guard post-await navigation with patchRoute(expected, patch):** Eliminates cross-task/cross-repo bleed of open sheets, typed NotesTab drafts, and post-await navigation callbacks that would otherwise bounce the user back to an old task or save a note onto the wrong task.
- **`P01-R01-A04` (P01) — Run approve synchronously and queue the optional split as a background operation:** Fixes a real bug where POST /api/tasks/:slug/actions/approve is treated as a fast synchronous action even though runApprove({ split: true }) runs an LLM split agent, hanging the HTTP request for minutes while still preserving synchronous refusal errors on approval.
- **`P01-R01-A05` (P01) — Centralized invalidation with one-in-flight plus one-follow-up refetch semantics:** Prevents both request starvation (cancelling slow fetches on every burst event) and stale snapshots (dropping events that arrive while a fetch is already in flight).
- **`P01-R01-A06` (P02) — Shallow per-task directory watcher fallback when recursive fs.watch is unavailable on Linux:** Provides graceful degradation on Linux hosts where recursive fs.watch hits inotify limits or platform errors, rather than dropping live disk updates entirely until window focus.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| Holding a top-level 'plan' lease for the whole batch would block 'master --force' and other commands that work today under COMMAND_CONFLICT_MATRIX. | **verified** | Verified in src/engine/locks.ts:142-154,216,243. synthesisRow('master') maps running 'plan' to blockStart('master') (hard block, unlike blockUnlessForce for 'propose'/'review-proposal'), and COMMAND_CONFLICT_MATRIX.implement.plan is blockStart('implement') (whereas implement.propose and implement['review-proposal'] are ALLOW). |
| getTaskStatus calls reapStaleInFlightRuns, which creates and deletes .smartflows/task.lock on disk, so an unfiltered watcher would cause a read loop. | **verified** | Verified in src/engine/workflows.ts:625 (getTaskStatus calls reapStaleInFlightRuns(taskDir)) and src/engine/locks.ts:44-99,302 (reapStaleInFlightRuns wraps its check in withTaskLock, which creates and unlinks .smartflows/task.lock). |
| GithubPollerManager.onBroadcast triggers a GitHub sync on every 'task-updated' event. | **verified** | Verified in src/github/manager.ts:418-433: onBroadcast checks if (event.type === 'task-updated') and calls rt.syncer.enqueue(event.taskSlug) for indexed worktree tasks plus rt.worker.kick(). |
| An unknown projectId falls back to the default repository in src/server/app.ts:223, whereas implementationRoutes.ts:191 already guards against this via findProject. | **verified** | Verified in src/server/app.ts:216-225 (getEngineForProject falls back to projectsRegistry.list()[0] ?? defaultProject when !entry) and src/server/implementationRoutes.ts:188-197 (findProject throws 404 when found.projectId !== projectId). |
| 'Approve & split' holds its HTTP request open for the whole split because 'approve' is in fastActions while runApprove({ split: true }) runs an agent via runSplit. | **verified** | Verified in src/server/app.ts:862-875 (fastActions includes 'approve' and awaits executeAction()) and src/engine/workflows.ts:2725-2728 (runApprove awaits this.runSplit({ slug }) when params.split is true). |
| SPA_CSP allows a same-origin SharedWorker without CSP changes. | **verified** | Verified in src/server/app.ts:978-979: SPA_CSP sets default-src 'self'; script-src 'self'; connect-src 'self' with no worker-src/child-src restriction, so worker-src falls back to script-src 'self' (allowing same-origin worker scripts and blocking blob:/inline workers). |
| TaskDetailController can be removed and its race test moved to the new hook without adding a component test setup. | **incorrect** | Contradicted by vitest.config.ts:4-7 and package.json (00-context.json): Vitest runs in environment: 'node' and neither jsdom/happy-dom nor @testing-library/react is installed, so React hooks cannot be executed directly in unit tests without either testing QueryClient/QueryObserver directly or adding a DOM test environment. |
| All cited line numbers for confirmed/suspected bugs in app.ts, workflows.ts, locks.ts, liveEvents.ts, projectData.ts, taskDetail.ts, TaskWorkspace.tsx, SettingsView.tsx, ReviewSheet.tsx, NewTaskSheet.tsx, and AppShell.tsx exist as described. | **verified** | Verified directly against source: app.ts:124,163,223,610,878; workflows.ts:800,1080,1344,1673,2136,2791; locks.ts:368; liveEvents.ts:151,338,386; projectData.ts:76; taskDetail.ts:72; TaskWorkspace.tsx:138,384,596,644; SettingsView.tsx:105; ReviewSheet.tsx:45; NewTaskSheet.tsx:54; AppShell.tsx:246. |

## Incompatible Design Forks

### Client State & Caching Layer (TanStack Query vs. Custom KeyedResourceController)
- **`P01`:** Adopt @tanstack/react-query v5 with keyed query hooks, structural sharing, networkMode: 'always', retry: false, no placeholderData, and a centralized sync.ts invalidation/resync coordinator.
- **`P02`:** Keep zero new runtime dependencies by adding a ~90-line pure-Node-testable KeyedResourceController<T> + LiveSyncCoordinator in web/src/state/ and migrating the ~6 data-fetching hooks/views onto it.
- **Recommendation:** Adopt P01's @tanstack/react-query v5. The codebase has ~10 ad-hoc fetch sites with inconsistent abort, error, and object-identity behavior; TanStack Query gives keyed cache isolation, structural sharing (preventing unnecessary object-identity churn like NewTaskSheet resets), and separate per-resource error states out of the box. To preserve the repo's pure-Node Vitest suite without adding jsdom, test cache/race behavior via @tanstack/query-core's QueryClient/QueryObserver directly.

### In-Flight Action Tracking & Duplicate-Start Prevention (OperationTracker + activityToken vs. Top-Level 'plan' Lease)
- **`P01`:** Keep locks.ts and COMMAND_CONFLICT_MATRIX unchanged; track accepted HTTP operations in an in-memory OperationTracker (begin() before responding, end() in finally) and guard against duplicate starts with an optimistic-concurrency activityToken (409 STALE_ACTIVITY) checked synchronously before begin().
- **`P02`:** Acquire a top-level 'plan' lease in src/engine/locks.ts for the full duration of runPlanBatch and await an onLeaseAcquired handshake before HTTP routes return queued: true, relying on COMMAND_CONFLICT_MATRIX to return 409 Conflict on duplicate starts.
- **Recommendation:** Adopt P01's OperationTracker + activityToken, augmented with an explicit duplicate-'plan' check in OperationTracker. Fact-checking src/engine/locks.ts confirms that holding a 'plan' lease for the entire batch breaks existing behavior: COMMAND_CONFLICT_MATRIX.master.plan and .implement.plan are hard blocks, whereas during propose/review-proposal master --force and implement are currently allowed. P01's approach avoids changing planning/conflict semantics while still covering pre-lease and inter-phase gaps, and handles stale second-tab clicks even after a fast run has already finished.

### Cross-Tab SSE Multiplexing (SharedWorker vs. Web Locks + BroadcastChannel)
- **`P01`:** Use a same-origin SharedWorker (web/src/state/eventsWorker.ts) owning the single EventSource, wrapped in SharedEventSource implementing EventSourceLike, with a visibility-based direct EventSource fallback when SharedWorker is unavailable.
- **`P02`:** Use Web Locks (navigator.locks.request('sf-sse-leader')) + BroadcastChannel('sf-live-events') so the elected leader tab holds the single EventSource and relays events/status to follower tabs, with zero extra worker bundles.
- **Recommendation:** Adopt P01's SharedWorker approach (refined so the worker itself owns reconnect/backoff and deduplicates auth/reconnect signals), with a fallback for browsers without SharedWorker. navigator.locks is [SecureContext]-only and is undefined over plain HTTP on LAN IPs (which SmartFlows supports via allowedHosts), whereas SharedWorker works on plain HTTP, is allowed by the existing SPA_CSP (script-src 'self'), and avoids leader-tab failover churn when tabs close.

### Browser E2E Tooling & Release Gate (Vitest+Playwright in prepublishOnly vs. @playwright/test outside prepublishOnly)
- **`P01`:** Use Vitest with the playwright library (vitest.browser.config.ts) via pnpm test:browser (which builds first), and include pnpm test:browser in prepublishOnly.
- **`P02`:** Use @playwright/test (playwright.config.ts) via pnpm test:browser, kept separate from both pnpm test and prepublishOnly so offline/headless environments do not require Chromium.
- **Recommendation:** Combine P01's runner choice (Vitest + playwright library) with P02's release-gate boundary (keep pnpm test:browser out of prepublishOnly). Running Playwright inside Vitest avoids maintaining a second TypeScript test runner and cleanly shares in-process startSmartFlowsServer + FakeProvider setup, while keeping it out of prepublishOnly prevents npm publish from failing on headless machines without Chromium binaries or double-building the bundle.
