# Review 01 of Plan Suggestion 01: SmartFlows (`sf`)

- **Reviewer:** Claude (Opus 5.5)
- **Date:** 2026-12-21
- **Plan reviewed:** `01-plan-suggestion-01.md`
- **Disclosure:** I wrote `01-plan-suggestion-02.md`, which recommends a different approach (Archon as the engine instead of a custom CLI). I tried to judge plan 01 on its merits, and section 2 lists what it does better than my plan. Read the build-vs-buy points (section 6) with this in mind. A review from a different model family would balance it.
- **How I checked the plan:**
  - Read the plan in full.
  - Re-read both review screenshots.
  - Checked the CLI flags it uses against the local `--help` of `claude` 2.1.353, `codex` 0.169.0, `gemini` 0.49.0, `agy` 1.6.1 and `opencode` 2.5.1.
  - Looked at the environment variables present inside a running Claude Code session.
  - Re-checked the Pi and Archon docs.

  Claims marked **(verified)** were checked one of these ways. Others are my judgment.

---

## 1. Verdict

Plan 01 is a strong plan. On process design it is more detailed than plan 02 in several places:

- blind isolation that is actually enforced;
- three cost tiers;
- a fact-check step inside the cross-review;
- a one-page summary for the human gate;
- shared interfaces locked before parallel builds start;
- the hard parts of running agent CLIs as child processes.

Most of it should go into the master plan.

Its main problems:

1. **Scope and effort are underestimated.** It proposes building a workflow engine plus a parallel build engine from scratch, estimated at 800–1,200 lines of code. Realistically that is several times larger. It also starts building before proving the planning loop beats a single plan.
2. **Some reasons for rejecting the alternatives are factually wrong.** See E2 and E3. The conclusion may still hold for the planning stages, but not for the stated reasons.
3. **Some adapter configs wouldn't work as written.** See E1, E4 and E6.
4. **No independent check of the master plan in the default tier.** In the `standard` tier, nobody verifies the merged plan before the human sees it, and "sufficient" is never defined.
5. **The cross-family rule can be defeated.** It is enforced per CLI, not per model, so two CLIs running the same model count as different families.
6. **Safety is not addressed.** Builders run on the host machine with permission checks turned off, and Milestone 4 adds GitHub-issue intake, which opens the door to prompt injection.

**Recommendation:** keep plan 01's process design and its planning-only Milestone 1, after fixing the issues below. Don't build Stages 5–7 (task graph, worktree waves, merges) yet. Decide on them after the planning loop has proved itself (section 6).

---

## 2. Ideas to adopt (plan 01 has these, plan 02 lacks or underplays them)

1. **Blind isolation enforced by mechanics, not by instructions.**
   - Planners write to temporary buffers.
   - Their outputs are copied into place only after every planner has finished.
   - A `git status --porcelain` check confirms no planner changed the repo.

   Plan 02 only said "blind to each other", which a planner running `ls` on the task folder would quietly break.
2. **Workflow tiers (`quick` / `standard` / `airtight`).** These let small tasks skip the three-model overhead. It's better than plan 02's per-brief flag for a third planner.
3. **A fact-check section in the cross-review.** Every file path, symbol, flag and rule cited in any plan is checked against the codebase. This directly targets made-up details.
4. **A table for incompatible design forks.** When plans propose mutually exclusive architectures, they are compared side by side. Plan 02's synthesis step left this implicit.
5. **`02-decision-summary.md`, a one-page summary for the human gate.** This makes the human gate cheap to pass. (See G2 for a caveat.)
6. **A fixed section template for every plan,** including *Explicit Non-Goals* and *Existing Repo Primitives to Reuse*.
7. **Wave 0 contract locking.** Shared interfaces, schemas and stubs are merged before any parallel tasks start. This addresses the main way parallel coding agents fail.
8. **Engineering details for running agent CLIs as child processes:**
   - prompts delivered through stdin or a file, with an audit trail;
   - environment cleanup for nested agents (needed, see E5);
   - process groups and timeouts;
   - resume that re-runs only the planner that didn't finish.
