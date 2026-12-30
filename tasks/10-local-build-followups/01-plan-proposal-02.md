# Local Builds Follow-Ups — Implementation Plan (P02)

## Problem & Constraints

While running real local builds (`implementation.sandbox.backend: "local"`) on task `09-local-implementation` and task `08-named-workflows`, a cluster of reliability, build-time, observability, and UX gaps surfaced. Per task clarifications (`scope`, `minor-findings`, `agents-folder`, `cli-agents-package`), this plan delivers the **core reliability, speed, and visibility follow-ups** (brief items **8–16, 22, 24–38**, plus lightweight documentation/preview additions for **6** and **23**) while deferring the agent-settings redesign (**17–21**), CLI vendor-flag research (**1–5**), and Linux smoke verification (**7**).

### Key Problems Addressed

1. **Reliability & correctness bugs (8, 9, 10, 14, 37, 38)**
   - **Self-review error wording (8):** When an explicit reviewer list names the active builder and no fallback is available, `resolveCallableAgentId` reports `"unavailable (excluded)"` instead of stating that an agent cannot review its own work.
   - **Parallel-order test flakes (9):** `scheduler.test.ts` and `service.test.ts` already relaxed the `T02`/`T03` parallel-wave assertion, but all implementation tests must be audited for remaining order-sensitive parallel assertions.
   - **Early `wait` after `--detach` (10):** `bin.ts` (`detachCurrentCommand`) exits immediately after `spawn()` before the detached worker writes its `inFlight` lease to `runtime.json`, causing an immediate `smartflows wait --until-pause` to observe an idle task and exit with stale status `42`.
   - **Stale `smartflows serve` delegation (14):** `serverClient.ts` delegates CLI actions to any process responding `{ ok: true, service: "smartflows" }` on `/api/health`, even when `serve` was started from an older build with outdated Zod schemas, producing opaque errors like `Invalid enum value … received 'local'`.
   - **Broken repeated-failure early stop (37):** Two root causes: (a) `runWaveGate` in `waveGate.ts` never tracks `lastFingerprint` across wave repair rounds at all, and (b) `normalizeFailureOutput` in `setup.ts` hashes volatile runner output (Vitest slow-test lines that cross the 300ms threshold, parent worktree IDs, 13-digit epoch timestamps, memory sizes, and tail-slicing before deduplication).
   - **Empty repair commits (38):** `landLocked` in `landing.ts` unconditionally calls `git.commitTree` even when `treeSha === tipTreeSha`, creating empty commits such as `"fix: integration of wave 3"`.

2. **Build speed, check targeting & planning quality (11, 12, 13, 24, 25, 26, 27, 36)**
   - **Final-wave-only checks (11):** Slow whole-system commands (e.g., `pnpm test:browser`) cannot be configured to run only on the final integrated wave without running on every subtask and intermediate wave.
   - **`.agents/` protection in local builds (12):** Per clarification `agents-folder`, keep `AGENT_SETTINGS_GLOBS` protection intact; instruct `split` never to assign those paths to local subtasks and record them as manual human follow-ups instead.
   - **Lost Master Plan non-blocking notes (13):** `runSplit` does not pass `nonBlockingNotes` from verified Master Plan reviews to the decomposer.
   - **Duplicate checks on single-subtask waves (24):** `waveGate.ts` re-runs `implementation.checks` on a single-subtask wave even when the sole subtask just passed the exact same commands on the identical `codeTreeSha`, gate config, and environment.
   - **Over-broad builder self-testing (25):** `buildBuilderPrompt` tells builders to run full checks, causing builders to spend 10+ minutes running the full test suite that the engine re-runs anyway.
   - **Small-wave integration reviews (26):** `integration.reviewWaves` only supports `'every'` and `'final'`, lacking a mode that reviews multi-subtask waves plus the final wave.
   - **Sequential DAGs (27):** `split` optimizes subtask count but does not instruct the decomposer to minimize the critical path (longest dependency chain), nor does the UI/CLI show the critical path before building.
   - **Flaky test repairs (36):** A flaky failure in an untouched test file immediately triggers AI repair rounds instead of retrying once and recording the flake.

3. **Findings, progress, inspection & wakefulness (6, 15, 16, 22, 23, 28, 29, 30, 31, 32, 33, 34, 35)**
   - **Cost preview hidden behind local consent (15):** `prepareImplement` prints run counts only *after* local consent succeeds, hiding them in non-interactive runs.
   - **Opaque builder default in UI (16) & missing duration hint (23):** `ImplementSheet` shows `"As configured"` without naming the resolved builder, effort, or per-wave/per-subtask overrides, and does not surface check duration from baseline records.
   - **Doc mismatch on same-family reviews (22) & pnpm store note (6):** `implementation-factory.md` wrongly states an agent never reviews its own family even when explicitly configured; `sandboxing.md` omits the shared pnpm store note.
   - **Unacted `MODERATE`/`MINOR` findings (28):** Per clarification `minor-findings`, list open `MODERATE` and `MINOR` findings alongside `READY_TO_MERGE` and provide an optional human-triggered clean-up step (`--cleanup` / Web UI button).
   - **Misleading `"ready"` status during builds (29) & silent builders (35):** Subtasks show `"ready"` until `build-01.json` completes; neither CLI nor Web UI shows active phase (`building`/`checking`/`in-review`), active agent, elapsed time, or silence duration.
   - **Missing builder override in run records (30):** `runs/run-NN.json` omits `selection.builder` when overridden, and the UI does not show the active builder override.
   - **Inspecting results & paused subtasks (31, 32, 33):** No `smartflows open <slug>` worktree helper, no way to restore a paused subtask's checkpoint tree for inspection, and the UI does not state where copies and branches live.
   - **Host sleep mid-build (34):** macOS/Linux hosts can sleep mid-build while plugged in, stalling local runs for tens of minutes.

### Hard Constraints (Repository Invariants)

