# Master Plan: Clearer Names for Artifacts and Concepts

## Problem & Constraints

SmartFlows has four naming problems:

1. **"Plan suggestion"** describes a complete competing plan as if it were a tip.
2. **"Ledger"** does not say what it tracks.
3. **"Task"** means both the whole piece of work and one unit of its decomposition.
4. **Split filenames** are numbered by sort position, so `08-secure-session-cookie.md` can contain `T09`.

This plan replaces those names everywhere in one breaking change. Per clarifications Q1 and Q2, that includes the implementation engine and its code-review ledgers.

### Vocabulary rule

| Meaning | Name |
|---|---|
| Whole piece of work under `tasks/<slug>/` | task |
| One node of `03-task-graph.json` | subtask (`TNN`) |
| Competing plan document | proposal (`PNN`) |
| Record of how findings and must-adopt ideas were resolved | findings ledger |

### Fixed constraints

- No aliases, dual reads, config fallbacks, deprecation warnings or special hints for old names.
- Existing task folders are not migrated, edited or supported.
- `05-adjust-task-decomposition` must be in the base. It is: `targetTasks`, `taskSizing.ts` and `TaskSizingNotice.tsx` exist at `32fabd1`.
- Workflow behavior does not change, except for the deliberate guards below.

### Deliberate behavior changes

A plain rename would leave these gaps open:

| Guard | Why the rename needs it |
|---|---|
| All config objects reject unknown keys | Zod strips unknown keys today, so an old `planning.suggestions` would silently become preset defaults |
| Config errors are readable | `loadProjectConfig` throws a raw `ZodError`, which the CLI prints as JSON |
| Implementation action and preview bodies reject unknown fields | A stale `{ "taskId": "T03" }` would become `{}`, which means "build everything" |
| Subtask IDs must match `TNN` | The ID becomes part of a file path |
| The Web UI finds specs by exact ID prefix | The current slug substring match can open the wrong spec |

## Existing Repo Primitives to Reuse

| Primitive | Use |
|---|---|
| `pad2`, `formatSuggestionId`, `parseSuggestionNumber` in `src/engine/utils.ts` | Single place for the `S` to `P` change |
| `renderSplitTaskFiles` in `src/engine/renderers.ts` | Single place for subtask filenames |
| `KINDS`, `ID_PREFIX` and `classifyFile` in `implementation/records.ts` | Drive the implementation ledger filename and its discovery |
| `recordId()` in `src/schemas/implementation.ts` | Validates `findings-ledger-NN` |
| `ConfigValidationError` in `configLoader.ts`, `toIssues` in `implementationRoutes.ts` | Readable config errors |
| `apiFetch` in `web/src/api.ts` | Already turns a 400 with `issues` into the browser's `ConfigValidationError` |
| `schemas/smartflows.schema.json` | Already sets `additionalProperties: false` on fixed-shape objects |
| Recursive parity test in `implementationConfig.test.ts` | Extended beyond `implementation` |
| `COMMAND_CONFLICT_MATRIX` and `locks.matrix.test.ts` | Exhaustive types and proof that lock decisions are unchanged |
| `wireTypes.test.ts` | Keeps engine and browser types aligned |
| `FakeProvider` tests in `engine.test.ts` and `scenarios.e2e.test.ts` | Zero-token flows |

TypeScript is the main rename tool. Changing schemas and wire types first turns most missed references into compile errors. Strings, prompts, docs and `any`-typed Web UI code need the residual search.

## Proposed Architecture & Data Flow

### Artifact files and layout

```text
tasks/<slug>/
├── 01-plan-proposal-01.md
├── 01-plan-proposal-01-review-01.md
├── 02-findings-ledger.md
├── subtasks/T09-secure-session-cookie.md
└── data/
    ├── 01-plan-proposal-01-review-01.json
    ├── 02-findings-ledger.json
    ├── 03-task-graph.json                      # top-level key: subtasks
    └── 04-implementation/T09/findings-ledger-01.json
```

| Other path | New name |
|---|---|
| `.smartflows/staging/02-ledger.candidate-vNN.json` | `.smartflows/staging/02-findings-ledger.candidate-vNN.json` |
| Sandbox context `task-spec.md`, `ledger.json` | `subtask-spec.md`, `findings-ledger.json` |