9. **A fake agent CLI for zero-token integration tests.**
10. **Ambiguity gate rule:** never ask the human a question that reading the code would answer, and offer multiple-choice answers with recommended defaults.
11. **Exit code `42` (`PAUSED_FOR_HUMAN`).** A simple, scriptable way to signal a pause.

---

## 3. Factual errors

### E1. The OpenCode adapter would start the interactive UI instead of running headless (verified)

`opencode --standalone --auto -p "{pointerPrompt}"` runs the root command. According to local `opencode --help`, the root command takes `[<directory>]` to "start OpenCode in", and `-p` there is the starting prompt for the interactive UI. Headless use is the `run` subcommand ("Run OpenCode with a message"), which has its own `--model provider/model` and `--format json`. As written, the step would hang until it hits `stepTimeoutSeconds`.

**Fix:** use `opencode run --standalone --auto -m <provider/model> --format json "<pointer prompt>"`, and have `sf doctor` test it with a real dry run.

### E2. "Pi requires raw pay-per-token API keys for every provider" is partly wrong

Pi's `docs/subscriptions.md` describes `/login` → "Sign in with an account". That covers ChatGPT/Codex, GitHub Copilot, Google AI Ultra, xAI and others. The claim **is** true for Anthropic (API key or OAuth token, but no Claude Pro/Max option) and for the Gemini CLI or Antigravity subscriptions (not listed).

The real point is narrower, and it holds: going through Pi, you can't use your Claude Max and Gemini CLI subscriptions. That does hurt Pi as the main engine. It doesn't rule Pi out as an extra adapter.

### E3. The Archon description is out of date

The plan says Archon "Requires Bun + SQLite/Postgres + `.archon` platform layer" and has "lagging adapters for `agy`/`gemini`". Corrections:

- **Install:** Archon v0.20.x ships prebuilt binaries and a Homebrew/curl installer.
- **Bun:** needed only to build from source and for `script` steps.
- **Database:** SQLite by default, Postgres optional.
- **Gemini and Antigravity:** Archon supports Claude Code, Codex and Pi. It has **no** Gemini CLI or Antigravity adapter at all, which is worse than "lagging". Gemini is reachable only through Pi, which means an API key or a Google AI Ultra plan.

The point about dynamic task graphs is fair, but partly met by Archon's loops, sub-workflow steps and the build-queue in `archon-software-factory`.

### E4. Stale model ids

`claude-opus-4-6` and `claude-sonnet-4-6` are old. The local `claude --help` (verified) accepts aliases: `--model opus`, `sonnet` or `fable`. Use aliases in the default config, so `sf` doesn't quietly run old models or break when an id is retired. Give the Gemini, Codex, Antigravity and OpenCode adapters an explicit `--model` too. Right now they use whatever each CLI defaults to, which makes "which model wrote this plan" impossible to trace.

### E5. The environment-cleanup list is incomplete and uses the wrong approach (verified)

Inside this Claude Code session, the environment has much more than `CLAUDECODE` and `CLAUDE_CODE_ENTRYPOINT`. It also has:

- `CLAUDE_CODE_MESSAGING_SOCKET` and `CLAUDE_CODE_MESSAGING_TOKEN`;
- `CLAUDE_CODE_SESSION_ID` and `CLAUDE_CODE_CHILD_SESSION`;
- `CLAUDE_PID` and `CLAUDE_EFFORT`;
- more besides.

Removing a fixed list of names is fragile, and it passes a parent session's messaging token to every child agent.

**Fix:** start child processes with an **allowlist** instead:

- `PATH`, `HOME`, `USER`, `LANG`, `TERM` and `TMPDIR`;
- the auth variables each adapter declares it needs.

Have `sf doctor` print what was passed through.

### E6. The read-only planner setup contradicts the plan's own Rule 1

Rule 1 rightly says the Opus breakthrough came from "inspect[ing] actual pixels of `astronautexample.mp4`". But the planners are configured as:

- `claude --allowedTools Read,Glob,Grep`;
- `gemini --approval-mode plan` (read-only);
- `codex --sandbox read-only`.

`Read` can view still images but not video. Getting frames out of an `.mp4` takes `ffmpeg` or `ffprobe`, which needs a shell, and these setups block it. The exact behaviour the plan values is blocked by its own config.

