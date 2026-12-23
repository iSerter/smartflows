# Plan Suggestion S02: Right-Sized Task Decomposition

## 1. Problem & Constraints

### Problem
`smartflows split` currently emits roughly one task per source module (e.g., 21 tasks / 7 waves for `03-dev-server-github-automation` and 37 tasks / 9 waves for `04-sandboxed-worktree-implementations-factory`, despite both Master Plans being ~6.7k–6.9k words). The rendered `tasks/NN-*.md` files exceed the length of the Master Plan itself, and Phase 3 implementation multiplies per-task overhead across builder runs, checks, code reviews, and serialized landing.

Root causes verified in the codebase:
1. `buildSplitTaskGraphPrompt` in `src/engine/rubrics.ts` specifies no task-sizing guidance, no merge heuristics, and no target task count.
2. It instructs the decomposer to avoid overlapping `ownedPaths` within a wave and to put shared contracts in Wave 0, which nudges models toward one-file-per-task splits and mandatory Wave 0 tasks.
3. `TaskGraphArtifactSchema` (`src/schemas/artifacts.ts`) and `TASK_GRAPH_OUTPUT_JSON_SCHEMA` (`src/schemas/jsonSchemas.ts`) only enforce `min(1)` / `minItems: 1` and have no field to record an over-target justification or the target that was in effect.
4. Neither the CLI (`src/cli/bin.ts`) nor the Web UI (`web/src/features/workbench/TaskDagView.tsx`, `web/src/features/settings/PlanningTab.tsx`, `web/src/features/workbench/sheets/ApproveSheet.tsx`) exposes a configurable target range or post-split sizing feedback.

### Constraints
- **Soft target only (no hard cap):** Never reject, truncate, or automatically merge tasks based on task count, and never add automatic re-split retry loops.
- **Preserve DAG invariants:** Keep all existing guarantees in `src/engine/taskGraph.ts` (`validateAndNormalizeTaskGraph`): acyclic graph enforcement, Wave 0 contract ordering, and deterministic auto-serialization of overlapping `ownedPaths`.
- **Preserve human approval gate:** Keep the existing `canSplit` / `APPROVED` (non-`APPROVED_AUTO`) check in `SmartFlowsEngine.runSplit` (`src/engine/workflows.ts`).
- **Backwards compatibility:** Existing `smartflows.json` files (with or without `planning.synthesis`) and existing `data/03-task-graph.json` artifacts (without target/justification fields) must continue to load and validate unchanged.
- **Amend-split scope (per `00-clarifications.md`):** Apply sizing rules in `buildAmendSplitPrompt` to **new and changed tasks only** (do not ask the decomposer to consolidate existing unlanded tasks), and show over-target feedback for the **whole resulting graph**.
- **Proportionate scope:** Extend existing prompts, schemas, CLI commands, and Web UI components rather than introducing new commands, subsystems, or extra agent calls.

---

## 2. Existing Repo Primitives to Reuse

