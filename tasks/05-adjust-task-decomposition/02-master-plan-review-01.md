# Master Plan Review `M-R01` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-medium`, family: `google`)
- **Target Master SHA-256:** `ea3353fd5ee3`

## Summary

Master Plan `02-master-plan.md` is concise, concrete, and verified against the current codebase. All data contracts, file paths, edge cases, security guardrails, and verification steps are specified with sufficient precision for deterministic task decomposition. All 10 spot-checked adopted ledger entries from `data/02-ledger.json` are substantiated under their cited headings, and the single rejected finding (`S01-R01-F01`) is justified by Codex strict-schema compatibility while preserving the soft-target guarantee. Approved with zero blocking issues.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Data contracts, schemas, and file paths are concrete enough for deterministic task decomposition | PASS | All target files exist and match the current codebase (`SynthesisSlotSchema` in `src/schemas/config.ts`, 4 presets in `src/schemas/presets.ts`, `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA` in `src/schemas/jsonSchemas.ts`, `TaskGraphArtifactSchema` in `src/schemas/artifacts.ts`, `AmendSplitPayloadSchema` in `src/schemas/implementation.ts`, `runSplit` in `src/engine/workflows.ts`, `previewBatchCost` in `src/engine/configLoader.ts`, `delegateActionToServer` unwrapping `res.json.result` in `src/cli/serverClient.ts`, `TaskDagView.tsx`, `ApproveSheet.tsx`, `PlanningTab.tsx`, `settingsModel.ts`). New `src/schemas/taskSizing.ts` API and `sizing` schema shapes are fully specified. |
| Error handling, edge cases, security guardrails, and concurrency/atomicity are addressed without hand-waving | PASS | All 14 edge cases (empty/omitted justification, boundary counts, legacy artifacts/configs, amend retries, older server delegation, invalid min/max bounds, Wave 0 single-task) and untrusted-text sanitization rules (CLI ANSI/control stripping, plain React text, `fenceUntrusted()` in amend prompt) are explicitly specified. Existing `withTaskLock`, atomic writes, approval gate, and DAG normalization guarantees are preserved unchanged. |
| Verification strategy is concrete and covers all brief deliverables with zero-token tests | PASS | Specifies `pnpm typecheck && pnpm test && pnpm build`, enumerates exact test files and cases (including fake-provider fixture updates across `engine.test.ts`, `service.replan.test.ts`, `scenarios.e2e.test.ts`, and `isolation.e2e.test.ts`), and includes a targeted manual verification checklist plus post-merge quality evaluation. |
| Adoption Spot-Check: sampled `adopted` ledger entries appear in substance under their cited `targetHeading` in `02-master-plan.md` | PASS | Spot-checked 10 adopted entries across `S01-R01` and `S02-R01` (including the adapted adoption of `S01-R01-A06` and the conflict resolution between `S02-R01-F01` and rejected `S01-R01-F01`). Every sampled entry appears in substance under its cited heading with matching rationale in `data/02-decisions.json`. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `S02-R01-A01` | `### Optional Wave 0: start at Wave 1 without shared contracts` | YES | Section explicitly replaces the Wave 0 rule so Wave 0 is used only for shared contracts (`isSharedContractWave0: true`) and otherwise starts at `wave: 1` (`isSharedContractWave0: false`), citing `taskGraph.ts:88`. |
| `S02-R01-A02` | `### Saving the target and justification in `runSplit`` | YES | Step 3 specifies building `sizing` after normalization, always saving `targetTasks`, and saving trimmed `justification` only when `tasks.length > max` and non-empty. |
| `S02-R01-A03` | `### Web UI feedback and settings` | YES | Preview note bullet specifies adding `Soft target: 3–10 tasks. A split may exceed it with a justification.` (using configured values) in the `split` branch of `previewBatchCost`, surfaced automatically in `ApproveSheet` via `BatchPreviewBox`. |
| `S02-R01-A04` | `### Web UI feedback and settings` | YES | Wave 0 label bullet specifies gating `"Shared contract"` on `waveNum === 0 && nodes.some((n) => n.isSharedContractWave0)`. |
| `S02-R01-A05` | `## Security & Policy Guardrails` | YES | Untrusted justification text bullet specifies ANSI removal followed by control-char/newline replacement in the CLI formatter, plain React text rendering in Web UI, and `fenceUntrusted()` in the amend prompt. |
| `S02-R01-A06` | `### Schemas: required output string, lenient Zod field` | YES | Schema table and decision prose specify `sizeJustification` as a required plain string (no `minLength`) in `TASK_GRAPH_OUTPUT_JSON_SCHEMA` and `AMEND_SPLIT_OUTPUT_JSON_SCHEMA`, with `z.string().optional()` in the Zod payload schemas. |
| `S02-R01-A07` | `### Web UI feedback and settings` | YES | `settingsModel.ts` bullet specifies updating `RawConfigObject` and filling `DEFAULT_TARGET_TASKS` in `computePreviewEffective` when a `synthesis` override omits `targetTasks`, paired with a parity test against `resolveEffectiveConfig`. |
| `S02-R01-A08` | `### Saving the target and justification in `runSplit`` | YES | Step 2 specifies returning `{ graph, sizeJustification }` from the `amend` closure only after `applyAmendSplit` succeeds so rejected attempt text is never persisted. |
| `S01-R01-A03` | `### Web UI feedback and settings` | YES | Specifies rendering `TaskSizingNotice` in both the plain DAG and the early-returning Wave Board branch of `TaskDagView.tsx`, and above the split preview in `ApproveSheet.tsx`. |
| `S01-R01-A06` | `### Amend prompt scope and prior justification` | YES | Specifies including the prior saved justification in the amend prompt as fenced untrusted text and instructing the decomposer to return or update it, while transparently documenting why code-level copying was rejected (consistent with `S02-R01-A08` and `D05`). |

## Blocking Issues

_None._

## Non-Blocking Notes

- Consider pinning the exact file path for the shared `TaskSizingNotice` React component (e.g., `web/src/features/workbench/TaskSizingNotice.tsx`) and noting the optional `sizing` field addition to `TaskDagView`'s local `taskGraph` prop type during task decomposition.
- In `web/src/guards.test.ts`, consider adding an explicit assertion that `src/schemas/taskSizing.ts` (or `web/src` imports) does not import `zod`, so the browser-boundary invariant is enforced automatically rather than relying solely on code review.
