# Adoption & Resolution Ledger + Architectural Decisions (`02-master-plan.md`)

- **Target Master Plan:** `tasks/01-smart-dev-workflows/02-master-plan.md`
- **Date:** 2026-12-21
- **Coverage Rule:** Accounts for **100%** of human directives (`H1–H6`), must-adopt ideas, and `[BLOCKER]` / `[MAJOR]` / `[MODERATE]` / `[MINOR]` findings across `01-plan-suggestion-01-review-01.md` through `01-plan-suggestion-06-review-01.md`. Every `Adopted` item cites the exact heading in `02-master-plan.md` where it is placed.

---

## 1. Human Constraints & Directives (`H1–H6`)

| ID | Directive | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **H1** | Use existing subscriptions only (`claude`, `agy`, `codex`, `opencode`); never raw AI API keys. | **Adopted** | `### 2.1 Subscriptions Only, Never AI API Keys`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (spawns vendor binaries only; strips `*_API_KEY`; `doctor` enforces subscription auth). |
| **H2** | Reuse `@iserter/cli-agents` (`iSerter/cli-agents` v0.2.0 $\rightarrow$ v0.3). | **Adopted** | `## 1. Executive Summary & System Architecture`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)`. |
| **H3** | First-class Web UI (`smartflows serve`) to configure `smartflows.json`, edit briefs, launch/watch runs, and act at human gates. | **Adopted** | `### 6.3 Layer 3: smartflows serve, Localhost Security & Web UI`. |
| **H4** | Focus Phase 1 MVP on Local Mac; move Dev Server & GitHub Actions (`gh` `ETag` poller / `RelayRunner`) to Phase 2 and Implementation to Phase 3. | **Adopted** | `### 7.1 Phase 1: Local MVP (M0 Benchmark Gate -> M1–M3)`, `### 7.2 Phase 2: Always-On Dev Server & GitHub Automation (M4)`, `### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)`. |
| **H5** | Default 2 agents (configurable to 3–4+); configurable batch defaults with **zero hard caps** on reviews/revisions; humans can ask for new suggestions, reviews, or Master Plans **with or without revisions/extra-notes**. | **Adopted** | `### 2.2 Batch Defaults, Zero Iteration Ceilings`, `### 3.1 End-to-End Lifecycle & Open Planning Workbench`, `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md`. |
| **H6** | Structured presets + ability to configure multiple AI review & revision passes (`masterReviewPasses[]` now, `codeReviewPasses[]` in Phase 3), plus robust Markdown + JSON storage. | **Adopted** | `### 2.3 Prose in Native Markdown, Structured Records in Canonical JSON`, `### 4.1 Preset Templates, Slot Override Rules & ReviewPassConfig`, `### 5.2 Canonical JSON Schemas & Phase-3 Extension Seams`. |

---

## 2. Review 01 Ledger (`01-plan-suggestion-01-review-01.md` — Claude on Plan 01)

