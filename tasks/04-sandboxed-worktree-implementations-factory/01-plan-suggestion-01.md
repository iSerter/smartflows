# Plan Suggestion S01: Phase 3 Sandboxed Worktree Implementation Factory (`M5`)

**Context.** SmartFlows stops today at an approved plan and `data/03-task-graph.json`. This plan adds the build half: sandboxed builders, deterministic gates, cross-family code review, and a verified `smartflows/<slug>` branch that a human merges. The four answers in `00-clarifications.md` are treated as fixed.

**Core design choices**

1. **Durable state is a git commit plus an immutable JSON record, never a directory.** Worktrees and sandboxes are disposable, so crash recovery, resume and orphan pruning all use the same path.
2. **The host never executes builder-authored code.** That covers checks, git hooks and project-level agent config, not only the builder itself.
3. **Every gate result is bound to a git tree SHA.** Readiness is derived from records, with no step cursor.
4. **Landed tasks are immutable.** Plan changes after landing produce follow-up tasks, never re-opened ones.

## Problem & Constraints

### What must hold

- `plan-standard` and `plan-deep` behave exactly as today when `implementation` is not invoked.
- An implementation run never checks out, edits, or commits on the primary working tree. The only writes there are SmartFlows' own artifacts under `tasks/<slug>/`, and `implement` never calls `maybeAutoCommitTask` on the primary checkout, even with `git.autoCommit: true`.
- Builders run in `mode: 'write'` only inside a sandbox. Reviews are always `read-only`.
- Human `APPROVED` on the current master SHA is required. `APPROVED_AUTO` is refused even when `allowAutoApproveForSplit` is true.
- Round counts limit one invocation, not the task's lifetime.

### Repo facts that shape the design

| Fact | Consequence |
|---|---|
| `pruneOrphanedSnapshots` (`src/engine/snapshots.ts`) deletes any directory in `work/<repoId>/` whose owner process is dead, and it runs on `serve` boot and `doctor` | A paused build worktree would be destroyed. State must live in git refs. |
| `evaluateCommandConflict` ends in "allow" for unknown commands when starting `approve`, `split` or `review-master` | Adding `implement` to `CommandKindSchema` alone would let `split` race a build. Explicit rows are needed. |
| `verifyLedger` with `targetKind: 'code'` has `default: break` | A plan resolution such as `adopted` passes unchecked in a code ledger. `fixed` also accepts a nonexistent file. |
| `doOwnedPathsOverlap` is deliberately conservative. It reduces `src/**/*.test.ts` to `src`, and it does not match `src/foobar.ts` against `src/foo*` | It suits scheduling but is wrong for auditing a diff. The audit needs an exact matcher. |
| `invokeCliAgent` hard-codes `mode: 'read-only'` and swaps to fallback agents internally | Builders need a separate invoker, because a fallback must not inherit a half-edited tree. |
| `runSplit` regenerates the whole graph | A re-split after escalation would change every spec and invalidate finished work. |
| `GateSyncer.syncNow` returns early while any run is in flight, and `SPLIT_COMPLETE` is a terminal badge | Wave progress would never reach the PR without a change. |
| A git ref cannot be both a branch and a directory | `smartflows/<slug>` rules out branches like `smartflows/<slug>/T01`. |

### Unverified assumptions to settle first

`node_modules` is absent from this workspace, so I could not read the `@iserter/cli-agents` source. A short spike must confirm the following before the driver contract is locked:

- `CliAgentRegistry` accepts provider overrides for real provider IDs (only `fake` is shown in tests).
- `mode: 'write'` maps correctly for all four CLIs and works with `jsonSchema`.
- Each vendor CLI honours `HTTPS_PROXY` and can log in from the staged credentials.
- The installed Tart version supports guest exec with streamed stdin, read-only directory mounts, and restricted networking.

If registry overrides are missing, a small additive `cli-agents` release is a prerequisite.

## Existing Repo Primitives to Reuse

