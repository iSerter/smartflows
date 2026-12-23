# Cross-Review `S01-R01` of Plan Suggestion `S01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `c505c9baa9e6`
- **Sibling Plans Compared:** `S02`

## Executive Summary

Plan S01 is concise, well-grounded in the actual codebase (all 8 concrete file/symbol/behavior claims verified), and cleanly scoped to the task brief and `00-clarifications.md`. Its strongest contributions are the dedicated zero-import `src/schemas/taskSizing.ts` module, snapshotting `sizing` on `03-task-graph.json` (keeping legacy graphs quiet), catching the `computePreviewEffective` default-filling gap in `web/src/model/settingsModel.ts`, and surfacing the notice in both `TaskDagView` branches and `ApproveSheet`. One MAJOR issue must be fixed: placing `sizeJustification` in `required` of `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` contradicts the soft-target guarantee under strict provider-side JSON Schema validation. Three MODERATE gaps should also be addressed: preserving prior justification during amend splits when omitted, gating `TaskDagView.tsx`'s 'Shared contract' Wave 0 label on `isSharedContractWave0`, and explicitly handling `result.taskGraph` vs `result.splitGraph` and `stdout`/`stderr` routing in the CLI.

## Findings

### `S01-R01-F01` [MAJOR] Marking `sizeJustification` as `required` in LLM JSON Schemas contradicts the soft-target guarantee
- **Category:** `schema-validation` · **Anchor:** `S01 → 4. Schemas`
- **Evidence:** S01 proposes adding `sizeJustification` as a `required` string in `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`, claiming 'the lenient Zod side ensures that a missing justification cannot fail a split.' However, `invokeCliAgent` (`src/engine/workflows.ts:3556`) forwards `jsonSchema` directly to CLI providers (`--json-schema` / `--output-schema`). Strict providers enforce `required` before Zod runs and return `error.code === 'tool-validation-failed'`, which `runSplit` (`src/engine/workflows.ts:2822,2861`) turns into an `AmendSplitError` (failing an initial split or forcing an extra retry in amend mode).
- **Suggested Fix:** Omit `sizeJustification` from `required` in `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` (matching existing optional properties like `noChangeReason` and `escalation` in `BUILDER_REPORT_OUTPUT_JSON_SCHEMA` and `reopensFindingId` in `FINDING_JSON_SCHEMA`), and keep it optional with no `minLength` in both JSON schema and Zod so omitting it can never fail a split.

### `S01-R01-F02` [MODERATE] Amend mode drops existing over-target justification when the amend payload omits a new one
- **Category:** `edge-case` · **Anchor:** `S01 → 5. `runSplit` in `src/engine/workflows.ts``
- **Evidence:** S01 stores the trimmed justification from the accepted payload only, discarding prior state. In amend mode, if an already-oversized graph has 1 task modified (`changed`) and the decomposer omits `sizeJustification` because it did not increase the task count, the previously recorded justification in `currentGraph.sizing?.justification` is erased and replaced with 'No justification was given'.
- **Suggested Fix:** In amend mode, when `graph.tasks.length > targetTasks.max`, fall back to `currentGraph.sizing?.justification` if the accepted amend payload's `sizeJustification` is empty or omitted; clear it only when the amended graph drops to `<= targetTasks.max`.

### `S01-R01-F03` [MODERATE] `TaskDagView.tsx` unconditionally labels Wave 0 as 'Shared contract'
- **Category:** `ui-bug` · **Anchor:** `S01 → 7. Web UI`
- **Evidence:** `web/src/features/workbench/TaskDagView.tsx:266` unconditionally renders `{waveNum === 0 ? ' · Shared contract' : ''}`. Because `TaskNodeSchema` allows `wave: 0` with `isSharedContractWave0: false` (e.g., a single-task graph or an older graph), the Execution Task DAG view will mislabel non-contract Wave 0 tasks as 'Shared contract'.
- **Suggested Fix:** Update `TaskDagView.tsx:266` to check `waveNum === 0 && nodes.some((n) => n.isSharedContractWave0) ? ' · Shared contract' : ''`.

