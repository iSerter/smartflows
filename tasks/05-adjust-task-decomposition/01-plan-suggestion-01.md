# Plan S01: Right-Sized Task Decomposition

## Problem & Constraints

**Context.** `smartflows split` tends to emit about one task per module: 21 tasks for `03`, and 37 for `04` from a plan of almost the same length. Each task costs a document to read plus a build, checks, review and landing.

**Causes in the code**
- `buildSplitTaskGraphPrompt` (`src/engine/rubrics.ts:290`) gives no guidance on size or count. Its only structural pressure is "avoid overlapping `ownedPaths`", which favors one task per file.
- It also tells the decomposer to put contracts in Wave 0, without saying that Wave 0 is optional.
- Nothing records or shows that a split is unusually large.

**Outcome.** Sizing rules in the prompt, a configurable soft target (default 3–10), and a saved justification with visible feedback when a split goes over it.

**Constraints**
- The target is soft. Task count never causes a rejection, truncation, merge or retry.
- Existing `smartflows.json` and `03-task-graph.json` files load unchanged.
- DAG guarantees and the human approval gate stay as they are.
- No new commands, agent calls or subsystems.
- **Amend splits (clarified):** sizing rules apply to new and changed tasks only. Over-target feedback covers the whole graph. The decomposer is not asked to consolidate existing unlanded tasks.

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `hotFilesRule()` in `src/engine/rubrics.ts:283` | Pattern for a prompt fragment shared by both split prompts |
| `SynthesisSlotSchema` in `src/schemas/config.ts:141` | Home of the new field; Zod defaults already fill gaps in older configs |
| `src/schemas/githubSafety.ts` | Precedent for a pure, zero-import module shared by Node and the browser |
| `TaskGraphArtifactSchema`, `AmendSplitPayloadSchema` and their JSON schemas | Extended with optional fields |
| `runSplit` in `src/engine/workflows.ts:2729` | Both split modes already meet at one `TaskGraphArtifactSchema.parse` |
| `GET /api/tasks/:slug` in `src/server/app.ts:564` | Already returns the parsed graph, so no API change is needed |
| `updateSlot('synthesis', …)` in `PlanningTab.tsx` | Existing settings write path |
| "Run split only" in `ApproveSheet.tsx` | Existing way to split again; `canSplit` stays true after a split |
| `FakeProvider`, `renderToStaticMarkup` | Zero-token engine and UI tests |

`validateAndNormalizeTaskGraph` and `renderSplitTaskFiles` need no change.

## Proposed Architecture & Data Flow

```
planning.synthesis.targetTasks ──► split / amend prompt ──► payload.sizeJustification
              │                                                      │
              └────────► runSplit: normalize graph, count tasks ◄────┘
                                     │
                  03-task-graph.json: sizing { targetTasks, justification? }
                                     │
                         describeTaskSizing(graph)
                           ├──► CLI notice (stderr)
                           └──► DAG view and Approve sheet
```

### 1. Config: `planning.synthesis.targetTasks`

Shape: `{ "min": 3, "max": 10 }`.

- In `src/schemas/config.ts`, add `TargetTasksSchema`: both values are integers ≥ 1, with `min <= max`. Add it to `SynthesisSlotSchema` with `.default(DEFAULT_TARGET_TASKS)`.
- Both keys are required when the object is present. This avoids surprises such as `{ "max": 2 }` meeting a default `min` of 3.
- The four presets in `src/schemas/presets.ts` set the same default explicitly, because they are typed as effective configs.
- `schemas/smartflows.schema.json` gets the property with its default. It cannot express `min <= max`, so Zod enforces that.
- A config that overrides `synthesis` without this field still gets 3–10, because the raw slot is parsed with defaults before it replaces the preset slot.

### 2. Shared pure module: `src/schemas/taskSizing.ts` (new)

It has zero imports, so the web app can use it without pulling in Zod.

```ts
export interface TargetTasks { min: number; max: number }
export const DEFAULT_TARGET_TASKS: TargetTasks = { min: 3, max: 10 }

export interface TaskSizingNotice {
  taskCount: number
  target: TargetTasks
  justification: string | null
  suggestMilestones: boolean   // taskCount > 2 * target.max
}

/** null when within target, or when the graph predates sizing. */
export function describeTaskSizing(graph): TaskSizingNotice | null
export function formatTaskSizingNotice(notice: TaskSizingNotice): string[]
```

