# Cross-Review `S02-R01` of Plan Suggestion `S02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `76f194134724`
- **Sibling Plans Compared:** `S01`

## Executive Summary

S02 is a thorough, mostly accurate rename inventory. It covers clarifications Q1 and Q2, the filename-from-ID fix, config strictness, the gitignore policy and most identifiers. Two gaps need fixing before it can serve as a master plan. It never mentions the `SmartFlows-Task` commit trailer, which drives landing recovery and forgery stripping. It also renames `taskId` to `subtaskId` in API bodies whose Zod schemas strip unknown keys, so a stale single-task request would become a full build. Its residual audit would miss several old names, the CLI would still print raw Zod JSON for an outdated config, and the Web UI's slug-first spec lookup is left as is. S01 covers all of these and is the better base. S02 contributes the fuller schema and field inventory, the JSON Schema ID pattern and explicit fixture guidance.

## Findings

### `S02-R01-F01` [MAJOR] The `SmartFlows-Task` commit trailer is missing from the rename and from the audit
- **Category:** `correctness` · **Anchor:** `S02 → 3.5 Engine, Renderers, Verifier & Implementation Modules`
- **Evidence:** S02 never mentions trailers. `src/engine/implementation/gitPlumbing.ts` uses the old term in three coupled places: `TRAILER_LINE` (line 171) strips forged trailers, `commitTree` (line 545) writes `SmartFlows-Task`, and `listTrailerCommits` (line 570) reads it through `trailer('Task')`. `landing.ts`, `waveGate.ts` and `artifactCommit.ts` depend on that reader. Clarification Q1 asks for the rename everywhere, including the implementation engine. If an implementer renames only the writer, recovery finds no landings; if the strip regex is missed, agent text can forge the new trailer. S02's audit terms do not include `SmartFlows-Task`, so the omission would go unnoticed. The value is a scope ID that can also be `W0` (`gitPlumbing.test.ts:164`), so the new name needs an explicit decision.
- **Suggested Fix:** Add the trailer to the implementation rename table. Change `TRAILER_LINE`, `commitTree` and `listTrailerCommits` together, and update the tests in `gitPlumbing.test.ts`, `landing.test.ts`, `artifactCommit.test.ts`, `taskRunner.test.ts` and `recovery.e2e.test.ts`. Use `SmartFlows-Subtask` as in S01, and note that wave-fix commits carry a `W<N>` scope in it. Test that a forged new trailer is stripped and that recovery works from the new trailer.

### `S02-R01-F02` [MAJOR] A stale `taskId` body would silently widen to a full build
- **Category:** `safety` · **Anchor:** `S02 → 3.6 CLI, HTTP API & GitHub Layer`
- **Evidence:** Section 3.6 renames the body field to `subtaskId` but does not make the schemas strict. In `src/server/implementationRoutes.ts`, `ScopeSchema`, `CheckBodySchema` and `ImplementBodySchema` (lines 96-106) are plain `z.object`, which strips unknown keys. After the rename, `{ "taskId": "T03" }` parses to `{}`. The comment on `readBody` (line 51) says `{}` would start a full run. An outdated browser tab or CLI could therefore start an unintended build of every remaining subtask. S02 recognises this stripping problem for config but not for the API.
- **Suggested Fix:** Merge each `implement`, `check` and `ack-protected-paths` body schema with the `TargetSchema` fields (`projectId`, `repoRoot`, `wait`) and make the result strict, since both schemas parse the same body. Confirm the fields sent by `implementCommands.ts` and the Web UI first. Apply the same rule to the preview body where practical. Test that an old `taskId` body returns 400 and starts no run, and that `?task=` on the diff route returns 400.

### `S02-R01-F03` [MODERATE] `.strict()` alone does not give the CLI a readable config error
- **Category:** `error-handling` · **Anchor:** `S02 → 3.3 Configuration & Presets (`src/schemas/config.ts`, `src/schemas/presets.ts`, `schemas/smartflows.schema.json`)`
- **Evidence:** The brief requires a normal, readable validation error. S02 states that `.strict()` guarantees this for `loadProjectConfig()` and `PUT /api/config`. `loadProjectConfig` (`src/engine/configLoader.ts:86`) calls `RawSmartFlowsConfigSchema.parse` directly, and `src/cli/bin.ts:1015` prints `err.message`, which for a Zod 3 error is a JSON dump of the issues. Only `PUT /api/config` converts `ZodError` into `ConfigValidationError` (`src/server/app.ts:458`). `GET /api/config` (line 434) also returns the raw message.
- **Suggested Fix:** Convert `ZodError` into `ConfigValidationError` inside `loadProjectConfig` and `saveProjectConfig`, and move `toIssues` out of the server module into a shared one. Return `issues` from `GET /api/config`. Assert that the message names the path and the key and is not JSON.