**Fix, either way:**

- **(a)** In Stage 1, a fixed step extracts representative frames and metadata from media files into `context/assets/`, where planners can `Read` them. Or:
- **(b)** Allow an allowlisted, read-only `Bash(ffprobe:*)` / `Bash(ffmpeg … -f image2 /tmp/…)`.

(a) is simpler and behaves the same on every CLI.

### E7. The effort estimate (800–1,200 lines of code) is not credible

The scope includes:

- 7 stages;
- 5 adapters, each with its own input and output quirks;
- process-group management and timeouts;
- resume based on checksums;
- a task-graph validator with automatic serialization;
- a worktree manager with merge and regression handling;
- an Agent Skill;
- integration tests.

I'd expect several thousand lines plus ongoing upkeep as five CLIs change their flags. These CLIs ship new versions weekly. (For comparison, Archon has about 5,600 commits.) That changes the build-vs-buy picture for Stages 5–7.

---

## 4. Gaps

### G1. No check of the master plan in `quick` and `standard`, and no definition of "sufficient"

The sign-off review ("Bounded Peer Sign-Off") runs only in the `airtight` tier. In the default `standard` tier, the merged plan goes straight to the human. Synthesis is where new errors appear. A common one is an incoherent hybrid of two incompatible designs that neither planner proposed.

The plan also never says when a plan is good enough. That is the core question of the weak-planning problem.

**Suggestion:**

- Add a one-pass red-team check of `02-master-plan.md` in **every** tier, by a fresh session from a different family than the synthesizer.
- Check it against an explicit rubric:
  - every requirement traced to a task;
  - no open questions;
  - each task has acceptance criteria and a verification command;
  - risks have mitigations;
  - claims cite files.
- The reviewer returns `{approved, blocking_issues[]}` as structured output.
- Plan 02, section 2.3 has a ready-made rubric.

### G2. The synthesizer favours its own plan and grades its own summary

`claude-opus` is a planner and the synthesizer in every tier. It also writes `02-decision-summary.md`, the one document the human is told is enough to read. That one session decides what to adopt from its own plan versus a rival's, and then summarises its own choices for the human. Nothing checks that what the summary leaves out is unimportant.

**Suggestions:**

- **An adoption ledger.** The synthesizer must list every "Must-Adopt" item and every `[BLOCKER]`/`[MAJOR]` finding from every review, marked *adopted (where)* or *rejected (why)*. The G1 red-team checks the ledger against the review files. Anything left off the ledger is a blocking issue.
- **A summary that traces back to sources.** Every line of the decision summary links to the plan, review or ledger entry it came from.
- **Optional:** in `airtight`, rotate the synthesizer, or use a session that wrote none of the plans.

### G3. The cross-family rule applies per CLI, not per model

The config gives `family` to the **CLI**: `agy: "antigravity"` and `opencode: "opencode"`. But Antigravity is Google's tool and runs Gemini models by default, so it's "google". OpenCode can run any provider, Anthropic included. So `verifierPolicy: "different-family"` can pass Claude-reviewing-Claude (through OpenCode) or Gemini-reviewing-Gemini (through `agy`) without anyone noticing.

**Fix:**

- Set `family` on the **(CLI, model)** pair.
- Pass `--model` explicitly for every agent.
- Have `sf doctor` / the run log record which model actually answered. Where the CLI reports it, read it from the JSON output.

### G4. The rejection path at the human gates is undefined

`sf approve` exists, but there is no `sf reject`. What happens when the human disagrees with the master plan: edit by hand, re-synthesize, or re-plan from scratch? The plan says "optionally edit `02-master-plan.md`". But hand edits skip the red-team and the ledger, and the checksums in `status.json` would then fail to match.

**Suggestion:**

- Add `sf reject <slug> --to synth|plan --feedback "..."`. Feedback goes into `03-human-feedback-rN.md`, and the run goes back to that stage. Then the red-team runs again.
- Treat manual edits as a new revision that needs a quick red-team check, or an explicit `--force`.

### G5. No way back to planning when a build shows the plan is wrong

`PLAN_INVALIDATED` is named but never defined. Builders often discover mid-build that the plan was wrong.

Define:

