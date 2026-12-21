# Review 01 of Plan Suggestion 05: Structured Lifecycle Presets with Configurable Sub-Stage Pipelines

- **Reviewer:** Claude Opus 5.5 (Claude Code)
- **Date:** 2026-12-21
- **Target:** `tasks/01-smart-dev-workflows/01-plan-suggestion-05.md` (authored by Gemini, Antigravity CLI)
- **Read alongside:** `01-plan-suggestion-04.md` and `01-plan-suggestion-04-review-01.md`. Plan 05 inherits all of Plan 04's storage, Layer 1 and phasing decisions, so the findings in that review ([MAJOR 1]–[MAJOR 4]) apply here too and are not repeated in full.
- **Context checked:** `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, plans 01–04 and their reviews, and the installed CLIs (`claude` 2.1.353, `agy` 1.6.1, `codex` 0.169.0, `opencode` 2.5.1).

---

## 1. Verdict

**Plan 05's diagnosis is right, but its remedy is premature and partly unsound.**

**The diagnosis:** Plan 04 never says how implementation, code review and code revision will plug in. Without an answer, Phase 3 risks becoming a second state machine attached beside the first.

**The remedy is the problem.** Plan 05 proposes a fixed four-phase lifecycle, named presets with `extends`, and ordered `subStages[]` lists configured in `smartflows.json`. This has three problems:

1. It has a **control-flow conflict** it never resolves: an ordered list of sub-stages versus unlimited human actions at any workbench ([BLOCKER 1]).
2. It **brings back the workflow language** that Review 03 [MODERATE 10] removed, now in JSON, with its key semantics left out ([MAJOR 2]).
3. It **puts Phase 3 design and a configurator UI into the Phase 1 MVP** before M0 has shown that multi-agent planning works ([MAJOR 3]).

**Recommendation:** do not adopt the preset and sub-stage configuration model. Adopt Plan 05's four forward-compatible pieces (§2) into Plan 04. Get the extensibility Plan 05 wants through Plan 04's command set, with presets written as TypeScript functions.

---

## 2. What Plan 05 Gets Right (Adopt into the Master Plan)

1. **The problem statement (§1, §2):** the order of the main artifacts (brief → approved plan → task graph → verified branch) does not change. What varies is how much review and revision happens *within* each phase. That is the correct way to think about it.
2. **One `Finding` schema for plans and code (§4.1)**, with a location field that is either a plan section or a code location. It costs almost nothing now and avoids a schema migration in Phase 3.
3. **A `LedgerVerifier` that works on any target (§4.1)**, with resolutions for code (`fixed` with a citation, `rejected_false_positive` escalated onwards, `plan_invalidated` sending the task back to the Planning Workbench). The plan-side check stays the same, and the code side is designed now.
4. **Named rubrics for reviews (§3.2 `ai-review.rubric`)**, such as `builtin:plan-sufficiency` or `prompts/security-review.md`. This is the cheapest way to get "Spec review + fix → Security review + fix → sign-off". It should be a parameter of `review`, not a pipeline stage.
5. **`smartflows run <slug>` (§5.2)**, which runs the default sequence until the next human pause.
6. **Read-only reviews even in Phase 3 (§5.1 L1).** Code reviewers read the diff and the worktree; only `implement` and code-`revise` run in `write` mode. This is a good invariant to write down now.

---

## 3. Findings (Ordered by Severity)

### `[BLOCKER 1]` An ordered sub-stage list and unlimited workbench actions have no defined interaction (§3.2 `workbench`, §5.2)

Plan 05 promises two things at once:

- the `subStages[]` inside `planning` run in order, tracked by a "phase cursor, sub-stage history" in `manifest.json`;
- at any `workbench`, the human can "trigger extra suggestions, extra `ai-review` passes, or extra `revise` passes", with no limit.

The plan never says how these two interact. A failing case, using the `my-strict-factory` preset in §3.4:

1. The run reaches `approve-plan` (the last workbench) after `master`, `rubric-pass` and `security-pass`.
2. The human runs `smartflows suggest <slug> --agents codex` to get a third direction.
3. Questions the plan leaves open:
   - Does the cursor move back to `drafts`, `peer-reviews` or `master`?
   - Is the new suggestion reviewed (`peer-reviews` says `reviewsPerTarget: 2`), or only when `--auto-review` is passed?
   - Is the current master plan now out of date, given that the ledger no longer covers every active finding?
   - When the human then runs `approve`, which stage does it move on to, and do `rubric-pass` and `security-pass` run again?

Every answer brings back a jump in control flow ("go back to stage X when a new artifact appears"), and that is exactly what an ordered list cannot express. Plan 04 does not have this problem: its state is the set of artifacts, every human action is a command, and each command's preconditions (for example "`approve` requires a ledger with no gaps") are checked against that set.

**Fix:** keep Plan 04's model. If an automatic sequence is wanted, express it as a preset function that calls commands until it reaches a point where it must pause. It never owns a cursor that human actions can make wrong.

### `[MAJOR 2]` The JSON preset language leaves its key semantics undefined (§3.4)

Review 03 [MODERATE 10] removed the custom YAML workflow interpreter because it was unnecessary scope. Plan 05 rebuilds it in JSON, without the semantics it needs:

- **Inheritance:** `"extends": "full-factory"` plus a local `planning.subStages`. Does the local list replace the parent's, add to it, or merge by `id`? How do you remove one stage you inherited?
- **What each stage reads and writes:** `security-pass` (`type: ai-review`) reviews *something*. Which artifact? The master plan presumably, but that is implied only by its position after `master`. Nothing binds a stage's input to an earlier stage's output, so moving stages in the configurator UI can quietly change what each one reviews.
- **Who revises:** `autoRevise: { defaultRounds: 1 }` on `security-pass`, which has `agents: ["agy-gemini"]`. Is the reviser the synthesizer (as required by Review 03 [BLOCKER 1]'s cross-family separation) or the reviewer? Unspecified.
- **Two sources for agent lists:** there is a top-level `defaultAgents` and also `planning.agents`, and the order in which they apply is unspecified.
- **Validity:** "each phase restricts its `subStages[]` to valid operations" requires a validator for the order of stage types too (for example, a `synthesize` that comes before any `suggestions` stage). That validator is not in the M2 scope.

Each of these can be answered, but answering them all is the cost of "Option B" that Plan 05's own table says to avoid.

### `[MAJOR 3]` Phase 3 design and a configurator UI are pulled into the Phase 1 MVP (§4, §5.3, §6 M2–M3)

- **M3** ships a "card-based Preset / Sub-Stage Configurator" with stages you can reorder and switch on or off. Plan 05 rightly calls a node-graph editor "a major scope trap". An ordered-card editor with per-card agent, policy and rubric settings, inheritance and validation is the same trap, only smaller.
- **M2** builds the preset loader, the `extends` logic and a registry of stage handlers. Two of the four built-in presets (`full-factory`, `quick-build`) cannot run until Phase 3, so the abstraction is built before its second use case exists.
- **§4** reserves the `04-implementation/` layout (build, checks and review files per task) before anyone has run a single build loop. It will very likely change once one exists.

None of this helps answer the M0 question: does multi-agent planning catch the gaps a single agent misses?

### `[MAJOR 4]` The comparison is skewed and its cost figures have no basis (§2, §7)

- **Option A is a straw man:**
  - "Adding a 2nd specialized review stage requires editing engine & UI source code." Plan 04 already has `review --target master --notes "..."` as often as wanted. Adding `--rubric` is a single parameter, not an engine change.
  - "Adding implementation later: awkward, requires a second parallel state machine." Plan 04's commands extend naturally (see Plan 04 review, [MODERATE 5]).
- **The figures are invented:** "`1.0×` / `~1.15×` / `~1.7–2.0×`" come with no breakdown. They make Option C look close to free, which [MAJOR 2] and [MAJOR 3] contradict.
- **§7 overstates "Identical":** Plan 05 changes the command set. `plan` becomes `run`; `master` is folded into `revise --target master`; `split` disappears. These are real differences, and they are not listed.

### `[MODERATE 5]` The command set loses `master` and `split` (§5.2)

- **`revise --target master` now means two things:** first synthesis and later revision. Plan 04 kept them apart, and the difference matters: synthesis reads all active suggestions and reviews, while revision reads the current master plan plus open findings.
- **No `split`:** with no `split` command, decomposition can only run by moving the preset's cursor past `approve`. So you cannot re-run decomposition alone (for example, after editing `ownedPaths` rules).

**Fix:** keep Plan 04's `master` and `split`, and add Plan 05's `run`.

### `[MODERATE 6]` Inherits every unresolved defect in Plan 04

Plan 05 says its storage, isolation and ledger design are "identical" to Plan 04's, so it inherits all of the defects found in `01-plan-suggestion-04-review-01.md`:

- **[MAJOR 1]:** a `--blind` re-plan sees committed earlier suggestions in the HEAD snapshot, and Codex's read-only sandbox can read outside the snapshot (verified).
- **[MAJOR 2]:** whole plans stored as Markdown inside JSON strings. OpenCode has no schema flag (verified).
- **[MAJOR 3]:** which findings the ledger covers is undefined, and the check accepts empty adoptions.
- **[MAJOR 4]:** no per-task lock between the CLI, `serve` and detached `SKILL.md` runs.

[MAJOR 4] gets worse under Plan 05: a manifest-held cursor is one more piece of shared state that two writers can corrupt.

### `[MINOR 7]` No review from another model family yet

Plans 04 and 05 are both from the Gemini family, and Plan 05 was written to argue against Plan 04. By the project's own rule, a different family should check before either becomes the master plan. This review is one such pass.

---

## 4. Recommendation for the Master Plan

1. **Do not adopt** the four-phase preset and `subStages[]` configuration model, the preset inheritance (`extends`), the configurator UI, or the reserved `04-implementation/` layout.
2. **Do adopt into Plan 04** the six pieces listed in §2: the shared `Finding` schema, a target-agnostic `LedgerVerifier` with code resolutions defined on paper, named rubrics on `review`, `smartflows run`, the rule that reviews are always read-only, and the problem statement as a design principle.
3. **Express presets as TypeScript functions** over Plan 04's commands (`plan-standard` and `plan-deep` in Phase 1; `full-factory` and `quick-build` in Phase 3, when `implement` and `check` exist). Keep `smartflows.json` limited to agents, defaults, fallbacks, concurrency and the *name* of the default preset.
4. **Revisit configurable presets in config only after Phase 3 has run on real tasks**, and only if several distinct custom presets are actually needed. By then the semantics in [BLOCKER 1] and [MAJOR 2] can be designed from real use rather than guessed.
