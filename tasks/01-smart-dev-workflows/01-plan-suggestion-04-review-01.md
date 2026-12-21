# Review 01 of Plan Suggestion 04: JSON-Canonical Contracts, Unbounded Human-Steerable Iterations, Local-First MVP

- **Reviewer:** Claude Opus 5.5 (Claude Code)
- **Date:** 2026-12-21
- **Target:** `tasks/01-smart-dev-workflows/01-plan-suggestion-04.md` (authored by Gemini, Antigravity CLI)
- **Read alongside:** `01-plan-suggestion-05.md` (the alternative to this plan, also by Gemini) and its review, `01-plan-suggestion-05-review-01.md`.
- **Context checked:**
  - `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, plans 01–03 and their reviews.
  - The installed CLIs on this machine: `claude` 2.1.353, `agy` 1.6.1, `codex` 0.169.0, `opencode` 2.5.1, plus `ffmpeg` and `gh`.

Claims marked **(verified)** were checked against the local CLIs on 2026-12-21.

---

## 1. Verdict

**Plan 04 should be the base of the master plan.** It takes in the fixes from Review 03, keeps the scope local-first, and above all it models the process as it really happens in this folder: a growing set of artifacts plus human actions (`suggest`, `review`, `master`, `approve`, `split`), not a one-pass pipeline. That model is what makes "as many iterations as I want, with or without notes" simple to build.

Four things need fixing before it becomes the master plan:

1. **Blind planning leaks** earlier suggestions through committed files, and the isolation is not enforced by the CLIs ([MAJOR 1]).
2. **Whole plans are stored as Markdown inside JSON strings.** This adds fragility and makes direct edits to `.md` files hard to read back in ([MAJOR 2]).
3. **The ledger gate does not define which findings count**, and it can be passed by labelling items adopted ([MAJOR 3]).
4. **Nothing stops two writers from changing the same task folder at once** (CLI, `serve`, detached `SKILL.md` runs) ([MAJOR 4]).

It should also take four cheap, forward-compatible pieces from Plan 05 ([MODERATE 5]). It should not take Plan 05's preset and sub-stage configuration model (see Review 01 of Plan 05).

---

## 2. What Plan 04 Gets Right (Keep in the Master Plan)

- **State model:** a resumable task with an open Planning Workbench and no cap on human-triggered suggestions, reviews or master-plan revisions (§3). Batch defaults are only defaults.
- **Commands as the building blocks:** `suggest`, `review --target`, `master`, `approve` and `split` (§5.2). These are the right extension point for later phases (see [MODERATE 5]).
- **Two-step master-plan loop** (`master_verify` read-only, by a different family → `master_revise` by the synthesizer). It fixes Review 03 [BLOCKER 1] without letting the critic edit the plan.
- **A ledger check in code before the LLM red-team.** It covers every `mustAdopt` item and every `BLOCKER`/`MAJOR` finding.
- **Reviewer pairing rules enforced in code:** no self-review, other families first, and `sameFamilyWarning` when a same-family review is unavoidable.
- **Layer 1 items L1–L8.** Every CLI flag the plan relies on exists in the installed binaries (§3).
- **Localhost security from day one:** a token exchanged for an `HttpOnly; SameSite=Strict` cookie, plus `Host` and `Origin` checks.
- **Phasing:** local MVP, then the dev server and GitHub `ETag` polling, then sandboxed execution. M0 replays past tasks before any UI is built.
- **Folder layout:** a gitignored `.smartflows/` for volatile state, logs and extracted video frames.

---

## 3. Verified Facts

| Claim in Plan 04 | Result |
|---|---|
| `claude` supports `--permission-mode`, `--allowedTools`, `--strict-mcp-config`, `--json-schema`, `auth status` | **Verified** |
| `agy` supports `--mode plan`, `--no-server`, `--sandbox`, `--disable-slash-commands`, `--effort`, `--json-schema`, `login --status` | **Verified** |
| `codex exec` supports `--sandbox`, `--ephemeral`, `--output-schema`, `--json` | **Verified** |
| `opencode run` supports `--standalone`, `--archived`, and has no native JSON-schema flag | **Verified** (no schema flag in `opencode run --help`, so OpenCode depends fully on the L5 repair loop) |
| `codex`'s read-only sandbox keeps agents inside the snapshot | **False for reads.** `codex sandbox -- head …/cli-agents/package.json` run from the `smartflows` folder read a file in a sibling repo. A write inside the project was refused (`Operation not permitted`). The sandbox restricts writes, not reads. |

---

## 4. Findings (Ordered by Severity)

### `[MAJOR 1]` Blind planning is neither blind nor enforced (§5.2 "Dirty-Repo & Re-Plan Safe Blind Isolation")

- **The leak:** read-only agents run in a detached `git worktree` at HEAD. `safety.commitIntermediateArtifacts` defaults to `true`, so after round 1 is committed, HEAD contains `tasks/<slug>/01-plan-suggestion-*.md` and the reviews. A later `smartflows suggest <slug> --blind` therefore runs in a snapshot that holds every earlier plan. The `--blind` flag is silently broken exactly in the "re-plan" case the section title promises to handle.
- **Not enforced:** even with a clean snapshot, Codex can read any path on disk (§3 above). The main working tree, with its uncommitted sibling suggestions, is one `cat` away. Planners are not adversarial, so this is acceptable, but the plan should not call it isolation.
- **Fix:**
  - After creating the snapshot, remove `tasksDir/<slug>/`, or all of `tasksDir/`. Copy in only the inputs allowed for that run (the brief, `00-context.json`, approved notes and, in informed mode, the chosen prior artifacts).
  - Describe blindness as cooperative. The prompt tells the agent its inputs, and the manifest records them in `isolationMode` and `basedOnSuggestions`.
  - Optionally, after the run, scan the logs for reads under `tasks/<slug>/` and flag the suggestion as `blindnessViolated`.

### `[MAJOR 2]` Whole plans stored as Markdown inside JSON strings (§4.1 `PlanSuggestionSchema`, §4.1.4 "Direct Human Edits")

`PlanSuggestionSchema` puts almost all of a plan into Markdown-in-string fields (`problemAndConstraintsMd`, `architectureAndDataFlowMd`, `securityAndPolicyGuardrailsMd`, `verificationStrategyMd`, `phasingMd`). This causes three problems:

1. **No gain over Markdown.** The schema's stated benefit is that agents cannot leave out required sections. A deterministic check of required headings on a Markdown document gives the same guarantee.
2. **The most fragile output there is.** Several thousand words of escaped Markdown in one JSON object is the output most likely to fail validation. That is worst on OpenCode, which has no schema flag (verified). It also tends to make plans more formulaic: models write long-form text worse when it is escaped inside a JSON string.
3. **Direct edits are hard to read back in.** §4.1.4 says a human edit to `02-master-plan.md` is "stored as `revision + 1` in `data/02-master-plan.json`". That means parsing free-form edited Markdown back into fixed section fields. Any edit that renames, merges or adds a heading either fails or loses content.

**Fix: Markdown is the source of truth for prose, JSON is the source of truth for what code checks.**

| Artifact | Source of truth | Checked by code |
|---|---|---|
| Plan suggestions, master plan body | `.md` (agent writes Markdown as its final text; the engine saves it) | Required headings present; front-matter envelope (agent, model, family, isolation mode, inputs) |
| Reviews | `data/*.json` → rendered `.md` | Findings, `mustAdopt` IDs, severities, fact checks |
| Ledger, decisions | `data/02-ledger.json` → rendered `.md` | Coverage, targets exist (see [MAJOR 3]) |
| Task graph, manifest, notes | `data/*.json` | DAG validity, `ownedPaths`, lineage |

With this split, a human edit to `02-master-plan.md` is just a new revision with `author: "human"`. Only the ledger has to be checked again: does every `adopted` entry still point to a heading that exists?

### `[MAJOR 3]` The ledger gate does not define which findings count, and accepts empty adoptions (§3.2.3, §4.1.3)

- **Which findings count:** "every … finding across all active review JSON files" is never defined, yet reviews and revisions are unlimited. Without rules, master plan v5 must either re-ledger every finding from every review since round 1, or the gate weakens without anyone noticing. Define:
  - A finding, once resolved, carries forward with the revision that resolved it and is not re-ledgered.
  - A new review can **reopen** a resolved finding by citing its ID.
  - Findings from master-plan reviews (`blockingIssues[]` in `02-master-plan-review-NN.json`) join the same ledger. Today they are only acted on by `master_revise` and never accounted for.
  - A suggestion the human marks `inactive` (an abandoned direction) takes its findings out of the gate.
- **Empty adoptions:** 100% coverage is easy to reach by writing `resolution: "adopted"` everywhere. Make the code check stricter:
  - `adopted` must name a `targetSection` that exists as a heading in the current master plan.
  - `rejected` must carry a rationale of a minimum length.
  - `master_verify` must sample the `adopted` entries and confirm the content is really at the named heading. Add this to its rubric.

### `[MAJOR 4]` Nothing stops two writers from changing the same task folder (§5.2 daemon delegation, `SKILL.md --detach`, §5.1 L8)

L8 locks per **provider**, which protects CLI auth files and subscription windows. Nothing locks per **task**, and Plan 04 has three ways to start work on a task:

- the standalone CLI,
- CLI commands delegated to `serve`,
- detached jobs started from `SKILL.md`.

A failing case: the UI runs `review --target suggestion-02` while a terminal runs `master`. Both read `manifest.json`, both work out the next review number, and both write. The result is a lost manifest update, or two files named `...-review-02`, or a master plan built while a review is half written.

**Fix:**

- Add a per-task lock, `tasks/<slug>/.smartflows/task.lock`, holding the PID.
- Allocate IDs atomically inside the lock, and write artifacts first to `.smartflows/staging/` before renaming them into place (the same pattern Plan 04 already uses for "materialized after ALL finish").
- Make `serve` the only runner whenever it is up. The CLI and `SKILL.md` either delegate to it or take the lock themselves, never both.
- Let `master` refuse to start while a review on the same task is still running, unless `--force` is given.

### `[MODERATE 5]` No extension point for implementation; take four pieces from Plan 05

Plan 05's criticism is right that Plan 04 never says how implementation plugs in. Its remedy is wrong (see the Plan 05 review), but these four pieces are cheap now and expensive to add later:

1. **One `Finding` schema** with a location field that is either `{ kind: "plan_section", planId, section }` or `{ kind: "code_location", file, startLine?, endLine? }`.
2. **A `LedgerVerifier` that works on any target.** Plan 04's verifier is tied to `02-master-plan.json`. Make it take any artifact and its findings, with resolutions per target type (`adopted | rejected | superseded_by_human_note` for plans; later `fixed | rejected_false_positive | plan_invalidated` for code).
3. **Named rubrics on reviews:** `review --target master --rubric security`, with `builtin:*` rubrics and repo files under `prompts/`. This gives "several different review passes" (correctness, then security, then sign-off) without a pipeline language.
4. **`smartflows run <slug>`**, which runs the default sequence until the next human pause.

**The extension point is the command set.** A "preset" is a TypeScript function that calls `suggest`, `review` and `master` in order. Phase 3 adds new commands (`implement`, `check`, `review --target task-NN`) and new preset functions to the same engine, manifest and UI. State this in the master plan so that Phase 3 is understood as an addition, not a rewrite.

### `[MODERATE 6]` Snapshots at HEAD leave out the work the brief may be about (§5.2)

Running planners on a clean snapshot at HEAD fixes the false `git status` failures. But many briefs ("finish the half-done refactor in `src/sync/`") are about uncommitted work, and planners would plan against stale code without knowing it.

**Fix:**

- Add `--include-working-tree`, which applies `git diff HEAD` (plus untracked files outside `tasksDir`) to the snapshot.
- Record the snapshot's base SHA and whether it is dirty in `00-context.json`.
- Have `doctor`/`plan` warn when the working tree has uncommitted changes in paths the brief mentions.

### `[MINOR 7]` Make the cost of a batch visible before it runs (§3.1, §5.4)

"4 agents, `all-peers`" means 4 suggestions plus 12 reviews, and then synthesis, verify, revise and split: about 20 high-effort runs. That is fine on subscriptions, but it can use up a 5-hour window at once. Before any `plan`, `suggest` or `review` batch, have the CLI and UI show the planned run count for each provider and how much quota it has left (`agy usage` and similar). In the UI, ask for confirmation above a set threshold.

### `[MINOR 8]` `--approve-if-clean` lets the machine approve (§3.2.3, §5.2)

The brief asks for humans in the loop at the stages that matter, and approving the master plan is the most important one. Keep the flag, but have it set `status: "APPROVED_AUTO"` and record the approver (`human:<user>` or `auto:<rubric-review-id>`) in the manifest's approval record. `split` and Phase 3 execution can then require `APPROVED` by a human unless the config says otherwise.

### `[MINOR 9]` No review from another model family yet

Plans 04 and 05, and Review 03 on which Plan 04 builds, are all from the Gemini family. By the project's own rule (§3.1 "cross-family priority"), the master plan should be checked by a different family before it is approved. This review is one such pass. Running a Codex pass before M0 would be cheap insurance.

---

## 5. Recommendation for the Master Plan

Use Plan 04 with these changes:

1. Fix [MAJOR 1]–[MAJOR 4]: a snapshot without task artifacts and a clear statement that blindness is cooperative; Markdown as the source of truth for prose; a precise ledger definition with stricter checks; per-task locking with a single runner.
2. Take the four Plan 05 pieces in [MODERATE 5], and state that the command set is the extension point for implementation.
3. Add `--include-working-tree` ([MODERATE 6]), cost previews ([MINOR 7]) and an approval record ([MINOR 8]).
4. Keep Plan 04's milestones (M0–M3, Phase 2, Phase 3) unchanged. Add an explicit decision gate after M0: if the replay of past tasks does not catch clearly more of the known gaps than a single strong agent does, stop and rethink before M2.