| Primitive | Use in this plan |
|---|---|
| `ReviewPassConfigSchema` (`src/schemas/config.ts`) | Unchanged for `codeReviewPasses[]` and `integrationReviewPasses[]` |
| `FindingSchema`, `CodeLocationAnchorSchema` (`src/schemas/findings.ts`) | Unchanged |
| `LedgerEntrySchema`, `verifyLedger` | Extended: new `kind` values, strict code rules |
| `resolveEffectiveConfig` (`src/schemas/presets.ts`) | Same whole-slot override rule for `implementation` |
| `validateAndNormalizeTaskGraph` (`src/engine/taskGraph.ts`) | Wave ordering and overlap serialization |
| `createScrubbedSnapshot` | Pattern for owner files and `0700` directories |
| `GitAsyncRunner`, `readIndex` (`src/engine/taskWorktrees.ts`) | Injectable git and GitHub worktree lookup |
| `isRebaseOrMergeInProgress` (`src/engine/gitPolicy.ts`) | Guard before updating a checked-out branch |
| `withTaskLock`, `registerInFlightCommand`, `reapStaleInFlightRuns` (`src/engine/locks.ts`) | Millisecond metadata lock and the per-task lease |
| `selectMasterPassReviewers`, `resolveCallableAgentId` (`src/engine/pairing.ts`) | Generalized to take an author agent and family |
| `RunQueue` provider locks | Builder runs still consume host provider slots |
| `resolveTaskLocation` delegates (`src/engine/workflows.ts`) | GitHub-origin tasks route to their worktree engine |
| `previewBatchCost`, `collectAuthAlerts`, `runDoctor` | Extended for `implement` and sandbox readiness |
| `addHumanNote` + `runMaster({ noteIds })` | Carries an escalation into master revision |
| `TASK_BADGE_PRESENTATION` | Exhaustive `Record`, so new badges fail compilation until mapped |

`workflows.ts` already exceeds 3,100 lines. New logic goes into `src/engine/implementation/` and `src/sandbox/`, and `SmartFlowsEngine` gains only thin methods.

## Proposed Architecture & Data Flow

### 1. Module layout

```text
src/schemas/implementation.ts      Zod records listed in section 3
src/engine/implementation/
  state.ts        pure evaluateImplementationState()
  scheduler.ts    wave loop, concurrency, pause and stop
  taskRunner.ts   one task: build -> audit -> hooks -> checks -> review
  builder.ts      write-mode invoker, reports, fallback with tree reset
  diffAudit.ts    exact path matcher and change classification
  checks.ts       check runner and result cache
  codeReview.ts   ordered passes and code ledger
  landing.ts      rebase, re-check, compare-and-swap of the branch
  escalation.ts   PLAN_INVALIDATED lifecycle
  gitPlumbing.ts  hardened host-side git calls
src/sandbox/
  types.ts  select.ts  registry.ts  authBridge.ts  egressProxy.ts
  drivers/{tart,docker,fake,unsafeLocal,unavailable}.ts
  guest/runner.ts                  extra tsup entry, mounted into the guest
contrib/sandbox/                   Dockerfile, Tart recipe, docs
```

`package.json` `files` must include `contrib/sandbox`.

### 2. Configuration

`implementation` is optional in both raw and effective config. The plan presets leave it undefined. In that case `implement` fails with a message telling the user to add `"implementation": {}`, which resolves to the `quick-build` defaults.

```jsonc
"implementation": {
  "builder": { "agent": "claude-opus", "perWave": {}, "perTask": {}, "autoRepairRounds": 2 },
  "checks": [],                    // unioned with each task's verifyCommands[]
  "worktreeSetupCmd": null,
  "setup": { "timeoutMinutes": 15, "cacheKeyFiles": ["pnpm-lock.yaml"], "cachePaths": ["node_modules"] },
  "codeReviewPasses": [],          // ReviewPassConfig[]
  "integrationReviewPasses": [],   // ReviewPassConfig[]
  "sandbox": {
    "driver": "auto", "image": null, "maxConcurrent": 2,
    "cpus": 4, "memoryMb": 8192, "checkTimeoutMinutes": 20,
    "setupAllowedHosts": ["registry.npmjs.org"], "allowUnsafeLocal": false
  },
  "integration": {
    "branchPrefix": "smartflows/",
    "hotFiles": ["package.json", "**/package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock"],
    "reviewWaves": "every"         // "every" | "final"
  }
}
```

- Each slot under `implementation` replaces the preset slot as a whole. Arrays are never merged.
- Barrel exports and generated schemas are repo-specific, so users add them to `hotFiles`. A default of `**/index.ts` would let any task edit any index file.
- `full-factory`: `builtin:code-review` then `builtin:security` per task, with an integration review after every wave.
- `quick-build`: one `builtin:code-review` pass, with a final integration review only.
- `validateAgentReferences` covers builder, override and reviewer IDs. `schemas/smartflows.schema.json` is updated with a key-parity test modelled on `githubConfig.test.ts`.

