# T01: Add sizing contracts, config, decomposition prompts and runSplit persistence

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/taskSizing.ts`, `src/schemas/taskSizing.test.ts`, `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/artifacts.ts`, `src/schemas/implementation.ts`, `src/schemas/implementation.test.ts`, `src/schemas/jsonSchemas.ts`, `src/schemas/jsonSchemas.test.ts`, `src/schemas/implementationConfig.test.ts`, `src/index.ts`, `schemas/smartflows.schema.json`, `src/engine/rubrics.ts`, `src/engine/workflows.ts`, `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/engine.test.ts`, `src/engine/implementation/prompts.test.ts`, `src/engine/implementation/service.replan.test.ts`, `src/engine/implementation/scenarios.e2e.test.ts`, `src/engine/implementation/isolation.e2e.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas src/engine/configLoader.implementation.test.ts src/engine/engine.test.ts src/engine/implementation/prompts.test.ts src/engine/implementation/amendSplit.test.ts src/engine/implementation/service.replan.test.ts src/engine/implementation/scenarios.e2e.test.ts src/engine/implementation/isolation.e2e.test.ts`
  - `pnpm test`
  - `pnpm build`

---

## Goal

Make `smartflows split` ask for right-sized tasks, accept a configurable soft target, and save the target (plus a justification when exceeded) in `03-task-graph.json`. T02 consumes the contracts created here.

The contracts, prompts and engine changes stay in one task because making `sizeJustification` required breaks the existing fake split answers until the engine tests are updated. Splitting them would leave the test suite red in between.

Read these Master Plan sections first:
- `### Configuration: planning.synthesis.targetTasks`
- `### Shared sizing module: src/schemas/taskSizing.ts`
- `### Sizing rules in the decomposition prompts`
- `### Optional Wave 0: start at Wave 1 without shared contracts`
- `### Amend prompt scope and prior justification`
- `### Schemas: required output string, lenient Zod field`
- `### Saving the target and justification in runSplit`
- `## Edge Cases & Failure Modes`

## 1. Sizing module: `src/schemas/taskSizing.ts` (new)

- Export `TargetTasks`, `DEFAULT_TARGET_TASKS`, `TaskSizingNotice`, `describeTaskSizing` and `formatTaskSizingNotice` with the signatures in the Master Plan.
- The file must have **zero imports**, including type imports. The browser loads it, and no guard test checks for Zod.
- `describeTaskSizing` returns `null` when `sizing` is absent or `tasks.length <= max`. A count below `min` gives no notice. `suggestMilestones` is `taskCount > 2 * max`. An absent or blank justification becomes `null`.
- `formatTaskSizingNotice` returns these lines:
  - `14 tasks, above the target of 3–10.`
  - `Reason: <text>`, or `No justification was given.`
  - `Consider splitting this plan into milestones.`, only when `suggestMilestones` is true
  - ``Accept this result, or run `smartflows split <slug>` again.``
- Sanitize the justification in the formatter: remove ANSI sequences first, then replace remaining control characters (C0, DEL, C1) and newlines with spaces, and trim. `ANSI_ESCAPES` in `src/engine/implementation/records.ts:395` is a pattern to copy, not import. Text that is empty after cleaning counts as no justification.
- Export the module from `src/index.ts`. Do not export a second type named `TargetTasks` from `config.ts`, because the `export *` lines would conflict.

## 2. Config

- `src/schemas/config.ts`: add `TargetTasksSchema` with integer `min` and `max`, both >= 1 and both required. Refine `min <= max` with the issue path `['max']`. Add `targetTasks` to `SynthesisSlotSchema` with a default equal to `DEFAULT_TARGET_TASKS`. Do not hand out the shared constant as a mutable object; use a factory or a copy.
- `src/schemas/presets.ts`: set the default explicitly in all four presets, also as a copy. `resolveEffectiveConfig` needs no merge logic.
- `schemas/smartflows.schema.json`: add optional `targetTasks` under `planning.synthesis`, with `additionalProperties: false`, both keys required, `minimum: 1` and the default `{ "min": 3, "max": 10 }`.

## 3. Output and artifact schemas

- `src/schemas/jsonSchemas.ts`: add `sizeJustification: { type: 'string' }`, without `minLength`, to `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`. List it in `required` in both. Keep `additionalProperties: false`.
- `src/schemas/implementation.ts`: add `sizeJustification: z.string().optional()` to `AmendSplitPayloadSchema`.
- `src/schemas/artifacts.ts`: add optional `sizing: { targetTasks, justification? }` to `TaskGraphArtifactSchema`, reusing `TargetTasksSchema`. Older graphs must parse without gaining the key.
- The initial split payload in `runSplit` is currently `TaskGraphArtifactSchema.pick({ tasks: true })`. Extend it with the optional `sizeJustification`; otherwise Zod strips the text.