### `S02-R01-F04` [MODERATE] The residual audit would miss many old names
- **Category:** `verification` · **Anchor:** `S02 → 6. Verification Strategy`
- **Evidence:** Section 6 item 4 searches for `02-ledger` and `ledger-`, which do not match `ledgerPath`, `ledgerEntries`, `ledgerCheck`, `LedgerArtifactSchema` or the label `Adoption Ledger`. As written, `taskIds` does not match `landedTaskIds` or `readyTaskIds` in a case-sensitive search. `TaskNode`, `SmartFlows-Task`, `Task DAG`, `SNN` and `SXX` are absent. Real leftovers of this kind include `Adoption ledger` in `web/src/features/workbench/ProvenancePopover.tsx:75`, a file S02 does not list, and `Execution Task DAG` in `TaskDagView.tsx:246`. The plan nevertheless claims to confirm zero remaining hits.
- **Suggested Fix:** Use S01's four `rg` commands, including the case-insensitive ledger search that filters out `findings ledger`, and add `Task DAG`. Follow them with a manual review of the remaining uses of `task` in prompts, CLI help, UI copy and docs. Add `ProvenancePopover.tsx` and `ReaderCanvas.tsx` to the file list.

### `S02-R01-F05` [MODERATE] The Web UI spec lookup still matches by slug substring
- **Category:** `correctness` · **Anchor:** `S02 → 3.7 Web UI (`web/src/`)`
- **Evidence:** `findSpecKey` in `web/src/features/workbench/TaskDagView.tsx:181-186` picks the first path that includes `node.slug`, and tries the ID only if that fails. A slug such as `api` can therefore open the spec of `api-routes`. S02 makes filenames carry the ID but lists `TaskDagView.tsx` only as a generic update, so the UI would not use the new guarantee.
- **Suggested Fix:** Match the exact `subtasks/<id>-` prefix instead of the slug, and add a test with overlapping slugs.

### `S02-R01-F06` [MODERATE] Making every config object strict goes beyond the rename
- **Category:** `scope` · **Anchor:** `S02 → 3.3 Configuration & Presets (`src/schemas/config.ts`, `src/schemas/presets.ts`, `schemas/smartflows.schema.json`)`
- **Evidence:** Section 3.3 adds `.strict()` to about 24 schemas, including `ConcurrencyConfigSchema`, `ServerConfigSchema`, `SafetyConfigSchema` and all GitHub schemas. None of these contains a renamed key. The four renamed keys sit directly under `planning`, `planning.crossReview`, `planning.synthesis` and `implementation.builder`. The wider change would start rejecting unrelated unknown keys that load today, while the brief says to keep unrelated refactoring out. It does match the published schema, which already sets `additionalProperties: false`, so the end state is reasonable but the scope is not required.
- **Suggested Fix:** Limit strictness to the partial and full planning schemas, `CrossReviewSlotSchema`, `SynthesisSlotSchema` and `ImplementationBuilderSchema`. If full strictness is preferred, record it as a deliberate behavior change with its own tests. For `TargetSubtasksSchema`, `.strict()` must come before `.refine()`, because `ZodEffects` has no `.strict()`.

### `S02-R01-F07` [MODERATE] No bootstrap or upgrade guidance for work in progress
- **Category:** `operability` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** This task's own folder uses the old names (`01-plan-suggestion-01.md`, `01-plan-suggestion-02.md`), and S02 rules out dual reads and migration. It does not say that the new build cannot continue task 06 itself, that a running `smartflows serve` must be restarted, or that an implementation branch with old records and trailers cannot be recovered. Someone switching builds mid-task would see an apparently empty task.
- **Suggested Fix:** State that the old build stays in use until task 06 is finished, that the server must be restarted after the upgrade, and that in-flight implementation runs must be finished or discarded first.

