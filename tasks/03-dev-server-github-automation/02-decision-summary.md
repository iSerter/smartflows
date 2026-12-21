# Decision Summary: `03-dev-server-github-automation` (Revision v1)

- **Updated At:** 2026-12-21T09:56:54.882Z
- **Master Plan:** `02-master-plan.md` (`0d5c5b9b8b41`)
- **Lineage:** 2 active suggestion(s), 2 cross-review(s), 0 master review(s)
- **Ledger Accounting:** 25 adopted · 0 rejected · 0 superseded by human note

## Executive Digest

The master plan combines S01 and S02 into one opt-in Phase 2 design. All 25 required findings are adopted; none are rejected.

The hardest call was the worktree-hosting fork (S01-R01-A06/F01 vs. S02-R01-F05). The plan resolves it with a parent-project facade: `resolveTaskLocation(slug)` sends each per-slug call to a delegate `SmartFlowsEngine` whose `repoRoot` is the worktree and whose new `configRoot` option reads the parent's `smartflows.json`. This keeps a single `projectId` across the UI, URLs and SSE. It avoids threading `repoRoot` through about 20 engine call sites, and boot and doctor also prune snapshots for indexed worktrees.

Other key choices:
- **Triggers:** labels come from `/issues/events` using `event.actor`, and `requireAllowlistedAuthor` defaults to true.
- **Lossless polling:** idle polls use stable ETag URLs with no `since`. Cursors are monotonic IDs, seeded on cold start. Pagination walks back to the cursor, and the ETag and cursor are saved in the same write that records the triggers.
- **Multiple hosts:** `pollerHosts`, plus a claim comment where the lowest ID wins. Only claims written by the authenticated `ghLogin` count.
- **Spend caps:** `maxIntakesPerHour` and `maxConcurrentIssueTasks`.
- **`/api/github/trigger`:** accepts only IDs and re-derives the actor from GitHub.
- **Gate sync:** runs in a per-slug queue and never holds `withTaskLock`. A fingerprint makes it idempotent. One status comment is upserted, and a new ping is posted only when the badge changes.
- **Commits:** `commitTaskDirectory()` is extracted from `maybeAutoCommitTask`, and the rebase/merge check uses the worktree's own git dir.
- **`gh` transport:** parses `--include` output whatever the exit code, with no `--cache`.
- **Dev server:** a cached `GET /api/alerts`, a `Secure` cookie over HTTPS, and a systemd unit that captures `PATH` and is documented with linger and `tailscale serve`.

## Core Decisions

- **D01 — Hosting and UI surfacing of issue worktree tasks:** A parent-project facade: the parent SmartFlowsEngine.resolveTaskLocation(slug) sends per-slug calls to lazily cached delegate engines (repoRoot = worktree, configRoot = parent). Tasks, SSE and deep links all use the parent projectId, and no child projects are registered. — This keeps a single UI identity (fixes S01-R01-F01) without touching internal call sites that assume one repoRoot or misplacing snapshots (fixes S02-R01-F05). _([S01-R01, S02-R01])_
- **D02 — Trigger sources and actor attribution:** Label triggers come from /issues/events (event.actor) and slash triggers from /issues/comments (comment.user). Both polls use stable desc-sorted URLs with no since parameter and monotonic ID cursors seeded on cold start. requireAllowlistedAuthor defaults to true. — Only the events feed attributes who applied a label. Stable URLs keep idle polls at 304, and ID cursors with cold-start seeding avoid both lost triggers and replaying history. _([S01-R01, S02-R01])_
- **D03 — Durability ordering and mutable state location:** A host-local 0600 state file holds ETags, cursors, processed triggers and per-issue sync state. Each batch is one atomic write of outcomes, cursor and ETag. The committed data/00-github-intake.json is immutable provenance. — Intake becomes lossless and crash-safe, and committed artifacts are not dirtied after each commit. _([S02-R01])_
- **D04 — Multi-host coordination:** A pollerHosts hostname allowlist is the primary control. The tie-breaker is a claim comment where the lowest ID among those authored by ghLogin wins, and each host uses a random instanceId. — The brief requires the feature to work on both a MacBook and a Linux server. Without coordination, the two would create duplicate tasks and PRs. _([S01-R01, S02-R01])_
- **D05 — Gate comment strategy:** One upserted status comment per slug, PATCHed on later gates, plus one new short ping comment when the badge changes into a human-action gate. Sync is idempotent through a fingerprint. — Upserting keeps threads quiet, but PATCHed comments do not notify anyone. Pinging on badge changes keeps attention notifications working. _([S01-R01, S02-R01])_
- **D06 — smartflows trigger contract:** The CLI and endpoint accept IDs only (issue, commentId or eventId) and the server re-derives the actor. Exit codes: 0 queued or deduplicated, 2 offline, 3 rejected, 1 error. Never 42. — The trigger path cannot bypass the allowlist, and RelayRunner can tell a retryable offline server apart from a policy rejection. _([S01-R01, S02-R01])_
- **D07 — Web UI alert data source:** A dedicated GET /api/alerts serves collectAuthAlerts results cached for 5 minutes (no forced detection, no pruning) plus live automation alerts. The Doctor tab keeps using the full /api/doctor. — runDoctor force-detects every provider and prunes snapshots, which is too heavy and has too many side effects to run on Home loads. _([S01-R01, S02-R01])_
- **D08 — Config validation strategy:** GithubConfigBaseSchema is a plain object schema, made .partial() for the raw config. The safety rule makes saves fail with a 400. On load, an unsafe config is treated as disabled and raises a critical alert. The JSON Schema mirrors the rule with if/then. — This compiles on zod 3, and a hand-edited config can never lock a user out of the local workflow. _([S02-R01])_
