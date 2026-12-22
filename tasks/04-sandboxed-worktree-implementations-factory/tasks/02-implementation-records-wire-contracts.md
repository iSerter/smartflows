# T02: Implementation records, engine ports, badges, command kinds and wire contracts

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/implementation.ts`, `src/schemas/implementation.test.ts`, `src/schemas/artifacts.ts`, `src/schemas/jsonSchemas.ts`, `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`, `src/engine/implementation/contracts.ts`, `src/engine/workflows.ts`, `web/src/model/taskPresentation.ts`, `web/src/model/taskPresentation.test.ts`, `src/index.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas/implementation.test.ts src/schemas/wireTypes.test.ts web/src/model/taskPresentation.test.ts src/engine/engine.test.ts`

---

## Goal
Lock all shared record, port and wire types so later modules can be built in parallel. No runtime behaviour changes for planning tasks.

## `src/schemas/implementation.ts` (Zod)
- `PauseReasonSchema` with exactly the sixteen reasons listed under *Locks, badges and typed pause reasons*.
- Write-once record schemas, each with `version: 1`, an ID and `createdAt`: run, run-end, build, check, code review, `CodeLedgerArtifactSchema`, landing, wave gate/fix attempt, escalation (`E01`), decision (`D01`), and `ImplementationIndexSchema`.
- Gate records carry both `treeSha` and `codeTreeSha` (tree with `tasksDir` removed). Checks also bind graph SHA, config hash and image digest. Landings hold parent SHA, commit SHA, patch ID, build ID and `taskSpecSha256`.
- Records produced by `unsafe-local` have `unsandboxed: true`.
- Check results separate `failed`, `timed-out` and `resource-killed`.
- `BuilderReportSchema`: summary, tests added, ledger entries, optional `noChangeReason`, optional escalation.
- `AmendSplitPayloadSchema`: changed, added, removed and unchanged IDs/nodes.
- `taskSpecSha256` input covers ID, slug, title, spec, owned paths and verify commands, never `wave` or `dependsOn`. Export the canonical input builder; keep Node hashing out of this file.

## Existing schemas
- `artifacts.ts`: add `implement` and `check` to `CommandKindSchema`; add `code_finding` and `integration_finding` to ledger entry kinds; add an optional manifest `implementation` pointer (`indexPath`, `sha256`). Old manifests must still parse.
- `jsonSchemas.ts`: output schemas for builder report, code review and amend split.

## `src/engine/implementation/contracts.ts`
Export types used across modules:
- `ImplementOptions` (`slug, wave, taskId, builder, sandbox, resume, fresh, note`) and `CheckOptions`.
- `GitFacts`, `CandidateTree`, `DiffAuditResult`, `GateOutcome` (success, or failure with a `PauseReason` and evidence), `HookRunner`, `CheckRunner`, `BuilderInvoker`, `ReviewInvoker`, `Lander`.
- `ImplementationState` and `ImplementationTaskState`, the output of `evaluateImplementationState()`.
- `MilestoneEvent` with kinds `wave-complete`, `paused`, `escalated`, `ready-to-merge`, and awaited `OnMilestone`.
- The exported constant `PROTECTED_PATH_GLOBS` from the plan's diff audit table.

## Wire types and compile fixes
- Add badges `IMPLEMENTING`, `IMPLEMENTATION_PAUSED`, `PLAN_INVALIDATED`, `READY_TO_MERGE`.
- Add zero-import `ImplementationStateWire` (waves, tasks, gates, pass badges, pause reason, escalation, warnings, branch, tip) and the live event `implementation-updated`. Add compile-time parity tests against engine types.
- In `workflows.ts`, change only the `SmartFlowsLiveEvent` union.
- In `taskPresentation.ts`, add minimal rows and `deriveNextAction` branches so exhaustive code compiles. T14 completes the UX.
- Export the new modules from `src/index.ts`.

## Tests
Round-trip every record, reject malformed SHAs and unknown reasons, and parse an old manifest and ledger.