### `S02-R01-F08` [MINOR] Subtask-only names are left behind or unspecified
- **Category:** `consistency` · **Anchor:** `S02 → 3.7 Web UI (`web/src/`)`
- **Evidence:** Section 3.7 renames `WaveTaskCard`, `TaskDiffSheet` and `TaskSizingNotice` but keeps `TaskDagView.tsx`, which displays the same decomposed units. Section 3.5 covers the runner's exports with `runSubtask, etc.`, although the brief asks the plan to list the exact identifiers. The agent run labels `suggest:<id>` and `suggest:<id>:heading-retry` (`src/engine/workflows.ts:1369` and `1402`) are not listed, nor is `docs/problems/weak-planning/weak-planning-problem.md`, which contains old artifact names.
- **Suggested Fix:** Rename `TaskDagView` to `SubtaskDagView`, list the runner and scheduler symbols as S01 does, add the `propose:` run labels, and either update the weak-planning document or record it as a historical exception.

### `S02-R01-F09` [MINOR] Two edge-case descriptions overstate what the code does
- **Category:** `accuracy` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** Section 4 item 2 says `runSplit()` recreates the directory atomically inside `withTaskLock`. The code (`src/engine/workflows.ts:2890-2911`) removes the directory and writes files one by one under the lock; the lock serialises writers, but a crash can leave a partial directory. Separately, enforcing `/^T\d{2,}$/` makes a split with an ID such as `T1` fail where the current `z.string().min(1)` accepts it, yet Section 1 does not list this among its behavior exceptions.
- **Suggested Fix:** Replace `atomically` with `under the task lock`. List the ID format check as a deliberate guard, and test that `T09` and `T100` pass while `T1` and `../T01` fail with a clear error.

## Must-Adopt Ideas

- **`S02-R01-A01` (S02) — Enforce the TNN format in both Zod and the output JSON Schema:** The ID becomes part of a file path. S02 adds the pattern to `SubtaskNodeSchema` and to `SUBTASK_NODE_JSON_SCHEMA`, so the decomposer is told the format as well as being checked against it. Existing schemas in `jsonSchemas.ts` do not use `pattern`, so confirm that each provider's structured output accepts it.
- **`S02-R01-A02` (S02) — Use the per-file schema and field inventory:** Section 3.4 maps persisted and wire fields file by file, including `WaveGateRecord`, `DecisionRecord`, `EscalationRecord.source.kind` and `sizing.targetSubtasks`. The brief asks for exact identifiers, and this is the most complete list of record fields.
- **`S02-R01-A03` (S02) — Update fake-provider prompt matchers in lockstep with the prompts:** Tests select responses with `promptIncludes` strings such as `authoring Plan Suggestion` and ``conducting Cross-Review `S01-R01` `` (`engine.test.ts:537-581`). The compiler cannot catch a mismatch, so the plan must name this coupling.
- **`S02-R01-A04` (S01) — Rename the commit trailer as one coupled change:** The strip regex, writer and reader must agree, or crash recovery and forgery protection break. S01 includes both the rename and a forged-trailer test.
- **`S02-R01-A05` (S01) — Make implementation request bodies strict:** A stripped `taskId` would turn a single-subtask request into a full build. Rejecting it with 400 prevents unintended agent runs.
- **`S02-R01-A06` (S01) — Convert Zod config failures into `ConfigValidationError` in the loader:** This gives the CLI and `GET /api/config` the readable error the brief requires, using an existing error class.
- **`S02-R01-A07` (S01) — Look up subtask specs by exact ID prefix in the Web UI:** It uses the new filename guarantee and removes the wrong match between overlapping slugs.
- **`S02-R01-A08` (S01) — Use the broader residual search and document the bootstrap risk:** The case-insensitive searches catch names S02's list misses, and the bootstrap note prevents the new build from being run against this task's old-name folder.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| Split filenames come from the sorted array index rather than the subtask ID. | **verified** | `src/engine/renderers.ts:329-332` sorts by wave then ID and builds the name with `pad2(idx + 1)`. |
| Plain Zod config objects would silently ignore outdated keys such as `planning.suggestions`, `targetTasks` and `perTask`. | **verified** | `src/schemas/config.ts` uses `z.object` without `.strict()` throughout, and the parents of these keys are optional or have defaults. |
| `schemas/smartflows.schema.json` already sets `additionalProperties: false`. | **verified** | It is set at the root and on every fixed-shape config object. Maps such as `agents`, `fallbacks`, `perWave` and `perTask` accept arbitrary keys by design. |
| Adding `.strict()` guarantees that `loadProjectConfig()` and `PUT /api/config` both fail with a readable validation error. | **incorrect** | Only the PUT route converts `ZodError` (`src/server/app.ts:458`). `loadProjectConfig` throws it unchanged, and `src/cli/bin.ts:1015` prints its JSON message. |
| Duplicate subtask IDs are rejected before any files are written. | **verified** | `indexTasksOrThrow` in `src/engine/taskGraph.ts:168-175` throws on duplicates in both normal and amend mode, before `runSplit` renders files. |
| `runSplit()` removes and recreates the rendered directory atomically inside `withTaskLock`. | **incorrect** | It runs under the lock, but `src/engine/workflows.ts:2897-2903` uses `rmSync`, `mkdirSync` and then one write per file, so the directory replacement is not atomic. |
| The staged conflict ledger is `.smartflows/staging/02-ledger.candidate-vNN.json`. | **verified** | `src/engine/locks.ts:490-492` builds the tag `candidate-v${pad2(nextRevision)}` and uses it in that path. |
| `classifyFile()` uses an anchored pattern built from `ID_PREFIX`, so a `findings-ledger-` prefix works. | **verified** | `src/engine/implementation/records.ts:110` builds `^${ID_PREFIX[kind]}(\\d{2,})${suffix}$`. |
| The implementation diff route uses `?task=` and returns 400 when it is missing. | **verified** | `src/server/implementationRoutes.ts:307-308`; the web client sends it at `web/src/api.ts:473`. |
| `suggestMilestones` and `closestSuggestion` are ordinary-English uses that can stay. | **verified** | `src/schemas/taskSizing.ts:18` flags a milestone hint, and `MarkdownReader.tsx:197` passes the closest heading match. Neither refers to a plan proposal. |
| This repository's `smartflows.json` needs verification rather than key renames. | **verified** | The file contains only `$schema`, `version` and `preset`. |
| `pnpm typecheck` covers both the Node and Web projects. | **verified** | `package.json:59` runs `tsc --noEmit` for the root, `web/tsconfig.json` and `web/tsconfig.test.json`. |

