# Master Plan: Phase 3 Sandboxed Worktree Implementation Factory (`M5`)

SmartFlows currently stops at an approved plan and `data/03-task-graph.json`. This plan adds the build half: sandboxed builders, deterministic gates, cross-family code review, and a verified `smartflows/<slug>` branch that a human merges.

It takes S01's state, git, sandbox and escalation model as the base. From S02 it takes the `enabled` flag, the `IMPLEMENTING` badge, typed pause reasons, labelled sandbox resources and the scenario tests. The four answers in `00-clarifications.md` are fixed inputs.

**Invariants. Every section below must preserve these.**

1. **The host never executes builder-authored code.** This covers checks, git hooks, git filters and project-level agent config, as well as the builder itself.
2. **Durable state is git objects plus write-once JSON records.** Build directories and sandboxes are disposable.
3. **Every gate result is bound to a tree SHA.** Status is derived from records, never from a step cursor.
4. **Landed tasks are immutable.** Later plan changes become follow-up tasks.
5. **The primary checkout is never touched**, apart from SmartFlows' own files under `tasks/<slug>/`.

## Problem & Constraints

### Requirements that must hold

- `plan-standard` and `plan-deep` behave as they do today.
- An implementation run never checks out, edits or commits on the primary working tree. `implement` and `check` never call `maybeAutoCommitTask` there, even with `git.autoCommit: true`.
- Builders run in `mode: 'write'`, and only inside a sandbox. All reviews run in `mode: 'read-only'`.
- `implement` requires human `APPROVED` on the current master SHA. `APPROVED_AUTO` is always refused, even when `allowAutoApproveForSplit` is true.
- Round counts limit one invocation. A human can always start another.
- All AI runs use unmodified vendor CLIs on the user's subscriptions.

### Repo facts that shape the design

| Fact | Consequence |
|---|---|
| `pruneOrphanedSnapshots` deletes any `work/<repoId>/` directory whose owner process is dead. It runs on `serve` boot and in `doctor`. | Paused work must live in git refs, not directories. |
| `resolveTaskLocation` treats a worktree index entry as the task's authoritative location. | Local tasks must never be added to that index. |
| `evaluateCommandConflict` falls through to "allow" for unlisted commands. | New commands need explicit rows. |
| `verifyLedger` ends in `default: break` for `targetKind: 'code'`. | Plan resolutions currently pass unchecked in a code ledger. |
| `doOwnedPathsOverlap` is deliberately coarse. | It suits scheduling but not diff auditing. |
| `validateAndNormalizeTaskGraph` already serializes tasks with overlapping `ownedPaths`. | Hot-file collisions only arise on files that tasks do not own. |
| `runSplit` regenerates the whole graph, and `runApprove({ split: true })` calls it. | Both routes need amend mode after work has landed. |
| `invokeCliAgent` hard-codes `read-only` and switches to fallback agents internally. | Builders need their own invoker that resets the tree before a fallback. |
| `GateSyncer.syncNow` skips while any run is in flight, then commits and pushes with host hooks. | Wave updates need a milestone path, and hooks need redirecting once built code exists. |
| `RUNNING` maps to the `plans` stage in `taskPresentation.ts`. | Reusing it for builds would move the stepper backwards. |

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `ReviewPassConfigSchema` | Unchanged for both new pass arrays |
| `FindingSchema`, `CodeLocationAnchorSchema` | Unchanged for code and integration findings |
| `LedgerEntrySchema`, `verifyLedger` | Extended with code finding kinds and strict code rules |
| `resolveEffectiveConfig`, `validateAgentReferences` | Same whole-slot override rule, extended to `implementation` |
| `validateAndNormalizeTaskGraph` | Wave ordering, plus a new frozen-task option |
| `createScrubbedSnapshot` | Owner-file and `0700` pattern, plus a new snapshot ref option |
| `readIndex`, `GitAsyncRunner` (`taskWorktrees.ts`) | GitHub worktree lookup and injectable git |
| `isRebaseOrMergeInProgress` | Guard before updating a checked-out branch |
| `withTaskLock`, `registerInFlightCommand`, `reapStaleInFlightRuns` | Metadata mutex and per-task lease |
| `selectMasterPassReviewers`, `resolveCallableAgentId` | Generalized to take any author agent and family |
| `RunQueue`, `CliAgentRegistry` | Host provider slots still apply to sandboxed runs |
| `isProcessOwnerAlive` | Reaping sandboxes and build directories |
| `addHumanNote` with `runMaster({ noteIds })` | Carries an escalation into plan revision |
| `previewBatchCost`, `collectAuthAlerts`, `runDoctor` | Extended for builds and sandbox readiness |
| `TASK_BADGE_PRESENTATION` | Exhaustive `Record`, so unmapped badges fail to compile |

`workflows.ts` is already over 3,100 lines. New logic goes into the modules below, and `SmartFlowsEngine` gains only thin methods.

## Proposed Architecture & Data Flow

### Module layout

