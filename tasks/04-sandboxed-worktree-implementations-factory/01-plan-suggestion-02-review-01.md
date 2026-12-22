# Cross-Review `S02-R01` of Plan Suggestion `S02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `9393dda1d804`
- **Sibling Plans Compared:** `S01`

## Executive Summary

S02 matches the clarified decisions and cites mostly real repo symbols. Its wave flow, hot-file policy, local landing and test matrix are readable and close to buildable. It should not be adopted as written, because four parts break against the actual code.

1. Registering local tasks in the Phase 2 worktree index makes `resolveTaskLocation` redirect the whole task to a worktree that lacks its uncommitted artifacts (F01).
2. Host-side commits with hooks enabled run builder-authored code outside the sandbox (F02).
3. `runSplit` regenerates the whole graph, so skipping unchanged waves by `specSha256` will not work after a re-plan (F03).
4. There is no designed way to run `cli-agents` providers inside a `SandboxDriver` (F04).

Other major gaps:
- Paused worktrees are destroyed by the existing orphan pruner.
- Linked-worktree `.git` pointers do not resolve inside the guest.
- Credentials are mounted where the CLIs will not look for them.
- The `restricted` network mode has no enforcement mechanism.
- The hot-file path is unreachable under strict `ownedPaths`.
- GitHub wave updates are suppressed while a run is in flight.

Recommendation: use S01's state, git, sandbox and escalation model as the base. Keep S02's explicit check artifacts, API and UI inventory, scoped driver work and test scenarios. This was a static review: no tests, Docker or Tart commands were run.

## Findings

### `S02-R01-F01` [BLOCKER] Adding local tasks to the worktree index redirects the whole task away from its artifacts
- **Category:** `correctness` · **Anchor:** `S02 → 2. Existing Repo Primitives to Reuse`
- **Evidence:** S02 §2 hosts every task's integration branch in `~/.smartflows/worktrees/<repoId>/<slug>` through `ensureTaskWorktree`/`addEntry` with `source: 'local' | 'github'`. `SmartFlowsEngine.resolveTaskLocation` (src/engine/workflows.ts:292-312) treats any index entry with a live `.git` as the task's authoritative location and delegates to an engine rooted there. In local mode `git.autoCommit` is false, so `tasks/<slug>/` is normally uncommitted in the primary checkout and absent from the new worktree. After provisioning, status, approve, notes and implement would all look in a directory without the manifest. The schema also blocks this today: `TaskWorktreeEntrySchema` (src/github/types.ts:150-159) requires `source: z.literal('github')` and a positive `issueNumber`. `ensureTaskWorktree` also always fetches `<remote>/<baseBranch>`, which fails in a repo with no remote.
- **Suggested Fix:** Do not register local integration worktrees in the Phase 2 index. For local tasks, advance `smartflows/<slug>` with `git update-ref <ref> <new> <old>` from disposable detached worktrees, and keep canonical artifacts in the primary `tasks/<slug>/`. Use the indexed worktree only for GitHub-origin tasks. Add a test that a local task's `taskDir` is unchanged before, during and after `implement`, including in a repo with no remote.

### `S02-R01-F02` [BLOCKER] Hook-enabled host commits execute builder-authored code outside the sandbox
- **Category:** `security` · **Anchor:** `S02 → 3.3 Wave-Ordered Worktree Execution & Diff Enforcement Flow`
- **Evidence:** §3.3 step 2f commits inside the task worktree with hooks enabled, and does not place that step inside `SandboxDriver`, unlike steps b, c and e. §2 routes these commits through `gitPolicy.ts`, whose default runner is a host `execFileSync('git', ...)` (src/engine/gitPolicy.ts:76-82). Common hooks run lint-staged, tests or package scripts from the tree the builder just edited, and hook files such as `.husky/*` may be in that tree. A prompt-injected builder therefore gets host execution with access to `~/.ssh`, keychains and the primary checkout. Rebase, merge and `pre-push` hooks have the same problem. Edge case 10 covers hook failure only, not hook trust.
- **Suggested Fix:** Make 'the host never executes builder-authored code' an explicit invariant. Run commit and push hooks inside the sandbox against a throwaway guest repository. On success, have the host create the matching commit from the audited tree with `git commit-tree`. Specify how `pre-push` and `commitTaskDirectory` behave once a GitHub worktree contains built code. Add a test with a malicious hook that writes a sentinel file on the host.