| ID | Item / Finding | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **R1-A1 / G13** | Blind isolation enforced by mechanics (private `0700` temp dirs, atomic staging after all finish), not prompt instructions alone. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench`, `### 3.2 Deterministic Context & External Scrubbed Snapshots`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L6). |
| **R1-A2** | Workflow depth presets so small tasks skip 3–4 model overhead. | **Adopted** | `### 4.1 Preset Templates, Slot Override Rules & ReviewPassConfig` (`plan-standard`, `plan-deep`, and Phase 3 `full-factory`, `quick-build`). |
| **R1-A3 / A4** | Cross-review fact-check of cited paths/symbols/flags + incompatible design-forks comparison. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (`factChecks[]` and `designForks[]` in review JSON schema). |
| **R1-A5 / G2** | 1-page `02-decision-summary.md` traced back to source IDs + mandatory **Adoption Ledger** (`02-ledger.json` / `.md`). | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification`, `### 5.1 Repository, Data & External Workspace Layout`. |
| **R1-A6** | Fixed required `##` section headings for every plan (including *Explicit Non-Goals* and *Existing Repo Primitives to Reuse*). | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (checked deterministically in TypeScript). |
| **R1-A7 / G5–G7** | Wave-0 contract locking, post-build diff-vs-`ownedPaths` + hot-file checks, per-worktree setup (`worktreeSetupCmd`), and `PLAN_INVALIDATED` escalation. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (step 5), `### 5.2 Canonical JSON Schemas & Phase-3 Extension Seams`, `### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)`. |
| **R1-A8 / E5** | Subprocess safety: `stdin`/file prompt delivery, strict **environment allowlist** (stripping `CLAUDE_CODE_*` sockets/tokens), `-pgid` process-group kills, hash-based resume. | **Adopted** | `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L2, L6). |
| **R1-A9** | `FakeProvider` for fast, zero-token integration tests. | **Adopted** | `## 1. Executive Summary & System Architecture`, `### 7.1 Phase 1: Local MVP (M0 Benchmark Gate -> M1–M3)` (M2/M3 tests). |
| **R1-A10 / A11** | Conditional Clarify Gate (multiple-choice with defaults, never asking what code answers) + exit code `42` when paused. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench`, `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md`. |
| **R1-E1 / E4 / G14** | Use `opencode run` headless, explicit `model` per agent, and native `--json-schema` / `--output-schema` + Zod validation. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L1, L5, L7). |
| **R1-E2 / E3** | Accurate Pi and Archon descriptions. | **Superseded by H1** | Under **H1** (subscriptions only, vendor ToS compliance), Pi is dropped completely and Archon is a design reference (`### 2.1 Subscriptions Only, Never AI API Keys`). |
| **R1-E6** | Deterministic Stage 1 `ffmpeg`/`ffprobe` frame extraction so read-only planners can inspect video frames. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench`, `### 3.2 Deterministic Context & External Scrubbed Snapshots`. |
| **R1-E7 / G11** | Realistic effort scoping: defer worktree build execution to Phase 3 and run M0 historical backtest with Go/No-Go gate first. | **Adopted** | `### 7.1 Phase 1: Local MVP (M0 Benchmark Gate -> M1–M3)`, `### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)`. |
| **R1-G1** | Run cross-family sufficiency rubric check on the Master Plan in **every** preset, not only top tier. | **Adopted** | `### 4.2 Reference smartflows.json Specification` (`masterReviewPasses` includes `builtin:plan-sufficiency` by default). |
| **R1-G3** | Set `family` per `(provider, model)` pair and check against `reportedModel`. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (step 3), `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L7). |
| **R1-G4** | Explicit human feedback/revision commands and handling of direct `.md` edits at approval gates. | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (item 5), `### 3.4 Optimistic Concurrency for IDE Edits & Stale-Brief Tracking`. |
| **R1-G8** | Builder OS/VM sandboxes, restricted network/secrets, and untrusted GitHub issue handling. | **Adopted** | `### 2.4 Read-Only Planning & Reviews, Sandboxed Worktree Builds`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L1, L2), `### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)`. |
| **R1-G9** | Per-provider concurrency limits, `quota-exceeded` backoff, and batch time/run budgets from MVP. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L8), `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md`. |
| **R1-G10** | `--detach` + `smartflows wait --until-pause` in `SKILL.md` so host agents never hit foreground Bash timeouts. | **Adopted** | `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md` (item 3). |
| **R1-G12 / G15** | Clean git split (`tasks/<slug>/` vs. gitignored `.smartflows/`) + framing-neutral repo inventory (`00-context.json`). | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots`, `### 5.1 Repository, Data & External Workspace Layout`, `### 5.3 Git Tracking & Auto-Commit Policy`. |

---

## 3. Review 02 Ledger (`01-plan-suggestion-02-review-01.md` — Gemini on Plan 02)