- **Who can raise it:** a builder, a verifier, or a failing test.
- **What it records:** evidence, plus the affected tasks.
- **What happens:**
  - **Small, contained fix:** amend the task.
  - **Change to shared interfaces or architecture:** pause the affected tasks, run a partial re-plan (synthesis + red-team) using only the delta, and require human approval.

### G6. `ownedPaths` are predicted, not enforced

The model doing the task breakdown guesses each task's files. Builders routinely touch files outside them:

- `package.json` and lockfiles;
- barrel `index.ts` files and route registries;
- database migrations (numbering collisions);
- generated code;
- snapshots and i18n files.

The automatic serialization only protects against overlaps that were predicted.

**Suggestions:**

- After each build, compare the actual diff with `ownedPaths`. A change outside them means rebase onto the latest state and re-verify, or escalate.
- Keep a project-level list of **hot files** that always forces tasks to run one after another.
- Define who resolves merge conflicts, and what happens when the full test suite fails after a clean merge. Right now neither has an owner.

### G7. Worktree environments

Each parallel worktree needs its own setup:

- installed dependencies;
- a copy of `.env`;
- separate ports;
- databases or containers;
- build caches.

None of this is addressed. With `maxParallelWorktrees: 3` and `npm install` in each worktree, setup cost and port collisions will dominate. Add a per-project `worktreeSetupCmd`, port allocation, and shared caches.

### G8. Safety: no sandbox, permission checks off, prompt injection

Builders run on the host with:

- `claude --dangerously-skip-permissions`;
- `opencode --auto`;
- `gemini --approval-mode auto_edit`.

Inputs include repo content and, in Milestone 4, **GitHub issue text**. Both are channels for prompt injection. Your environment also holds credentials. Codex's `workspace-write` sandbox is the only real boundary in the config.

**Suggestions:**

- Run builders in a container or OS sandbox (Claude Code sandbox settings, macOS `sandbox-exec`, or Docker).
- Restrict network access.
- Pass in no secrets apart from the agent's own auth.
- Treat issue text as untrusted data in every prompt.
- Don't enable issue intake until the sandbox exists.

### G9. Rate limits, cost and budgets come too late

Running 2–3 planners and reviewers in parallel, plus parallel builders, on **subscription** plans will hit usage windows and quotas quickly. Claude's 5-hour windows and Gemini's daily quotas are examples. Cost and duration tracking only arrives in Milestone 4.

**From Milestone 1, add:**

- a concurrency limit per provider;
- a time and token budget per run, which pauses for the human when exceeded;
- detection of rate-limit errors, with backoff, so a quota hit isn't counted as a failed task.

### G10. Running the skill inside an agent will hit the host's tool timeout

The Agent Skill has the host agent call `sf run <slug>`. Claude Code's Bash tool times out after at most 10 minutes in the foreground, and `stepTimeoutSeconds` is 900 for a **single** step. Other hosts have different limits. As designed, the host's tool call times out while `sf` keeps running.

**Suggestions:**

- `sf run --detach` returns at once, and `sf wait <slug> --until-pause` blocks with a configurable limit.
- Or tell hosts to use their background-run feature (`run_in_background` in Claude Code).
- Write the skill around "start, then wait or poll, then handle exit 42".

### G11. No proof-of-value step and no learning loop

The roadmap starts by building. Nothing measures whether the forge actually beats a single strong plan, or whether `airtight` justifies its cost over `standard`.

**Suggestions:**

- **Milestone 0.** Replay 2–3 past tasks with known gaps (the breakout-video planning is one), and score how many gaps each tier catches and at what cost.
- **A short retrospective after every run.** Note which review findings mattered and which plan ideas survived, and feed that into the prompts over time.

### G12. Unclear git handling of `tasks/`

- **Machine state:** `status.json` holds PIDs and timings, so it changes constantly.
- **Size and secrets:** `runs/` holds full prompts and raw CLI logs. That can be large and may contain secrets echoed by tools.

Specify what gets committed and what goes in `.gitignore`. Suggested split:

- **Commit:** brief, plans, reviews, master plan, decisions, task graph.
- **Ignore:** `runs/` and the volatile parts of `status.json`.

