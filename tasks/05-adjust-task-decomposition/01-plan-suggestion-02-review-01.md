# Cross-Review `S02-R01` of Plan Suggestion `S02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `cba429515620`
- **Sibling Plans Compared:** `S01`

## Executive Summary

S02 is a thorough, implementable plan. It covers every brief deliverable, correctly includes amend splits, and keeps the DAG normalizer and approval gate intact. Most cited files and symbols check out. No blockers. The main problem is that `oversizeJustification` is an optional property outside `required`: the Codex adapter passes the schema through without filling `required`, so strict structured output would probably reject it, and the split schemas are fully-required today. Other gaps: `computePreviewEffective` does not apply Zod defaults, so the new settings inputs can be blank for older `synthesis` overrides; the amend path can keep an outdated justification; and graphs created before this feature get flagged against the current config. S01 handles these four points better. S02 is stronger on the preview note and the Wave 0 label fix. Recommended synthesis: S01's required-but-may-be-empty output field, nested `sizing` record and no notice for older graphs, plus S02's preview note and label fix.

## Findings

### `S02-R01-F01` [MAJOR] Optional `oversizeJustification` in the LLM output schema is likely to break Codex splits
- **Category:** `provider-compatibility` · **Anchor:** `S02 → 3.2 Task Graph Artifact & LLM Output Schemas`
- **Evidence:** S02 §3.2 adds `oversizeJustification` to `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` but keeps it out of `required`, and §5 claims strict provider modes will 'continue to validate cleanly'. In the installed `@iserter/cli-agents` (`dist/index.js:2474-2497`), `prepareCodexJsonSchema` only adds a missing `additionalProperties: false`, then passes the schema to `--output-schema`. It does not add properties to `required`. OpenAI strict structured output requires every property to be listed in `required`. Today both split schemas and `TASK_NODE_JSON_SCHEMA` list every property (`src/schemas/jsonSchemas.ts:235-285, 363-374`), so this change would remove that compatibility for a Codex decomposer. The API rule is from general knowledge; it was not exercised in this review. Other schemas in the repo, such as the builder report, already have optional properties, so they do not show that the pattern is safe.
- **Suggested Fix:** List `oversizeJustification` in `required` as a plain string with no `minLength`, and tell the agent to return an empty string when within target. Keep the Zod field optional, so an answer that reaches Zod without it still parses. Add a test asserting that every property in both split schemas is in `required`.

### `S02-R01-F02` [MODERATE] Settings preview does not default `targetTaskCount` for older `synthesis` overrides
- **Category:** `ui-config-correctness` · **Anchor:** `S02 → 3.5 Engine, CLI, and Web UI Data Flow`
- **Evidence:** `computePreviewEffective` uses `raw.planning?.synthesis ?? preset.planning?.synthesis` without Zod defaults (`web/src/model/settingsModel.ts:300`), and `PlanningTab` renders from that effective view. For an existing `synthesis: { agent, decomposerAgent }` override, `effPlan.synthesis.targetTaskCount` is undefined even though the server resolves 3–10. The new inputs would show blank values, and editing one bound could save an incomplete object that `TargetTaskCountSchema` rejects. S02 §3.5 only adds the type to `RawConfigObject`; it does not mention this function.
- **Suggested Fix:** In `computePreviewEffective`, fill `targetTaskCount` with `DEFAULT_TARGET_TASK_COUNT` when a raw `synthesis` slot lacks it. Always write both bounds from `PlanningTab`. Add a `settingsModel.test.ts` case comparing the preview with `resolveEffectiveConfig` for such an override.

### `S02-R01-F03` [MODERATE] Amend split can show an outdated justification as if it explained the new graph
- **Category:** `feedback-accuracy` · **Anchor:** `S02 → 3.2 Task Graph Artifact & LLM Output Schemas`
- **Evidence:** S02 §3.2 and edge case 8 fall back to `currentGraph.oversizeJustification` when an over-target amend omits one. The old text explained a different task set, possibly under a different target, but it would be saved beside the new `targetTaskCount` and shown without any qualification. This also hides the fact that the decomposer did not supply the justification the brief requires.
- **Suggested Fix:** Save only the justification from the accepted amend payload. When it is missing, show the existing 'no justification' fallback. If continuity matters, include the prior justification in the amend prompt and ask for an updated one.

