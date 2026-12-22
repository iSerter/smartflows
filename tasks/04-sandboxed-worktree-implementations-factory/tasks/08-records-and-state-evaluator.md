# T08: Write-once record store and pure implementation state evaluator

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/implementation/records.ts`, `src/engine/implementation/records.test.ts`, `src/engine/implementation/state.ts`, `src/engine/implementation/state.test.ts`, `src/engine/implementation/render.ts`, `src/engine/gitPolicy.ts`, `src/engine/gitPolicy.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/records.test.ts src/engine/implementation/state.test.ts src/engine/gitPolicy.test.ts`

---

## Goal
Durable state is records plus git objects, and status is always derived (*Canonical artifacts and derived state*).

## `records.ts`
- Layout under `tasks/<slug>/data/04-implementation/` exactly as in the plan, for runs, tasks, `W<N>`, escalations and decisions.
- Allocate the next number under `withTaskLock` and create files exclusively. Writing an existing record is an error, never an overwrite.
- `index.json` lists records with hashes. If it is missing or stale, rebuild it by scanning. The manifest holds only the pointer.
- Skip and report corrupt records instead of crashing; never treat one as a pass.
- `redactAndBound(text)` removes credential-looking values and caps the tail before persistence. Full logs go to `.smartflows/logs/`.
- Read/write a stop request file in the gitignored `.smartflows/` directory.

## `state.ts`
Pure `evaluateImplementationState({ graph, records, gitFacts, config, leases })`:
- A task is landed only if a landing record exists, its `taskSpecSha256` matches the current node, and its commit is an ancestor of the integration tip. Never require equal base SHAs.
- Gate validity compares `codeTreeSha`, graph SHA and config hash. A pass is never inferred from a different tree.
- Derive per-task and per-wave status, the lowest open wave, ready tasks, review pass status, open escalations and `readyToMerge`. A changed tip after human commits invalidates the final gates.
- Pause reason comes from the run-end record. No run-end and no live lease means `interrupted`.
- An escalation is active only while the master SHA equals the one it recorded and no dismissal exists.

## Rendering and git policy
- `render.ts` produces a deterministic, escaped `04-implementation.md`.
- Lean PR mode in `gitPolicy.ts` also ignores attempt records (builds, checks, reviews, ledgers) but keeps runs, landings, escalations and decisions.

## Tests
Concurrent allocation, index rebuild, corruption, stale spec hash, wave-only graph changes keeping tasks landed, artifact commits moving the tip, each pause reason, and unchanged standard-mode ignore content.