The milestone threshold is a fixed constant of twice the maximum. With the defaults, both `03` (21) and `04` (37) would have triggered it. It is not configurable, since it only controls advice.

### 3. Prompt changes in `src/engine/rubrics.ts`

Both builders gain a `targetTasks` parameter, defaulting to `DEFAULT_TARGET_TASKS`. A shared `taskSizingRules()` helper emits these rules:

1. A task is a coherent, independently verifiable slice that fills one focused agent session, **including its tests**.
2. Split only for real parallelism, a risky or security-sensitive boundary, or a contract that several later tasks need.
3. Merge tiny tasks, and merge sequential tasks whose output has only one consumer.
4. One task may own several related files. Avoiding path overlap is not a reason to split by file.
5. Reference Master Plan sections by exact heading instead of repeating them. Keep the task-specific detail a builder needs: files, contracts, edge cases and acceptance criteria.
6. Never drop or thin Master Plan scope to meet the target. Every deliverable must belong to a task.

**Initial split only**
- State the target: "Aim for 3–10 tasks. This is a soft target. Small plans may use fewer, including one task."
- If the count exceeds the maximum, `sizeJustification` must explain why in one to three sentences. Otherwise it is an empty string.
- Replace the Wave 0 rule: use it only for contracts that several later tasks share. **If there are none, start at `wave: 1`.**

That last instruction matters. `taskGraph.ts:88` treats every `wave: 0` task as a shared contract and makes all later tasks depend on it. Ordinary tasks placed in Wave 0 would therefore lose parallelism. Graphs that start at Wave 1 already work, because the state evaluator and wave gate derive wave numbers from the tasks present.

**Amend split only**
- State that rules 1–6 apply to `added` and `changed` tasks only.
- State that existing unlanded tasks must not be merged, removed or reworded to reduce the count. The current "Prefer `unchangedIds`" rule stays.
- The target and `sizeJustification` refer to the whole resulting graph, including landed tasks.

### 4. Schemas

| Schema | Change |
|---|---|
| `TASK_GRAPH_OUTPUT_JSON_SCHEMA`, `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` | Add required string `sizeJustification`; empty is allowed |
| Split payload (Zod), `AmendSplitPayloadSchema` | Add `sizeJustification`, optional |
| `TaskGraphArtifactSchema` | Add optional `sizing: { targetTasks, justification? }` |

The JSON schema prompts the agent to answer, while the lenient Zod side ensures that a missing justification cannot fail a split. Saving the target with the graph keeps the feedback accurate if the config changes later.

### 5. `runSplit` in `src/engine/workflows.ts`

1. Pass `config.planning.synthesis.targetTasks` to both prompt builders.
2. Keep `sizeJustification` from whichever payload was accepted. In amend mode, return it alongside the `applyAmendSplit` graph.
3. After normalization, build `sizing`. Always store the target. Store the trimmed justification only when `tasks.length > max` and the text is not empty.
4. Extend the task-updated message, for example `Split into 14 tasks (target 3–10)`, when over target.

### 6. CLI in `src/cli/bin.ts`

Add one `printTaskSizing(graph)` helper and call it from all four paths: `split` and `approve --split`, each run directly or delegated to the server.

```
14 tasks, above the target of 3–10.
Reason: The provider adapters are independent and can be built in parallel.
Accept this result, or run `smartflows split <slug>` again.
```

Above the milestone threshold it adds: `Consider splitting this plan into milestones.`

The notice goes to **stderr**, because delegated commands print JSON to stdout and that must remain parseable.

### 7. Web UI

- **`TaskDagView.tsx`:** add a small `TaskSizingNotice` component with the count, target, justification and optional milestone advice. Render it in **both** branches: the plain DAG and the Wave Board, which replaces the DAG when implementation is enabled.
- **`ApproveSheet.tsx`:** show the configured target next to the split preview. If the current graph is over target, show the same notice above the existing "Run split only" button.
- **`PlanningTab.tsx`:** add minimum and maximum number inputs under "Synthesis & Decomposition". Changing one bound past the other moves both, so the form cannot save an invalid range.
- **`settingsModel.ts`:** add the field to `RawConfigObject`. `computePreviewEffective` copies raw slots without Zod defaults, so it must fill in `DEFAULT_TARGET_TASKS` for a `synthesis` override that lacks the field.

### 8. Docs

