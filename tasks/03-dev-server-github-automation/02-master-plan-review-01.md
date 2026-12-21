# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `0d5c5b9b8b41`

## Summary

Approved Master Plan Review M-R01 (sufficiency). The master plan in 02-master-plan.md is concrete, internally consistent, aligned with existing repository primitives, and ready for deterministic task decomposition with zero blocker or major issues. All 10 spot-checked adopted ledger entries from data/02-ledger.json are substantively present under their cited headings.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Data contracts and schemas are concrete with zero hand-waving | PASS | Config schema (GithubConfigBaseSchema + zod 3 partial pattern + JSON Schema if/then parity), GhTransport request/response interfaces, host-local state JSON, worktree index JSON, immutable data/00-github-intake.json provenance, DoctorAlert/origin wire types, all REST endpoints/status codes, and CLI exit codes (0/1/2/3, never 42) are fully specified. |
| File paths and existing repo integration points are accurate and verified | PASS | All new modules under src/github/, src/engine/taskWorktrees.ts, src/engine/headless.ts, web/src/features/settings/GitHubTab.tsx, contrib/, and docs/dev-guide/ are explicitly named, and every referenced existing file/symbol matches the repository in 00-context.json. |
| Error handling, crash recovery, and edge cases are completely specified | PASS | Covers single-atomic-write batch durability, stage-ordered intake resume, Link pagination up to 10 pages with poll-gap alert, cold-start seeding, 304/403/429/404/410/network backoff, hook failures (push-blocked), non-fast-forward (diverged), unsafe config load-time fallback, dirty-checkout isolation, and dirty-worktree removal refusal. |
| Concurrency, locking, and multi-host coordination are deterministic and race-free | PASS | Single-flight per-project poll ticks, in-process mutex for host-local state, per-slug promise queue for gate sync without holding withTaskLock across git/network I/O, pollerHosts standby plus lowest-ID ghLogin-authored claim tie-breaker, owner/repo deduplication across duplicate registrations, and SIGTERM shutdown coordination are all clearly defined. |
| Verification strategy is concrete, deterministic, and zero-token | PASS | Specifies targeted unit tests, 14 concrete integration tests using FakeGhTransport + FakeProvider + local bare remote, web UI tests, and the pnpm typecheck && pnpm test && pnpm build gate. |
| Ledger adoption spot-check passes with substantive prose under each cited heading | PASS | Sampled 10 adopted entries across S01-R01 and S02-R01 (both must_adopt and finding); every entry is substantively implemented under its cited targetHeading in 02-master-plan.md. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `S01-R01-A01` | `### 3.5 Intake Worker (S01-R01-A01, A02, S02-R01-A08, A09, F11)` | YES | Verified in §3.1 and §3.5: requireAllowlistedAuthor (default true), maxIntakesPerHour (4), and maxConcurrentIssueTasks (1) are configured and enforced in Intake Worker steps 0 and 1 (GET /issues/{n} author check -> silent rejected-author + local info alert; cap overflow stays queued with one status note). |
| `S01-R01-A03` | `### 3.3 Module Layout (`src/github/`)` | YES | Verified in §3.3: GhCliTransport invokes execFile('gh', ['api', '--include', ...]) with no shell, no --cache, and no --paginate; parses status/headers regardless of exit code and treats unparseable output as a transport error (never 304). |
| `S01-R01-A04` | `### 3.6 Gate Sync (S02-R01-A03, S02-R01-A04, S01-R01-F04, S02-R01-A10, S01-R01-A04)` | YES | Verified in §3.6: commitTaskDirectory() is extracted from maybeAutoCommitTask() in src/engine/gitPolicy.ts with --only scoping and hooks enabled, leaving maybeAutoCommitTask() gated on config.git.autoCommit with a regression test. |
| `S01-R01-A05` | `### 3.8 `M4A`: Doctor, Alerts & Deployment (S01-R01-A05, S02-R01-A05)` | YES | Verified in §3.8: GET /api/alerts?projectId=[&refresh=1] caches collectAuthAlerts() for 5 minutes with no pruning and merges live automation alerts; --print-systemd-unit captures PATH; dev-server-tailscale.md documents loginctl enable-linger and tailscale serve HTTPS. |
| `S01-R01-A06` | `### 3.2 Task Location: Parent-Project Facade over Per-Worktree Delegate Engines (S01-R01-A06, F01, S02-R01-F05, S02-R01-A01)` | YES | Verified in §3.2: SmartFlowsEngine.resolveTaskLocation(slug) dispatches public per-slug methods to lazily cached per-worktree delegate engines (repoRoot = worktreeDir, configRoot = parent.repoRoot) while keeping a single parent projectId across UI, URLs, and SSE with ProjectsRegistry unchanged. |
| `S01-R01-F03` | `### 3.7 `smartflows trigger` & RelayRunner (S02-R01-A02, S01-R01-F03)` | YES | Verified in §3.7: POST /api/github/trigger accepts only IDs (no actor/body), verifies actor via GET /issues/comments/{id}, GET /issues/events/{id}, or paginated GET /issues/{n}/events, and returns 422 when actor cannot be attributed. |
| `S01-R01-F04` | `### 3.6 Gate Sync (S02-R01-A03, S02-R01-A04, S01-R01-F04, S02-R01-A10, S01-R01-A04)` | YES | Verified in §3.6: Gate Sync runs in an in-memory per-slug promise queue, never holds withTaskLock across hooks/push/gh calls, re-evaluates getTaskStatus(slug) requiring inFlightRuns.length === 0, and stores mutable sync state in the host-local state file. |
| `S02-R01-A03` | `### 3.6 Gate Sync (S02-R01-A03, S02-R01-A04, S01-R01-F04, S02-R01-A10, S01-R01-A04)` | YES | Verified in §3.6: Computes a sha256 fingerprint over badge and artifact SHAs/IDs, upserts a single status comment carrying <!-- smartflows:status:<slug> --> (PATCH when present, marker scan recovery on state loss), posts a short ping only when lastPingedBadge !== badge, and advances lastSyncedFingerprint only after success. |
| `S02-R01-A05` | `### 3.8 `M4A`: Doctor, Alerts & Deployment (S01-R01-A05, S02-R01-A05)` | YES | Verified in §3.8: issueSessionCookie sets secure: true when request URL is https: or X-Forwarded-Proto: https arrives from a loopback peer, preserving HttpOnly; SameSite=Strict and leaving plain-HTTP localhost unaffected. |
| `S02-R01-A07` | `### 3.4 Host-Local State & Polling (S02-R01-F01/F02/F03, S01-R01-F02, S02-R01-A06/A07)` | YES | Verified in §3.4: Stable desc-sorted URLs with no since parameter; follows Link rel=next back to id <= lastId up to 10 pages (poll-gap alert on cap); writes processedTriggers, queued issue records, cursor, and ETag in a single atomic write per batch. |

## Blocking Issues

_None._

## Non-Blocking Notes

- In src/server/app.ts, shutdown() is currently synchronous while startSmartFlowsServer().close() returns Promise<void>; make shutdown() async (or await githubManager.stopAll() inside close()) so graceful SIGTERM awaits in-progress state writes up to 5s before closing the HTTP server.
- In src/engine/gitPolicy.ts, maybeAutoCommitTask() currently accepts tasksDir (relative) + slug rather than taskDir; keep tasksDir + slug on commitTaskDirectory() (computing taskDir internally for applyTaskGitignorePolicy) so the wrapper stays clean. Note also that isRebaseOrMergeInProgress() already uses `git rev-parse --git-dir`, so it only needs unit-test coverage for worktrees.
- TaskLifecycleBadge in src/schemas/wireTypes.ts does not define an 'ERROR' badge; because Gate Sync (§3.6) explicitly allowlists the 4 human-gate badges and 3 terminal badges, failed runs naturally do not post to GitHub.
- Minor editorial note: Verification test #12 mentions a 'sixth trigger within an hour' while the default maxIntakesPerHour in §3.1 is 4; the test should either configure maxIntakesPerHour: 5 or assert on the 5th trigger.
