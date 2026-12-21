# Review 01 of `01-plan-suggestion-02.md`

- **Reviewer:** Gemini (Antigravity CLI)
- **Target:** `tasks/01-smart-dev-workflows/01-plan-suggestion-02.md` (authored by Claude Opus)
- **Reference Context:** `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, both review screenshots, Archon v0.20 workflow semantics, and direct inspection of the local development environment.

---

## 1. Executive Verdict

`01-plan-suggestion-02.md` nails the **process philosophy** of fixing weak planning—especially its formal sufficiency rubric (§2.3), explicit `05-decisions.md` rejected-alternatives log (§2.2 P4), anti-loss accounting during synthesis (§5), and Phase 0 historical backtesting (§6).

However, when evaluated as an executable **AI-driven software factory**, the plan has **two workflow-breaking bugs in its planning DAG**, **three major architectural blind spots** (upstream single-model discovery anchoring, degrading Gemini by routing through `pi` instead of native installed CLIs, and a bare-bones 8-line Phase 2 execution design), and **real operational friction** around Archon's v0.20 churn and artifact isolation model.

Below is a structured breakdown of what to **keep**, what **facts/assumptions break in reality**, and **concrete fixes** for the master plan.

---

## 2. Strong Ideas in Plan 02 to Adopt into the Master Plan

1. **First-Class `05-decisions.md` + Mandatory "Ideas-to-Adopt" Accounting (§2.2 P4, §5):**
   - Requiring `synthesize` to account for *every* "idea to adopt" surfaced in cross-reviews—either integrating it into `master-plan.md` or recording an explicit rejection rationale in `decisions.md`—and passing `decisions.md` to coding agents so they don't re-litigate settled design choices is excellent.
2. **Machine-Checkable Sufficiency Rubric (§2.3):**
   - Turning "when is a plan good enough?" from open-ended prose into a concrete checklist (brief-to-task traceability, zero open questions, explicit verification method per task, file/context citations, single-session task sizing) checked via structured JSON `{approved, blocking_issues[]}` gives the factory a crisp quality bar.
3. **Human-Gate Rejection Feedback Loop (§4.4):**
   - Explicitly wiring human rejection text at Gate 2 (`gate_approve`) back into `synthesize` (rather than forcing manual edits or full restarts) is essential for smooth human-on-the-loop iteration.
4. **Model-Authorship Encoded Filenames (§4.2):**
   - Naming artifacts `02-plan-a.claude.md`, `03-review-of-a.by-gemini.md`, etc. makes provenance obvious in git and enables empirical evaluation of which models catch what over time.
5. **Phase 0 Backtesting on Tasks with Known Blind Spots (§6):**
   - Validating the prompts and rubric on 2–3 historical tasks (like the breakout-video task from the screenshots) to measure gap-capture rate vs. token cost *before* locking in engine code is a disciplined rollout gate.

---

## 3. Factual & Environment Grounding Corrections

1. **Screenshot Attribution Slip (§2.1):**
   - Plan 02 states that Opus caught *"the CORS/byte-range needs of the asset hub."* Checking `opus-review-example.png` (item #6), **Gemini** caught `.webm`/`.glb` CORS headers and byte-range requests for headless browser WebGL textures, while Opus caught `AGENTS.md §4` copy/trust guardrails and local `BiRefNet`/`rembg` still cutouts (`gemini-review-example.png` items #4–5).
   - *Why this matters:* Both models inspected *different parts* of the repo/assets (`astronautexample.mp4` pixels + `AGENTS.md` vs. `get_template_code` + `sound-effects` + headless browser constraints). That directly exposes a flaw in Principle P1 (see Issue #3 below).
2. **Local Machine Inventory Was Not Checked (§3.1, §3.2, §7):**
   - Section 7 asks whether Codex is available, how Gemini should be billed via Pi, and whether Antigravity or OpenCode are needed. Direct inspection of this machine shows:
     - **Already installed & configured:** `claude`, `codex`, `gemini` (Google Gemini CLI), `agy` (Antigravity CLI), `opencode`, `node` (v24.11.1), `python3`, `uv`, `git`, `gh`.
     - **Not installed:** `archon`, `pi`, `bun`.
   - Designing around `archon + pi` while dropping `opencode` and ignoring native `gemini` and `agy` throws away working, subscription-backed native harnesses already on the machine.

---

## 4. Gaps, Bugs, and Risks (Ordered by Severity)

### `[BLOCKER 1]` Shared-Worktree Race Condition Breaks Blindness & Risks Repo Mutation During Parallel Planning
- **Where:** §3.1, §3.2, §4.4 (`plan_a` and `plan_b` parallel nodes).
- **The Problem:**
  1. Archon isolates **one git worktree per workflow run**, not one worktree per parallel node within a run. Because `plan_a` (`claude`) and `plan_b` (`pi`) run concurrently inside the same worktree and write directly to `tasks/<slug>/`, whichever agent runs `ls tasks/<slug>/`, `git status`, or a file search mid-run can read the other planner's partial or completed `02-plan-*.md`—silently violating P2 (blind independent generation).
  2. Neither `plan_a` nor `plan_b` is locked into a read-only sandbox (`pi` explicitly has *"no plan mode, no permission system"*, §3.2). Two full coding agents running concurrently in one mutable working tree during planning can modify source files, lock git index files, or leave stray scratch files.
  3. Minor YAML bug in §4.4: `plan_a` and `plan_b` both point to `file:prompts/plan.md` (and `review_of_a` / `review_of_b` both point to `file:prompts/cross-review.md`) without passing per-node inputs specifying *which* target file to read or write.
- **Suggested Fix:**
  - Never let parallel blind planners write directly into `tasks/<slug>/` during execution. Run blind planners in **enforced read-only mode** (`claude` with read-only `allowedTools`/`--permission-mode plan`, `gemini --approval-mode plan`, `codex exec --sandbox read-only`, `agy --mode plan`), capture their outputs to isolated temp buffers or node stdout, verify `git status --porcelain` is clean, and materialize `02-plan-*.md` into `tasks/<slug>/` atomically **only after all blind planners finish**.

### `[BLOCKER 2]` The `redteam` Loop in §4.4 Collapses Critic/Author Separation (and Has an Off-By-One Flaw)
- **Where:** §2.2 P3/P5, §4.4 (`redteam` node).
- **The Problem:**
  - In §4.4, `redteam` is a single `codex` loop node whose comment states: `# checks the rubric, revises the master plan if blocked`.
  - **Self-Review Violation:** If the red-team session *also* edits `04-master-plan.md`, then in Iteration 2 Codex is reviewing **Codex's own edits**—breaking Principle P3 (*"Never let a model review its own plan"*), risking loss of Claude Opus's synthesis context, and tempting the model to output `approved: true` in the same turn right after applying its own unverified fix.
  - **Off-by-One Termination:** If separated into `critique -> revise`, capping at `max_iterations: 3` must ensure the loop exits *immediately* when `critique.approved == true` without running an unnecessary `revise`, and if `max_iterations` exhausts after a critique, passes the unresolved `blocking_issues` cleanly to Gate 2.