### 3. Canonical artifacts

All records are write-once. The manifest indexes them by path and SHA-256.

```text
tasks/<slug>/
  04-implementation.md                    rendered summary
  data/04-implementation/
    run.json                              base SHA, branch, driver, approved master SHA
    T01/build-01.json                     attempt: cause, agent, base/tree SHA, audit, report
    T01/check-01.json                     tree SHA, config hash, image digest, per-command results
    T01/review-01.json                    findings with code_location anchors
    T01/ledger-01.json                    code ledger bound to a tree SHA
    T01/landing-01.json                   parent SHA, integration SHA, patch ID
    W0/review-01.json                     integration review
    escalations/E01.json                  PLAN_INVALIDATED record
```

Full logs stay in the gitignored `.smartflows/logs/`. JSON records keep a bounded, secret-redacted tail. In lean PR mode, `gitPolicy.ts` also ignores attempt-level records but keeps landings and escalations.

`evaluateImplementationState({ graph, records, gitFacts, config })` is pure. The caller supplies git facts such as the branch tip and ancestry. A task counts as **landed** only when all three hold:

1. A landing record exists.
2. Its `taskSpecSha256` matches the current graph node, hashed over ID, slug, title, spec, owned paths and verify commands.
3. Its commit is an ancestor of the integration tip.

`wave` and `dependsOn` are excluded from the hash because normalization can legitimately change them.

### 4. Git model

| Ref or directory | Purpose |
|---|---|
| `smartflows/<slug>` | Integration branch, advanced only by landings |
| `refs/smartflows/<slug>/T01/build-01` | Private checkpoint that protects objects from garbage collection |
| `~/.smartflows/work/<repoId>/<runId>/` | Disposable detached worktree with an owner file |

- **Base:** the primary checkout's committed `HEAD`, recorded once. Uncommitted edits are not included. The preview warns when dirty paths intersect any task's `ownedPaths`.
- **Existing branch:** if `smartflows/<slug>` exists but `run.json` does not account for it, stop. Never reset it.
- **Local mode:** advance the branch with `git update-ref <ref> <new> <old>`, a compare-and-swap that touches no working tree. Refuse if the branch is checked out in a worktree SmartFlows does not own, including the primary checkout.
- **GitHub mode:** the branch is checked out in the Phase 2 task worktree, so landing uses `git merge --ff-only` there. Uncommitted `tasks/` artifacts cannot collide because builder diffs under `tasksDir` are always rejected.

### 5. Task pipeline

```mermaid
flowchart TD
  A[Preflight: approval, graph SHA, sandbox, baseline checks] --> B[Pick ready tasks in lowest open wave]
  B --> C[Fresh worktree at integration tip + setup]
  C --> D[Builder in sandbox]
  D --> E[Host captures tree and audits diff]
  E -->|out of scope| R[Repair round]
  E --> F[Commit hooks in sandbox]
  F --> G[Checks on a clean checkout of the captured tree]
  G -->|fail| R
  R -->|rounds left| D
  R -->|exhausted| P[Pause for human]
  G --> H[Ordered code review passes]
  H -->|BLOCKER or MAJOR| D
  H -->|plan_invalidated| X[Escalate]
  H --> L[Serialized landing]
  L --> W{Wave complete?}
  W -->|no| B
  W -->|yes| I[Wave checks and integration review]
  I --> B
```

1. **Baseline.** Run the configured checks once on the base tree. If they already fail, pause as `baseline-red` so builders are not blamed for old failures. A human can acknowledge and continue.
2. **Setup.** `worktreeSetupCmd` runs with registry access and no credentials. The configured `cachePaths` are cached by setup command, key-file hashes and image digest. The cache is written only from setup on a tree with no builder changes, so one task cannot poison another.
3. **Build.** The builder gets its spec, relevant plan excerpts and human notes from a read-only context mount outside the worktree. It returns a structured report: summary, tests added, ledger entries and an optional escalation.
4. **Capture.** The host builds a tree using a private index and stores the checkpoint ref.
5. **Checks on a clean checkout.** Ignored or uncommitted files in the build directory could otherwise make checks pass on content that never lands.
6. **Review**, then **landing**, as described below.

