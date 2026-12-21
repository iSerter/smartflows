# T17: Server integration: manager hosting, new routes, reconcile hooks, boot prune, shutdown

- **Wave:** 5
- **Depends On:** `T08`, `T09`, `T12`, `T16`, `T01`, `T02`
- **Owned Paths:** `src/server/app.ts`, `src/server/githubRoutes.ts`, `src/server/githubRoutes.test.ts`, `src/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/server`

---

## Goal
Wire everything into `smartflows serve` (§3.4 Reconcile, §3.7 endpoint, §3.8 Server and SIGTERM).

## `src/server/githubRoutes.ts` (new)
The module exports `registerGithubRoutes(app, deps)`. Every route sits behind the existing `createApiAuthMiddleware` and the Host/Origin guard.
- **`GET /api/alerts?projectId=[&refresh=1]`**
  - Calls `collectAlertsForProject` (T08) with non-forced detection and **no pruning**.
  - Results are cached per project for 5 minutes in an in-memory map with an injectable clock. `refresh=1` bypasses the cache.
  - Merges in `manager?.getAutomationAlerts(projectId)`, which is always live.
  - Returns `AlertsResponseWire`.
- **`GET /api/github/status?projectId=`** returns `manager?.getStatus()`, or `{ state:'disabled' }` when there is no manager.
- **`POST /api/github/trigger`**
  - Body `TriggerRequest`, validated with zod `.strict()`. It rejects unknown keys such as `actor`.
  - Resolve the project from `projectId` or `repoRoot`, using the registry with a realpath match. If no project is found, return 404 `{rejected:'disabled'}`.
  - If there is no manager or the project is disabled, return 403 `{rejected:'disabled'}`.
  - Responses:
    - `202 { queued:true, slug?, deduplicated }`
    - `403 { rejected:'actor'|'author'|'disabled' }`
    - `422 { rejected:'unattributable' }`
- **`POST /api/github/tasks/:slug/sync?projectId=`** calls `retrySync` and returns 202.
- **`DELETE /api/github/tasks/:slug?projectId=`** calls `removeTask`. It returns 409 with a message when the worktree is dirty.

## `src/server/app.ts`
- Keep the manager variable lazy. After the registry loads, call `createGithubManagerIfNeeded`. It returns null when no project is effectively enabled, in which case there is no transport, no timers and no dirs.
- When a later `PUT /api/config` or `POST /api/projects` enables a project, create the manager on demand.
- **`PUT /api/config`:** map `ConfigValidationError` to 400 `{ error, issues }`, then call `manager.reconcileProject(projectId)` (creating the manager if it is now needed).
- **`POST /api/projects` / `DELETE /api/projects/:id`:** reconcile, or `removeProject`.
- **Broadcast:** subscribe the manager to `broadcast`, using the same function that feeds SSE, via a listener list added to `broadcast`.
- **Boot loop:** for each project, in addition to the existing prune/reap, iterate `validateIndex(...).valid` and call `pruneOrphanedSnapshots(entry.worktreeDir, workRootDir)`. Skip this cheaply when there is no index file.
- **`shutdown()`:** `await manager?.stopAll()` **before** the existing `cancelAllRuns` and server close.
- **Injection for tests:** `createSmartFlowsApp` options gain `githubTransportFactory?`, `githubManagerFactory?` (spy), `hostname?` and `clock?`.
- Only additive API changes.

## `src/index.ts`
Export the public GitHub types and `FakeGhTransport`, if the package exports test utilities today. Otherwise export only the types.

## Tests (`src/server/githubRoutes.test.ts`)
Based on the `server.test.ts` harness: temp repo, injected registry, `FakeProvider`, `FakeGhTransport`.
- **Inert by default:**
  - The manager factory is not called and `/api/github/status` returns `disabled`.
  - No `github/` or `worktrees/` dirs are created and there are zero transport calls.
- **Config:** `PUT /api/config` with enabled and an empty actor list returns 400 with `issues[0].path === 'github.allowedActors'`. A valid enable calls the factory and reports status `polling` (or `standby`).
- **Alerts:** `/api/alerts` is cached, so two calls produce one detection call (spy). `refresh=1` gives two.
- **`/api/github/trigger`:**
  - An `actor` key in the body gives 400.
  - Comment-ID allowlisted gives 202; outsider gives 403; no attribution gives 422.
  - Unauthenticated gives 401, and an unknown Host gives 403.
- **`DELETE` on a dirty worktree** gives 409.
- **Shutdown:** `close()` while the poller is mid-tick resolves in under 1 s.
- **Regression:** the existing `server.test.ts` passes unchanged.