| ID | Finding | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **R2-A1 / A2** | First-class `02-decisions.json` rejected-alternatives log + machine-checkable sufficiency rubric returning `{approved, blockingIssues[]}`. | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification`, `### 5.1 Repository, Data & External Workspace Layout`. |
| **R2-B1** (`[BLOCKER]`) | Shared-worktree race breaks blind isolation & risks repo mutation during parallel planning. | **Adopted** | `### 2.4 Read-Only Planning & Reviews, Sandboxed Worktree Builds`, `### 3.2 Deterministic Context & External Scrubbed Snapshots`. |
| **R2-B2** (`[BLOCKER]`) | Single-node `redteam` loop collapses critic/author separation (critic reviewing its own edits). | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (item 4: critic is always `read-only` cross-family; `synthesis.agent` is always the reviser). |
| **R2-M3** (`[MAJOR]`) | Single-model pre-discovery (`context.md`) introduces upstream framing bias. | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (item 1: `00-context.json` is 100% deterministic code). |
| **R2-M4** (`[MAJOR]`) | `clarify` ran before repo discovery and paused unconditionally. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (item 1: deterministic inventory runs first; Clarify Gate pauses only when `questions.length > 0`). |
| **R2-M5** (`[MAJOR]`) | Phase 3 build loop needs `03-task-graph.json`, deterministic test checks *before* repo-aware cross-family AI review, and `PLAN_INVALIDATED`. | **Adopted** | `### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)`. |
| **R2-M6 / M7** (`[MAJOR]`) | Drop `Archon + Pi` in favor of deterministic Node/TS engine driving native subscription CLIs + universal `SKILL.md`. | **Adopted** | `## 1. Executive Summary & System Architecture`, `### 2.1 Subscriptions Only, Never AI API Keys`. |
| **R2-M8** (`[MODERATE]`) | Cross-review scaling across 3–4+ planners while comparing competing designs side-by-side. | **Adopted** | `### 3.1 End-to-End Lifecycle & Open Planning Workbench` (item 3: configurable `reviewsPerSuggestion` where each reviewer also receives sibling suggestions to populate `designForks[]`). |
| **R2-M9** (`[MODERATE]`) | Optional lean PR diff hygiene (`git.ignoreIntermediateArtifacts`). | **Adopted** | `### 5.3 Git Tracking & Auto-Commit Policy`. |

---

## 4. Review 03 Ledger (`01-plan-suggestion-03-review-01.md` — Gemini on Plan 03)