Tasks in a wave run concurrently, bounded by provider slots and `sandbox.maxConcurrent`. One `implement` lease covers the whole task slug.

### 6. Diff audit and hot files

`diffAudit.ts` reads `git diff --raw -z --no-renames`, so a rename is judged as one delete plus one add. An exact glob matcher classifies each path:

| Class | Rule | Result |
|---|---|---|
| Owned | Matches the task's `ownedPaths` | Allowed |
| Hot | Matches `integration.hotFiles` | Allowed, flagged for serialized landing |
| Protected | `.github/workflows/**`, `.husky/**`, `.claude/**`, `.codex/**`, `.mcp.json`, `opencode.json`, `AGENTS.md`, `CLAUDE.md`, `smartflows.json` | Allowed only if the exact path is owned **and** a human acknowledges it |
| Forbidden | `tasksDir`, any `.git`, submodule entries, symlinks that escape the repo | Always rejected |
| Out of scope | Everything else | Repair prompt, then pause |

### 7. Serialized landing

One landing runs at a time per slug. When several tasks are ready, the lowest task ID goes first.

1. Re-read approval and graph SHA under `task.lock`. If either changed, pause.
2. If the integration tip equals the task's base, commit directly.
3. Otherwise rebase the task's diff onto the tip in a temporary worktree. A conflict pauses for a human, per the clarified policy.
4. After any rebase, re-run the audit and checks, even without a shared hot file. If a hot file changed, setup re-runs too.
5. Review approval carries over only if `git patch-id --stable` is unchanged. Otherwise the last pass re-runs.
6. Create the commit, compare-and-swap the branch, then write the landing record. If the process dies between those last two steps, resume rebuilds the record from `SmartFlows-Task` and `SmartFlows-Build` commit trailers.

### 8. Reviews and the code ledger

- Passes run forward only. When pass *k* finds a `BLOCKER` or `MAJOR`, the builder revises, the audit and checks re-run, and pass *k* runs again. Later passes also receive the diff since pass 1 approved.
- The engine computes approval as the reviewer's verdict **and** zero open `BLOCKER`/`MAJOR` findings.
- Reviewers avoid the family of the agent that actually built the code, including after a fallback. The review record stores the actual reviewer, not the requested one.
- Integration findings go to a fix attempt whose owned paths are the union of that wave's tasks. It passes the same gates.
- When the last wave is also the final one, integration review runs once.

`verifyLedger` changes for `targetKind: 'code'`:

- Reject every plan-only resolution.
- `fixed` requires a cited path that exists in the target tree, or that appears as a deletion in the diff.
- Error text names the correct ledger file.
- A new `computeActiveCodeFindings()` supplies required findings, since the existing function is plan-specific.

### 9. `PLAN_INVALIDATED` escalation

1. A builder report or ledger entry raises it. `E01.json` stores the source finding, evidence, affected plan headings, proposed delta and current master SHA.
2. The scheduler starts nothing new. Running siblings finish their current step and checkpoint. Landed work stays.
3. The Workbench offers **Revise Master Plan**, which adds the escalation as a human note and passes it to `runMaster`.
4. After re-approval, `split` runs in **amend mode**. The model returns only new, changed or removed unlanded tasks, and the engine splices landed nodes back byte for byte. Work that must alter a landed task becomes a follow-up task.
5. `implement --resume` continues. Landed hashes still match, so finished waves are not rebuilt.

A human can instead dismiss an escalation with a rationale of at least 20 characters. The finding then reopens and needs a normal resolution.

### 10. Sandbox abstraction

```ts
interface SandboxDriver {
  id: 'tart' | 'docker' | 'fake' | 'unsafe-local' | 'bwrap' | 'relayrunner'
  probe(): Promise<SandboxReadiness>
  open(spec: SandboxSpec): Promise<SandboxSession>
  reapOrphans(isOwnerAlive: OwnerCheck): Promise<string[]>
}
interface SandboxSession {
  exec(cmd: string[], opts: ExecOptions): Promise<ExecResult> // streams output, honours AbortSignal
  close(): Promise<void>                                      // idempotent, force-removes
}
```