### `S02-R01-F04` [MODERATE] Graphs created before this feature are flagged against the current config
- **Category:** `feedback-accuracy` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** S02 edge case 2 and the `fallbackTarget` in §3.3 evaluate a graph without a saved target against the current config or 3–10. The finished `03` (21 tasks) and `04` (37 tasks) graphs would therefore show an over-target banner, 'No justification recorded', and milestone advice, although no target existed when they were split. Changing the config would also change the notice on those older graphs. Brief §3.3 asks for feedback after a split, and re-splitting those tasks is a non-goal.
- **Suggested Fix:** Return no notice when the artifact has no saved target. This also removes the `fallbackTarget` parameter and the extra `targetTaskCount` prop through `ReaderCanvas` and `TaskDagView`.

### `S02-R01-F05` [MINOR] Config schema section gives two conflicting designs
- **Category:** `ambiguity` · **Anchor:** `S02 → 3.1 Configuration Schema & Presets`
- **Evidence:** S02 §3.1 first says to use `TargetTaskCountSchema.optional()` on `SynthesisSlotSchema` with a separately resolved required effective field, then says to use `.default({ min: 3, max: 10 })`. The raw and effective planning schemas share the same `SynthesisSlotSchema` (`src/schemas/config.ts:148-162`), so the first option would need a second slot schema. With `.default()`, the `??` merge added to `resolveEffectiveConfig` is redundant.
- **Suggested Fix:** Specify only `.default(DEFAULT_TARGET_TASK_COUNT)` on the shared `SynthesisSlotSchema`, and drop the `.optional()` variant and the extra merge line.

### `S02-R01-F06` [MINOR] Amend retry flow does not say how the accepted payload's justification leaves the closure
- **Category:** `implementation-detail` · **Anchor:** `S02 → 3.5 Engine, CLI, and Web UI Data Flow`
- **Evidence:** In `runSplit`, the `amend` closure returns only `applyAmendSplit(...).graph` and may run a second time after `AmendSplitError` (`src/engine/workflows.ts:2836-2854`). S02 §3.2 reads `payload.oversizeJustification` 'after `applyAmendSplit`' but does not describe returning it. A variable assigned before validation could keep text from the rejected first answer.
- **Suggested Fix:** Have `amend` return `{ graph, oversizeJustification }` after `applyAmendSplit` succeeds, and test that a rejected first answer's justification is not saved.

### `S02-R01-F07` [MINOR] User documentation is not updated
- **Category:** `documentation` · **Anchor:** `S02 → 3.5 Engine, CLI, and Web UI Data Flow`
- **Evidence:** S02 lists no documentation work. `README.md:50` and `docs/dev-guide/quickstart.md:146-153, 268` describe `split` and present Wave 0 contracts as a standard part of the result, which the new prompt makes optional. The new config field would also be undocumented.
- **Suggested Fix:** Update the `split` entries in `README.md` and `docs/dev-guide/quickstart.md` with the soft target, its config field and optional Wave 0. Add a short amend note to `docs/dev-guide/implementation-factory.md`.

### `S02-R01-F08` [MINOR] No rendering test for the notice in both DAG view branches
- **Category:** `test-coverage` · **Anchor:** `S02 → 6. Verification Strategy`
- **Evidence:** `TaskDagView` returns early for the Wave Board when `board.totalCount > 0` (`web/src/features/workbench/TaskDagView.tsx:186-237`), so the banner must be added in two places. S02 §6 item 5 covers settings updates, boundary guards and CLI formatting, but no test checks that the banner renders in either branch.
- **Suggested Fix:** Add a static render test that checks the notice in the plain DAG and the Wave Board, and its absence for within-target graphs.

## Must-Adopt Ideas

