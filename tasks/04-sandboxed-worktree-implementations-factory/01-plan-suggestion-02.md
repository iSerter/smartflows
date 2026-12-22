# Phase 3 Implementation Plan: Sandboxed Worktree Implementation Factory (`M5`)

## 1. Problem & Constraints

SmartFlows currently takes a task from brief through blind multi-agent planning, cross-family reviews, `LedgerVerifier`-enforced Master Plan synthesis, human approval, and acyclic DAG decomposition (`data/03-task-graph.json`), plus optional Phase 2 GitHub issue intake and external worktree sync. Phase 3 (`M5`) closes the loop by turning an approved, decomposed Task DAG into verified, sandboxed code on an isolated integration branch—without regressing Phase 1 local MacBook planning or Phase 2 GitHub automation.

### Core Product & Operational Constraints
1. **100% Additive & Local-First Compatible:** Existing planning presets (`plan-standard`, `plan-deep`) and local MacBook workflows (`git.autoCommit: false`, `github.enabled: false`) remain completely unchanged when `implementation` is omitted or not invoked.
2. **Dirty-Checkout Safe:** Implementation runs must **never** run `git checkout`, mutate tracked/untracked files, or auto-commit on the user's primary working tree. All code authoring, setup commands, checks, and wave merges occur in isolated external worktrees (`~/.smartflows/worktrees/` and `~/.smartflows/work/`).
3. **Local Final Landing Policy (Clarified):** When `github.enabled: false`, once all waves and final integration passes succeed, SmartFlows leaves the verified `smartflows/<slug>` integration branch intact, transitions the task to `READY_TO_MERGE`, and displays copy-paste `git` commands in CLI and Web UI. SmartFlows **never** merges into `main` or mutates the primary checkout.
4. **Subscriptions Only & Read-Only Reviews:** All builder and reviewer runs execute unmodified vendor CLIs over existing user subscriptions with all `*_API_KEY` variables stripped inside sandboxes. Every pass in `codeReviewPasses[]` and `integrationReviewPasses[]` strictly runs in `mode: 'read-only'` with write/shell/web tools disabled.
5. **Pluggable Sandbox Scope (Clarified):** Fully implement and test **Tart** (macOS VM) and **Docker** (Linux container) drivers plus a deterministic **FakeSandboxDriver** for tests. **Bubblewrap (`bwrap`)** and **RelayRunner** ship with the `SandboxDriver` interface, `doctor` detection, and configuration/docs stubs.
6. **Sandbox CLI Auth Bridge (Clarified):** SmartFlows ships base image recipes (`contrib/sandbox/Dockerfile` and `contrib/sandbox/tart/`) with vendor CLIs preinstalled. Host CLI auth directories are staged/mounted read-only per run into the sandbox with zero write-back to host credential stores.
7. **Hot-File Collision Policy (Clarified):** When parallel tasks in the same wave touch a shared hot file (lockfile, `package.json`, barrel export, generated schema), serialize integration: merge the first completed task onto `smartflows/<slug>`, rebase the next task onto the updated integration tip, and re-run its deterministic checks and `ownedPaths` audit; pause for human resolution only if the rebase conflicts.
8. **Batch Defaults, Zero Hard Ceilings:** `defaultReviseRounds` and `defaultSelfRepairRounds` cap only one automatic batch before pausing for human direction; humans may trigger unlimited additional check, review, revise, or re-plan cycles.
9. **Artifact-and-Hash State Machine:** Zero database dependency. All canonical implementation state lives in `tasks/<slug>/data/` JSON artifacts with deterministic rendered `.md` summaries, coordinated via `withTaskLock` and `runtime.json -> inFlight[]`.

---

## 2. Existing Repo Primitives to Reuse

