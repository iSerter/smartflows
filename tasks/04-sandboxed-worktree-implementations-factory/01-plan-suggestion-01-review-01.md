# Cross-Review `S01-R01` of Plan Suggestion `S01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `8966a2793899`
- **Sibling Plans Compared:** `S02`

## Executive Summary

Plan Suggestion S01 is deeply grounded in the actual SmartFlows codebase: every concrete repo claim we checked (pruneOrphanedSnapshots, evaluateCommandConflict fallthrough, verifyLedger code-mode default: break, doOwnedPathsOverlap coarseness, GateSyncer in-flight skip, findings.ts bucket bug, and existing /api/tasks/:slug routes) is verified. Its core architecture—git-ref-backed disposable worktrees, never running builder-authored code on the host (including reviewers and hooks), exact diff auditing with protected/forbidden path classes, CAS landing with patch-id carryover, and amend-mode split on PLAN_INVALIDATED—is significantly stronger on security and crash recovery than sibling S02. The main gaps to address in the Master Plan are: specifying the synthetic base-tree HEAD for the throwaway guest .git, clarifying host-vs-sandbox pre-push/commitTaskDirectory hook handling, adding an IMPLEMENTING badge/stage for the Web UI LifecycleStepper, filling in Linux-in-Tart details (tart-guest-agent, VirtioFS UIDs, host proxy routing), avoiding manifest.json bloat, and adopting S02's implementation.enabled config pattern.

## Findings

### `S01-R01-F01` [MAJOR] Underspecified host-vs-sandbox pre-push and commitTaskDirectory hook redirection
- **Category:** `security` · **Anchor:** `S01 → Security & Policy Guardrails`
- **Evidence:** S01 proposes running pre-push hooks inside the sandbox and having the host push use a SmartFlows hook that verifies a recorded pass for that exact SHA, extending the same path to commitTaskDirectory in GitHub worktrees. However, overriding core.hooksPath on the host can bypass host/global security hooks (e.g. secret scanners), breaks pre-push hooks that require remote network access unavailable in the networkless sandbox, and S01 does not specify how synchronous commitTaskDirectory (src/engine/gitPolicy.ts) inside GateSyncer.syncNow would invoke an async sandboxed commit.
- **Suggested Fix:** Explicitly separate builder-code commits (sandboxed hooks + host git commit-tree) from GateSyncer's tasks/<slug>-only commits and git push. Specify the exact hook-verification mechanism (core.hooksPath shim vs repo hook policy), document how host-level global hooks are preserved, and define a clear hook-blocked pause when a pre-push hook requires network access.

### `S01-R01-F02` [MAJOR] Missing IMPLEMENTING badge/stage causes LifecycleStepper regression during builds
- **Category:** `architecture` · **Anchor:** `S01 → 11. Locks, states and badges`
- **Evidence:** S01 adds IMPLEMENTATION_PAUSED, PLAN_INVALIDATED, and READY_TO_MERGE to TaskLifecycleBadge, omitting an IMPLEMENTING badge. In web/src/model/taskPresentation.ts:44-50 and 390-440, RUNNING maps to stage: 'plans' and LifecycleStageId only has 5 stages (brief, clarify, plans, master, approved). Reusing RUNNING during implement causes the LifecycleStepper to jump backwards from Approved & Split to Plans & Reviews and hides implementation state in HomeView.
- **Suggested Fix:** Add an 'implement' stage to LifecycleStageId and either add an IMPLEMENTING badge (as in S02) or explicitly branch deriveLifecycleStages() and deriveNextAction() on inFlightRuns containing command === 'implement' and implementation artifact state.

### `S01-R01-F03` [MAJOR] Linux-in-Tart guest lacks tart-guest-agent, VirtioFS UID, and host-proxy routing specifics
- **Category:** `sandbox` · **Anchor:** `S01 → 10. Sandbox abstraction`
- **Evidence:** S01 chooses a Linux guest VM inside Tart on macOS, but omits two Linux-guest-specific Tart mechanics: (1) tart exec requires tart-guest-agent running inside the Linux guest image, and (2) VirtioFS mounts on Linux guests frequently hit UID/GID permission mismatches when a non-root guest user writes to host-owned worktree files. Networking routing from a Linux Tart guest to a host-side egress proxy is also left unspecified.
- **Suggested Fix:** Add tart-guest-agent provisioning, VirtioFS UID/GID permission reconciliation, and Linux-guest-to-host-proxy networking (gateway IP + firewall/softnet rules) as explicit deliverables of the Slice-0 spike and contrib/sandbox/ Tart recipe.