### Proposal identifiers

| Current | New |
|---|---|
| `S01`, `S01-R01`, `S01-R01-F01`, `S01-R01-A01` | `P01`, `P01-R01`, `P01-R01-F01`, `P01-R01-A01` |
| `formatSuggestionId`, `parseSuggestionNumber` | `formatProposalId`, `parseProposalNumber` |
| `buildPlanSuggestionPrompt`, `buildSuggestionReviewPrompt` | `buildPlanProposalPrompt`, `buildProposalReviewPrompt` |
| `renderSuggestionReviewMarkdown` | `renderProposalReviewMarkdown` |
| `runSuggest`, `setSuggestionStatus`, `runCrossReviewsForSuggestions` | `runPropose`, `setProposalStatus`, `runCrossReviewsForProposals` |
| `suggestionsCreated`, `createdSuggestionIds` | `proposalsCreated`, `createdProposalIds` |
| `activeSuggestionCount`, `inactiveSuggestionCount`, `suggestionReviewCount` | `activeProposalCount`, `inactiveProposalCount`, `proposalReviewCount` |
| Command kinds `suggest`, `review-suggestion` | `propose`, `review-proposal` |
| Run labels `suggest:<id>`, `suggest:<id>:heading-retry` | `propose:<id>`, `propose:<id>:heading-retry` |

`reviewsPerPlan` stays, because "plan" is accurate there.

### Findings ledger identifiers

Exported symbols, persisted fields and visible labels say "findings ledger". A local variable may still be called `ledger`.

| Current | New |
|---|---|
| `ledgerVerifier.ts` and `ledgerVerifier.code.test.ts` | `findingsLedgerVerifier.ts` and `findingsLedgerVerifier.code.test.ts` |
| `verifyLedger`, `LedgerVerificationResult`, `LedgerVerificationViolation` | `verifyFindingsLedger`, `FindingsLedgerVerificationResult`, `FindingsLedgerVerificationViolation` |
| `CodeLedgerTarget`, `mergeCarriedForwardLedgerEntries` | `CodeFindingsLedgerTarget`, `mergeCarriedForwardFindingsLedgerEntries` |
| `verifyCodeLedger`, `VerifyCodeLedgerInput`, `CodeLedgerOutcome` | `verifyCodeFindingsLedger`, `VerifyCodeFindingsLedgerInput`, `CodeFindingsLedgerOutcome` |
| `escalationFromLedgerEntries` | `escalationFromFindingsLedgerEntries` |
| `renderLedgerMarkdown` | `renderFindingsLedgerMarkdown` |
| `masterPlanState.ledgerCheck` | `masterPlanState.findingsLedgerCheck` |
| Default label `02-ledger.json` | `02-findings-ledger.json` |
| "LedgerVerifier" in comments, errors, UI and docs (not a symbol) | "FindingsLedgerVerifier" |
| "Adoption Ledger", "Adoption & Resolution Ledger" | "Findings Ledger" |

### Subtask identifiers

| Current | New |
|---|---|
| `renderSplitTaskFiles` | `renderSubtaskFiles` |
| `frozenTaskIds`, `retainedTaskIds`, `landedTaskIds` | `frozenSubtaskIds`, `retainedSubtaskIds`, `landedSubtaskIds` |
| `indexTasksOrThrow` | `indexSubtasksOrThrow` |
| `taskSizing.ts`, `TargetTasks`, `DEFAULT_TARGET_TASKS` | `subtaskSizing.ts`, `TargetSubtasks`, `DEFAULT_TARGET_SUBTASKS` |
| `TaskSizingNotice`, `describeTaskSizing`, `formatTaskSizingNotice`, `taskCount` | `SubtaskSizingNotice`, `describeSubtaskSizing`, `formatSubtaskSizingNotice`, `subtaskCount` |
| `taskRunner.ts`, `createTaskRunner`, `CreateTaskRunnerOptions`, `TaskRunner` | `subtaskRunner.ts`, `createSubtaskRunner`, `CreateSubtaskRunnerOptions`, `SubtaskRunner` |
| `TaskRunRequest`, `TaskRunOutcome` | `SubtaskRunRequest`, `SubtaskRunOutcome` |
| `selectTasks`, `TaskSelection`, `collectLandedTaskIds` | `selectSubtasks`, `SubtaskSelection`, `collectLandedSubtaskIds` |
| `computeTaskSpecSha256`, `buildTaskSpecHashInput` | `computeSubtaskSpecSha256`, `buildSubtaskSpecHashInput` |
| `ImplementationTaskState` | `ImplementationSubtaskState` |