### `S02-R01-F03` [BLOCKER] Resume after PLAN_INVALIDATED cannot skip verified waves because split regenerates every task
- **Category:** `correctness` · **Anchor:** `S02 → 3.5 Cross-Family Code Review, `LedgerVerifier` & `PLAN_INVALIDATED` Escalation`
- **Evidence:** §3.5 and edge case 7 depend on `specSha256` and base SHAs being identical after the human re-runs `smartflows split`. `runSplit` (src/engine/workflows.ts:2579-2726) asks the decomposer for a complete new graph. Its authorized inputs do not include the prior `03-task-graph.json`, and it then overwrites that file and deletes `tasks/`. An LLM will not reproduce `specMarkdown` byte for byte, and may renumber, merge or re-scope tasks. Every hash would normally change, so all landed waves would be rebuilt or matched to the wrong ID. This defeats the brief's requirement to resume without redoing unaffected verified waves.
- **Suggested Fix:** Add an amend mode to split. Give the decomposer the current graph and the landed task IDs, let it return only new, changed or removed unlanded nodes, and have the engine splice landed nodes back byte for byte. Work that must change a landed task becomes a follow-up task. Test with a fake decomposer that rewrites the wording of every task.

### `S02-R01-F04` [MAJOR] No integration seam between cli-agents providers and SandboxDriver
- **Category:** `architecture` · **Anchor:** `S02 → 3.4 Pluggable OS/VM Builder Sandboxing (`src/sandbox/`)`
- **Evidence:** §2 says to 'bridge builder invocations through `SandboxDriver`', but the interface in §3.4 only runs an argv in a session. In `@iserter/cli-agents` 0.3, providers resolve a host binary with `whichBinary` and spawn it themselves. `CliRunRequest` has no spawn or exec override (dist/index.d.ts:147-203). Antigravity, Codex and OpenCode adapters also create host temp directories for prompts, schemas or config (dist/index.js:1582, 2575, 3154), and those paths would not exist in the guest. Without a defined seam, SmartFlows must reimplement argument building, stream parsing, schema repair and quota classification for four CLIs, or the builder runs on the host.
- **Suggested Fix:** Specify the seam. The strongest option is a small bundled guest runner that uses `cli-agents` inside the sandbox, takes the request on stdin and emits `CliEvent` lines plus a result. On the host, register a `SandboxedProvider` in a builder-specific `CliAgentRegistry`, whose constructor accepts provider overrides, so `RunQueue` locks still apply. Prove it with a spike across the supported CLIs before fixing the driver contract.

### `S02-R01-F05` [MAJOR] Preserved paused worktrees are deleted by the existing orphan pruner
- **Category:** `reliability` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** The plan keeps ephemeral task worktrees in `~/.smartflows/work/<repoId>/<runId>/` with owner-PID metadata, and says paused and escalated state is preserved for the human. `pruneOrphanedSnapshots` (src/engine/snapshots.ts:328-377) recursively deletes every non-dot directory there whose owner process is dead. It runs on `serve` boot (src/server/app.ts:253) and in `runDoctor` (src/engine/configLoader.ts:363). Edge case 2 also calls for removing dead snapshot worktrees. `paused_scope_violation` and `paused_checks_failed` happen before the step 2f commit, so the builder's work exists only in that directory and is lost once the CLI exits and doctor runs.
- **Suggested Fix:** Treat worktrees as disposable and make git objects the durable state. After each builder attempt, capture a tree and commit it under a private ref such as `refs/smartflows/<slug>/<TXX>/build-NN`, then record its SHA. Resume and `check` recreate a worktree from that ref. Test pause, process exit, `doctor`, then `--resume`.