Also specify how `tasks/<slug>/` written in the main checkout reaches the worktree branches. Builders need `task-XX.md` and the master plan available on their branch.

### G13. Small leaks in blind isolation

`/tmp/smartflows-<runId>/` is a predictable shared folder, and an agent with shell access can list it. Planners can also read earlier `tasks/*` folders, which may contain related plans. Fixes:

- capture planner output from stdout, or the CLI's output file, not from files the planner writes;
- use one random temp folder per planner, outside the working directory;
- for `airtight`, optionally hide `tasks/` from the snapshot.

### G14. Structured output is used inconsistently (verified)

Only the `agy` adapter uses a JSON schema. But local help shows:

- `claude` has `--json-schema`;
- `codex exec` has `--output-schema`;
- `gemini` has only `-o json` (no schema).

Approve/block verdicts and the task graph should use the CLIs' own schema support where it exists. Gemini needs a validate-and-retry wrapper. Don't parse markdown for decisions that control the workflow.

### G15. No shared baseline of facts, a trade-off to decide on purpose

Stage 1 only checks for ambiguity, so each planner rediscovers the codebase itself. That's good for variety (Rule 1), but it costs tokens, and planners can reach different "facts". Plan 02 went the other way, with a shared `context.md`, which risks anchoring everyone.

**Suggested middle ground:** Stage 1 writes a **neutral inventory** with no conclusions or recommendations, and planners are still told to explore further:

- relevant files;
- constraints from `AGENTS.md`;
- media frames (see E6);
- build and test commands.

---

## 5. Risk register

| # | Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|---|
| R1 | The custom engine grows well past its estimate; upkeep of 5 CLI adapters eats the time saved | High | High | Build only Stages 0–4 first; decide on Stages 5–7 after Milestone 0/1 (section 6); trim to 3 adapters at first |
| R2 | CLI flag or output changes break adapters silently | High | Medium | Pin CLI versions; `sf doctor` runs a real smoke test per adapter; tests that check the format of recorded CLI output |
| R3 | Same model reviews its own work through a different CLI | Medium | High | G3: family per model, explicit `--model`, log the model that actually answered |
| R4 | The synthesizer drops good ideas or blends designs badly; the human signs off from a one-page summary | Medium | High | G1 + G2: red-team in every tier, adoption ledger, summary that traces to sources |
| R5 | Prompt injection or damage from builders with permission checks off | Medium | High | G8: sandbox, network limits, no secrets, issue text treated as data |
| R6 | Subscription quotas hit mid-run; runs stall or fail as false build failures | High | Medium | G9: concurrency per provider, budgets, backoff |
| R7 | Parallel worktrees collide on files outside `ownedPaths`, ports or migrations | High | Medium | G6 + G7: check diffs, hot-file list, worktree setup |
| R8 | Host agent's tool timeout kills the skill's orchestration | High | Low–Med | G10: detach, then wait |
| R9 | No evidence the forge beats one strong plan; effort is wasted | Medium | High | G11: Milestone 0 replay with scoring |

---

## 6. Build-vs-buy: a suggested hybrid

For the **planning stages (0–4)**, plan 01's case for a thin custom runner is stronger than plan 02 allowed:

- it runs the CLIs you already have installed, signed in to your **Claude Max and Gemini/Antigravity subscriptions**;
- Archon has no Gemini adapter, and reaching Gemini through Pi needs an API key or Google AI Ultra;
- Archon and Pi aren't installed here (verified);
- the planning stages are mostly "run N CLIs in parallel, collect markdown, pause".

A few hundred lines is realistic for that.

For the **execution stages (5–7)**, the picture flips:

- worktree lifecycle;
- merge queues;
- CI and review-comment loops;
- conflict handling;
- resume across days.

These are exactly what Archon and `archon-software-factory` have already built and debugged. They are also where the line-count estimate is furthest off.

**Suggestion:**

1. **Milestone 0:** replay past tasks to prove the planning loop is worth it (G11).
2. **Milestone 1:** a thin `sf` covering Stages 0–4 only, including the fixes for G1–G4, G9, G10, G13 and G14, plus E1–E6.
3. **Decision point:** for execution, try (a) Archon / `archon-software-factory`, using `tasks/<slug>/` as the input format, before (b) building Stages 5–7 yourself. Keep the folder layout engine-neutral so either works.

