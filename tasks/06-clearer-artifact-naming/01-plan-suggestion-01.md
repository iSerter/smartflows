# Plan Proposal: Clearer Names for Artifacts and Concepts

## 1. Problem & Constraints

SmartFlows uses four unclear names: "suggestion", bare "ledger", "task" for a decomposed unit, and split filenames numbered by sort order. This plan replaces them everywhere in one breaking change. Per clarifications Q1 and Q2, that includes the implementation engine and its code-review ledgers.

**Fixed constraints**
- No aliases, dual reads, fallbacks or deprecation warnings.
- Workflow behavior does not change, apart from the three guards below.
- Existing task folders are neither migrated nor edited.
- The work starts from a tree that contains `05-adjust-task-decomposition`. `targetTasks`, `taskSizing.ts` and `TaskSizingNotice.tsx` are present at `32fabd1`, so that condition is met.

**Four findings that make this more than search and replace**

1. **Old config is silently ignored today.** `src/schemas/config.ts` uses plain `z.object`, which strips unknown keys.
   - After a bare rename, `planning.suggestions`, `synthesis.targetTasks` and `builder.perTask` would vanish without an error and defaults would apply.
   - `reviewsPerSuggestion` would fail only because its replacement is required.
2. **An old API body could start a full build.** `ImplementBodySchema` in `src/server/implementationRoutes.ts` also strips unknown keys. A stale `{ "taskId": "T03" }` would become `{}`, which means "build everything".
3. **IDs become filenames.** `SubtaskNode.id` is currently any non-empty string, and `renderSplitTaskFiles` sanitizes only the slug. Putting the raw ID in a path needs an ID format check.
4. **"Task" cannot be replaced blindly.** `implementTask`, `checkTask`, `commitTaskArtifacts`, `taskSlug` and `maxConcurrentIssueTasks` all refer to the whole task and must stay.

**Naming rule**

| Meaning | Name |
|---|---|
| Whole piece of work under `tasks/<slug>/` | task |
| One node of `03-task-graph.json` | subtask |
| Competing plan document | proposal (`PNN`) |
| Resolution record for findings and ideas | findings ledger |

## 2. Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `pad2`, `formatSuggestionId`, `parseSuggestionNumber` in `src/engine/utils.ts` | Single place for the `S` → `P` prefix change |
| `renderSplitTaskFiles` in `src/engine/renderers.ts` | Single place for split filenames |
| `ID_PREFIX`, `KINDS` and `classifyFile` in `implementation/records.ts` | Drive the implementation ledger filename and discovery |
| `recordId()` in `src/schemas/implementation.ts` | Validates the new `findings-ledger-NN` record ID |
| `ConfigValidationError` in `configLoader.ts` and `toIssues` in `implementationRoutes.ts` | Readable config errors |
| `schemas/smartflows.schema.json` | Already sets `additionalProperties: false`, so strict Zod objects match the published contract |
| Recursive parity test in `implementationConfig.test.ts` | Extend to `planning` |
| `locks.matrix.test.ts` | Proves the renamed command kinds keep the same conflict decisions |
| `wireTypes.test.ts` | Keeps engine and browser types aligned |
| `FakeProvider` lifecycle in `engine.test.ts`, and `gitPolicy.test.ts` | Base for the zero-token and gitignore tests |

TypeScript is the main rename tool. Changing the schemas first makes most missed references compile errors. Strings, `any`-typed Web UI code, prompts and docs need the search in section 6.

## 3. Proposed Architecture & Data Flow

### 3.1 Files after the change

```text
tasks/<slug>/
├── 01-plan-proposal-01.md
├── 01-plan-proposal-01-review-01.md
├── 02-findings-ledger.md
├── subtasks/T09-secure-session-cookie.md
└── data/
    ├── 01-plan-proposal-01-review-01.json
    ├── 02-findings-ledger.json
    ├── 03-task-graph.json                    # top-level key: subtasks
    └── 04-implementation/T09/findings-ledger-01.json
```