| ID | Finding | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **R3-F1 / F2** | `AntigravityProvider` drops `error`/`timedOut`/quota errors, `'provider-not-authenticated'` is never emitted, and streaming mode lacks uniform `CliRunResult.text`. | **Adopted** | `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L4). |
| **R3-F3 / F4** | Use zero-token `claude auth status --json`; strip `*_API_KEY` env vars and block stored pay-per-token API keys in OpenCode (`opencode auth list`). | **Adopted** | `### 2.1 Subscriptions Only, Never AI API Keys`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L2, L3). |
| **R3-F5 / F6** | Pass `agy --no-server --disable-slash-commands --effort`, `opencode run --standalone --archived` + explicit non-interactive deny-list (fixing `.env: ask` hangs and `~/.opencode/plan/*` writes), `codex --ephemeral`, and require explicit `model`. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L1, L7). |
| **R3-B1 / B2** (`[BLOCKER]`) | Split `redteam` into verify + synthesizer revise; keep all planning steps `read-only` where only the engine writes files. | **Adopted** | `### 2.4 Read-Only Planning & Reviews, Sandboxed Worktree Builds`, `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (items 3–4). |
| **R3-B3** (`[BLOCKER]`) | Avoid `smartflows serve` vs. CLI/GitHub Actions split-brain (`exit 42` CI failures, `_work` loss, `$CODEX_HOME/auth.json` corruption). | **Adopted** | `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L8), `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md`, `### 7.2 Phase 2: Always-On Dev Server & GitHub Automation (M4)` (`gh` `ETag` poller + `RelayRunner` `smartflows trigger`). |
| **R3-M4 / M5** (`[MAJOR]`) | Localhost `127.0.0.1:4317` CSRF/DNS-rebinding defense (`HttpOnly; SameSite=Strict` cookie + `Host`/`Origin` checks) + disable `WebFetch`/`webfetch`/shell exfiltration + `allowedActors`. | **Adopted** | `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L1), `### 6.3 Layer 3: smartflows serve, Localhost Security & Web UI`, `### 7.2 Phase 2: Always-On Dev Server & GitHub Automation (M4)`. |
| **R3-M6 / M7 / M10** (`[MAJOR]`) | Align config schema, add cross-family `fallbacks`, enforce Zod validation + 1 repair retry, and drop custom YAML expression DSL. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L5), `## 9. Explicit Non-Goals (MVP)`. |
| **R3-M8 / M9 / M11 / m12** | Land minimal `cli-agents` safety core *before* M0; add `~/.smartflows/projects.json`; reconcile orphaned runs on server boot; keep `ffmpeg` PNG frames in `.smartflows/assets/`. | **Adopted** | `### 5.1 Repository, Data & External Workspace Layout`, `### 6.3 Layer 3: smartflows serve, Localhost Security & Web UI`, `### 7.1 Phase 1: Local MVP (M0 Benchmark Gate -> M1–M3)`. |

---

## 5. Reviews 04 & 05 Ledger (`01-plan-suggestion-04-review-01.md` & `05-review-01.md` — Claude)

| ID | Finding | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **R4-M1** (`[MAJOR]`) | Scrub `<tasksDir>` from snapshots so `--blind` re-plans don't see committed Round 1 files; state cooperative blindness + post-run read audit (`blindnessViolated`). | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (items 3–4). |
| **R4-M2** (`[MAJOR]`) | Do not store whole long-form plans as escaped Markdown inside JSON strings; keep plans native `.md` (heading check in TS) and extract structured JSON separately. | **Adopted** | `### 2.3 Prose in Native Markdown, Structured Records in Canonical JSON`, `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (item 3: Step A native `.md` + Step B JSON ledger/decisions). |
| **R4-M3** (`[MAJOR]`) | Define active findings (including Master review `blockingIssues[]`, carry-forward, `reopensFindingId`, `inactive` suggestions) and verify `adopted` `targetHeading` exists in `.md`. | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (items 1–2). |
| **R4-M4** (`[MAJOR]`) | Add per-task lock alongside per-provider lock. | **Adopted** | `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md` (refined per **R6-M4**). |
| **R4-m5 / R5-A1..A6** | Shared `Finding` anchor union (plan section vs. code location), target-agnostic `LedgerVerifier`, named `--rubric`, full CLI command set (`plan`, `suggest`, `review`, `master`, `approve`, `split`, `run`), reviews always `read-only`. | **Adopted** | `### 2.4 Read-Only Planning & Reviews, Sandboxed Worktree Builds`, `### 5.2 Canonical JSON Schemas & Phase-3 Extension Seams`, `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md`. |
| **R4-m6 / m7 / m8** | `--include-working-tree` for dirty local code, pre-batch run/quota preview, and `APPROVED` (human) vs. `APPROVED_AUTO` provenance record. | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (item 2), `### 5.2 Canonical JSON Schemas & Phase-3 Extension Seams` (item 4), `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md` (item 2). |
| **R5-B1** (`[BLOCKER]`) | Ordered `subStages[]` cursor conflicts with unbounded human Workbench actions $\rightarrow$ replace cursor with pure artifact-hash preconditions (`evaluateTaskState`). | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification`. |
| **R5-M2 / M3** (`[MAJOR]`) | Drop `"extends"` inheritance DSL, heterogeneous stage reordering, premature `04-implementation/` folders, and M3 card-graph builder UI. | **Adopted** | `### 4.1 Preset Templates, Slot Override Rules & ReviewPassConfig`, `### 6.3 Layer 3: smartflows serve, Localhost Security & Web UI`, `## 9. Explicit Non-Goals (MVP)`. *(Note: Claude's suggestion to keep review passes only in compiled TS functions was **Superseded by H6**, solved cleanly via fixed slots + uniform `masterReviewPasses[]` JSON arrays).* |