### `S02-R01-F06` [MAJOR] Mounting only a linked worktree leaves git broken in the guest, and mounting its gitdir would be unsafe
- **Category:** `correctness` · **Anchor:** `S02 → 5. Security & Policy Guardrails`
- **Evidence:** §5 item 3 mounts only the task worktree and the auth directory. The task worktree is a linked git worktree, whose `.git` is a file pointing to an absolute path under the primary repository's `.git/worktrees/`. That path does not exist in the container or VM, so builders, `git diff`, husky, lint-staged and tests that call git fail. Mounting the primary `.git` read-write to fix this would expose `hooks/` and `config`, which the host later executes, and would break the plan's own rule against mounting the primary checkout.
- **Suggested Fix:** State the guest git model. Mount a throwaway repository over `.git` in the guest, seeded at the task base, and never mount the primary gitdir. The host should capture the resulting files with an explicit git directory and private index, and should ignore any `.git` content written by the guest.

### `S02-R01-F07` [MAJOR] Host-side reviewers load configuration the builder may have written
- **Category:** `security` · **Anchor:** `S02 → 3.3 Wave-Ordered Worktree Execution & Diff Enforcement Flow`
- **Evidence:** §3.3 step 2g runs reviewer CLIs 'on host against task worktree diff + files'. Read-only mode limits model tools, but does not stop the CLI from loading project configuration from its cwd. A search of the `cli-agents` 0.3 bundle finds `--strict-mcp-config` for Claude (dist/index.js:2029) but no `--setting-sources` restriction, so a builder-added `.claude/settings.json` hook is a plausible host execution path. Instruction files such as `CLAUDE.md` or `AGENTS.md` can also steer the reviewer to approve. The actual hook behaviour was not run in this review.
- **Suggested Fix:** Run reviewers in a sandbox session with the worktree mounted read-only and only the reviewer's credential. In addition, classify agent config, hook and CI paths as protected in the diff audit, requiring exact ownership and human acknowledgement. Test with a poisoned settings file.

### `S02-R01-F08` [MAJOR] The auth bridge does not put usable credentials where the CLIs look
- **Category:** `correctness` · **Anchor:** `S02 → 3.4 Pluggable OS/VM Builder Sandboxing (`src/sandbox/`)`
- **Evidence:** §3.4 mounts staged credentials at `/auth:ro`, but never maps them to `HOME`, `CODEX_HOME` or the XDG directories that the CLIs read. Vendor CLIs also write session, cache or refreshed-token state beside their credentials, so a direct read-only home may fail. The plan does not handle macOS logins held in the Keychain with no `~/.claude/.credentials.json`, refresh-token rotation that could log the host out, or OpenCode auth files that mix subscription entries with API keys. That last case conflicts with the no-API-key rule, since stripping environment variables does not filter file contents.
- **Suggested Fix:** Copy the read-only staged files into a memory-backed writable guest home and set the correct per-provider variables. Define each provider's source file, filtering rule and minimum token lifetime. Filter OpenCode to the selected subscription entry. When a login cannot be bridged safely, have doctor mark that provider unavailable for building. Confirm in a live smoke test that the host login still works afterwards.

### `S02-R01-F09` [MAJOR] The restricted network policy has no enforcement mechanism
- **Category:** `security` · **Anchor:** `S02 → 5. Security & Policy Guardrails`
- **Evidence:** `networkPolicy` defaults to `restricted`, and §3.4 describes 'controlled network during setup/builder runs', but no proxy, firewall or host allowlist is defined. Docker's default bridge gives general outbound access and `--network` has no domain filter. A builder with shell access and a mounted vendor credential could send both source and token anywhere. A Docker container's network is also set at creation, while the plan creates one container with `docker run -d` and then wants different network modes per `docker exec` phase. The config enum (`restricted`, `setup-only`, `none`) is not mapped to phases either.
- **Suggested Fix:** Use a separate session per phase: setup with registry hosts and no credentials, build with only the vendor's endpoints, and hooks and checks with no network or credentials. Enforce builder and setup egress through an allowlisting proxy on an internal network. State the remaining risk that a builder can read its own vendor credential. Add a live test that a disallowed domain is unreachable.