```text
src/schemas/implementation.ts      Zod schemas for config and records
src/engine/implementation/
  state.ts        pure evaluateImplementationState()
  records.ts      write-once records and the rebuildable index
  scheduler.ts    wave loop, concurrency, pause and stop
  taskRunner.ts   one task through all gates
  builder.ts      write-mode invoker, fallback with tree reset
  diffAudit.ts    exact path matcher and change classes
  checks.ts       check runner
  hooks.ts        hook discovery and routing
  codeReview.ts   ordered passes and code ledger
  landing.ts      three-way merge, re-check, compare-and-swap
  escalation.ts   PLAN_INVALIDATED lifecycle
  gitPlumbing.ts  hardened host git calls
src/sandbox/
  types.ts  select.ts  registry.ts  sandboxedProvider.ts
  authBridge.ts  egressProxy.ts
  drivers/{docker,tart,fake,unsafeLocal,unavailable}.ts
  guest/runner.ts                  separate tsup entry
contrib/sandbox/                   Dockerfile, Tart recipe, docs
```

Add `contrib/sandbox` to `files` in `package.json`.

### Configuration and the `implementation.enabled` flag

`implementation` is always present in the effective config, following the `github.enabled` pattern. It is `false` in `plan-standard` and `plan-deep`, and `true` in `full-factory` and `quick-build`. The Settings UI can therefore render and toggle it without special cases.

```jsonc
"implementation": {
  "enabled": true,
  "builder": { "agent": "claude-opus", "perWave": {}, "perTask": {}, "autoRepairRounds": 2 },
  "checks": [],                     // added to each task's verifyCommands[]
  "worktreeSetupCmd": null,
  "setup": {
    "timeoutMinutes": 15,
    "cacheKeyFiles": ["package.json", "pnpm-lock.yaml"],
    "cachePaths": ["node_modules"],
    "lockfileCmd": null             // e.g. "pnpm install --lockfile-only"
  },
  "codeReviewPasses": [],           // ReviewPassConfig[]
  "integrationReviewPasses": [],    // ReviewPassConfig[]
  "sandbox": {
    "backend": "auto", "image": null, "maxConcurrent": 2,
    "cpus": 4, "memoryMb": 8192, "checkTimeoutMinutes": 20,
    "setupAllowedHosts": ["registry.npmjs.org"],
    "hookAllowedHosts": [],
    "allowUnsafeLocal": false
  },
  "integration": {
    "branchPrefix": "smartflows/",  // GitHub tasks use their indexed branch
    "hotFiles": ["package.json", "**/package.json", "pnpm-lock.yaml", "package-lock.json", "yarn.lock"],
    "reviewWaves": "every"          // "every" | "final"
  }
}
```

- **Raw and effective schemas are separate.** Every raw slot is optional, so overriding only `checks` parses. A supplied slot replaces the preset slot as a whole, and its missing fields take schema defaults.
- **Disabled behaviour:** `implement` and `check` refuse with a message naming the exact setting to change.
- **`full-factory`:** `builtin:code-review` then `builtin:security` per task, with `builtin:integration-review` after every wave.
- **`quick-build`:** one `builtin:code-review` pass per task, and one final integration review.
- **Validation:** `validateAgentReferences` covers builder, override and reviewer IDs when enabled. A key-parity test keeps `schemas/smartflows.schema.json` in step.

### Canonical artifacts and derived state

Records are write-once. A new attempt creates a new file.

```text
tasks/<slug>/
  04-implementation.md                 rendered summary
  data/04-implementation/
    index.json                         rebuildable list of records and hashes
    runs/run-01.json                   base SHA, branch, backend, graph and master SHAs
    runs/run-01-end.json               stop reasons with links to evidence
    T01/build-01.json                  cause, agent, base and tree SHAs, audit, report
    T01/check-01.json                  tree SHA, graph SHA, config hash, image digest, results
    T01/review-01.json + .md           findings with code_location anchors
    T01/ledger-01.json                 code ledger bound to a tree SHA
    T01/landing-01.json                parent SHA, commit SHA, patch ID
    W0/...                             wave checks, integration reviews, fix attempts
    escalations/E01.json               PLAN_INVALIDATED record
    decisions/D01.json                 human acknowledgements and dismissals
```

- `manifest.json` holds only a small pointer to `index.json`, so task lists stay light. If the index is missing or stale, it is rebuilt by scanning the records.
- Full logs stay in the gitignored `.smartflows/logs/`. Records keep a bounded, secret-redacted tail.
- Lean PR mode ignores attempt records but keeps runs, landings, escalations and decisions.

`evaluateImplementationState({ graph, records, gitFacts, config, leases })` is pure, and the caller supplies the git facts. `evaluateTaskState` takes its result as an optional input.

A task is **landed** only when all of these hold:

1. A landing record exists.
2. Its `taskSpecSha256` matches the current graph node. The hash covers ID, slug, title, spec, owned paths and verify commands. It excludes `wave` and `dependsOn`, which normalization may change.
3. Its commit is an ancestor of the integration tip.

Equality of base SHAs is never required, because GitHub artifact commits also move the tip. For the same reason, gate records store a `codeTreeSha`, which is the tree with `tasksDir` removed. Gate validity compares that value.

### Git model: checkpoint refs, disposable build trees and CAS landing

| Ref or directory | Purpose |
|---|---|
| `refs/heads/smartflows/<slug>` | Integration branch, advanced only by landings and GitHub artifact commits |
| `refs/smartflows/<slug>/T01/build-01` | Private checkpoint that keeps an attempt's objects alive |
| `~/.smartflows/work/<repoId>/<runId>/` | Disposable `0700` build tree |

