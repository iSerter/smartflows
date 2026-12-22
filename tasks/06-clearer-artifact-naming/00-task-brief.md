# Task Brief: Clearer Names for Artifacts and Concepts

## 1. Objective

Rename the artifacts and terms that are unclear or ambiguous, and use the new names everywhere: files, code, schemas, config, CLI, API, prompts, Web UI and docs.

SmartFlows has no users yet, so **breaking changes are acceptable**. Prefer one clean vocabulary over compatibility layers.

This is a rename. Workflow behavior should not change.

## 2. Why

- **"Plan suggestion"** sounds like a small tip. The document is a complete plan competing with others, so "plan proposal" is more accurate.
- **"Ledger"** alone does not say what is tracked. It records how each review finding and must-adopt idea was resolved.
- **"Task"** has two meanings: the whole piece of work (`tasks/<slug>/`) and one unit of its decomposition (`tasks/<slug>/tasks/`). "Task 04 has 37 tasks" is confusing for people and for agents reading the prompts.
- **Subtask filenames and IDs can disagree.** In `03-dev-server-github-automation`, `08-secure-session-cookie.md` contains `T09`, because the filename number comes from sort order rather than the ID.

## 3. Naming Decisions

### 3.1 Files

| Current | New |
|---|---|
| `01-plan-suggestion-NN.md` | `01-plan-proposal-NN.md` |
| `01-plan-suggestion-NN-review-NN.md` / `data/….json` | `01-plan-proposal-NN-review-NN.md` / `data/….json` |
| `02-ledger.md` / `data/02-ledger.json` | `02-findings-ledger.md` / `data/02-findings-ledger.json` |
| `tasks/<slug>/tasks/NN-<name>.md` | `tasks/<slug>/subtasks/TNN-<name>.md` |

The number in a subtask filename must come from its ID, so `T09` is always `T09-<name>.md`.

### 3.2 Terms and identifiers

| Current | New |
|---|---|
| suggestion | proposal |
| `smartflows suggest` | `smartflows propose` |
| `S01`, `S01-R01`, `S01-R01-F01` | `P01`, `P01-R01`, `P01-R01-F01` |
| `planning.suggestions` | `planning.proposals` |
| `reviewsPerSuggestion` | `reviewsPerProposal` |
| Task, when it means a decomposed unit | Subtask |
| `tasks` array in `03-task-graph.json` | `subtasks` |

Apply the same terms to related types, functions, manifest fields, API routes and payloads, events and UI labels. The plan should list the exact identifiers.

### 3.3 Names to keep

- `00-task-brief`, `00-clarifications`, `00-notes`, `02-master-plan`, `02-decision-summary`, `02-decisions` and `03-task-graph`.
- The stage prefixes: `00` inputs, `01` proposals, `02` master plan, `03` task graph.
- The top-level `tasks/` folder, the `tasksDir` setting, the `split` command and the `TNN` ID format.
- "Suggest" or "suggestion" where it is ordinary English and does not refer to a plan proposal.

## 4. Constraints

- No command aliases, dual-read schemas, config fallbacks or deprecation warnings for the old names.
- Update this repository's own `smartflows.json`.
- An outdated config should fail with a normal, readable validation error rather than being silently ignored.
- Keep unrelated refactoring out of this change.
- Run this after `05-adjust-task-decomposition` lands, because both change the decomposition prompt, schemas and split views.

## 5. Relevant Code

- `src/schemas/`: `artifacts.ts`, `config.ts`, `presets.ts`, `jsonSchemas.ts`, `wireTypes.ts`
- `src/engine/`: `workflows.ts`, `rubrics.ts`, `renderers.ts`, `state.ts`, `locks.ts`, `gitPolicy.ts`, `ledgerVerifier.ts`, `taskGraph.ts`
- `src/cli/bin.ts`, `src/server/app.ts`, `src/github/`
- `web/src/`, including `api.ts` and `model/docCatalog.ts`
- `schemas/smartflows.schema.json`, `smartflows.json`
- `README.md`, `docs/`, `.agents/skills/smartflows/SKILL.md`

## 6. Verification

- `pnpm typecheck && pnpm test && pnpm build` pass.
- A repository search finds no old names outside historical task documents and ordinary English usage. List any deliberate exceptions.
- Tests cover the new filenames, IDs and config keys, and subtask filenames matching their IDs when sort order and ID order differ.
- The lean PR `.gitignore` policy ignores the new intermediate filenames.
- A zero-token run with the fake provider completes the flow from brief to split and produces only new names.

## 7. Non-Goals

- Changing planning, review, approval or decomposition behavior.
- Renaming the product, presets, rubrics or stage numbers.
- Migrating, editing or supporting existing task folders. They use the old names and will be deleted after this task.
- Implementing any part of the Phase 3 execution engine.