**Names that stay**

- **The graph artifact:** `03-task-graph.json`, `TaskGraphArtifact`, `manifest.taskGraph`, `taskGraph.ts` and `buildSplitTaskGraphPrompt`.
- **Whole-task names:** `TaskManifest`, `EvaluatedTaskState`, `TaskWorkspace`, `taskSlug`, `task-updated`, `task.lock`, `taskWorktrees.ts`, `implementTask`, `checkTask`, `commitTaskArtifacts`, `/api/tasks` and `maxConcurrentIssueTasks`.

### Persisted and wire field inventory

| File | Current | New |
|---|---|---|
| `src/schemas/findings.ts` | `sourceSuggestionId`, `competingPositions[].suggestionId` | `sourceProposalId`, `competingPositions[].proposalId` |
| `src/schemas/artifacts.ts` | `SuggestionReviewArtifact(Schema)` with `targetSuggestionId`, `siblingSuggestionIds` | `ProposalReviewArtifact(Schema)` with `targetProposalId`, `siblingProposalIds` |
| | `SuggestionManifestRecord(Schema)`, `SuggestionReviewManifestRecord(Schema)` | `ProposalManifestRecord(Schema)`, `ProposalReviewManifestRecord(Schema)` |
| | `TaskManifest.suggestions`, `.suggestionReviews` | `.proposals`, `.proposalReviews` |
| | `ledgerPath`, `candidateLedgerPath` | `findingsLedgerPath`, `candidateFindingsLedgerPath` |
| | `LedgerArtifact`, `LedgerEntry`, `LedgerResolution` and schemas | `FindingsLedgerArtifact`, `FindingsLedgerEntry`, `FindingsLedgerResolution` and schemas |
| | `PlanLedgerResolutionSchema`, `CodeLedgerResolutionSchema` | `PlanFindingsLedgerResolutionSchema`, `CodeFindingsLedgerResolutionSchema` |
| | `TaskNode(Schema)`, graph `tasks` | `SubtaskNode(Schema)`, graph `subtasks` |
| | `earlierTaskId`, `laterTaskId`, `sizing.targetTasks` | `earlierSubtaskId`, `laterSubtaskId`, `sizing.targetSubtasks` |
| | `taskGraph.renderedTaskPaths` | `taskGraph.renderedSubtaskPaths` |
| `src/schemas/jsonSchemas.ts` | `SUGGESTION_REVIEW_OUTPUT_JSON_SCHEMA`, `TASK_NODE_JSON_SCHEMA` | `PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA`, `SUBTASK_NODE_JSON_SCHEMA` |
| | `tasks` in `TASK_GRAPH_OUTPUT_JSON_SCHEMA`; `ledgerEntries` in the builder report | `subtasks`; `findingsLedgerEntries` |
| `src/schemas/implementation.ts` | `CodeLedgerArtifact(Schema)`, `CodeLedgerEntry(Schema)` | `CodeFindingsLedgerArtifact(Schema)`, `CodeFindingsLedgerEntry(Schema)` |
| | Record kind `ledger`, prefix `ledger-` | `findings-ledger`, `findings-ledger-` |
| | Run record `selection.taskId`; acknowledgement decision `taskId` | `selection.subtaskId`; `subtaskId` |
| | `BuilderReport.ledgerEntries`, build cause `ledger-retry` | `findingsLedgerEntries`, `findings-ledger-retry` |
| | `taskSpecSha256` on builds and landings | `subtaskSpecSha256` |
| | `kind: 'task'` on checks and landings | `kind: 'subtask'` |
| | `WaveGateRecord.taskIds` | `subtaskIds` |
| | `EscalationRecord.source.kind: 'ledger'` | `'findings-ledger'` |
| `implementation/contracts.ts` | `taskId` options, `WorkItem.kind: 'task'` | `subtaskId`, `'subtask'` |
| `src/schemas/wireTypes.ts` | `ImplementationTaskStateWire`, `tasks`, `taskId`, `taskIds`, `readyTaskIds`, `landedTaskIds` | `ImplementationSubtaskStateWire`, `subtasks`, `subtaskId`, `subtaskIds`, `readySubtaskIds`, `landedSubtaskIds` |

