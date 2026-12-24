# Cross-Review `S01-R01` of Plan Suggestion `S01`

- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`, source: `configured`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `dea70e17650c`
- **Sibling Plans Compared:** `S02`

## Executive Summary

S01 is a concise, well-grounded plan that identifies critical non-obvious hazards missed by S02—notably raw `ZodError` CLI output, non-strict implementation API bodies silently widening `{ taskId }` into a full build, `SmartFlows-Task` commit trailers in `gitPlumbing.ts`, and `TaskDagView.findSpecKey` substring collisions. Its main gaps are omitting strict validation on `POST /api/tasks/:slug/preview` (`PreviewBodySchema`), limiting config `.strict()` to 5 parent schemas despite `smartflows.schema.json` already disallowing additional properties everywhere, missing `pattern` on `SUBTASK_NODE_JSON_SCHEMA` and numeric sorting for `T100+`, and omitting `docCatalog.ts`'s `ledger` key and `s01-vs-s02` quick-compare ID.

## Findings

### `S01-R01-F01` [MAJOR] `POST /api/tasks/:slug/preview` still strips unknown `taskId` and previews a full build
- **Category:** `api-validation` · **Anchor:** `S01 → 3.7 Implementation API`
- **Evidence:** `src/server/implementationRoutes.ts:109` defines `PreviewBodySchema = ScopeSchema.extend({ builder: z.string().min(1).optional() })`, called by `loadImplementationPreview` from `POST /api/tasks/:slug/preview` (`src/server/app.ts:738-745`). Section 3.7 makes `implement`, `check`, and `ack-protected-paths` strict by merging with `TargetSchema`, but omits `PreviewBodySchema`. An outdated client sending `{ action: "implement", taskId: "T03" }` to `/api/tasks/:slug/preview` will silently have `taskId` stripped and receive a full-graph cost preview. Note that `params.body` also includes preview envelope fields (`action`, `projectId`, `preset`, etc.), so strict validation must be applied to the full preview request schema.
- **Suggested Fix:** Define a strict `PreviewRequestSchema` for `POST /api/tasks/:slug/preview` (covering `projectId`, `action`, `agents`, `reviewsPerPlan`, `autoReview`, `preset`, `skipInitialSynthesis`, `wave`, `subtaskId`, and `builder`) and parse the body with it so outdated `taskId` or `action: "suggest"` returns HTTP 400.

### `S01-R01-F02` [MODERATE] `SUBTASK_NODE_JSON_SCHEMA` lacks `TNN` pattern and `renderSubtaskFiles` sorts `T100+` lexicographically
- **Category:** `schema-consistency` · **Anchor:** `S01 → 3.5 Subtask filenames`
- **Evidence:** Section 3.5 adds `SubtaskIdSchema = z.string().regex(/^T\d{2,}$/)` to Zod, and Section 4 says `T100` passes with "Sorting is unchanged". However, (1) `TASK_NODE_JSON_SCHEMA` (`src/schemas/jsonSchemas.ts:242`) currently has `id: { type: 'string', minLength: 1 }` without `pattern`, so the decomposer LLM is not constrained at structured-output time and only fails later in Zod; and (2) `renderSplitTaskFiles` (`src/engine/renderers.ts:331`) sorts with plain `a.id.localeCompare(b.id)` rather than numeric-aware `localeCompare(b.id, 'en', { numeric: true })` (used in `scheduler.ts:62`), which would sort `T100` before `T11`..`T99`.
- **Suggested Fix:** Add `pattern: '^T[0-9]{2,}$'` to `SUBTASK_NODE_JSON_SCHEMA.properties.id` (verifying CLI structured-output compatibility) and update `renderSubtaskFiles` to sort IDs with `a.id.localeCompare(b.id, 'en', { numeric: true })`.

### `S01-R01-F03` [MODERATE] Partial `.strict()` on config schemas diverges from `smartflows.schema.json` and misses misplaced legacy keys
- **Category:** `config-validation` · **Anchor:** `S01 → 3.6 Config failure`
- **Evidence:** Section 3.6 makes only the 5 direct parents of renamed keys strict, leaving `RawSmartFlowsConfigSchema`, `RawImplementationConfigSchema`, `ProposalsSlotSchema`, `TargetSubtasksSchema`, and other config objects non-strict. Because `schemas/smartflows.schema.json` already enforces `additionalProperties: false` on every config object, partial strictness creates a mismatch between JSON Schema validation and runtime Zod validation and allows misplaced legacy keys (e.g., top-level `suggestions` or `implementation.perTask`) to be silently stripped.
- **Suggested Fix:** Apply `.strict()` to all config object schemas in `src/schemas/config.ts` to match `schemas/smartflows.schema.json`, and ensure `web/src/model/settingsModel.ts` never emits extra transient UI properties when saving config.

### `S01-R01-F04` [MODERATE] Web UI rename inventory omits `ledger` doc key and `s01-vs-s02` quick-compare preset ID
- **Category:** `completeness` · **Anchor:** `S01 → 3.2 Proposal identifiers`
- **Evidence:** `web/src/model/docCatalog.ts` uses `key: 'ledger'` (line 109) for the Findings Ledger document and `id: 's01-vs-s02'` (line 258) for the two-proposal quick-compare preset. Section 3.2 lists `sug:`/`srev:` and Section 3.4 lists `task:`, but neither mentions `'ledger'` → `'findings-ledger'` or `'s01-vs-s02'` → `'p01-vs-p02'`.
- **Suggested Fix:** Add `docCatalog.ts` key `'ledger'` → `'findings-ledger'` and quick-compare preset ID `'s01-vs-s02'` → `'p01-vs-p02'` to the Web UI rename inventory (and update `docCatalog.test.ts`).

### `S01-R01-F05` [MINOR] `LedgerVerifier` is not an exported TS symbol, while other exported verifier symbols are omitted
- **Category:** `accuracy` · **Anchor:** `S01 → 3.3 Findings ledger identifiers`
- **Evidence:** Section 3.3 lists `LedgerVerifier` alongside `verifyLedger` as a code identifier to rename, but `src/engine/ledgerVerifier.ts` exports no class or type named `LedgerVerifier` (it only appears in comments, error strings, `MasterSheet.tsx:60`, and docs). Meanwhile, `src/engine/ledgerVerifier.ts` exports `LedgerVerificationResult`, `LedgerVerificationViolation`, `CodeLedgerTarget`, and `mergeCarriedForwardLedgerEntries` (re-exported via `src/index.ts`), which are missing from the table.
- **Suggested Fix:** Clarify that `LedgerVerifier` is a prose/UI/error/doc name and add `LedgerVerificationResult`, `LedgerVerificationViolation`, `CodeLedgerTarget`, and `mergeCarriedForwardLedgerEntries` to the Section 3.3 rename table.

### `S01-R01-F06` [MINOR] `SettingsView` does not consume structured `issues` on `GET /api/config` failures
- **Category:** `completeness` · **Anchor:** `S01 → 3.6 Config failure`
- **Evidence:** Section 3.6 states "`GET /api/config` should return [structured `issues`] too" because `SettingsView` already prefers them. However, in `web/src/features/settings/SettingsView.tsx:103-107`, `loadConfigAndPresets` catches errors with `setServerError(err?.message ?? String(err))` and never populates `setServerIssues(...)` from `err.issues`.
- **Suggested Fix:** Update `loadConfigAndPresets` in `web/src/features/settings/SettingsView.tsx` to also call `setServerIssues(err.issues)` when `err instanceof ConfigValidationError` (and update `fetchConfig` in `web/src/api.ts` to throw `ConfigValidationError` when `issues` are present).

## Must-Adopt Ideas

- **`S01-R01-A01` (S01) — Convert `ZodError` to `ConfigValidationError` in `loadProjectConfig` and `saveProjectConfig`:** Today `loadProjectConfig` and `saveProjectConfig` throw raw `ZodError`, causing CLI commands to dump raw JSON arrays on invalid config. Moving `toIssues` to a shared module and wrapping `ZodError` in `ConfigValidationError` gives both CLI and HTTP API clean, readable errors naming the offending key path.
- **`S01-R01-A02` (S01) — Strict request body validation on implementation action and preview HTTP endpoints:** Without `.strict()` on `implement`, `check`, `ack-protected-paths`, and `preview` bodies, an outdated client sending `{ "taskId": "T03" }` has `taskId` silently stripped to `{}`, which means "build/preview the entire graph". Strict body validation turns that hazard into a clean HTTP 400.
- **`S01-R01-A03` (S01) — Replace substring lookup in `SubtaskDagView.findSpecKey` with exact `subtasks/<id>-` prefix match:** `TaskDagView.findSpecKey` currently checks `p.includes(node.slug)` first, which can match the wrong file when one slug is a substring of another (e.g. `api` vs `api-routes`). Matching the exact `subtasks/<id>-` prefix eliminates the ambiguity.
- **`S01-R01-A04` (S01) — Rename `SmartFlows-Task` commit trailer to `SmartFlows-Subtask` across `TRAILER_LINE`, `commitTree`, and `listTrailerCommits` with forgery test:** S02 missed the `SmartFlows-Task` trailer in `src/engine/implementation/gitPlumbing.ts`. Updating all three places in lockstep preserves crash recovery and ensures agent-written commit messages cannot forge `SmartFlows-Subtask` trailers.
- **`S01-R01-A05` (S01) — Extend the recursive Zod/JSON-Schema parity test in `implementationConfig.test.ts` to cover `planning`:** The existing recursive Zod-vs-JSON-Schema parity test only walks `implementation`. Extending it to `planning` guarantees `src/schemas/config.ts` and `schemas/smartflows.schema.json` stay in sync after renaming `proposals`, `reviewsPerProposal`, and `targetSubtasks`.
- **`S01-R01-A06` (S02) — Apply `.strict()` uniformly across all Zod config object schemas in `src/schemas/config.ts`:** `schemas/smartflows.schema.json` already enforces `additionalProperties: false` on every config object. Applying `.strict()` uniformly across `src/schemas/config.ts` prevents silent key stripping anywhere in `smartflows.json` and eliminates drift between editor validation and runtime parsing.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `smartflows.json` in this repository contains only `$schema`, `version`, and `preset`, using none of the renamed keys. | **verified** | `smartflows.json` lines 1-5 contain only `"$schema": "./schemas/smartflows.schema.json"`, `"version": 1`, and `"preset": "plan-standard"`. |
| `src/schemas/config.ts` uses plain `z.object` (stripping unknown keys), whereas `schemas/smartflows.schema.json` already sets `additionalProperties: false`. | **verified** | Verified in `src/schemas/config.ts` (all schemas use `z.object(...)` without `.strict()`) and `schemas/smartflows.schema.json` (every object definition sets `"additionalProperties": false`). |
| `ImplementBodySchema` in `src/server/implementationRoutes.ts` strips unknown keys, so `{ "taskId": "T03" }` becomes `{}` and starts a full build. | **verified** | Verified in `src/server/implementationRoutes.ts` lines 95-106 (`ScopeSchema`, `CheckBodySchema`, `ImplementBodySchema` use plain `z.object` without `.strict()`, and empty options run the whole graph). |
| `loadProjectConfig` and `saveProjectConfig` in `src/engine/configLoader.ts` throw raw `ZodError`, while `toIssues` currently lives in `src/server/implementationRoutes.ts`. | **verified** | Verified in `src/engine/configLoader.ts` lines 84 and 107 (calling `RawSmartFlowsConfigSchema.parse(...)` directly) and `src/server/implementationRoutes.ts` line 39 (`export const toIssues`). |
| `TaskNodeSchema.id` is currently any non-empty string (`z.string().min(1)`) and `renderSplitTaskFiles` sanitizes only `slug` while numbering filenames by `pad2(idx + 1)`. | **verified** | Verified in `src/schemas/artifacts.ts` line 242 and `src/engine/renderers.ts` lines 331-334. |
| `TaskDagView.findSpecKey` currently matches a slug substring first before falling back to the ID. | **verified** | Verified in `web/src/features/workbench/TaskDagView.tsx` lines 167-171 (`splitTaskPaths.find((p) => p.includes(node.slug)) ?? splitTaskPaths.find((p) => p.toLowerCase().includes(node.id.toLowerCase()))`). |
| `TRAILER_LINE`, `commitTree`, and `listTrailerCommits` in `src/engine/implementation/gitPlumbing.ts` all reference `SmartFlows-Task`. | **verified** | Verified in `src/engine/implementation/gitPlumbing.ts` lines 171, 545, and 570. |
| `LedgerVerifier` is a symbol in `src/engine/ledgerVerifier.ts` alongside `verifyLedger`. | **incorrect** | `src/engine/ledgerVerifier.ts` exports `verifyLedger` and related types (`LedgerVerificationResult`, `LedgerVerificationViolation`, `CodeLedgerTarget`, `mergeCarriedForwardLedgerEntries`), but has no exported class or type named `LedgerVerifier`; `LedgerVerifier` appears only in comments, error messages, `MasterSheet.tsx:60`, and documentation. |

## Incompatible Design Forks

### Scope of `.strict()` on Zod config schemas
- **`S01`:** Apply `.strict()` only to the 5 direct parent schemas of renamed keys (`PlanningConfigPartialSchema`, `PlanningConfigSchema`, `CrossReviewSlotSchema`, `SynthesisSlotSchema`, `ImplementationBuilderSchema`) and explicitly leave the rest of the config tree non-strict.
- **`S02`:** Apply `.strict()` across all config object schemas in `src/schemas/config.ts` to match `additionalProperties: false` in `schemas/smartflows.schema.json`.
- **Recommendation:** Adopt S02's full `.strict()` across all config object schemas, paired with S01's conversion of `ZodError` into `ConfigValidationError` inside `loadProjectConfig` and `saveProjectConfig`. `schemas/smartflows.schema.json` already sets `additionalProperties: false` everywhere, so full `.strict()` removes schema-vs-runtime drift and catches misplaced legacy keys while keeping CLI and API errors readable.

### Git commit trailer naming (`SmartFlows-Task` vs `SmartFlows-Subtask`)
- **`S01`:** Rename the git commit trailer `SmartFlows-Task` to `SmartFlows-Subtask` across `TRAILER_LINE`, `commitTree`, `listTrailerCommits`, and recovery/forgery tests in `src/engine/implementation/gitPlumbing.ts`.
- **`S02`:** Does not rename `SmartFlows-Task` commit trailers (omitted from the rename inventory).
- **Recommendation:** Adopt S01's rename to `SmartFlows-Subtask`. The trailer records a subtask scope ID (`T01`), so leaving it as `SmartFlows-Task` violates clarification Q1 and the residual repository search gate; updating `TRAILER_LINE`, `commitTree`, and `listTrailerCommits` together preserves crash recovery and trailer-forgery stripping.

### Strict validation on HTTP implementation request bodies
- **`S01`:** Merge `implement`, `check`, and `ack-protected-paths` request body schemas with `TargetSchema` and make them `.strict()` so an outdated `{ taskId }` payload returns HTTP 400 rather than stripping `taskId` into `{}` and starting a full build.
- **`S02`:** Rename `taskId` to `subtaskId` in `src/server/implementationRoutes.ts` without making the request body schemas `.strict()`.
- **Recommendation:** Adopt S01's strict request body validation and extend it to `POST /api/tasks/:slug/preview` (see `S01-R01-F01`), preventing an outdated client from silently widening a single-subtask request to the entire graph.

### Renaming `TaskDagView.tsx` and "Task DAG" UI copy
- **`S01`:** Rename `TaskDagView.tsx` to `SubtaskDagView.tsx` and update UI copy from "Task DAG" to "Subtask DAG", matching `WaveSubtaskCard`, `SubtaskDiffSheet`, and `SubtaskSizingNotice`.
- **`S02`:** Rename `WaveTaskCard`, `TaskDiffSheet`, and `TaskSizingNotice`, but leave `TaskDagView.tsx` under its current filename.
- **Recommendation:** Adopt S01's rename to `SubtaskDagView.tsx` and "Subtask DAG" so the Web UI uses one consistent vocabulary for decomposed units while keeping `03-task-graph.json` and `taskGraph.ts` per Section 3.3 of the brief.