**Build trees**

- The host materializes a tree with a private index (`git read-tree`, then `git checkout-index`) into an external directory. The owner file is written first, so a concurrent `doctor` cannot prune a live tree.
- These directories are deliberately not registered with `git worktree add`. They provide the same isolation without a `.git` pointer to the real repository, without `post-checkout` hooks, and without metadata that `git worktree prune` could remove.

**Base and branch**

- The base is the primary checkout's committed `HEAD`, or the indexed branch tip for GitHub tasks. It is recorded once.
- Uncommitted edits are excluded. The preview warns when dirty paths intersect any task's `ownedPaths`.
- If `smartflows/<slug>` exists in local mode but no run record accounts for it, stop. Never reset it.

**Local mode**

- The branch advances with `git update-ref <ref> <new> <old>`, which is a compare-and-swap (CAS).
- There is no persistent worktree, no index entry and no remote requirement. `tasks/<slug>/` stays in the primary checkout.
- Refuse if the branch is checked out anywhere SmartFlows does not own.

**GitHub mode.** The branch is checked out in the Phase 2 worktree. Under the per-slug landing mutex:

1. Verify that no rebase or merge is in progress and that nothing outside `tasksDir` is dirty.
2. Fast-forward with hooks disabled.
3. Write the landing record.
4. At wave boundaries, run the milestone sync before releasing the mutex.

### Task pipeline and wave scheduling

```mermaid
flowchart TD
  A[Preflight: approval, graph SHA, sandbox, baseline checks] --> B[Ready tasks in lowest open wave]
  B --> C[Build tree at integration tip + setup]
  C --> D[Builder in sandbox]
  D --> E[Capture tree, store checkpoint, audit diff]
  E -->|out of scope| R[Repair round]
  E --> F[Commit hooks in sandbox]
  F --> G[Checks on a clean copy of the captured tree]
  G -->|fail| R
  R -->|rounds left| D
  R -->|exhausted| P[Pause with a typed reason]
  G --> H[Ordered code review passes]
  H -->|BLOCKER or MAJOR| D
  H -->|plan_invalidated| X[Escalate]
  H --> L[Serialized landing]
  L --> W{Wave complete?}
  W -->|no| B
  W -->|yes| I[Wave checks and integration review]
  I --> B
```

- **Baseline:** configured checks run once on the base tree. If they already fail, pause as `baseline-red` so builders are not blamed. A human can acknowledge and continue.
- **Waves:** a wave opens only after the previous wave has landed and passed its wave gate. Wave 1 trees therefore always contain Wave 0's contracts.
- **Concurrency:** bounded by provider slots and `sandbox.maxConcurrent`. One `implement` lease covers the task slug.
- **Builder context:** the task spec, the approved plan, human notes and prior failures come from a read-only mount outside the repository.
- **Builder report:** a structured summary, tests added, ledger entries, an optional no-change reason and an optional escalation.
- **Fallback:** on quota or login failure, reset to the attempt's starting tree before trying the next agent.

**Setup and dependency cache**

- `worktreeSetupCmd` runs with registry access and no credentials.
- `cachePaths` are cached by setup command, key-file hashes, image digest and architecture.
- The shared cache is written only from trees with no builder changes, so one task cannot poison another.
- If the builder changes a key file, `lockfileCmd` (when set) runs in a credential-free setup session and the tree is captured again. Setup then re-runs into a task-private cache.

### Exact diff audit with path classes and hot files

`diffAudit.ts` reads `git diff --raw -z --no-renames`, so a rename is judged as a delete plus an add. A new exact glob matcher puts each path into the first matching class:

| Class | Rule | Result |
|---|---|---|
| Forbidden | `tasksDir`, any `.git` path, submodule entries, symlinks escaping the repo | Always rejected |
| Protected | `.github/workflows/**`, `.husky/**`, `.claude/**`, `.codex/**`, `.mcp.json`, `opencode.json`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `.gitattributes`, `smartflows.json`, and any repo-tracked hooks directory | Needs exact ownership **and** a recorded human acknowledgement |
| Owned | Matches the task's `ownedPaths` | Allowed |
| Hot | Unowned, but matches `integration.hotFiles` | Allowed, flagged, landed serially |
| Out of scope | Everything else | Repair prompt listing the paths, then pause |

- The Hot class is what makes the clarified collision policy reachable. Two tasks that both own a file never share a wave.
- The split prompt tells the decomposer not to list hot files in `ownedPaths` merely because a task adds a dependency. A task whose main purpose is that file should still own it.
- Default hot files are manifests and lockfiles only. Repos opt in barrel exports and generated schemas, because a default of `**/index.ts` would let any task edit any index file.

### Zero-token gates before review, with bounded self-repair

- Gate order is always audit, hooks, checks, then AI review. No reviewer runs while an earlier gate is red.
- The candidate tree is captured first. Hooks and checks then run on a clean copy with only the dependency cache added, so ignored or leftover files cannot cause a false pass.
- If a hook reformats files, capture and audit again before checks.
- On failure, the builder receives the exact command, exit code and bounded output. `autoRepairRounds` is one shared budget per task per invocation.
- If the same failure occurs twice in a row, stop repairing early and pause.
- Timeouts and out-of-memory kills are recorded separately from failures, because repair prompts would not fix them.

