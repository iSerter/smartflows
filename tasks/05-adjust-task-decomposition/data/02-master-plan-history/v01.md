# Master Plan: Right-Sized Task Decomposition

## Problem & Constraints

`smartflows split` tends to produce about one task per module: 21 tasks for `03` and 37 for `04`, from Master Plans of almost the same length. Each extra task adds a document to read and a build, check, review and landing cycle.

**Causes in the code**
- `buildSplitTaskGraphPrompt` (`src/engine/rubrics.ts:290`) says nothing about task size or count. Its rule about overlapping `ownedPaths` favors one task per file.
- The same prompt sends contracts to Wave 0 without saying that Wave 0 is optional.
- Nothing records or shows that a split is unusually large.

**Outcome:** sizing rules in the prompt, a configurable soft target (default 3–10 tasks), and a saved justification with visible feedback when a split goes over the target.

**Constraints**
- The target is soft. Task count never causes a rejection, truncation, merge or retry.
- Existing `smartflows.json` and `03-task-graph.json` files keep loading unchanged.
- The DAG guarantees in `src/engine/taskGraph.ts` and the approval gate before `split` do not change.
- No new commands, subsystems or planned agent calls.
- **Amend splits (clarified by the human):** sizing rules apply to new and changed tasks only. Over-target feedback covers the whole graph. The decomposer is not asked to consolidate existing unlanded tasks.

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `hotFilesRule()` in `src/engine/rubrics.ts:283` | Pattern for a prompt fragment shared by both split prompts |
| `fenceUntrusted()` in `src/engine/implementation/prompts.ts` | Fences the earlier justification in the amend prompt |
| `SynthesisSlotSchema` in `src/schemas/config.ts:141` | Home of the new field. The raw and effective configs share it, so one Zod default covers older files |
| `src/schemas/githubSafety.ts` | Precedent for a zero-import module shared by Node and the browser |
| `runSplit` in `src/engine/workflows.ts:2729` | Both split modes already meet at one `TaskGraphArtifactSchema.parse` |
| `previewBatchCost` in `src/engine/configLoader.ts:938` | Its `notes[]` already appear in `ApproveSheet` through `BatchPreviewBox` |
| `GET /api/tasks/:slug` | Already returns the parsed graph as `records.taskGraph`, so the API does not change |
| `updateSlot('synthesis', …)` in `PlanningTab.tsx` | Existing settings write path |
| "Run split only" in `ApproveSheet.tsx` | Existing way to split again |
| Fake provider and `renderToStaticMarkup` | Zero-token engine and UI tests |

`validateAndNormalizeTaskGraph`, `applyAmendSplit` and `renderSplitTaskFiles` need no changes.

## Proposed Architecture & Data Flow

```
planning.synthesis.targetTasks ──► split / amend prompt ──► payload.sizeJustification
        │        │                                                   │
        │        └──────► runSplit: normalize graph, count tasks ◄───┘
        │                               │
        │            03-task-graph.json: sizing { targetTasks, justification? }
        │                               │
        │                    describeTaskSizing(graph)
        │                      ├──► CLI notice
        │                      └──► TaskDagView (both branches), ApproveSheet
        └──► split preview note, PlanningTab inputs
```

### Configuration: `planning.synthesis.targetTasks`

Shape: `{ "min": 3, "max": 10 }`.

- **`src/schemas/config.ts`:** add `TargetTasksSchema`, with two integers ≥ 1 and `min <= max`. The range error uses the path `max`. Add the field to `SynthesisSlotSchema` with `.default(DEFAULT_TARGET_TASKS)`. Both keys are required when the object is present.
- **`src/schemas/presets.ts`:** set the default in all four presets. `resolveEffectiveConfig` needs no merge logic, because it parses the raw slot with defaults before using it.
- **`schemas/smartflows.schema.json`:** add the optional property with its default. Zod enforces `min <= max`, which this schema cannot express.

### Shared sizing module: `src/schemas/taskSizing.ts`

This new module has zero imports, so the browser can use it without loading Zod. Export it from `src/index.ts`.

```ts
export interface TargetTasks { min: number; max: number }
export const DEFAULT_TARGET_TASKS: Readonly<TargetTasks> = { min: 3, max: 10 }

export interface TaskSizingNotice {
  taskCount: number
  target: TargetTasks
  justification: string | null
  suggestMilestones: boolean // taskCount > 2 * target.max
}

/** null when within target, or when the graph has no saved target. */
export function describeTaskSizing(graph: {
  tasks: readonly unknown[]
  sizing?: { targetTasks: TargetTasks; justification?: string }
}): TaskSizingNotice | null

/** Terminal-safe lines for the CLI. */
export function formatTaskSizingNotice(notice: TaskSizingNotice, slug: string): string[]
```