### `S01-R01-F04` [MODERATE] Delegated CLI response paths (`result.taskGraph` vs `result.splitGraph`) and stream routing need explicit handling
- **Category:** `cli-contract` · **Anchor:** `S01 → 6. CLI in `src/cli/bin.ts``
- **Evidence:** In `src/server/app.ts:822-835,864`, delegated `split` returns `{ ok: true, result: { taskGraph, renderedFiles, state } }`, whereas delegated `approve --split` returns `{ ok: true, result: { approvedSha256, ..., splitGraph, state } }`. S01 does not note the different property names (`result.taskGraph` vs `result.splitGraph`), and routing direct-mode notices to `stderr` splits human-readable `smartflows split` output across `stdout` and `stderr`.
- **Suggested Fix:** Explicitly extract `delegated.data?.result?.taskGraph` for `split` and `delegated.data?.result?.splitGraph` for `approve --split`, and print to `stdout` in direct CLI mode while using `stderr` only in delegated mode (to preserve JSON on `stdout`).

### `S01-R01-F05` [MINOR] `previewBatchCost` for `action === 'split'` can surface the configured soft target in `ApproveSheet` automatically
- **Category:** `reuse-opportunity` · **Anchor:** `S01 → 7. Web UI`
- **Evidence:** `ApproveSheet.tsx:41-48` already renders `BatchPreviewBox` fed by `previewBatchCost({ action: 'split' })` in `src/engine/configLoader.ts:1012-1015`. S01 proposes showing the configured target in `ApproveSheet.tsx` directly without wiring `previewBatchCost` to include it in `notes[]`.
- **Suggested Fix:** Add the configured soft target range to `previewBatchCost` (`src/engine/configLoader.ts`) for `action === 'split'` so `BatchPreviewBox` (and any CLI preview) displays it automatically, with a fallback in `ApproveSheet.tsx` while loading.

### `S01-R01-F06` [MINOR] Clamping min/max on every keystroke in `PlanningTab.tsx` breaks multi-digit numeric editing
- **Category:** `ui-edge-case` · **Anchor:** `S01 → 7. Web UI`
- **Evidence:** S01 states that in `PlanningTab.tsx`, 'Changing one bound past the other moves both, so the form cannot save an invalid range.' On controlled `<input type="number">` fields, clamping on every `onChange` keystroke destructively mutates `min` when a user clears `max` (`10`) and types `1` on the way to `12` (silently lowering `min` from `3` to `1`), and produces `NaN` when the input is temporarily empty.
- **Suggested Fix:** Guard against empty/`NaN` intermediate values during typing and clamp paired bounds on `onBlur` (or validate before save with inline feedback) rather than mutating the sibling field mid-keystroke.

## Must-Adopt Ideas

