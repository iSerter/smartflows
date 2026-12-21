# Review 01 of Plan Suggestion 06: Artifact-Driven Workbench, Configurable Review Passes, Native Markdown + JSON Ledgers

- **Reviewer:** Claude Opus 5.5 (Claude Code)
- **Date:** 2026-12-21
- **Target:** `tasks/01-smart-dev-workflows/01-plan-suggestion-06.md` (authored by Gemini, Antigravity CLI)
- **Context checked:**
  - `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, plans 01–05, and the reviews of plans 01–05 (including `01-plan-suggestion-04-review-01.md` and `01-plan-suggestion-05-review-01.md`, which Plan 06 answers).
  - The installed CLIs: `claude` 2.1.353, `agy` 1.6.1, `codex` 0.169.0, `opencode` 2.5.1.

Claims marked **(verified)** were checked against the local CLIs on 2026-12-21.

---

## 1. Verdict

**Plan 06 is the right base for the master plan.** It settles every finding from the reviews of Plans 04 and 05:

- prose stays in Markdown, with JSON only for records the code checks;
- task folders are removed from snapshots, and blindness is described honestly as cooperative;
- the ledger now defines which findings count;
- there is a per-task lock;
- approval records who approved;
- there is an M0 go/no-go gate.

Its compromise on configurability (fixed slots holding repeatable `masterReviewPasses[]` arrays, with no `extends` and no reordering of stages) meets the human's requirement to declare review passes in `smartflows.json` without bringing back a workflow language. **This review takes that requirement as decided.**

The new mechanisms Plan 06 adds bring four design problems of their own. They should be fixed before this becomes the master plan:

1. **[MAJOR 1]** Review passes tied to a single file hash can make each other stale over and over, and any edit invalidates all of them.
2. **[MAJOR 2]** Engine writes can overwrite the human's edits made in the IDE, and editing the brief does not mark later artifacts as out of date.
3. **[MAJOR 3]** Snapshots and worktrees are created *inside* the task folder they are meant to hide, and inside the main checkout.
4. **[MAJOR 4]** The per-task lock either blocks the "unbounded" workbench or does not enforce the conflicts it promises to.

---

## 2. What Plan 06 Gets Right (Keep)

- **No step cursor (§3.3).** Readiness is computed from the artifacts by one pure function, `evaluateTaskState`. This removes Plan 05 Review [BLOCKER 1] at its source.
- **Prose in Markdown, records in JSON (§2.3, §3.3.4).** Step A (write the master plan as Markdown) is separated from Step B (extract the ledger and decisions as JSON).
- **Snapshot cleaning (§3.2.2).** The snapshot is cleaned and only the allowed inputs are copied back in. Blindness is described honestly, with a read audit after each run.
- **Findings that count, and stricter ledger checks (§3.3.1–2).** Findings carry forward, can be reopened (`reopensFindingId`) and leave the gate when their suggestion is made inactive. Master-review `blockingIssues` join the ledger. An adopted entry must name a heading that exists, and the rubric includes a spot-check.
- **Override rule (§4.1).** A slot in `smartflows.json` replaces the preset's slot as a whole. Planners have a single source of truth.
- **The synthesizer always revises (§3.3.4 Step C).** The critic never edits the plan.
- **Approval record (§5.1.4).** `split` refuses an `APPROVED_AUTO` plan by default.
- **Cost preview (§6.2)** and the **M0 decision gate (§7)**.
- **Snapshots include the working tree (§3.2.1)** when asked, and the snapshot's base commit and uncommitted state are recorded.

---

## 3. Verified Facts

| Claim | Result |
|---|---|
| `claude -p --permission-mode plan` returns the plan as Markdown in its result text (Step A's assumption) | **Verified for Claude.** A test with `--tools Read,Glob,Grep --output-format json` returned clean Markdown containing the required `##` headings in `result`, with `permission_denials: []`. **Not yet checked for `agy --mode plan`**, which may write a plan artifact instead of returning text. |
| `--allowedTools Read,Glob,Grep` limits what Claude can do (L1) | **Not quite.** `claude --help` lists `--tools <tools...>` as "Built-in tools to make available"; `--allowedTools` approves tools, it does not remove the others. See [MODERATE 5]. |
| `dontAsk` is a valid Claude permission mode | **Verified** (`--permission-mode` choices: `acceptEdits`, `auto`, `bypassPermissions`, `manual`, `dontAsk`, `plan`). |
| `codex exec` read-only sandbox blocks writes, not reads | **Verified** in the earlier review and stated correctly in §3.2. |