- **Subscriptions only:** Zero API-key calls; all agent runs go through `@iserter/cli-agents` (`claude`, `agy`, `codex`, `opencode`). Note: none of the in-scope items strictly require modifying `@iserter/cli-agents`, keeping this build self-contained in `@iserter/smartflows`.
- **State is computed, not stored:** Durable task/implementation state stays purely derived from write-once records under `data/04-implementation/` and git. Ephemeral live-phase telemetry is strictly scoped to process-owned `runtime.json -> inFlight[]` entries that are reaped on process exit/crash.
- **Builder code runs only through a driver:** Cleanup builds, `finalChecks`, and flaky retries all execute through `SandboxRegistry` / `PhaseSessionOpener`. Local consent is never bypassed by `--yes` or `--cleanup`.
- **Lock order:** Always `landing.lock` first, then `task.lock`. Hold `task.lock` for milliseconds only.
- **SSE & Web UI guards:** SSE events carry no page state, absolute paths, or findings text (`web/src/state/sync.ts` refetches; `web/src/state/actions.ts` guards mutations). `src/schemas/wireTypes.ts` and `src/schemas/workflowLayers.ts` remain zero-import browser-safe modules. `web/src/guards.test.ts` and config JSON Schema parity (`src/schemas/config.ts` <-> `schemas/smartflows.schema.json`) must hold.

---

## Existing Repo Primitives to Reuse

- **Config & workflow layering:** `src/schemas/config.ts`, `schemas/smartflows.schema.json`, `src/schemas/workflowLayers.ts`, `src/schemas/presets.ts`, `src/engine/configLoader.ts` (`previewBatchCost`, `runDoctor`), `web/src/model/settingsModel.ts`, `web/src/features/settings/ImplementationTab.tsx`.
- **Write-once implementation records & state:** `src/schemas/implementation.ts`, `src/engine/implementation/records.ts`, `src/engine/implementation/state.ts` (`evaluateImplementationState`, `evaluateChecks`, `evaluatePasses`), `src/engine/implementation/hashing.ts` (`computeGateConfigHash`), `src/engine/implementation/render.ts`.
- **Execution pipeline:** `src/engine/implementation/service.ts` (`implementTask`, `checkTask`, `describeRecords`), `src/engine/implementation/scheduler.ts`, `src/engine/implementation/subtaskRunner.ts`, `src/engine/implementation/waveGate.ts`, `src/engine/implementation/checks.ts`, `src/engine/implementation/setup.ts` (`normalizeFailureOutput`, `fingerprintFailures`), `src/engine/implementation/landing.ts`, `src/engine/implementation/codeReview.ts`, `src/engine/implementation/builder.ts`, `src/engine/implementation/prompts.ts`.
- **Git & trees:** `src/engine/implementation/gitPlumbing.ts` (`HardenedGit`, `checkoutTreeInto`, `worktreesWithBranch`, `stablePatchId`), `src/engine/implementation/buildTrees.ts` (`createOwnedDir`, `checkoutTreeInto`), `src/engine/implementation/integrationBranch.ts`, `src/engine/taskWorktrees.ts`.
- **Locks & live runs:** `src/engine/locks.ts` (`withTaskLock`, `registerInFlightCommand`, `reapStaleInFlightRuns`, `loadLiveRuns`), `src/server/liveRuns.ts` (`LiveRuns`), `src/schemas/wireTypes.ts`.
- **Pairing & planning:** `src/engine/pairing.ts` (`resolveCallableAgentId`, `selectPassReviewers`), `src/engine/rubrics.ts` (`buildSplitTaskGraphPrompt`, `buildAmendSplitPrompt`), `src/engine/taskGraph.ts`, `src/engine/workflows.ts` (`runSplit`, `startCommand`).
- **CLI & server delegation:** `src/cli/bin.ts`, `src/cli/implementCommands.ts` (`prepareImplement`, `startDetached`, `describeImplementation`, `mergeLines`, `pauseLines`), `src/cli/serverClient.ts` (`isLocalServerOnline`, `delegateActionToServer`), `src/server/app.ts` (`/api/health`, `/api/tasks/:slug/actions/preview`), `src/server/implementationRoutes.ts`.
- **Web UI:** `web/src/features/workbench/sheets/ImplementSheet.tsx`, `web/src/features/workbench/SubtaskDagView.tsx`, `web/src/features/workbench/WaveSubtaskCard.tsx`, `web/src/features/workbench/inspector/FindingsTab.tsx`, `web/src/features/runs/RunCard.tsx`, `web/src/model/implementationModel.ts`, `web/src/model/findings.ts`.

---

## Proposed Architecture & Data Flow

### 1. Schema, Config & Build Identity Layer

#### 1.1 Config additions (`src/schemas/config.ts`, `schemas/smartflows.schema.json`, `src/schemas/workflowLayers.ts`)
- Add `finalChecks: z.array(z.string().min(1)).default([])` to `ImplementationConfigSchema` and `WorkflowImplementationConfigSchema` (and `WorkflowLayerImplementation`, `WorkflowLayerDefinition.implementation`, `DEFAULT_IMPLEMENTATION_CONFIG` in `web/src/model/settingsModel.ts`, and `schemas/smartflows.schema.json`).
  - `finalChecks` is workflow-overridable (just like `checks`), propagates through `flattenWorkflow`, and defaults to `[]`.
- Expand `implementation.integration.reviewWaves` enum from `['every', 'final']` to `['every', 'multi-and-final', 'final']` in `ImplementationIntegrationSchema`, `WorkflowImplementationIntegrationSchema`, `WorkflowLayerIntegration`, `schemas/smartflows.schema.json`, and `web/src/model/settingsModel.ts`.
- Add browser-safe helper `shouldReviewWave(reviewWaves: 'every' | 'multi-and-final' | 'final', opts: { isFinal: boolean; subtaskCount: number }): boolean` in `src/schemas/implementation.ts`:
  - `'every'` -> `true`
  - `'final'` -> `opts.isFinal`
  - `'multi-and-final'` -> `opts.isFinal || opts.subtaskCount > 1`
- Add browser-safe helper `computeTaskGraphMetrics(subtasks)` in `src/schemas/subtaskSizing.ts` (re-exported cleanly, zero Node imports):
  - Computes `{ waveCount, maxParallelWidth, longestChain: string[], longestChainLength: number }` via deterministic DP over topological order (tie-breaking lexicographically by subtask ID).

#### 1.2 Record & Wire Type Extensions (`src/schemas/implementation.ts`, `src/schemas/artifacts.ts`, `src/schemas/wireTypes.ts`)
- `ImplementationRunRecordSchema.selection`: add optional `builder: z.string().min(1).optional()` and `cleanup: z.literal(true).optional()`.
- `BuildCauseSchema`: add `'cleanup'`.
- `LandingRecordSchema`:
  - Expand `kind` to `z.enum(['subtask', 'integration-fix', 'cleanup'])`.
  - Add `noOp: z.boolean().default(false)` (backwards compatible with existing records).
