# Plan Proposal S02: Clearer Names for Artifacts and Concepts (`06-clearer-artifact-naming`)

## 1. Problem & Constraints

SmartFlows currently uses ambiguous or misleading vocabulary across its artifacts, configuration, CLI, HTTP API, schemas, prompts, implementation engine, Web UI, and documentation:

1. **Plan Suggestion → Plan Proposal:** "Plan suggestion" understates a full competing engineering plan. All artifacts, IDs (`S01`, `S01-R01`, `S01-R01-F01`, `S01-R01-A01`), CLI commands (`suggest`, `archive-suggestion`), config keys (`planning.suggestions`, `reviewsPerSuggestion`), and UI/API terms must use **proposal** (`P01`, `P01-R01`, `P01-R01-F01`, `P01-R01-A01`, `propose`, `archive-proposal`, `planning.proposals`, `reviewsPerProposal`).
2. **Ledger → Findings Ledger:** "Ledger" alone does not convey what is tracked. Both the Master Plan ledger (`02-ledger.md` / `data/02-ledger.json`) and the implementation code-review ledgers (`data/04-implementation/<scopeId>/ledger-NN.json` and sandbox context `ledger.json`) must use **findings ledger** (`02-findings-ledger.md`, `data/02-findings-ledger.json`, `findings-ledger-NN.json`, `findings-ledger.json`).
3. **Task vs. Subtask Disambiguation:** "Task" currently refers both to the top-level unit of work (`tasks/<slug>/`) and to each decomposed unit in `03-task-graph.json` (`tasks[]`, `tasks/<slug>/tasks/NN-*.md`, `--task`, `targetTasks`, `perTask`, `taskId`, `taskRunner.ts`, Wave Board cards). Every decomposed unit reference—across planning, split, implementation engine, CLI, API, records, prompts, Web UI, and internal types/filenames—must use **subtask**, while keeping **task** strictly for the top-level `tasks/<slug>/` entity.
4. **Subtask Filename / ID Alignment Bug:** `renderSplitTaskFiles()` in `src/engine/renderers.ts` currently derives the filename number from the sorted array index (`${pad2(idx + 1)}-${cleanSlug}.md`), causing filenames to disagree with subtask IDs whenever wave/sort order differs from ID order (e.g., `08-secure-session-cookie.md` containing `T09`). Subtask files must be written to `tasks/<slug>/subtasks/TNN-<slug>.md` using the subtask's own ID (`T09-secure-session-cookie.md`).

### Hard Constraints

- **Single clean vocabulary (breaking change):** No command aliases, no dual-read schemas, no config fallbacks, and no deprecation warnings for old names.
- **Fail loudly on outdated `smartflows.json`:** Zod's `z.object()` strips unknown keys by default, which would silently ignore outdated keys like `planning.suggestions`, `planning.synthesis.targetTasks`, or `implementation.builder.perTask`. Config Zod schemas must use `.strict()` (matching `additionalProperties: false` in `schemas/smartflows.schema.json`) so outdated configs fail with a normal, readable validation error.
- **No behavioral changes:** Planning, review, approval, decomposition, and implementation logic remain unchanged aside from the vocabulary rename, subtask filename-from-ID fix, and strict config key rejection.
- **Keep specified names unchanged:**
  - Artifact stems: `00-task-brief`, `00-clarifications`, `00-notes`, `02-master-plan`, `02-decision-summary`, `02-decisions`, `03-task-graph`, `04-implementation`.
  - Stage prefixes: `00`, `01`, `02`, `03`, `04`.
  - Top-level task concepts: `tasks/` folder, `tasksDir` config key, `split` command, `TNN` subtask ID format, `/api/tasks/:slug`, `TaskManifest`, `TaskLifecycleBadge`, `TaskWorkspace.tsx`, `taskWorktrees.ts`.
  - Ordinary English "suggest"/"suggestion" (e.g., `suggestedFix` on findings, `closestSuggestion` in `headingAnchors.ts`, `suggestMilestones` in sizing notice, prose like "suggests only commands that exist").
- **Repo config & historical tasks:** Verify/update this repo's `smartflows.json`; do **not** migrate or edit existing historical folders under `tasks/01-*`..`tasks/05-*`.

---

## 2. Existing Repo Primitives to Reuse