- **`S02-R01-A01` (S02) — Start at Wave 1 when no shared contract is needed:** The normalizer treats every `wave: 0` task as a contract that all later tasks depend on. Telling the decomposer to start at Wave 1 makes Wave 0 optional without changing `taskGraph.ts` or losing parallelism. S01 reaches the same conclusion.
- **`S02-R01-A02` (S02) — Save the target used for the split with the task graph:** Feedback stays accurate after the config changes, and the CLI and Web UI can work from the artifact alone. Both suggestions do this.
- **`S02-R01-A03` (S02) — Show the soft target through the existing split preview notes:** One `notes.push` in the split branch of `previewBatch` shows the target in `ApproveSheet` before a run, using UI that already exists.
- **`S02-R01-A04` (S02) — Label Wave 0 as a shared contract only when a task is flagged as one:** Single-task splits become normal with this change, and the current label would misdescribe a single ordinary task placed in Wave 0. It is a one-line fix.
- **`S02-R01-A05` (S02) — Treat the justification as untrusted text:** It is agent output printed to a terminal and rendered in the browser. Stripping ANSI and control characters in the CLI and using plain React text prevents terminal and HTML injection.
- **`S02-R01-A06` (S01) — Make the justification a required output string that may be empty, with a lenient Zod field:** It keeps both split schemas fully required for strict providers and prompts the agent to answer every time. This resolves S02-R01-F01.
- **`S02-R01-A07` (S01) — Fill the default target in `computePreviewEffective`:** The browser preview copies raw slots without Zod defaults, so older `synthesis` overrides would otherwise show blank target inputs. This resolves S02-R01-F02.
- **`S02-R01-A08` (S01) — Take the justification only from the accepted amend answer:** The amend path can retry after a rejected payload. Returning the text alongside the accepted graph prevents rejected or outdated text from being saved.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `buildSplitTaskGraphPrompt` has no sizing guidance, asks to avoid overlapping `ownedPaths` within a wave, and puts shared contracts in Wave 0. | **verified** | `src/engine/rubrics.ts:290-305` contains exactly these rules and no mention of task size or count. |
| `TaskGraphArtifactSchema` and `TASK_GRAPH_OUTPUT_JSON_SCHEMA` only enforce at least one task and have no target or justification field. | **verified** | `src/schemas/artifacts.ts:254-269` uses `.min(1)`; `src/schemas/jsonSchemas.ts:273-285` uses `minItems: 1` with only a `tasks` property. |
| Starting at Wave 1 when there is no shared contract works without changing `taskGraph.ts`, and avoids the `t.wave === 0` rule. | **verified** | `src/engine/taskGraph.ts:88-102` makes every other task depend on any `wave: 0` task. With no Wave 0 task, `recomputeWaves` (lines 289-303) keeps `Math.max(node.wave, 0)`, so Wave 1 roots stay at Wave 1. `src/engine/implementation/state.ts:324` derives wave numbers from the tasks present. |
| A `.default()` on `SynthesisSlotSchema` gives older `synthesis: { agent, decomposerAgent }` overrides the 3–10 target. | **verified** | `resolveEffectiveConfig` parses the raw config with `RawSmartFlowsConfigSchema` before using `raw.planning.synthesis` (`src/schemas/presets.ts:316-339`), so the default is applied. The browser-side `computePreviewEffective` does not do this; see S02-R01-F02. |
| `previewBatch` for `action === 'split'` already feeds `notes[]` into `ApproveSheet`. | **verified** | `BatchPreviewBox.tsx:130-134` renders `preview.notes`, and `ApproveSheet.tsx:43-50, 192-198` requests the `split` preview. The split branch in `src/engine/configLoader.ts:1011-1013` adds no note today, so the proposed note would display without new UI. |
| Delegated `split` and `approve --split` print JSON to stdout, so the notice should go to stderr in that mode. | **verified** | `src/cli/bin.ts:602-604` and `643-645` print `JSON.stringify(delegated.data, null, 2)` and return. |
| The Web UI receives the task graph through `/api/tasks/:slug` as `records.taskGraph`. | **verified** | `src/server/app.ts:564-567, 596-603` parses it with `TaskGraphArtifactSchema` and returns it, so new optional schema fields pass through. |
| `TaskDagView` labels every Wave 0 as a shared contract. | **verified** | `web/src/features/workbench/TaskDagView.tsx:263` appends ' · Shared contract' whenever `waveNum === 0`, regardless of `isSharedContractWave0`. |
| `web/src/guards.test.ts` enforces that `web/src/` never imports `node:*`, `zod` or `src/engine/workflows.ts`. | **incorrect** | The guard checks `node:*` imports and `src/engine/` imports, including `state` and `workflows` (`web/src/guards.test.ts:39-56`). It has no check for `zod` or for `src/schemas/` modules that import Zod. A zero-import module is still the right choice, but this test does not enforce it. |
| Strict provider modes, including Codex, continue to validate cleanly with an optional `oversizeJustification` as long as `additionalProperties: false` is kept. | **unverified** | The Codex adapter only fills in `additionalProperties` and does not complete `required` (`@iserter/cli-agents/dist/index.js:2474-2481`). Strict structured output normally requires every property in `required`, so the claim is probably wrong for Codex. No live call was made. |
| `runSplit` requires `APPROVED` and not `APPROVED_AUTO`. | **incorrect** | This is only the default behavior. `canSplit` also allows machine approval when `planning.synthesis.allowAutoApproveForSplit` is true (`src/engine/state.ts:299-305`). The plan does not change the gate, so there is no functional impact. |

