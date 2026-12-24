# Task Clarifications

- **Generated At:** 2026-12-23T15:31:21.088Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `cfb2c031a192`

## Q1: How far should the Task → Subtask rename reach into the existing implementation engine (`smartflows implement`)? It uses "task" for decomposed units in the `--task` flag, the `targetTasks` and `implementation.builder.perTask` config keys, `taskId`/`taskIds` in records and API payloads, builder/reviewer prompts, and the Wave Board UI.

- **Why code cannot answer:** The brief says to use the new terms everywhere, but its relevant-code list omits `src/engine/implementation/` and the implementation CLI, schemas and routes, and it only excludes implementing Phase 3. The code shows where the old term is used, not whether you want this already-shipped surface renamed in this change.
- **Default:** Rename everywhere, including implementation: `--subtask`, `targetSubtasks`, `perSubtask`, `subtaskId`, records, API payloads, prompts, UI and internal types
- **Options:**
  - Rename everywhere, including implementation: `--subtask`, `targetSubtasks`, `perSubtask`, `subtaskId`, records, API payloads, prompts, UI and internal types
  - Rename all user-facing and persisted names (CLI, config, records, API, prompts, UI), but leave purely internal symbols and source filenames such as `taskRunner.ts`
  - Rename only the planning and split surface; change the implementation engine only where it must read the new graph and file paths
- **Answer:** **Rename everywhere, including implementation: `--subtask`, `targetSubtasks`, `perSubtask`, `subtaskId`, records, API payloads, prompts, UI and internal types** _(answered at 2026-12-23T15:47:31.448Z)_

## Q2: Should the implementation code-review ledgers (`data/04-implementation/*/ledger-*.json`, and `ledger.json` in the prompts) also be renamed to "findings ledger"?

- **Why code cannot answer:** The brief says "ledger" alone is unclear, but its rename table covers only the `02-ledger` files. The implementation ledgers appear in neither the rename list nor the keep list, so this is a naming preference.
- **Default:** Yes, use `findings-ledger-*.json` and "findings ledger" for the implementation ledgers too
- **Options:**
  - Yes, use `findings-ledger-*.json` and "findings ledger" for the implementation ledgers too
  - No, rename only the `02-ledger` files and their labels; keep the implementation ledger names
- **Answer:** **Yes, use `findings-ledger-*.json` and "findings ledger" for the implementation ledgers too** _(answered at 2026-12-23T15:47:31.448Z)_