### Subtask IDs and filenames

`renderSubtaskFiles` keeps its wave-then-ID order. Only the name changes:

```ts
relativePath: `subtasks/${subtask.id}-${cleanSlug}.md`
```

The `TNN` format is enforced in two places:

- **Zod:** `SubtaskIdSchema = z.string().regex(/^T\d{2,}$/)`, used by `SubtaskNodeSchema.id`. This is the authority.
- **Output JSON Schema:** `pattern: '^T[0-9]{2,}$'` on `SUBTASK_NODE_JSON_SCHEMA.properties.id`, so the decomposer is told the format before it answers. The prompt states it too.

The current output schemas do not use `pattern`, so confirm that each supported decomposer CLI accepts it before merging.

Existing slug sanitization and duplicate-ID rejection stay. `runSplit` clears and rewrites `subtasks/` under the task lock and ignores any old nested `tasks/` folder.

### Configuration keys and strictness

| Current | New |
|---|---|
| `planning.suggestions`, `SuggestionsSlotSchema` | `planning.proposals`, `ProposalsSlotSchema` |
| `planning.crossReview.reviewsPerSuggestion` | `planning.crossReview.reviewsPerProposal` |
| `planning.synthesis.targetTasks`, `TargetTasksSchema` | `planning.synthesis.targetSubtasks`, `TargetSubtasksSchema` |
| `implementation.builder.perTask` | `implementation.builder.perSubtask` |

**Every fixed-shape object schema in `config.ts` becomes strict.** The reviews disagreed on this. Making only the direct parents strict would catch the four old keys in their documented places, but a misplaced one, such as a top-level `suggestions`, would still vanish. The published JSON Schema already forbids unknown keys, so full strictness makes the runtime match the existing contract.

Implementation details:

- Put `.strict()` on `TargetSubtasksSchema` before `.refine()`, because `ZodEffects` has no `.strict()`.
- Add it to base schemas. In Zod 3, `.partial()` and `.extend()` keep the setting.
- Maps with free keys (`agents`, `fallbacks`, `perWave`, `perSubtask`) stay open, but their object values are strict.
- `EffectiveSmartFlowsConfigSchema` is strict too, which also validates the built-in presets.
- `settingsModel.ts` must not write transient or old keys when saving.

This repository's `smartflows.json` contains only `$schema`, `version` and `preset`, so it needs no content edit. A test loads it to prove that it stays valid.

### Readable configuration errors

1. Move `toIssues` to a shared module, such as `src/schemas/zodIssues.ts`, so the config loader does not import from the server.
2. Convert `ZodError` to `ConfigValidationError` in `loadProjectConfig` and `saveProjectConfig`, covering both the raw parse and `resolveEffectiveConfig`.
3. For root-level issues, omit the empty path prefix from the message.
4. Return `issues` from `GET /api/config`, as `PUT` already does, and remove the now redundant conversion in `PUT`.
5. In `SettingsView.loadConfigAndPresets`, set `serverIssues` when a `ConfigValidationError` is caught, and clear it after a successful load.

```text
Error: Invalid configuration: planning: Unrecognized key(s) in object: 'suggestions'
```

### CLI and HTTP API

| Current | New |
|---|---|
| `smartflows suggest`, `archive-suggestion` | `smartflows propose`, `archive-proposal` |
| `review --target S01` | `review --target P01` |
| `--task` on `implement`, `check`, `ack-protected-paths` | `--subtask` |
| Actions `suggest`, `archive-suggestion`, `restore-suggestion`; body `suggestionId` | `propose`, `archive-proposal`, `restore-proposal`; `proposalId` |
| Preview action `suggest`; body `taskId` | `propose`; `subtaskId` |
| `documents.suggestions`, `.suggestionReviews`, `.splitTasks`, `.ledgerMarkdown` | `.proposals`, `.proposalReviews`, `.subtasks`, `.findingsLedgerMarkdown` |
| `records.ledger` | `records.findingsLedger` |
| `GET …/implementation/diff?task=` and response `taskId` | `?subtask=` and `subtaskId` |