### `S02-R01-F10` [MAJOR] The clarified hot-file flow is unreachable under strict ownedPaths
- **Category:** `correctness` · **Anchor:** `S02 → 3.3 Wave-Ordered Worktree Execution & Diff Enforcement Flow`
- **Evidence:** §3.3 step 2d requires every changed path to match `ownedPaths[]`, and treats anything else as a violation even if it is a hot file. Two tasks could therefore both change `package.json` only if both own it. `validateAndNormalizeTaskGraph` (src/engine/taskGraph.ts:104-143) already serializes same-wave tasks with overlapping `ownedPaths` into different waves. The 'second task rebases' case in edge case 5 and its test would not occur from a normal split. The default hot pattern `**/index.ts` adds risk if hot files are later exempted, since any task could then edit any index file.
- **Suggested Fix:** Define an explicit class: a change to an unowned path matching `integration.hotFiles` is allowed, flagged and landed serially. Keep the default list to manifests and lockfiles, and let repos opt in barrel exports and generated schemas. Re-run setup when a dependency manifest or lockfile changes during a rebase.

### `S02-R01-F11` [MAJOR] GitHub wave updates never post, and artifact commits move the integration tip
- **Category:** `integration` · **Anchor:** `S02 → 3.6 CLI, Server API, Web UI, `SKILL.md` & GitHub Sync`
- **Evidence:** `GateSyncer.syncNow` returns `skipped: 'in-flight'` whenever any run is registered (src/github/sync.ts:343-347). An `implement` lease covers the whole run, so adding badges and a fingerprint input will not publish the promised wave-completion updates. Also, each sync commits `tasks/<slug>` onto the same `smartflows/<slug>` branch through `commitTaskDirectory` (src/github/sync.ts:367-375). Those commits change the integration head, which conflicts with S02's stored `integrationHeadSha` and its identical-base-SHA rule for resume.
- **Suggested Fix:** Add an explicit milestone sync call at wave boundaries that shares the landing mutex and is the only exception to the in-flight skip. Base landed status on commit ancestry and task spec hash, not equality of base SHAs. Extend the GitHub e2e test to check one update per wave, then a successful resume after an artifact commit.

### `S02-R01-F12` [MODERATE] state.json is a mutable step cursor with undefined crash and concurrency behaviour
- **Category:** `state-machine` · **Anchor:** `S02 → 3.2 Canonical Implementation Artifacts & State Machine`
- **Evidence:** §3.2 stores in-progress statuses such as `building`, `checking` and `reviewing` in one mutable `state.json` that parallel task workers update. The brief asks for no fragile mutable step cursor, and `evaluateTaskState` is documented as a pure artifact-and-hash evaluator (src/engine/state.ts:80-82). After a SIGKILL the file can say `building` indefinitely. If the process dies after a merge but before the state write, resume may land the task twice. The plan does not say these updates are read-modify-write under `withTaskLock`.
- **Suggested Fix:** Write immutable build, check, review, ledger and landing records keyed by tree SHA, and derive status from them plus git ancestry and live in-flight leases. If a summary file is kept, make it a rebuildable cache. Add commit trailers so a missing landing record can be reconstructed, and test a crash between the branch update and the record write.

### `S02-R01-F13` [MODERATE] Code ledger checks still accept plan-only resolutions
- **Category:** `correctness` · **Anchor:** `S02 → 3.5 Cross-Family Code Review, `LedgerVerifier` & `PLAN_INVALIDATED` Escalation`
- **Evidence:** S02 extends `verifyLedger` only with cited-file existence. For `targetKind: 'code'`, the current switch ends in `default: break` (src/engine/ledgerVerifier.ts:283-314), so `adopted`, `rejected` or `superseded_by_human_note` pass without validation and count as resolved. `computeActiveRequiredFindings` also reads only suggestion and master reviews, so no existing function supplies required findings for code reviews. A closed output JSON schema helps for agent output, but does not protect persisted or carried-forward entries typed by `LedgerEntrySchema`.
- **Suggested Fix:** Reject every non-code resolution when `targetKind` is `code`. Add a code-specific required-findings function. Accept a `fixed` citation when the path exists in the target tree or appears as a deletion in the diff. Add negative tests for each plan resolution.

