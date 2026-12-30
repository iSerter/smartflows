# `FindingsLedgerVerifier` — Deterministic 100% Finding Verification

`FindingsLedgerVerifier` (`src/engine/findingsLedgerVerifier.ts`) is SmartFlows' zero-token TypeScript verification gate. It prevents LLM synthesizers from silently dropping review findings, hand-waving `"addressed all feedback"`, or accidentally deleting previously adopted plan sections during later revisions or human IDE edits.

---

## 1. What Enters `ActiveRequiredFindings`

`computeActiveRequiredFindings()` dynamically computes the exact set of IDs that `data/02-findings-ledger.json` (rendered to `02-findings-ledger.md`) must account for:

1. **`mustAdoptIdeas[]`** from all reviews targeting `status === 'active'` proposals (`P01`, `P02`, ...).
2. **`BLOCKER` and `MAJOR` `findings[]`** from all reviews targeting `status === 'active'` proposals.
3. **`BLOCKER` and `MAJOR` `blockingIssues[]`** from all Master Plan reviews (`02-master-plan-review-YY.json`).

> **Archiving a proposal:** Running `smartflows archive-proposal <slug> P02` marks `P02` as `inactive`, automatically removing `P02`-only findings from `ActiveRequiredFindings` without deleting audit history.

---

## 2. Deterministic Verification Rules (`verifyFindingsLedger`)

Every ID in `ActiveRequiredFindings` must appear exactly once in `02-findings-ledger.json -> entries[]` with one of three valid plan resolutions (`targetKind: 'plan'`):

| Resolution | Required Fields & Invariants |
|---|---|
| **`"adopted"`** | `targetHeading` must match a real `#` / `##` / `###` / `####` ATX heading parsed from `02-master-plan.md` (fenced code blocks ignored), **and** `summaryOfChange` must be **$\ge 20$ characters**. |
| **`"rejected"`** | `rationale` must be **$\ge 40$ characters** explaining the engineering trade-off so human and peer reviewers can audit the rejection. |
| **`"superseded_by_human_note"`** | `noteId` must exist in `data/00-notes.json` (`NOTE-01`, ...), **and** `rationale` (or `summaryOfChange`) must be **$\ge 15$ characters**. |

### Violation Codes (`FindingsLedgerVerificationViolation.rule`)
- `missing_entry` — A required finding or `must_adopt` idea is absent from `entries[]`.
- `duplicate_entry` — Two findings ledger entries target the same `findingId`.
- `missing_target_heading` — An `"adopted"` entry omitted `targetHeading`.
- `nonexistent_target_heading` — `targetHeading` does not match any parsed heading in `02-master-plan.md`.
- `summary_too_short` — `"adopted"` `summaryOfChange` is $< 20$ characters.
- `rationale_too_short` — `"rejected"` `rationale` is $< 40$ characters (or `"superseded_by_human_note"` explanation $< 15$ characters).
- `invalid_note_id` — `noteId` does not exist in `data/00-notes.json`.
- `invalid_code_resolution` — A resolution that does not belong to the target: a code resolution on a plan findings ledger, a plan resolution on a code findings ledger, `"fixed"` without `citedFile`/`citedTest`, or `"plan_invalidated"` after a human dismissed the escalation.
- `invalid_citation` — Code findings ledgers only. A cited path is absolute, contains `..`, or is neither in the target tree nor deleted by the diff.
- `missing_code_target` — Code findings ledgers only. The caller supplied no `codeTarget`, so verification fails closed.

---

## 3. Where `FindingsLedgerVerifier` Runs in the Lifecycle

1. **Two-Step Master Plan Synthesis (`smartflows master`):**
   - **Step A** generates native Markdown `02-master-plan.md`; SmartFlows parses its ATX headings `H[]`.
   - **Step B** generates `data/02-findings-ledger.json` + `data/02-decisions.json` against `H[]`.
   - `verifyFindingsLedger()` validates 100% coverage. If any violation occurs, SmartFlows automatically runs **1 targeted repair turn** passing the exact `violations[]` list before committing `02-master-plan.md`, `02-findings-ledger.md`, and `02-decision-summary.md` atomically.
2. **Carried-Forward Revisions (`mergeCarriedForwardFindingsLedgerEntries`):**
   - Across Master Plan revisions (`v1` $\rightarrow$ `v2`), prior valid resolutions carry forward automatically **unless** a subsequent review sets `reopensFindingId` or a revision deletes the cited `targetHeading` from `02-master-plan.md`.
3. **Zero-Token IDE / Web UI Edit Check (`evaluateTaskState`):**
   - Whenever you edit `02-master-plan.md` directly in your IDE or the Web UI, `evaluateTaskState()` re-runs `verifyFindingsLedger()` in pure TypeScript (0 tokens) so `smartflows approve` immediately catches if a section cited by an adopted finding was renamed or removed.

---

## 4. Code Findings Ledgers (`targetKind: 'code'`)

Code and integration reviews use the same verifier with stricter inputs.

### Required findings

`computeActiveCodeFindings({ reviews, dismissedFindingIds })` returns every `BLOCKER` and `MAJOR` finding in the supplied review records (a clean-up adds more, see below), as kind `code_finding` or `integration_finding`. A finding is reopened when:
- a later review names it in `reopensFindingId`, or
- a human dismissed its `plan_invalidated` escalation (`dismissedFindingIds`). It then needs a normal resolution, and `plan_invalidated` is rejected.

### Clean-ups

A clean-up (`implement --cleanup`) must also answer the listed `MODERATE` and `MINOR` findings, which may belong to **other scopes**. `computeActiveCodeFindings` takes `includeIds` for exactly these, and `scopeId`, so that only the own scope's `BLOCKER` and `MAJOR` findings are required because of their severity. Each listed finding needs an answer, and entries for unknown IDs are ignored. Answers count only if their build lands. `plan_invalidated` is not accepted in a clean-up: the run stops before landing and records no escalation.

### Resolutions

| Resolution | Required Fields & Invariants |
|---|---|
| **`"fixed"`** | `citedFile` or `citedTest`. Every path cited must exist in the target tree or be deleted by the diff. |
| **`"rejected_false_positive"`** | `rationale` must be **$\ge 40$ characters**. |
| **`"plan_invalidated"`** | `rationale` must be **$\ge 20$ characters**. Escalates back to the Planning Workbench. |

`adopted`, `rejected` and `superseded_by_human_note` are plan-only and always fail in a code findings ledger.

### Citations

The verifier does no I/O. Callers pass `codeTarget: { treePaths, deletedPaths }`, two sets of repo-relative paths. Without it, verification fails even for an empty findings ledger. A leading `./` is ignored; absolute paths and `..` are rejected. Cite a plain file path, without a line number or test name.

### Error text

Pass `findingsLedgerLabel` (for example `data/04-implementation/T01/findings-ledger-01.json`) so messages name the file being checked. The default is `02-findings-ledger.json`.