`smartflows check` runs the audit and checks and uses no tokens. It targets the integration tip for landed tasks and the latest checkpoint otherwise. A pass is never inferred from a different tree.

### Serialized landing, crash recovery and review carryover

Only one landing runs at a time per slug, lowest ready task ID first.

1. Under `task.lock`, re-read approval, graph SHA and stop requests. Pause if approval or the graph changed.
2. If the tip equals the task's base, use the verified tree directly.
3. Otherwise compute the rebased tree with `git merge-tree --write-tree`, which needs no working tree and runs no hooks. On conflict, pause as `rebase-conflict`.
4. After any rebase, repeat the audit, hooks and checks. If a dependency manifest or lockfile changed, setup re-runs first.
5. Review approval carries over only when `git patch-id --stable` is unchanged. Otherwise the last pass runs again.
6. Create the commit with `git commit-tree`, compare-and-swap the branch, then write the landing record.

Commits carry `SmartFlows-Task`, `SmartFlows-Build` and `SmartFlows-Spec` trailers. If the process dies between the branch update and the record, resume rebuilds the record from those trailers and does not land twice.

If the compare-and-swap fails because the tip only gained commits, land again on the new tip. If history was rewritten, pause as `branch-diverged`.

### Code reviews, integration reviews and the strict code ledger

- Passes run forward only. When pass *k* finds a `BLOCKER` or `MAJOR`, the builder revises, the gates re-run, and pass *k* runs again. Passes after the first also receive the diff since pass 1 approved.
- Approval requires both the reviewer's approving verdict and zero open `BLOCKER` or `MAJOR` findings, computed by the engine.
- Reviewers avoid the family of the agent that actually built the code, including after a fallback. Records store the actual reviewer.
- Each wave gate runs `implementation.checks` on the integration tip, then `integrationReviewPasses[]`. With `reviewWaves: "final"`, only the checks run on earlier waves.
- Integration findings go to a fix attempt whose owned paths are the union of that wave's tasks. It passes the same gates and lands as its own commit.
- New rubrics are `builtin:code-review` and `builtin:integration-review`.

**`LedgerVerifier` changes for `targetKind: 'code'`**

- Replace `default: break` with a violation, so every plan-only resolution is rejected.
- `fixed` requires a cited file or test that exists in the target tree, or that appears as a deletion in the diff.
- Keep the 40-character minimum for `rejected_false_positive` and 20 for `plan_invalidated`.
- Add `computeActiveCodeFindings()`, since the existing function reads only plan reviews.
- Add a `CodeLedgerArtifactSchema` bound to a tree SHA, plus `code_finding` and `integration_finding` entry kinds.
- Error text names the correct ledger file.

In `web/src/model/findings.ts`, `plan_invalidated` gets its own bucket and `rejected_false_positive` is matched explicitly. Unknown values must no longer count as rejected.

### `PLAN_INVALIDATED` escalation and amend-mode split

1. A builder report or ledger entry raises the escalation. `E01.json` stores the task and finding IDs, evidence, affected plan headings, proposed plan delta and current master SHA.
2. The scheduler starts nothing new. Running siblings finish their current step and checkpoint. Landed work stays.
3. **Revise Master Plan** adds the escalation as a human note and passes it to `runMaster`. The human then reviews and re-approves.
4. `split` runs in **amend mode** whenever any task has landed, including through `approve --split`.
5. `implement --resume` continues. Landed hashes still match, so finished waves trigger no builder calls.

**Amend mode**

- The decomposer receives the current graph and the landed task IDs. It returns only changed, added and removed unlanded nodes, plus the IDs that stay unchanged.
- The engine splices landed and unchanged nodes back byte for byte. It rejects any output that alters a landed node.
- `validateAndNormalizeTaskGraph` gains `frozenTaskIds`. Frozen nodes are never rewritten, and new nodes are placed after the last landed wave. Without this, a new contract task would be forced into Wave 0 and added as a dependency of finished work.
- Work that must change a landed task becomes a follow-up task.
- Revision and amend runs use a snapshot of the integration tip, so planners see the code that exists. Protected paths in that snapshot are restored from the run's base commit.

A human can instead dismiss an escalation with a rationale of at least 20 characters. The finding then reopens and needs a normal resolution.

### Sandbox drivers and per-phase sessions

```ts
interface SandboxDriver {
  id: 'docker' | 'tart' | 'fake' | 'unsafe-local' | 'bwrap' | 'relayrunner'
  probe(): Promise<SandboxReadiness>
  open(spec: SandboxSpec): Promise<SandboxSession>
  reapOrphans(isOwnerAlive: OwnerCheck): Promise<string[]>
}
interface SandboxSession {
  exec(cmd: string[], opts: ExecOptions): Promise<ExecResult> // streams, honours AbortSignal
  close(): Promise<void>                                      // idempotent, force-removes
}
```

Each phase gets its own session, because network and credentials differ:

| Phase | Tree | Credentials | Network |
|---|---|---|---|
| Setup | Read-write | None | `setupAllowedHosts` |
| Build | Read-write | Selected provider only | That vendor's endpoints |
| Hooks and checks | Read-write, disposable copy | None | None (hooks may use `hookAllowedHosts`) |
| Review | Read-only | Reviewer's provider only | That vendor's endpoints |

- **Docker:** non-root user, all capabilities dropped, `no-new-privileges`, read-only root filesystem, and PID, CPU and memory caps. The Docker socket is never mounted.
- **Tart:** ephemeral clone of a SmartFlows **Linux** guest that shares its toolchain recipe with Docker. A custom `sandbox.image` may be a macOS guest, but this phase does not test that.
- **Bubblewrap and RelayRunner:** interface, doctor detection and docs only. Selecting either fails with a pointer to the docs.
- **`auto`:** Tart then Docker on macOS, Docker on Linux. It never selects `unsafe-local`.
- **`unsafe-local`:** needs both `allowUnsafeLocal: true` and `--sandbox unsafe-local`, and shows a persistent warning. It suspends invariant 1, so its records are marked unsandboxed.

`smartflows sandbox build` prepares the image. `smartflows sandbox prune` removes stale resources and unused caches.

### Guest runner and the host-side `SandboxedProvider`

`cli-agents` providers find and spawn a host binary and create host temp files. `CliRunRequest` has no spawn override. Wrapping individual command lines would mean reimplementing argument building, stream parsing and schema repair for four CLIs.

- A small bundled script, `guest/runner.ts`, uses `cli-agents` **inside** the guest. The request arrives on stdin. `CliEvent` lines and a final result leave on stdout. Prompt files and config directories therefore resolve inside the guest.
- On the host, a `SandboxedProvider` is registered as an override in a run-specific `CliAgentRegistry`. `RunQueue` locks, live events and cancellation keep working.
- Builders and reviewers both use this path. Host-side Zod validation treats all guest output as untrusted.

### Guest git repository with a synthetic base commit

The host `.git` is never mounted. The guest receives a throwaway repository instead:

- One root commit whose tree equals the task's base tree. It has no remotes, no parent history and no pointer to the host.
- The runner creates it before setup and asserts that `HEAD^{tree}` equals the expected SHA.
- `git status`, `git diff`, lint-staged and `vitest --changed` therefore work normally.
- The host ignores any guest `.git` content. It captures files using the real git directory and a private index.

### Tart Linux guest specifics

These are deliverables of the Tart recipe, and Slice 0 confirms them:

- **Guest agent:** the image includes `tart-guest-agent`, which `tart exec` needs. `probe()` checks that it responds.
- **File ownership:** VirtioFS exposes host-owned files. At session start, a root step remaps the `builder` user to the host UID and GID and then drops privileges. If that proves unreliable, copy the tree to the guest disk and stream results back as a validated archive.
- **Routing to the proxy:** use host-only networking. The egress proxy binds to the VM gateway address on a per-session port. A root-owned guest firewall allows only that address and port, and the `builder` user has no `sudo`.
- **Networkless phases:** no proxy starts, and the firewall drops all non-loopback traffic.

### Locks, badges and typed pause reasons

`evaluateCommandConflict` becomes an exhaustive `Record<CommandKind, Record<CommandKind, …>>`, so a new command cannot compile without a decision. Existing cells keep their current behaviour. New cells:

| Starting | Blocked while running | Allowed alongside |
|---|---|---|
| `implement` | `plan`, `clarify`, `master`, `approve`, `split`, `implement`, `check` | `suggest`, `review-suggestion`, `review-master` |
| `check` | `split`, `implement`, `check` | Everything else |
| `plan`, `master` | `implement`, `check` | Existing rules |
| `clarify`, `approve` | `implement` | `check`, plus existing rules |
| `split` | `implement`, `check` | Existing rules |

**Badges**

| Badge | Meaning |
|---|---|
| `IMPLEMENTING` | An `implement` lease is live. Takes precedence over `RUNNING`. |
| `IMPLEMENTATION_PAUSED` | Work remains and a human should act. Carries a reason. |
| `PLAN_INVALIDATED` | An open escalation exists and the master SHA has not changed since. Once the plan is edited, normal master badges take over. |
| `READY_TO_MERGE` | All waves and final reviews verify the current code tree. |

**Pause reasons:** `checks-failed`, `scope-violation`, `protected-path`, `rebase-conflict`, `review-blocked`, `hook-blocked`, `baseline-red`, `approval-changed`, `branch-diverged`, `sandbox-unavailable`, `agent-unavailable`, `resource-limit`, `wave-complete`, `batch-time-limit`, `stopped`, `interrupted`.

Reasons come from the run-end record and its evidence. A missing run-end record with no live lease means `interrupted`. The CLI, Wave Board and GitHub all use this list.

The web `LifecycleStageId` gains an `implement` stage after `approved`. It appears only when implementation is enabled or records exist, so planning-only tasks look the same as today. `deriveNextAction()` and `deriveLifecycleStages()` get explicit branches for the new badges.

### CLI and `SKILL.md`

