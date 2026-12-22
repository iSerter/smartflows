# Task Brief: Phase 3 — Sandboxed Worktree Implementation Factory (`M5`)

## 1. Objective

Implement **Phase 3 (`M5`)** from [tasks/01-smart-dev-workflows/02-master-plan.md](../01-smart-dev-workflows/02-master-plan.md) (`§2.4`, `§4.1`, `§5.2`, `§7.3`): extend SmartFlows from an approved plan and decomposed `data/03-task-graph.json` into a **sandboxed, wave-ordered, multi-agent worktree implementation and verification factory**—without breaking any Phase 1 local MacBook planning workflows, the revamped Web UI, or Phase 2 optional GitHub/dev-server automation.

Specifically, deliver:
1. **Wave-Ordered Worktree Execution Engine (`smartflows implement` & `smartflows check`):** Execute decomposed `03-task-graph.json` waves in isolated external git worktrees—landing Wave-0 shared contracts first, verifying diffs against `ownedPaths`, running deterministic build/lint/typecheck/test gates *before* AI code review, running ordered cross-family read-only `codeReviewPasses[]` and wave/final `integrationReviewPasses[]` verified by `LedgerVerifier`, and cleanly integrating finished wave branches.
2. **OS/VM Builder Sandboxing:** Confine all `mode: 'write'` builder runs and verification commands inside a pluggable sandbox boundary (**[Tart](https://github.com/cirruslabs/tart)** VMs on macOS, **Docker** or **Bubblewrap (`bwrap`)** on Linux, or **RelayRunner** isolated Linux VMs) with restricted network/secrets and zero ambient AI API keys.
3. **`PLAN_INVALIDATED` Escalation, Config/Presets & Workbench UX:** Activate the `"full-factory"` and `"quick-build"` presets with the optional `implementation` config block, wire `PLAN_INVALIDATED` escalations smoothly back into the Planning Workbench, and extend the Web UI, CLI, `SKILL.md`, `doctor`, and optional Phase 2 GitHub PR sync to monitor and steer implementation runs end to end.

### Core Product Constraints
- **100% Additive & Local-First Compatible:** Existing planning-only presets (`plan-standard`, `plan-deep`) and local MacBook workflows (`git.autoCommit: false`, `github.enabled: false`) must remain unchanged when `implementation` is not invoked.
- **Dirty-Checkout Safe:** Implementation runs must **never** run `git checkout`, mutate tracked/untracked files, or auto-commit on the user's primary working tree. All code-writing happens in isolated external worktrees (`~/.smartflows/work/` / task worktree branches) with explicit, auditable branch/merge integration.
- **Subscriptions Only, Read-Only Reviews:** All builder runs use vendor CLIs over existing user subscriptions (stripping `*_API_KEY` env vars inside sandboxes too). All `codeReviewPasses[]` and `integrationReviewPasses[]` strictly run in `mode: 'read-only'` with shell/write/web tools disabled.
- **Batch Defaults, Zero Iteration Ceilings:** `defaultReviseRounds` and deterministic retry counts govern only how much runs automatically in one batch before pausing for human direction—humans can trigger additional check, review, revise, or re-plan cycles without hard limits.

---

## 2. Core Deliverables

### 2.1 Configuration, Presets & Canonical Artifacts (`implementation` Block)
- **Optional `implementation` Config Block (`smartflows.json` + JSON Schema + Settings UI):**
  - Activate `"full-factory"` and `"quick-build"` presets in `src/schemas/presets.ts` with complete `implementation` defaults while keeping `"plan-standard"` and `"plan-deep"` planning-focused.
  - Follow the `§4.1` unambiguous slot-override rule for `implementation` slots:
    - `builder`: default agent ID (and optional per-wave/per-task override or fallback policy) running in `mode: 'write'`.
    - `checks`: default deterministic verification commands (e.g., typecheck, lint, test) combined with each task node's `verifyCommands[]`.
    - `worktreeSetupCmd`: optional command executed once per fresh build worktree (e.g., installing/linking dependencies) with clear caching/timeout rules.
    - `codeReviewPasses[]` and `integrationReviewPasses[]`: ordered arrays using the existing `ReviewPassConfig` schema (`id`, `rubric`, `reviewers`, `count`, `defaultReviseRounds`).
    - `sandbox`: backend selection (`auto` | `tart` | `docker` | `bwrap` | `relayrunner` | explicit unsandboxed local opt-in only if intentionally allowed for dev/testing with loud warnings), network/mount policy, and resource/timeout caps.
    - `integration`: branch naming/merge policy (integrating cleanly onto a task integration branch such as `smartflows/<slug>` without touching the user's primary checkout).
- **Canonical Implementation Artifacts (`tasks/<slug>/data/` + Rendered `.md`):**
  - Persist machine-readable implementation state (per-task build status, commit/tree SHAs, deterministic check runs, `ownedPaths` diff audits, code-review JSONs with `anchor.kind === 'code_location'`, code ledgers validated via `LedgerVerifier`, integration review verdicts, and `PLAN_INVALIDATED` escalations) under `tasks/<slug>/data/` with deterministic human-readable `.md` summaries—preserving the artifact-and-hash state machine (zero database dependency, no fragile mutable step cursor).
  - Extend `TaskManifestSchema`, `CommandKindSchema`, `evaluateTaskState()`, `task.lock`, and the `inFlight[]` command conflict matrix (`src/engine/locks.ts`, `src/engine/state.ts`) so `implement` and `check` coordinate safely with concurrent planning/review commands and respect human `"APPROVED"` provenance (`approval.status === 'APPROVED'` required before `implement` by default).

### 2.2 Wave-Ordered External Worktree Execution & Diff Enforcement
- **Wave-0 Contracts & DAG Wave Scheduler:**
  - Read validated `data/03-task-graph.json` and execute waves strictly in order: **Wave-0 shared contract tasks first** (`isSharedContractWave0` / `wave === 0`), landing their verified commits onto the task's integration branch before Wave 1+ worktrees branch from that updated base.
  - Execute independent tasks within a wave concurrently up to provider concurrency (`~/.smartflows/locks/<provider>.lock`) and sandbox concurrency limits, with each task isolated in its own external `0700` worktree under `~/.smartflows/work/<repoId>/<runId>/`.
  - Reuse and harmonize with Phase 2's external worktree lifecycle (`src/engine/snapshots.ts`, `src/engine/taskWorktrees.ts`, `src/engine/gitPolicy.ts`) including orphan cleanup on `serve` startup / `doctor` and honoring repo git hooks (never `--no-verify`).
- **Post-Build Diff-vs-`ownedPaths` & Hot-File Guardrails:**
  - After every builder or code-revise run, deterministically inspect the git diff (modified, added, deleted, renamed files) against the task node's declared `ownedPaths[]` using `src/engine/taskGraph.ts` matching rules.
  - Detect out-of-scope file mutations and shared "hot-file" collisions (e.g., lockfiles, `package.json`, barrel exports, generated schemas) *before* merging across parallel wave tasks—failing closed with structured diagnostics (re-prompting the builder to revert/scope its diff, serializing hot-file updates, or pausing for human direction).
- **Deterministic Verification Gates *Before* AI Code Review:**
  - Run configured `implementation.checks` and the task's `verifyCommands[]` deterministically inside the task's sandboxed worktree *before* invoking any AI code reviewer.
  - Provide `smartflows check <slug> [--task <TXX>] [--wave <N>]` to run or re-run deterministic gates (checks + `ownedPaths` diff audit) independently at zero token cost.
  - On deterministic check failure, allow bounded automatic builder self-repair rounds (feeding exact stderr/stdout failures) before pausing for human direction—never wasting cross-family AI review quota on broken builds.

### 2.3 Cross-Family Code Reviews, `LedgerVerifier`, Integration Passes & `PLAN_INVALIDATED`
- **Built-In Code & Integration Review Rubrics:**
  - Extend `src/engine/rubrics.ts` with built-in rubrics (e.g., `builtin:code-review`, `builtin:integration-review`, alongside `builtin:security` and custom `prompts/*.md` files).
  - Run every pass in `codeReviewPasses[]` (per task) and `integrationReviewPasses[]` (post-wave / final integrated branch) strictly in `mode: 'read-only'` with repo-aware context (task spec, Master Plan excerpts, deterministic check results, and exact git diff) and cross-family pairing (`src/engine/pairing.ts`, never self-reviewing the builder's own family when another family is available).
  - Emit findings using the Phase 1 `FindingSchema` with `anchor: { kind: 'code_location', file, startLine?, endLine? }`.
- **Forward-Only Pass Ordering & Strict Code `LedgerVerifier`:**
  - Apply the same forward-only, non-ping-pong pass discipline used by `masterReviewPasses[]`: when Pass $P_k$ finds `BLOCKER`/`MAJOR` issues and rounds remain within `defaultReviseRounds`, the **builder** (never the critic) revises code in the sandboxed worktree, re-runs deterministic checks + `ownedPaths` audit, updates the code ledger, and re-verifies Pass $P_k$ (with diff-since-Pass-1 spot-checks for $k > 1$).
  - Enforce 100% finding accounting via `verifyLedger({ targetKind: 'code', ... })` (`src/engine/ledgerVerifier.ts`), validating `fixed` (with real `citedFile`/`citedTest`), `rejected_false_positive` (rationale $\ge 40$ chars), or `plan_invalidated` (rationale $\ge 20$ chars).
- **`PLAN_INVALIDATED` Escalation Back to the Planning Workbench:**
  - When a builder or code reviewer emits a `plan_invalidated` resolution (or structured escalation stating that an approved Master Plan assumption conflicts with actual repo constraints, APIs, or tests), halt dependent downstream wave scheduling cleanly without destroying completed worktree state.
  - Record structured escalation details (triggering task/finding ID, evidence, affected Master Plan sections, and proposed plan delta) in `data/` and surface an unmistakable escalation state in the CLI, Web UI Planning Workbench, and optional GitHub PR comment—allowing the human to add notes, revise and re-approve `02-master-plan.md`, re-split affected tasks, and resume implementation without redoing unaffected verified waves.

### 2.4 Pluggable OS/VM Builder Sandboxing
- **Sandbox Runner Abstraction (`src/sandbox/` or `src/engine/sandbox/`):**
  - Define a clean `SandboxDriver` interface that wraps `mode: 'write'` builder invocations, `worktreeSetupCmd`, and deterministic `verifyCommands` / `checks` so every mutating or untrusted command executes inside an isolated boundary rather than raw host execution.
  - **Target Backends:**
    - **macOS:** **[Tart](https://github.com/cirruslabs/tart)** VM driver (ephemeral cloned VM mounting only the target task worktree + explicit CLI auth/config bridge, clean teardown on completion/abort).
    - **Linux:** **Docker** container driver and/or **Bubblewrap (`bwrap`)** namespace driver (unprivileged filesystem/PID/network isolation mounting only the task worktree and read-only toolchains).
    - **Remote/Hybrid Option:** Clean hook/docs for **RelayRunner** isolated Linux VMs consistent with Phase 2's optional RelayRunner integration.
    - **Test / Deterministic Driver:** A fast fake/in-memory or mockable driver for zero-token unit/integration tests.
  - **Security & Secret Hygiene Inside Sandboxes:**
    - Enforce `cli-agents` env allowlisting inside the sandbox (never forwarding `*_API_KEY`, host `~/.ssh`, `~/.aws`, unrelated repo checkouts, or other tasks' worktrees).
    - Restrict outbound network access during build/test execution where supported by the backend (allowing controlled dependency fetch during `worktreeSetupCmd` and vendor CLI endpoints only as needed, with clear documentation of the trust boundary per backend).
    - Ensure cancellation (`AbortSignal`) and timeouts cleanly stop and reap both the CLI process group (`-pgid`) and the enclosing VM/container so no orphaned Tart VMs or Docker containers leak.
  - **Doctor & Preflight Checks:** Extend `smartflows doctor` and `DoctorTab` to detect available sandbox backends (`tart`, `docker`, `bwrap`), image/VM readiness, and actionable setup hints.

### 2.5 CLI, Server API, Web UI Workbench, `SKILL.md` & Optional GitHub Sync
- **CLI & Agent Skill:**
  - Add `smartflows implement <slug> [--wave <N>] [--task <TXX>] [--builder <agent>] [--sandbox <driver>] [--resume] [--detach] [--yes]` and `smartflows check <slug> [--task <TXX>] [--wave <N>]`.
  - Support delegation to running `smartflows serve`, pre-batch run-count/cost preview (`safety.confirmBatchAboveRuns`), `--detach` + `smartflows wait <slug> --until-pause`, `smartflows run <slug>` integration when preset includes implementation, and updated `.agents/skills/smartflows/SKILL.md` instructions.
- **Server API & Revamped Web UI:**
  - Extend `src/server/app.ts`, `src/schemas/wireTypes.ts`, and `web/` (preserving System-1 UX, Apple HIG polish, Light/Dark themes, and cookie/CSRF security):
    - Upgrade `TaskDagView.tsx` into an interactive **Implementation & Wave Board** showing Wave 0..N status, per-task worktree/sandbox state, deterministic check results, `ownedPaths` audit status, code-review pass badges, and per-task actions (*Run Wave*, *Run Task*, *Re-run Checks*, *Inspect Diff & Findings*, *Retry*, *Cancel*).
    - Surface `code_location` findings and code ledgers in the Findings/Inspector view with file/line anchors and clean diff inspection.
    - Surface `PLAN_INVALIDATED` escalations prominently in `HomeView.tsx` and `TaskWorkspace.tsx` with a direct CTA back to Master Plan revision.
    - Add an **Implementation** settings tab (builder, checks, `worktreeSetupCmd`, `codeReviewPasses[]`, `integrationReviewPasses[]`, sandbox backend) alongside Doctor sandbox readiness checks.
- **Optional Phase 2 GitHub Sync Continuity:**
  - When `github.enabled: true`, push verified integration commits to the task's `smartflows/<slug>` branch / Draft PR (respecting hooks, dirty-primary-checkout safety, and `allowedActors`) and post concise, idempotent status updates for wave completion, deterministic check failures, `PLAN_INVALIDATED` escalations, and final ready-for-review integration passes.

---

## 3. Existing Repo Primitives to Reuse

- **Phase-3 Extension Seams Already in Code:**
  - `src/schemas/findings.ts` (`CodeLocationAnchorSchema`, `FindingSchema`)
  - `src/schemas/artifacts.ts` (`CodeLedgerResolutionSchema`, `LedgerEntrySchema`, `TaskGraphArtifactSchema`, `ApprovalRecordSchema`)
  - `src/engine/ledgerVerifier.ts` (`verifyLedger` with `targetKind: 'code'`)
  - `src/schemas/config.ts` & `src/schemas/presets.ts` (`ReviewPassConfigSchema`, reserved `'full-factory'` and `'quick-build'` presets)
- **DAG, Worktrees, Locks, Pairing & Rubrics:**
  - `src/engine/taskGraph.ts` (`doOwnedPathsOverlap`, `findOverlappingPaths`, `validateAndNormalizeTaskGraph`)
  - `src/engine/snapshots.ts` & `src/engine/taskWorktrees.ts` & `src/engine/gitPolicy.ts`
  - `src/engine/locks.ts`, `src/engine/state.ts`, `src/engine/pairing.ts`, `src/engine/rubrics.ts`, `src/engine/workflows.ts`
- **Layer 1 CLI Execution (`@iserter/cli-agents` v0.3):**
  - `CliRunRequest` (`mode: 'read-only' | 'write'`, env allowlist, `-pgid` cancellation, `validateOutput` + repair retry, provider lockfiles)
- **CLI, Server, GitHub & Web UI:**
  - `src/cli/bin.ts`, `src/cli/serverClient.ts`, `.agents/skills/smartflows/SKILL.md`
  - `src/server/app.ts`, `src/server/security.ts`, `src/github/sync.ts`, `src/github/manager.ts`
  - `web/src/features/workbench/TaskDagView.tsx`, `web/src/features/workbench/TaskWorkspace.tsx`, `web/src/features/workbench/inspector/FindingsTab.tsx`, `web/src/features/settings/SettingsView.tsx`, `web/src/features/settings/DoctorTab.tsx`, `web/src/features/home/HomeView.tsx`

---

## 4. Verification & Explicit Non-Goals

- **Deterministic Zero-Token Tests (`pnpm typecheck && pnpm test && pnpm build`):**
  - Add comprehensive unit, engine integration, server API, and Web UI tests using `FakeProvider` + a fake/mocked `SandboxDriver` covering:
    - Wave-0 contract-first execution and multi-wave DAG scheduling;
    - `ownedPaths` violation detection and hot-file collision handling;
    - deterministic `checks` / `verifyCommands` gating *before* AI code review (and builder self-repair on failure);
    - forward-only cross-family `codeReviewPasses[]` and `integrationReviewPasses[]` with `LedgerVerifier` (`targetKind: 'code'`) verification;
    - `PLAN_INVALIDATED` escalation pausing downstream waves and resuming cleanly after plan revision/re-approval;
    - sandbox driver command construction, secret/env stripping, and VM/container cleanup on abort/timeout;
    - dirty primary checkout remaining untouched throughout an entire `implement` run.
- **Explicit Non-Goals:**
  - No raw AI API keys, direct model HTTP calls, or third-party OAuth token extraction (subscriptions via unmodified vendor CLIs only).
  - No automatic merging to `main` or pushing to protected branches without explicit human approval/PR review.
  - No mandatory database server (canonical files remain `tasks/<slug>/*.md` and `tasks/<slug>/data/*.json`).
  - No multi-user subscription pooling or unauthenticated public internet exposure of `smartflows serve`.