Staged conflict candidates become `.smartflows/staging/02-findings-ledger.<tag>.json`.

### 3.2 Proposal identifiers

| Current | New |
|---|---|
| `SuggestionReviewArtifact(Schema)` | `ProposalReviewArtifact(Schema)` |
| `SuggestionManifestRecord(Schema)`, `SuggestionReviewManifestRecord(Schema)` | `ProposalManifestRecord(Schema)`, `ProposalReviewManifestRecord(Schema)` |
| `SuggestionsSlotSchema` | `ProposalsSlotSchema` |
| `SUGGESTION_REVIEW_OUTPUT_JSON_SCHEMA` | `PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA` |
| Manifest and API `suggestions`, `suggestionReviews` | `proposals`, `proposalReviews` |
| `suggestionId`, `targetSuggestionId`, `siblingSuggestionIds`, `sourceSuggestionId` | `proposalId`, `targetProposalId`, `siblingProposalIds`, `sourceProposalId` |
| `activeSuggestionCount`, `inactiveSuggestionCount`, `suggestionReviewCount` | `activeProposalCount`, `inactiveProposalCount`, `proposalReviewCount` |
| `suggestionsCreated`, `createdSuggestionIds` | `proposalsCreated`, `createdProposalIds` |
| `runSuggest`, `setSuggestionStatus`, `runCrossReviewsForSuggestions` | `runPropose`, `setProposalStatus`, `runCrossReviewsForProposals` |
| `formatSuggestionId`, `parseSuggestionNumber` | `formatProposalId`, `parseProposalNumber` |
| `buildPlanSuggestionPrompt`, `buildSuggestionReviewPrompt`, `renderSuggestionReviewMarkdown` | `buildPlanProposalPrompt`, `buildProposalReviewPrompt`, `renderProposalReviewMarkdown` |
| Command kinds `suggest`, `review-suggestion` | `propose`, `review-proposal` |
| CLI and API `archive-suggestion`; API `restore-suggestion` | `archive-proposal`; `restore-proposal` |
| Agent run label `suggest:<id>` | `propose:<id>` |
| `SuggestSheet`, `suggestionStatus`, document keys `sug:` and `srev:` | `ProposeSheet`, `proposalStatus`, `prop:` and `prev:` |

`reviewsPerPlan` stays because "plan" is accurate there.

### 3.3 Findings ledger identifiers

One rule covers every case: exported symbols, persisted fields and visible labels say "findings ledger". A local variable may still be called `ledger`.

| Current | New |
|---|---|
| `LedgerArtifact`, `LedgerEntry`, `LedgerResolution` and schemas | `FindingsLedgerArtifact`, `FindingsLedgerEntry`, `FindingsLedgerResolution` |
| `PlanLedgerResolutionSchema`, `CodeLedgerResolutionSchema` | `PlanFindingsLedgerResolutionSchema`, `CodeFindingsLedgerResolutionSchema` |
| `CodeLedgerArtifact`, `CodeLedgerEntry`, `verifyCodeLedger` | `CodeFindingsLedgerArtifact`, `CodeFindingsLedgerEntry`, `verifyCodeFindingsLedger` |
| `ledgerVerifier.ts`, `LedgerVerifier`, `verifyLedger`, `docs/dev-guide/LedgerVerifier.md` | `findingsLedgerVerifier.ts`, `FindingsLedgerVerifier`, `verifyFindingsLedger`, `FindingsLedgerVerifier.md` |
| `ledgerPath`, `candidateLedgerPath`, `ledgerCheck`, `ledgerMarkdown`, API `records.ledger` | `findingsLedgerPath`, `candidateFindingsLedgerPath`, `findingsLedgerCheck`, `findingsLedgerMarkdown`, `records.findingsLedger` |
| Builder report and API `ledgerEntries` | `findingsLedgerEntries` |
| Record kind `ledger`, ID prefix `ledger-` | `findings-ledger`, `findings-ledger-` |
| Build cause `ledger-retry`, escalation source `ledger` | `findings-ledger-retry`, `findings-ledger` |
| Prompt context file `ledger.json` | `findings-ledger.json` |
| UI label "Adoption Ledger" | "Findings Ledger" |