---

## 6. Review 06 Ledger (`01-plan-suggestion-06-review-01.md` — Claude on Plan 06)

| ID | Finding | Resolution | Target Heading in `02-master-plan.md` / Rationale |
|---|---|---|---|
| **R6-M1** (`[MAJOR]`) | Hash-bound `masterReviewPasses[]` can ping-pong indefinitely, and a 1-word human typo forces N full review passes. | **Adopted** | `### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification` (items 4–5: forward-only pass order $1 \dots K$, provenance validity + diff-since-Pass-1 spot-check, `maxAutoRevisionsPerInvocation` cap, and diff-based human edit approval). |
| **R6-M2** (`[MAJOR]`) | Long `master` runs can overwrite concurrent human IDE edits to `02-master-plan.md`; editing `00-task-brief.md` fails to flag older plans stale. | **Adopted** | `### 3.4 Optimistic Concurrency for IDE Edits & Stale-Brief Tracking` (optimistic CAS writes `.candidate-vN.md` + `CONFLICT` state instead of overwriting; `briefSha256` flags `staleBrief`). |
| **R6-M3** (`[MAJOR]`) | Snapshots/worktrees inside `tasks/<slug>/.smartflows/` break Jest/`tsc`/IDE watchers and sit `../../../` from hidden sibling plans. | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (item 2) and `### 5.1 Repository, Data & External Workspace Layout` (moved outside repo to `~/.smartflows/work/<repoId>/<runId>/` with `git worktree prune`). |
| **R6-M4** (`[MAJOR]`) | Single `task.lock` either blocks parallel Workbench actions for 20 min or fails to prevent `master` running during in-flight reviews. | **Adopted** | `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md` (item 1: millisecond `task.lock` + `runtime.json -> inFlight[]` conflict matrix + `(pid, processStartTime)` stale-run recovery). |
| **R6-m5** (`[MODERATE]`) | Use `claude --tools Read,Glob,Grep` (not just `--allowedTools`) to remove write/web tools, and test Step A `result.text` Markdown across all 4 providers (especially `agy --mode plan`) in M0. | **Adopted** | `### 6.1 Layer 1: @iserter/cli-agents v0.3 Hardening (L1–L8)` (L1), `### 7.1 Phase 1: Local MVP (M0 Benchmark Gate -> M1–M3)` (M0 step 2). |
| **R6-m6** (`[MODERATE]`) | Clarify auto-commit vs. artifact tracking; never auto-commit on local developer branches by default. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 5.3 Git Tracking & Auto-Commit Policy` (splits `git.autoCommit: false` locally from `git.ignoreIntermediateArtifacts: false`). |
| **R6-m7** (`[MINOR]`) | Copying full `00-notes.md` into `--blind` runs leaks notes referencing earlier suggestions. | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (item 3: renders scoped `notes-for-run.md` containing only `inputNoteIds`). |
| **R6-m8** (`[MINOR]`) | State explicitly that `data/00-context.json` is built 100% by deterministic code and list its exact fields. | **Adopted** | `### 3.2 Deterministic Context & External Scrubbed Snapshots` (item 1). |
| **R6-m9** (`[MINOR]`) | Raise `confirmBatchAboveRuns` so a normal single `master` call doesn't prompt for confirmation. | **Adopted** | `### 4.2 Reference smartflows.json Specification`, `### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & SKILL.md` (`confirmBatchAboveRuns: 10`). |

