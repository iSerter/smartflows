# T02: Rename plan suggestions to proposals across engine, CLI, API and Web UI

- **Wave:** 2
- **Depends On:** `T01`
- **Owned Paths:** `src/**`, `web/src/**`, `schemas/smartflows.schema.json`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test`
  - `test -z "$(git grep -nE 'runSuggest|formatSuggestionId|parseSuggestionNumber|SuggestionReviewArtifact|SuggestionManifestRecord|setSuggestionStatus|SuggestSheet' -- src web schemas)"`

---

## Goal
Replace the "plan suggestion" concept with "proposal" (`PNN`) in all code, in one step that leaves the repository green. No aliases or fallbacks.

Master Plan sections: **Proposal identifiers**, the suggestion rows of **Artifact files and layout**, **Persisted and wire field inventory**, **Configuration keys and strictness**, **CLI and HTTP API** and **Web UI**, plus **Prompts and test fixtures** and the blind isolation and ignore rules in **Security & Policy Guardrails**.

## Work, in this order
1. **Schemas and config:** `findings.ts`, `artifacts.ts` (including the in-flight command enum values `propose` and `review-proposal`), `jsonSchemas.ts`, `config.ts`, `presets.ts` and `schemas/smartflows.schema.json`. The config keys are `planning.proposals` and `crossReview.reviewsPerProposal`. `reviewsPerPlan` stays.
2. **Engine:** `utils.ts`, `rubrics.ts`, `renderers.ts`, `locks.ts`, `state.ts`, `pairing.ts`, `configLoader.ts`, `gitPolicy.ts`, `workflows.ts` and mentions in `implementation/`. Files are `01-plan-proposal-NN.md` and `01-plan-proposal-NN-review-NN.md` with matching `data/` JSON. Run labels are `propose:<id>` and `propose:<id>:heading-retry`.
3. **CLI, server, GitHub:** commands `propose` and `archive-proposal`, `--target P01`, the renamed actions and `proposalId`, preview action `propose` in `PreviewRequestSchema`, `documents.proposals` and `.proposalReviews`, and `src/github/sync.ts` text.
4. **Web UI:** `ProposeSheet`, keys `prop:` and `prev:`, `p01-vs-p02`, `proposalId`, `proposalStatus`, labels and the `S01` default in `ReviewSheet.tsx`. `NewTaskSheet`, `ReviewSheet` and `PlanningTab` have `any`-typed reads that the compiler cannot check, so search them by hand.

Use `git mv` for file renames.

## Edge cases
- `FakeProvider` fixtures match prompt text through `promptIncludes`. Update them together with `rubrics.ts`, in every test file listed in the plan.
- Snapshot allowlists in `workflows.ts` name exact files. Rename them without widening. A blind proposal must not see its siblings.
- `gitPolicy.ts` ignores `01-plan-proposal-*.md` and `data/01-plan-proposal-*-review-*.json`.
- Keep the ordinary-English uses listed under **Expected exceptions**, such as `suggestedFix`, `closestSuggestion` and `suggestMilestones`.
- Leave "ledger" and decomposed "task" names alone. T03 to T05 rename them.
- An unknown document key such as `sug:S01` falls back to the default document.

## Tests and acceptance criteria
- `P01`, `P01-R01` and `P01-R01-F01` flow through review, ledger and state.
- The lock matrix has the same decision for every pair. Strings differ only in command names and the word "proposal".
- Old `planning.suggestions`, `crossReview.reviewsPerSuggestion` and a misplaced top-level `suggestions` fail with the key name. For `reviewsPerSuggestion` the error also lists the missing required key.
- Preview with `action: 'suggest'` returns 400.
- `git check-ignore` matches the new intermediates.
- Web UI tests cover the new catalog keys, archive and restore.
- `rg -n -i 'suggest'` and `rg -n '\bS[0-9]{2}\b|SNN|SXX|s01-vs-s02|sug:|srev:'` over `src`, `web` and `schemas` show only expected exceptions and negative tests.

Docs and `SKILL.md` belong to T06.
