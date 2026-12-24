# T05: Rename tasks to subtasks in the implementation engine, trailer, CLI, API and Wave Board

- **Wave:** 5
- **Depends On:** `T04`
- **Owned Paths:** `src/**`, `web/src/**`, `schemas/smartflows.schema.json`, `scripts/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `test -z "$(git grep -nE 'createTaskRunner|TaskRunOutcome|TaskRunRequest|computeTaskSpecSha256|ImplementationTaskState|collectLandedTaskIds|WaveTaskCard|TaskDiffSheet' -- src web scripts)"`

---

## Goal
Finish the subtask vocabulary in the implementation engine and all its clients, including the commit trailer. Scheduling, review and landing behavior do not change.

Master Plan sections: **Subtask identifiers**, the `implementation.ts`, `contracts.ts` and `wireTypes.ts` rows of **Persisted and wire field inventory**, **CLI and HTTP API**, **Strict implementation request bodies**, **Commit trailer**, **Prompts and test fixtures** and **Web UI**.

## Work, in this order
1. **Schemas and contracts:** `selection.subtaskId`, acknowledgement `subtaskId`, `subtaskSpecSha256`, `kind: 'subtask'`, `WaveGateRecord.subtaskIds`, `WorkItem.kind: 'subtask'`, `ImplementationSubtaskStateWire`, `readySubtaskIds` and `landedSubtaskIds`. Rename `implementation.builder.perTask` to `perSubtask` in Zod, presets and the published JSON Schema.
2. **Engine:** `git mv` `taskRunner.ts` and its tests to `subtaskRunner*`. Rename the runner, selection, hashing and state symbols from the plan table. Update scheduler, landing, wave gate, preflight, render, service, diff audit, alerts and `previewBatchCost`. The sandbox context file is `subtask-spec.md`. Update implementation prompts together with their fixtures.
3. **Trailer:** rename `SmartFlows-Task` to `SmartFlows-Subtask` in `TRAILER_LINE`, `commitTree` and `listTrailerCommits` in one change. Add a comment at the writer that the value is a scope ID and can be `W<N>`. `SmartFlows-Build` and `SmartFlows-Spec` stay.
4. **CLI:** `--subtask` on `implement`, `check` and `ack-protected-paths`. Commands generated in `nextCommand` and in refusal messages print `--subtask`.
5. **Server and GitHub:** `subtaskId` in the strict action and preview schemas from T01, and `?subtask=` with response `subtaskId` on the diff route. GitHub comments say "subtasks landed".
6. **Web UI:** `WaveSubtaskCard`, `SubtaskDiffSheet`, `run-subtask`, `implementationModel.ts`, `ImplementSheet`, `AcknowledgeSheet`, `ImplementationTab`, `AppShell`, `Sidebar`, the router and `api.ts`, as far as they mean decomposed units.

## Edge cases
- Whole-task names under **Names that stay** do not change, including `taskSlug`, `task-updated`, `implementTask`, `checkTask` and `taskWorktrees.ts`. Decide each `task` by meaning, not by search and replace.
- A trailer renamed in only one place breaks landing recovery or forgery stripping.
- A stale `{ "taskId": "T03" }` must never become a full build.
- Do not change the hash algorithm or its inputs, only the names.

## Tests and acceptance criteria
- Old `taskId` returns 400 on all three actions and on preview, and starts no run. Bodies from the renamed CLI and Web UI are accepted.
- `?task=` returns 400 and `?subtask=` works.
- Old `implementation.builder.perTask` fails with its key name.
- A forged `SmartFlows-Subtask` in agent text is stripped, a `W<N>` scope survives, and landings are recovered from the new trailer. Update the `gitPlumbing`, `landing`, `artifactCommit`, runner and `recovery.e2e` tests.
- A scenario test asserts `subtask-spec.md`, `findings-ledger-NN.json` and the new trailer.
- `wireTypes.test.ts` keeps engine and browser types aligned.
- The fourth command under **Residual search**, limited to `src`, `web`, `schemas` and `scripts`, shows only whole-task names, `writeSplitTask` and negative tests.
