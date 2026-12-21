# `LedgerVerifier` — Deterministic 100% Finding Verification

`LedgerVerifier` (`src/engine/ledgerVerifier.ts`) is SmartFlows' zero-token TypeScript verification gate. It prevents LLM synthesizers from silently dropping review findings, hand-waving `"addressed all feedback"`, or accidentally deleting previously adopted plan sections during later revisions or human IDE edits.

---

## 1. What Enters `ActiveRequiredFindings`

`computeActiveRequiredFindings()` dynamically computes the exact set of IDs that `data/02-ledger.json` (rendered to `02-ledger.md`) must account for:

1. **`mustAdoptIdeas[]`** from all reviews targeting `status === 'active'` suggestions (`S01`, `S02`, ...).
2. **`BLOCKER` and `MAJOR` `findings[]`** from all reviews targeting `status === 'active'` suggestions.
3. **`BLOCKER` and `MAJOR` `blockingIssues[]`** from all Master Plan reviews (`02-master-plan-review-YY.json`).

> **Archiving a suggestion:** Running `smartflows archive-suggestion <slug> S02` marks `S02` as `inactive`, automatically removing `S02`-only findings from `ActiveRequiredFindings` without deleting audit history.

---

## 2. Deterministic Verification Rules (`verifyLedger`)

Every ID in `ActiveRequiredFindings` must appear exactly once in `02-ledger.json -> entries[]` with one of three valid plan resolutions (`targetKind: 'plan'`):

| Resolution | Required Fields & Invariants |
|---|---|
| **`"adopted"`** | `targetHeading` must match a real `#` / `##` / `###` / `####` ATX heading parsed from `02-master-plan.md` (fenced code blocks ignored), **and** `summaryOfChange` must be **$\ge 20$ characters**. |
| **`"rejected"`** | `rationale` must be **$\ge 40$ characters** explaining the engineering trade-off so human and peer reviewers can audit the rejection. |
| **`"superseded_by_human_note"`** | `noteId` must exist in `data/00-notes.json` (`NOTE-01`, ...), **and** `rationale` (or `summaryOfChange`) must be **$\ge 15$ characters**. |

### Violation Codes (`LedgerVerificationViolation.rule`)
- `missing_entry` — A required finding or `must_adopt` idea is absent from `entries[]`.
- `duplicate_entry` — Two ledger entries target the same `findingId`.
- `missing_target_heading` — An `"adopted"` entry omitted `targetHeading`.
- `nonexistent_target_heading` — `targetHeading` does not match any parsed heading in `02-master-plan.md`.
- `summary_too_short` — `"adopted"` `summaryOfChange` is $< 20$ characters.
- `rationale_too_short` — `"rejected"` `rationale` is $< 40$ characters (or `"superseded_by_human_note"` explanation $< 15$ characters).
- `invalid_note_id` — `noteId` does not exist in `data/00-notes.json`.
- `invalid_code_resolution` — Phase 3 code resolution used on a plan ledger (or `"fixed"` missing `citedFile`/`citedTest`).

---

## 3. Where `LedgerVerifier` Runs in the Lifecycle

1. **Two-Step Master Plan Synthesis (`smartflows master`):**
   - **Step A** generates native Markdown `02-master-plan.md`; SmartFlows parses its ATX headings `H[]`.
   - **Step B** generates `data/02-ledger.json` + `data/02-decisions.json` against `H[]`.
   - `verifyLedger()` validates 100% coverage. If any violation occurs, SmartFlows automatically runs **1 targeted repair turn** passing the exact `violations[]` list before committing `02-master-plan.md`, `02-ledger.md`, and `02-decision-summary.md` atomically.
2. **Carried-Forward Revisions (`mergeCarriedForwardLedgerEntries`):**
   - Across Master Plan revisions (`v1` $\rightarrow$ `v2`), prior valid resolutions carry forward automatically **unless** a subsequent review sets `reopensFindingId` or a revision deletes the cited `targetHeading` from `02-master-plan.md`.
3. **Zero-Token IDE / Web UI Edit Check (`evaluateTaskState`):**
   - Whenever you edit `02-master-plan.md` directly in your IDE or the Web UI, `evaluateTaskState()` re-runs `verifyLedger()` in pure TypeScript (0 tokens) so `smartflows approve` immediately catches if a section cited by an adopted finding was renamed or removed.

---

## 4. Phase 3 Code-Review Extension Seam (`targetKind: 'code'`)

`verifyLedger()` already supports Phase 3 code-review ledgers without schema migration:
- **`"fixed"`** — Requires `citedFile` or `citedTest`.
- **`"rejected_false_positive"`** — Requires `rationale` $\ge 40$ characters.
- **`"plan_invalidated"`** — Requires `rationale` $\ge 20$ characters (escalates back to the Planning Workbench).