`renderLedgerMarkdown` becomes `renderFindingsLedgerMarkdown`, and its headings use the new term.

### 3.4 Subtask identifiers

| Current | New |
|---|---|
| `TaskNode(Schema)`, `TASK_NODE_JSON_SCHEMA` | `SubtaskNode(Schema)`, `SUBTASK_NODE_JSON_SCHEMA` |
| `tasks` in the graph, split output and implementation state | `subtasks` |
| `earlierTaskId`, `laterTaskId` | `earlierSubtaskId`, `laterSubtaskId` |
| `renderedTaskPaths`, API `documents.splitTasks` | `renderedSubtaskPaths`, `documents.subtasks` |
| `renderSplitTaskFiles` | `renderSubtaskFiles` |
| `taskId`, `taskIds`, `readyTaskIds`, `landedTaskIds` | `subtaskId`, `subtaskIds`, `readySubtaskIds`, `landedSubtaskIds` |
| `frozenTaskIds`, `retainedTaskIds` | `frozenSubtaskIds`, `retainedSubtaskIds` |
| `taskSpecSha256`, `computeTaskSpecSha256`, `buildTaskSpecHashInput` | `subtaskSpecSha256`, `computeSubtaskSpecSha256`, `buildSubtaskSpecHashInput` |
| `targetTasks`, `TargetTasks`, `DEFAULT_TARGET_TASKS` | `targetSubtasks`, `TargetSubtasks`, `DEFAULT_TARGET_SUBTASKS` |
| `builder.perTask` | `builder.perSubtask` |
| `taskSizing.ts`, `describeTaskSizing`, `taskCount` | `subtaskSizing.ts`, `describeSubtaskSizing`, `subtaskCount` |
| `taskRunner.ts`, `createTaskRunner`, `TaskRunRequest`, `TaskRunOutcome` | `subtaskRunner.ts`, `createSubtaskRunner`, `SubtaskRunRequest`, `SubtaskRunOutcome` |
| `selectTasks`, `TaskSelection`, `collectLandedTaskIds` | `selectSubtasks`, `SubtaskSelection`, `collectLandedSubtaskIds` |
| `ImplementationTaskState(Wire)` | `ImplementationSubtaskState(Wire)` |
| `kind: 'task'` on checks, landings and work items | `kind: 'subtask'` |
| `--task` on `implement`, `check` and `ack-protected-paths` | `--subtask` |
| `GET …/implementation/diff?task=` | `?subtask=` |
| Commit trailer `SmartFlows-Task` | `SmartFlows-Subtask` |
| Prompt context file `task-spec.md` | `subtask-spec.md` |
| `TaskDagView`, `WaveTaskCard`, `TaskDiffSheet`, `TaskSizingNotice` | `SubtaskDagView`, `WaveSubtaskCard`, `SubtaskDiffSheet`, `SubtaskSizingNotice` |
| Document key `task:<path>`, group `tasks`, action `run-task` | `subtask:<path>`, `subtasks`, `run-subtask` |
| "Task DAG" in prompts, UI and docs | "Subtask DAG" |

**Names that stay**
- `03-task-graph.json`, `TaskGraphArtifact`, `manifest.taskGraph` and `taskGraph.ts`, because the brief keeps the artifact name.
- Whole-task names: `TaskManifest`, `EvaluatedTaskState`, `TaskWorkspace`, `taskSlug`, `task-updated`, `task.lock`, `taskWorktrees.ts`, `implementTask`, `checkTask`, `commitTaskArtifacts`, `/api/tasks` and `maxConcurrentIssueTasks`.

### 3.5 Subtask filenames

`renderSubtaskFiles` keeps its wave-then-ID output order. Only the name changes:

```ts
const fileName = `${subtask.id}-${cleanSlug}.md`
return { relativePath: `subtasks/${fileName}`, content }
```

