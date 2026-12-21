# Cross-Review `S01-R01` of Plan Suggestion `S01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `309ffabce580`
- **Sibling Plans Compared:** `S02`

## Executive Summary

S01 presents a thorough, security-conscious design for Phase 2 (`M4A` + `M4B`) with strong multi-host coordination (`pollerHosts` + claim-comment tie-breaker), prompt-injection guardrails (`requireAllowlistedAuthor`, intake rate caps), resilient `gh api --include` parsing, and clean `commitTaskDirectory` extraction. However, it has four MAJOR issues to resolve in the Master Plan: (1) registering issue worktrees as hidden child projects breaks existing `AppShell`/`HomeView`/`Sidebar`/SSE/Settings routing that assumes tasks belong to `activeProjectId` (S02's single-project `resolveTaskLocation(slug)` is markedly cleaner); (2) `/issues/events` and `/issues/comments?sort=created&direction=asc&since=` lack cold-start cursor seeding and break `If-None-Match` 304 caching when `since` shifts; (3) `POST /api/github/trigger` cannot independently verify a label/comment actor by re-fetching only the issue endpoint; and (4) holding `withTaskLock` (15s timeout) across git hooks and network I/O (`git push`/`gh`) will cause lock timeouts and lacks per-slug sync serialization. Minor items include missing `Secure` cookie flag for `tailscale serve` HTTPS, incomplete `gateKey` fingerprinting, missing `includeWorkingTree: false` on issue runs, and citing `FakeCliAgent` instead of `FakeProvider`.

## Findings

### `S01-R01-F01` [MAJOR] Child-project worktree model breaks Web UI navigation, actions, Settings, and SSE routing
- **Category:** `architecture` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 registers each issue worktree as a separate child project (`childProjectId`) in `ProjectsRegistry`, hides child entries from `RepoSwitcher`, aggregates child tasks under `GET /api/tasks?projectId=<parent>`, and links GitHub comments to `#/p/<childProjectId>/t/<slug>`. However, `web/src/app/AppShell.tsx` (lines 129-145, 224-255, 376-393) and `web/src/features/home/HomeView.tsx` assume every task displayed under `activeProjectId` belongs to `activeProjectId` for navigation (`onOpenTask`, `onOpenClarify`), task actions (`handleStartPlanning`, `handleResolveTask`), Sidebar selection, and SSE `liveEventsStore` refresh matching (`ev.projectId === activeProjectId`). Opening `#/p/<childProjectId>/t/<slug>` also switches `activeProjectId` to a hidden child project where navigating to Settings or Home would target the ephemeral worktree instead of the parent repo.
- **Suggested Fix:** Adopt S02's single-project worktree resolution inside `SmartFlowsEngine` (`resolveTaskLocation(slug)` backed by `~/.smartflows/worktrees/<repoId>/index.json`) so all issue tasks live under the parent `projectId`. If child projects are retained, explicitly specify per-task `projectId` threading across `HomeView`, `Sidebar`, and `AppShell`, parent-level SSE fan-out, and redirecting Home/Settings on a child project to `parentId`.

### `S01-R01-F02` [MAJOR] Poller cold-start cursor and `comments?since=` + `If-None-Match` semantics can miss triggers or break 304 caching
- **Category:** `edge-case` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 polls `GET /repos/{o}/{r}/issues/comments?sort=created&direction=asc&since=<cursor>&per_page=100` with `If-None-Match` and `GET /repos/{o}/{r}/issues/events?per_page=100` paginating until `cursors.lastIssueEventId`. Two issues: (1) GitHub's `since` parameter filters by `updated_at` (not `created_at`), and mutating `since=<cursor>` changes the request URL, invalidating the stored ETag; additionally, on cold start (no cursor), `direction=asc` returns the oldest 100 comments in repo history rather than recent ones, risking either missing recent triggers or replaying historical `/smartflows plan` comments. (2) On cold start for `/issues/events` (`lastIssueEventId` undefined), paginating without a cold-start high-water mark would walk the entire repo event history and trigger old labeled issues.
- **Suggested Fix:** Specify explicit cold-start cursor seeding (record current latest event/comment ID and `now` timestamp on first poll without ingesting historical events, or query currently open issues with the trigger label), keep the polled URL stable across idle ticks so `If-None-Match` reliably yields `304 Not Modified`, and handle `since` filtering by `updated_at` with `lastCommentId` + `processedTriggerIds` deduplication.

### `S01-R01-F03` [MAJOR] `POST /api/github/trigger` cannot verify label/comment `actor` by re-fetching only the issue endpoint
- **Category:** `security` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 defines `POST /api/github/trigger` with `{ projectId?, repoRoot?, issueNumber, actor, triggerId }` and states the server "re-fetches the issue via `gh`, applies the same allowlist, dedupe and claim" and "never trusts a body or actor sent from the CLI without re-fetching". However, `GET /repos/o/r/issues/{n}` only returns `issue.user.login` (the issue author), not the actor who applied a label or posted a slash comment. Without also accepting `commentId`/`eventId` and verifying the comment or label event against GitHub's API, the server cannot independently verify `actor`.
- **Suggested Fix:** Add optional `--comment-id <id>` / `--event-id <id>` to `smartflows trigger` and `POST /api/github/trigger`, and verify the triggering actor from `GET /repos/o/r/issues/comments/{commentId}` or `GET /repos/o/r/issues/{n}/events` (in addition to verifying `issue.user.login` when `requireAllowlistedAuthor` is true).

### `S01-R01-F04` [MAJOR] Holding `withTaskLock` across git hooks and network I/O risks 15s lock timeouts and sync races
- **Category:** `concurrency` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 hooks `gateSync.onTaskUpdated` into `app.broadcast()` and runs `commitTaskDirectory` (arbitrary repo git hooks), `git push` (network), `gh pr create` (network), and `gh` comment calls inside `withTaskLock`. In `src/engine/locks.ts` (lines 32-44), `withTaskLock` is a short-lived metadata mutex with a 15s default timeout (`timeoutMs ?? 15_000`). Holding `withTaskLock` across slow hooks and network I/O will time out concurrent engine/UI metadata operations. S01 also omits an explicit `inFlightRuns.length === 0` guard and per-slug async serialization queue in `gateSync`.
- **Suggested Fix:** Do not hold `withTaskLock` across `git commit`/`git push`/`gh` network calls. Serialize gate syncs with a dedicated per-slug async queue/mutex in `gateSync`, guard on `state.inFlightRuns.length === 0`, and only acquire `withTaskLock` briefly if mutating `manifest.json`.

### `S01-R01-F05` [MODERATE] Session cookie lacks `Secure` flag when served over HTTPS via `tailscale serve`
- **Category:** `security` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 recommends `tailscale serve --https=443 http://127.0.0.1:4317` in `docs/dev-guide/dev-server.md` while keeping `src/server/security.ts` unchanged. In `src/server/security.ts` lines 184-193, `issueSessionCookie()` sets `httpOnly: true, sameSite: 'Strict'` but never sets `secure: true` on HTTPS requests.
- **Suggested Fix:** Update `issueSessionCookie()` in `src/server/security.ts` to set `secure: true` when the request is HTTPS (`c.req.url.startsWith('https://')` or `c.req.header('x-forwarded-proto') === 'https'` on an allowed host).

### `S01-R01-F06` [MODERATE] `gateKey` omits suggestion/review counts and misses worktree pushes on same-badge artifact updates
- **Category:** `edge-case` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 defines `gateKey = <badge>:<masterSha|briefSha|clarificationsSha>`. If a task remains in `WORKBENCH_READY` after additional suggestions or cross-reviews are generated in the Workbench (where `briefSha` is unchanged and `masterSha` is still null), `gateKey` does not change, so new artifacts in the worktree would not be pushed to the Draft PR until a badge transition occurs.
- **Suggested Fix:** Include active suggestion count, review count, unanswered clarification count, and `masterSha ?? briefSha` in the gate sync fingerprint (similar to S02's `sha256` fingerprint) so newly produced artifacts are pushed while duplicate re-emissions remain idempotent.

### `S01-R01-F07` [MINOR] Incorrect test-fake symbol name (`FakeCliAgent` instead of `FakeProvider`)
- **Category:** `fact-check` · **Anchor:** `S01 → Existing Repo Primitives to Reuse`
- **Evidence:** S01 cites `FakeCliAgent` in `src/engine/engine.test.ts` (and C10 / Verification Strategy). The actual class imported from `@iserter/cli-agents` in `src/engine/engine.test.ts` (line 5) and `src/server/server.test.ts` (line 5) is `FakeProvider`.
- **Suggested Fix:** Replace references to `FakeCliAgent` with `FakeProvider` from `@iserter/cli-agents`.

### `S01-R01-F08` [MINOR] Explicitly force `includeWorkingTree: false` on GitHub-triggered `runPlanBatch` runs
- **Category:** `safety` · **Anchor:** `S01 → Proposed Architecture & Data Flow`
- **Evidence:** S01 queues `childEngine.runPlanBatch({ slug })` without explicitly setting `includeWorkingTree: false`. Because `config.safety.includeWorkingTreeInSnapshots` defaults to `true`, any untracked files left in the worktree (e.g., from hooks or prior interrupted runs) could be overlaid into `00-context.json` and blind snapshots.
- **Suggested Fix:** Pass `includeWorkingTree: false` explicitly when calling `runPlanBatch` for GitHub-triggered tasks.

## Must-Adopt Ideas

- **`S01-R01-A01` (S01) — Require allowlisted issue author by default (`requireAllowlistedAuthor: true`) plus intake rate/concurrency caps:** Prevents an allowlisted maintainer from accidentally triggering prompt-injected agent runs on an outsider-authored issue by applying a label, and bounds automated subscription quota consumption during unattended operation.
- **`S01-R01-A02` (S01) — Multi-host coordination via `pollerHosts` and lowest-ID claim-comment tie-breaker:** Cleanly handles the MacBook + Linux dev server dual-host scenario: `pollerHosts` prevents redundant polling by default, and lowest-ID claim comments resolve races deterministically if two hosts ever poll the same repo.
- **`S01-R01-A03` (S01) — Parse `gh api --include` status/headers independently of exit code and disable `--cache`:** `gh api` can exit non-zero on non-2xx statuses (and `--cache` interferes with `If-None-Match`), so parsing `--include` output regardless of exit code ensures reliable `304 Not Modified` zero-quota polling and safe error backoff.
- **`S01-R01-A04` (S01) — Extract `commitTaskDirectory()` from `maybeAutoCommitTask()` in `src/engine/gitPolicy.ts`:** Preserves `git.autoCommit: false` unchanged for local MacBook workflows while reusing the exact same hook-respecting, rebase/merge-guarded, `--only`-scoped commit logic inside external issue worktrees.
- **`S01-R01-A05` (S01) — Cached on-demand `GET /api/alerts` endpoint and `systemd` `PATH`/`linger` + `tailscale serve` setup:** Avoids spawning ~6 doctor subprocesses on every UI navigation/SSE refresh while keeping `systemd --user` units working reliably with nvm/volta Node paths and `loginctl enable-linger`.
- **`S01-R01-A06` (S02) — Single-project external worktree resolution inside `SmartFlowsEngine` (`resolveTaskLocation(slug)`):** Keeps external issue worktrees 100% isolated from the primary checkout without fragmenting URLs, SSE events, Sidebar, Home, or Settings across hidden child project IDs.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `FakeCliAgent`/registry exists in `src/engine/engine.test.ts` for zero-token deterministic tests. | **incorrect** | `src/engine/engine.test.ts` line 5 and `src/server/server.test.ts` line 5 import `FakeProvider` from `@iserter/cli-agents` (`import { CliAgentRegistry, FakeProvider, whichBinary } from '@iserter/cli-agents'`); no `FakeCliAgent` symbol exists. |
| `schemas/smartflows.schema.json` has `additionalProperties: false` at the top level and must add a `github` property. | **verified** | Verified in `schemas/smartflows.schema.json` line 167 (`"additionalProperties": false`). |
| `pruneOrphanedSnapshots` in `src/engine/snapshots.ts` deletes directories under `~/.smartflows/work/<repoId>/` whose owner process is gone, so long-lived issue worktrees must live outside `~/.smartflows/work/`. | **verified** | Verified in `src/engine/snapshots.ts` lines 318-377 (`pruneOrphanedSnapshots` removes dirs in `work/<repoId>/` when `.owner-<runId>.json` PID is dead, then runs `git worktree prune`). |
| `src/engine/gitPolicy.ts` has `maybeAutoCommitTask`, `isRebaseOrMergeInProgress`, and `applyTaskGitignorePolicy`, and commits with `git commit --only` without `--no-verify`. | **verified** | Verified in `src/engine/gitPolicy.ts` lines 25-112 (`applyTaskGitignorePolicy`, private `isRebaseOrMergeInProgress`, and `maybeAutoCommitTask` using `git commit --only -m ... -- <relTaskPath>`). |
| `src/server/security.ts` implements `createHostAndOriginGuard`, `createApiAuthMiddleware`, `buildAllowedHostSet`, and `HttpOnly; SameSite=Strict` cookies. | **verified** | Verified in `src/server/security.ts` lines 64-193. Note that `issueSessionCookie` does not currently set `Secure` for HTTPS requests (e.g., behind `tailscale serve --https=443`). |
| `src/engine/configLoader.ts` `runDoctor` already checks `loginExpiresAt` with a 7-day warning and uses `whichBinary`. | **verified** | Verified in `src/engine/configLoader.ts` lines 127-166 (`whichBinary` for git/ffmpeg/ffprobe and 7-day `loginExpiresAt` warning). |
| `web/src/lib/router.ts` uses hash routes `#/p/:projectId/t/:slug[/clarify]`. | **verified** | Verified in `web/src/lib/router.ts` lines 102-129 (`parseRoute` and `formatRoute`). |
| `src/server/projectsRegistry.ts` writes `projects.json` with mode `0600` and `list()` filters out missing paths. | **verified** | Verified in `src/server/projectsRegistry.ts` lines 28-66 (`writeJsonAtomic(..., 0o600)` and `.filter((p) => fs.existsSync(p.path))`). |

## Incompatible Design Forks

### External Worktree Task Discovery & Project Model
- **`S01`:** Register each issue worktree as a hidden child project (`parentId`, `origin`) in `ProjectsRegistry`, instantiate a per-worktree `SmartFlowsEngine` with `configRoot: parentRepoRoot`, aggregate child tasks in `GET /api/tasks?projectId=<parent>`, and link GitHub comments to `#/p/<childProjectId>/t/<slug>`.
- **`S02`:** Keep a single `ProjectEntry` and `SmartFlowsEngine` per repository; track persistent worktrees in `~/.smartflows/worktrees/<repoId>/index.json` via `src/engine/taskWorktrees.ts` and resolve them inside `SmartFlowsEngine.resolveTaskLocation(slug)` so URLs, SSE, Sidebar, Home, and Settings all use the parent `projectId`.
- **Recommendation:** Adopt S02's single-project `resolveTaskLocation(slug)` architecture. It keeps issue tasks 100% isolated in `~/.smartflows/worktrees/<repoId>/<slug>/` while avoiding invasive child-project routing/SSE/Settings/RepoSwitcher edge cases and preventing `projects.json` bloat.

### GitHub Poller Endpoints & Cold-Start Cursor Strategy
- **`S01`:** Poll `GET /repos/{o}/{r}/issues/events?per_page=100` (for `labeled` events with exact `event.actor.login`) plus `GET /repos/{o}/{r}/issues/comments?sort=created&direction=asc&since=<cursor>` with `If-None-Match` ETags.
- **`S02`:** Poll `GET /repos/{o}/{r}/issues?labels={triggerLabel}&state=open&sort=updated&direction=desc` plus `GET /repos/{o}/{r}/issues/comments?sort=updated&direction=desc&per_page=50` with `If-None-Match` ETags.
- **Recommendation:** Use a hybrid: adopt S01's `/issues/events` endpoint so label triggers verify the actual labeler (`event.actor.login`) rather than only `issue.user.login`, but enforce S02's stable-URL ETag discipline and explicit cold-start cursor seeding so idle polls reliably return `304 Not Modified` and historical repo events are never replayed.

### Gate Status Comments: Per-Gate Comments vs. Single Rolling PATCH Comment
- **`S01`:** Post a new concise comment per distinct `gateKey` (deduped via `<!-- smartflows:gate key=<gateKey> -->` marker scan) on the issue and PR whenever a human gate is reached.
- **`S02`:** Create one status comment per task (`<!-- smartflows:status:<slug> -->`) and `PATCH` it in place on subsequent gate transitions.
- **Recommendation:** Adopt S01's per-gate comment model for human-attention gates (or combine a rolling `PATCH`ed PR status summary with a new Issue comment per human gate). On GitHub, `PATCH`ing an existing comment does not send notifications, so a new marker-deduped comment is needed to alert the user when a run pauses at `NEEDS_CLARIFICATION`, `CONFLICT`, or `MASTER_VERIFIED`.

### Web UI Auth Alerts Data Fetching & Caching
- **`S01`:** Expose a dedicated lightweight `GET /api/alerts?projectId` endpoint with a 5-minute server-side cache, computed on demand only, feeding `HomeView.tsx`.
- **`S02`:** Call `GET /api/doctor?usage=false` non-blockingly from `useProjectData` to feed both `HomeView.tsx` and `DoctorTab.tsx`.
- **Recommendation:** Adopt S01's cached `GET /api/alerts` endpoint (sharing the same `collectAuthAlerts()` helper as `runDoctor`). Calling `runDoctor` (`registry.detectAll({ force: true })` + `pruneOrphanedSnapshots` + `gh auth status`) on every project switch or SSE background refresh would repeatedly spawn multiple subprocesses.

### smartflows trigger CLI Exit Code Contract
- **`S01`:** Use distinct exit codes: `0` (queued or already processed), `2` (server offline or token missing), `3` (rejected by allowlist or feature disabled). Never exit `42`.
- **`S02`:** Exit `0` when queued/deduplicated and exit `1` when server is offline or on error.
- **Recommendation:** Adopt S01's distinct exit codes (`0` / `2` / `3`) so RelayRunner or self-hosted Actions wrappers can distinguish retryable/fallback-worthy server-offline conditions (`2`) from permanent policy rejections (`3`).