### `S01-R01-F04` [MAJOR] Throwaway guest .git must contain a synthetic base-tree HEAD commit for git/hooks to work
- **Category:** `correctness` · **Anchor:** `S01 → Security & Policy Guardrails`
- **Evidence:** S01 states that host .git is never mounted and the guest receives a throwaway repository bind-mounted over .git. If that throwaway repo does not have a committed HEAD matching the exact task base tree, standard tools run inside the sandbox (git status, git diff, lint-staged, pre-commit hooks, vitest --changed, and vendor CLIs) will treat the entire repo as untracked or fail when diffing against HEAD.
- **Suggested Fix:** Specify that the throwaway guest .git is initialized with a single synthetic root commit matching the task's base tree (HEAD), with no remotes, no parent history, and no pointers to the host's .git directory, so git diff/status and repo commit hooks work accurately in isolation.

### `S01-R01-F05` [MODERATE] GitHub-mode worktree landing and GateSyncer commit ordering needs explicit serialization
- **Category:** `concurrency` · **Anchor:** `S01 → 4. Git model`
- **Evidence:** In GitHub mode, smartflows/<slug> is checked out in the Phase 2 task worktree (~/.smartflows/worktrees/<repoId>/<slug>), where GateSyncer commits tasks/<slug>/ artifacts alongside built code. While builder diffs under tasksDir are rejected, uncommitted tasks/<slug>/data/04-implementation/* files in the Phase 2 worktree or a concurrent GateSyncer run can still interfere with landing's git merge --ff-only or index state unless strictly ordered under the landing mutex.
- **Suggested Fix:** Specify the exact GitHub-mode landing sequence under the per-slug landing mutex: verify clean index outside tasksDir, advance the branch safely, write the landing record, and then trigger GateSyncer's milestone commit/push before releasing the mutex.

### `S01-R01-F06` [MODERATE] Undefined implementation block in plan presets causes Settings UI friction and surprising quick-build fallback
- **Category:** `architecture` · **Anchor:** `S01 → 2. Configuration`
- **Evidence:** Leaving implementation undefined on plan-standard/plan-deep and defaulting partial "implementation": {} overrides to quick-build diverges from the existing github.enabled pattern in src/schemas/config.ts and src/schemas/presets.ts. It forces Settings UI special-casing for undefined and creates surprising behavior if a user on plan-deep sets only implementation.checks and silently loses the security pass by inheriting quick-build.
- **Suggested Fix:** Adopt an explicit implementation.enabled boolean (false in plan-standard/plan-deep, true in full-factory/quick-build) with populated defaults in EffectiveSmartFlowsConfig, or explicitly document preset inheritance (e.g. plan-deep inheriting full-factory implementation defaults rather than quick-build).

### `S01-R01-F07` [MODERATE] Indexing every write-once attempt in manifest.json bloats task list payloads and lock contention
- **Category:** `performance` · **Anchor:** `S01 → 3. Canonical artifacts`
- **Evidence:** S01 indexes every write-once build/check/review/ledger/landing file by path and SHA-256 inside manifest.json. For a 20-task DAG with repair and review rounds, this adds 150-250+ entries to manifest.json, which is parsed on every GET /api/tasks list request (src/server/app.ts:431) and rewritten under task.lock on every attempt.
- **Suggested Fix:** Store only a lightweight implementation summary or pointer in manifest.json and keep the per-attempt file index inside data/04-implementation/index.json (read on demand by GET /api/tasks/:slug/implementation and evaluateImplementationState).

### `S01-R01-F08` [MINOR] Ambiguous checkpoint-resume vs fresh-rebuild semantics for --task and --wave flags
- **Category:** `dx` · **Anchor:** `S01 → 12. CLI, API and Web UI`
- **Evidence:** S01 specifies that --wave and --task refuse to run if dependencies are not landed, but does not define whether re-running implement --task T03 on a paused task resumes from its latest checkpoint ref or resets to the integration tip, nor how --resume interacts with --task/--wave.
- **Suggested Fix:** Specify that implement --task <TXX> resumes from the latest checkpoint by default (preserving unlanded repair/review progress) and optionally add a --fresh flag to discard unlanded checkpoints and rebuild that task from the current integration tip.

## Must-Adopt Ideas

- **`S01-R01-A01` (S01) — Git-ref-backed checkpoints and write-once records with disposable worktrees:** Because pruneOrphanedSnapshots() (src/engine/snapshots.ts) deletes dead-PID directories in ~/.smartflows/work/<repoId>/ on serve boot and doctor, durable implementation state must live in git checkpoint refs and write-once JSON records rather than surviving worktree directories.
- **`S01-R01-A02` (S01) — Host never executes builder-authored code (unmounted .git, clean-tree checks, sandboxed reviewers):** Never mounting the host .git directory prevents hook/config escape; running checks on a clean checkout of the captured tree catches ignored-file false passes; and running reviewers inside the sandbox prevents prompt-injected .claude/settings.json or .mcp.json hooks from executing on the host.
- **`S01-R01-A03` (S01) — Exact glob diff auditor with Protected and Forbidden path classes:** doOwnedPathsOverlap() is too coarse for diff enforcement. Auditing git diff --raw -z --no-renames with an exact glob matcher, banning tasksDir/.git/submodules/escaping symlinks, and gating sensitive CI/agent config files (.github/workflows/**, .husky/**, .claude/**, etc.) behind human acknowledgement closes major supply-chain and scope escapes.
- **`S01-R01-A04` (S01) — Immutable landed tasks and amend-mode split after PLAN_INVALIDATED:** Validating landed tasks by (landing record, taskSpecSha256 excluding wave/dependsOn, git ancestry) and running split in amend mode splicing landed nodes byte-for-byte prevents PLAN_INVALIDATED revisions from wiping or rebuilding verified waves.
- **`S01-R01-A05` (S01) — Strict code LedgerVerifier hardening, explicit conflict matrix rows, and findings.ts plan_invalidated bucket:** Closes verified repo gaps: remove default: break in verifyLedger(targetKind: 'code') and verify citedFile against the target tree; add explicit implement/check rows to evaluateCommandConflict(); and add a dedicated plan_invalidated bucket in web/src/model/findings.ts.
- **`S01-R01-A06` (S01) — CAS branch landing with crash-recovery commit trailers and patch-id review carryover:** Advancing smartflows/<slug> via CAS git update-ref, recovering crash windows via SmartFlows-Task/SmartFlows-Build commit trailers, and carrying over review approval across rebases only when git patch-id --stable is unchanged guarantees idempotent, sound landing.
- **`S01-R01-A07` (S01) — Per-phase sandbox sessions, strict credential hygiene, and Slice-0 dependency spike:** Isolating setup (no creds, setupAllowedHosts), build (single provider cred), hooks/checks (no creds, no network), and review (reviewer cred, RO worktree)—while stripping refresh tokens where possible, filtering OpenCode entries, and verifying cli-agents overrides in Slice 0—minimizes credential blast radius and de-risks external dependencies early.
- **`S01-R01-A08` (S02) — Explicit implementation.enabled config flag and IMPLEMENTING lifecycle badge/stage:** Mirroring github.enabled in EffectiveSmartFlowsConfig and adding an IMPLEMENTING badge/stage keeps SettingsView, LifecycleStepper, and HomeView clean without undefined config special-casing or collapsing builds into planning's RUNNING state.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| pruneOrphanedSnapshots (src/engine/snapshots.ts) deletes any directory in work/<repoId>/ whose owner process is dead, and runs on serve boot and doctor. | **verified** | Verified in src/engine/snapshots.ts:331-376 (iterates repoWorkDir directories, checks .owner-<runId>.json via isProcessOwnerAlive, and rmSyncs dead directories) and src/server/app.ts:248-262 (called on startup for every project and indexed worktree). |
| evaluateCommandConflict (src/engine/locks.ts) ends in 'allow' for unknown commands when starting approve, split, or review-master. | **verified** | Verified in src/engine/locks.ts:109-189: each branch checks specific running commands and falls through to return { decision: 'allow', warnings } at line 188, so adding 'implement' to CommandKindSchema without explicit rows would allow split/approve/review-master to race it. |
| verifyLedger (src/engine/ledgerVerifier.ts) with targetKind: 'code' has default: break, allowing plan resolutions unchecked, and 'fixed' accepts a nonexistent file. | **verified** | Verified in src/engine/ledgerVerifier.ts:295-320: case 'fixed' only checks !entry.citedFile && !entry.citedTest (no existence check), and default: break silently ignores plan-only resolutions like 'adopted'. |
| doOwnedPathsOverlap (src/engine/taskGraph.ts) reduces src/**/*.test.ts to src and does not match src/foobar.ts against src/foo*. | **verified** | Verified in src/engine/taskGraph.ts:3-36: normalizePathPrefix strips /**.* and *.*, turning src/**/*.test.ts into src, and for src/foo* produces aBase='src/foo' where bRaw.startsWith('src/foo/') is false for src/foobar.ts. |
| GateSyncer.syncNow (src/github/sync.ts) returns early while any run is in flight, and SPLIT_COMPLETE is in TERMINAL_BADGES. | **verified** | Verified in src/github/sync.ts:25-30 (TERMINAL_BADGES includes 'SPLIT_COMPLETE') and lines 331-333 (returns { synced: false, skipped: 'in-flight' } when status.state.inFlightRuns.length > 0). |
| workflows.ts exceeds 3,100 lines. | **verified** | Verified: src/engine/workflows.ts is 3,183 lines long. |
| web/src/model/findings.ts counts any unknown resolution as rejected, so plan_invalidated needs its own bucket. | **verified** | Verified in web/src/model/findings.ts:127-134: summarizeFindings() checks 'open', 'adopted'\|'fixed', 'superseded_by_human_note', and falls into else rejectedCount++. |
| TASK_BADGE_PRESENTATION is an exhaustive Record over TaskLifecycleBadge. | **verified** | Verified in web/src/model/taskPresentation.ts:31: export const TASK_BADGE_PRESENTATION: Record<TaskLifecycleBadge, BadgePresentation>. |
| The existing server 'cancel' action marks a whole task CANCELLED, and existing routes use /api/tasks/:slug/.... | **verified** | Verified in src/server/app.ts:471, 697, and 770-776: routes are /api/tasks/:slug and /api/tasks/:slug/actions/:action, where action === 'cancel' calls engine.setTaskResolution({ slug, status: 'CANCELLED' }). |
| package.json 'files' does not yet include contrib/sandbox. | **verified** | Verified in package.json:41-47: files is ["dist", "schemas", ".agents/skills/smartflows/SKILL.md", "README.md", "LICENSE"]. |
| @iserter/cli-agents CliAgentRegistry supports provider overrides for real IDs, mode: 'write' + jsonSchema works for all 4 CLIs, vendor CLIs honor HTTPS_PROXY, and Tart supports Linux guest exec/RO mounts/restricted networking. | **unverified** | Correctly marked by S01 as unverified assumptions requiring a Slice-0 spike because node_modules is absent from the workspace and Tart is not probed here. |