### `S02-R01-F14` [MODERATE] The conflict matrix lets split replace the graph during a check
- **Category:** `concurrency` · **Anchor:** `S02 → 3.2 Canonical Implementation Artifacts & State Machine`
- **Evidence:** §3.2 blocks `split` only while `implement` is in flight. In `evaluateCommandConflict` (src/engine/locks.ts:184-191), an unlisted running command falls through to allow. A `split` started during `check` would rewrite `03-task-graph.json` and delete `tasks/` while the check is reading ownership and verify commands. The resulting report could be recorded against the wrong graph.
- **Suggested Fix:** Block `split` while `check` is running, add explicit rows for `implement` and `check` against every command, and store the graph SHA in each check record. Add an exhaustive command-pair test so new kinds cannot be allowed by omission.

### `S02-R01-F15` [MODERATE] Checks run in the dirty build directory, not on the tree that will land
- **Category:** `verification` · **Anchor:** `S02 → 3.3 Wave-Ordered Worktree Execution & Diff Enforcement Flow`
- **Evidence:** §3.3 runs checks (2e) in the builder's worktree before committing (2f). Ignored files, build output or leftover fixtures can make checks pass although those files are absent from the commit. Hooks that reformat files during 2f can also change the content after the audit and checks. No step ties a check result to the commit or tree SHA that lands.
- **Suggested Fix:** Capture the candidate tree first, then run hooks and checks on a clean checkout of that tree. Repeat the audit if a hook changes files. Record the tree SHA, config hash and image digest with each result. Test an ignored-file false pass and a reformatting hook.

### `S02-R01-F16` [MODERATE] Proposed API routes do not match the server's routing and dispatch
- **Category:** `api-compatibility` · **Anchor:** `S02 → 3.6 CLI, Server API, Web UI, `SKILL.md` & GitHub Sync`
- **Evidence:** §3.6 adds `POST /api/projects/:projectId/tasks/:slug/implement` and similar routes. Existing task routes are `/api/tasks/:slug`, with commands sent to `/api/tasks/:slug/actions/:action` and the project resolved from `projectId` or `repoRoot` in the body (src/server/app.ts:462, 702-823). That dispatcher also provides `wait: true` for CLI delegation. A parallel URL scheme would duplicate project resolution, async and wait handling. The existing `cancel` action marks the whole task `CANCELLED`, so the Wave Board's Cancel button also needs a separate operation.
- **Suggested Fix:** Add `implement`, `check` and `stop-implementation` to the existing action dispatcher. Add reads at `/api/tasks/:slug/implementation` and a size-capped `/implementation/diff`. Reuse the current project lookup and `wait` behaviour.

### `S02-R01-F17` [MINOR] Raw config defaults and the meaning of enabled are underspecified
- **Category:** `configuration` · **Anchor:** `S02 → 3.1 Configuration Schema, Presets & §4.1 Slot-Override Rules`
- **Evidence:** §3.1 defines one `ImplementationConfigSchema` with a required `builder`. If the raw schema reuses it, a config that overrides only `checks` fails to parse before preset resolution, which conflicts with the per-slot override rule. The plan also does not say whether an explicit `smartflows implement` works when a plan preset has `implementation.enabled: false`. The builder slot has no per-wave or per-task override, which the brief lists as optional.
- **Suggested Fix:** Define a raw schema with optional slots and a complete effective schema. State the exact behaviour and message for `implement` when the block is absent or disabled. Either add per-wave and per-task builder overrides or list them as deferred. Add a schema parity test for `smartflows.schema.json`.

## Must-Adopt Ideas