- **Suggested Fix:**
  - Split `redteam` into a two-step `loop_group`:
    1. `redteam_check` (fresh **read-only** critic from a different company than the synthesizer; outputs `{approved, blocking_issues[]}` only, never edits files).
    2. `revise_master_plan` (runs **only if `approved == false`** using the synthesizer model to update `04-master-plan.md` and `05-decisions.md`), followed by the next fresh `redteam_check`.

### `[MAJOR 3]` Single-Model Pre-Discovery (`01-context.md`) Re-Introduces Upstream Framing Bias
- **Where:** §2.2 P1, §4.3 (`discover` run solely by Claude before planning).
- **The Problem:**
  - What an agent chooses to inspect in a codebase depends on its initial hypothesis. In the screenshots, Opus inspected video pixels because it thought about alpha-matting artifacts; Gemini inspected WebGL templates, `sound-effects`, and HTTP serving headers because it thought about reusable 3D/overlay templates.
  - If a single Claude session writes `01-context.md` upfront and planners treat it as their shared factual base, every planner inherits Claude's attentional filter—re-introducing the exact single-model framing bottleneck we are trying to cure. (Plan 02 partially senses this in §5 Row 7, noting discovery might get facts wrong, but misses **omission bias**, which is far more common than outright factual error.)
- **Suggested Fix:**
  - Restrict `01-context.md` to fast, **framing-neutral orientation** (repo map, build/test commands, `AGENTS.md` rules, relevant directory pointers).
  - Explicitly instruct each blind planner to perform **its own live, read-only exploration of code and media assets** beyond `01-context.md`, and cite direct file paths for any new findings.