The milestone threshold is fixed at twice the maximum. With the defaults, both `03` (21 tasks) and `04` (37 tasks) would have exceeded it.

### Sizing rules in the decomposition prompts

Both builders in `src/engine/rubrics.ts` gain an optional `targetTasks` parameter that defaults to `DEFAULT_TARGET_TASKS`. A shared `taskSizingRules()` helper emits these rules:

1. A task is a coherent, independently verifiable slice of work that fills one focused agent session, including its tests.
2. Split only for a concrete reason: real parallelism, a risky or security-sensitive boundary, or a contract that several later tasks need.
3. Merge tiny tasks. Merge sequential tasks whose output has only one consumer, unless rule 2 gives a reason to keep them apart.
4. One task may own several related files. Avoiding path overlap is not a reason to split by file.
5. Reference Master Plan sections by exact heading instead of repeating them. Keep the task-specific detail a builder needs: files, contracts, edge cases and acceptance criteria.
6. Never drop or thin Master Plan scope to meet the target. Every deliverable must belong to a task.

Both prompts also say: "Always return `sizeJustification`. Use an empty string when the graph is within the target. Above it, explain why in one to three sentences."

### Optional Wave 0: start at Wave 1 without shared contracts

The initial prompt states the target: "Aim for 3–10 tasks. This is a soft target. Small plans may use fewer, including one task."

It also replaces the current Wave 0 rule:
- Use Wave 0 only for contracts that several later tasks share, with `isSharedContractWave0: true`.
- **If there are none, start at `wave: 1`** with `isSharedContractWave0: false`.

This matters because `taskGraph.ts:88` treats every `wave: 0` task as a contract and makes later tasks depend on it. Ordinary tasks placed there would lose parallelism. Graphs that start at Wave 1 already work.

### Amend prompt scope and prior justification

- Rules 1–6 apply to `added` and `changed` tasks only.
- Existing unlanded tasks must not be merged, removed or reworded to reduce the count. The "Prefer `unchangedIds`" rule stays.
- The target and `sizeJustification` refer to the whole resulting graph, including landed tasks.
- If the current graph has a saved justification, include it as fenced, untrusted text. Ask the decomposer to return it if it still holds, or to update it.

### Schemas: required output string, lenient Zod field

| Schema | Change |
|---|---|
| `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` | Add `sizeJustification` as a **required** plain string with no `minLength` |
| Initial split payload (Zod), `AmendSplitPayloadSchema` | Add `sizeJustification: z.string().optional()` |
| `TaskGraphArtifactSchema` | Add optional `sizing: { targetTasks, justification? }` |

The reviews disagreed on whether the output field should be required (`S02-R01-F01` against `S01-R01-F01`). The installed `@iserter/cli-agents` code supports part of each argument:

- **Optional risks failing every Codex split.** `prepareCodexJsonSchema` passes the schema on without completing `required`. Strict structured output is expected to reject a property that is not listed there. This was not tested live, but both split schemas list every property today.
- **Required has a smaller cost.** The library checks the JSON schema before Zod. If an agent omits the field, the library's existing single repair attempt asks for it. If it is omitted again, the split fails like any other malformed answer.

**Decision:** make it required and allow an empty string. An over-target split with no explanation is therefore valid, and the task count is never part of validation. The lenient Zod field avoids a second point of failure.

### Saving the target and justification in `runSplit`

1. Pass `config.planning.synthesis.targetTasks` to both prompt builders.
2. Make the `amend` closure return `{ graph, sizeJustification }` only after `applyAmendSplit` succeeds. Text from a rejected first answer can then never be saved.
3. Build `sizing` after normalization. Always save the target. Save the trimmed justification only when `tasks.length > max` and the text is not empty.
4. When over target, extend the task-updated message, for example `Split into 14 tasks (target 3–10)`.

Saving the target keeps the feedback accurate if the config changes later.

### CLI feedback

Add one `printTaskSizing(graph, slug, stream)` helper to `src/cli/bin.ts`:

| Path | Graph source | Stream |
|---|---|---|
| `split`, direct | `res.taskGraph` | stdout |
| `approve --split`, direct | `res.splitGraph` | stdout |
| `split`, delegated | `delegated.data?.taskGraph` | stderr |
| `approve --split`, delegated | `delegated.data?.splitGraph` | stderr |

`delegateActionToServer` already unwraps the server's `result`, so `S01-R01-F04`'s suggested `data.result.…` path would be wrong. Delegated commands print JSON to stdout, so the notice goes to stderr there.

```
14 tasks, above the target of 3–10.
Reason: The provider adapters are independent and can be built in parallel.
Accept this result, or run `smartflows split <slug>` again.
```

Above the milestone threshold it adds: `Consider splitting this plan into milestones.`

### Web UI feedback and settings

- **Notice component:** add a small `TaskSizingNotice` with the count, target, justification and optional milestone advice. Use the existing attention styling.
- **`TaskDagView.tsx`:** show the notice in **both** branches, the plain DAG and the Wave Board. The Wave Board returns early, so it needs its own placement.
- **Wave 0 label:** show "Shared contract" only when `waveNum === 0 && nodes.some((n) => n.isSharedContractWave0)`.
- **`ApproveSheet.tsx`:** show the notice for the current graph above the split preview, where the human decides whether to split again.
- **Preview note:** in the `split` branch of `previewBatchCost`, add `Soft target: 3–10 tasks. A split may exceed it with a justification.` using the configured values. `ApproveSheet` then shows the target without further UI work.
- **`PlanningTab.tsx`:** add minimum and maximum inputs under "Synthesis & Decomposition". Keep typed text in local state and commit on blur or Enter. Restore the previous value if the input is empty or invalid. If the bounds cross, move the other one to match. Always write both.
- **`settingsModel.ts`:** add the field to `RawConfigObject`. `computePreviewEffective` copies raw slots without Zod defaults, so it must fill in `DEFAULT_TARGET_TASKS` when a `synthesis` override lacks the field.

### Documentation

- `README.md` and `docs/dev-guide/quickstart.md`: the soft target, its config field and optional Wave 0.
- `docs/dev-guide/implementation-factory.md`: how sizing applies in amend mode.
- `.agents/skills/smartflows/SKILL.md`: the split comment that presents Wave 0 as standard.

### Implementation order

1. Sizing module, config, presets and schemas.
2. Prompts and `runSplit`.
3. CLI, preview note and Web UI.
4. Documentation.

Tests accompany each step. The change is small enough for one or two tasks.

### Resolution of review findings

| Items | Resolution |
|---|---|
| `S01-R01-A01`, `S02-R01-A02` | Adopted: target saved under `sizing` |
| `S01-R01-A02`, `S02-R01-A07` | Adopted: default filled in `computePreviewEffective` |
| `S01-R01-A03` | Adopted: notice in both DAG branches and `ApproveSheet` |
| `S01-R01-A04`, `S02-R01-A01` | Adopted: start at Wave 1 without shared contracts |
| `S01-R01-A05`, `S02-R01-A05` | Adopted: justification treated as untrusted text |
| `S01-R01-A07`, `S02-R01-A04` | Adopted: Wave 0 label depends on the task flag |
| `S02-R01-A03` | Adopted: target shown in the split preview notes |
| `S02-R01-A06`, `S02-R01-F01` | Adopted: required output string that may be empty |
| `S02-R01-A08` | Adopted: justification comes only from the accepted answer |
| `S01-R01-A06` | Adapted: the earlier justification goes into the amend prompt. Copying it in code is rejected, because it may describe a different set of tasks |
| `S01-R01-F01` | Suggested fix rejected because of the Codex risk. The concern is reduced by allowing an empty string and by the existing repair attempt |

## Edge Cases & Failure Modes

| Case | Behavior |
|---|---|
| Over target, empty justification | Split succeeds. The notice says "No justification was given" |
| Agent omits the field | One repair attempt by the library. A second omission fails as a malformed answer |
| Justification given but within target | Discarded, no notice |
| Exactly `max` tasks | Within target |
| Below `min`, including one task | Valid, no notice |
| Older graph without `sizing` | Loads unchanged, no notice, not rewritten |
| Target changed after a split | The notice keeps the target used for that split |
| Amend of an oversized graph | Whole-graph notice, with no pressure to consolidate |
| Amend brings the graph within target | Justification removed, no notice |
| First amend answer rejected | Its justification is discarded |
| Single ordinary task in Wave 0 | Valid, and not labeled as a shared contract |
| Broader tasks overlap in `ownedPaths` | Existing automatic serialization handles it |
| CLI delegates to an older server | `sizing` is absent, so no notice and no crash |
| Invalid range, such as `min: 8, max: 4` | Config error that names the field |