- **Prompt builders (`src/engine/rubrics.ts`):** `buildSplitTaskGraphPrompt`, `buildAmendSplitPrompt`, and `hotFilesRule` — extend in place with a shared sizing-rules helper for initial splits and a scoped variant for amend splits.
- **Config & preset resolution (`src/schemas/config.ts`, `src/schemas/presets.ts`, `schemas/smartflows.schema.json`):** `SynthesisSlotSchema`, `BUILTIN_PRESETS`, and `resolveEffectiveConfig` (following the §4.1 slot-override rule where omitted fields inside an overridden slot take schema defaults).
- **Task graph & amend schemas (`src/schemas/artifacts.ts`, `src/schemas/implementation.ts`, `src/schemas/jsonSchemas.ts`):** `TaskGraphArtifactSchema`, `AmendSplitPayloadSchema`, `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`.
- **Zero-import browser/Node shared module (`src/schemas/wireTypes.ts`):** Already hosts shared wire types and pure runtime helpers (e.g. `alertSeverityRank`) imported by both `src/` and `web/src/` while passing `web/src/guards.test.ts`.
- **DAG validation & rendering (`src/engine/taskGraph.ts`, `src/engine/implementation/amendSplit.ts`, `src/engine/renderers.ts`):** `validateAndNormalizeTaskGraph`, `applyAmendSplit`, and `renderSplitTaskFiles` (which already checks `task.isSharedContractWave0` when formatting the Wave line).
- **Split orchestration (`src/engine/workflows.ts`):** `SmartFlowsEngine.runSplit` and `SmartFlowsEngine.runApprove` (`--split`).
- **Batch preview (`src/engine/configLoader.ts`, `web/src/features/workbench/sheets/BatchPreviewBox.tsx`, `web/src/features/workbench/sheets/ApproveSheet.tsx`):** `previewBatch` for `action === 'split'` already feeds `notes[]` directly into `ApproveSheet`.
- **Settings & DAG UI (`web/src/model/settingsModel.ts`, `web/src/features/settings/PlanningTab.tsx`, `web/src/features/workbench/ReaderCanvas.tsx`, `web/src/features/workbench/TaskDagView.tsx`):** Existing `updateSlot('synthesis', ...)` pattern, `StatusPill`, and `border-attention-border/40 bg-attention-bg/45` notice banner styling.

---

## 3. Proposed Architecture & Data Flow

### 3.1 Configuration Schema & Presets

Add an optional soft target range `targetTaskCount` directly inside `planning.synthesis` next to `decomposerAgent`.

- **Shape (`src/schemas/wireTypes.ts` + `src/schemas/config.ts`):**
  ```ts
  // src/schemas/wireTypes.ts (zero-import, shared with web/)
  export interface TargetTaskCountWire {
    min: number
    max: number
  }

  export const DEFAULT_TARGET_TASK_COUNT: Readonly<TargetTaskCountWire> = {
    min: 3,
    max: 10
  }
  ```
  ```ts
  // src/schemas/config.ts
  export const TargetTaskCountSchema = z
    .object({
      min: z.number().int().min(1),
      max: z.number().int().min(1)
    })
    .refine((v) => v.min <= v.max, {
      message: 'targetTaskCount.min must be less than or equal to targetTaskCount.max',
      path: ['max']
    })
  export type TargetTaskCount = z.infer<typeof TargetTaskCountSchema>
  ```
- **Placement in `SynthesisSlotSchema` (`src/schemas/config.ts`):**
  - Add `targetTaskCount: TargetTaskCountSchema.optional()` on `SynthesisSlotSchema` (used by `RawSmartFlowsConfigSchema`), and ensure `EffectiveSmartFlowsConfigSchema` resolves `planning.synthesis.targetTaskCount` to a required `TargetTaskCountSchema` (or `.default(DEFAULT_TARGET_TASK_COUNT)`).
  - Using `.default({ min: 3, max: 10 })` on `SynthesisSlotSchema` guarantees that an older `smartflows.json` overriding `planning.synthesis` with `{ agent, decomposerAgent }` still parses cleanly and receives `{ min: 3, max: 10 }` without requiring manual migration.