- **`S01-R01-A01` (S01) — Snapshot the active target range in `03-task-graph.json` under a `sizing` block:** Snapshotting the active target range inside `03-task-graph.json` keeps post-split feedback accurate if `smartflows.json` changes later, and cleanly separates legacy pre-sizing graphs (no `sizing` block) from new splits.
- **`S01-R01-A02` (S01) — Populate default target range in `computePreviewEffective` for partial `synthesis` overrides:** `computePreviewEffective` copies `raw.planning?.synthesis` verbatim without Zod defaults; filling in the default target range ensures older configs overriding `synthesis` display accurate effective values in `PlanningTab.tsx`.
- **`S01-R01-A03` (S01) — Render the over-target notice in both `TaskDagView` branches (DAG and Wave Board) and in `ApproveSheet`:** `TaskDagView.tsx` switches from the plain DAG to the Wave Board when implementation is enabled, so rendering in both branches prevents the notice from disappearing; placing it in `ApproveSheet.tsx` above 'Run split only' directly supports the human re-split loop.
- **`S01-R01-A04` (S01) — Instruct the decomposer to start at Wave 1 when no shared contracts are needed:** `src/engine/taskGraph.ts:88` treats every `wave === 0` node as a shared contract blocking all later tasks. Starting at Wave 1 when no shared contracts exist preserves `taskGraph.ts` unchanged and avoids accidental serialization, while `state.ts` already handles Wave 1 starts.
- **`S01-R01-A05` (S01) — Sanitize LLM justification text for CLI output and render as plain text in Web UI:** Justification text comes from an untrusted LLM response; stripping ANSI/control characters in CLI output and rendering as plain React text in Web UI prevents terminal injection and XSS.
- **`S01-R01-A06` (S02) — Preserve prior over-target justification in amend mode when the graph remains over target:** An amend split that modifies a task on an already-oversized graph without supplying a new justification should not erase the original rationale and show 'No justification was given'.
- **`S01-R01-A07` (S02) — Gate the 'Shared contract' Wave 0 label in `TaskDagView.tsx` on `isSharedContractWave0`:** Prevents single-task or non-contract Wave 0 graphs from being mislabeled as 'Shared contract' in the Execution Task DAG view.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `buildSplitTaskGraphPrompt` is at `src/engine/rubrics.ts:290` and `hotFilesRule()` is at `src/engine/rubrics.ts:283`. | **verified** | Verified in `src/engine/rubrics.ts`: `function hotFilesRule` is on line 283 and `export function buildSplitTaskGraphPrompt` is on line 290. |
| `SynthesisSlotSchema` is at `src/schemas/config.ts:141` and Zod defaults fill omitted fields in older configs. | **verified** | Verified in `src/schemas/config.ts:141`: `export const SynthesisSlotSchema = z.object({...})`. `RawSmartFlowsConfigSchema` parses `planning.synthesis` with `SynthesisSlotSchema.optional()`, so schema defaults populate omitted fields before `resolveEffectiveConfig` replaces the preset slot. |
| `runSplit` is at `src/engine/workflows.ts:2729` and both initial and amend split modes converge at one `TaskGraphArtifactSchema.parse`. | **verified** | Verified in `src/engine/workflows.ts:2729` (`async runSplit`) and lines 2831-2874 where both branches populate `graph` and converge at `TaskGraphArtifactSchema.parse(...)` on line 2866. |
| `taskGraph.ts:88` treats every `wave: 0` task as a shared contract, and graphs starting at Wave 1 already work in the state evaluator and wave gate. | **verified** | Verified: `src/engine/taskGraph.ts:88` filters `t.isSharedContractWave0 \|\| t.wave === 0`; `recomputeWaves` (lines 288-302) preserves `wave >= 1` for root nodes; `src/engine/implementation/state.ts:324` derives `waveNumbers = [...new Set(nodes.map((n) => n.wave))].sort((a, b) => a - b)`. |
| `GET /api/tasks/:slug` in `src/server/app.ts:564` already returns the parsed `taskGraph`, so no API change is needed. | **verified** | Verified: `src/server/app.ts:564-567` reads `data/03-task-graph.json` with `TaskGraphArtifactSchema` and returns it under `records.taskGraph` (line 600). |
| `computePreviewEffective` in `web/src/model/settingsModel.ts` copies raw slots without Zod defaults. | **verified** | Verified in `web/src/model/settingsModel.ts:294`: `synthesis: raw.planning?.synthesis ?? preset.planning?.synthesis` copies the raw object directly without applying schema defaults. |
| `src/schemas/githubSafety.ts` is a pure, zero-import module shared by Node and browser, and `web/src/guards.test.ts` enforces the browser import boundary. | **verified** | Verified: `src/schemas/githubSafety.ts` has zero imports and is imported by `web/src/model/settingsModel.ts`; `web/src/guards.test.ts` statically forbids `node:*`, `src/engine/state`, `src/engine/workflows`, `dangerouslySetInnerHTML`, and `rehype-raw`. |
| `computeGateConfigHash` covers implementation settings only, so adding a planning config field does not invalidate green checks. | **verified** | Verified in `src/engine/implementation/hashing.ts:14-24`: `computeGateConfigHash(config: ImplementationConfig)` hashes only `checks`, `worktreeSetupCmd`, `setup.*`, and `sandbox.image`. |

## Incompatible Design Forks

