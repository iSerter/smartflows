# T08: Open findings list and optional, reviewed clean-up

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T07`
- **Owned Paths:** `src/engine/implementation/codeReview.ts`, `src/engine/implementation/codeReview.test.ts`, `src/engine/implementation/codeReview.rounds.test.ts`, `src/engine/implementation/codeReview.findingsLedger.test.ts`, `src/engine/implementation/reviewerAssignment.ts`, `src/engine/implementation/reviewerAssignment.test.ts`, `src/engine/findingsLedgerVerifier.ts`, `src/engine/findingsLedgerVerifier.code.test.ts`, `src/engine/implementation/diffAudit.ts`, `src/engine/implementation/diffAudit.test.ts`, `src/engine/implementation/candidates.ts`, `src/engine/implementation/builder.ts`, `src/engine/implementation/builder.test.ts`, `src/engine/implementation/state.ts`, `src/engine/implementation/state.test.ts`, `src/engine/implementation/service.ts`, `src/engine/implementation/service.test.ts`, `src/engine/implementation/preflight.ts`, `src/engine/implementation/preflight.test.ts`, `src/engine/implementation/waveGate.ts`, `src/engine/implementation/waveGate.test.ts`, `src/engine/implementation/subtaskRunner.ts`, `src/engine/implementation/subtaskRunner.test.ts`, `src/engine/implementation/subtaskRunner.resume.test.ts`, `src/engine/implementation/scheduler.ts`, `src/engine/implementation/scheduler.test.ts`, `src/engine/implementation/landing.recovery.test.ts`, `src/engine/implementation/recovery.e2e.test.ts`, `src/engine/implementation/cleanup.e2e.test.ts`, `src/engine/implementation/prompts.ts`, `src/engine/implementation/prompts.test.ts`, `src/engine/implementation/render.ts`, `src/engine/implementation/testing/**`, `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/cli/implementCommands.ts`, `src/cli/implementCommands.test.ts`, `src/server/implementationRoutes.ts`, `src/server/implementationRoutes.test.ts`, `src/server/app.ts`
- **Verification Commands:**
  - `pnpm test src/engine/implementation/cleanup.e2e.test.ts src/engine/implementation/codeReview.findingsLedger.test.ts src/engine/implementation/codeReview.rounds.test.ts src/engine/implementation/subtaskRunner.resume.test.ts src/engine/implementation/waveGate.test.ts src/engine/implementation/state.test.ts`
  - `pnpm test src/engine/implementation/scheduler.test.ts src/engine/implementation/service.test.ts src/engine/implementation/landing.recovery.test.ts src/engine/implementation/recovery.e2e.test.ts src/engine/findingsLedgerVerifier.code.test.ts src/engine/implementation/diffAudit.test.ts`
  - `pnpm test src/engine/configLoader.implementation.test.ts src/cli/implementCommands.test.ts src/server/implementationRoutes.test.ts`
  - `pnpm test:browser`

---

# T08: Findings list and clean-up

This is work package **G**. Read `Open findings and optional clean-up` completely, with its gap table, flow and failure rules, plus `Landing and clean-up` and `Reviews and human decisions`. The plan's tables are the specification. The notes below add where the changes go and which traps to avoid.

This stays one subtask, because listing, ownership, cut-off, recovery and next commands only make sense and can only be tested together.

## List
`listMinorFindings(records)` next to `listOpenCodeFindings` in `codeReview.ts`. `MODERATE` and `MINOR` findings since the last fresh start of their scope without an answering ledger entry. **Answers count only if their build landed.** Fill `minorFindings` in `state.ts`, with `maybeFixed` when the reviewed tree differs from the landed one. Show the list and `manualWork` in the CLI with `READY_TO_MERGE` and in `04-implementation.md`, which must stay byte-deterministic.

## Starting
- `--cleanup` in the CLI, `cleanup` in `ImplementBodySchema` and `PreviewRequestSchema` (both stay strict), and `selection.cleanup` in the run record.
- `implementTask`, `prepareImplement` and `refuseEarly` return early for a ready task today. Each needs a branch for clean-ups and the refusals listed under `HTTP and preview`.
- The preview counts the clean-up builder and **all** integration passes, and sets `cleanupFindingCount`. Preflight includes the clean-up builder as an author.
- `--cleanup` with `--yes` or `--detach` never records a consent or an acceptance.

## Running in `W<last>`
- `cleanupFindingIds` on the build record survives repairs and hook and lockfile builds (`adoptTree` spreads the previous build), and refills the open findings each round.
- The clean-up owns the paths of all subtasks. Once one has landed, later fixes of the last wave do too.
- `checkLedger` runs whenever the IDs are set, although `W<last>` may have no blocking findings. The verifier accepts and requires exactly these findings of other scopes.
- `prepareRound` and `judge` look up severity, evidence and location across all scopes. The integration prompt lists every answered finding and asks the reviewer to verify each answer, or to reopen it.
- A run resumes only builds of its own kind.
- The clean-up prompt does not offer `escalation` or `plan_invalidated`. If one is returned anyway, stop before landing with `review-blocked`, show the evidence, and write **no** `EscalationRecord`.

## Cut-off
When a build with `cleanupFindingIds` has landed, also as a no-op, the `W<last>` gate and all `W<last>` integration reviews from before that landing stop counting. Compute this from the landing record in one helper and use it in `state.ts` (gate and `evaluatePasses`), `waveGate.ts` and the standing rejections in reviewer assignment. Check results are not affected.

## Protected paths
Accept `ack-protected-paths --subtask W<N>`. Ignore acceptances of `W<N>` that are older than its latest landing, in `candidates.ts` and in the state. This rule is only for wave scopes; subtasks behave as today.

## Stopping before landing
- The task stays `READY_TO_MERGE`, `pause` stays `null`, and `cleanup` is derived from the newest clean-up run without a landing, including interrupted ones.
- `scheduler.ts` needs its own branch: outcome `paused` with the reasons, and no milestone.
- Exit code `0`. `nextCommand` prints `implement <slug> --cleanup`, after `ack-protected-paths ... --subtask W<N>` when paths are open. A normal wave fix prints `--resume` as the second command.
- If checks fail on the unchanged tip tree itself, the final gate is stale as today.

## Acceptance criteria
- The rows **Clean-up answers**, **Clean-up pauses** and **Crash points** of `Automated tests`, and the route schemas part of **Contracts**, are covered, mostly in the new `cleanup.e2e.test.ts`.
- A no-op clean-up that rejects every finding still runs all integration passes, without running checks again.
- Records without `cleanupFindingIds` evaluate exactly as before.
- GitHub behavior does not change except for the missing milestone.
