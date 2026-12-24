# T04: Rename decomposed tasks to subtasks in the graph, split output, sizing and DAG view

- **Wave:** 4
- **Depends On:** `T03`
- **Owned Paths:** `src/**`, `web/src/**`, `schemas/smartflows.schema.json`, `scripts/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `test -z "$(git grep -nE 'renderSplitTaskFiles|renderedTaskPaths|TaskNodeSchema|TASK_NODE_JSON_SCHEMA|TaskSizingNotice|TaskDagView|splitTaskItems' -- src web scripts | grep -vE 'SubtaskNodeSchema|SUBTASK_NODE_JSON_SCHEMA|SubtaskSizingNotice|SubtaskDagView')"`

---

## Goal
The graph artifact, split files, sizing and the DAG view speak of subtasks, and each filename carries its subtask ID.

Master Plan sections: **Vocabulary rule**, **Subtask IDs and filenames**, **Subtask identifiers** (graph and sizing rows, and **Names that stay**), the graph rows of **Persisted and wire field inventory**, `targetSubtasks` in **Configuration keys and strictness**, and **Subtask spec lookup**.

## Boundary with T05
This task owns the graph and planning side: `artifacts.ts`, `jsonSchemas.ts`, `subtaskSizing.ts`, `taskGraph.ts`, `amendSplit.ts`, `renderers.ts`, `rubrics.ts`, `runSplit`, `documents.subtasks` and their UI. In implementation files, change only what is needed to consume `graph.subtasks` and `SubtaskNode`. Implementation records, run options, `perTask`, `taskId`, wire state, `--task`, the runner and the trailer belong to T05.

## Work
1. **Schemas:** `SubtaskNode(Schema)`, graph key `subtasks`, `earlierSubtaskId`, `laterSubtaskId`, `sizing.targetSubtasks` and `taskGraph.renderedSubtaskPaths`. Add `SubtaskIdSchema` (`^T\d{2,}$`) for `SubtaskNodeSchema.id`, and `pattern: '^T[0-9]{2,}$'` on the ID in the output JSON Schema.
2. **Sizing and config:** `git mv` `taskSizing.ts` and its tests, rename `TargetSubtasks`, `DEFAULT_TARGET_SUBTASKS`, `describeSubtaskSizing`, `formatSubtaskSizingNotice` and `subtaskCount`. Rename the config key to `planning.synthesis.targetSubtasks` in Zod, presets and the published JSON Schema.
3. **Graph engine:** `frozenSubtaskIds`, `retainedSubtaskIds`, the graph-side `landedSubtaskIds` and `indexSubtasksOrThrow`.
4. **Rendering and split:** `renderSubtaskFiles` writes `subtasks/<id>-<slug>.md`. `runSplit` clears and rewrites `subtasks/` under the task lock and ignores an old nested `tasks/` folder. Split and amend prompts say "subtask" for nodes, name the `TNN` format and use the new JSON key. Update prompt fixtures in the same step.
5. **Server and Web UI:** `documents.subtasks`, keys `subtask:<path>`, group `subtasks`, `subtaskItems`, `SubtaskDagView`, `SubtaskSizingNotice`, `view-subtask-dag`, `editTargetSubtasks`, and the labels "Subtask DAG" and "N subtasks".
6. **Spec lookup:** replace both attempts in `findSpecKey` with one pure function that matches the exact prefix `subtasks/<id>-` and returns the `subtask:<path>` key or null.

## Edge cases
- Wave-then-ID order stays. Do not add numeric sorting for `T100`, because overlap serialization uses the same comparison.
- Slug sanitization and duplicate-ID rejection stay.
- `T1`, `task-1` and `../T01` fail the split with a schema error before any file is written. Update fixtures that use other ID forms.
- Names listed under **Names that stay** do not change, including `03-task-graph.json`, `TaskGraphArtifact` and `buildSplitTaskGraphPrompt`.

## Tests and acceptance criteria
- With `T09` in wave 1 and `T02` in wave 2, the files are `T09-<slug>.md` and `T02-<slug>.md`. Each heading has the same ID, and the list keeps wave order.
- `T09` and `T100` pass. `T1`, `../T01` and `S01` fail. A test keeps the JSON Schema `pattern` aligned.
- Old `planning.synthesis.targetTasks` fails with its key name, and the parity test covers `targetSubtasks`.
- `subtasks/T01-x.md` is not ignored by Git.
- Lookup tests cover slugs `api` and `api-routes`, and an ID without a file.
- Amend and frozen graph tests pass with unchanged behavior.