---

## 4. Findings (Ordered by Severity)

### `[MAJOR 1]` Hash-bound review passes can loop, and any edit invalidates all of them (§3.3.3, §3.3.4 Step C, §6.2 `approve`)

A pass `P` counts as verified only if a review exists with `passId === P.id`, `targetSha256 === masterPlan.sha256` and `approved === true`. Every revision changes the hash. Together with more than one pass that can revise the plan, this leads to two failure cases.

**Case 1: two passes keep making each other stale.** With `masterReviewPasses: [sufficiency, security]`:

1. `sufficiency` approves version X.
2. `security` rejects X; `master_revise` produces version Y.
3. `sufficiency` is no longer verified on Y.

What happens next depends on a detail the plan leaves open:

- **If Step C works out which passes are stale on every loop**, it runs `sufficiency` again. That run may revise the plan and make `security` stale. Each pass has its own `defaultReviseRounds`, but there is no overall limit, so nothing guarantees the loop ends.
- **If Step C works out the stale passes only once, at the start**, `master` finishes with `sufficiency` stale. Then `approve` fails its precondition, and the next `master` call starts the same cycle.

The section heading says "Order-Preserving", but the text never defines what that means.

**Case 2: a small edit costs a full re-review.** A one-word typo fix in the IDE changes the hash, so every pass becomes stale. `approve` then requires N new high-effort review runs, or a `--force`, which makes the approval record meaningless.

**Fix:**

1. **Passes run in order.** A revision made in response to pass *k* makes stale only pass *k* and the passes after it. Record a `revisionCause: { passId, reviewId }` with each revision.
2. **Earlier passes stay valid on provenance.** Pass *j* < *k* remains verified if every revision since its verified hash has a `revisionCause` whose findings are all in the ledger. The cross-family spot-check in the last pass covers the changed sections.
3. **Set an overall limit per `master` call:** `maxAutoRevisionsPerInvocation`, defaulting to the sum of `defaultReviseRounds`. When it is reached, the task pauses as `NEEDS_DIRECTION` and the open passes are shown. The human can still start more rounds without limit.
4. **Human edits do not need a full re-review.** When the last change was made by a human, `approve` shows the diff since the last fully verified version and lets the human approve it (recorded as `{ approvedSha256, passesVerifiedOnSha256 }`). It can also offer to re-run only the passes the human picks. The human's approval is the authority; the hash rule is there to inform it.

### `[MAJOR 2]` Engine writes can overwrite human edits; brief edits do not mark later artifacts stale (§3.3.3, §3.3.4 Step A, §3.1 Workbench)

Plan 06 treats direct edits to `02-master-plan.md` in the IDE as normal, and detects them by hash. But it detects them only *after* the fact:

- **Lost edit:** a `master` revision (Steps A–C) runs for 10–30 minutes. If the human edits `02-master-plan.md` in the IDE during that run, Step A writes over the edit when it finishes. `task.lock` cannot stop an editor.
- **Stale brief:** editing `00-task-brief.md` after suggestions and reviews exist changes nothing in `evaluateTaskState`. The workbench goes on presenting suggestions written for the old brief as current, and synthesis uses them without warning.

**Fix:**

1. **Record input hashes.** Every run records the hashes of its inputs when it starts (`inputs: [{ path, sha256 }]`), including the hash of its target file.
2. **Compare before writing.** If the target's hash has changed when the engine is about to write, the engine:
   - never overwrites;
   - writes `02-master-plan.candidate-vN.md` (and its ledger candidate) to staging;
   - marks the task `CONFLICT` in the manifest.

   The UI then offers: keep the human version, take the candidate, or have the synthesizer merge the human's edit into the candidate.
3. **Track the brief.** Every suggestion, review and master revision records `briefSha256`. When the brief changes, `evaluateTaskState` flags each of them `staleBrief`. The workbench shows a banner, and `approve` requires the human to acknowledge it.

### `[MAJOR 3]` Snapshots and worktrees are created inside the task folder and the main checkout (§3.2.1, §5 layout, §7 Phase 3)

§3.2.1 creates snapshots "under `.smartflows/snapshots/<runId>/`". The layout in §5 puts `.smartflows/` inside `tasks/<slug>/`, so the full path is `tasks/<slug>/.smartflows/snapshots/<runId>/`. This has three consequences:

1. **The hidden files are right next door.** A blind planner's working folder sits three levels below the files it must not see: `../../../01-plan-suggestion-01.md` resolves to the sibling suggestion. Plan 06 already admits that read-only sandboxes do not limit reads, so the cleaning step in §3.2.2 removes the copy *inside* the snapshot but leaves the originals one relative path away. The read audit also gets harder, because the snapshot path is itself inside the "parent checkout" the audit is supposed to flag.
2. **Tools in the host repo see duplicate copies.** Being gitignored hides the copies from git and ripgrep, but not from:
   - Jest/Metro module maps (duplicate `package.json` name errors);
   - `tsc`/ESLint globs that do not read `.gitignore`;
   - IDE indexing and file watchers;
   - Docker build contexts.

   With 2–4 parallel planners, that is 2–4 full copies of the repo inside it.
3. **Leftover worktree records.** A crash leaves stale entries in `.git/worktrees/`, and the next `git worktree add` at the same path fails.

Phase 3's `.smartflows/worktrees/` (for write-mode builders) has the same problem, with higher stakes.

**Fix:**

- Put snapshots and worktrees outside the repo: `~/.smartflows/work/<repoId>/<runId>/` (or `$TMPDIR`, mode `0700`).
- Run `git worktree prune` and remove orphaned run folders when the server starts and in `doctor`.
- Have the read audit flag any access outside `~/.smartflows/work/<repoId>/<runId>/`.
- Keep `tasks/<slug>/.smartflows/` only for task-level state (`runtime.json`, `staging/`, `logs/`, `assets/`).

### `[MAJOR 4]` The per-task lock either blocks the workbench or protects too little (§6.2 "Dual Locking")

§6.2 says ID allocation, staging renames and manifest writes happen inside `task.lock`, *and* that "`master` refuses to start while a review on the same task holds the lock". Those two statements describe different locks:

- **If the lock is held for the whole run**, which "refuses to start while a review holds the lock" implies, then it blocks everything else on the task:
  - "+ Add Review" while a suggestion is being written waits up to `stepTimeoutMinutes` (20 minutes);
  - two reviews of different suggestions cannot run in parallel;
  - this goes against the "unbounded" workbench and against the parallel `staging/` design in §5.
- **If the lock is held only for the short critical sections** (IDs, renames, manifest writes), nothing stops `master` from synthesizing while a review it should include is still running. That is exactly the conflict Plan 04 Review [MAJOR 4] described.

The plan also never says how a stale lock is recovered (a crashed process, or a PID reused by another process after a reboot).

**Fix: two mechanisms.**

1. **A short write lock (`task.lock`)** for ID allocation, staging renames and `manifest.json` writes only. It is held for milliseconds.
2. **A list of runs in flight** (`runtime.json` → `inFlight[]`). Each entry has `{ runId, command, inputs[], outputs[], pid, processStartTime }`. `evaluateTaskState` and each command check it against conflict rules:

| Starting ↓ / In flight → | `suggest` | `review` (suggestion) | `review` (master) | `master` | `split` |
|---|---|---|---|---|---|
| `suggest` | allowed | allowed | allowed | warn (the new suggestion will not be in this synthesis) | allowed |
| `review` (suggestion) | allowed if the target exists | allowed | allowed | warn | allowed |
| `master` | block or `--force` | block or `--force` | block | block | block |
| `approve` | allowed (in-flight runs listed) | warn | block | block | block |

3. **Stale-run recovery.** An entry is stale when its `pid` is not alive, or when the live process's start time differs from `processStartTime` (the PID was reused). Stale entries are cleared, and their staged outputs are kept for `resume`.

### `[MODERATE 5]` Claude's read-only mode should restrict which tools exist, not which are pre-approved (§6.1 L1)

L1 uses `--permission-mode plan --strict-mcp-config --allowedTools Read,Glob,Grep`. In `claude` 2.1.353, `--allowedTools` approves tools without prompting; it does not remove the other built-in tools. Removing them is what `--tools` is for ("Built-in tools to make available", verified). Invariant 2.4 promises that web fetching is disabled, and it should not rest on how plan mode happens to treat `WebFetch`/`WebSearch` or how print mode handles a denied prompt.

**Fix:**