- Add `SubtaskIdSchema = z.string().regex(/^T\d{2,}$/)` and use it for `SubtaskNodeSchema.id`. Duplicate IDs are already rejected, so filenames are unique.
- `runSplit` clears and recreates `subtasks/`. It does not look for or remove an old nested `tasks/` folder.
- `SubtaskDagView.findSpecKey` currently matches a slug substring first, so `api` can match `api-routes`. Replace it with an exact match on the `subtasks/<id>-` prefix.

### 3.6 Config failure

1. Make these objects strict: the partial and full planning schemas, `CrossReviewSlotSchema`, `SynthesisSlotSchema` and `ImplementationBuilderSchema`. They are the direct parents of all four renamed keys.
2. In `loadProjectConfig` and `saveProjectConfig`, convert `ZodError` into `ConfigValidationError`. Today the CLI prints Zod's raw JSON.
3. Move `toIssues` to a shared module, so `configLoader` does not import from the server.

```text
Error: Invalid configuration: planning: Unrecognized key(s) in object: 'suggestions'
```

This is ordinary validation. It has no special knowledge of old names.

`SettingsView` already prefers structured `issues` from `PUT /api/config`. `GET /api/config` should return them too.

This repository's `smartflows.json` contains only `$schema`, `version` and `preset`. It uses none of the renamed keys, so no content edit is needed. A test should load it to prove that it stays valid.

### 3.7 Implementation API

Merge each `implement`, `check` and `ack-protected-paths` body schema with `TargetSchema`, then make the result strict. An old `taskId` then returns 400 before any work starts. First confirm the exact fields sent by `implementCommands.ts`, `serverClient.ts` and `web/src/api.ts`, so that no current client is rejected.

### 3.8 Order of work

Everything lands as one change, because intermediate states are not usable.

1. Schemas, wire types, JSON Schemas, presets and config strictness.
2. Planning engine: utilities, prompts, renderers, locks, state, workflows and gitignore policy.
3. Implementation engine: records, runner, scheduler, landing, trailers and prompts.
4. CLI, server and GitHub sync and rendering.
5. Web UI, including URL document keys.
6. README, guides, `SKILL.md` and the example tree in `weak-planning-problem.md`.
7. Tests, updated alongside each step, then the repository search.

Use `git mv` for file renames so history remains traceable.

## 4. Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| ID order differs from wave order | The filename uses the ID. The Web UI list keeps wave order. |
| More than 99 subtasks | `T100` passes `^T\d{2,}$`. Sorting is unchanged. |
| Decomposer returns `T1` or `task-1` | The split fails with a clear schema error. Previously it could succeed, but it broke the documented `TNN` format. |
| Trailer renamed in only some places | Crash recovery would find no landings. Change `TRAILER_LINE`, `commitTree` and `listTrailerCommits` together. |
| `findings-ledger-01.json` discovery | `classifyFile` uses anchored patterns, so it cannot be mistaken for another record kind. |
| Prompt and output schema use different names | Structured output would fail. Update each prompt with its JSON Schema and Zod schema. |
| Old manifest opened by the new version | `proposals` defaults to `[]`, so the task looks empty. This is unsupported and accepted. |
| Old Web UI bookmark with `sug:S01` | The key is unknown, so the workspace must fall back to its default document. |
| In-flight implementation branch with old trailers | It cannot be recovered by the new version. Finish or discard it first. |
| Running server during the upgrade | An old server rejects or misreads new actions. Restart it after installing. |

**Bootstrap risk:** this task's own folder uses the old names. The build that creates this change must stay in use until task 06 is finished. Do not run the new CLI against `tasks/06-clearer-artifact-naming`.

## 5. Security & Policy Guardrails

- **Path safety:** `SubtaskIdSchema` rejects separators and `..` before an agent-written ID reaches a file path. Slug sanitization stays.
- **No accidental builds:** strict implementation bodies stop an outdated client from widening a single-subtask request to the whole graph.
- **Trailer forgery:** `commitTree` strips SmartFlows trailers from agent-written text. The pattern must cover `SmartFlows-Subtask`, with a test that a forged one is removed.
- **Blind isolation:** snapshot allowlists in `workflows.ts` name exact files. Update them to `02-findings-ledger` and proposal paths without widening them.
- **Lean PR policy:** the ignore patterns become:

```gitignore
01-plan-proposal-*.md
data/01-plan-proposal-*-review-*.json
data/04-implementation/*/findings-ledger-*.json
```

`02-findings-ledger.*` and `subtasks/` stay tracked, as their predecessors are today.

- Approval, read-only planning, sandbox, credential and egress rules do not change.

## 6. Verification Strategy

### Automated tests

| Area | Assertion |
|---|---|
| Filenames | With `T09` in wave 1 and `T02` in wave 2, the files are `T09-<name>.md` and `T02-<name>.md`, and each heading has the same ID |
| Subtask IDs | `T09` and `T100` pass. `T1`, `../T01` and `S01` fail |
| Proposal IDs | `P01`, `P01-R01` and `P01-R01-F01` flow through review, findings ledger and state |
| Config | Each of the four old keys fails with its path and key name. The message is not raw JSON |
| Config parity | The recursive Zod and JSON Schema comparison also covers `planning` |
| Lock matrix | The decision strings are identical before and after |
| Git policy | `git check-ignore` matches the new intermediate files, but not `02-findings-ledger.md` or `subtasks/T01-x.md` |
| API | An old `taskId` body returns 400 and starts no run. `subtaskId` works |
| Recovery | Landing records rebuild from `SmartFlows-Subtask` trailers |
| Web | Catalog keys, archive and restore, and exact spec lookup for overlapping slugs |

### Zero-token flow

Extend the `FakeProvider` lifecycle test from brief to split. At the end, walk every generated file outside `.smartflows/logs`:
- No path contains `suggestion`, `02-ledger` or a nested `tasks/` folder.
- The JSON keys contain none of the old names.
- The expected new files exist.

The existing implementation scenario test covers `findings-ledger-NN.json` and the new trailer.

### Repository search

```bash
rg -n -i 'suggest' --glob '!tasks/**' --glob '!pnpm-lock.yaml'
rg -n -i 'ledger' --glob '!tasks/**' | rg -v -i 'findings[-_ ]?ledger'
rg -n '\bS[0-9]{2}\b|SNN|SXX' --glob '!tasks/**'
rg -n 'targetTasks|perTask|[tT]askIds?\b|TaskNode|renderedTaskPaths|--task\b|SmartFlows-Task|tasks/NN' --glob '!tasks/**'
```

Then review the remaining uses of "task" in prompts, CLI help, UI text and docs by hand, because a search cannot tell the two meanings apart.

**Expected exceptions**
- `suggestedFix`, "Suggested fix" and "suggested next command", which are ordinary English.
- `closestSuggestion` and `onHeadingMissing(…, suggestion)`, which suggest a heading.
- `suggestMilestones`, and "suggestions, not decisions" in `escalation.ts`.
- Local variables named `ledger`.
- Old names used as rejected input in negative tests.

### Final gate

Run `pnpm typecheck && pnpm test && pnpm build`. Then open one fake-provider task in the Web UI and check the proposal tabs, Findings Ledger, Subtask DAG and Settings. The Web UI has several `any`-typed reads that the compiler cannot check, such as `NewTaskSheet`, `ReviewSheet` and `PlanningTab`.

## 7. Explicit Non-Goals

- Changing how planning, review, approval, decomposition, scheduling or landing works.
- Migrating, editing, reading or cleaning up existing task folders, records, branches or bookmarks.
- Adding aliases, old-name hints in errors, or a config version bump.
- Making the entire config tree strict. Only the parents of renamed keys change here.
- Renaming the product, presets, rubrics, stage numbers, `split`, `tasksDir` or the top-level `tasks/` folder.
- Renaming `03-task-graph` or whole-task identifiers.
- Changing `TNN` allocation, sort order, sizing targets or overlap serialization.
- Adding Phase 3 features or doing unrelated refactoring.