- `implement` and `check` take the flags in the brief and delegate to `serve` like existing commands.
- `--wave` and `--task` refuse to run if dependencies have not landed.
- `implement --task T03` resumes from the latest checkpoint. `--fresh` discards unlanded checkpoints and rebuilds from the current tip, which is also the usual way out of a rebase conflict. `--note` adds human guidance.
- `--resume` continues all remaining work and can be combined with `--task` or `--wave`.
- The preview shows minimum and worst-case run counts. Per task, the worst case for builder runs is `1 + autoRepairRounds + sum(defaultReviseRounds)`.
- `smartflows run` continues into `implement` only when it is enabled, the plan is human-approved, and the run was started from the CLI or UI.
- `wait` returns 0 for `READY_TO_MERGE` and 42 for paused or invalidated tasks.
- On `READY_TO_MERGE`, print the branch, SHA and copy-paste merge commands.
- `SKILL.md` tells host agents to ask the human before starting `implement`.

### Server API and Web UI

**Server**

- New actions on the existing `/api/tasks/:slug/actions/:action` dispatcher: `implement`, `check`, `stop-implementation`, `dismiss-escalation`, `ack-protected-paths` and `ack-baseline`. This keeps the current project lookup and `wait: true` behaviour.
- `cancel` still marks the whole task `CANCELLED`, and must now also abort the scheduler. `stop-implementation` only stops the run. It writes a stop request file that the scheduler polls, so it also works on a run started by another process.
- New reads: `GET /api/tasks/:slug/implementation` and a size-capped `/implementation/diff?task=T01`.
- One new live event, `implementation-updated`. All routes sit behind the existing host, origin and session guards.

**Web**

- `TaskDagView` becomes the Wave Board. Each card shows one status, check and audit results, pass badges and one primary action. Other actions sit in a menu.
- `FindingsTab` shows `file:line` anchors and links to the diff.
- `HomeView` and `TaskWorkspace` show an escalation banner with **Revise Master Plan**.
- A new Implementation settings tab and a sandbox section in `DoctorTab`.

### GitHub milestone sync

- The engine exposes an awaited `onMilestone` hook that the GitHub manager connects to a new `GateSyncer.syncMilestone()`. It ignores only the calling `implement` lease and shares the landing mutex. The normal in-flight skip is unchanged.
- Milestones are wave completion, pause, escalation and `READY_TO_MERGE`. `computeSyncFingerprint` includes an implementation digest, so each milestone posts once.
- Milestones edit the existing status comment. New pings go out only for pauses, escalations and `READY_TO_MERGE`.
- `IMPLEMENTATION_PAUSED` and `PLAN_INVALIDATED` join `HUMAN_GATE_BADGES`. `READY_TO_MERGE` joins both that set and `TERMINAL_BADGES`.
- A direct CLI run with no server does not sync. The server catches up on its next gate sync.
- No GitHub event can start `implement`. The PR stays a draft until a human changes it.

### Delivery slices, starting with the dependency spike

| Slice | Contents | Exit condition |
|---|---|---|
| 0 | Spike on external assumptions | Each row below confirmed, or its fallback chosen |
| 1 | Schemas, config, presets, badges, conflict matrix, strict code ledger | Existing behaviour unchanged |
| 2 | Driver interface, fake driver, git plumbing, audit, checks, `check` | Zero-token gate tests pass |
| 3 | Builder, scheduler, landing, resume | Multi-wave fake run lands cleanly |
| 4 | Reviews, wave gates, escalation, amend split | Escalate, revise and resume test passes |
| 5 | Docker and Tart drivers, auth bridge, proxy, hooks, images, doctor | Live smoke test on both platforms |
| 6 | CLI, API, Wave Board, settings, `SKILL.md` | API and UI model tests pass |
| 7 | GitHub milestones, hook routing for sync, docs | Extended GitHub e2e test passes |

Slices 5 and 6 can run in parallel after slice 4. `implement` stays marked experimental until slice 5 passes on real hosts.

**Slice 0 assumptions**

| Assumption | Fallback if false |
|---|---|
| Registry overrides work for real provider IDs. A reviewer confirmed this from the type definitions, but it has not been run. | Small additive `cli-agents` release |
| `mode: 'write'` works with structured output on all four CLIs | Builder writes its report to a dedicated output mount |
| Each CLI honours `HTTPS_PROXY` | Mark that provider unavailable for building |
| Each CLI logs in from staged credentials | Mark that provider unavailable for building |
| Tart supports streamed exec, read-only mounts and host-only networking | Pin a minimum version, or use Docker on macOS until resolved |
| Installed git supports `merge-tree --write-tree` and `--attr-source` | Doctor enforces a minimum git version (expected 2.41) |

## Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| Crash mid-build | The lease is reaped. Resume starts a new attempt from the last checkpoint, or the task base if none exists. |
| `doctor` or `serve` prunes a paused build tree | Harmless. The checkpoint ref recreates it. |
| Crash between branch update and landing record | The record is rebuilt from commit trailers. |
| Builder makes no changes | If checks pass and the report explains why, review it as a no-op. Otherwise use a repair round. |
| Flaky check | Every run is recorded. A human can re-run `check`. |
| Hook needs a host-only tool or blocked network | Pause as `hook-blocked`, with guidance on image extension or `hookAllowedHosts`. |
| Master plan edited during a run | Detected before the next landing, then pause as `approval-changed`. |
| Human commits to the integration branch | Later landings build on it. Final checks and integration review must pass again on the new tree. |
| Lockfile conflict during rebase | Pause, per the clarified policy. `--fresh` rebuilds the task on the new tip. |
| Two tasks escalate together | Both are recorded, and one revision can resolve both. |
| No cross-family reviewer available | Use another CLI in the same family with a visible warning. If none exists, pause as `agent-unavailable`. |
| Reviewer cites a missing file or line | Keep the finding and mark its anchor unresolved. |
| Login expires in the guest | Restage once, then use the fallback agent or pause. |
| Sandbox teardown fails | Report the resource name. `doctor` and `serve` retry from owner records. |
| Local task in a repo with no remote | Works. Local mode never fetches. |
| Repo with no commits | Refuse, because there is no base to branch from. |
| Repo uses submodules or Git LFS | Preflight warns. Submodules are not populated, and LFS files appear as pointers. |
| `commit.gpgSign` is enabled | Pass `-S` to `git commit-tree`. If signing fails, pause rather than create unsigned commits. |
| Task cancelled mid-run | Abort sessions, keep the branch and refs, write no landing. |
| Disk pressure | Doctor reports usage, and `sandbox prune` evicts unused caches. |

## Security & Policy Guardrails

### The host never executes builder-authored code

- **Checks, hooks, setup, builders and reviewers all run in the sandbox.**
- **Reviewers are included** because read-only tool flags do not stop a CLI from loading project config. A builder could add `.claude/settings.json` with a startup hook. Review trees also restore protected agent config from the base commit, so a builder cannot steer its own reviewer. The diff still shows the change.
- **Host-side planning runs** on a branch with landed code get the same protected-path restoration.
- **Host git is hardened.** Calls touching built code use:
  - an explicit git directory and a private index;
  - `core.hooksPath` pointing to an empty directory;
  - `core.fsmonitor` disabled;
  - an empty attribute source, so in-tree `.gitattributes` cannot trigger filter or merge drivers;
  - `--no-ext-diff` and `--no-textconv` for diffs.
- The host never follows symlinks out of a build tree.

### Git hook routing for commits, artifact sync and push

Project hooks are honoured but run where builder code is safe. `--no-verify` is never used. `hooks.ts` finds the single effective hooks location and its config scope:

| Effective hooks | Where they run |
|---|---|
| Repository scope: `.git/hooks`, a local `core.hooksPath`, or a tracked directory such as `.husky` | In the sandbox, against the guest repository |
| Global or system scope, outside the repo (for example a company secret scanner) | On the host, with an explicit git directory and private index, from an empty working directory |

The empty directory means a global hook can inspect git objects but cannot reach builder files to execute them. If it needs working files, it fails and the task pauses as `hook-blocked`.

There are three separate paths:

1. **Builder code commits.** The runner performs a real `git commit` in the guest with repository hooks active. On success, the host creates the matching commit from the audited tree with `git commit-tree`. A message changed by a hook is validated and size-capped before use.
2. **`GateSyncer` artifact commits.** Before any code has landed, the synchronous `commitTaskDirectory` stays exactly as it is. Once a landing record exists, `syncNow` awaits a new `commitTaskArtifacts()`:
   - build the candidate tree from the tip plus `tasks/<slug>/` only;
   - run hooks through the routing above;
   - create the commit, compare-and-swap the branch, and refresh the worktree index.
3. **Push.** Once built code exists:
   - run the `pre-push` hook through the same routing and record the pass against the exact commit SHA;
   - push that explicit SHA from the git directory with hooks disabled for the call.

   Naming the SHA leaves no gap between what was verified and what is pushed. Hooks that need network can use `hookAllowedHosts`. Otherwise the task pauses with a copy-paste push command.

### Credential bridge

Credentials are streamed over the runner's stdin into a memory-backed, writable guest home. They never appear in arguments, container environment or a host temp file. Nothing is written back.

| Provider | Source | Guest location and filter |
|---|---|---|
| Claude Code (Linux) | `~/.claude/.credentials.json` | Same path under the guest `HOME`. Never the whole directory. |
| Claude Code (macOS) | User-supplied `CLAUDE_CODE_OAUTH_TOKEN` from the vendor's setup command | Runner process environment. SmartFlows never reads the Keychain. |
| Codex | `$CODEX_HOME/auth.json` | Guest `CODEX_HOME`. Refused if it holds an API key. |
| OpenCode | Its auth file | Guest XDG data directory. Only the selected subscription entry is copied. |
| Antigravity | Exact files confirmed in Slice 0 | Unavailable for building until confirmed |

