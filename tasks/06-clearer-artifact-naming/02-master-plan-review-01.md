# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `0b07ae8f0fb3`

## Summary

Master Plan `02-master-plan.md` is approved for task decomposition. It is concrete and self-contained across data contracts, file paths, config strictness, readable error handling, strict HTTP request validation, commit trailer coupling, lock matrix invariants, and verification, and all spot-checked ledger adoptions are substantiated under their cited headings.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Data contracts, schemas, and field inventories are concrete enough for deterministic task decomposition | PASS | The plan provides a complete per-file inventory of persisted, wire, config, CLI, HTTP API, commit trailer, and Web UI identifiers, plus an explicit list of names that stay unchanged. |
| File paths, renames, and layout are unambiguous | PASS | All artifact paths (proposals, proposal reviews, findings ledgers, subtasks/TNN-<slug>.md, staging, sandbox context), renamed source/test files, and docs are explicitly enumerated. |
| Error handling, validation strictness, and failure modes are fully specified | PASS | Covers full `.strict()` on fixed-shape Zod config schemas (with `.strict()` before `.refine()` on `TargetSubtasksSchema`), shared `toIssues` in `src/schemas/zodIssues.ts`, `ConfigValidationError` in `loadProjectConfig`/`saveProjectConfig` and `GET /api/config`, strict merged action bodies and `PreviewRequestSchema` (including `slug`), `SubtaskIdSchema` (`/^T\d{2,}$/`), and upgrade/bootstrap risks. |
| Concurrency and lock semantics are preserved and verified | PASS | Explicitly reuses `COMMAND_CONFLICT_MATRIX` and `locks.matrix.test.ts` to prove lock decisions are unchanged after renaming `suggest`/`review-suggestion` to `propose`/`review-proposal`, and documents `runSplit` lock behavior and non-atomic directory replacement. |
| Verification strategy is concrete and covers blind spots | PASS | Specifies targeted unit/integration tests, root-level Zod/JSON-Schema parity test with `ZodEffects` unwrapping and strictness assertions, zero-token `FakeProvider` lifecycle file/key walk, broad residual `rg`/`git ls-files` searches with expected exceptions, CLI `pattern` compatibility check, and manual Web UI checks for `any`-typed views. |
| Adoption Spot-Check confirms ledger entries appear in substance under cited headings | PASS | Spot-checked 10 representative `adopted` entries across all 10 distinct target headings in `data/02-ledger.json` (covering all 17 entries); every item is present in concrete substance under its exact cited heading in `02-master-plan.md`. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `S02-R01-A01` | `### Subtask IDs and filenames` | YES | Substantively specifies `SubtaskIdSchema = z.string().regex(/^T\d{2,}$/)`, matching `pattern: '^T[0-9]{2,}$'` on `SUBTASK_NODE_JSON_SCHEMA.properties.id`, and pre-merge CLI compatibility check. |
| `S02-R01-A02` | `### Persisted and wire field inventory` | YES | Contains a file-by-file persisted and wire field table covering `findings.ts`, `artifacts.ts`, `jsonSchemas.ts`, `implementation.ts`, `contracts.ts`, and `wireTypes.ts` (including wave gates, decisions, escalation sources, sizing, and wire types). |
| `S02-R01-A03` | `### Prompts and test fixtures` | YES | Requires updating `FakeProvider` `promptIncludes` matchers in lockstep with `rubrics.ts` and `implementation/prompts.ts` and enumerates the affected test files. |
| `S02-R01-F01` | `### Commit trailer` | YES | Specifies coupled rename of `SmartFlows-Task` to `SmartFlows-Subtask` across `TRAILER_LINE`, `commitTree`, and `listTrailerCommits`, documents `W<N>` scope, lists dependent tests, and adds `SmartFlows-Task` to residual search and forgery test assertions. |
| `S01-R01-F01` | `### Strict implementation request bodies` | YES | Defines strict `PreviewRequestSchema` parsed before resolving config, enumerating all 11 allowed fields including `slug` (matching `previewBatchApi` serialization) and the renamed `action` enum, so stale `taskId` or `suggest` returns 400. |
| `S02-R01-F02` | `### Strict implementation request bodies` | YES | Merges `implement`, `check`, and `ack-protected-paths` bodies with `TargetSchema` into strict schemas parsed once, stripping target fields before engine calls so stale `taskId` returns 400 before work starts. |
| `S01-R01-A01` | `### Readable configuration errors` | YES | Moves `toIssues` to shared `src/schemas/zodIssues.ts`, converts `ZodError` to `ConfigValidationError` in both `loadProjectConfig` and `saveProjectConfig`, returns `issues` from `GET /api/config`, and updates `SettingsView.loadConfigAndPresets`. |
| `S01-R01-A03` | `### Subtask spec lookup` | YES | Replaces both substring lookups in `findSpecKey` with an exact `subtasks/<id>-` prefix match extracted into a pure testable function and tested with overlapping slugs `api` and `api-routes`. |
| `S01-R01-A05` | `### Config parity test` | YES | Extends recursive parity test in `implementationConfig.test.ts` to start from the config root, unwrap `ZodEffects` for `targetSubtasks`, assert strictness on every compared Zod object, and update expected object count. |
| `S01-R01-A06` | `### Configuration keys and strictness` | YES | Applies `.strict()` uniformly across all fixed-shape Zod config objects in `config.ts` (including `EffectiveSmartFlowsConfigSchema`, with `.strict()` before `.refine()` on `TargetSubtasksSchema`) while keeping free-key maps open with strict object values. |

## Blocking Issues

_None._

## Non-Blocking Notes

- In `implementationConfig.test.ts`, extending `compare()` to also recurse into `ZodRecord` (`t.valueSchema` vs `j.additionalProperties`) will additionally verify key parity and strictness for `AgentConfigSchema` under `agents`.
- `SettingsView.tsx` currently contains `parseConfigIssues()`, which parses raw JSON `ZodError` strings as well as `Config error: <path> references unknown agent ...`. Once `loadProjectConfig` and `saveProjectConfig` convert `ZodError` to `ConfigValidationError`, the `Config error:` regex branch is still useful unless `validateAgentReferences` also throws `ConfigValidationError`.
