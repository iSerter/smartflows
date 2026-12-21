# T13: Per-project ETag poller tick with pagination, cold start, and backoff

- **Wave:** 2
- **Depends On:** `T03`, `T04`, `T05`, `T01`, `T02`
- **Owned Paths:** `src/github/poller.ts`, `src/github/poller.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/poller.test.ts`

---

## Goal
Implement the lossless, rate-limit-friendly polling tick in §3.4.

## `src/github/poller.ts`
- **`class ProjectPoller`:** constructor `{ projectId, coords, transport, store: GithubStateStore, getConfig: () => GithubConfig, onQueued: () => void, onAlert: (a: DoctorAlert) => void, clock?, random?, setTimeoutImpl? }`.
- **`start()` / `stop()` / `retune()`:**
  - The `setTimeout` chain uses `pollIntervalSeconds * (1 ± 0.1 jitter)`.
  - The interval is `max(config, X-Poll-Interval)`.
  - Ticks are single-flight.
  - An internal `AbortController` is aborted on `stop()`.
  - `stop()` resolves once the current tick settles.
- **`tickOnce(signal)`** (exported for tests). For each endpoint:
  - **Endpoints:** `issueEvents`: `/repos/{o}/{r}/issues/events?per_page=100`. `issueComments`: `/repos/{o}/{r}/issues/comments?sort=created&direction=desc&per_page=100`. **Exact stable strings** with no `since`. Skip an endpoint whose trigger is null.
  1. Conditional GET page 1 with the stored ETag. On 304, there are no state writes.
  2. On 200, collect page-1 items. If `lastId` is undefined (**cold start**), call `store.update(recordBatch({ newLastId: max(ids), newEtag, seededAt: now, outcomes: [] }))` and ingest nothing.
  3. Otherwise follow `link.next` while every item on the page has `id > lastId`, up to 10 pages total. If the cap is hit without reaching the cursor, raise a `poll-gap` warning alert. Still process what was fetched. Advance the cursor to the max ID seen, and include a `gap` flag in the alert. Never fabricate.
  4. Build candidates through the `triggers.ts` helpers using `newerThanCursor`, then classify.
  5. Make **one** `store.update` per endpoint batch. It records every non-skip classification in `processedTriggers`, creates `issues[n]` for `queued` outcomes, and in the same write sets `lastId = max(id)` and `etag` (the page-1 ETag).
  6. If any outcome was `queued`, call `onQueued()`.
- **Fetch `ghLogin` once** via `GET /user` and store it.
- **Backoff:**
  - 403 or 429, or `x-ratelimit-remaining: 0`: wait until `retry-after` seconds or `x-ratelimit-reset` epoch.
  - Transport or 5xx errors: exponential backoff from 30 s up to a 15 min cap.
  - 401, or an auth failure detected via `transport.authStatus()`: state `auth-error` with a critical alert, retried on the backoff schedule.
  - The ETag is kept throughout.
- **`status()`** returns `{ state, lastPollAt, nextPollAt, backoffUntil, lastError }`.
- **Crash-safety hook for tests:** an optional `beforeCommit?: () => void` called right before the batch write.

## Tests (`FakeGhTransport`, fake clock)
- **ETag:**
  - Poll 1 returns 200 and seeds with no outcomes.
  - Poll 2 sends `If-None-Match` and gets 304, with zero state writes (spy) and request paths byte-identical to poll 1.
- **Cold start:** existing historical label events are not ingested.
- **Ingest:** a new allowlisted label event queues `issues[n]`. An outsider is recorded as `rejected-actor` with no GitHub writes.
- **Pagination:** 250 new items across 3 pages walk back to the cursor. More than 10 pages raises a `poll-gap` alert.
- **Lossless:** `beforeCommit` throws (simulated crash). State is unchanged. A new poller on the same store re-fetches and ingests exactly once.
- **Backoff:** 429 with `retry-after: 120` schedules the next tick at ≥120 s with the ETag preserved. Unparseable output leads to backoff and is never treated as 304.
- **Shutdown:** `stop()` during an in-flight tick aborts it and resolves quickly.