## Incompatible Design Forks

### Durable implementation state & local worktree lifecycle
- **`S01`:** Disposable detached worktrees paired with private git checkpoint refs (refs/smartflows/<slug>/<TXX>/build-NN), write-once JSON records under data/04-implementation/, and host-side CAS git update-ref in local mode (no persistent local integration worktree).
- **`S02`:** Persistent integration worktree under ~/.smartflows/worktrees/<repoId>/<slug> for both local and GitHub modes, plus a single mutable data/impl/state.json and ephemeral builder worktrees under ~/.smartflows/work/<repoId>/<runId>/.
- **Recommendation:** Adopt S01's git-ref-backed checkpoints, write-once attempt records, and CAS git update-ref in local mode. It naturally survives pruneOrphanedSnapshots() on serve boot/doctor, avoids leaving long-lived extra checkouts on local MacBooks, and eliminates crash-corruption windows on a single mutable state.json. Keep manifest.json lightweight by indexing attempts inside data/04-implementation/ instead of bloating manifest.json.

### Code reviewer & git hook execution boundary
- **`S01`:** Run builders, setup, hooks, checks, AND read-only code/integration reviewers inside the sandbox via a bundled guest runner script (src/sandbox/guest/runner.ts), never mounting the host .git directory.
- **`S02`:** Run setup, builder CLI, and deterministic checks inside the sandbox via direct docker exec / tart exec argv calls, while running codeReviewPasses[] and integrationReviewPasses[] in mode: 'read-only' directly on the host against the task worktree.
- **Recommendation:** Adopt S01's sandboxed execution for reviewers and unmounted host .git (with a synthetic single-commit guest .git at baseSha). A prompt-injected builder can write project-level agent config (.claude/settings.json, .mcp.json) or git hooks that a host-side reviewer CLI or host git command could execute despite read-only tool flags. Validate the guest-runner + CliAgentRegistry override seam in Slice 0.