**Guest runner.** The driver does not wrap individual vendor command lines. It runs a small bundled script that uses `cli-agents` inside the guest. The request goes in on stdin, and `CliEvent` lines plus a final result come out on stdout. Prompt files and temporary config directories therefore resolve inside the guest, and both backends share one code path. On the host, a `SandboxedProvider` registered in the builder's registry keeps `RunQueue` locks and live events working. Host-side Zod validation treats all guest output as untrusted.

**One session per phase:**

| Phase | Worktree | Credentials | Network |
|---|---|---|---|
| Setup | Read-write | None | `setupAllowedHosts` |
| Build | Read-write | Selected provider only | That vendor's endpoints |
| Hooks and checks | Read-write, disposable | None | None |
| Review | Read-only | Reviewer's provider only | That vendor's endpoints |

**Backends**

- **Docker:** non-root user, all capabilities dropped, `no-new-privileges`, read-only root filesystem, and PID, CPU and memory caps. The network is internal, with a proxy sidecar as the only way out.
- **Tart:** ephemeral clone of a SmartFlows **Linux** guest image. This avoids Apple's limit on concurrent macOS guests and shares the toolchain recipe with Docker. The guest can reach only the host proxy.
- **Bubblewrap and RelayRunner:** interface, doctor detection and docs only. Selecting either fails with a pointer to the docs.
- **`auto`:** Tart then Docker on macOS, Docker on Linux. It never falls back to `unsafe-local`.
- **`unsafe-local`:** needs both `allowUnsafeLocal: true` and `--sandbox unsafe-local`, and shows a persistent warning.

`smartflows sandbox build` prepares the image, and `smartflows sandbox prune` cleans up. Users needing extra toolchains extend the base image through `sandbox.image`.

### 11. Locks, states and badges

| Starting | Blocked by | Allowed alongside |
|---|---|---|
| `implement` | `plan`, `master`, `approve`, `split`, `implement`, `check` | `suggest`, `review-suggestion`, `review-master` |
| `check` | `split`, `implement`, `check` | Everything else |
| `plan`, `master`, `approve`, `split` | `implement`, plus existing rules | `check`, except for `split` |

New badges:

- `IMPLEMENTATION_PAUSED` for a stop that needs a human, with a reason code.
- `PLAN_INVALIDATED`, shown only while the master SHA still equals the escalation's. Once the human edits the plan, the normal master badges take over.
- `READY_TO_MERGE` when all waves and final reviews verify the current tip.

`wait` returns 0 for `READY_TO_MERGE` and 42 for the other two. `nextRunStep` gains an `implement` action, used only when the effective config has an `implementation` block.

### 12. CLI, API and Web UI

**CLI**

- `implement` and `check` take the flags in the brief. Both delegate to `serve` like existing commands.
- `--wave` and `--task` refuse to run if dependencies are not landed.
- `check` uses zero tokens. It targets the integration tip for landed tasks and the latest checkpoint otherwise.
- The preview shows minimum and worst-case run counts, including repair and revise rounds.
- On `READY_TO_MERGE`, print the branch, SHA and copy-paste merge commands. SmartFlows never merges.
- Update `SKILL.md` so host agents ask the human before starting `implement`.

**Server**

- New actions: `implement`, `check`, `stop-implementation`, `dismiss-escalation`, `ack-protected-paths`, `ack-baseline`. The existing `cancel` action marks a whole task `CANCELLED`, so stopping a build needs its own name.
- New reads: `GET /api/tasks/:slug/implementation` and a size-capped `/implementation/diff?task=T01`.
- A new `implementation-updated` live event. All routes sit behind the existing host, origin and session guards.

**Web**

- `TaskDagView` becomes the Wave Board. Cards show one status, check result, audit result and pass badges, with one primary action each. Other actions sit in a menu.
- `FindingsTab` gains file and line anchors. `web/src/model/findings.ts` currently counts any unknown resolution as rejected, so `plan_invalidated` needs its own bucket.
- `HomeView` and `TaskWorkspace` show an escalation banner with **Revise Master Plan**.
- A new Implementation settings tab, plus a sandbox section in `DoctorTab`.

### 13. GitHub continuity

- `GateSyncer` syncs at wave boundaries through an explicit milestone call that shares the landing mutex. This is the only exception to its in-flight skip.
- `computeSyncFingerprint` includes an implementation digest, so each milestone posts once.
- Updates edit the existing status comment. New pings go out only for pauses, escalations and `READY_TO_MERGE`.
- Issue triggers still start planning only. No GitHub event can start `implement`.

### 14. Delivery order