| Area | Existing File / Symbol | Reuse Strategy in Phase 3 |
| --- | --- | --- |
| **Phase 3 Schemas & Seams** | `src/schemas/findings.ts` (`CodeLocationAnchorSchema`, `FindingSchema`) | Emit all code and integration review findings with `anchor: { kind: 'code_location', file, startLine?, endLine? }`. |
| **Code Ledger Seam** | `src/schemas/artifacts.ts` (`CodeLedgerResolutionSchema`, `LedgerEntrySchema`, `TaskGraphArtifactSchema`, `ApprovalRecordSchema`) | Reuse `LedgerEntrySchema` (`fixed`, `rejected_false_positive`, `plan_invalidated`) and enforce `approval.status === 'APPROVED'` before `implement`. |
| **Ledger Verification** | `src/engine/ledgerVerifier.ts` (`verifyLedger`) | Call `verifyLedger({ targetKind: 'code', ... })` and extend it with optional worktree file existence verification for `citedFile`/`citedTest`. |
| **Presets & Config** | `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/engine/configLoader.ts` | Extend `RawSmartFlowsConfigSchema` / `EffectiveSmartFlowsConfigSchema` with optional `implementation` block following the §4.1 slot-override rule; populate `'full-factory'` and `'quick-build'` presets. |
| **DAG & Path Overlaps** | `src/engine/taskGraph.ts` (`doOwnedPathsOverlap`, `findOverlappingPaths`, `validateAndNormalizeTaskGraph`) | Reuse path-prefix/glob overlap logic and add a deterministic `matchesOwnedPaths(changedFile, ownedPaths[])` auditor for post-build git diffs. |
| **External Worktrees** | `src/engine/taskWorktrees.ts` (`ensureTaskWorktree`, `readIndex`, `addEntry`, `removeTaskWorktree`) & `src/engine/snapshots.ts` (`pruneOrphanedSnapshots`) | Host each task's persistent integration branch (`smartflows/<slug>`) in `~/.smartflows/worktrees/<repoId>/<slug>` (supporting `source: 'local' | 'github'`) and ephemeral per-task builder worktrees under `~/.smartflows/work/<repoId>/<runId>/` with owner-PID metadata for orphan reaping. |
| **Git Policy** | `src/engine/gitPolicy.ts` (`isRebaseOrMergeInProgress`, `commitTaskDirectory`) | Enforce hooks-enabled commits (never `--no-verify`, never `--force`, never `-B`) when committing verified task results and wave merges inside external worktrees. |
| **Locks & State** | `src/engine/locks.ts` (`withTaskLock`, `registerInFlightCommand`, `evaluateCommandConflict`) & `src/engine/state.ts` (`evaluateTaskState`, `evaluatePassProvenance`) | Add `'implement'` and `'check'` to `CommandKindSchema` and the conflict matrix; extend `evaluateTaskState` with implementation readiness, `PLAN_INVALIDATED`, and `READY_TO_MERGE` badges. |
| **Pairing & Rubrics** | `src/engine/pairing.ts` (`resolveCallableAgentId`, `selectMasterPassReviewers`) & `src/engine/rubrics.ts` (`BUILTIN_RUBRICS`, `loadRubricText`) | Reuse cross-family selection for `codeReviewPasses[]` and `integrationReviewPasses[]` (avoiding the builder's family); add `builtin:code-review` and `builtin:integration-review`. |
| **CLI Execution Layer** | `@iserter/cli-agents` (`CliRunRequest`, `RunQueue`, `isProcessOwnerAlive`, env allowlist, `-pgid` abort) | Reuse `RunQueue` provider concurrency locks, structured JSON output validation/repair, and `-pgid` cancellation; bridge builder invocations through `SandboxDriver`. |
| **Doctor & Alerts** | `src/engine/alerts.ts` (`collectAuthAlerts`) & `src/engine/configLoader.ts` (`runDoctor`) | Extend `DoctorReport` with `sandboxes` probe results (`tart`, `docker`, `bwrap`, `relayrunner`) and emit actionable `DoctorAlert` items (`source: 'sandbox'`). |
| **GitHub Sync** | `src/github/sync.ts` (`GateSyncer`, `computeSyncFingerprint`) & `src/github/render.ts` | Extend `HUMAN_GATE_BADGES` / `TERMINAL_BADGES` and fingerprint inputs for implementation waves, check failures, `PLAN_INVALIDATED`, and `READY_TO_MERGE` pushes to Draft PRs. |
| **Server, CLI & Web UI** | `src/server/app.ts`, `src/cli/bin.ts`, `src/cli/serverClient.ts`, `web/src/features/workbench/TaskDagView.tsx`, `FindingsTab.tsx`, `SettingsView.tsx`, `DoctorTab.tsx`, `HomeView.tsx` | Extend existing Hono routes, SSE stream, Commander CLI delegation, and System-1 React components without introducing new UI frameworks or breaking existing views. |

---

## 3. Proposed Architecture & Data Flow

### 3.1 Configuration Schema, Presets & §4.1 Slot-Override Rules

Extend `src/schemas/config.ts` and `schemas/smartflows.schema.json` with an optional top-level `implementation` block:

```ts
export const SandboxBackendSchema = z.enum([
  'auto',
  'tart',
  'docker',
  'bwrap',
  'relayrunner',
  'local-unsafe'
])

export const SandboxConfigSchema = z.object({
  backend: SandboxBackendSchema.default('auto'),
  maxConcurrent: z.number().int().min(1).default(2),
  image: z.string().min(1).optional(), // Docker image or Tart VM base name
  networkPolicy: z.enum(['restricted', 'setup-only', 'none']).default('restricted'),
  cpuLimit: z.number().int().min(1).default(4),
  memoryMb: z.number().int().min(512).default(8192),
  setupTimeoutMinutes: z.number().min(0.5).default(15),
  checkTimeoutMinutes: z.number().min(0.5).default(15),
  authBridgeMode: z.enum(['ro-mount', 'ephemeral-copy']).default('ephemeral-copy'),
  extraReadOnlyMounts: z.array(z.string()).default([])
})

export const IntegrationConfigSchema = z.object({
  branchPrefix: z.string().min(1).default('smartflows/'),
  hotFiles: z.array(z.string()).default([
    'package.json',
    'pnpm-lock.yaml',
    'package-lock.json',
    'yarn.lock',
    '**/index.ts',
    'schemas/*.json'
  ]),
  hotFilePolicy: z.enum(['serialize-rebase', 'pause']).default('serialize-rebase'),
  requireHumanApproval: z.boolean().default(true)
})

export const ImplementationConfigSchema = z.object({
  enabled: z.boolean().default(false),
  builder: z.string().min(1),
  checks: z.array(z.string()).default([]),
  worktreeSetupCmd: z.string().min(1).nullable().default(null),
  defaultSelfRepairRounds: z.number().int().min(0).default(2),
  codeReviewPasses: z.array(ReviewPassConfigSchema).default([]),
  integrationReviewPasses: z.array(ReviewPassConfigSchema).default([]),
  sandbox: SandboxConfigSchema.default({}),
  integration: IntegrationConfigSchema.default({})
})
```

- **Slot-Override Semantics (`src/schemas/presets.ts`):** Under `resolveEffectiveConfig`, every top-level slot inside `implementation` (`enabled`, `builder`, `checks`, `worktreeSetupCmd`, `defaultSelfRepairRounds`, `codeReviewPasses`, `integrationReviewPasses`, `sandbox`, `integration`) replaces the preset's slot as a whole—arrays (`checks`, `codeReviewPasses`, `integrationReviewPasses`) replace cleanly and never implicitly merge. `validateAgentReferences` validates `implementation.builder` and explicit reviewer agent IDs in `codeReviewPasses[]` / `integrationReviewPasses[]` when `implementation.enabled` is true.
- **Preset Activation:**
  - `plan-standard` and `plan-deep`: `implementation.enabled: false` (default fields populated for Settings UI preview, but `smartflows run` stops at planning/split).
  - `full-factory`: `implementation.enabled: true`, `builder: 'claude-opus'`, `defaultSelfRepairRounds: 2`, `codeReviewPasses`: `[{ id: 'code-review', rubric: 'builtin:code-review', reviewers: 'different-family', count: 1, defaultReviseRounds: 2 }, { id: 'security', rubric: 'builtin:security', reviewers: 'different-family', count: 1, defaultReviseRounds: 1 }]`, `integrationReviewPasses`: `[{ id: 'integration', rubric: 'builtin:integration-review', reviewers: 'different-family', count: 1, defaultReviseRounds: 1 }]`, `sandbox.backend: 'auto'`.
  - `quick-build`: `implementation.enabled: true`, `builder: 'claude-opus'`, `defaultSelfRepairRounds: 1`, `codeReviewPasses`: `[{ id: 'code-review', rubric: 'builtin:code-review', reviewers: 'different-family', count: 1, defaultReviseRounds: 1 }]`, `integrationReviewPasses`: `[]`, `sandbox.backend: 'auto'`.

### 3.2 Canonical Implementation Artifacts & State Machine

All implementation state is stored deterministically under `tasks/<slug>/data/impl/` with rendered Markdown summaries (zero database):

- `tasks/<slug>/data/impl/state.json` (`ImplementationStateArtifactSchema`):
  - `taskGraphSha256`, `approvedMasterSha256`, `integrationBranch` (e.g. `smartflows/<slug>`), `integrationBaseSha`, `integrationHeadSha`.
  - `tasks: Record<TaskId, TaskImplementationRecord>`:
    - `taskId`, `wave`, `specSha256`, `baseCommitSha`, `commitSha`, `treeSha`, `status` (`'pending' | 'building' | 'checking' | 'reviewing' | 'revising' | 'merged' | 'paused_checks_failed' | 'paused_scope_violation' | 'paused_rebase_conflict' | 'paused_review_blocked' | 'plan_invalidated'`),
    - `builderAgentId`, `sandboxBackend`, `selfRepairAttempts`, `ownedPathsAudit` (`{ ok, changedFiles[], violations[], touchedHotFiles[] }`),
    - `latestCheckRunPath`, `codeReviewPaths[]`, `codeLedgerPath`, `passStatuses[]`.
  - `waves: Record<string, WaveIntegrationRecord>`: `wave`, `status`, `mergedTaskIds[]`, `integrationHeadSha`, `integrationReviewPaths[]`, `integrationLedgerPath`.
  - `finalIntegration`: `{ status, headSha, reviewPaths[], ledgerPath }`.
  - `escalations[]` (`PlanInvalidatedEscalationSchema`): `{ id, createdAt, taskId, wave, source: 'builder' | 'reviewer', findingId?, rationale, evidence, affectedMasterHeadings[], proposedPlanDelta, resolvedByMasterSha256? }`.
- Per-task & wave artifacts:
  - `tasks/<slug>/data/impl/<TXX>-checks-R<NN>.json`: deterministic command exit codes, durations, truncated stdout/stderr, and `ownedPaths` diff audit.
  - `tasks/<slug>/data/impl/<TXX>-code-review-<passId>-R<NN>.json` + `.md`: `CodeReviewArtifactSchema` (reusing `FindingSchema` with `anchor.kind === 'code_location'`, `approved`, `rubricChecks`, `spotChecks`, `blockingIssues`, `nonBlockingNotes`).
  - `tasks/<slug>/data/impl/<TXX>-ledger.json` + `.md`: `LedgerArtifactSchema` verified by `verifyLedger({ targetKind: 'code' })`.
  - `tasks/<slug>/data/impl/integration-wave-<W>-<passId>-R<NN>.json` + `.md` and `integration-final-<passId>-R<NN>.json` + `.md`.
  - `tasks/<slug>/04-implementation-summary.md`: deterministic human-readable rollup rendered after every state transition.

**Lifecycle & Conflict Matrix Extensions:**
- `CommandKindSchema` (`src/schemas/artifacts.ts`): add `'implement'` and `'check'`.
- `evaluateCommandConflict` (`src/engine/locks.ts`):
  - `'implement'` blocks if `'master'`, `'split'`, `'approve'`, `'implement'`, or `'check'` is in flight.
  - `'check'` blocks if `'implement'` or `'check'` is in flight (allows read-only planning reviews).
  - `'master'`, `'approve'`, `'split'` block if `'implement'` is in flight.
- `TaskLifecycleBadge` (`src/schemas/wireTypes.ts`): add `'IMPLEMENTING'`, `'IMPLEMENTATION_PAUSED'`, `'PLAN_INVALIDATED'`, `'READY_TO_MERGE'`.
- `evaluateTaskState` (`src/engine/state.ts`): reads `data/impl/state.json` (when present) to compute implementation badges, wave progress, active `PLAN_INVALIDATED` escalations (clearing automatically only once `approvedMasterSha256` advances and affected tasks are re-split), and `nextRunStep` (when `config.implementation.enabled` is true and `SPLIT_COMPLETE`, `smartflows run <slug>` advances into `implement_batch`).

### 3.3 Wave-Ordered Worktree Execution & Diff Enforcement Flow

```
Approved Master Plan + 03-task-graph.json
   │
   ▼
1. Provision/Resume Integration Worktree (~/.smartflows/worktrees/<repoId>/<slug> on branch smartflows/<slug>)
   │  (Base = HEAD / remote baseBranch; primary checkout NEVER touched)
   ▼
2. For each wave W = 0, 1, ..., N (Wave 0 shared contracts strictly first):
   │
   ├─► Spawn up to min(sandbox.maxConcurrent, providerLimits) task workers in parallel:
   │     a. Create ephemeral task worktree (~/.smartflows/work/<repoId>/<runId>/) at integrationHeadSha
   │     b. Run optional `worktreeSetupCmd` inside SandboxDriver
   │     c. Run Builder CLI (`mode: 'write'`) inside SandboxDriver with task spec + Master Plan excerpts
   │     d. Deterministic Diff Audit (`git diff --name-status` vs baseCommitSha):
   │          - Verify every added/modified/deleted/renamed path matches `task.ownedPaths[]`
   │          - Record any matched `integration.hotFiles[]`
   │          - On scope violation: bounded builder self-repair to revert/rescope -> else pause (`paused_scope_violation`)
   │     e. Deterministic Verification Gates inside SandboxDriver (`implementation.checks` + `task.verifyCommands[]`):
   │          - Runs BEFORE any AI code review (zero wasted review quota on broken builds)
   │          - On failure: bounded builder self-repair rounds (`defaultSelfRepairRounds`) with stderr/stdout -> else pause (`paused_checks_failed`)
   │     f. Commit verified task changes inside task worktree (hooks enabled, no `--no-verify`)
   │     g. Forward-Only Cross-Family `codeReviewPasses[]` (strictly `mode: 'read-only'` on host against task worktree diff + files):
   │          - Pass P_k finds BLOCKER/MAJOR -> builder revises inside SandboxDriver -> re-run (d)+(e) -> update code ledger -> `verifyLedger({ targetKind: 'code' })` -> re-verify P_k (with diff-since-Pass-1 spot-check for k > 1)
   │          - If any finding resolved as `plan_invalidated` (or builder emits structured `PLAN_INVALIDATED`) -> record escalation, halt downstream waves, preserve worktree state
   │
   ├─► Wave Integration & Hot-File Serialization (under per-task integration mutex):
   │     a. Merge verified task branches onto `smartflows/<slug>` in deterministic task-ID order
   │     b. If a task touched a hot file also modified by an earlier merged task in Wave W (or fast-forward/merge fails):
   │          - Rebase task onto updated `smartflows/<slug>` inside task worktree
   │          - On rebase conflict -> abort rebase, mark `paused_rebase_conflict`, preserve branch for human
   │          - On clean rebase -> re-run deterministic checks (e) + `ownedPaths` audit (d) inside SandboxDriver before merging
   │     c. Run wave-level deterministic `implementation.checks` on integrated `smartflows/<slug>`
   │     d. Run `integrationReviewPasses[]` (`mode: 'read-only'`) against wave diff -> handle revisions or `PLAN_INVALIDATED`
   │     e. Clean up ephemeral task worktrees; update `data/impl/state.json` + `04-implementation-summary.md`
   ▼
3. Final Integration Gate & Landing:
   - Run final `integrationReviewPasses[]` on full `integrationBaseSha..integrationHeadSha` diff
   - Local mode (`github.enabled: false`): mark `READY_TO_MERGE`, leave `smartflows/<slug>` intact, emit copy-paste `git` merge/cherry-pick commands
   - GitHub mode (`github.enabled: true`): `GateSyncer` pushes `smartflows/<slug>` to Draft PR and posts idempotent status summary
```

**`smartflows check <slug> [--task <TXX>] [--wave <N>]`:** Runs steps (d) and (e) (diff-vs-`ownedPaths` audit + `implementation.checks` + `verifyCommands[]`) inside the configured `SandboxDriver` against the target task/integration worktree at zero token cost and persists a fresh `*-checks-R<NN>.json` report.

### 3.4 Pluggable OS/VM Builder Sandboxing (`src/sandbox/`)

Create `src/sandbox/` with a clean driver abstraction:

```ts
export interface SandboxExecRequest {
  worktreeDir: string
  command: string[]              // argv array (never shell-concatenated for CLI runs)
  shellCommand?: string          // for worktreeSetupCmd / checks run via sh -lc
  envAllowlist: Record<string, string>
  networkMode: 'none' | 'restricted' | 'setup-only'
  timeoutMs: number
  signal?: AbortSignal
  authMounts?: AuthBridgeMount[] // read-only staged vendor CLI auth dirs
  onStdout?: (chunk: string) => void
  onStderr?: (chunk: string) => void
}

export interface SandboxDriver {
  readonly id: 'tart' | 'docker' | 'bwrap' | 'relayrunner' | 'fake' | 'local-unsafe'
  probe(): Promise<SandboxProbeResult>
  createSession(opts: SandboxSessionOptions): Promise<SandboxSession>
  reapOrphans(repoId: string): Promise<string[]>
}
```

- **Driver Implementations:**
  1. **`src/sandbox/tartDriver.ts` (Full — macOS):** Clones configured base VM (`tart clone <baseImage> sf-<repoId>-<runId>`), starts headless VM (`tart run --no-graphics --dir=worktree:<worktreeDir> --dir=auth:<stagedAuthDir>:ro` with `--net-softnet` / restricted networking per policy), executes setup, builder CLI, and checks via `tart exec`, tracks VM name in `~/.smartflows/work/<repoId>/.sandbox-<runId>.json` with `(pid, processStartTime)`, and always tears down via `tart stop` + `tart delete` in `finally` and on `AbortSignal`/timeout.
  2. **`src/sandbox/dockerDriver.ts` (Full — Linux & optional macOS):** Creates an ephemeral container (`docker run -d --init --cap-drop=ALL --security-opt=no-new-privileges --pids-limit=256 --memory=<mb>m --cpus=<n> --label smartflows.managed=true --label smartflows.runId=<runId> --label smartflows.pid=<pid> -v <worktreeDir>:/workspace:rw -v <stagedAuthDir>:/auth:ro`) with `--network=none` during deterministic checks and controlled network during setup/builder runs. Executes commands via `docker exec` with explicit `-e` allowlisted env vars and always reaps via `docker rm -f` on completion, abort, or timeout.
  3. **`src/sandbox/bwrapDriver.ts` & `src/sandbox/relayRunnerDriver.ts` (Interface + Detection + Docs):** Implement `SandboxDriver.probe()` (detecting `bwrap` binary + unprivileged userns availability, or RelayRunner config/CLI) and throw a clear, actionable `SandboxNotImplementedError` on `createSession()` pointing to Docker/Tart or RelayRunner workflow docs.
  4. **`src/sandbox/fakeDriver.ts` (Full — Zero-Token Tests):** Deterministic in-memory/mock driver that records every command, mount, env map, network mode, and cleanup call without spawning VMs or containers.
  5. **`src/sandbox/authBridge.ts`:** Copies only the active builder provider's required subscription auth files (e.g., `~/.claude/.credentials.json`, `$CODEX_HOME/auth.json`, `~/.gemini/antigravity-cli/`, opencode auth) into a `0700` ephemeral temp directory under `~/.smartflows/work/<repoId>/.auth-<runId>/` with `0600` file modes, mounts it **read-only** into the sandbox, and deletes it in `finally`. Nothing is ever written back to host credential directories.
  6. **Base Image Recipes (`contrib/sandbox/`):**
     - `contrib/sandbox/Dockerfile`: Node 22 + git + pnpm + vendor CLIs (`claude`, `codex`, `agy`, `opencode`) running as non-root `builder` user.
     - `contrib/sandbox/tart/build-tart-image.sh`: Reproducible macOS Tart VM provisioning script installing Homebrew, Node 22, pnpm, git, and vendor CLIs.

### 3.5 Cross-Family Code Review, `LedgerVerifier` & `PLAN_INVALIDATED` Escalation

- **Built-in Rubrics (`src/engine/rubrics.ts`):**
  - `builtin:code-review`: Inspects task spec, Master Plan excerpts, deterministic check output, and exact git diff; requires `anchor: { kind: 'code_location', file, startLine?, endLine? }`; verifies edge cases, error handling, tests, and adherence to `ownedPaths`.
  - `builtin:integration-review`: Inspects cross-task contract alignment, imports/exports, regression risk across merged wave commits, and Master Plan compliance.
- **Closed JSON Schemas (`src/schemas/jsonSchemas.ts`):** Add `CODE_FINDING_JSON_SCHEMA` (`anchor.kind: 'code_location'`), `CODE_REVIEW_OUTPUT_JSON_SCHEMA`, `CODE_LEDGER_OUTPUT_JSON_SCHEMA`, and `BUILDER_ESCALATION_JSON_SCHEMA` with strict `additionalProperties: false`.
- **Code `LedgerVerifier` (`src/engine/ledgerVerifier.ts`):** Reuse `verifyLedger({ targetKind: 'code', ... })` and add optional `worktreeDir` verification so every `'fixed'` entry's `citedFile` or `citedTest` is verified to exist inside the task worktree (preventing hallucinated file citations).
- **`PLAN_INVALIDATED` Loop:**
  - Triggered either when a builder returns a structured `plan_invalidated` report (e.g. an approved Master Plan API assumption contradicts actual repo types/dependencies) or when a code ledger resolves a finding as `plan_invalidated` (rationale >= 20 chars).
  - Engine records the escalation in `data/impl/state.json`, pauses scheduling of any dependent/downstream tasks without deleting completed worktrees or merged Wave 0..k commits, sets badge to `PLAN_INVALIDATED`, and emits a `task-updated` SSE event (and GitHub status comment if enabled).
  - In the Planning Workbench, the human adds notes, revises and re-approves `02-master-plan.md`, and re-runs `smartflows split <slug>`.
  - On `smartflows implement <slug> --resume`, the engine compares each task's `specSha256` and ancestor wave SHAs against `data/impl/state.json`: unaffected merged waves with identical `specSha256` and base SHAs are skipped cleanly; only invalidated and downstream tasks are re-executed.

### 3.6 CLI, Server API, Web UI, `SKILL.md` & GitHub Sync

- **CLI (`src/cli/bin.ts` & `src/cli/serverClient.ts`):**
  - `smartflows implement <slug> [--wave <N>] [--task <TXX>] [--builder <agent>] [--sandbox <driver>] [--resume] [--detach] [--yes]`
  - `smartflows check <slug> [--task <TXX>] [--wave <N>]`
  - Pre-batch cost preview (`previewBatchCost` in `src/engine/configLoader.ts`) counting planned builder + code review + integration review runs against `safety.confirmBatchAboveRuns`.
  - Full delegation to running `smartflows serve` (with `--direct` fallback) and `--detach` + `smartflows wait <slug> --until-pause`.
  - Update `.agents/skills/smartflows/SKILL.md` with Phase 3 commands, `check` usage, sandbox doctor checks, and `PLAN_INVALIDATED` recovery workflow.
- **Server API (`src/server/app.ts` & `src/schemas/wireTypes.ts`):**
  - `POST /api/projects/:projectId/tasks/:slug/implement` (body: `{ wave?, taskId?, builder?, sandbox?, resume? }`)
  - `POST /api/projects/:projectId/tasks/:slug/check` (body: `{ wave?, taskId? }`)
  - `GET /api/projects/:projectId/tasks/:slug/implementation` (returns `ImplementationStateArtifact`, per-task check/review summaries, and local copy-paste landing commands when `READY_TO_MERGE`)
  - `GET /api/projects/:projectId/tasks/:slug/implementation/tasks/:taskId/diff` (returns unified diff + `ownedPaths` audit + code ledger)
  - Extend `LiveEventWire` with `impl-wave-updated`, `impl-task-updated`, and `impl-check-finished` events over existing SSE stream.
- **Web UI (`web/`):**
  - Upgrade `web/src/features/workbench/TaskDagView.tsx` into an interactive **Implementation & Wave Board** displaying Wave 0..N status pills, per-task sandbox/worktree badge, deterministic check pass/fail indicator, `ownedPaths` audit badge, code-review pass badges, and per-task actions (*Run Wave*, *Run Task*, *Re-run Checks*, *Inspect Diff & Findings*, *Retry*, *Cancel*), plus a `READY_TO_MERGE` banner with copy-paste `git` commands in local mode.
  - Extend `web/src/features/workbench/inspector/FindingsTab.tsx` and `web/src/model/findings.ts` to render `code_location` anchors (`file:startLine-endLine`), code ledger resolutions (`fixed`, `rejected_false_positive`, `plan_invalidated`), and jump-to-diff links.
  - Surface `PLAN_INVALIDATED` escalation cards prominently in `web/src/features/home/HomeView.tsx` and `web/src/features/workbench/TaskWorkspace.tsx` with direct CTA back to Master Plan revision.
  - Add `web/src/features/settings/ImplementationTab.tsx` in `SettingsView.tsx` (builder, checks, `worktreeSetupCmd`, `codeReviewPasses[]`, `integrationReviewPasses[]`, sandbox backend/limits, hot-file policy) and display sandbox backend readiness in `DoctorTab.tsx`.
- **Optional GitHub Sync (`src/github/sync.ts`, `src/github/render.ts`):**
  - Add `IMPLEMENTATION_PAUSED` and `PLAN_INVALIDATED` to `HUMAN_GATE_BADGES`, and `READY_TO_MERGE` to `TERMINAL_BADGES`.
  - Extend `computeSyncFingerprint` to include `data/impl/state.json` SHA-256.
  - Push verified `smartflows/<slug>` integration commits to the Draft PR (hooks enabled, no `--force`) and post concise idempotent status updates for wave completion, deterministic check failures, `PLAN_INVALIDATED` escalations, and final ready-for-review integration passes.

---

## 4. Edge Cases & Failure Modes

1. **Dirty Primary Checkout:** User has uncommitted edits in their main working tree while running `smartflows implement`. All git operations run exclusively in `~/.smartflows/worktrees/<repoId>/<slug>` and `~/.smartflows/work/<repoId>/<runId>/`. Primary repo `git status` and `HEAD` remain byte-for-byte untouched.
2. **Orphaned Sandboxes / VMs / Containers on Crash or SIGKILL:** Process dies mid-build. `SandboxDriver.reapOrphans()` runs on `smartflows serve` startup and `smartflows doctor`, checking recorded `(pid, processStartTime)` metadata via `isProcessOwnerAlive()` and removing dead `sf-*` Tart VMs, `smartflows.managed=true` Docker containers, `.auth-<runId>/` temp dirs, and dead snapshot worktrees.
3. **Mid-Run Cancellation (`AbortSignal`) & Timeouts:** User cancels a wave or a builder/check exceeds `stepTimeoutMinutes` / `checkTimeoutMinutes`. Cancellation propagates immediately to both the child process group (`-pgid`) and `SandboxSession.destroy()`, stopping and deleting the VM/container and releasing `runtime.json -> inFlight[]` and provider locks.
4. **Builder Mutates Files Outside `ownedPaths[]` (Including Renames/Deletes):** Post-build `git diff --name-status -M` checks both old and new paths of renames plus untracked files (`git status --porcelain`). Any out-of-scope path fails closed before checks or reviews run, triggering a bounded builder self-repair prompt listing exact violating paths before pausing as `paused_scope_violation`.
5. **Parallel Hot-File Collisions:** Two tasks in Wave 1 both edit `package.json` or `src/index.ts`. The first task merges cleanly; the second detects a hot-file overlap or non-trivial merge, rebases onto the updated `smartflows/<slug>` tip, and re-runs deterministic checks + `ownedPaths` audit. If the rebase has textual conflicts, `git rebase --abort` runs cleanly and the task pauses as `paused_rebase_conflict` without corrupting the integration branch.
6. **Deterministic Checks Fail Repeatedly:** Builder fails `pnpm typecheck` or `verifyCommands[]`. Engine runs up to `defaultSelfRepairRounds` with exact stderr/stdout; if still failing, it pauses as `paused_checks_failed` without invoking any AI code reviewer (zero wasted cross-family review quota).
7. **Re-Plan After `PLAN_INVALIDATED` Without Redoing Verified Waves:** Wave 0 and Wave 1 succeeded, then Wave 2 Task `T07` triggers `PLAN_INVALIDATED`. After the human updates `02-master-plan.md`, re-approves, and re-splits, `--resume` hashes each task's `specMarkdown` + `ownedPaths` + `verifyCommands` and ancestor commits: Wave 0 and Wave 1 remain `merged` if unchanged; only affected Wave 2+ tasks re-run.
8. **Missing Sandbox Backend or Base Image:** On a fresh machine without `tart` or `docker` (or base image not built), preflight fails fast before creating worktrees with an actionable remediation command (`contrib/sandbox/Dockerfile` / `tart` build script) and surfaces a `critical` alert in `smartflows doctor` and `DoctorTab`.
9. **Approval Provenance Mismatch:** Attempting `smartflows implement <slug>` when `02-master-plan.md` was only auto-approved (`APPROVED_AUTO`) or edited on disk after approval fails closed when `integration.requireHumanApproval: true` (default).
10. **Git Hooks Fail Inside Worktree:** Pre-commit or pre-push hooks fail inside the external worktree. SmartFlows never passes `--no-verify`; it surfaces the exact hook stderr, pauses the task/sync cleanly, and lets the user fix or install deps and retry.

---

## 5. Security & Policy Guardrails

1. **Zero Ambient AI API Keys Inside Sandboxes:** Both host-side `cli-agents` invocations and sandboxed `SandboxDriver` executions strictly construct an allowlisted environment and strip `*_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `AWS_*`, `GH_TOKEN`, `GITHUB_TOKEN`, and `SSH_AUTH_SOCK`.
2. **Read-Only Credential Bridge, Zero Write-Back:** `src/sandbox/authBridge.ts` copies only the single active builder provider's subscription auth files into a `0700` ephemeral directory (`0600` files), mounts it `:ro` inside the Tart VM or Docker container, and deletes it on session teardown. Host `~/.ssh`, `~/.aws`, `~/.gnupg`, and unrelated provider auth directories are never mounted.
3. **Minimal Filesystem & Privilege Surface:**
   - Docker runs with `--cap-drop=ALL`, `--security-opt=no-new-privileges`, non-root user, `--pids-limit`, `--memory`, `--cpus`, and mounts **only** the single task worktree (`:rw`) and staged auth dir (`:ro`). Never mounts `/var/run/docker.sock`, the primary repo checkout, or other tasks' worktrees.
   - Tart mounts **only** the single task worktree and `:ro` staged auth dir via VirtioFS; ephemeral VM clones are destroyed on exit.
   - `local-unsafe` backend requires explicit user opt-in in config or `--sandbox local-unsafe`, emits a loud warning in CLI/UI/Doctor, and is never selected by `auto`.
4. **Network Isolation:** Deterministic `checks` and `verifyCommands[]` execute with `--network=none` (Docker) / isolated network (Tart) so untrusted test or build scripts cannot exfiltrate code or tokens. Controlled network access is permitted only during `worktreeSetupCmd` (for dependency install) and vendor CLI builder turns.
5. **Strict Read-Only Review Boundary:** All `codeReviewPasses[]` and `integrationReviewPasses[]` run strictly in `mode: 'read-only'` with write/shell/web tools disabled, paired cross-family via `src/engine/pairing.ts`.
6. **Command & Path Injection Prevention:** All git, `tart`, and `docker` invocations use `execFile` / `spawn` with explicit argument arrays (`--` separators before branch/path args), never shell string interpolation. Branch names are validated via `git check-ref-format --branch`.
7. **Server & CSRF Security:** All new Hono endpoints in `src/server/app.ts` inherit existing `createHostAndOriginGuard` + `createApiAuthMiddleware` cookie/bearer/CSRF protections and never expose raw host filesystem paths outside registered repos.

---

## 6. Verification Strategy

All verification runs deterministically with **zero AI tokens** (`pnpm typecheck && pnpm test && pnpm build`) using `FakeProvider` (from `@iserter/cli-agents`) and `FakeSandboxDriver` (from `src/sandbox/fakeDriver.ts`), plus real local `git` temporary repositories:

1. **Schema, Config & Preset Unit Tests (`src/schemas/implementationConfig.test.ts`):**
   - Validate `implementation` config parsing, §4.1 slot-override replacement semantics (arrays replace rather than merge), agent reference validation, and `'full-factory'` / `'quick-build'` preset resolution while asserting `'plan-standard'` / `'plan-deep'` remain unchanged.
2. **Owned-Paths & Hot-File Auditor Unit Tests (`src/engine/diffAudit.test.ts`):**
   - Test `matchesOwnedPaths` across exact files, directory globs (`src/engine/**`), renames, deletions, and untracked files; verify fail-closed scope violations and hot-file pattern matching.
3. **Sandbox Driver & Auth Bridge Tests (`src/sandbox/sandbox.test.ts`):**
   - Verify Docker and Tart command-line argument construction (caps dropped, `--network=none` for checks, `:ro` auth mounts, `*_API_KEY` stripping, no host `~/.ssh`/`~/.aws` mounts) using injected command runners.
   - Verify `authBridge.ts` copies only active provider auth with `0600`/`0700` perms and deletes temp staging dir on completion/abort.
   - Verify `AbortSignal` and timeout cleanly invoke VM/container teardown and `reapOrphans()` cleans dead-PID entries while sparing live ones.
   - Verify `bwrap` and `relayrunner` `probe()` detection and clear `SandboxNotImplementedError` behavior.
4. **Implementation Engine Integration Tests (`src/engine/implement.test.ts`):**
   - **Wave-0 Contract-First & Multi-Wave Scheduling:** Verify Wave 0 lands onto `smartflows/<slug>` before Wave 1 tasks branch; verify parallel tasks in Wave 1 respect concurrency limits.
   - **Dirty Primary Checkout Safety:** Dirty the primary working tree before `implement` and assert `git status` and `HEAD` of the primary repo are 100% unchanged after full multi-wave execution.
   - **Deterministic Gates Before AI Review:** Force a failing `verifyCommands` check; assert 0 code review runs occur while checks fail, builder self-repair runs up to `defaultSelfRepairRounds`, and code review begins only after checks pass.
   - **Scope Violation Guardrail:** Have `FakeProvider` mutate a file outside `ownedPaths[]`; assert fail-closed detection and self-repair/pause behavior.
   - **Hot-File Serialization & Rebase Conflict:** Two parallel Wave 1 tasks touch `package.json`: verify clean rebase + re-check succeeds automatically, and conflicting edits abort rebase and pause with `paused_rebase_conflict`.
   - **Forward-Only Cross-Family Code Reviews & `LedgerVerifier`:** Verify `codeReviewPasses[]` and `integrationReviewPasses[]` run strictly `mode: 'read-only'`, never self-review builder's family, verify `code_location` anchors, and enforce `verifyLedger({ targetKind: 'code' })` including `citedFile` existence.
   - **`PLAN_INVALIDATED` Escalation & Resume:** Trigger `plan_invalidated` in Wave 2; assert downstream waves halt, completed Wave 0/1 commits remain intact, and after Master Plan revision + re-approval + re-split, `--resume` skips unchanged Wave 0/1 and finishes Wave 2+.
   - **Local Final Landing:** With `github.enabled: false`, verify task transitions to `READY_TO_MERGE`, `smartflows/<slug>` remains intact with all verified commits, `main` is untouched, and copy-paste git commands are generated.
   - **Zero-Token `smartflows check`:** Verify `check` runs deterministic checks + `ownedPaths` audit without invoking any AI provider.
5. **Server API, CLI, Doctor & GitHub Sync Tests (`src/server/implementRoutes.test.ts`, `src/github/sync.test.ts`):**
   - Test new Hono routes, SSE `impl-*` events, `CommandKind` conflict blocking (`implement` vs `master`/`split`), `doctor` sandbox probe alerts, CLI batch preview confirmation, and `GateSyncer` pushing verified `smartflows/<slug>` commits and `PLAN_INVALIDATED` / `READY_TO_MERGE` status comments.
6. **Web UI Model & Component Tests (`web/src/model/*.test.ts`):**
   - Test `findings.ts` with `code_location` anchors and code ledger resolutions, `settingsModel.ts` with `implementation` slots and presets, and `taskPresentation.ts` with `IMPLEMENTING`, `IMPLEMENTATION_PAUSED`, `PLAN_INVALIDATED`, and `READY_TO_MERGE` badges.

---

## 7. Explicit Non-Goals

- **No Raw AI API Keys or OAuth Token Extraction:** SmartFlows never reads or forwards `*_API_KEY` env vars, never makes direct model HTTP calls, and never extracts/replays vendor OAuth tokens; all AI runs execute unmodified vendor CLIs over user subscriptions.
- **No Automatic Merging to `main` or Protected Branches:** SmartFlows never auto-merges `smartflows/<slug>` into `main` or pushes to protected branches. Local mode leaves `smartflows/<slug>` ready with copy-paste commands; GitHub mode pushes only to the task's Draft PR branch.
- **No Full `bwrap` or RelayRunner Runtime Execution in This Phase:** Per clarification, Bubblewrap and RelayRunner receive only the `SandboxDriver` interface, `doctor` detection, and documentation/stubs; full sandbox execution ships for **Tart** (macOS) and **Docker** (Linux).
- **No Mandatory Database Server:** Canonical state remains flat JSON/Markdown files under `tasks/<slug>/` with atomic writes and `task.lock`.
- **No Multi-User Subscription Pooling or Public Internet Exposure:** `smartflows serve` remains restricted to loopback / Tailscale with personal single-owner vendor subscriptions.