### Config and task-graph schema naming and nesting
- **`S01`:** Config field `planning.synthesis.targetTasks: { min, max }`, nested artifact object `sizing?: { targetTasks, justification? }`, and LLM output field `sizeJustification`.
- **`S02`:** Config field `planning.synthesis.targetTaskCount: { min, max }`, flat optional artifact fields `targetTaskCount?` and `oversizeJustification?`, and LLM output field `oversizeJustification`.
- **Recommendation:** Adopt S01's nested `sizing?: { targetTasks, justification? }` on `03-task-graph.json` because it cleanly groups sizing metadata and makes legacy pre-sizing graphs unambiguously distinguishable via `graph.sizing == null`. Either `targetTasks` (S01, more concise) or `targetTaskCount` (S02, more explicit) works for the config key, with `targetTasks` slightly cleaner alongside the nested `sizing.targetTasks` field.

### Web UI feedback behavior for legacy `03-task-graph.json` artifacts
- **`S01`:** `describeTaskSizing(graph)` returns `null` when `graph.sizing` is absent; older `03-task-graph.json` artifacts predating sizing show no notice in the Web UI.
- **`S02`:** `evaluateTaskGraphSizing(graph, fallbackTarget)` falls back to the current config target (or default 3-10) when `graph.targetTaskCount` is absent, displaying an over-target banner with a fallback message on legacy oversized graphs.
- **Recommendation:** Adopt S01 (no notice on legacy graphs without `sizing`). Retroactively showing an over-target warning with 'No justification recorded' on historical tasks (such as `03` and `04`) that were split before this feature existed creates noise for artifacts the brief explicitly marks as non-goals.

### JSON Schema `required` vs optional for decomposer justification field
- **`S01`:** Add `sizeJustification` as a `required` string (empty allowed) in `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`, while keeping it optional in Zod.
- **`S02`:** Add `oversizeJustification` as an optional string (not in `required`, no `minLength`) in both JSON schemas and Zod.
- **Recommendation:** Adopt S02 (omit justification from `required` in the JSON schemas). Provider-side `--json-schema` / `--output-schema` validation runs before Zod; marking it `required` can cause strict providers to fail with `tool-validation-failed` if omitted, violating the soft-target guarantee. Keeping it optional matches existing optional fields in `src/schemas/jsonSchemas.ts` (`noChangeReason`, `escalation`, `reopensFindingId`).

### Location of shared zero-import sizing helper module
- **`S01`:** Create a new zero-import pure module `src/schemas/taskSizing.ts` (following `src/schemas/githubSafety.ts`) for types, defaults, evaluation, and CLI formatting.
- **`S02`:** Add `TargetTaskCountWire`, `DEFAULT_TARGET_TASK_COUNT`, and `evaluateTaskGraphSizing` to the existing `src/schemas/wireTypes.ts`.
- **Recommendation:** Adopt S01 (`src/schemas/taskSizing.ts`). `src/schemas/wireTypes.ts` is already 262 lines of transport DTOs; a dedicated zero-import helper in `src/schemas/` follows the established `src/schemas/githubSafety.ts` pattern while respecting `web/src/guards.test.ts`.

### Milestone-splitting advice threshold
- **`S01`:** Trigger milestone-splitting advice when `taskCount > 2 * target.max` (i.e. > 20 for default max 10, matching both `03` at 21 tasks and `04` at 37 tasks).
- **`S02`:** Trigger milestone-splitting advice when `taskCount > Math.max(target.max + 2, Math.ceil(target.max * 1.5))` (i.e. > 15 for default max 10).
- **Recommendation:** Adopt S01 (`taskCount > 2 * target.max`). The brief asks for milestone advice only when a plan needs 'far more' tasks than the target; 16 tasks for a max of 10 is only moderately over, whereas > 2x clearly warrants splitting into milestones and aligns with the `03` (21) and `04` (37) baselines.

### CLI output stream for over-target sizing notice
- **`S01`:** Print the CLI over-target notice to `stderr` in all four paths (direct and delegated `split` and `approve --split`).
- **`S02`:** Print to `stdout` in direct CLI mode and `stderr` in delegated server mode (where `stdout` emits machine-readable JSON).
- **Recommendation:** Adopt S02 (`stdout` in direct mode, `stderr` in delegated mode). Direct CLI commands already write human-readable summaries to `stdout`, so keeping advisory text on `stdout` avoids splitting normal output across streams while still protecting JSON `stdout` in delegated mode.