## Incompatible Design Forks

### Scope of config strictness
- **`S02`:** Make every config object strict, including concurrency, server, safety and GitHub, to mirror the published JSON Schema.
- **`S01`:** Make only the direct parents of the four renamed keys strict and leave the rest of the tree unchanged.
- **Recommendation:** Choose S01. It fully meets the outdated-config requirement without newly rejecting unrelated keys, which fits the brief's limit on unrelated changes. Full strictness can follow separately.

### How config validation errors are presented
- **`S02`:** Rely on Zod's `unrecognized_keys` error from `.strict()`.
- **`S01`:** Convert `ZodError` to `ConfigValidationError` in the load and save functions, and return structured issues from `GET /api/config`.
- **Recommendation:** Choose S01. The CLI prints `err.message`, which is raw JSON for a Zod error, so S02's approach does not meet the readability requirement there.

### Handling of old fields in implementation API bodies
- **`S02`:** Rename `taskId` to `subtaskId` and leave the body schemas non-strict.
- **`S01`:** Merge the target fields into each body schema and make it strict, so an old `taskId` returns 400.
- **Recommendation:** Choose S01. Silent stripping can start a build of the whole graph.

### Commit trailer name
- **`S02`:** Does not address the trailer, so `SmartFlows-Task` would remain or be changed ad hoc.
- **`S01`:** Rename it to `SmartFlows-Subtask` in the strip regex, writer and reader together.
- **Recommendation:** Choose S01, because clarification Q1 covers the implementation engine. Document that the trailer holds a `W<N>` scope for wave-fix commits.

### Name of the DAG view component
- **`S02`:** Keep `TaskDagView.tsx` and update its contents.
- **`S01`:** Rename it to `SubtaskDagView` and use the label `Subtask DAG`.
- **Recommendation:** Choose S01. The view shows decomposed units, and S02 already renames its sibling components for the same reason.