### Tart VM guest OS on macOS
- **`S01`:** Use a Linux guest VM image inside Tart on macOS, sharing the toolchain recipe with Docker and avoiding Apple's 2-concurrent-macOS-VM limit (deferring Xcode/macOS-only builds).
- **`S02`:** Provision a macOS Tart VM image using Homebrew (contrib/sandbox/tart/build-tart-image.sh).
- **Recommendation:** Adopt S01's Linux guest VM as the default Tart base image for higher concurrency, faster startup, and a unified toolchain recipe with Docker, while keeping sandbox.image user-configurable so teams needing Xcode/macOS-native builds can supply a custom macOS Tart image. Ensure tart-guest-agent and VirtioFS UID/permission mapping are verified in Slice 0.

### Default hotFiles patterns
- **`S01`:** Default hotFiles to package.json, **/package.json, pnpm-lock.yaml, package-lock.json, and yarn.lock only, requiring repos to explicitly opt in to barrel exports or generated schemas.
- **`S02`:** Include **/index.ts and schemas/*.json in the default hotFiles list alongside package/lockfiles.
- **Recommendation:** Adopt S01's conservative default hotFiles list (package manifests and lockfiles only). A blanket **/index.ts default risks letting arbitrary parallel tasks bypass ownedPaths scoping on barrel files; repos with shared barrels or generated schemas should opt them in explicitly via implementation.integration.hotFiles.