**Remaining risks**
- The decomposer may create tasks that are too large, or omit scope, to meet the target. Rule 6 reduces this, but only human review can confirm coverage.
- Splitting again replaces the graph and makes graph-bound checks stale. This already happens today.

## Security & Policy Guardrails

- **Read-only decomposer:** it still runs in a scrubbed snapshot through the existing subscription CLIs.
- **Approval gate:** `canSplit`, including the existing `allowAutoApproveForSplit` option, is untouched.
- **No hidden spending:** task count never starts another agent run.
- **Untrusted justification text:**
  - The CLI formatter removes ANSI sequences first, then replaces other control characters and newlines with spaces.
  - The Web UI renders plain React text, never HTML or Markdown.
  - The amend prompt fences it with `fenceUntrusted()`.
  - It never affects control flow, paths or commands.
- **Config values:** `targetTasks` contains validated integers only, so it cannot inject prompt text.
- **Closed schemas:** `additionalProperties: false` stays on both output schemas and the config schema.
- **Browser boundary:** `taskSizing.ts` must stay import-free. `web/src/guards.test.ts` blocks `node:*` and engine imports but does not check for Zod, so review must cover that.

## Verification Strategy

Run `pnpm typecheck && pnpm test && pnpm build`.

**Zero-token tests**

| File | Coverage |
|---|---|
| `src/schemas/taskSizing.test.ts` (new) | Below, at and above target; milestone boundary at 20 and 21 tasks; missing `sizing`; missing justification; ANSI and control characters removed |
| `src/engine/implementation/prompts.test.ts` | Every sizing rule; default and custom targets; optional Wave 0; amend scope; earlier justification fenced |
| `src/schemas/implementationConfig.test.ts` | Updated preset expectations; default, override, older `synthesis` slot, invalid ranges |
| Output schema test | Every property in both split schemas and the task node schema is listed in `required` |
| `src/engine/engine.test.ts` | Over-target split saves its target and justification; empty justification succeeds with one agent call; omitted field is recovered by the repair attempt; single-task split; Wave 1 start adds no dependencies; older artifact parses |
| `src/engine/implementation/service.replan.test.ts` | Amend counts the whole graph; rejected text is not saved; landed tasks stay unchanged |
| `src/engine/configLoader.implementation.test.ts` | Split preview note shows the configured target |
| `web/src/model/settingsModel.test.ts` | Preview matches `resolveEffectiveConfig` for an older override; bounds handling |
| Web render test (new, `.test.ts`) | Notice in both DAG branches and absent for older graphs; Wave 0 label in both cases |

Existing fake split and amend answers need `sizeJustification: ''`, because the fake provider also validates the JSON schema. This affects `engine.test.ts`, `service.replan.test.ts`, `scenarios.e2e.test.ts` and `isolation.e2e.test.ts`.

**Manual check**
1. In a scratch repository, set `targetTasks` to `{ "min": 1, "max": 2 }` and split an approved plan.
2. Confirm the notice in direct CLI mode, delegated CLI mode and the Web UI. In delegated mode, confirm that stdout is still valid JSON.
3. Split again from `ApproveSheet` and confirm that the graph is replaced.
4. If Codex is available, run one split with it as the decomposer to confirm that it accepts the schema.

**Quality check:** on the next few real tasks, compare task count, longest dependency chain, undersized tasks and Master Plan coverage with the `03` and `04` baselines. Unit tests cannot prove this part.

## Explicit Non-Goals

- Re-splitting or editing `03-dev-server-github-automation` or `04-sandboxed-worktree-implementations-factory`.
- Hard caps, automatic merging, or automatic re-splitting based on task count.
- Consolidating existing unlanded tasks during an amend.
- Showing over-target notices for graphs created before this feature.
- Creating milestones automatically. The suggestion is advice only.
- Automated scoring of task size or Master Plan coverage.
- Changing the planning, cross-review, synthesis or master review prompts.
- Making built-in prompts configurable, or adding a CLI flag for the target.
- Changing DAG normalization, the rendered task file format, `@iserter/cli-agents` or the Phase 3 execution engine.
