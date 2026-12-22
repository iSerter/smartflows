# T11: Frozen graph normalization and amend-mode splice

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/taskGraph.ts`, `src/engine/taskGraph.frozen.test.ts`, `src/engine/implementation/amendSplit.ts`, `src/engine/implementation/amendSplit.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/taskGraph.frozen.test.ts src/engine/implementation/amendSplit.test.ts src/engine/engine.test.ts`

---

## Goal
Re-splitting after work has landed must never alter landed nodes (*Amend mode*).

## `taskGraph.ts`
- `validateAndNormalizeTaskGraph(rawTasks, opts?: { frozenTaskIds?: ReadonlySet<string> })`. Without the option, output is identical to today.
- Frozen nodes are never rewritten: no wave, dependency or field change, and no overlap edge added to them.
- New and changed nodes are placed after the last landed wave. A new shared-contract node goes into the first new wave, and later unlanded nodes depend on it. It must not become a dependency of a frozen node or be forced into Wave 0.
- Unlanded nodes that overlap each other are still serialized. Overlap with a frozen node needs no edge because that work already landed.
- Throw if a frozen node depends on an unknown or unlanded node, or if a cycle exists.

## `amendSplit.ts`
Pure `applyAmendSplit({ currentGraph, landedTaskIds, payload })`:
- Splice landed and unchanged nodes back byte for byte (deep-equal including key values), and merge changed and added nodes.
- Reject a payload that changes, removes or redefines a landed node, reuses its ID, omits an unlanded node without classifying it, classifies one twice, or removes a node that others still need.
- Return the normalized graph plus a summary of changed, added, removed and kept IDs, and which checkpoints became stale because the spec hash changed.
- Error messages must be specific enough for one decomposer retry.

## Tests
Original behaviour, a decomposer that rewords every task, a new contract after landed Wave 0, follow-up tasks touching landed paths, missing classification, ID reuse, and cycles.
