# T20: Integrate implementation state into task badges and run steps

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T08`
- **Owned Paths:** `src/engine/state.ts`, `src/engine/state.implementation.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/state.implementation.test.ts src/engine/engine.test.ts src/schemas/wireTypes.test.ts`

---

## Goal
`evaluateTaskState` accepts the implementation result as an optional input and derives the four new badges.

## Implementation
- Add optional `implementation?: ImplementationState` to the parameters and expose the wire-safe form on `EvaluatedTaskState`. When absent, output is unchanged apart from the missing optional field.
- Badge order:
  1. `COMPLETED` / `CANCELLED` resolution, as today.
  2. `IMPLEMENTING` when a live `implement` lease exists. It takes precedence over `RUNNING`.
  3. `RUNNING` for other in-flight commands, as today.
  4. `CONFLICT` and `NEEDS_CLARIFICATION`, as today.
  5. `PLAN_INVALIDATED` when an escalation is open against the unchanged master SHA.
  6. When the plan is approved and the split is current: `READY_TO_MERGE` if all waves and final reviews verify the current code tree; `IMPLEMENTATION_PAUSED` with its reason if runs exist and work remains; otherwise `SPLIT_COMPLETE`.
  7. All other badges, as today. Once the plan is edited, normal master badges therefore take over.
- A `check` lease on its own shows `RUNNING`.
- Add `canImplement`: requires implementation enabled, a current split, approval status exactly `APPROVED` on the current master SHA, and no conflict, resolution or open escalation. `APPROVED_AUTO` is always refused, even with `allowAutoApproveForSplit`.
- Extend `nextRunStep` with `{ action: 'implement' }` when `canImplement` is true and work remains and the current state is not a human pause. `READY_TO_MERGE` is done. Pauses carry their reason. Planning-only configurations still end at the split.

## Tests
Every precedence pair involving a new badge, planning-only equality with prior output, `APPROVED_AUTO` refusal, interrupted runs, plan edits after escalation, and re-split with remaining work.
