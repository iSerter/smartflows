# T19: PLAN_INVALIDATED escalation lifecycle

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T08`
- **Owned Paths:** `src/engine/implementation/escalation.ts`, `src/engine/implementation/escalation.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/escalation.test.ts`

---

## Goal
Turn a builder report or ledger entry into a durable escalation that a human can resolve or dismiss.

## Implementation
- `raiseEscalation()` writes `E<NN>.json` with task ID, finding IDs, evidence, affected plan headings, proposed plan delta, current master SHA and source build or review. Bound and redact all agent-supplied text.
- Validate affected headings with `parseMarkdownHeadings` and `findMatchingMasterHeading`. Keep unknown headings but mark them unresolved.
- Deduplicate the same task and finding set raised against the same master SHA. Two different tasks escalating together produce two records.
- `listOpenEscalations()` uses the T08 evaluator's rule: open while the master SHA is unchanged and no dismissal exists. One plan revision can therefore resolve several escalations.
- `renderEscalationNote()` produces the human note text that the facade will save with `addHumanNote` and pass to `runMaster({ noteIds })`. Include all open escalations.
- `dismissEscalation({ id, rationale, by })` requires at least 20 non-whitespace-trimmed characters, writes a decision record, and marks the related findings as reopened so they need a normal resolution.
- Refuse to dismiss an unknown, already dismissed or already superseded escalation.
- The scheduler, not this module, stops new work. Export a small predicate it can use for that.

## Tests
Creation, redaction, unknown headings, deduplication, two concurrent escalations, resolution by a changed master SHA, short rationale, double dismissal, and reopened finding IDs passed in the shape `computeActiveCodeFindings()` expects.
