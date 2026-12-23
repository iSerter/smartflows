# T02: Show sizing feedback in the CLI and Web UI, add settings inputs and update docs

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/cli/bin.ts`, `web/src/features/workbench/TaskSizingNotice.tsx`, `web/src/features/workbench/TaskDagView.tsx`, `web/src/features/workbench/taskSizing.test.ts`, `web/src/features/workbench/sheets/ApproveSheet.tsx`, `web/src/features/settings/PlanningTab.tsx`, `web/src/model/settingsModel.ts`, `web/src/model/settingsModel.test.ts`, `README.md`, `docs/dev-guide/quickstart.md`, `docs/dev-guide/implementation-factory.md`, `.agents/skills/smartflows/SKILL.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src src/cli`
  - `pnpm test`
  - `pnpm build`

---

## Goal

Show people when a split exceeded its soft target, let them change the target in Settings, and document the behavior. The sizing module, config field, saved `sizing` data and split preview note come from T01.

Read these Master Plan sections first:
- `### CLI feedback`
- `### Web UI feedback and settings`
- `### Documentation`
- `## Security & Policy Guardrails`

## 1. CLI: `src/cli/bin.ts`

Add one `printTaskSizing(graph, slug, stream)` helper that uses `describeTaskSizing` and `formatTaskSizingNotice`. It must accept a missing graph and print nothing when there is no notice.

| Path | Graph source | Stream |
|---|---|---|
| `split`, direct | `res.taskGraph` | stdout |
| `approve --split`, direct | `res.splitGraph` | stdout |
| `split`, delegated | `delegated.data?.taskGraph` | stderr |
| `approve --split`, delegated | `delegated.data?.splitGraph` | stderr |

- `delegateActionToServer` already unwraps `result`, so do not read `data.result`.
- Delegated stdout must stay valid JSON.
- An older server returns no `sizing`. That must cause neither a notice nor a crash.
- Keep the existing summary lines.

## 2. Web notice component

Create `web/src/features/workbench/TaskSizingNotice.tsx`. It receives a graph, calls `describeTaskSizing` from `src/schemas/taskSizing`, and renders nothing when the result is `null`.

- Show the task count, the target, the justification or `No justification was given`, and the milestone advice when `suggestMilestones` is true.
- Use the existing attention styling, such as the paused-build section in `TaskDagView.tsx`. Give the section an accessible label and let long text wrap.
- Render the justification as plain React text, never as HTML or Markdown.
- The shared module exports a type with the same name as the component. Alias one of them if you import both.

## 3. `TaskDagView.tsx`

- Add optional `sizing` to the `taskGraph` prop type.
- Show the notice in **both** branches: the plain DAG, and the Wave Board, which returns early.
- Show `· Shared contract` only when `waveNum === 0 && nodes.some((n) => n.isSharedContractWave0)`.

## 4. `ApproveSheet.tsx`

When `detail.records.taskGraph` exists, show the notice for it directly above `BatchPreviewBox`. The configured target already appears through the preview `notes[]` from T01, so add no other target text.

## 5. Settings

**`web/src/model/settingsModel.ts`**
- Add optional `targetTasks?: { min: number; max: number }` to `planning.synthesis` in `RawConfigObject`.
- In `computePreviewEffective`, fill in a copy of `DEFAULT_TARGET_TASKS` when a `synthesis` override lacks the field. Do not modify `raw`.
- Put the bounds logic in a small pure exported helper so it can be tested without a DOM. Given the current target, the edited bound and the typed text, it returns the next `{ min, max }`, or `null` when the text is empty or not an integer >= 1. If the bounds cross, it moves the other bound to match.

**`web/src/features/settings/PlanningTab.tsx`**
- Add minimum and maximum task inputs under "Synthesis & Decomposition", with associated labels and a short hint that the target is soft.
- Keep typed text in local state and commit on blur or Enter. Restore the previous value when the helper returns `null`.
- Always write both bounds through `updateSlot('synthesis', { targetTasks })`.
- Update the local text when the effective value changes from outside, for example after Reset or a preset change.
- Avoid an extra write when the value did not change, so that focusing and leaving a field does not create an override.

## 6. Documentation

- `README.md`: in the `smartflows split` entry, describe the soft target of 3–10 tasks, `planning.synthesis.targetTasks`, and Wave 0 as optional.
- `docs/dev-guide/quickstart.md`: update the split step and its output description, and add the config field to the `smartflows.json` section. Mention that a `synthesis` override replaces the whole slot and that a missing `targetTasks` uses the default. Explain that a split over the target still succeeds and shows a reason.
- `docs/dev-guide/implementation-factory.md`: in the amend mode paragraph, explain that the sizing rules apply to new and changed tasks only, while the notice counts the whole graph.
- `.agents/skills/smartflows/SKILL.md`: reword the step 7 comment that presents Wave 0 as standard.

## Tests

- `web/src/features/workbench/taskSizing.test.ts` (new): use `createElement` and `renderToStaticMarkup`, as in `implementationSettings.test.ts`. Vitest only includes `.test.ts` files, so do not use `.test.tsx`. Cover:
  - the notice in the plain DAG and in the Wave Board
  - no notice for a graph without `sizing` or within target
  - the missing-justification text and the milestone advice
  - markup in a justification is escaped
  - the Wave 0 label with and without a flagged task
- `ApproveSheet` content is rendered through a dialog portal, which static rendering does not output. Test the notice component directly and check its placement in the sheet by hand.
- `web/src/model/settingsModel.test.ts`: the preview's `planning.synthesis.targetTasks` matches `resolveEffectiveConfig` for a preset, an older override and an explicit override; the helper handles valid, empty, zero, decimal and crossing values.

## Manual check

Follow the **Manual check** list under `## Verification Strategy` in the Master Plan: direct CLI, delegated CLI with stdout parsed as JSON, the Web UI, splitting again from `ApproveSheet`, and one Codex split if Codex is available. These steps use real agent runs. Report any that were not performed.

## Acceptance criteria

- An over-target split is visible in both CLI modes, both DAG views and `ApproveSheet`.
- Older graphs show no notice anywhere.
- The Settings inputs can never save an invalid or partial range.
- No new API endpoint, command or CLI flag is added.
- All verify commands pass.