### Server HTTP API route topology
- **`S01`:** Extend the existing src/server/app.ts route topology: POST /api/tasks/:slug/actions/:action (implement, check, stop-implementation, dismiss-escalation, etc.) and GET /api/tasks/:slug/implementation (with projectId in query/body).
- **`S02`:** Introduce a new nested route prefix: POST /api/projects/:projectId/tasks/:slug/implement and GET /api/projects/:projectId/tasks/:slug/implementation.
- **Recommendation:** Adopt S01's /api/tasks/:slug/... route topology, which matches 100% of the existing routes in src/server/app.ts and web/src/api.ts and keeps CLI delegation via src/cli/serverClient.ts consistent.

### Implementation config activation semantics in planning presets
- **`S01`:** Leave implementation undefined in plan-standard and plan-deep; smartflows implement refuses until the user adds "implementation": {} (which resolves to quick-build defaults).
- **`S02`:** Always populate implementation in EffectiveSmartFlowsConfig with enabled: false on plan-standard/plan-deep and enabled: true on full-factory/quick-build (matching github.enabled).
- **Recommendation:** Adopt S02's enabled: boolean pattern (matching existing github.enabled in src/schemas/config.ts and src/schemas/presets.ts) while retaining S01's richer builder overrides (perWave/perTask/autoRepairRounds) and setup cache config. This lets the Settings UI render and toggle implementation cleanly without undefined special-casing or surprising quick-build fallback on plan-deep.