- `CheckRecordSchema`:
  - Add optional `reusedFrom: z.string().min(1).optional()` (relative path to the source check record, e.g. `T01/check-01.json`).
  - Add optional `flakyRetries: z.array(FlakyRetryEntrySchema).optional()` where each entry records `{ command, failedTestFiles: string[], exitCode: number | null, durationMs: number, initialOutputTail: string }`.
- `TaskGraphArtifactSchema` & `AmendSplitPayloadSchema`:
  - Add optional `manualFollowUps: z.array(z.string().min(1)).default([])` (also added to `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` in `src/schemas/jsonSchemas.ts`).
- `InFlightRunRecordSchema` (`src/schemas/artifacts.ts`):
  - Add optional ephemeral `activeSteps?: ActiveStepRecord[]`:
    `{ scopeId: string, phase: 'setup' | 'building' | 'hooks' | 'checking' | 'in-review' | 'landing', agentId?: string, startedAt: string, lastOutputAt?: string }`.
- `src/schemas/wireTypes.ts`:
  - Add `ActiveStepWire` and attach optional `activeStep?: ActiveStepWire` on `ImplementationSubtaskStateWire` and `ImplementationWaveStateWire`.
  - Add `NonBlockingFindingWire`: `{ id, sourceId, scopeId, severity: 'MODERATE' | 'MINOR', title, file?, startLine?, endLine?, anchorUnresolved?: boolean }`.
  - Add optional fields on `ImplementationStateWire`: `activeBuilderOverride?: string`, `workCopiesDir?: string`, `openNonBlockingFindings?: NonBlockingFindingWire[]`.
  - Add `lastActivityAt?: string` on `LiveRunSummaryWire`, plus constant `SILENT_RUN_WARNING_MS = 5 * 60_000`.

#### 1.3 CLI <-> Server Build Compatibility (`src/buildInfo.ts`, `src/server/app.ts`, `src/cli/serverClient.ts`, `tsup.config.ts`)
- Add `src/buildInfo.ts` exporting `getSmartFlowsBuildInfo(): { version: string; buildId: string }`:
  - Reads `version` from `package.json` (eliminating hardcoded `'0.3.0'` in `bin.ts` and `app.ts`).
  - Resolves `buildId`:
    1. `process.env.SMARTFLOWS_BUILD_ID` (test seam).
    2. Build-time `__SMARTFLOWS_BUILD_ID__` injected via `tsup.config.ts` `define` (shared across `cli/bin` and `index` built in the same invocation, e.g., deterministic SHA-256 of `src/` or build timestamp + version).
    3. Dev-mode (`tsx`) fallback: SHA-256 over content of `package.json`, `src/schemas/config.ts`, `src/schemas/implementation.ts`, `src/schemas/wireTypes.ts`, `src/server/app.ts`, and `src/server/implementationRoutes.ts`, memoized once at process start.
- `GET /api/health` in `src/server/app.ts` returns `{ ok: true, service: 'smartflows', version, buildId, startedAt }`.
- Add `ServerVersionMismatchError` and `probeLocalServer(config)` in `src/cli/serverClient.ts`:
  - Returns `'offline' | 'compatible' | { kind: 'mismatch', serverVersion, serverBuildId, localVersion, localBuildId }`.
  - `delegateActionToServer`, `delegateLongAction`, `delegateWorkflowPreviewToServer`, and `delegateSetWorkflowToServer` check compatibility first: if `'mismatch'`, throw `ServerVersionMismatchError` with actionable remediation (`Restart \`smartflows serve\`, or re-run with \`--direct\` if no server run is active on this task.`).
  - `runDoctor` also emits a warning if a running local `serve` mismatches the current CLI build.

---

### 2. Planning, Pairing & Split Pipeline (Items 8, 12, 13, 27)

#### 2.1 Clear Self-Review Error Message (`src/engine/pairing.ts`)
- Extend `resolveCallableAgentId` with optional `excludeReason?: string`.
- When `primaryCheck.ok && avoidAgentIds?.has(requestedAgentId)` and no fallback is callable:
  - Format message using `excludeReason` when present (instead of generic `'excluded'`):
    - In `pickPassReviewerIds`: pass `excludeReason: \`an agent cannot review its own work (it is also the \${context.authorRole})\`` when `authorIds.has(id)`.
    - Replace misleading `"and no configured fallback agent is authenticated"` with `"and no other configured fallback agent is available"`.
- Both `smartflows doctor` (`collectSandboxReadiness` -> `findMissingAgent`) and `runPreflight` automatically surface the clear message.

#### 2.2 Split Prompt Enhancements (`src/engine/workflows.ts`, `src/engine/rubrics.ts`, `src/engine/taskGraph.ts`)
- **Non-blocking Master Plan review notes (13):** In `SmartFlowsEngine.runSplit`, load `MasterReviewArtifact` records from `manifest.masterReviews` matching `approval.approvedSha256` or `approval.passesVerifiedOnSha256`. Extract `{ reviewId, passId, reviewerAgentId, note }` from `nonBlockingNotes[]` (deduplicated, capped at 12,000 chars) and pass into `buildSplitTaskGraphPrompt` / `buildAmendSplitPrompt` wrapped in `fenceUntrusted(...)`.
- **`.agents/` local protection & manual follow-ups (12):** Pass `unbuildableLocalGlobs` (`AGENT_SETTINGS_GLOBS`) to `buildSplitTaskGraphPrompt` / `buildAmendSplitPrompt` when `implementation.enabled && sandbox.backend === 'local'`. Instruct the decomposer NOT to place those paths in `ownedPaths` and instead list needed edits in `manualFollowUps[]`. Emit a deterministic warning during `split` and `runPreflight` if any subtask still owns an `AGENT_SETTINGS_GLOBS` path under `local`.
- **Parallelism / critical path guidance (27):** Add an explicit sizing/graph rule in `buildSplitTaskGraphPrompt` / `buildAmendSplitPrompt`: minimize the longest dependency chain (number of sequential waves); prefer parallel subtasks with disjoint `ownedPaths` over linear chains.
- **Targeted verify commands (25):** Instruct the decomposer that `verifyCommands[]` on each subtask should contain fast, targeted commands (e.g., `pnpm typecheck` and single-file test commands for touched tests) rather than repeating the full repository test suite.
- Persist `manualFollowUps` on `TaskGraphArtifact` and display both `manualFollowUps` and `computeTaskGraphMetrics(graph.subtasks)` in `split` CLI output, `prepareImplement`, `SubtaskDagView.tsx`, `ImplementSheet.tsx`, and `04-implementation.md`.

---

### 3. Implementation Engine: Checks, Wave Gate, Flake Retry, Fingerprints & No-Op Landings (Items 11, 24, 25, 26, 28, 36, 37, 38)