Update the `split` entries in `README.md` and `docs/dev-guide/quickstart.md`, and the amend paragraph in `docs/dev-guide/implementation-factory.md`.

### Implementation order

This is one coherent change and fits a single task: shared module and schemas, then prompts and `runSplit`, then CLI and Web UI, then docs. Tests accompany each step.

## Edge Cases & Failure Modes

| Case | Behavior |
|---|---|
| Over target, no justification | Split succeeds; the notice says "No justification was given" |
| Justification given but within target | Discarded, no notice |
| Exactly `max` tasks | Within target |
| Below `min`, including one task | Valid, no notice |
| Older graph without `sizing` | Loads unchanged, no notice, not rewritten |
| Target changed after a split | Notice keeps the target used for that split |
| Amend of an already oversized graph | Whole-graph notice, with no pressure to consolidate |
| Amend answer rejected, then retried | Justification comes from the accepted answer only |
| No shared contracts | Graph starts at Wave 1 |
| CLI delegates to an older running server | `sizing` is absent, so no notice and no crash |
| Invalid range such as `min: 8, max: 4` | Config error that names the field |
| Broader tasks overlap in `ownedPaths` | Existing automatic serialization handles it |

**Residual risks**
- The decomposer may produce tasks that are too large or omit scope to meet the target. Rule 6 reduces this, but only human review of the split can confirm coverage.
- Splitting again changes the graph hash and makes graph-bound checks stale. This already happens today, because `generatedAt` is part of the file. The new config field does not affect `computeGateConfigHash`, which covers implementation settings only.

## Security & Policy Guardrails

- The decomposer still runs read-only in a snapshot, through the existing subscription CLI path.
- `canSplit` and the human approval check are untouched.
- `sizeJustification` is untrusted agent text:
  - The CLI formatter strips control characters, including ANSI escapes, and collapses newlines.
  - The Web UI renders it as plain React text, never as HTML or Markdown.
  - It is display-only and never affects control flow, paths or commands.
- `targetTasks` contains validated integers only, so it cannot inject prompt text.
- The new shared module sits in `src/schemas/`, which respects the import boundary enforced by `web/src/guards.test.ts`.

## Verification Strategy

Run `pnpm typecheck && pnpm test && pnpm build`.

**Zero-token tests**

| File | Coverage |
|---|---|
| `src/schemas/taskSizing.test.ts` (new) | At, below and above target; milestone boundary at 20 and 21 tasks; missing `sizing`; missing justification; control characters stripped |
| `src/engine/implementation/prompts.test.ts` | Each sizing rule and the configured target appear; optional Wave 0 wording; amend prompt limits rules to new and changed tasks and forbids consolidation |
| `src/schemas/implementationConfig.test.ts` | Update the exact preset expectations; default, override, older `synthesis` slot without the field, invalid range |
| `src/engine/engine.test.ts` | Over-target split succeeds and saves its justification; missing justification still succeeds with one agent call; single-task split; Wave 1 start without added edges; older artifact parses |
| `src/engine/implementation/service.replan.test.ts` | Amend counts the whole graph, saves the justification and leaves landed tasks unchanged |
| `web/src/model/settingsModel.test.ts` | Preview matches `resolveEffectiveConfig` for a `synthesis` override without the field |
| Web render test (new) | Notice appears in both the DAG and Wave Board branches, and is absent for older graphs |

**Manual check**
1. Set `targetTasks` to `{ "min": 1, "max": 2 }` in a scratch repository and split an approved plan.
2. Confirm the notice in direct CLI mode, delegated CLI mode and the Web UI. In delegated mode, confirm that stdout is still valid JSON.
3. Split again from the Approve sheet and confirm that the graph is replaced.

**Quality check.** On the next few real tasks, compare task count, longest dependency chain, undersized tasks and Master Plan coverage with the `03` and `04` baselines. Unit tests cannot prove this part.

## Explicit Non-Goals

- Re-splitting or editing `03-dev-server-github-automation` or `04-sandboxed-worktree-implementations-factory`.
- Hard caps, automatic merging, or automatic re-splitting based on count.
- Consolidating existing unlanded tasks during an amend.
- Creating milestones automatically; the suggestion is advice only.
- Automated scoring of task size or Master Plan coverage.
- Changing the planning, cross-review, synthesis or master review prompts.
- Making built-in prompts user-configurable, or adding a CLI flag to override the target.
- Changing DAG normalization, rendered task files or the Phase 3 execution engine.