GitHub comments and status text use "subtasks landed" and "findings ledger". Generated next-step commands in `nextCommand` must print `--subtask`.

### Strict implementation request bodies

**Actions.** `implement`, `check` and `ack-protected-paths` currently parse one body with two schemas. Merge each body schema with `TargetSchema` (`projectId`, `repoRoot`, `wait`), make the result strict and parse once. Strip the target fields before passing options to the engine. An old `taskId` then returns 400 before any work starts.

**Preview.** Add a strict `PreviewRequestSchema` for `POST /api/tasks/:slug/preview` and parse the whole body with it, before resolving config. Allowed fields:

- `slug`, `projectId`, `action`, `preset`
- `agents`, `reviewsPerPlan`, `autoReview`, `skipInitialSynthesis`
- `wave`, `subtaskId`, `builder`

`slug` must be allowed because `previewBatchApi` serializes all its parameters, including `slug`, into the body. Omitting it would break every current preview. `action` is an enum with the new names, so `suggest` returns 400.

`loadImplementationPreview` then receives already validated options instead of `unknown`.

### Commit trailer

Rename `SmartFlows-Task` to `SmartFlows-Subtask` in `gitPlumbing.ts` as one coupled change:

| Place | Role |
|---|---|
| `TRAILER_LINE` | Strips forged trailers from agent text |
| `commitTree` | Writes the trailer |
| `listTrailerCommits` | Reads it for landing recovery |

`SmartFlows-Build` and `SmartFlows-Spec` keep their names. The value is a scope ID, so wave-fix commits still carry `W<N>`. Document that next to the writer.

Update the trailer assertions in the `gitPlumbing`, `landing`, `artifactCommit`, `taskRunner` and `recovery.e2e` tests.

### Prompts and test fixtures

Each prompt changes together with its JSON Schema and Zod schema. Otherwise structured output would fail.

`FakeProvider` fixtures select answers with `promptIncludes`, such as `authoring Plan Suggestion` and ``conducting Cross-Review `S01-R01` ``. The compiler cannot detect a mismatch, so update them in the same step as `rubrics.ts` and `implementation/prompts.ts`. This affects `engine.test.ts`, `worktreeFacade.test.ts`, `githubAutomation.e2e.test.ts`, `prompts.test.ts` and the GitHub intake tests.

### Web UI

| Current | New |
|---|---|
| `SuggestSheet` | `ProposeSheet` |
| `TaskDagView`, `WaveTaskCard`, `TaskDiffSheet`, `TaskSizingNotice` | `SubtaskDagView`, `WaveSubtaskCard`, `SubtaskDiffSheet`, `SubtaskSizingNotice` |
| Document keys `sug:`, `srev:`, `ledger`, `task:<path>` | `prop:`, `prev:`, `findings-ledger`, `subtask:<path>` |
| Quick compare `s01-vs-s02` | `p01-vs-p02` |
| Group `tasks`, `splitTaskItems` | `subtasks`, `subtaskItems` |
| `suggestionId`, `suggestionStatus` | `proposalId`, `proposalStatus` |
| Actions `run-task`, `view-task-dag` | `run-subtask`, `view-subtask-dag` |
| `editTargetTasks`, `CodeLedgerEntryDto` | `editTargetSubtasks`, `CodeFindingsLedgerEntryDto` |
| "Task DAG", "N tasks" for decomposed units | "Subtask DAG", "N subtasks" |

Files that are easy to miss: `ProvenancePopover.tsx` ("Adoption ledger"), `ReaderCanvas.tsx`, `MasterSheet.tsx`, `BatchPreviewBox.tsx`, `ApproveSheet.tsx`, and the `S01` default in `ReviewSheet.tsx`.

### Subtask spec lookup

`findSpecKey` currently tries a slug substring first, so `api` can open the spec of `api-routes`. Replace both attempts with one exact match on the path prefix `subtasks/<id>-`, and return the `subtask:<path>` key. Put the lookup in a small pure function so that it can be tested without rendering.

### Documentation