| Slice | Contents | Exit condition |
|---|---|---|
| 0 | Spike on the unverified assumptions | Driver contract confirmed |
| 1 | Schemas, config, presets, badges, lock matrix, strict code ledger | Existing tests unchanged and passing |
| 2 | Driver interface, fake driver, git plumbing, audit, checks, `check` | Zero-token gate tests pass |
| 3 | Builder, scheduler, landing, resume | Multi-wave fake run lands cleanly |
| 4 | Code and integration reviews, escalation, amend split | Escalate, revise, resume test passes |
| 5 | Docker and Tart drivers, auth bridge, proxy, images, doctor | Live smoke test on both platforms |
| 6 | CLI, API, Wave Board, settings, `SKILL.md` | UI model and API tests pass |
| 7 | GitHub milestones and docs | Extended GitHub e2e test passes |

Slices 5 and 6 can proceed in parallel after slice 4. `implement` stays marked experimental until slice 5 passes on real hosts.

## Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| Process or host crash mid-build | The lease is reaped. Resume starts a new attempt from the last checkpoint, or from the task base if none exists. |
| `serve` boot prunes a paused worktree | Harmless: the checkpoint ref recreates it. |
| Builder hits quota mid-edit | Reset to the attempt's starting tree, then try the fallback agent. |
| Builder makes no changes | If checks pass and the report explains why, send it to review as a no-op. Otherwise use a repair round. |
| Same check failure twice in a row | Stop repairing early and pause with both outputs. |
| Flaky check | Record every run. A human can re-run `check`, and a pass is never inferred from an earlier tree. |
| Hook reformats files | Recapture the tree and repeat the audit before checks. |
| Hook needs a host-only tool | Pause as `hook-blocked`, with image extension guidance. |
| Hook or check is killed for memory or time | Record `timeout` or `oom` separately from failure, since repair prompts would not help. |
| Master plan edited during a run | Detected before the next landing, then pause. |
| Someone commits to the integration branch | The compare-and-swap fails. If the tip only gained commits, re-land on it. If history was rewritten, pause. |
| Escalation affects a landed task | Amend mode creates a follow-up task. |
| Two tasks escalate together | Both are recorded, and one revision can resolve both. |
| No cross-family reviewer available | Use another CLI in the same family with a visible warning. If there is none, pause. |
| Reviewer cites a missing file or line | Keep the finding, mark its anchor unresolved, and do not discard it. |
| Expired login in the guest | Restage credentials once, then use the fallback agent or pause. |
| Sandbox teardown fails | Report the resource name. Owner records let `doctor` and `serve` retry. |
| Disk pressure from worktrees and caches | Doctor reports usage, and `sandbox prune` evicts unused caches. |
| Repo with no commits | Refuse with a clear message, since there is no base to branch from. |
| Task marked `CANCELLED` mid-run | Abort sessions, keep the branch and refs, write no landing. |

## Security & Policy Guardrails

### Host never runs builder-authored code

- **`.git` is never mounted.** A linked worktree's `.git` points at the main repository, where a writable `hooks/` or `config` would mean code execution on the host. The guest gets a throwaway repository bind-mounted over that path.
- **Hooks run, but in the sandbox.** SmartFlows performs a real `git commit` in the guest repository with the project's hooks active. If it passes, the host creates the matching commit with `git commit-tree`. `--no-verify` is never used.
- **Pushes follow the same rule.** The `pre-push` hook runs in the sandbox. The host push then uses a SmartFlows hook that verifies a recorded pass for that exact SHA. The same path must cover `commitTaskDirectory` in GitHub worktrees once they contain built code. This redirects where hooks run, so it needs explicit sign-off in review.
- **Reviewers run in the sandbox too.** A builder could add `.claude/settings.json` with a startup hook, which a host-side reviewer CLI might execute. Read-only tool flags alone do not cover that.
- **Host git is hardened.** Calls use an explicit git directory, disable `core.fsmonitor`, and restore the expected `.git` file first. The host never follows symlinks from a build tree.

### Credentials

Host logins are copied per run into guest memory-backed storage, and nothing is written back.