- **`S02-R01-A01` (S02) — Zero-token gates before review, with exact failure output fed to bounded self-repair:** S02 orders the ownedPaths audit and deterministic checks before every AI review, feeds exact stderr and stdout to the builder, and pauses with distinct reasons. This protects review quota, and `smartflows check` reuses the same steps.
- **`S02-R01-A02` (S02) — Explicit typed pause reasons and escalation record fields:** Separate reasons for failed checks, scope violations, rebase conflicts and blocked reviews give the CLI, Wave Board and GitHub one vocabulary for the next human action. The escalation record also names affected headings, evidence and a proposed plan delta. Derive these from records instead of a mutable cursor.
- **`S02-R01-A03` (S02) — Labelled sandbox resources with owner-aware reaping across every exit path:** S02 labels containers and records VM names with PID and process start time. It destroys sessions on completion, abort and timeout, and reaps leftovers from both `serve` and `doctor`. This directly meets the no-orphaned-VM requirement and reuses `isProcessOwnerAlive`.
- **`S02-R01-A04` (S02) — Scenario-level integration tests on real temporary git repositories:** The §6 scenarios assert observable outcomes: an unchanged dirty primary checkout, zero reviewer calls while checks fail, clean and conflicting rebases, and `main` left untouched at READY_TO_MERGE. The Master Plan should keep them as acceptance tests.
- **`S02-R01-A05` (S01) — The host never executes builder-authored code:** S01 moves checks, hooks and reviewers into the sandbox and never mounts the real `.git`. This closes the main host-escape paths in S02 (F02, F06 and F07) and should be a top-level invariant.
- **`S02-R01-A06` (S01) — Durable git checkpoints plus immutable, tree-bound records:** S01 stores each attempt under a private ref and binds gate results to a tree SHA. Paused work survives the existing pruner, crash recovery has one path, and a stale check cannot approve new content.
- **`S02-R01-A07` (S01) — Amend-mode split that preserves landed task nodes:** `runSplit` regenerates the whole graph, so splicing landed nodes back byte for byte is needed to resume without rebuilding verified waves.
- **`S02-R01-A08` (S01) — Guest runner with a host-side SandboxedProvider:** Running `cli-agents` inside the guest makes its temp files and CLI paths resolve there and gives Docker and Tart one code path. The registry already accepts provider overrides, so host locks and live events can still be used.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| The Phase 3 seams cited in S02 §2 exist, including code resolutions, `verifyLedger` with `targetKind: 'code'`, and the reserved presets. | **verified** | `CodeLedgerResolutionSchema` is at src/schemas/artifacts.ts:138, the code branch of `verifyLedger` is at src/engine/ledgerVerifier.ts:283-314, and `full-factory` and `quick-build` are at src/schemas/presets.ts:174-243. |
| `ensureTaskWorktree` and the worktree index can host local integration worktrees with `source: 'local' \| 'github'`. | **incorrect** | src/github/types.ts:150-159 allows only `source: 'github'` and requires a positive `issueNumber`. `ensureTaskWorktree` always fetches the remote base branch (src/engine/taskWorktrees.ts:235-239). Index entries also redirect the task directory (src/engine/workflows.ts:292-312). S02 presents this as an extension, but does not address the redirect. |
| Owner-PID metadata under `~/.smartflows/work/<repoId>/` supports orphan reaping. | **verified** | `pruneOrphanedSnapshots` (src/engine/snapshots.ts:328-377) uses `.owner-<runId>.json` and `isProcessOwnerAlive`. The same behaviour deletes paused worktrees once their owner exits, as described in F05. |
| Re-running `smartflows split` leaves unaffected tasks with an identical `specSha256`. | **incorrect** | `runSplit` requests a full new task list from the decomposer, does not authorize the prior graph as input, and overwrites `03-task-graph.json` (src/engine/workflows.ts:2627-2701). Nothing preserves earlier nodes. |
| Existing hooks-enabled commit helpers never use `--no-verify`, `--force` or `-B`. | **verified** | `commitTaskDirectory` runs `git add` and `git commit --only` without those flags (src/engine/gitPolicy.ts:100-146), and `ensureTaskWorktree` uses `-b` (src/engine/taskWorktrees.ts:285-292). `createScrubbedSnapshot` does use `git worktree add --detach --force`, but it is not a commit helper. |
| Extending badge sets and `computeSyncFingerprint` is enough for wave-completion updates on GitHub. | **incorrect** | `syncNow` returns early while `inFlightRuns.length > 0`, before it checks badges or the fingerprint (src/github/sync.ts:343-360). |
| New endpoints under `/api/projects/:projectId/tasks/:slug/...` extend the existing Hono routes. | **incorrect** | Task routes in src/server/app.ts use `/api/tasks/:slug` and `/api/tasks/:slug/actions/:action`. Under `/api/projects` there are only list, register and delete routes (lines 317-339). |
| `@iserter/cli-agents` provides write mode, a provider-overridable registry, provider locks and structured output repair. | **verified** | The installed type definitions show `CliExecutionMode = 'read-only' \| 'write'`, a `CliAgentRegistry` constructor taking partial provider overrides, `RunQueue`, and `validateOutput` with repair. This settles S01's open question about registry overrides. `CliRunRequest` has no sandbox or spawn hook. |
| Nested `.default({})` on `SandboxConfigSchema` and `IntegrationConfigSchema` fills the inner defaults. | **verified** | package.json depends on zod `^3.24.2`. In Zod 3 the default value is parsed by the inner schema, so field defaults apply. This would need another look on a move to Zod 4. |
| Tart supports the proposed `tart exec`, `--dir=...:ro` and `--net-softnet` flow for these images. | **unverified** | Tart was not run and no version is pinned in the plan or repo. Guest exec support in the image, streamed stdin and restricted networking need a live spike before the driver contract is fixed. |