- **Config & JSON Schema layer:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/schemas/taskSizing.ts` (browser-safe, zero-import), `schemas/smartflows.schema.json`, `src/engine/configLoader.ts` (including `previewBatchCost()`).
- **Artifact & Wire-Type contracts:** `src/schemas/artifacts.ts`, `src/schemas/findings.ts`, `src/schemas/jsonSchemas.ts` (closed Draft-07 schemas for CLI structured output), `src/schemas/implementation.ts`, `src/schemas/wireTypes.ts` (browser-safe wire types).
- **Engine core:** `src/engine/utils.ts` (ID formatters/parsers), `src/engine/renderers.ts`, `src/engine/rubrics.ts`, `src/engine/ledgerVerifier.ts`, `src/engine/locks.ts` (exhaustive `COMMAND_CONFLICT_MATRIX` + CAS commit), `src/engine/pairing.ts`, `src/engine/state.ts`, `src/engine/taskGraph.ts`, `src/engine/gitPolicy.ts`, `src/engine/workflows.ts`, `src/engine/alerts.ts`, `src/index.ts`.
- **Implementation engine:** `src/engine/implementation/` (`records.ts`, `contracts.ts`, `state.ts`, `prompts.ts`, `render.ts`, `codeReview.ts`, `builder.ts`, `taskRunner.ts`, `scheduler.ts`, `landing.ts`, `waveGate.ts`, `checks.ts`, `diffAudit.ts`, `preflight.ts`, `amendSplit.ts`, `service.ts`, `hashing.ts`, `escalation.ts`, `testing/*`).
- **CLI & Server & GitHub:** `src/cli/bin.ts`, `src/cli/implementCommands.ts`, `src/server/app.ts`, `src/server/implementationRoutes.ts`, `src/github/render.ts`, `src/github/sync.ts`.
- **Web UI:** `web/src/api.ts`, `web/src/model/` (`docCatalog.ts`, `findings.ts`, `implementationModel.ts`, `settingsModel.ts`, `taskPresentation.ts`, `approvalChecklist.ts`), `web/src/features/settings/` (`PlanningTab.tsx`, `ImplementationTab.tsx`), `web/src/features/workbench/` (`TaskWorkspace.tsx`, `TaskDagView.tsx`, `WaveTaskCard.tsx`, `TaskSizingNotice.tsx`, `DocumentBar.tsx`, `NextActionCard.tsx`, `inspector/FindingsTab.tsx`, `inspector/InfoTab.tsx`, `sheets/SuggestSheet.tsx`, `sheets/ReviewSheet.tsx`, `sheets/ImplementSheet.tsx`, `sheets/AcknowledgeSheet.tsx`, `sheets/TaskDiffSheet.tsx`, `sheets/BatchPreviewBox.tsx`), `web/src/features/home/` (`HomeView.tsx`, `NewTaskSheet.tsx`).
- **Fake CLI provider & existing test harness:** `@iserter/cli-agents` `fake` provider in `src/engine/engine.test.ts` and `src/engine/implementation/scenarios.e2e.test.ts` for zero-token end-to-end verification.

---

## 3. Proposed Architecture & Data Flow

This change is a coordinated, type-checked vocabulary migration across 7 layers. Because TypeScript compiles both Node (`tsc --noEmit`) and Web (`web/tsconfig.json`, `web/tsconfig.test.json`) against shared contracts (`src/schemas/wireTypes.ts`, `src/schemas/subtaskSizing.ts`), renaming the schema and wire-type definitions first gives compiler-enforced completeness across the engine, CLI, server, and Web UI.

### 3.1 Artifact Filenames & Directory Layout

| Layer | Current Path / Pattern | New Path / Pattern |
|---|---|---|
| Plan proposal | `01-plan-suggestion-NN.md` | `01-plan-proposal-NN.md` |
| Proposal cross-review (MD) | `01-plan-suggestion-NN-review-MM.md` | `01-plan-proposal-NN-review-MM.md` |
| Proposal cross-review (JSON) | `data/01-plan-suggestion-NN-review-MM.json` | `data/01-plan-proposal-NN-review-MM.json` |
| Plan findings ledger (MD) | `02-ledger.md` | `02-findings-ledger.md` |
| Plan findings ledger (JSON) | `data/02-ledger.json` | `data/02-findings-ledger.json` |
| CAS conflict candidate ledger | `.smartflows/staging/02-ledger.candidate-vNN.json` | `.smartflows/staging/02-findings-ledger.candidate-vNN.json` |
| Subtask specs | `tasks/<slug>/tasks/NN-<slug>.md` | `tasks/<slug>/subtasks/TNN-<slug>.md` |
| Code findings ledger record | `data/04-implementation/<scope>/ledger-NN.json` | `data/04-implementation/<scope>/findings-ledger-NN.json` |
| Sandbox read-only context files | `task-spec.md`, `ledger.json` | `subtask-spec.md`, `findings-ledger.json` |
| Lean PR `.gitignore` (`gitPolicy.ts`) | `01-plan-suggestion-*.md`, `data/01-plan-suggestion-*-review-*.json`, `data/04-implementation/*/ledger-*.json` | `01-plan-proposal-*.md`, `data/01-plan-proposal-*-review-*.json`, `data/04-implementation/*/findings-ledger-*.json` |

### 3.2 ID Formats & Utilities (`src/engine/utils.ts`, `src/schemas/artifacts.ts`)

| Current | New |
|---|---|
| `S01`..`SNN`, `S01-R01`, `S01-R01-F01`, `S01-R01-A01` | `P01`..`PNN`, `P01-R01`, `P01-R01-F01`, `P01-R01-A01` |
| `formatSuggestionId(index1)` | `formatProposalId(index1)` → `P${pad2(index1)}` |
| `parseSuggestionNumber(id)` | `parseProposalNumber(id)` → matches `/^P(\d+)$/i`, throws `Invalid proposal ID '${id}' (expected P01..PNN)` |
| `T01`..`TNN` (kept) | Enforced in `SubtaskNodeSchema` (`/^T\d{2,}$/`) and `SUBTASK_NODE_JSON_SCHEMA` (`pattern: "^T[0-9]{2,}$"`) |
| `ledger-01` (implementation record ID) | `findings-ledger-01` (`recordId('findings-ledger-')`, `ID_PREFIX['findings-ledger'] = 'findings-ledger-'`) |

### 3.3 Configuration & Presets (`src/schemas/config.ts`, `src/schemas/presets.ts`, `schemas/smartflows.schema.json`)

| Current Key / Symbol | New Key / Symbol |
|---|---|
| `planning.suggestions` / `SuggestionsSlotSchema` | `planning.proposals` / `ProposalsSlotSchema` |
| `planning.crossReview.reviewsPerSuggestion` | `planning.crossReview.reviewsPerProposal` |
| `planning.synthesis.targetTasks` / `TargetTasksSchema` | `planning.synthesis.targetSubtasks` / `TargetSubtasksSchema` |
| `implementation.builder.perTask` | `implementation.builder.perSubtask` |
| `src/schemas/taskSizing.ts` (`TargetTasks`, `DEFAULT_TARGET_TASKS`, `TaskSizingNotice`, `describeTaskSizing`, `formatTaskSizingNotice`) | `src/schemas/subtaskSizing.ts` (`TargetSubtasks`, `DEFAULT_TARGET_SUBTASKS`, `SubtaskSizingNotice`, `describeSubtaskSizing`, `formatSubtaskSizingNotice`) |

**Strictness for outdated configs:** Add `.strict()` to `RawSmartFlowsConfigSchema`, `EffectiveSmartFlowsConfigSchema`, `PlanningConfigPartialSchema`, `PlanningConfigSchema`, `ClarifySlotSchema`, `ProposalsSlotSchema`, `CrossReviewSlotSchema`, `SynthesisSlotSchema`, `TargetSubtasksSchema`, `ReviewPassConfigSchema`, `AgentConfigSchema`, `RawImplementationConfigSchema`, `ImplementationConfigSchema`, `ImplementationBuilderSchema`, `ImplementationSetupSchema`, `ImplementationSandboxSchema`, `ImplementationIntegrationSchema`, `ConcurrencyConfigSchema`, `GitConfigSchema`, `SafetyConfigSchema`, `ServerConfigSchema`, `GithubTriggersSchema`, `GithubConfigBaseSchema`, and `RawGithubConfigSchema`. This mirrors `additionalProperties: false` in `schemas/smartflows.schema.json` and guarantees that any old key (`suggestions`, `reviewsPerSuggestion`, `targetTasks`, `perTask`) triggers a clear Zod `unrecognized_keys` error.

### 3.4 Artifact, Implementation & Wire-Type Schemas

| File | Current Identifier / Field | New Identifier / Field |
|---|---|---|
| `src/schemas/findings.ts` | `MustAdoptIdea.sourceSuggestionId`, `DesignFork.competingPositions[].suggestionId` | `MustAdoptIdea.sourceProposalId`, `DesignFork.competingPositions[].proposalId` |
| `src/schemas/artifacts.ts` | `SuggestionReviewArtifactSchema` / `SuggestionReviewArtifact` (`targetSuggestionId`, `siblingSuggestionIds`) | `ProposalReviewArtifactSchema` / `ProposalReviewArtifact` (`targetProposalId`, `siblingProposalIds`) |
| `src/schemas/artifacts.ts` | `PlanLedgerResolutionSchema`, `CodeLedgerResolutionSchema`, `LedgerResolutionSchema`, `LedgerEntrySchema`, `LedgerArtifactSchema` | `PlanFindingsLedgerResolutionSchema`, `CodeFindingsLedgerResolutionSchema`, `FindingsLedgerResolutionSchema`, `FindingsLedgerEntrySchema`, `FindingsLedgerArtifactSchema` |
| `src/schemas/artifacts.ts` | `TaskNodeSchema` / `TaskNode` | `SubtaskNodeSchema` / `SubtaskNode` |
| `src/schemas/artifacts.ts` | `TaskGraphArtifactSchema`: `tasks`, `autoSerializedOverlaps[].earlierTaskId/laterTaskId`, `sizing.targetTasks` | `TaskGraphArtifactSchema`: `subtasks`, `autoSerializedOverlaps[].earlierSubtaskId/laterSubtaskId`, `sizing.targetSubtasks` |
| `src/schemas/artifacts.ts` | `SuggestionManifestRecordSchema`, `SuggestionReviewManifestRecordSchema`, `TaskManifest.suggestions`, `TaskManifest.suggestionReviews` | `ProposalManifestRecordSchema`, `ProposalReviewManifestRecordSchema`, `TaskManifest.proposals`, `TaskManifest.proposalReviews` |
| `src/schemas/artifacts.ts` | `MasterPlanManifestRecord.ledgerPath`, `ConflictRecord.candidateLedgerPath`, `TaskManifest.taskGraph.renderedTaskPaths` | `MasterPlanManifestRecord.findingsLedgerPath`, `ConflictRecord.candidateFindingsLedgerPath`, `TaskManifest.taskGraph.renderedSubtaskPaths` |
| `src/schemas/artifacts.ts` | `CommandKindSchema`: `'suggest'`, `'review-suggestion'` | `CommandKindSchema`: `'propose'`, `'review-proposal'` |
| `src/schemas/jsonSchemas.ts` | `SUGGESTION_REVIEW_OUTPUT_JSON_SCHEMA`, `TASK_NODE_JSON_SCHEMA`, `TASK_GRAPH_OUTPUT_JSON_SCHEMA` (`tasks`), `BUILDER_REPORT_OUTPUT_JSON_SCHEMA` (`ledgerEntries`) | `PROPOSAL_REVIEW_OUTPUT_JSON_SCHEMA`, `SUBTASK_NODE_JSON_SCHEMA`, `TASK_GRAPH_OUTPUT_JSON_SCHEMA` (`subtasks`), `BUILDER_REPORT_OUTPUT_JSON_SCHEMA` (`findingsLedgerEntries`) |
| `src/schemas/implementation.ts` | `ImplementationRunRecord.selection.taskId`, `CodeLedgerEntrySchema`, `BuilderReport.ledgerEntries`, `BuildCause: 'ledger-retry'`, `BuildRecord.taskSpecSha256`, `CheckRecord.kind: 'task'`, `CodeLedgerArtifactSchema` (`id: recordId('ledger-')`), `LandingRecord.kind: 'task'`, `LandingRecord.taskSpecSha256`, `WaveGateRecord.taskIds`, `EscalationRecord.source.kind: 'ledger'`, `DecisionRecord(ack-protected-paths).taskId`, `ImplementationRecordKind: 'ledger'`, `buildTaskSpecHashInput` | `ImplementationRunRecord.selection.subtaskId`, `CodeFindingsLedgerEntrySchema`, `BuilderReport.findingsLedgerEntries`, `BuildCause: 'findings-ledger-retry'`, `BuildRecord.subtaskSpecSha256`, `CheckRecord.kind: 'subtask'`, `CodeFindingsLedgerArtifactSchema` (`id: recordId('findings-ledger-')`), `LandingRecord.kind: 'subtask'`, `LandingRecord.subtaskSpecSha256`, `WaveGateRecord.subtaskIds`, `EscalationRecord.source.kind: 'findings-ledger'`, `DecisionRecord(ack-protected-paths).subtaskId`, `ImplementationRecordKind: 'findings-ledger'`, `buildSubtaskSpecHashInput` |
| `src/schemas/wireTypes.ts` | `ImplementationTaskStateWire` (`taskId`), `ImplementationWaveStateWire.taskIds`, `ImplementationStateWire` (`tasks`, `readyTaskIds`, `landedTaskIds`) | `ImplementationSubtaskStateWire` (`subtaskId`), `ImplementationWaveStateWire.subtaskIds`, `ImplementationStateWire` (`subtasks`, `readySubtaskIds`, `landedSubtaskIds`) |

### 3.5 Engine, Renderers, Verifier & Implementation Modules

| File (Current → New if renamed) | Key Changes |
|---|---|
| `src/engine/ledgerVerifier.ts` → `src/engine/findingsLedgerVerifier.ts` (and `.code.test.ts`) | Rename `verifyLedger` → `verifyFindingsLedger`, `LedgerVerificationResult` → `FindingsLedgerVerificationResult`, `LedgerVerificationViolation` → `FindingsLedgerVerificationViolation`, `CodeLedgerTarget` → `CodeFindingsLedgerTarget`, `mergeCarriedForwardLedgerEntries` → `mergeCarriedForwardFindingsLedgerEntries`, default `ledgerLabel` → `'02-findings-ledger.json'`; update `src/index.ts` export. |
| `src/engine/renderers.ts` | `renderSuggestionReviewMarkdown` → `renderProposalReviewMarkdown`; `renderLedgerMarkdown` → `renderFindingsLedgerMarkdown`; `renderSplitTaskFiles` → `renderSplitSubtaskFiles`: sort by `wave` then `id`, write `subtasks/${subtask.id}-${cleanSlug}.md` using `subtask.id` directly (never `pad2(idx + 1)`). |
| `src/engine/rubrics.ts` | `buildPlanSuggestionPrompt` → `buildPlanProposalPrompt`; `buildSuggestionReviewPrompt` → `buildProposalReviewPrompt`; update all prompt strings (`01-plan-proposal-*.md`, `data/02-findings-ledger.json`, `P01`, `P01-R01`, `subtasks`, `targetSubtasks`, "Subtask"). |
| `src/engine/pairing.ts` | `CrossReviewAssignment.targetSuggestionId` → `targetProposalId`; `assignCrossReviewers` params `suggestions` → `proposals`, `reviewsPerSuggestion` → `reviewsPerProposal`; read `config.planning.proposals.agents`. |
| `src/engine/locks.ts` | Update `COMMAND_CONFLICT_MATRIX` keys `'propose'` / `'review-proposal'`; `commitMasterPlanWithCas` writes `data/02-findings-ledger.json`, `02-findings-ledger.md`, and `.smartflows/staging/02-findings-ledger.candidate-vNN.json`. |
| `src/engine/state.ts` | `EvaluatedTaskState`: `activeSuggestionCount` → `activeProposalCount`, `inactiveSuggestionCount` → `inactiveProposalCount`, `suggestionReviewCount` → `proposalReviewCount`, `masterPlanState.ledgerCheck` → `masterPlanState.findingsLedgerCheck`. |
| `src/engine/taskGraph.ts` | `validateAndNormalizeTaskGraph` returns `{ subtasks, autoSerializedOverlaps }`; `TaskGraphNormalizeOptions`: `frozenSubtaskIds`, `retainedSubtaskIds`; `earlierSubtaskId`/`laterSubtaskId`; error messages say "Subtask". |
| `src/engine/workflows.ts` | `runSuggest` → `runPropose` (returns `createdProposalIds`, `createdReviewIds`), `runPlanBatch` returns `proposalsCreated`, `setSuggestionStatus` → `setProposalStatus`, `runCrossReviewsForSuggestions` → `runCrossReviewsForProposals`; `runSplit` cleans and populates `path.join(taskDir, 'subtasks')`, writes `renderedSubtaskPaths`, reads `targetSubtasks`. |
| `src/engine/implementation/taskRunner.ts` → `src/engine/implementation/subtaskRunner.ts` (and tests) | Rename runner module & symbols (`runSubtask`, etc.); update `contracts.ts` (`ImplementOptions.subtaskId`, `CheckOptions.subtaskId`, `WorkItem.kind: 'subtask'`, `WorkItem.subtaskSpecSha256`, `ImplementationSubtaskState`), `records.ts` (`findings-ledger`), `prompts.ts` (`subtask-spec.md`, `findings-ledger.json`, `findings-ledger-retry`, `findingsLedgerEntries`), `builder.ts` (`perSubtask`), `codeReview.ts`, `scheduler.ts` (`selectSubtasks`), `amendSplit.ts`, `landing.ts`, `waveGate.ts`, `state.ts`, `service.ts`, `render.ts`, `hashing.ts` (`computeSubtaskSpecSha256`), `escalation.ts`. |
| `src/engine/alerts.ts`, `src/engine/configLoader.ts` | Read `planning.proposals.agents`, `planning.crossReview.reviewsPerProposal`, `planning.synthesis.targetSubtasks`, `implementation.builder.perSubtask`; `BatchCostPreview.action` uses `'propose'`; `previewBatchCost` uses `landedSubtaskIds`, `subtaskId`. |

### 3.6 CLI, HTTP API & GitHub Layer

| Layer | Current | New |
|---|---|---|
| CLI commands (`src/cli/bin.ts`) | `smartflows suggest <slug>`, `smartflows archive-suggestion <slug> <suggestionId>` | `smartflows propose <slug>`, `smartflows archive-proposal <slug> <proposalId>` |
| CLI flags (`src/cli/bin.ts`, `src/cli/implementCommands.ts`) | `review --target S01`, `implement --task <id>`, `check --task <id>`, `ack-protected-paths --task <id>` | `review --target P01`, `implement --subtask <id>`, `check --subtask <id>`, `ack-protected-paths --subtask <id>` |
| Server actions (`src/server/app.ts`) | `POST /api/tasks/:slug/actions/suggest`, `archive-suggestion`, `restore-suggestion` (body `suggestionId`); `POST /api/tasks/:slug/preview` (`action: 'suggest'`, `taskId`) | `POST /api/tasks/:slug/actions/propose`, `archive-proposal`, `restore-proposal` (body `proposalId`); `POST /api/tasks/:slug/preview` (`action: 'propose'`, `subtaskId`) |
| Server task detail (`GET /api/tasks/:slug`) | `documents`: `ledgerMarkdown`, `suggestions`, `suggestionReviews`, `splitTasks`; `records`: `ledger` | `documents`: `findingsLedgerMarkdown`, `proposals`, `proposalReviews`, `subtasks`; `records`: `findingsLedger` |
| Server implementation routes (`src/server/implementationRoutes.ts`) | Body `taskId` on `implement`, `check`, `ack-protected-paths`; query `?task=T01` on `GET /api/tasks/:slug/implementation/diff`; response `{ taskId, diff, truncated }` and `ledgerEntries` on `GET /api/tasks/:slug/implementation` | Body `subtaskId` on `implement`, `check`, `ack-protected-paths`; query `?subtask=T01` on `GET /api/tasks/:slug/implementation/diff`; response `{ subtaskId, diff, truncated }` and `findingsLedgerEntries` on `GET /api/tasks/:slug/implementation` |
| GitHub (`src/github/render.ts`, `src/github/sync.ts`) | Copy referencing "tasks landed", "ledger", `taskId`, `landedTaskIds` | Copy referencing "subtasks landed", "findings ledger", `subtaskId`, `landedSubtaskIds` |

### 3.7 Web UI (`web/src/`)

- **Renamed component/model files:**
  - `web/src/features/workbench/sheets/SuggestSheet.tsx` → `ProposeSheet.tsx`
  - `web/src/features/workbench/sheets/TaskDiffSheet.tsx` → `SubtaskDiffSheet.tsx`
  - `web/src/features/workbench/TaskSizingNotice.tsx` → `SubtaskSizingNotice.tsx`
  - `web/src/features/workbench/WaveTaskCard.tsx` → `WaveSubtaskCard.tsx`
  - `web/src/features/workbench/taskSizing.test.ts` → `subtaskSizing.test.ts`
- **Document catalog keys & labels (`web/src/model/docCatalog.ts`):**
  - `DocGroupId`: `'tasks'` → `'subtasks'`; `DocCatalogItem`: `proposalId`, `proposalStatus`; `splitTaskItems` → `subtaskItems`.
  - Document keys: `sug:S01` → `prop:P01`, `srev:S01-R01` → `prev:P01-R01`, `ledger` → `findings-ledger`, `task:tasks/01-foo.md` → `subtask:subtasks/T01-foo.md`.
  - Quick compare preset: `s01-vs-s02` → `p01-vs-p02`.
  - Labels: `"Adoption Ledger"` / `"Ledger"` → `"Findings Ledger"`, `"02-ledger.md"` → `"02-findings-ledger.md"`, `"N tasks"` → `"N subtasks"`.
- **Models & Views:**
  - `web/src/api.ts`: update DTOs (`EvaluatedTaskStateDto`, `FullTaskDetail`, `PreviewAction`, `ImplementationRecordKindDto`, `CodeFindingsLedgerEntryDto`, `ImplementationDetailDto`, `ImplementationDiffDto`, `fetchImplementationDiff` using `?subtask=`).
  - `web/src/model/implementationModel.ts`: `BoardActionId` `'run-task'` → `'run-subtask'`, `WaveBoardCard.subtaskId`, labels `"Run subtask"`, etc.
  - `web/src/model/settingsModel.ts`, `PlanningTab.tsx`, `ImplementationTab.tsx`: bind to `planning.proposals`, `planning.crossReview.reviewsPerProposal`, `planning.synthesis.targetSubtasks`, `implementation.builder.perSubtask`, with UI headings `"Plan Proposals"`, `"Reviews per Proposal"`, `"Target Subtasks"`, `"Per-Subtask Overrides"`.
  - `web/src/features/workbench/`: update `TaskWorkspace.tsx`, `TaskDagView.tsx`, `DocumentBar.tsx`, `NextActionCard.tsx`, `ReviewSheet.tsx` (default target `'P01'`), `ImplementSheet.tsx`, `AcknowledgeSheet.tsx`, `BatchPreviewBox.tsx`, `inspector/FindingsTab.tsx`, `inspector/InfoTab.tsx`, `HomeView.tsx`, `NewTaskSheet.tsx`.

### 3.8 Documentation & Skill

- Rename `docs/dev-guide/LedgerVerifier.md` → `docs/dev-guide/FindingsLedgerVerifier.md` and update all links in `README.md` and `docs/dev-guide/*.md`.
- Update `README.md`, `.agents/skills/smartflows/SKILL.md`, `docs/dev-guide/architecture.md`, `docs/dev-guide/quickstart.md`, `docs/dev-guide/implementation-factory.md`, `docs/dev-guide/github-automation.md`, and `smartflows.json` (verify valid against updated schema).

---

## 4. Edge Cases & Failure Modes

1. **Subtask ID vs. Sort Order Mismatch:**
   - If `T09` is in Wave 1 and `T08` is in Wave 2, `renderSplitSubtaskFiles()` must still emit `subtasks/T09-<slug>.md` and `subtasks/T08-<slug>.md`, never `01-` or `02-`.
   - If `subtask.slug` contains unsafe characters or uppercase, sanitize as `subtask.slug.replace(/[^a-zA-Z0-9._-]/g, '-').toLowerCase()`; validate `subtask.id` against `/^T\d{2,}$/` so `T09` is preserved verbatim and cannot inject path separators.
   - If a decomposer returns duplicate `id`s (e.g., two `T01` nodes), `indexSubtasksOrThrow()` rejects the graph before any files are written.
2. **Re-running `smartflows split` (including amend-mode split):**
   - `runSplit()` removes and recreates `path.join(taskDir, 'subtasks')` atomically inside `withTaskLock` so removed subtasks do not leave stale `subtasks/TNN-*.md` files behind.
3. **Outdated `smartflows.json` Silently Ignored:**
   - Without `.strict()` on Zod config objects, an old config containing `{ "planning": { "suggestions": ... } }` or `{ "planning": { "synthesis": { "targetTasks": ... } } }` or `{ "implementation": { "builder": { "perTask": ... } } }` would silently drop the old key and fall back to preset defaults. Adding `.strict()` to all config Zod schemas guarantees `loadProjectConfig()` and `PUT /api/config` fail immediately with a readable validation error naming the unrecognized key.
4. **Partial `raw` Config in Web UI Settings (`settingsModel.ts`):**
   - Ensure `settingsModel.ts` never emits old keys or extra transient UI properties when serializing `smartflows.json` for `saveConfigApi()`, because `.strict()` will reject any unexpected property.
5. **Implementation Record Filename Parsing (`records.ts`):**
   - `classifyFile()` matches `^${ID_PREFIX[kind]}(\d{2,})${suffix}$`. Changing `ID_PREFIX['findings-ledger']` to `'findings-ledger-'` works cleanly with `nextNumber()`, `recordNumber()`, `recordRelPath()`, and `sinceFreshStart()`. No prefix collides with `findings-ledger-` (`run-`, `build-`, `check-`, `review-`, `landing-`, `gate-`, `E`, `D`).
6. **Lean PR `.gitignore` Coverage (`gitPolicy.ts`):**
   - Must ignore `01-plan-proposal-*.md`, `data/01-plan-proposal-*-review-*.json`, and `data/04-implementation/*/findings-ledger-*.json` while keeping `02-findings-ledger.md`, `data/02-findings-ledger.json`, `data/03-task-graph.json`, and `subtasks/*.md` tracked.
7. **Exhaustive Command Conflict Matrix (`locks.ts`):**
   - `COMMAND_CONFLICT_MATRIX` is typed `Record<CommandKind, Record<CommandKind, ConflictCell>>`, so renaming `'suggest'` → `'propose'` and `'review-suggestion'` → `'review-proposal'` is checked exhaustively at compile time.
8. **Prompt Matching in Tests & Fake Provider Fixtures:**
   - Many test suites (`engine.test.ts`, `githubAutomation.e2e.test.ts`, `worktreeFacade.test.ts`, `prompts.test.ts`) match fake-provider responses via `promptIncludes` (e.g., `'authoring Plan Proposal'`, `'conducting Cross-Review \`P01-R01\`'`). All fake fixtures must be updated in lockstep with `rubrics.ts` and `prompts.ts`.

---

## 5. Security & Policy Guardrails

- **Path Traversal Prevention on Subtask Filenames:** Validating `SubtaskNodeSchema.id` with `/^T\d{2,}$/` (and sanitizing `slug` with `/[^a-zA-Z0-9._-]/g`) guarantees `subtasks/${subtask.id}-${cleanSlug}.md` can never escape `tasks/<slug>/subtasks/`.
- **Strict Config Validation:** `.strict()` on all config schemas prevents silent misconfiguration (e.g., an outdated `perTask` or `proposals` override being ignored and silently falling back to a different agent or default).
- **Blind Isolation & Snapshot Allowlists:** Verify `createPlanningSnapshot()` authorized paths in `src/engine/workflows.ts` reference `01-plan-proposal-*.md`, `data/01-plan-proposal-*-review-*.json`, and `data/02-findings-ledger.json` (and never leak sibling proposals into blind proposal runs).
- **Protected Paths & Git Policy:** `PROTECTED_PATH_GLOBS`, `REVIEW_RESTORED_PATH_GLOBS`, and `tasksDir` exclusion in `gitPlumbing.ts` (`computeCodeTreeSha`) remain intact; only the intermediate artifact ignore patterns in `gitPolicy.ts` are updated to the new filenames.
- **No Untrusted Output Injection:** Terminal sanitization in `formatSubtaskSizingNotice()` (`subtaskSizing.ts`) and GitHub comment sanitization in `src/github/render.ts` (`agentText()`) are preserved verbatim.
- **Zero Auth/Sandbox Regressions:** No changes to subscription-only auth checks, ambient API-key stripping, localhost CSRF/DNS-rebinding guards, or sandbox drivers.

---

## 6. Verification Strategy

1. **Typecheck, Unit/Integration Tests, and Build:**
   - Run `pnpm typecheck && pnpm test && pnpm build` and confirm all Node + Web TypeScript checks, Vitest suites, tsup bundle, and Vite production build succeed with zero errors.
2. **Targeted New/Updated Test Assertions:**
   - **Outdated config rejection:** Add tests in `src/engine/configLoader.implementation.test.ts` (and `src/server/server.test.ts` for `PUT /api/config`) verifying that configs with `planning.suggestions`, `planning.crossReview.reviewsPerSuggestion`, `planning.synthesis.targetTasks`, or `implementation.builder.perTask` fail with a readable validation error rather than being silently ignored.
   - **Subtask filename-from-ID alignment:** Add a dedicated test in `src/engine/engine.test.ts` (or `src/engine/taskGraph.frozen.test.ts`) where Wave 1 contains `T09` and Wave 2 contains `T08`, asserting `renderSplitSubtaskFiles()` emits `subtasks/T09-<slug>.md` and `subtasks/T08-<slug>.md` (matching IDs, not sort index).
   - **Lean PR `.gitignore`:** Update and verify `src/engine/gitPolicy.test.ts` and `src/engine/implementation/artifactCommit.test.ts` confirm `01-plan-proposal-*.md`, `data/01-plan-proposal-*-review-*.json`, and `data/04-implementation/*/findings-ledger-*.json` are ignored while `02-findings-ledger.md` and `subtasks/T01-*.md` are tracked.
   - **Implementation engine & code findings ledger:** Verify `src/engine/implementation/records.test.ts`, `codeReview.ledger.test.ts`, `prompts.test.ts`, `scenarios.e2e.test.ts`, `src/cli/implementCommands.test.ts`, and `src/server/implementationRoutes.test.ts` exercise `findings-ledger-01.json`, `findings-ledger.json`, `subtask-spec.md`, `--subtask`, `subtaskId`, and `perSubtask`.
3. **Zero-Token End-to-End Fake-Provider Flow:**
   - Run the full brief → clarify → propose → cross-review → master (with findings ledger verification) → approve → split flow with the `fake` provider (via `src/engine/engine.test.ts` and/or CLI smoke) and assert that the generated task directory contains **only** the new filenames (`01-plan-proposal-01.md`, `01-plan-proposal-01-review-01.md`, `data/01-plan-proposal-01-review-01.json`, `02-findings-ledger.md`, `data/02-findings-ledger.json`, `data/03-task-graph.json` with `subtasks[]`, `subtasks/T01-*.md`) and `P01` / `P01-R01` / `P01-R01-F01` IDs.
4. **Repository-Wide Residual Audit:**
   - Search across all tracked files outside `tasks/01-*`..`tasks/06-*` and `pnpm-lock.yaml` for `suggestion`, `suggest`, `S01`..`S09`, `02-ledger`, `ledger-`, `targetTasks`, `perTask`, `taskId`, `taskIds`, `--task`, `renderedTaskPaths`, `splitTasks`, `sug:`, `srev:`, `task:`.
   - Confirm zero remaining old-vocabulary hits and explicitly document every deliberate ordinary-English or top-level-task exception (e.g., `suggestedFix`, `closestSuggestion`, `suggestMilestones`, `tasksDir`, `tasks/<slug>/`, `taskWorktrees.ts`, `TaskManifest`, `TaskWorkspace.tsx`, `03-task-graph.json`).

---

## 7. Explicit Non-Goals

- **No behavioral changes** to planning, cross-review pairing, Master Plan synthesis, approval provenance, decomposition heuristics, or implementation execution/review/landing.
- **No compatibility layer:** No CLI aliases (`suggest`, `--task`), no dual-read manifest/graph/record parsers, no config key fallbacks, and no deprecation warnings.
- **No migration of historical task folders:** Existing `tasks/01-*` through `tasks/05-*` directories will not be edited or migrated (they use the old names and are scheduled for deletion after this task).
- **No renaming of preserved concepts:** Product name (`SmartFlows`), preset names (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`), rubric IDs (`builtin:*`), stage prefixes (`00`..`04`), top-level `tasks/` folder / `tasksDir`, `split` command, `TNN` IDs, and `03-task-graph.json` remain unchanged.
- **No new Phase 3 execution features** or unrelated code refactoring.