- Copy only the credential file, never whole directories such as `~/.claude`, which hold history, settings and MCP config.
- **Claude Code on macOS** may keep its login in the Keychain. SmartFlows does not extract it. The user supplies a token from the vendor's own setup command as `CLAUDE_CODE_OAUTH_TOKEN`, which the env allowlist already permits.
- **OpenCode's** auth file can hold pay-per-token API keys, so only the entry for the selected subscription provider is copied.
- **Refresh tokens** may rotate when used, so a guest refresh could log the host out. Remove the refresh token from the copy where the format allows, and require the access token to outlast the step timeout.
- If a provider's login cannot be bridged safely, doctor marks it unavailable for building and the fallback chain applies.

### Residual risk, stated plainly

A builder needs its own vendor login and a shell in the same sandbox. A prompt-injected builder can therefore read that one credential. The egress allowlist limits where it can be sent, but does not remove the risk. Setup, hooks and checks never see any credential.

### Other rules

- Environment allowlisting applies on the host and again in the guest. `*_API_KEY`, `SSH_AUTH_SOCK`, `~/.ssh` and `~/.aws` are never forwarded.
- `verifyCommands` come from a model, so they run only in the sandbox, without network.
- Changes to `.github/workflows/**` need human acknowledgement because pushing them can trigger CI with repository secrets.
- Cancellation removes the container or VM itself. Killing only the client process would leave the guest running.
- Guest output is size-capped, schema-validated and escaped before it reaches logs, the UI or GitHub comments.
- No force-push, no pushes to the base branch, no automatic merge.

## Verification Strategy

### Zero-token automated tests

Run `pnpm typecheck && pnpm test && pnpm build`. Tests use `FakeProvider`, a fake `SandboxDriver` and real temporary git repositories.

| Area | Must prove |
|---|---|
| Compatibility | Plan presets resolve to the same config as before. Existing tests pass unmodified. |
| Primary checkout safety | `HEAD`, index, stash list, `git status` and hashes of dirty files outside `tasks/<slug>/` are identical before and after a full run, a crash and a cancel. |
| Scheduling | Wave 1 worktrees contain Wave 0's landed commit. Concurrency caps hold. |
| Audit | Table tests for globs, renames, deletes, escaping symlinks, submodules and protected paths. |
| Gate order | No reviewer call occurs while checks are red. An ignored-file false pass is caught by the clean checkout. |
| Hot files | The second task rebases and re-checks. A conflict pauses. |
| Reviews | Passes never run backwards, the builder never reviews itself, and plan resolutions are rejected in code ledgers. |
| Escalation | Downstream stops. After revise, approve and amend, landed tasks trigger no new builder calls. |
| Crash recovery | Kill at each boundary, especially between branch update and landing record. Resume converges without a duplicate commit. |
| Conflict matrix | Every command pair, so no combination passes by default. |
| Drivers | Exact Docker and Tart arguments, no secrets in arguments or environment, and removal on abort and timeout. |
| Auth bridge | Poisoned API keys never reach the guest. OpenCode entries are filtered. |
| GitHub | One update per milestone, hooks honoured, and no `gh` calls when disabled. |
| UI models | Badge mapping, next action, wave board state and finding buckets. |

### Opt-in live checks

Add `pnpm smoke:sandbox`, modelled on `scripts/m0-smoke.ts`. On a Mac with Tart and a Linux host with Docker it should confirm that:

1. Each available CLI completes a small write task from bridged credentials.
2. Host files, other worktrees and disallowed domains are unreachable from the guest.
3. No VM or container remains after success, cancel, timeout or killing the parent process.
4. The host login still works afterwards.

### Acceptance run

On a sample repository with deliberate uncommitted edits, run a three-wave graph that includes one failing check, one hot-file collision and one escalation. It passes when the task reaches `READY_TO_MERGE`, the primary checkout is untouched, and the printed merge commands work.

## Explicit Non-Goals

- Merging to `main` or any user branch, including a `smartflows land` command.
- Working Bubblewrap or RelayRunner drivers. This phase ships the interface, detection and docs only.
- Raw API keys, direct model calls, or extracting tokens from the Keychain or other credential stores.
- Starting implementation from GitHub issues, labels or comments.
- Automatic resolution of rebase conflicts, including lockfile conflicts.
- Including uncommitted primary-checkout edits in builds.
- Re-opening or rewriting landed commits.
- macOS guest VMs, so projects needing Xcode or macOS-only builds are out of scope for now.
- Claiming that a sandbox fully protects the one vendor credential a builder uses.
- A database, multi-user credential sharing, or public exposure of `smartflows serve`.