## Incompatible Design Forks

### Source of truth for implementation progress
- **`S02`:** One mutable `data/impl/state.json` holds per-task and per-wave statuses, with separate check, review and ledger files.
- **`S01`:** Write-once attempt, check, review, ledger and landing records. A pure evaluator derives status from records and git ancestry.
- **Recommendation:** Choose S01. It fits the existing pure evaluator and the brief's no-step-cursor rule, and it recovers from a crash between a merge and a state write. Keep S02's pause reason names and rendered summary as derived output.

### Integration branch hosting in local mode
- **`S02`:** Create a persistent worktree for every task and register it in the Phase 2 worktree index as local or GitHub.
- **`S01`:** In local mode, advance the branch by compare-and-swap `git update-ref` from disposable worktrees. Use the persistent indexed worktree only for GitHub tasks.
- **Recommendation:** Choose S01. An index entry redirects the whole task through `resolveTaskLocation`, which would hide uncommitted local artifacts. Compare-and-swap also detects outside commits to the branch.

### Where hooks and reviewers run
- **`S02`:** Commits with hooks and read-only reviewer CLIs run on the host against the builder's worktree.
- **`S01`:** Hooks, checks and reviewers run in sandbox sessions. The host creates the final commit from an audited tree.
- **Recommendation:** Choose S01, because builder-edited hooks and agent config are untrusted code. Its pre-push redirection changes how repo hooks are honoured, so it needs explicit human sign-off in the Master Plan.

### How builder CLIs enter the sandbox
- **`S02`:** Drivers run a vendor CLI argv through `docker exec` or `tart exec`, with one session shared across phases.
- **`S01`:** A bundled guest runner uses `cli-agents` inside the sandbox, with a separate session per phase and phase-specific network and credentials.
- **Recommendation:** Choose S01, after its proposed spike. S02's approach does not handle adapter temp files or output parsing, and one container cannot easily change networks between phases. Keep S02's resource limits and labels.

### Re-planning after PLAN_INVALIDATED
- **`S02`:** Re-run the full split, then skip tasks whose spec hash and base SHAs are unchanged.
- **`S01`:** Run split in amend mode, preserve landed nodes exactly, and express changes to landed work as follow-up tasks.
- **Recommendation:** Choose S01. Full regeneration gives no hash stability, so S02 would usually rebuild finished waves. S02's hash comparison is still useful as a guard after the splice.

### Hot-file ownership and defaults
- **`S02`:** Hot files are recorded and serialized, but must still match `ownedPaths`. Defaults include `**/index.ts` and `schemas/*.json`.
- **`S01`:** Unowned hot files are an allowed class with serialized landing. Defaults cover manifests and lockfiles only, and every rebase re-runs the audit and checks.
- **Recommendation:** Choose S01. The graph normalizer already separates tasks with overlapping ownership, so S02's collision path would not trigger. The narrower defaults also avoid opening every index file to every task.

### Tart guest operating system
- **`S02`:** Provision a macOS guest image with Homebrew, Node and the vendor CLIs.
- **`S01`:** Use a Linux guest image in Tart and declare macOS-only builds out of scope.
- **Recommendation:** Default to S01's Linux guest, which shares one toolchain recipe with Docker and avoids limits on concurrent macOS guests. Allow a custom `sandbox.image` for projects that need macOS tools, and document that this is not covered by the first live tests.