#### 3.1 Final-Wave Checks & Gate Config Hashing (`src/engine/implementation/hashing.ts`, `waveGate.ts`, `state.ts`, `service.ts`)
- Keep `computeGateConfigHash(config)` unchanged for baseline, subtasks, and non-final waves (so editing `finalChecks` never invalidates earlier green checks!).
- Add `computeFinalGateConfigHash(config)`:
  - If `config.finalChecks.length === 0`, returns `computeGateConfigHash(config)` (100% backwards compatible with existing records).
  - Otherwise hashes `[computeGateConfigHash(config), config.finalChecks]`.
- In `waveGate.ts` (`runRound`):
  - For `final === true`, `commands = combineCheckCommands(implementation.checks, implementation.finalChecks)` and `checkConfigHash = computeFinalGateConfigHash(implementation)`.
  - For `final === false`, `commands = implementation.checks` and `checkConfigHash = ctx.configHash`.
- In `state.ts` (`evaluateImplementationState`): bind final-wave checks and final `WaveGateRecord` validation against `computeFinalGateConfigHash(config)`.
- In `service.ts` (`checkTask`): when checking the final wave (or with no `--subtask` / `--wave` once at the final wave), include `implementation.finalChecks` and `computeFinalGateConfigHash`.

#### 3.2 Reusing Passing Subtask Checks on Identical Code Trees (Item 24)
- Add `findReusablePassingCheck(records, { scopeIds, requiredCommands, binding })` in `src/engine/implementation/state.ts`:
  - Matches a passing `CheckRecord` in `scopeIds` (the wave's subtasks) ONLY when ALL hold:
    1. `record.passed === true` and `requiredCommands.length > 0`;
    2. `record.codeTreeSha === binding.codeTreeSha`;
    3. `record.graphSha256 === binding.graphSha256`;
    4. `record.configHash === binding.configHash` (Note: for a final wave with non-empty `finalChecks`, `requiredCommands` includes `finalChecks`, which a subtask check never ran, so reuse is automatically skipped!);
    5. `sameEnvironment(record, binding)` AND `record.imageDigest === binding.imageDigest`;
    6. Every command in `requiredCommands` exists in `record.results` with `status === 'passed'`;
    7. No corrupt check record exists in that scope after `record`.
- In `waveGate.ts` (`runRound`): before invoking `opts.checks.run`, call `findReusablePassingCheck`. On match, write `W<N>/check-NN.json` with `reusedFrom: recordRelPath('check', source)`, filtered `results` matching `requiredCommands`, `passed: true`, and matching binding fields — zero shell commands executed!

#### 3.3 `integration.reviewWaves: 'multi-and-final'` (Item 26)
- Replace `final || implementation.integration.reviewWaves === 'every'` with `shouldReviewWave(implementation.integration.reviewWaves, { isFinal: final, subtaskCount: waveSubtasks.length })` in `waveGate.ts`, `state.ts`, and `configLoader.ts` (`previewImplement`).
- Update `findWaveStart` in `waveGate.ts`: when earlier waves skipped integration review (under `'final'` or `'multi-and-final'`), set `baseTreeSha` to the tip of the **most recent wave whose gate approved `integrationReviewPasses`** (or `opts.target.baseSha` if none), so unreviewed single-subtask waves are always included in the next integration review diff.

#### 3.4 Builder Prompt Targeted Testing (Item 25)
- Update `buildBuilderPrompt` in `src/engine/implementation/prompts.ts`:
  - Clarify that the engine runs the full project verification suite on a clean copy after the builder finishes.
  - Instruct the builder to run typechecking and the unit/integration tests covering its changed/added files (rather than the entire repository test suite) before finishing, while still meeting all listed `verifyCommands`.

#### 3.5 One-Shot Flaky Test Re-Run on Untouched Test Files (Item 36)
- Add `extractFailingTestFiles(output: string): string[]` in `src/engine/implementation/checks.ts` (handles Vitest/Jest `FAIL <path>`, `❯ <path>:<line>`, pytest `FAILED <path>::`, Node test runner, and Go package/file failures; normalizes to repo-relative POSIX paths).
- Extend `CheckRunner.run` input with optional `touchedPaths?: readonly string[]` (passed from `subtaskRunner.ts` using `parseRawDiff(git.rawDiff(baseTreeSha, treeSha))` and from `waveGate.ts` using `parseRawDiff(git.rawDiff(waveStartTreeSha, treeSha))`).
- When `kind` is `'subtask'` or `'wave'`, `done.failure === null` (not a timeout/OOM/setup error), `failed.length > 0`, and `touchedPaths` is provided:
  1. For each failed command, extract `failingFiles = extractFailingTestFiles(run.output)`.
  2. If `failingFiles.length > 0` AND every failing file is **absent** from `touchedPaths` (strictly untouched test file):
  3. Re-run **only** the failed command(s) **once** on a fresh clean tree copy of the same `treeSha`.
  4. If every retried command now passes:
     - Write `check-NN.json` with `passed: true`, updated passing results, and `flakyRetries: [{ command, failedTestFiles, exitCode, durationMs, initialOutputTail }]`.
     - Surface a warning in `state.warnings`, `04-implementation.md`, and CLI/UI output naming the flaky test file(s) and command.
  5. If the retry fails again, record `passed: false` (keeping the failure fingerprint) and proceed to normal repair.

#### 3.6 Deterministic `failureFingerprint` & Wave-Gate Early Stop (Item 37)
- **Wave-gate early stop (`src/engine/implementation/waveGate.ts`):**
  - Track `let lastCheckFingerprint: string | null = null` inside `runWaveGate`.
  - When `round.status === 'red'`: compute `fp = round.failure.fingerprint ?? sha256Text(\`\${round.failure.reason}\\n\${round.failure.message}\`)`. If `fp === lastCheckFingerprint`, pause immediately with hint `'The last repair ended with the same wave check failure, so repairs stopped.'`. Reset `lastCheckFingerprint = null` if checks pass and a later review triggers a fix.
- **Stable failure output normalization (`src/engine/implementation/setup.ts` & `checks.ts`):**
  - Pass `[session.workspacePath, ...pathSpellings(tree.dir), ...pathSpellings(path.dirname(tree.dir))]` to `fingerprintFailures`.
  - Expand `VOLATILE` patterns with:
    - 13-digit epoch ms timestamps (`/\b1[6-9]\d{11}\b/g` -> `<epoch-ms>`),
    - Owned work directory IDs (`/\b(?:checks|setup|hooks|(?:build|review)-[A-Za-z0-9_-]+)-[0-9a-f]{8}\b/g` -> `<work-dir>`),
    - Byte/memory sizes (`/\b\d+(?:\.\d+)?\s?(?:kB|KB|MB|GB|KiB|MiB|GiB)\b/g` -> `<size>`),
    - Temp dir suffixes (`/\b(?:smartflows|vitest|tmp)-[A-Za-z0-9_-]{6,}\b/g` -> `<tmp-name>`).
  - Strip volatile passing-test & runner-timing lines (`^\s*[✓✔·↓]\s`, `^\s*PASS\s`, `^\s*(?:Start at|Duration|Time:|RUN\s+v\d)\b`) when non-passing lines remain, so tests fluctuating across Vitest's 300ms slow-test threshold never perturb the fingerprint.
  - Deduplicate and sort normalized lines **before** capping to `FINGERPRINT_LINES`.

#### 3.7 No-Op Landings Without Empty Commits (Item 38)
- In `src/engine/implementation/landing.ts`:
  - In `findLandedBuild`: check `records.landing.find((l) => l.scopeId === scopeId && l.buildId === buildId)` first (verifying `git.isAncestor(l.commitSha, tipSha)` for `noOp` landings) so retries recognize no-op landings idempotently.
  - In `landLocked`, after `rebaseOntoTip`: if `treeSha === tipTreeSha`, skip `git.commitTree`, `git.updateRef`, and `worktree.fastForward`; write `LandingRecord` with `parentSha: tipSha`, `commitSha: tipSha`, `treeSha: tipTreeSha`, `codeTreeSha`, `patchId: null`, and `noOp: true`.
  - Update `SUMMARIES.landing` and `readImplementationDiff` in `service.ts` to render no-op landings cleanly (`recorded without changes at <sha>`, empty diff).

#### 3.8 Open Non-Blocking Findings (`MODERATE`/`MINOR`) & Optional Clean-Up Pass (Item 28)
- **Derived state (`codeReview.ts`, `state.ts`, `service.ts`):**
  - Add `listOpenNonBlockingFindings(records, graph)` in `codeReview.ts`:
    - Scans all `CodeReviewRecord`s across landed subtasks and passed wave gates (excluding abandoned pre-fresh-start builds and any finding already answered in a verified `cleanup` `findings-ledger` record).
    - Collects all `MODERATE` and `MINOR` findings, keeping `id`, `sourceId`, `scopeId`, `severity`, `title`, `evidence`, `suggestedFix`, `anchor`, and `anchorUnresolved`.
  - Populate `openNonBlockingFindings` on `ImplementationStateWire` (summary anchor fields) and `nonBlockingFindings` on `ImplementationDetail` (full evidence & suggested fix).
- **Visibility at `READY_TO_MERGE`:**
  - `renderImplementationMarkdown` (`render.ts`), `mergeLines`/`reportOutcome`/`describeImplementation` (`implementCommands.ts`), and `SubtaskDagView.tsx` (`BoardHeader` merge panel) list open `MODERATE`/`MINOR` findings and show the optional clean-up action (`smartflows implement <slug> --cleanup` / **"Run clean-up pass…"** button).
  - `FindingsTab.tsx` (`web/src/model/findings.ts`) displays `MODERATE`/`MINOR` findings with a `Non-blocking` badge alongside blocking findings.
- **Optional `--cleanup` execution (`service.ts`, `subtaskRunner.ts`, `implementationRoutes.ts`, `implementCommands.ts`):**
  - Refused via `ImplementRefusedError` if `!state.readyToMerge`, if `wave`/`subtaskId`/`fresh` are also set, or if `openNonBlockingFindings.length === 0`.
  - Records `selection: { cleanup: true, ...(builder ? { builder } : {}) }` on `run-NN.json`.
  - Runs a single `WorkItem` (`scopeId: 'cleanup'`, `kind: 'cleanup'`, `wave: finalWave`, `ownedPaths`: union of all subtasks' `ownedPaths`, `verifyCommands`: `combineCheckCommands(checks, finalChecks)`) with `cause: 'cleanup'` and `openFindings: openNonBlockingFindings`.
  - Goes through full gates: diff audit -> commit hooks -> checks (`checks` + `finalChecks`) -> `codeReviewPasses` (or `integrationReviewPasses` if `codeReviewPasses` is empty) with `FindingsLedgerVerifier` accepting `fixed` or `rejected_false_positive` for each targeted non-blocking finding -> `lander.land()` (no-op if no files changed) -> writes a new final `WaveGateRecord` at the new tip SHA.
  - `previewBatchCost` supports `cleanup: true` so both CLI and `ImplementSheet` preview run counts and require human confirmation (plus local consent if needed).

---

### 4. Live Progress, Silence Warnings, Wakefulness & Inspection (Items 10, 15, 16, 23, 29, 30, 31, 32, 33, 34, 35)

#### 4.1 Live Subtask/Wave Phase & Builder Silence Tracking (Items 29, 30, 35)
- **Ephemeral lease telemetry (`src/engine/locks.ts`):**
  - Add `updateInFlightActiveStep(taskDir, leaseRunId, scopeId, step | null)` which holds `task.lock` briefly (<1ms) to upsert/delete an entry in `runtime.json -> inFlight[leaseRunId].activeSteps`.
  - Never touches `manifest.json` or `data/04-implementation/`; automatically cleared when `lease.complete()` runs or `reapStaleInFlightRuns()` reaps a dead PID.
- **Step instrumentation (`service.ts`, `subtaskRunner.ts`, `waveGate.ts`, `builder.ts`, `checks.ts`, `codeReview.ts`):**
  - Thread an optional `onActivity?: (update: { scopeId: string; phase: ActiveStepPhase | null; agentId?: string; touchOutput?: boolean }) => void` callback.
  - Update on transitions (`setup`, `building`, `hooks`, `checking`, `in-review`, `landing`, and `null` on completion) and emit `implementation-updated` with `scopeId` so the Web UI refetches immediately.
  - On `agent-cli-event` or guest `onStdout`/`onStderr` chunks, throttle `lastOutputAt` updates to `runtime.json` (at most once every 5s per `scopeId`) to avoid lock contention.
- **Run record builder override (30):**
  - Persist `builder: options.builder` inside `run-NN.json -> selection`.
  - Surface `activeBuilderOverride` on `ImplementationStateWire` and show it in `SubtaskDagView.tsx` `BoardHeader`, `WaveSubtaskCard.tsx`, and `SUMMARIES.run`.
- **Silence warnings (35):**
  - `LiveRuns` (`src/server/liveRuns.ts`) records `lastActivityAt` on `agent-run-started` and updates it on every `agent-cli-event`.
  - `RunCard.tsx` displays `Last output: <duration> ago` and renders an attention warning pill when `nowMs - Date.parse(lastActivityAt) >= 5 * 60_000`.
  - `WaveSubtaskCard.tsx` displays the active phase (`Building`, `Checking`, `In review`), active agent, live elapsed duration, and silence warning badge when `activeStep.lastOutputAt` is stale >= 5 minutes.
  - CLI `describeImplementation` (`implementCommands.ts`) renders `T01:building (claude-opus, 3m 12s)` (and `⚠ silent 6m 10s` when >= 5m); direct CLI runs emit a stderr warning every 5m while an agent has no output.

#### 4.2 Reliable `--detach` Registration (Item 10)
- Extract `startDetachedCommand` in `src/cli/detach.ts` (reused by both `bin.ts` for `plan`/`propose`/`review`/`master`/`run` and `implementCommands.ts` for `implement`/`run`):
  - Snapshots pre-spawn `inFlight` run IDs, `runtime.json -> history` count, and (for `implement`) `latestRunId`.
  - Redirects detached child stdio to `tasks/<slug>/.smartflows/logs/<cmd>-detached-<ts>.log` (mode `0600`).
  - Polls every 100–250ms until:
    1. A new `inFlight` entry (or `latestRunId` change) appears in `runtime.json` / implementation records, OR
    2. `history.length` increases (command already ran and completed cleanly), OR
    3. The child process exits early (prints log tail and forwards child exit code).
  - Returns `{ detached: true, pid, slug, logFile, waitCommand }` only once registered, guaranteeing an immediate `smartflows wait <slug> --until-pause` never races startup.

#### 4.3 Host Sleep Inhibition (`src/engine/implementation/sleepInhibitor.ts`, Item 34)
- Acquire in `implementTask` right before `runSchedule`, release in `finally` (and on abort/shutdown):
  - **macOS (`darwin`):** `spawn('caffeinate', ['-i', '-s', '-w', String(process.pid)], { stdio: 'ignore' })` + `.unref()`. The `-w <pid>` flag ensures automatic release on `SIGKILL`.
  - **Linux (`linux`):** `spawn('systemd-inhibit', ['--what=idle:sleep', '--who=SmartFlows', '--why=SmartFlows implementation build', '--mode=block', 'sh', '-c', 'cat >/dev/null'], { stdio: ['pipe', 'ignore', 'ignore'] })` + `.unref()`. Keeping stdin open (and closing it on `release()` or OS process death) guarantees automatic release even on `SIGKILL` without leaked inhibitors.
  - Missing binary / unsupported OS fails open silently (never blocks a build); injectable `sleepInhibitor` seam on `ImplementationEnv` for unit tests.

#### 4.4 Opening Results & Restoring Paused Subtasks (`src/engine/implementation/openWorktree.ts`, `src/cli/implementCommands.ts`, Items 31 & 32)
- Add CLI command `smartflows open <slug>` with options `--subtask <TXX>`, `--dir <path>`, `--attach`, `--close`:
  - **Branch mode (default, no `--subtask`):**
    - For GitHub worktree tasks: prints the existing worktree path (no duplicate worktree).
    - For local tasks: resolves `smartflows/<slug>` tip SHA via `HardenedGit`. Creates (or fast-forwards if already exists and clean) a **detached-HEAD** worktree at `~/.smartflows/open/<repoId>/<slug>` (or `--dir`) via `git worktree add --detach <dir> <tipSha>`. Detached HEAD ensures `smartflows implement --resume` / `--cleanup` is NEVER blocked by `worktreesWithBranch`!
    - If `--attach` is explicitly passed, checks out the branch directly and warns that `--close` is required before resuming `implement`.
    - `--close` runs `git worktree remove <dir>` without `--force` (refusing if dirty) and prunes.
  - **Paused subtask inspection mode (`--subtask <TXX>`):**
    - Resolves the latest unlanded build checkpoint for `<TXX>` (`refs/smartflows/<slug>/<TXX>/<buildId>`).
    - Materializes `build.treeSha` into `~/.smartflows/inspect/<repoId>/<slug>-<TXX>` using `HardenedGit` `checkoutTreeInto` (no hooks/filters run).
    - Initializes a standalone synthetic `.git` inside that inspect directory whose base commit is `build.baseTreeSha` (via `writeTreePack` / `git init` + `commit-tree`), so `git status` and `git diff` show the exact failing edits without referencing the user's real repository.
    - `--close` removes the inspect directory.
  - Update `pauseLines` (`implementCommands.ts`) and `SubtaskDagView.tsx` pause banner to display `smartflows open <slug> --subtask <TXX>` for failing subtasks, and `mergeLines` to mention `smartflows open <slug>` to run and inspect before merging.

#### 4.5 Start Dialog, Cost Preview & Location Clarity (Items 15, 16, 23, 33)
- **CLI (`prepareImplement` in `implementCommands.ts`):** Move run-count, build-location, critical-path, rough baseline check time, and uncommitted-path warnings **above** the local-consent prompt/pause check so both TTY and non-TTY users see them together.
- **Baseline check duration estimate (`configLoader.ts`, `implementationRoutes.ts`, `app.ts`):** When a `baseline/check-*.json` record exists with `results.length > 0`, compute `estimatedCheckMs: { baselineCheckMs, checkRuns, minTotalCheckMs }` (accounting for item 24 single-subtask reuse) and include it on `BatchCostPreview`.
- **Web UI (`ImplementSheet.tsx` & `SubtaskDagView.tsx`):**
  - Replace `<option value="">As configured</option>` with the resolved agent ID and effort (e.g., `As configured: claude-opus (effort: high)`), show effort on all `<AgentOptions>`, and list applicable `perWave`/`perSubtask` overrides when building multiple subtasks.
  - Show critical path (`longestChain`), rough check duration (when baseline exists), and a **"Where work happens"** block naming the branch (`smartflows/<slug>`), build copies location (`~/.smartflows/work/<repoId>`), and confirming the user's checkout does not change.
- **Docs (6, 22):** Update `docs/dev-guide/implementation-factory.md`, `docs/dev-guide/sandboxing.md`, and `README.md` (and note `.agents/skills/smartflows/SKILL.md` in manual follow-ups).

---

## Edge Cases & Failure Modes

- **Wave check reuse vs `finalChecks` or environment mismatch (11, 24):** If a single-subtask wave is also the final wave and `finalChecks` is non-empty (e.g., `pnpm test:browser`), the subtask's `check-01.json` did not run `finalChecks`, so `findReusablePassingCheck` returns `null` and the wave gate runs the combined checks. Similarly, if the user switches `--sandbox docker` after a `local` subtask run (or updates the Docker image digest), `sameEnvironment` / `imageDigest` fails and checks re-run.
- **`multi-and-final` review base SHA across skipped waves (26):** If Wave 0 (1 subtask, skipped) and Wave 1 (1 subtask, skipped) precede Wave 2 (2 subtasks, reviewed), `findLastReviewedWaveTip` walks back to `target.baseSha` so Wave 2's integration review inspects the combined diff of Waves 0–2 rather than missing Waves 0–1.
- **Flaky retry masking real failures (36):** Retry only triggers when (a) at least one failing test file path is parsed from stdout/stderr, AND (b) zero parsed failing files are in `touchedPaths`. Unparseable output, build/typecheck errors, timeouts, OOMs, baseline checks, manual checks, and failures in touched test files NEVER retry. Even when retried, a real regression fails again deterministically; only a genuine pass on the exact same immutable `treeSha` is recorded as flaky.
- **No-op landing on crash recovery & review carry-over (38):** Because no git commit is created when `treeSha === tipTreeSha`, `findLandedBuild` checks `records.landing` directly (before `listTrailerCommits`) and verifies `git.isAncestor(record.commitSha, tipSha)`. `waveGate.ts` compares `Date.parse(r.createdAt) >= Date.parse(lastFix.createdAt)`, so a no-op fix that answers findings via `findingsLedgerEntries` still causes the review pass to re-evaluate cleanly without looping.
- **`smartflows open` vs concurrent `implement --resume` (31):** Detached-HEAD worktrees never lock `refs/heads/smartflows/<slug>`, avoiding `branch-diverged`. If the user edits files inside `~/.smartflows/open/...`, a subsequent `smartflows open` detects the dirty tree and refuses to overwrite or reset it; `--close` refuses to delete a dirty worktree without `--force`.
- **Detached process crashes before registering (10):** `startDetachedCommand` races the poll loop against `child.once('exit')` and `child.once('error')`. If the child exits non-zero (e.g. invalid config or command conflict) before writing `inFlight`, the parent prints the detached log tail and exits with the child's exit code instead of hanging until timeout or reporting success.
- **Outdated `serve` during `wait` / `status` vs mutating commands (14):** `status` and `wait` read disk directly and do not depend on `serve`; delegated mutating actions (`plan`, `propose`, `review`, `master`, `approve`, `split`, `implement`, `check`, `complete`, `cancel`, `reopen`, `set-workflow`) fail fast with `ServerVersionMismatchError` rather than silently running with mismatched schemas or bypassing an active server.
- **Process crash during live `activeSteps` or sleep inhibition (29, 34):**
  - If `implement` is killed with `SIGKILL`, `reapStaleInFlightRuns` removes the dead `inFlight` entry (along with its `activeSteps`), so `status` immediately reverts to `interrupted` pause state.
  - On macOS, `caffeinate -w <pid>` exits automatically when `<pid>` dies. On Linux, `systemd-inhibit ... sh -c 'cat >/dev/null'` receives EOF on its stdin pipe and exits automatically when the parent dies.
- **Cleanup pass pauses or raises findings (28):** If `--cleanup` pauses (e.g., checks fail or reviewer blocks), `state.readyToMerge` remains `true` for the already-landed wave gates UNLESS the cleanup commit landed without a new final gate. Because landing and writing the updated final `WaveGateRecord` happen under the landing flow (and `cleanup` only lands after passing checks & reviews), the integration branch tip is never left unverified. If the builder rejects a `MODERATE`/`MINOR` finding with valid `rejected_false_positive` rationale (≥40 chars), `FindingsLedgerVerifier` accepts it and `listOpenNonBlockingFindings` marks it resolved so it no longer appears open.

---

## Security & Policy Guardrails

- **Local `.agents/` protection preserved (12):** `AGENT_SETTINGS_GLOBS` (`**/.agents/**`, `**/.claude/**`, `**/.codex/**`, `**/.opencode/**`, `**/.gemini/**`, `.mcp.json`, `opencode.json`, `opencode.jsonc`) and `REVIEW_RESTORED_PATH_GLOBS` are NOT weakened. Builders still cannot persist edits to agent config in local mode; such work is routed to `manualFollowUps` for the human.
- **Consent & confirmation boundaries (15, 28):**
  - Showing cost previews before local consent never auto-grants consent; `--yes` still never accepts `local-consent`.
  - `--cleanup` requires explicit human invocation, goes through the same `local-consent` and batch-confirmation guards, and runs inside the selected sandbox driver.
- **Untrusted text fencing & sanitization (13, 28, 36):**
  - Master Plan `nonBlockingNotes` injected into the `split` prompt are wrapped with `fenceUntrusted(...)` and length-capped so reviewer output cannot break prompt framing.
  - Flaky failure `initialOutputTail` stored in `check-NN.json` passes through `redactAndBound(...)` (stripping secrets and VT control codes).
  - Non-blocking finding titles/anchors rendered in `04-implementation.md` and CLI output pass through existing Markdown escaping (`render.ts`) and terminal control-char stripping (`plain()`).
- **Hardened git & host safety (31, 32, 34):**
  - `smartflows open <slug> --subtask <TXX>` materializes checkpoints strictly via `HardenedGit` (`checkoutTreeInto` with hooks/filters disabled) into `~/.smartflows/inspect/` with mode `0700` and NEVER executes project scripts or repository hooks automatically.
  - `smartflows open <slug>` prints a warning that running code in the worktree executes model-written code on the host.
  - `sleepInhibitor` invokes `caffeinate` / `systemd-inhibit` via `spawn` with argument arrays (no shell interpolation of user input) and minimal `hostToolEnv()`.
- **SSE & Web UI boundary invariants (29, 30, 33, 35):**
  - SSE events remain state-free (`type`, `projectId`, `taskSlug`, `reason`, `scopeId?`) — no file paths, findings, or active step objects in SSE payloads.
  - `workCopiesDir` is formatted with `~/` when under `os.homedir()` and returned only on authenticated `/api/tasks/:slug` responses.
  - `web/src/guards.test.ts` constraints (zero `dangerouslySetInnerHTML`, zero `node:*` imports, zero disallowed `src/engine/` imports, `sf.theme`-only `localStorage`) are preserved.

---

## Verification Strategy

All verification uses the `fake` CLI provider and temporary `SMARTFLOWS_HOME` directories (never touching `~/.smartflows` or spending real model quota):

1. **Schema & config parity tests:**
   - Update `src/schemas/implementationConfig.test.ts`, `src/schemas/jsonSchemas.test.ts`, `src/schemas/workflowLayers.test.ts`, and `src/schemas/implementation.test.ts` to cover `finalChecks`, `integration.reviewWaves: 'multi-and-final'`, `selection.builder`, `selection.cleanup`, `LandingRecord.noOp`, `CheckRecord.reusedFrom`, `CheckRecord.flakyRetries`, `TaskGraphArtifact.manualFollowUps`, and `computeTaskGraphMetrics`.
2. **Engine unit & integration tests:**
   - `src/engine/pairing.implementation.test.ts` & `src/engine/configLoader.implementation.test.ts`: explicit reviewer equal to builder with empty fallbacks produces clear self-review explanation in `doctor` and `preflight`.
   - `src/engine/implementation/waveGate.test.ts` & `checks.test.ts` & `setup.test.ts`:
     - Final-wave-only `finalChecks` execution and selective hash invalidation (editing `finalChecks` leaves subtask/earlier-wave checks valid).
     - Single-subtask wave check reuse (`reusedFrom` written, shell runner called once) and cache-miss cases (different `codeTreeSha`, different environment, non-empty `finalChecks`).
     - `reviewWaves: 'multi-and-final'` skipping single-subtask non-final waves and expanding next review's `baseTreeSha` to cover skipped waves.
     - Flaky retry: untouched failing test passes on retry -> `passed: true` + `flakyRetries` recorded + warning emitted; touched failing test or persistent failure -> `passed: false`, normal repair.
     - `normalizeFailureOutput` stability across Vitest slow-test line churn, epoch timestamps, work-dir IDs, and memory sizes; `runWaveGate` pauses early on second identical failure fingerprint.
   - `src/engine/implementation/landing.test.ts` & `subtaskRunner.test.ts`: no-op repair/fix (`treeSha === tipTreeSha`) writes `LandingRecord` with `noOp: true`, `commitSha === tipSha`, creates zero git commits, and recovers idempotently.
   - `src/engine/implementation/service.test.ts` & `state.test.ts`:
     - `runs/run-01.json` records `selection.builder`; `activeSteps` transitions subtask status from `ready` -> `in-progress` with `phase`, `agentId`, `startedAt`, `lastOutputAt` while running and clears on completion/reap.
     - Open `MODERATE`/`MINOR` findings surface on `READY_TO_MERGE`, and `runImplement({ slug, cleanup: true })` runs cleanup, verifies findings ledger, updates final gate, and clears resolved non-blocking findings.
     - `sleepInhibitor.test.ts`: verifies macOS `caffeinate -i -s -w <pid>` args, Linux `systemd-inhibit` pipe-EOF lifecycle, missing-binary fail-open, and idempotent release.
     - `openWorktree.test.ts`: verifies detached-HEAD worktree creation (and that `implement --resume` still succeeds while open), dirty-worktree refusal on update/close, and `--subtask` checkpoint materialization with synthetic base-diff `.git`.
   - `src/engine/workflows.ts` / `rubrics.ts` tests: `runSplit` injects Master Plan `nonBlockingNotes`, includes `.agents/` local-build rule + `manualFollowUps`, and includes critical-path guidance; `prompts.test.ts` verifies targeted-test builder prompt wording.
   - Audit `scheduler.test.ts`, `service.test.ts`, and `scenarios.e2e.test.ts` for any remaining parallel-order test flakes (item 9).
3. **CLI & server tests:**
   - `src/cli/serverClient.test.ts` & `src/server/server.test.ts`: `/api/health` returns `version` + `buildId`; mismatched `serve` triggers `ServerVersionMismatchError` with restart/`--direct` hint.
   - `src/cli/implementCommands.test.ts` & `src/cli/bin` detach tests: `--detach` waits for `inFlight` registration before returning; early child crash surfaces log tail & exit code; `prepareImplement` prints run counts and critical path before local consent; `status` prints active phase, agent, elapsed time, and silence warning.
   - `src/server/liveRuns.test.ts`: verifies `lastActivityAt` updates on `agent-cli-event`.
4. **Web UI & browser E2E tests:**
   - Unit tests in `web/src/model/implementationModel.test.ts`, `web/src/model/findings.test.ts`, `web/src/features/settings/implementationSettings.test.ts`, and `web/src/guards.test.ts`.
   - Browser E2E tests (`pnpm test:browser`) verifying `ImplementSheet` resolved builder + effort + overrides + check duration + "where work happens", `SubtaskDagView` active phase + builder override + `READY_TO_MERGE` non-blocking findings + clean-up action, `RunCard` silence timer/warning, and `ImplementationTab` `finalChecks` + `multi-and-final` controls.
5. **Final verification gate:**
   - `pnpm typecheck && pnpm test && pnpm test:browser`.

---

## Explicit Non-Goals

- **Vendor CLI research & `@iserter/cli-agents` flag changes (brief items 1–5):** Deferred per clarification `scope` (Antigravity `--mode plan` vs `--disable-slash-commands`, detached child process reaping for Antigravity/OpenCode, Codex `codex_apps` disable flag, Claude Code internal command sandbox, and auditing additional CLI config files).
- **Agent settings & per-stage effort redesign (brief items 17–21):** Deferred per clarification `scope` (per-stage `{ agent, effort }`, explicit proposal-review agent lists, stage-agent provenance overview in Settings/`doctor`, moving `perWave`/`perSubtask` to per-task config, and split-suggested builder strength per subtask).
- **Linux `pnpm smoke:local` run (brief item 7):** Requires a real Linux machine with live CLI subscriptions; tracked as a manual post-build verification task rather than automated implementation work.
- **Relaxing `.agents/` protection in local builds (brief item 12 alternative):** Explicitly rejected per clarification `agents-folder`; `.agents/**` remains protected and updates to `.agents/skills/smartflows/SKILL.md` remain manual human follow-ups.
- **Automatic extra agent runs for `MODERATE`/`MINOR` findings (brief item 28 alternative):** Explicitly rejected per clarification `minor-findings`; clean-up runs only when explicitly started by a human from `READY_TO_MERGE`.
- **New sandbox backends & named-workflow architecture (task 08):** Out of scope per task brief.