- Remove the refresh token where the format allows, so a guest refresh cannot log the host out. The access token must outlast the step timeout.
- If a login cannot be bridged safely, doctor marks that provider unavailable for building and the fallback chain applies.
- Environment allowlisting applies on the host and again in the guest. `*_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `SSH_AUTH_SOCK`, `~/.ssh` and `~/.aws` are never forwarded.

### Enforced network egress

- Phases with network use an allowlisting `CONNECT` proxy that is the guest's only route out. On Docker, the container sits on an internal network with a proxy sidecar. On Tart, the host-only setup above applies.
- The proxy matches host names, resolves DNS itself, rejects private and loopback addresses, and requires a per-session token. It does not intercept TLS.
- Networkless phases use `--network=none` on Docker and the drop-all firewall on Tart.
- `verifyCommands` come from a model, so they never get network. Loopback still works for local test servers.

### Sandbox ownership and reaping

- An owner record with PID and process start time is written **before** each container, VM or proxy is created.
- Containers carry `smartflows.managed`, run and session labels. Tart clones use an `sf-` name prefix.
- Sessions close on completion, failure, abort and timeout. Cancellation removes the container or VM itself, since killing only the client process would leave the guest running.
- `serve` startup and `doctor` reap resources whose owner is dead, using `isProcessOwnerAlive`. Live ones are left alone.

### Remaining rules

- All git, Docker and Tart calls use argument arrays. Branch names are validated with `git check-ref-format`.
- Guest output is size-capped, schema-validated, secret-redacted and escaped before it reaches records, the UI or GitHub.
- No force-push, no push to the base branch, no automatic merge.

### Decisions the human accepts by approving this plan

1. Repository hooks run in the sandbox instead of on the host once built code exists.
2. A prompt-injected builder can read the one vendor credential it uses. The egress allowlist limits where it can be sent but does not remove the risk.
3. Claude Code on macOS may need a one-time token setup.
4. Projects that need Xcode or macOS-only tools are not covered by this phase's tests.
5. Existing `full-factory` and `quick-build` users will see `smartflows run` continue into builds after human approval and batch confirmation.

## Verification Strategy

### Zero-token automated tests

Run `pnpm typecheck && pnpm test && pnpm build`. Tests use `FakeProvider`, the fake driver and real temporary git repositories. Existing tests pass unmodified, apart from additions to exhaustive lists.

| Area | Must prove |
|---|---|
| Compatibility | Planning config is unchanged for all presets. Planning-only tasks show the same stepper. |
| Config | Raw slots are optional, arrays replace, disabled mode gives a clear message, and JSON Schema keys match. |
| Primary checkout | `HEAD`, index, stash list, status and hashes of dirty files outside `tasks/<slug>/` are identical after a full run, a crash and a cancel. |
| Task location | A local task's `taskDir` is unchanged before, during and after `implement`, including with no remote. |
| Scheduling | Wave 1 trees contain Wave 0's landed commits. Concurrency caps hold. |
| Audit | Table tests for globs, renames, deletes, escaping symlinks, submodules, and hot, protected and forbidden paths. |
| Gate order | Zero reviewer calls while checks fail. An ignored-file false pass is caught. A reformatting hook triggers a new audit. |
| Hot files | Two tasks editing an unowned `package.json` land serially with re-checks. A real conflict pauses. |
| Host isolation | A malicious hook, a poisoned agent settings file and a hostile `.gitattributes` each fail to write a sentinel file on the host. |
| Hook routing | Repository hooks reach the sandbox. Global hooks still run on the host. A networked `pre-push` pauses clearly. |
| Reviews | Passes never run backwards, builders never review themselves, and every plan resolution is rejected in a code ledger. |
| Escalation | A fake decomposer that rewords every task cannot change landed nodes. Resume makes no builder calls for landed work. |
| Durability | Pause, exit the process, run `doctor`, then resume without losing work. |
| Crash recovery | Kill at each boundary, especially between branch update and landing record. No duplicate commit results. |
| Conflict matrix | Every command pair has an asserted verdict. |
| Drivers | Exact Docker and Tart arguments, no secrets in arguments or environment, and removal on every exit path. |
| Guest repository | Base tree SHA matches, and `git status` is clean before the builder starts. |
| Auth bridge | Poisoned API keys never reach the guest, and OpenCode entries are filtered. |
| GitHub | One update per wave, successful resume after an artifact commit, and no `gh` calls when disabled. |
| UI models | New badges, stages, next actions, wave board state and finding buckets. |

### Opt-in live smoke test

Add `pnpm smoke:sandbox`, modelled on `scripts/m0-smoke.ts`. On a Mac with Tart and a Linux host with Docker, it confirms that:

1. Each available CLI completes a small write task from bridged credentials.
2. Host files, other build trees and disallowed domains are unreachable.
3. No VM, container or proxy remains after success, cancel, timeout or killing the parent process.
4. The host login still works afterwards.
5. Files written by a Tart guest are readable and correctly owned on the host.

### Acceptance run

On a sample repository with deliberate uncommitted edits, run a three-wave graph that includes one failing check, one hot-file collision and one escalation. It passes when the task reaches `READY_TO_MERGE`, `main` and the primary checkout are untouched, landed waves were not rebuilt, and the printed merge commands work.

## Explicit Non-Goals

- Merging to `main` or any user branch, including a `smartflows land` command.
- Working Bubblewrap or RelayRunner execution. This phase ships the interface, detection and docs only.
- Raw API keys, direct model calls, or extracting tokens from the Keychain.
- Starting implementation from GitHub issues, labels or comments.
- Automatic resolution of rebase conflicts, including lockfile conflicts.
- Including uncommitted primary-checkout edits in builds.
- Re-opening or rewriting landed commits.
- Tested macOS guest images, Xcode builds, populated submodules or Git LFS content.
- Claiming that a sandbox fully protects the vendor credential a builder uses.
- A database, shared multi-user subscriptions, or public exposure of `smartflows serve`.