### `[MAJOR 4]` `clarify` Runs *Before* Repo Discovery (Causing Avoidable Human Interruptions) + Missing Gate Bypass in YAML
- **Where:** §2.5, §4.4 (`clarify -> gate_clarify -> discover`), §4.5.
- **The Problem:**
  1. Running `clarify` *before* reading the codebase causes models to ask the human technical questions (*"What test runner or storage format does this project use?"*) that reading the repo answers automatically. Humans should only ever be asked **product, scope, or UX trade-off questions** that the codebase cannot answer.
  2. §4.5 states G1 is skipped automatically if `clarify` has no questions, **but §4.4 defines `gate_clarify` as an unconditional `wait` node**—which in Archon pauses every single run even when `questions` is `[]`.
- **Suggested Fix:**
  - Flip the stage order to: **`discover` (fast repo orientation) ──► `clarify` (filter out anything answerable from code) ──► conditional `gate_clarify` (only pause if `questions.length > 0`)**.

### `[MAJOR 5]` Phase 2 ("Implementation Loop") Under-Specifies the Hardest Parts of a Software Factory
- **Where:** §2.5, §4.4 (`split`), §6 (Phase 2 — 8 lines total).
- **The Problem:** The brief asks for an *AI-driven software factory with HITL stages*, not just a plan generator. Leaving Phase 2 as *"feed `tasks/*.md` into a build workflow... borrow from `archon-software-factory`"* leaves four critical production failure modes unsolved:
  1. **Dynamic `1 -> K` Task Scheduling:** `split` emits an arbitrary number `K` of `tasks/NN-*.md` files at runtime with inter-task dependencies. Static YAML graphs cannot schedule topological parallel waves over runtime-generated tasks without a machine-readable `task-graph.json` (`depends_on`, `owned_files`, `verify_cmd`) and a dynamic wave runner.
  2. **Parallel Worktree Interface Drift & Merge Conflicts:** Running sibling tasks in parallel without first locking shared types/interfaces ("Wave 0 contract task") and enforcing disjoint file ownership guarantees merge conflicts and mismatched imports.
  3. **Missing Deterministic Verification Gates & Over-Restricted Reviewer Context:** Phase 2 says the code critic *"sees only the spec, the tests and the diff."* First, deterministic `typecheck && lint && test` commands must gate every build iteration *before* spending tokens on an AI reviewer (and run full-suite regression checks *after* merging each task). Second, blinding the AI code critic to the rest of the repo prevents it from catching broken callers, duplicated helpers, or subtle cross-file regressions—give the critic **read-only worktree access** alongside the diff and spec!
  4. **No Mid-Build Plan-Invalidation Circuit Breaker:** If Task 03 proves an assumption in `04-master-plan.md` is false (e.g., an external library limitation), 3 blind code-fix retries will produce brittle hacks instead of escalating back to human/plan revision.
