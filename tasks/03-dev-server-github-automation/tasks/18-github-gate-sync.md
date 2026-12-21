# T15: Gate sync: re-evaluate, fingerprint, commit, push, Draft PR, status upsert, ping

- **Wave:** 3
- **Depends On:** `T03`, `T04`, `T05`, `T06`, `T12`, `T01`, `T02`
- **Owned Paths:** `src/github/sync.ts`, `src/github/sync.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github/sync.test.ts`

---

## Goal
The idempotent gate sync in §3.6 and D05.

## `src/github/sync.ts`
- **`HUMAN_GATE_BADGES = ['NEEDS_CLARIFICATION','WORKBENCH_READY','CONFLICT','MASTER_VERIFIED']`** and **`TERMINAL_BADGES = ['APPROVED','COMPLETED','CANCELLED']`**. Verify the names against `TaskLifecycleBadge` in `src/schemas/wireTypes.ts` and adjust to the real names.
- **`computeSyncFingerprint(status, taskDir)`** returns `sha256(badge|briefSha|clarificationsSha|unansweredCount|activeSuggestionIds|reviewIds|masterSha)`. It hashes file contents where they exist.
- **`class GateSyncer`:** constructor `{ projectId, parentEngine, coords, transport, store, getConfig, onAlert, workbenchBaseUrl: () => string, git?: injectable exec }`.
- **`enqueue(slug)`** uses a per-slug promise queue with coalescing: while a sync is running, at most one pending rerun is kept.
- **`syncNow(slug, { force? })`.** Steps:
  1. **Re-evaluate.** `status = await parentEngine.getTaskStatus(slug)`.
     - If `inFlightRuns.length > 0`, return `skipped:'in-flight'`.
     - A badge outside the gate and terminal sets is skipped. `ERROR` gets no post.
     - Ignore the badge carried by the event.
  2. **Fingerprint.** If `fp === record.lastSyncedFingerprint` and not `force`, it is a no-op.
  3. **Commit.** `commitTaskDirectory({ repoRoot: entry.worktreeDir, taskDir, slug, message: `smartflows(${slug}): ${badge}`, config })`.
     - On a hook error, set stage `push-blocked` and `syncError`, raise a critical automation alert (remediation: run `pnpm install` in the worktree, or fix the hook), upsert the status comment with the blocked variant, and stop.
  4. **Push.** `git -C worktree push <remote> refs/heads/<branch>:refs/heads/<branch>`, with no force and hooks on.
     - A non-fast-forward rejection (stderr match) sets `diverged`, raises an alert, and stops all future pushes for the slug.
     - A pre-push hook failure gives `push-blocked`.
  5. **Draft PR.** At the first gate, when `createDraftPr` is on and there is no `prNumber`:
     - `GET /pulls?head=<owner>:<branch>&state=all`.
     - If none is found, `POST /pulls { draft:true, head: branch, base, title: renderPrTitle, body: renderPrBody }`.
     - Store `prNumber`.
  6. **Status comment upsert.** Do this on the issue, and on the PR when one exists.
     - Use `PATCH` when `statusCommentId` is set; on 404, fall through to recovery.
     - Otherwise recover by scanning the comments for `hasStatusMarker` authored by `ghLogin`, then PATCH. If nothing is found, POST.
     - The deep link comes from `buildDeepLink(workbenchBaseUrl, projectId, slug, badge)`.
  7. **Ping.** If the badge is in `HUMAN_GATE_BADGES` and `lastPingedBadge !== badge`, POST `renderGatePing` once and set `lastPingedBadge`.
  8. **Advance.** Only after every step succeeds, set `lastSyncedFingerprint = fp`, `stage = paused`, or `closed` for terminal badges, and clear `syncError`.
- **Terminal badges:** one final status upsert. There is no PR state change.
- **Locking:** **never call `withTaskLock`** in this module. All mutable sync state goes through `store.update`.
- **404/410 on the issue or PR** sets `githubPostingDisabled` with one alert. Local work continues.

## Tests (temp primary + bare remote, worktree via `ensureTaskWorktree`, `FakeGhTransport`; stub `parentEngine.getTaskStatus`, or use a real delegate task created via `FakeProvider`)
- **First gate:**
  - The commit lands on `smartflows/<slug>` and is pushed to the bare remote. The diff versus base is only under `tasks/<slug>/**`.
  - Exactly one `POST /pulls` with `draft:true`.
  - One status comment and one ping.
- **Second gate with a different badge:** a push, the **same** status comment PATCHed, and a new ping.
- **Same badge with a new review file:** the fingerprint changes, so a push and a PATCH happen with no ping.
- **Re-emit with no changes:** a no-op with zero transport calls.
- **In-flight:** runs in flight cause a skip.
- **Hooks:** a failing `pre-commit` gives `push-blocked`, no push, and an alert. Argv contains no `--no-verify` or `--force`.
- **Diverged:** advancing the remote branch independently leads to `diverged` with no force.
- **Serialization:** two rapid `enqueue` calls produce one serialized sync. A concurrent `withTaskLock(slug)` acquisition during the fake push succeeds immediately.
- **Recovery:** after `statusCommentId` is lost, the marker scan PATCHes the existing comment rather than creating a duplicate.
- **Rendered output:** no `#token=` and no absolute path.
