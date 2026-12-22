# Task Brief: Right-Sized Task Decomposition

## 1. Objective

Make `smartflows split` produce fewer, better-sized tasks. Today it tends to emit roughly one task per module, which creates too many documents to read and too many units to build, check, review and land.

This is a small, focused change: sizing rules in the decomposition prompt, a configurable soft target, and visible feedback when a split goes over it.

## 2. Problem & Evidence

| | `03-dev-server-github-automation` | `04-sandboxed-worktree-implementations-factory` |
|---|---|---|
| Tasks | 21 | 37 |
| Waves (longest dependency chain) | 7 | 9 |
| Master Plan | 6,875 words | 6,682 words |
| Rendered task docs combined | 9,948 words | 12,304 words |

- The two Master Plans are almost the same length, but the task counts differ by 76%.
- Many tasks are a single module plus its test (e.g. `04` T07 `exact-diff-audit`), and some specs are under 200 words (e.g. `03` T09 `secure-session-cookie`, T10 `server-client-post`).
- The task docs are longer in total than the plan they came from.
- Phase 3 (`04`) will run a builder, checks, code review and landing per task, so this overhead will multiply with task count.

**Likely causes:**
- `buildSplitTaskGraphPrompt` (`src/engine/rubrics.ts`) says nothing about task size or count.
- It asks for non-overlapping `ownedPaths` within a wave, which is easiest to satisfy with one task per file.
- `TaskGraphArtifactSchema` and `TASK_GRAPH_OUTPUT_JSON_SCHEMA` only require at least one task.

## 3. Deliverables

### 3.1 Sizing rules in the decomposition prompt
Update `buildSplitTaskGraphPrompt` so that it:
- Defines a task as a coherent, independently verifiable slice of work that fills one focused agent session, including its tests.
- Allows a split only for a concrete reason: real parallelism, a risky or security-sensitive boundary, or a contract that several later tasks need.
- Tells the decomposer to merge tiny tasks, and sequential tasks whose output has only one consumer.
- States that one task may own several related files, and that avoiding path overlap is not a reason to split by file.
- Keeps Wave 0 to contracts that are genuinely shared, and permits having no Wave 0 when none are needed.
- Asks for specs that reference the relevant Master Plan sections instead of repeating them, while keeping the task-specific detail a builder needs.
- Forbids dropping or thinning Master Plan scope to meet the target.

### 3.2 Configurable soft target
- Add an optional target task range to the planning config, near `planning.synthesis.decomposerAgent`. Suggested default: 3–10 tasks. The plan should settle the field name and shape.
- Pass the target into the prompt. Small plans may go below it, including a single task.
- It is a **soft** target. A split above it must still succeed, but the decomposer must supply a short justification that is saved with the task graph.
- Existing `smartflows.json` files and existing `03-task-graph.json` artifacts must keep loading unchanged.

### 3.3 Feedback after a split
- When the result exceeds the target, show the task count, the target and the justification in the CLI output and the Web UI.
- If the plan appears to need far more tasks than the target, suggest splitting it into milestones. This is advice only.
- The human can accept the result or run `split` again. Do not add automatic re-split loops.

## 4. Constraints

- No hard cap: never truncate, reject or automatically merge tasks because of their number.
- Keep the existing DAG guarantees in `src/engine/taskGraph.ts`: acyclic graph, Wave 0 ordering and automatic serialization of overlapping `ownedPaths`.
- Keep the human approval gate before `split`.
- Keep the change proportionate. Prefer extending existing prompts, schemas and views over adding new subsystems, extra agent calls or new commands.

## 5. Relevant Code

- `src/engine/rubrics.ts`: `buildSplitTaskGraphPrompt`
- `src/engine/workflows.ts`: the split workflow
- `src/engine/taskGraph.ts`: `validateAndNormalizeTaskGraph`
- `src/engine/renderers.ts`: `renderSplitTaskFiles`
- `src/schemas/config.ts`, `src/schemas/presets.ts`, `schemas/smartflows.schema.json`: planning config and presets
- `src/schemas/artifacts.ts`, `src/schemas/jsonSchemas.ts`: task graph schemas
- `src/cli/bin.ts`: `split` command
- `web/src/features/settings/PlanningTab.tsx`, `web/src/features/workbench/sheets/ApproveSheet.tsx`, `web/src/features/workbench/TaskDagView.tsx`

## 6. Verification

- `pnpm typecheck && pnpm test && pnpm build` pass.
- Zero-token tests cover:
  - the prompt containing the sizing rules and the configured target;
  - default and overridden targets, and older configs without the field;
  - older task graph artifacts without a justification;
  - an over-target split succeeding and surfacing its justification;
  - a single-task split remaining valid.
- Decomposition quality cannot be proven by unit tests. Judge it by using the new behavior on upcoming tasks, looking at task count, chain length, undersized tasks and whether all Master Plan scope is covered.

## 7. Non-Goals

- Re-splitting or editing `03-dev-server-github-automation` or `04-sandboxed-worktree-implementations-factory`.
- Changing the planning, cross-review, synthesis or master review prompts.
- Making every built-in prompt user-configurable.
- Implementing any part of the Phase 3 execution engine.
