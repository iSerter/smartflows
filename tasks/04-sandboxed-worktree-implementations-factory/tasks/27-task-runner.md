# T27: Single-task gate pipeline

- **Wave:** 4
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T07`, `T08`, `T17`, `T18`, `T19`, `T23`, `T24`, `T25`
- **Owned Paths:** `src/engine/implementation/taskRunner.ts`, `src/engine/implementation/taskRunner.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/taskRunner.test.ts`

---

## Goal
Move one task from ready to landed, using the modules already built. This file orchestrates; it should contain no git or driver details.

## Pipeline
1. Resolve the start point: the latest valid checkpoint on resume, or the integration tip for a new or `--fresh` task. `--fresh` discards only unlanded checkpoints.
2. Run setup, then the builder.
3. Capture, checkpoint and audit.
4. Run commit hooks. If a hook changed files, capture and audit again before checks.
5. Run checks on a clean copy.
6. Run review passes in order.
7. Land.

## Rules
- The gate order is always audit, hooks, checks, AI review. No reviewer is called while an earlier gate is red.
- `autoRepairRounds` is one budget per task per invocation, shared by scope, hook and check repairs. Review revisions use each pass's `defaultReviseRounds`. Every revision repeats all earlier gates.
- Stop early if the same failure fingerprint occurs twice in a row. Do not spend repair rounds on timeouts, out-of-memory kills, missing hook network or missing sandbox.
- A protected path without acknowledgement pauses immediately as `protected-path`; it is not a repair problem.
- A no-change build is accepted for review only when checks pass and the report explains why.
- Open findings must be resolved in a verified code ledger. Give the builder one bounded retry for ledger violations, charged to the current pass's rounds.
- A `plan_invalidated` resolution or builder escalation raises an escalation and returns without landing.
- When resuming, reuse a gate result only if its tree, graph and config bindings still match.
- Check for stop and abort between steps. A stop lets the current step finish and checkpoint; cancellation aborts sessions at once and writes no landing.
- Return a typed outcome with evidence record paths. Never throw for an expected pause.

## Tests
With fakes: gate order, zero reviewer calls on red checks, shared budget, repeated failure, reformatting hook, no-op build, ledger retry, escalation, forward-only revision, resume at each step, `--fresh`, stop versus cancel, and each pause reason this layer can return.