## Incompatible Design Forks

### Justification field in the LLM output schema
- **`S02`:** Optional `oversizeJustification`, not in `required`; the agent omits it when within target.
- **`S01`:** Required `sizeJustification` string that may be empty, with an optional Zod field.
- **Recommendation:** Adopt S01's approach. It keeps the split schemas fully required, which strict Codex output is expected to need, and the lenient Zod field avoids adding a second failure point. Either field name works.

### Graphs without a saved target
- **`S02`:** Evaluate them against the current config or 3–10 and show a banner with a missing-justification message.
- **`S01`:** Show no notice when the graph predates sizing.
- **Recommendation:** Adopt S01's approach. Flagging finished work against a target that did not exist adds noise, and dropping the fallback simplifies the helper and component props.

### Justification when an over-target amend omits one
- **`S02`:** Keep the previous graph's justification.
- **`S01`:** Use only the accepted payload's justification and otherwise state that none was given.
- **Recommendation:** Adopt S01's approach. The earlier text describes a different graph, so an explicit 'none given' message is more accurate.

### Artifact shape for sizing data
- **`S02`:** Two top-level optional fields: `targetTaskCount` and `oversizeJustification`.
- **`S01`:** One optional object: `sizing: { targetTasks, justification? }`.
- **Recommendation:** Prefer S01's nested object. A single presence check separates new graphs from older ones and prevents a justification without its target. This is a low-stakes choice.

### Threshold for milestone advice
- **`S02`:** More than `max(target.max + 2, ceil(target.max * 1.5))`, so 16 or more tasks by default.
- **`S01`:** More than twice `target.max`, so 21 or more tasks by default.
- **Recommendation:** Adopt S01's threshold. The brief reserves this advice for plans needing far more tasks than the target. Twice the maximum is easier to explain and still covers both the 21-task and 37-task examples.

### Location of the shared helper
- **`S02`:** Add the constant, type and evaluator to `src/schemas/wireTypes.ts`.
- **`S01`:** Create a zero-import `src/schemas/taskSizing.ts` with the evaluator and a text formatter.
- **Recommendation:** Prefer S01's small module. `wireTypes.ts` is mostly type declarations and is re-exported from `src/index.ts`, while sizing includes a default, logic and formatting. `githubSafety.ts` is an existing precedent. S02's location would also work.

### Where Web UI feedback appears
- **`S02`:** Banner in both `TaskDagView` branches; `ApproveSheet` shows only the configured target through preview notes.
- **`S01`:** Notice in both `TaskDagView` branches and in `ApproveSheet` above 'Run split only' when the current graph is over target.
- **Recommendation:** Combine them. Use S02's preview note for the target and reuse S01's notice in `ApproveSheet`, because that is where the human decides whether to split again.