- **Presets (`src/schemas/presets.ts`):**
  - Include `targetTaskCount: { ...DEFAULT_TARGET_TASK_COUNT }` in all four `BUILTIN_PRESETS` (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`).
  - In `resolveEffectiveConfig`, resolve `synthesis.targetTaskCount = synthesisBase.targetTaskCount ?? preset.planning.synthesis.targetTaskCount`.
- **JSON Schema (`schemas/smartflows.schema.json`):**
  - Add `targetTaskCount` under `properties.planning.properties.synthesis.properties` as an optional object (`required: ["min", "max"]`, `min: integer >= 1`, `max: integer >= 1`, `additionalProperties: false`, `default: { "min": 3, "max": 10 }`). Keep `synthesis.required` as `["agent", "decomposerAgent"]`.

### 3.2 Task Graph Artifact & LLM Output Schemas

- **Persisted artifact (`src/schemas/artifacts.ts`):**
  Extend `TaskGraphArtifactSchema` with two optional fields so older `03-task-graph.json` files remain valid:
  ```ts
  targetTaskCount: TargetTaskCountSchema.optional(),
  oversizeJustification: z.string().min(1).optional(),
  ```
  Snapshotting `targetTaskCount` onto `03-task-graph.json` preserves the target that was active when the split ran even if `smartflows.json` is edited later.
- **Initial split LLM output (`src/schemas/jsonSchemas.ts` + `src/engine/workflows.ts`):**
  - In `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, add optional property `oversizeJustification: { type: 'string' }` (NOT in `required`, no `minLength` in the raw LLM schema so models that emit `""` when within target are not rejected).
  - Parse the raw output with a local Zod schema `{ tasks: z.array(TaskNodeSchema).min(1), oversizeJustification: z.string().optional() }`, then normalize in `runSplit`:
    ```ts
    const trimmedJustification = payload.oversizeJustification?.trim() || undefined
    const oversizeJustification =
      graph.tasks.length > targetTaskCount.max ? trimmedJustification : undefined
    ```
- **Amend split LLM output (`src/schemas/implementation.ts` + `src/schemas/jsonSchemas.ts`):**
  - Add `oversizeJustification: z.string().optional()` to `AmendSplitPayloadSchema` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` (not in `required`).
  - In `runSplit` amend mode, after `applyAmendSplit`:
    - If `graph.tasks.length > targetTaskCount.max`, set `oversizeJustification = payload.oversizeJustification?.trim() || currentGraph.oversizeJustification || undefined` (preserving an existing justification if the amend did not replace it).
    - If `graph.tasks.length <= targetTaskCount.max`, omit `oversizeJustification` (`undefined`).

### 3.3 Shared Sizing Evaluation Helper (`src/schemas/wireTypes.ts`)

Provide a single zero-import helper consumed by CLI, engine, and Web UI:

```ts
export interface TaskGraphSizingFeedback {
  taskCount: number
  target: TargetTaskCountWire
  exceedsTarget: boolean
  suggestMilestones: boolean
  justification?: string
}

export function evaluateTaskGraphSizing(
  graph: {
    tasks: readonly unknown[]
    targetTaskCount?: TargetTaskCountWire
    oversizeJustification?: string
  },
  fallbackTarget: TargetTaskCountWire = DEFAULT_TARGET_TASK_COUNT
): TaskGraphSizingFeedback {
  const target = graph.targetTaskCount ?? fallbackTarget
  const taskCount = graph.tasks.length
  const exceedsTarget = taskCount > target.max
  // Advice-only threshold: far above soft target (e.g. >15 for default max=10)
  const milestoneThreshold = Math.max(target.max + 2, Math.ceil(target.max * 1.5))
  const suggestMilestones = exceedsTarget && taskCount > milestoneThreshold
  const justification = graph.oversizeJustification?.trim() || undefined
  return {
    taskCount,
    target,
    exceedsTarget,
    suggestMilestones,
    ...(justification ? { justification } : {})
  }
}
```

### 3.4 Decomposition Prompts (`src/engine/rubrics.ts`)

1. **`buildSplitTaskGraphPrompt(params)`:**
   Extend `params` with `targetTaskCount?: TargetTaskCount` (defaulting to `DEFAULT_TARGET_TASK_COUNT`). Add a structured `Task sizing rules` block covering every requirement in §3.1 of the brief:
   - **Unit of work:** Define each task as a coherent, independently verifiable vertical or subsystem slice that fills one focused agent session, including its own unit/integration tests.
   - **Soft target:** Aim for `${target.min}–${target.max}` tasks. Small plans may use fewer tasks, including a single task (`1`). This is a soft target, not a hard cap.
   - **Justified splits only:** Split work into separate tasks ONLY for a concrete reason: genuine parallel execution value, a risky or security-sensitive boundary that merits isolated review, or a shared contract that multiple later tasks depend on.
   - **Merge bias:** Merge tiny tasks (e.g. a single small module plus its test) and merge sequential tasks where one task's output has only a single downstream consumer.
   - **Multi-file ownership:** A single task may own several related files or a directory; avoiding `ownedPaths` overlap is NOT a reason to split one-file-per-task (and any unavoidable overlap across parallel tasks is handled by the engine).
   - **Wave 0 discipline:** Use Wave `0` (`wave: 0, isSharedContractWave0: true`) ONLY for contracts genuinely shared by multiple later tasks. When no shared contract is needed, omit Wave `0` and start tasks at Wave `1` (`isSharedContractWave0: false`). (Starting at Wave `1` when there is no shared contract avoids triggering `validateAndNormalizeTaskGraph`'s `t.wave === 0` rule, preserving `taskGraph.ts` unchanged.)
   - **Concise specs:** Reference the relevant `02-master-plan.md` section headings instead of copying plan prose verbatim, while keeping all task-specific contracts, edge cases, file paths, and verification details a builder needs.
   - **No scope thinning:** Never drop, defer, or water down Master Plan scope to stay inside the target range.
   - **Over-target justification:** If covering the full Master Plan genuinely requires more than `${target.max}` tasks, emit all necessary tasks and set `oversizeJustification` to a concise explanation (1–3 sentences) of why the plan cannot be merged further without hurting quality or parallelism. Omit `oversizeJustification` when within target.

2. **`buildAmendSplitPrompt(params)`:**
   Extend `params` with `targetTaskCount?: TargetTaskCount` (defaulting to `DEFAULT_TARGET_TASK_COUNT`). Per `00-clarifications.md`:
   - Keep the existing rules freezing landed tasks and preferring `unchangedIds` for untouched unlanded tasks.
   - Add a scoped sizing block: apply the sizing principles (coherent session-sized slices with tests, merge tiny/single-consumer new work, multi-file ownership allowed, concise specs referencing Master Plan sections, no scope thinning) to **new (`added`) and modified (`changed`) tasks only** — do NOT consolidate or merge existing unlanded tasks just to reduce task count.
   - Note the soft target (`${target.min}–${target.max}` tasks for the whole graph): if the resulting whole graph (landed + kept + changed + added) exceeds `${target.max}` tasks, set `oversizeJustification` to a short explanation for the whole graph.

### 3.5 Engine, CLI, and Web UI Data Flow

```
smartflows.json (planning.synthesis.targetTaskCount, default 3..10)
  │
  ├─► configLoader.ts previewBatch('split')
  │     └─► notes: ["Soft target: 3–10 tasks (exceeding still succeeds with justification)."]
  │           └─► ApproveSheet.tsx (BatchPreviewBox)
  │
  ├─► workflows.ts SmartFlowsEngine.runSplit()
  │     ├─► buildSplitTaskGraphPrompt / buildAmendSplitPrompt (with targetTaskCount)
  │     ├─► validateAndNormalizeTaskGraph / applyAmendSplit (unchanged DAG guarantees)
  │     └─► data/03-task-graph.json (+ targetTaskCount, + oversizeJustification?)
  │           │
  │           ├─► CLI: `smartflows split` & `smartflows approve --split`
  │           │     └─► evaluateTaskGraphSizing() → prints count, target, justification,
  │           │         and milestone-splitting advice when far over target
  │           │
  │           └─► Server `/api/tasks/:slug` → FullTaskDetail.records.taskGraph
  │                 └─► ReaderCanvas.tsx → TaskDagView.tsx
  │                       └─► evaluateTaskGraphSizing() → OversizeNoticeBanner
  │                           (in both pre-implementation DAG view & Wave Board view)
  │
  └─► Settings Web UI: PlanningTab.tsx + settingsModel.ts
        └─► Min / Max target task count inputs under "Synthesis & Decomposition"
```

Concrete touchpoints:
- **`src/engine/workflows.ts` (`runSplit`):** Pass `targetTaskCount: config.planning.synthesis.targetTaskCount` to both prompt builders; parse and normalize `oversizeJustification`; persist `targetTaskCount` and `oversizeJustification` in `03-task-graph.json`.
- **`src/engine/configLoader.ts` (`previewBatch`):** For `action === 'split'`, push a note with the configured `targetTaskCount` (`min`–`max`).
- **`src/cli/bin.ts`:** Add a small helper `printSplitSizingFeedback(taskGraph, fallbackTarget, slug, stream)` used by:
  - `smartflows split <slug>` (direct mode on `stdout`; delegated server mode on `stderr` so JSON `stdout` stays valid).
  - `smartflows approve <slug> --split` (direct mode on `stdout`; delegated mode on `stderr`).
  When `exceedsTarget` is true, print task count, soft target range, justification (or `(no justification provided by decomposer)`), and—when `suggestMilestones` is true—advice suggesting splitting the Master Plan into milestones or re-running `smartflows split <slug>`.
- **`web/src/model/settingsModel.ts` & `web/src/features/settings/PlanningTab.tsx`:**
  - Add `targetTaskCount?: { min: number; max: number }` to `RawConfigObject['planning']['synthesis']`.
  - Under **Synthesis & Decomposition** in `PlanningTab.tsx`, add Min and Max number inputs for the soft target task count (with `min >= 1` and `max >= min` enforcement and helper caption noting it is a soft target).
- **`web/src/features/workbench/sheets/ApproveSheet.tsx`:**
  - Already renders `BatchPreviewBox` with `preview.notes` from `previewBatch('split')`; also display a compact fallback line showing the configured `config?.planning?.synthesis?.targetTaskCount` if `preview` has not loaded yet.
- **`web/src/features/workbench/ReaderCanvas.tsx` & `web/src/features/workbench/TaskDagView.tsx`:**
  - Pass `targetTaskCount={detail.config?.planning?.synthesis?.targetTaskCount}` into `TaskDagView`.
  - Render an `OversizeNoticeBanner` component in **both** the Wave Board branch (`board && board.totalCount > 0`) and the Execution Task DAG branch whenever `evaluateTaskGraphSizing(taskGraph, targetTaskCount).exceedsTarget` is true.
  - Display task count vs target, the decomposer's justification (with a clear fallback if absent), and the milestone-splitting advice when `suggestMilestones` is true.
  - Fix the Wave 0 heading label in `TaskDagView.tsx` (`waveNum === 0 && nodes.some((n) => n.isSharedContractWave0) ? ' · Shared contract' : ''`) so a single-task or non-contract Wave 0 graph is not mislabeled as a shared contract.

---

## 4. Edge Cases & Failure Modes

1. **Older `smartflows.json` without `targetTaskCount`:**
   - Configs without `planning.synthesis` inherit `{ min: 3, max: 10 }` from the preset.
   - Configs with `planning.synthesis: { agent, decomposerAgent }` (omitting `targetTaskCount`) receive `{ min: 3, max: 10 }` via schema default in `SynthesisSlotSchema`.
2. **Older `data/03-task-graph.json` without `targetTaskCount` or `oversizeJustification`:**
   - Both fields are `.optional()` in `TaskGraphArtifactSchema`, so existing artifacts (`03`, `04`, and all existing test fixtures) parse unchanged.
   - When viewed in `TaskDagView`, `evaluateTaskGraphSizing` falls back to `config.planning.synthesis.targetTaskCount` (or `{ min: 3, max: 10 }`); if the legacy graph exceeds the target, the banner renders gracefully with a neutral fallback (`No justification recorded for this split.`).
3. **Decomposer omits or blanks `oversizeJustification` on an over-target split:**
   - The split MUST still succeed (soft target). `oversizeJustification` is normalized to `undefined`, and CLI/Web UI display a non-fatal fallback note rather than failing validation.
4. **Decomposer emits `oversizeJustification: ""` or whitespace on a within-target split:**
   - Because `TASK_GRAPH_OUTPUT_JSON_SCHEMA` / `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` do not enforce `minLength: 1` on the raw output, validation succeeds and `runSplit` strips empty/within-target justifications before persisting `03-task-graph.json`.
5. **Single-task split (`tasks.length === 1`) and below-`min` splits:**
   - Explicitly permitted by the prompt and `TaskGraphArtifactSchema` (`min(1)`). `exceedsTarget` is `false`; no warning is shown.
   - Works with both `wave: 0, isSharedContractWave0: false` and `wave: 1, isSharedContractWave0: false` without breaking `validateAndNormalizeTaskGraph` or mislabeling Wave 0 in `TaskDagView`.
6. **No Wave 0 contracts in a multi-task split:**
   - Because `buildSplitTaskGraphPrompt` instructs the decomposer to start at Wave `1` (`isSharedContractWave0: false`) when no shared contract is needed, `validateAndNormalizeTaskGraph`'s `t.isSharedContractWave0 || t.wave === 0` check does not accidentally serialize independent tasks behind an arbitrary Wave 0 task.
7. **Invalid `targetTaskCount` config (`min > max`, `min < 1`, non-integer):**
   - Rejected at config load/save time by `TargetTaskCountSchema` with a clear path error (`planning.synthesis.targetTaskCount.max`).
   - In `PlanningTab.tsx`, raising `min` above `max` (or lowering `max` below `min`) clamps the paired bound so the UI cannot accidentally produce an invalid config while typing.
8. **Amend split on an already-oversized graph:**
   - New/changed tasks follow sizing rules; existing unlanded tasks are not consolidated.
   - If the resulting whole graph still exceeds `targetTaskCount.max` and the amend output omits `oversizeJustification`, the prior `currentGraph.oversizeJustification` is preserved; if the amended graph shrinks to `<= targetTaskCount.max`, `oversizeJustification` is cleared.
   - Feedback is evaluated on the whole resulting graph.
9. **Delegated CLI mode (`smartflows serve` running):**
   - `smartflows split` and `smartflows approve --split` print JSON to `stdout` when delegated; printing the human-readable over-target advisory to `stderr` preserves machine-readable `stdout` while still surfacing the warning in interactive terminals.

---

## 5. Security & Policy Guardrails

- **Untrusted LLM text rendering (XSS & terminal injection):** `oversizeJustification` originates from an LLM response and must be treated as untrusted text:
  - In `TaskDagView.tsx`, render as plain React text nodes (zero `dangerouslySetInnerHTML` or `rehype-raw`, verified by `web/src/guards.test.ts`).
  - In `src/cli/bin.ts`, strip ANSI escape sequences and non-printable control characters (replacing newlines/tabs with spaces) before printing `oversizeJustification` to the terminal.
- **Closed JSON Schemas:** Maintain `additionalProperties: false` on `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`, and `schemas/smartflows.schema.json` so strict provider modes (Claude Code, Codex, Antigravity, OpenCode) continue to validate cleanly.
- **Browser/Node boundary:** Keep `TargetTaskCountWire`, `DEFAULT_TARGET_TASK_COUNT`, and `evaluateTaskGraphSizing` inside zero-import `src/schemas/wireTypes.ts` so `web/src/` never imports `node:*`, `zod`, or `src/engine/workflows.ts` (enforced by `web/src/guards.test.ts`).
- **Human approval & spend guardrails:** Do not weaken `runSplit`'s human-approval check (`APPROVED` vs `APPROVED_AUTO`), and do not introduce automatic re-split loops that could multiply subscription CLI invocations without human confirmation.

---

## 6. Verification Strategy

All checks are zero-token (`pnpm typecheck && pnpm test && pnpm build`) using the existing Vitest suite and fake provider harnesses:

1. **Prompt tests (`src/engine/implementation/prompts.test.ts`):**
   - Verify `buildSplitTaskGraphPrompt` includes all sizing rules (focused session with tests, concrete split reasons, merge tiny/single-consumer tasks, multi-file ownership, optional Wave 0 starting at Wave 1, Master Plan section references, no scope thinning, `oversizeJustification`), default `3–10` target, and custom overridden target (e.g. `2–6`).
   - Verify `buildAmendSplitPrompt` scopes sizing rules to new and changed tasks only, instructs not to consolidate existing unlanded tasks, and includes the configured target + `oversizeJustification` guidance for the whole graph.
2. **Config & preset tests (`src/schemas/implementationConfig.test.ts`, `src/engine/configLoader.implementation.test.ts`):**
   - Update existing `synthesis(...)` expectation helper in `implementationConfig.test.ts` to include `targetTaskCount: { min: 3, max: 10 }`.
   - Test default target across all 4 presets, overridden `targetTaskCount`, older configs omitting `targetTaskCount` (both with and without `planning.synthesis`), and rejection of invalid ranges (`min: 0`, `min > max`).
   - Validate `schemas/smartflows.schema.json` stays aligned with `TargetTaskCountSchema`.
3. **Artifact & sizing helper tests (new/extended tests in `src/schemas/wireTypes.test.ts` and `src/engine/taskGraph.frozen.test.ts`):**
   - Parse legacy `03-task-graph.json` without `targetTaskCount` or `oversizeJustification`.
   - Parse single-task graph (`tasks.length === 1`, with and without Wave 0) and confirm `validateAndNormalizeTaskGraph` succeeds and `evaluateTaskGraphSizing` reports `exceedsTarget: false`.
   - Test `evaluateTaskGraphSizing`: within target, just over target (`exceedsTarget: true, suggestMilestones: false`), far over target (`exceedsTarget: true, suggestMilestones: true`), missing justification fallback, and custom `targetTaskCount` snapshot vs fallback target.
4. **Workflow & amend integration tests (`src/engine/engine.test.ts`, `src/engine/implementation/service.replan.test.ts`, `src/engine/implementation/amendSplit.test.ts`):**
   - Over-target initial split succeeds, persists `targetTaskCount` and `oversizeJustification` in `data/03-task-graph.json`, and returns them from `runSplit`.
   - Over-target split where the fake decomposer omits `oversizeJustification` still succeeds.
   - Within-target split strips empty `oversizeJustification`.
   - Amend split preserves/updates `oversizeJustification` when the whole resulting graph exceeds target and clears it when within target.
5. **Web & CLI verification:**
   - Unit-test `settingsModel` / `PlanningTab` slot updates and `web/src/guards.test.ts` boundary checks.
   - Unit-test CLI feedback formatting (over-target with justification, missing justification, milestone advice, ANSI stripping).
   - Run `pnpm typecheck && pnpm test && pnpm build` to confirm Node + Web typechecks, all tests, and both bundles pass cleanly.
6. **Live qualitative check (out of CI, per brief §6):**
   - Judge decomposition quality organically on upcoming tasks by inspecting task count, wave chain length, presence of undersized single-file tasks, and full Master Plan coverage.

---

## 7. Explicit Non-Goals

- Re-splitting, re-rendering, or modifying existing task artifacts in `tasks/03-dev-server-github-automation/` or `tasks/04-sandboxed-worktree-implementations-factory/`.
- Modifying the clarify, plan suggestion, cross-review, synthesis, or master review prompts in `src/engine/rubrics.ts`.
- Making built-in prompts user-editable or adding a prompt-templating subsystem.
- Adding a hard cap, automatic task merging, or automatic re-split retry loops.
- Consolidating or rewriting existing unlanded tasks during an amend split.
- Implementing or modifying any part of the Phase 3 execution engine beyond the amend-split prompt/schema/feedback touchpoints.