- Read-only Claude runs use `--tools Read,Glob,Grep --permission-mode plan --strict-mcp-config`, or `dontAsk` in place of `plan` if plan mode causes trouble in long runs.
- Keep `--allowedTools` only to avoid prompts.
- Add recorded tests to M0 that:
  - check each provider in read-only mode reports no Bash, Edit, Write or WebFetch tools at startup;
  - check Step A returns Markdown in `result.text` for **each** provider, especially `agy --mode plan`, which may produce a plan artifact rather than text.

### `[MODERATE 6]` `commitIntermediateArtifacts: true` is set but never specified (§4.1 `safety`)

The plan never says:

- which branch receives the commits, or when (after each batch? after each artifact?);
- whether the user's pre-commit hooks run (lint-staged, formatters, commit-message checks);
- how commits behave next to the user's own staged changes, or mid-rebase or mid-merge.

The default is now `includeWorkingTreeInSnapshots: true`, which assumes a dirty working tree is normal. That makes committing to the user's current branch on its own both likely and intrusive.

**Fix:**

- Default `commitIntermediateArtifacts` to `false` locally; the human commits `tasks/<slug>/` when they choose.
- On the Phase 2 dev server, commit to `smartflows/<slug>` in the server's own clone.
- If it is enabled locally:
  - commit only the `tasks/<slug>/` paths (`git commit --only -- tasks/<slug>`);
  - refuse to commit during a rebase, merge or cherry-pick;
  - state plainly how hooks are handled. Prefer running them and showing any failure, not skipping them.

### `[MINOR 7]` Blind runs receive the full notes file (§3.2.2)

Blind runs copy `00-notes.md`, which §5 defines as the rendered history of *all* human notes. Notes often refer to earlier suggestions ("write plan 04 like plan 02 but move GitHub Actions to Phase 2"), so this leaks the direction of earlier rounds to a planner meant to work blind.

**Fix:** render a notes file for each run (`notes-for-run.md`) holding only the notes whose scope includes that run. Record their IDs in `inputNoteIds`.

### `[MINOR 8]` Unclear who writes `00-context.json` (§3.1 [1], §5)

Plan 06 dropped Plan 04's `reconAgent` and calls `00-context.json` a "neutral repo map". Every blind planner receives this file. If a single model writes it, that model's view shapes all the "independent" plans (the upstream bias Review 02 flagged). If code builds it, the plan should say so and list what it contains:

- the file tree;
- the package manifests and scripts;
- the `AGENTS.md`/`CLAUDE.md` rules;
- the snapshot's base commit and uncommitted state;
- media metadata.

**Fix:** state that `00-context.json` is built by code only. Any summary written by a model is an opt-in extra, labelled with its author.

### `[MINOR 9]` The default confirmation threshold fires on the default `master` sequence (§4.1, §6.2)

`confirmBatchAboveRuns: 6` is meant to stop expensive fan-outs. But one default `master` call (Step A, Step B, one verify, a revise covering Steps A and B, and a re-verify) comes to about 6–7 runs, so the human is asked to confirm on the default, everyday path. Either count only planning fan-out batches (`plan`, `suggest`, `review` with more than one agent), or raise the default to about 10.

---

## 5. Recommendation for the Master Plan

Adopt Plan 06 with these changes:

1. **Review passes ([MAJOR 1]):** passes run in order, a revision makes stale only its own pass and later ones, earlier passes stay valid on provenance, an overall auto-revision limit applies per `master` call, and a human edit is approved against a diff without a full re-review.
2. **Human edits ([MAJOR 2]):** record input hashes, compare before writing, write candidate files and a `CONFLICT` state, and flag artifacts made from an older brief.
3. **Snapshots and worktrees ([MAJOR 3])** live outside the repo, under `~/.smartflows/work/<repoId>/`, with prune and cleanup on startup.
4. **Locking ([MAJOR 4]):** a short write lock, plus a list of in-flight runs with the conflict rules above and recovery of stale runs by process start time.
5. **Claude read-only mode ([MODERATE 5])** uses `--tools Read,Glob,Grep`. M0 adds recorded tests per provider for the tool set and for Markdown appearing in the result text.
6. **Commits ([MODERATE 6]):** default `false` locally, with branch, timing and hook behaviour specified.
7. **Minor fixes:** a notes file per run ([MINOR 7]), `00-context.json` built by code only ([MINOR 8]), and a confirmation threshold that fits the default path ([MINOR 9]).

None of these changes alter Plan 06's architecture, phases or `smartflows.json` shape. They define precisely the state, writing and isolation mechanisms that the plan introduced but left open.
