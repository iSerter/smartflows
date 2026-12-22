# T04: Strict LedgerVerifier rules for code targets

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/engine/ledgerVerifier.ts`, `src/engine/ledgerVerifier.code.test.ts`, `docs/dev-guide/LedgerVerifier.md`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/ledgerVerifier.code.test.ts src/engine/engine.test.ts`

---

## Goal
Close the permissive `default: break` gap for `targetKind: 'code'` without changing plan behaviour.

## Implementation
- Replace the default branch with an `invalid_code_resolution` violation, so `adopted`, `rejected` and `superseded_by_human_note` are all rejected in a code ledger.
- `fixed` needs `citedFile` or `citedTest`. Each cited path must exist in the target tree or appear as a deletion in the diff. Take this as injected data (`codeTarget: { treePaths: ReadonlySet<string>, deletedPaths: ReadonlySet<string> }`) so the verifier stays pure. A code verification without `codeTarget` must fail closed.
- Normalize a leading `./`; reject absolute paths and `..`.
- Keep the 40-character minimum for `rejected_false_positive` and 20 for `plan_invalidated`.
- Add `computeActiveCodeFindings()`, which gathers `BLOCKER` and `MAJOR` findings from code or integration review records, honours `reopensFindingId`, and returns kinds `code_finding` / `integration_finding`.
- Reopen a finding whose `plan_invalidated` escalation was dismissed (accept the dismissed finding IDs as input).
- Add an optional `ledgerLabel` so error text names the correct file, for example `data/04-implementation/T01/ledger-01.json`. The default stays `02-ledger.json`.
- Update `docs/dev-guide/LedgerVerifier.md` with the code rules.

## Tests
Table tests for every resolution against both targets, missing and deleted citations, short rationales, reopened findings, duplicate and missing entries, and label text. Existing plan tests must pass unmodified.