- **Suggested Fix:**
  - Have `split` produce both `tasks/NN-*.md` and a schema-validated `task-graph.json` (with Wave 0 shared contracts + `owned_paths` overlap detection), enforce deterministic bash verification before cross-company repo-aware review, and define a `PLAN_INVALIDATED` escalation exit out of the build loop.

### `[MAJOR 6]` Routing Gemini Through `pi` Degrades Native Capabilities and Ignores Installed Native CLIs
- **Where:** §1, §3.1, §3.2, §4.3.
- **The Problem:**
  - Plan 02 introduces `pi` solely because Archon lacks a Gemini provider (and dropped OpenCode in v0.20).
  - Compared to the **already-installed native `gemini` and `agy` CLIs**, routing Gemini through `pi`:
    1. Loses native read-only safety (`gemini --approval-mode plan`, `agy --mode plan`).
    2. Loses native enforced JSON schema output (`agy --json-schema <file> --output-format json`), which Plan 02 had to work around in §5 Row 2 because Pi's structured output is only best-effort.
    3. Loses native multimodal asset inspection (`read_file` on `.mp4` video frames, audio, images, PDFs—the exact capability that made the breakout-video planning work!) and configured MCP servers unless manually rebuilt in Pi extensions.
    4. Forces separate API-key token billing or extra auth plumbing instead of using the existing CLI setups.
- **Suggested Fix:**
  - Invoke native CLIs directly (`claude`, `gemini`, `codex`, `agy`, `opencode`) via a thin normalized CLI adapter contract (`stdin` prompt delivery, env-var sanitization for nested sessions like unsetting `CLAUDECODE`, process-group timeouts, and schema/output capture).

### `[MODERATE 7]` Archon Operational Friction vs. Plan 02's Own Fallback Insight
- **Where:** §3.1, §3.3, §5 Row 1.
- **The Problem:**
  - Look at §3.1 and §5 Row 1 together: Archon requires Bun + SQLite/daemon, had breaking churn across `v0.18–v0.20` in three weeks (including `v0.20.0` shipping without binaries, deprecating its `sdlc` pack, and dropping OpenCode), stores artifacts outside the repo under `~/.archon/workspaces/.../artifacts/runs/<id>/`, and still has **no built-in plan-forge workflow**. Meanwhile, §5 Row 1 admits: *"Fallback: a ~200-line script calling `claude -p`, `codex exec` and `pi -p` with the same prompts and folders."*
  - §3.3 rejects "Skills + `smartflows.json`" only by assuming an **LLM** acts as the orchestrator (which indeed drifts and bloats context). It overlooks having a **small deterministic Node/TypeScript CLI (`sf`, ~500–800 LOC on already-installed Node v24)** execute the state machine and persist `status.json` right inside `tasks/<slug>/`, while exposing a thin **Agent Skill (`SKILL.md`)** so developers can trigger runs and answer HITL gates directly inside Claude Code, Antigravity, Codex, Gemini, or OpenCode!
- **Suggested Fix:**
  - Keep prompts, rubrics, schemas, and `tasks/<slug>/` 100% engine-agnostic (as Plan 02 wisely proposes in §4.1), and strongly consider making the **thin deterministic Node/TS CLI + `smartflows.json` + universal `SKILL.md`** the primary runner rather than just the fallback—avoiding Bun/Archon churn and supporting all 5 installed CLIs natively on Day 1. (If Slack/webhook/web-console triggers are needed in Phase 3, either Archon or GitHub Actions can wrap the exact same `sf` CLI commands!)

### `[MODERATE 8]` Pairwise Cross-Review Doesn't Scale to 3 Planners (`plan-C`)
- **Where:** §4.2, §4.4 (`review_of_a`, `review_of_b`).
- **The Problem:**
  - Pairwise review (`Gemini reviews A`, `Claude reviews B`) works for `N = 2`, but when `plan-C (Codex)` is enabled for high-stakes tasks, pairwise 1-to-1 assignments mean no single reviewer compares all three plans side-by-side to spot 3-way trade-offs, while full pairwise `N × (N - 1)` explodes to 6 review runs.