- Rename `docs/dev-guide/LedgerVerifier.md` to `FindingsLedgerVerifier.md` and fix links to it.
- Update `README.md`, `.agents/skills/smartflows/SKILL.md`, `architecture.md`, `quickstart.md`, `implementation-factory.md`, `github-automation.md` where needed, and the example names in `weak-planning-problem.md`.

### Order of work

Everything lands as one change, because intermediate states are not usable.

1. Schemas, wire types, JSON Schemas, presets, config strictness and errors.
2. Planning engine: utilities, prompts with their fixtures, renderers, locks, state, workflows and gitignore policy.
3. Implementation engine: records, runner, scheduler, landing, trailers and prompts with their fixtures.
4. CLI, server and GitHub integration.
5. Web UI.
6. Documentation and skill.
7. Residual search and final gate.

Tests change with the code they cover. Use `git mv` for file renames.

## Edge Cases & Failure Modes

| Case | Handling |
|---|---|
| ID order differs from wave order | The filename uses the ID. The list keeps wave order. |
| More than 99 subtasks | `T100` is valid. Existing sorting stays, so it may be listed before `T11`. The filename is still correct. |
| Decomposer returns `T1` or `task-1` | The split fails with a schema error before files are written. Previously this could succeed. |
| Crash while writing `subtasks/` | The folder can be incomplete, as today. The lock prevents concurrent writers but does not make the replacement atomic. Run `split` again. |
| Trailer renamed in only one place | Recovery would find no landings or forgery stripping would fail. The coupled change and tests prevent this. |
| Old key in `reviewsPerSuggestion`'s place | The error lists both the unknown key and the missing required key. |
| Old manifest opened by the new build | `proposals` defaults to `[]`, so the task looks empty. Unsupported and accepted. |
| Old bookmark such as `sug:S01` | The key is unknown, so the workspace falls back to its default document. |
| Stale browser tab, new server | Implementation actions and previews return 400. Reload the page. |
| In-flight implementation with old records or trailers | It cannot be recovered by the new build. |

### Upgrade and bootstrap risk

- **Finish task 06 with the old build.** This task's own folder uses the old names. Do not run the new CLI against `tasks/06-clearer-artifact-naming`.
- **Stop `smartflows serve` before using the new CLI.** The CLI delegates to a running server. An old server would strip the new `subtaskId` and could start a full build. Strict bodies in the new server cannot protect against this direction.
- **Finish or discard in-flight implementation runs first.**

Put the last two points in the change description.

## Security & Policy Guardrails

- **Path safety:** `SubtaskIdSchema` rejects separators and `..` before an agent-written ID reaches a file path. Slug sanitization stays.
- **No widened builds:** strict bodies stop an outdated client from turning a single-subtask request into a full build, or from previewing the wrong cost.
- **Trailer forgery:** agent text containing `SmartFlows-Subtask` is stripped before the real trailer is written.
- **Blind isolation:** snapshot allowlists in `workflows.ts` name exact files. Update them to the new names without widening them. A blind proposal must still not see its siblings.
- **Lean PR policy:** the changed ignore patterns are below. `02-findings-ledger.*` and `subtasks/` stay tracked, as their predecessors are.

```gitignore
01-plan-proposal-*.md
data/01-plan-proposal-*-review-*.json
data/04-implementation/*/findings-ledger-*.json
```

- Approval provenance, read-only planning, protected paths, subscription-only auth, sandbox, egress, CSRF and host checks do not change. Terminal and GitHub text sanitization stays in place.

## Verification Strategy

### Automated tests

| Area | Assertion |
|---|---|
| Filenames | With `T09` in wave 1 and `T02` in wave 2, the files are `T09-<name>.md` and `T02-<name>.md`, and each heading has the same ID |
| Subtask IDs | `T09` and `T100` pass. `T1`, `../T01` and `S01` fail. The JSON Schema has the matching `pattern` |
| Proposal IDs | `P01`, `P01-R01` and `P01-R01-F01` flow through review, findings ledger and state |
| Old config | Each of the four old keys, and a misplaced top-level `suggestions`, fails with its key name. The message is not JSON |
| Config API | `GET` and `PUT /api/config` return `issues` for an outdated config |
| Repository config | This repository's `smartflows.json` loads |
| Lock matrix | Decision strings are identical before and after |
| Git policy | `git check-ignore` matches the new intermediates, but not `02-findings-ledger.md` or `subtasks/T01-x.md` |
| Action bodies | An old `taskId` returns 400 on all three actions and starts no run. Current CLI and Web UI bodies are accepted |
| Preview body | An old `taskId` and `action: 'suggest'` return 400. A body with `slug`, as the Web UI sends it, is accepted |
| Diff route | `?task=` returns 400 and `?subtask=` works |
| Trailers | A forged `SmartFlows-Subtask` is stripped, a `W<N>` scope survives, and landings are recovered from the new trailer |
| Web UI | Catalog keys, archive and restore, and exact spec lookup for `api` and `api-routes` |