---

## 7. Changes in priority order

**Must change, before Milestone 1:**

- [ ] Fix the OpenCode adapter to use `opencode run` (E1). Use model aliases and an explicit `--model` everywhere (E4).
- [ ] Use an environment allowlist for child processes (E5).
- [ ] Make media visible to read-only planners, via frame extraction in Stage 1 (E6).
- [ ] Add a red-team check of the master plan with a rubric in every tier (G1).
- [ ] Add an adoption ledger, and a decision summary that traces to sources (G2).
- [ ] Set `family` per (CLI, model) pair (G3).
- [ ] Add `sf reject` with feedback, and a policy for manual edits (G4).
- [ ] Use each CLI's own structured output for decisions that control the workflow (G14).
- [ ] Support detach and wait for the skill (G10).
- [ ] Add concurrency limits per provider and run budgets (G9).

**Should change:**

- [ ] Add Milestone 0, the replay with scoring (G11).
- [ ] Write a neutral facts inventory in Stage 1 (G15).
- [ ] Tighten blind isolation: random temp folder per planner, capture from stdout (G13).
- [ ] Define what is committed and what is ignored (G12).
- [ ] Correct the Pi and Archon descriptions (E2, E3), so the build-vs-buy decision rests on accurate facts.
- [ ] Revise the effort estimate (E7).

**Before any execution stage (5–7):**

- [ ] Sandbox the builders and treat issue text as untrusted (G8).
- [ ] Check diffs against `ownedPaths`, keep a hot-file list, and give merge conflicts and regressions an owner (G6).
- [ ] Add per-worktree setup and port allocation (G7).
- [ ] Define the re-plan flow for `PLAN_INVALIDATED` (G5).
- [ ] Re-evaluate building versus Archon / `archon-software-factory` (section 6).

---

## 8. Notes for the master-plan synthesis

While reviewing plan 01, I found problems in **my own** plan 02 that the synthesis should correct:

1. **Wrong credit for one idea.** Plan 02 credits the CORS/byte-range hub work to Opus. The Opus screenshot lists it under "Good ideas I missed", so it was **Gemini's** idea. Plan 01 credits it correctly.
2. **Plan 02's Gemini route has a cost it didn't mention.** It sends Gemini through Archon → Pi, which needs a Gemini API key or Google AI Ultra. It cannot use the Gemini CLI or Antigravity subscription already installed here.
3. **Plan 02 has the same synthesizer bias.** Claude Opus is both plan-A author and synthesizer there too, so the G2 suggestions apply to both plans.
4. **Plan 02 also lacks enforced blind isolation** (section 2, item 1) and the fact-check section in reviews (item 3).

---

## 9. Evidence

- **Local CLI help (2026-12-21):**
  - `opencode --help` and `opencode run --help`: the root command starts the interactive UI; `run` is headless.
  - `claude --help`: `--model` accepts aliases; `--json-schema`; `--allowedTools`.
  - `codex exec --help`: `--sandbox`, `-o/--output-last-message`, `--output-schema`.
  - `gemini --help`: `--approval-mode {default,auto_edit,yolo,plan}`, `-o json`, no schema flag.
  - `agy --help`: `--mode {accept-edits,auto,plan}`, `--json-schema`, `--no-server`.
- **Installed:** `claude`, `codex`, `gemini`, `agy`, `opencode`, `node` v24.11.1. **Not installed:** `pi`, `bun`, `archon`.
- **Environment variables** inside Claude Code (names only): `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, `CLAUDE_CODE_MESSAGING_SOCKET`, `CLAUDE_CODE_MESSAGING_TOKEN`, `CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_PID`, `CLAUDE_EFFORT` and others.
- **Pi subscriptions:** https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md
- **Archon (v0.20.2, providers, install, SQLite default):** https://github.com/coleam00/Archon · https://archon.diy/reference/workflow-language/
- **Screenshots:** `docs/problems/weak-planning/opus-review-example.png` (Opus listing Gemini's ideas, including the CORS/byte-range item) and `gemini-review-example.png` (Gemini listing Opus's ideas).