## 4. Prompts: `src/engine/rubrics.ts`

- Add an optional `targetTasks` parameter, defaulting to `DEFAULT_TARGET_TASKS`, to `buildSplitTaskGraphPrompt` and `buildAmendSplitPrompt`.
- Add a shared `taskSizingRules()` helper next to `hotFilesRule()`. It emits the six rules from the Master Plan and the `sizeJustification` instruction.
- **Initial prompt**
  - State the soft target using the configured values, and say that small plans may use fewer tasks, including one.
  - Replace the current Wave 0 bullet. Wave 0 is only for contracts that several later tasks share, with `isSharedContractWave0: true`. If there are none, start at `wave: 1` with `isSharedContractWave0: false`.
  - Keep the overlap and `hotFiles` rules.
  - Keep the opening text `Decompose the APPROVED Master Plan`, because fake providers match on it.
- **Amend prompt**
  - Apply the rules to `added` and `changed` tasks only.
  - Forbid merging, removing or rewording unlanded tasks to reduce the count. Keep the `Prefer unchangedIds` rule.
  - Say that the target and `sizeJustification` cover the whole resulting graph, including landed tasks.
  - Widen `currentGraph` to include optional `sizing`. When it has a justification, add it through `fenceUntrusted()` and ask the decomposer to return it if it still holds, or update it.
  - Keep the phrases `Amend the DAG` and `Your previous answer was rejected`, because tests match on them.

## 5. `runSplit` in `src/engine/workflows.ts`

1. Pass `config.planning.synthesis.targetTasks` to both prompt builders.
2. Make the `amend` closure return `{ graph, sizeJustification }` only after `applyAmendSplit` succeeds, so text from a rejected first answer is never saved.
3. After normalization, build `sizing`. Always save `targetTasks`. Save the trimmed justification only when `graph.tasks.length > max` and the text is not empty. Include `sizing` in the existing `TaskGraphArtifactSchema.parse` call.
4. When over target, change the task-updated message to the form `Split into 14 tasks (target 3–10)`. Otherwise keep today's message.

Task count must never cause a rejection, retry, merge or extra agent call. Do not change `taskGraph.ts`, `amendSplit.ts`, `renderSplitTaskFiles` or `canSplit`.

`src/engine/workflows.ts` may already contain unrelated local changes. Keep them.

## 6. Split preview note: `src/engine/configLoader.ts`

In the `split` branch of `previewBatchCost`, push `Soft target: 3–10 tasks. A split may exceed it with a justification.` using the configured values. Run counts do not change.

## Tests

- `src/schemas/taskSizing.test.ts` (new): below, at and above target; 20 and 21 tasks for the milestone boundary; missing `sizing`; missing justification; ANSI, control characters and newlines removed.
- `src/schemas/jsonSchemas.test.ts` (new): for both split schemas and their task node schema, every key in `properties` is listed in `required`.
- `src/schemas/implementationConfig.test.ts`: update the `synthesis()` helper. Cover the default, an override, an older `synthesis` slot without the field, a partial object, non-integers, and `min: 8, max: 4` reporting a path that ends in `max`.
- `src/engine/implementation/prompts.test.ts`: every sizing rule, default and custom targets, optional Wave 0, amend scope, and the earlier justification fenced when present and absent otherwise.
- `src/engine/engine.test.ts`: an over-target split saves its target and justification; an empty justification succeeds with exactly one agent call; an omitted field is recovered by the library's repair attempt; a justification within target is discarded; a single-task split works; a Wave 1 start adds no dependencies; an older artifact parses.
- `src/engine/implementation/service.replan.test.ts`: the amend target counts the whole graph, a rejected answer's text is not saved, landed tasks stay unchanged, and an amend that returns within target drops the justification.
- `src/engine/configLoader.implementation.test.ts`: the split note shows the configured target.
- Add `sizeJustification: ''` to existing fake split and amend answers in `engine.test.ts`, `service.replan.test.ts`, `scenarios.e2e.test.ts` and `isolation.e2e.test.ts`. The fake provider validates the JSON schema too.

## Acceptance criteria

- Existing `smartflows.json` and `03-task-graph.json` files load unchanged.
- New splits always save `sizing.targetTasks`.
- A split over the target with an empty justification succeeds without another agent call.
- `taskSizing.ts` has no imports.
- All verify commands pass.
