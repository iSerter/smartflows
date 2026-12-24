# T03: Rename planning and code-review ledgers to findings ledgers

- **Wave:** 3
- **Depends On:** `T02`
- **Owned Paths:** `src/**`, `web/src/**`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `test -z "$(git grep -nE 'verifyLedger|verifyCodeLedger|CodeLedger|LedgerVerificationResult|renderLedgerMarkdown|02-ledger|ledgerCheck' -- src web | grep -v -i 'findings-\?ledger')"`

---

## Goal
Every exported symbol, persisted field, filename and visible label for the record of finding resolutions says "findings ledger". This covers planning and the implementation engine.

Master Plan sections: **Findings ledger identifiers**, the ledger rows of **Artifact files and layout**, **Persisted and wire field inventory**, **CLI and HTTP API** and **Web UI**, plus **Prompts and test fixtures** and **Security & Policy Guardrails**.

## Work, in this order
1. **Schemas:** `artifacts.ts` (`findingsLedgerPath`, `candidateFindingsLedgerPath`, artifact, entry and resolution types), `implementation.ts` (record kind and prefix `findings-ledger`, `findingsLedgerEntries`, cause `findings-ledger-retry`, escalation source `findings-ledger`) and `jsonSchemas.ts` (builder report field).
2. **Planning engine:** `git mv` `ledgerVerifier.ts` and its code test, and fix the export in `src/index.ts`. Update `renderers.ts`, `rubrics.ts`, `state.ts`, `locks.ts`, `headings.ts` and `workflows.ts`. New files are `02-findings-ledger.md`, `data/02-findings-ledger.json` and `.smartflows/staging/02-findings-ledger.candidate-vNN.json`.
3. **Implementation engine:** `KINDS`, `ID_PREFIX` and `classifyFile` in `records.ts`, plus `codeReview.ts`, `builder.ts`, `escalation.ts`, `prompts.ts`, `service.ts` and `taskRunner.ts`. Records are `findings-ledger-NN.json`. The sandbox context file is `findings-ledger.json`. Rename `codeReview.ledger.test.ts` to match.
4. **CLI, server, GitHub:** `documents.findingsLedgerMarkdown`, `records.findingsLedger` and the sync text. The planning detail payload in `app.ts` also exposes the artifact as `ledger`; rename it to `findingsLedger` with its browser type.
5. **Web UI:** document key `findings-ledger`, `CodeFindingsLedgerEntryDto`, and the labels in `ProvenancePopover.tsx`, `FindingsTab.tsx`, `MasterSheet.tsx`, `approvalChecklist.ts`, `findings.ts`, `docCatalog.ts` and `taskPresentation.ts`.

## Edge cases
- The builder prompt, its JSON Schema and its Zod schema must change together, or structured output fails.
- Record discovery must still order and number findings ledgers correctly across retries and resume.
- Snapshot allowlists get the new exact names and are not widened.
- `gitPolicy.ts` ignores `data/04-implementation/*/findings-ledger-*.json`. `02-findings-ledger.*` stays tracked.
- Local variables may stay `ledger`. Verification rules and outcomes do not change.

## Tests and acceptance criteria
- Existing verifier, code review, runner resume, service and scenario tests pass with the new names and unchanged outcomes.
- `git check-ignore` matches `findings-ledger-01.json` under `data/04-implementation/T01/`, but not `02-findings-ledger.md`.
- An implementation scenario asserts that `findings-ledger-NN.json` is written and discovered.
- `rg -n -i 'ledger' src web | rg -v -i 'findings[-_ ]?ledger'` shows only local variables. Also check lines that mix old and new names.

Docs, including `LedgerVerifier.md`, belong to T06.
