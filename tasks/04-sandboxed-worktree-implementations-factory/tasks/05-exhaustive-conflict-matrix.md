# T05: Exhaustive command conflict matrix

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/locks.ts`, `src/engine/locks.matrix.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/locks.matrix.test.ts src/engine/engine.test.ts src/github/sync.test.ts`

---

## Goal
Make every command pair an explicit decision, so a new command cannot fall through to allow.

## Implementation
- Replace the `if` chain in `evaluateCommandConflict` with an exhaustive `Record<CommandKind, Record<CommandKind, Cell>>`, keyed as starting then running.
- A cell is allow, allow with warning, block, or block unless `--force`. Keep the function signature and existing message text.
- Preserve every existing cell exactly, including current fall-through allows (for example `split` while `suggest` runs, or `clarify` alongside others).
- New cells, from the plan's table:

| Starting | Blocked while running |
|---|---|
| `implement` | `plan`, `clarify`, `master`, `approve`, `split`, `implement`, `check` |
| `check` | `split`, `implement`, `check` |
| `plan`, `master` | `implement`, `check` |
| `clarify`, `approve` | `implement` |
| `split` | `implement`, `check` |

- `implement` may start alongside `suggest`, `review-suggestion` and `review-master`. `check` may start alongside everything not listed. `suggest` and both reviews may start while `implement` or `check` runs.
- `--force` must not override blocks involving `implement` or `check`.
- Leave leases, reaping and master CAS logic unchanged.

## Tests
Assert a literal verdict for every one of the 10 x 10 pairs, plus the forced variants. Before refactoring, capture the old function's verdicts for the original 8 x 8 pairs and encode them as literals so regressions show.