- **Suggested Fix:**
  - Switch from *"Review of Plan X by Model Y"* to **"Holistic Cross-Review by Model Y across all peer plans"** (`03-cross-review.by-gemini.md`, `03-cross-review.by-claude.md`, `03-cross-review.by-codex.md`). That stays linear `O(N)` (2 reviews for 2 planners, 3 reviews for 3 planners) while giving every reviewer full visibility across all competing designs.

### `[MODERATE 9]` Latency/Cost Tiers & Git PR Diff Hygiene
- **Where:** §2.5, §4.2, §7 Q3.
- **The Problem:**
  1. Even with 2 planners, `discover -> clarify -> 2 plans -> 2 reviews -> synthesize -> 1..3 red-team loops -> split` is **8–11 sequential/parallel agent startups** (typically 12–25 minutes). Medium-small tasks need a `quick` mode (`1 planner -> 1 cross-company red-team critic -> tasks`) so developers don't skip the workflow.
  2. Committing 8–12 intermediate draft/review/redteam markdown files directly into feature PRs creates thousands of lines of non-code PR noise.
- **Suggested Fix:**
  - Support explicit brief tiers (`quick` | `standard` | `airtight`).
  - Keep canonical durable docs (`00-task-brief.md`, `04-master-plan.md`, `05-decisions.md`, `tasks/NN-*.md`) at the top of `tasks/<slug>/`, and place raw intermediate drafts/logs under `tasks/<slug>/working/` (gitignored by default or optionally committed via config).

---

## 5. Summary Verdict on Major Design Choices (For Master Plan Synthesis)

| Design Choice in Plan 02 | Verdict | Recommended Synthesis Action |
| :--- | :--- | :--- |
| Engine-agnostic `prompts/`, `rubrics/`, `schemas/` in repo | **KEEP** | Core asset of `smartflows`; decouples process intellectual property from runner code. |
| `05-decisions.md` + mandatory accounting of every "idea to adopt" | **KEEP** | Adopt directly; enforce via rubric check. |
| Structured sufficiency rubric (§2.3) + `{approved, blocking_issues[]}` | **KEEP** | Adopt directly for red-team verification. |
| Phase 0 backtest on historical tasks (e.g., breakout-video brief) | **KEEP** | Run Phase 0 immediately to benchmark prompt quality before Phase 2 automation. |
| Single-model `01-context.md` before `clarify` | **MODIFY** | Make `01-context.md` a fast, framing-neutral repo map *first*, then run conditional `clarify`, and still require independent repo/asset inspection by each blind planner. |
| Parallel planners writing directly into shared worktree | **DROP / FIX** | Buffer blind plans outside `tasks/<slug>/` in enforced read-only mode; materialize atomically after all planners complete. |
| Single-node `redteam` that both critiques and edits `master-plan.md` | **DROP / FIX** | Split into read-only `redteam_check` (other company) + conditional `revise` (synthesizer). |
| Pairwise `review-of-X` files | **MODIFY** | Use `O(N)` holistic cross-reviews (`03-cross-review.by-<model>.md`) comparing all blind plans together. |
| `Archon + Pi` as primary runner | **REPLACE (or wrap `sf`)** | Use a thin deterministic Node v24/TS CLI (`sf` + `smartflows.json`) + universal `SKILL.md` calling native installed CLIs (`claude`, `gemini`, `codex`, `agy`, `opencode`) directly; eliminates Bun/Archon churn and preserves native Gemini/AGY multimodal + plan-mode + JSON-schema capabilities. |
| Minimal 8-line Phase 2 build loop | **EXPAND** | Add `task-graph.json`, Wave 0 interface locking, `owned_paths` conflict serialization, deterministic `typecheck/lint/test` gates, repo-aware cross-company diff review, and `PLAN_INVALIDATED` escalation. |