---

## 7. Key Architectural Decisions & Rejected Alternatives

| # | Decision Topic | Chosen Design | Rejected Alternatives | Why Rejected |
|---|---|---|---|---|
| **D1** | Model execution & auth layer | Spawn unmodified vendor CLIs (`claude`, `agy`, `codex`, `opencode`) via `@iserter/cli-agents` v0.3 (`H1`, `H2`). | **Pi SDK/CLI**, **direct model HTTP APIs**, or **Zed's Agent-SDK ACP adapter**. | Violates Constraint `H1` (subscriptions only, no API keys) and Anthropic / Google Antigravity ToS forbidding third-party OAuth token use. |
| **D2** | Workflow engine | Custom TypeScript artifact-and-hash engine (`evaluateTaskState`) with fixed slots + `masterReviewPasses[]` (`H5`, `H6`, `R5-B1`). | **(a) Archon** as runtime dependency;<br>**(b) Prompt-only `SKILL.md`**;<br>**(c) Arbitrary stage-graph DSL + cursor** (Plan 05). | (a) Archon has no `agy` or `opencode` provider and edits workflows only in YAML; (b) LLM orchestrators drift and lose state; (c) linear stage cursors break under unbounded human Workbench actions (`R5-B1`). |
| **D3** | Artifact storage format | **Hybrid:** Native `.md` for long-form prose (`00-task-brief.md`, suggestions, `02-master-plan.md`) + canonical `data/*.json` ($\rightarrow$ rendered `.md`) for reviews, ledgers, decisions, notes, and `03-task-graph.json` (`R4-M2`). | **(a) Pure Markdown everywhere**;<br>**(b) Whole plans escaped inside JSON strings** (Plan 04). | (a) Pure Markdown forces brittle prose scraping for gates, UI forms, and ledger accounting; (b) 15KB JSON-escaped Markdown degrades prose, breaks `opencode`, and blocks clean round-tripping of human `.md` edits (`R4-M2`). |
| **D4** | Multi-pass review configurability | Fixed phase slots + uniform `ReviewPassConfig[]` arrays (`masterReviewPasses[]` now, `codeReviewPasses[]` in Phase 3) + complete preset templates (`H6`, `R5-M2`). | **(a) Hardcoded single review pass**;<br>**(b) Presets only in compiled TS code**;<br>**(c) `"extends"` stage-array inheritance + visual card builder**. | (a, b) Prevent per-project review pass customization in `smartflows.json` / Settings UI (`H6`); (c) introduces ambiguous target/reviser/merge semantics and MVP UI bloat (`R5-M2`, `R5-M3`). |
| **D5** | Workspace & blind snapshot location | External `~/.smartflows/work/<repoId>/<runId>/` (`0700`) with `<tasksDir>` scrubbed + scoped `notes-for-run.md` + read audit (`R4-M1`, `R6-M3`, `R6-m7`). | **(a) Shared working tree** (Plan 02);<br>**(b) `tasks/<slug>/.smartflows/snapshots/` inside checkout** (Plan 06). | (a) Leaks in-flight plans via `ls`; (b) breaks Jest/`tsc`/IDE watchers with nested repo copies and leaves hidden plans at `../../../` (`R6-M3`). |
| **D6** | Phase 2 GitHub integration | Outbound **`gh` REST `ETag` poller** built into `smartflows serve` (default) + optional **RelayRunner** (`Mac -> dev server`, cloud fallback disabled, calling `smartflows trigger`) (`H4`, `R3-B3`). | Running `smartflows run --until-gate` directly inside GitHub Actions `actions/checkout@v4` (`exit 42`). | `exit 42` marks GitHub Actions jobs failed, strands uncommitted files inside ephemeral `_work` checkouts, and races `$CODEX_HOME/auth.json` (`R3-B3`). |