### Config parity test

Run the recursive Zod and JSON Schema comparison from the config root, so that it covers `planning` and every other object. Two changes are needed:

- `unwrap` must handle `ZodEffects`. Otherwise `targetSubtasks` is skipped silently.
- The test must also assert that each compared Zod object is strict, and the expected object count must be updated.

### Zero-token flow

Extend the `FakeProvider` lifecycle test from brief to split. Then walk every generated file outside `.smartflows/logs` and check that:

- the expected new files exist;
- no path contains `suggestion` or `02-ledger`, or lies in a nested `tasks/` folder;
- no JSON key uses an old name.

The implementation scenario test covers `findings-ledger-NN.json`, `subtask-spec.md` and the new trailer.

### Residual search

`--hidden` is required because `.agents/` is skipped by default.

```bash
rg -n -i --hidden 'suggest' -g '!tasks/**' -g '!.git/**' -g '!pnpm-lock.yaml'
rg -n -i --hidden 'ledger' -g '!tasks/**' -g '!.git/**' | rg -v -i 'findings[-_ ]?ledger'
rg -n --hidden '\bS[0-9]{2}\b|SNN|SXX|s01-vs-s02|sug:|srev:' -g '!tasks/**' -g '!.git/**'
rg -n --hidden 'targetTasks|TargetTasks|TARGET_TASKS|perTask|[tT]askIds?\b|TaskNode|TASK_NODE|[tT]askSpec|task-spec|renderedTaskPaths|splitTask|--task\b|SmartFlows-Task|Task DAG|run-task|tasks/NN' -g '!tasks/**' -g '!.git/**'
git ls-files | rg -v '^tasks/' | rg -i 'suggest|ledger|taskRunner|taskSizing|TaskDag|WaveTask|TaskDiff'
```

The second command hides a line that contains both an old and a new name, so check mixed lines during review. Then review the remaining uses of "task" in prompts, CLI help, UI text and docs by hand. A search cannot tell the two meanings apart.

**Expected exceptions**

- `suggestedFix`, "Suggested fix" and similar ordinary English.
- `closestSuggestion` and `onHeadingMissing(…, suggestion)`, which suggest a heading.
- `suggestMilestones`, and "suggestions, not decisions" in `escalation.ts`.
- Local variables named `ledger`.
- `writeSplitTask` in the test fixtures, which writes a whole task.
- Old names used as rejected input in negative tests.

Record any further exception in the change description.

### Final gate

1. Run `pnpm typecheck && pnpm test && pnpm build`.
2. Confirm that each supported decomposer CLI accepts the ID `pattern`.
3. Open a fake-provider task in the Web UI. Check the proposal tabs, Findings Ledger, Subtask DAG, spec links, cost previews and Settings. `NewTaskSheet`, `ReviewSheet` and `PlanningTab` contain `any`-typed reads that the compiler cannot check.

## Explicit Non-Goals

- Changing how planning, review, approval, decomposition, scheduling or landing works, beyond the listed guards.
- Migrating, reading, editing or cleaning up existing task folders, records, branches or bookmarks.
- Adding aliases, old-name hints, a config version bump or a CLI and server version handshake.
- Changing subtask sort order, including numeric sorting for `T100` and above. The same comparison is used when overlaps are serialized, so changing it only in the renderer would make the two disagree.
- Making directory replacement in `runSplit` atomic.
- Making every HTTP body strict. Only the three scoped implementation actions and the preview change.
- Renaming the product, presets, rubrics, stage numbers, `split`, `tasksDir`, the top-level `tasks/` folder, `03-task-graph` or whole-task identifiers.
- Adding Phase 3 features or doing unrelated refactoring.
