# Plan Suggestion 04: JSON-Canonical Contracts, Unbounded Human-Steerable Iterations, Local-First MVP

- **Author:** Gemini (Antigravity CLI)
- **Date:** 2026-12-21
- **Builds on:** `01-plan-suggestion-01..03.md` and `01-plan-suggestion-01..03-review-01.md`
- **Why Suggestion 04:** Incorporates the review fixes from `01-plan-suggestion-03-review-01.md` and reshapes the workflow around three decisive product and engineering refinements:
  1. **JSON-canonical data contracts + engine-rendered Markdown (`data/*.json` $\rightarrow$ `*.md`):** Agents return Zod-validated JSON envelopes; only the engine writes files. Code verifies IDs, schemas, and adoption ledgers deterministically while humans still read, diff, and edit clean Markdown in `tasks/<slug>/`.
  2. **Unbounded, human-steerable planning & review iterations (configurable defaults, zero hard caps):** Default **2 agents**, configurable up to **3 or 4+ agents** across `claude`, `agy`, `codex`, and `opencode`. Sending a brief to planning generates the configured plan suggestions and cross-reviews, then opens an iterative **Planning Workbench** where humans can request additional plan suggestions, additional reviews, or a draft/approved Master Plan **as many times as needed, with or without revisions/extra-notes**.
  3. **Local-First MVP (Phase 1), Dev Server & GitHub Automation in Phase 2, Sandboxed Execution in Phase 3.**

---

## 1. Executive Summary

SmartFlows is a three-layer TypeScript system that runs strictly on **existing vendor CLI subscriptions** (never raw AI API keys):

| Layer | Responsibility | Phase |
|---|---|---|
| **1. `@iserter/cli-agents` (v0.2 $\rightarrow$ v0.3)** | Spawns unmodified vendor binaries (`claude`, `agy`, `codex`, `opencode`, plus `fake` for tests). Enforces `mode: 'read-only'`, strict env allowlisting (stripping `*_API_KEY` and `CLAUDE_CODE_*`), real subscription auth checks, uniform `result.text` + structured JSON extraction, and cross-process provider lockfiles. | **Phase 1 (Local MVP)** |
| **2. `smartflows` Engine + CLI + `SKILL.md`** | Deterministic TypeScript workflow & artifact engine (not an LLM orchestrator). Runs repo/media inventory, blind parallel plan suggestions (2–4+ agents), configurable cross-reviews, and human-steered iterations (more suggestions, more reviews, or Master Plan synthesis + red-team + task DAG split). Canonical JSON in `tasks/<slug>/data/*.json`; clean rendered Markdown in `tasks/<slug>/*.md`. | **Phase 1 (Local MVP)** |
| **3. `smartflows serve` + Web UI** | Local single-process HTTP + SSE server and React SPA (`127.0.0.1:4317`, cookie-authenticated with `Host`/`Origin` protection). Configure `smartflows.json` (2–4+ agents, review defaults), write briefs, watch live agent streams, compare plans/reviews side-by-side, and trigger new suggestions, reviews, or Master Plans with optional extra notes. | **Phase 1 (Local MVP)**; extended to Dev Server + GitHub (`gh` `ETag` poller / **RelayRunner**) in **Phase 2** |

---

## 2. Core Principles & Subscription Guardrails

1. **Subscriptions Only, Never AI API Keys:**
   - SmartFlows never calls model HTTP APIs or touches third-party OAuth tokens (Pi remains dropped for ToS reasons; Archon remains a design reference only).
   - `cli-agents` strips `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `GOOGLE_API_KEY` from child environments so ambient shell variables never silently switch a CLI to pay-per-token billing.
   - `smartflows doctor` verifies that each configured agent uses an active subscription login (`claude auth status --json` checking `authMethod === "claude.ai"`, `agy login --status`, `codex login status`, and `opencode auth list` checked against allowed subscription integrations rather than stored pay-per-token API keys).
2. **Configurable Defaults, Never Artificial Iteration Ceilings:**
   - `smartflows.json` defines **batch defaults**—how many agents draft initial suggestions (default `2`, configurable to `3`, `4`, or more) and how many cross-reviews or master-plan verification passes run automatically in one batch.
   - **SmartFlows imposes no upper bound on total plan suggestions (`01..N`), cross-reviews (`review-01..M`), human extra-note rounds, or Master Plan revisions (`v1..R`).** A task stays open for iteration until the human explicitly approves a Master Plan.
3. **JSON for Machine Invariants, Markdown for Human Reading & Git Diffs:**
   - Every LLM step returns structured JSON validated against a Zod/JSON Schema (with 1 automatic schema-repair retry on validation failure).
   - All planning, reviewing, synthesis, red-team, and task-splitting runs execute in **`mode: read-only`** (no repo writes, no arbitrary shell, no outbound web-fetch exfiltration). **Only the `smartflows` engine writes files to `tasks/<slug>/`.**

---

## 3. Iterative Workflow Model: From Brief to Approved Master Plan

Unlike a rigid one-pass pipeline that forces synthesis immediately after Round 1, SmartFlows models the actual iterative loop used in `tasks/01-smart-dev-workflows/` as a **resumable state machine with an open Planning Workbench**:

```
                     ┌────────────────────────────────────────────────────────┐
                     │ 0. Task Brief (00-task-brief.md)                       │
                     └───────────────────────────┬────────────────────────────┘
                                                 ▼
                     ┌────────────────────────────────────────────────────────┐
                     │ 1. Repo & Media Inventory + Optional Clarify           │
                     │    • Deterministic repo map + ffmpeg video frames      │
                     │    • Optional ambiguity check (pauses ONLY if needed)  │
                     └───────────────────────────┬────────────────────────────┘
                                                 ▼
                     ┌────────────────────────────────────────────────────────┐
                     │ 2. Blind Plan Suggestions (Default: 2; supports 3, 4+) │
                     │    • Configured agents run concurrently in read-only   │
                     │    • Atomically materialized after ALL finish          │
                     │    • 01-plan-suggestion-01..0K (.json + rendered .md)  │
                     └───────────────────────────┬────────────────────────────┘
                                                 ▼
                     ┌────────────────────────────────────────────────────────┐
                     │ 3. Configured Cross-Reviews of Each Plan               │
                     │    • Peer agents review each suggestion per config     │
                     │    • Every idea & flaw gets a stable ID (e.g. S01-R01) │
                     │    • 01-plan-suggestion-XX-review-YY (.json + .md)     │
                     └───────────────────────────┬────────────────────────────┘
                                                 ▼
        ╔════════════════════════════════════════════════════════════════════════╗
        ║            4. HUMAN PLANNING WORKBENCH (Repeatable Forever)            ║
        ║  Inspect plans, cross-reviews, open findings & design forks in UI/CLI  ║
        ╚══════╤═════════════════════╤══════════════════════╤════════════════════╝
               │                     │                      │
   [A] Ask for New Plan    [B] Ask for More       [C] Ask for Master Plan
       Suggestion(s)           Review(s)              (Draft or Approved)
   • Pick 1..N agent(s)    • Pick target plan     • With or without extra notes
   • With or without         (suggestion or       • Synthesizer builds/revises
     revisions/extra-notes   master plan)           02-master-plan + 02-ledger
   • Mode: informed by     • Pick 1..N reviewer   • Code verifies 100% of active
     prior plans/reviews     agent(s)               finding IDs are accounted for
     OR fresh blind take   • With or without      • Runs configured cross-family
   • Optional auto-review    focus notes            rubric verify+revise rounds
               │                     │                      │
               └─────────────────────┴──────────┬───────────┘
                                                │
                              ┌─────────────────┴─────────────────┐
                              │  Human still wants changes?       │
                              │  ──► Loop back to Workbench [4]   │
                              │      (revise Master Plan, add     │
                              │       reviews, or try new plan    │
                              │       suggestion — no limit!)     │
                              └─────────────────┬─────────────────┘
                                                │ Human marks APPROVED
                                                ▼
                     ┌────────────────────────────────────────────────────────┐
                     │ 5. Task DAG Split (03-task-graph.json + tasks/NN-*.md) │
                     │    • Wave-0 shared contracts + ownedPaths validation   │
                     └────────────────────────────────────────────────────────┘
```

### 3.1 How 2, 3, or 4+ Agents Work in Planning & Cross-Review

`smartflows.json` defines an `agents` catalog (each binding a `provider`, explicit `model`, and `family`) and a `planning` policy:

- **Active Planning Agents (`planning.defaultAgents`):**
  - **2 agents (default):** e.g., `["claude-opus", "agy-gemini"]` $\rightarrow$ writes `01-plan-suggestion-01` and `02`; each reviews the other (`01-review-01`, `02-review-01`).
  - **3 agents:** e.g., `["claude-opus", "agy-gemini", "codex"]` $\rightarrow$ writes `01`, `02`, `03`.
  - **4 agents:** e.g., `["claude-opus", "agy-gemini", "codex", "opencode-go"]` $\rightarrow$ writes `01`, `02`, `03`, `04` (or any subset can be planners while others act strictly as reviewers/red-teamers).
  - *Per-run override:* When launching from the Web UI or CLI (`smartflows plan <slug> --agents claude-opus,agy-gemini,codex,opencode-go`), the human can pick 1, 2, 3, or 4+ agents on the spot.
- **Cross-Review Assignment (`planning.crossReview`):**
  - `reviewsPerSuggestion`: integer `1..N` or `"all-peers"` (default: `1` for 2 agents; configurable to `1`, `2`, `3`, or `"all-peers"` when 3–4 agents are active).
  - **Pairing rules enforced in code:**
    1. **Never self-review:** `reviewer.agentId !== suggestion.authorAgentId` (and verified against `result.model`).
    2. **Cross-family priority:** The engine assigns reviewers with `reviewer.family !== suggestion.authorFamily` first. If a 4-agent setup includes two agents from the same model family across different CLIs (e.g., `codex` and an OpenAI-backed `opencode` profile) and `reviewsPerSuggestion` is `"all-peers"`, same-family different-harness reviews are permitted only after distinct families are assigned, and tagged `sameFamilyWarning: true` in metadata.
    3. **Peer-aware per-plan reviews:** When Agent Y reviews `01-plan-suggestion-01`, it receives `01-plan-suggestion-01` as its primary target *plus* read-only access to the other completed suggestions in that batch so it can accurately populate both **per-plan errors/gaps** and **cross-plan `mustAdopt` ideas / `designForks`**.

### 3.2 Post-Review Human Actions ("With or Without Revisions / Extra Notes")

Whenever a batch finishes, the task sits in `READY_FOR_DIRECTION`. Every follow-up action accepts optional **revisions / extra notes** (stored with timestamps and scope in `data/00-notes.json` and rendered into `00-notes.md`), or runs with **zero extra notes**:

1. **Request a New Plan Suggestion (`smartflows suggest <slug>`):**
   - **With extra notes:** *"Write `01-plan-suggestion-04` using a JSON+Markdown dual layout and moving GitHub Actions to Phase 2."* The chosen agent(s) read the brief, prior suggestions/reviews, and the new note to produce `01-plan-suggestion-(N+1)`, optionally followed by automatic cross-reviews.
   - **Without extra notes:** *"Have `codex` write `01-plan-suggestion-03`."* Useful when you started with 2 agents and decide after seeing their disagreement that you want a 3rd or 4th agent's synthesis-ready alternative—either **informed** (seeing prior suggestions/reviews) or **blind** (`--blind`, seeing only the brief and `00-context.json`).
2. **Request Additional Review(s) (`smartflows review <slug>`):**
   - Target any existing suggestion (`--target suggestion-03`) or the current Master Plan (`--target master`) with 1 or more agents, with or without focus notes. Appends `...-review-(M+1)` with no limit.
3. **Request a Master Plan — Draft or Approved (`smartflows master <slug>`):**
   - **Synthesize / Revise:** Generates `02-master-plan` (v1, or revises v2, v3, ...) from all active suggestions, reviews, and any new human notes/tie-breakers (or none).
   - **Deterministic Ledger Gate (in TypeScript, before LLM red-team):** Every `mustAdopt` item and every `BLOCKER` / `MAJOR` finding across all active review JSON files must appear in `data/02-master-plan.json`'s `ledger[]` with `resolution: "adopted" | "rejected" | "superseded_by_human_note"` and a non-empty `targetSection` or `rationale`. Missing IDs trigger an automatic repair pass before continuing.
   - **Two-Step Cross-Family Rubric Loop (Fixes Plan 03 Review `[BLOCKER 1]`):**
     Runs `defaults.masterReviewRounds` passes (default `1`, configurable to `0..N`, plus unlimited on-demand rounds):
     1. `master_verify` (**read-only**, fresh session, family $\neq$ synthesizer) $\rightarrow$ outputs `02-master-plan-review-rN.json` (`{ approved, rubricChecks[], blockingIssues[] }`). Exits early if `approved === true`.
     2. `master_revise` (**synthesizer agent**, runs only when `approved === false` and round remains) $\rightarrow$ updates `02-master-plan` and `02-ledger` to resolve `blockingIssues[]`.
   - **Approval choice:** The human can either request a **draft Master Plan** (to inspect, tweak in Markdown, add notes, and revise again as many times as desired) or pass `--approve-if-clean` / click **Approve Master Plan** in the UI to lock `status: "APPROVED"` and optionally run `smartflows split <slug>`.

---

## 4. JSON-Canonical + Engine-Rendered Markdown Storage Layout

To avoid cluttering the top-level folder with duplicate `.json` and `.md` filenames while keeping structured JSON as the single source of machine truth, each task folder uses three clean zones:

```text
tasks/<slug>/
├── 00-task-brief.md                        # Human-authored brief (editable in IDE or Web UI)
├── 00-notes.md                             # (Rendered when notes exist) Chronological human revision notes
├── 01-plan-suggestion-01.md                # Rendered from data/01-plan-suggestion-01.json
├── 01-plan-suggestion-02.md                # Rendered from data/01-plan-suggestion-02.json
├── 01-plan-suggestion-01-review-01.md      # Rendered from data/01-plan-suggestion-01-review-01.json
├── 01-plan-suggestion-02-review-01.md      # Rendered from data/01-plan-suggestion-02-review-01.json
├── 01-plan-suggestion-03.md                # Subsequent suggestions (03..NN, unlimited)
├── 01-plan-suggestion-03-review-01.md      # Subsequent reviews (review-01..MM, unlimited)
├── 02-master-plan.md                       # Rendered latest Master Plan revision (shows DRAFT vs APPROVED badge)
├── 02-decision-summary.md                  # 1-page human digest with links to ledger & finding IDs
├── 02-ledger.md                            # Rendered adoption/rejection table + rejected-alternatives log
├── tasks/                                  # Rendered from data/03-task-graph.json once Master Plan is approved
│   ├── 01-contracts.md
│   └── 02-feature-a.md
├── data/                                   # COMMITTED canonical JSON (Zod-validated, git-diffable pretty 2-space JSON)
│   ├── manifest.json                       # Stable task state, active artifacts, revision history, approval record, MD hashes
│   ├── 00-context.json                     # Neutral repo inventory (relevant files, commands, AGENTS.md rules, media metadata)
│   ├── 00-clarifications.json              # Optional clarify Q&A choices and answers
│   ├── 00-notes.json                       # Human extra-notes / revision directives attached across iterations
│   ├── 01-plan-suggestion-01.json
│   ├── 01-plan-suggestion-02.json
│   ├── 01-plan-suggestion-01-review-01.json
│   ├── 01-plan-suggestion-02-review-01.json
│   ├── 02-master-plan.json                 # Latest Master Plan sections + ledger[] + decisions[] + revision number
│   ├── 02-master-plan-history/             # Prior Master Plan JSON snapshots (v1.json, v2.json...) for UI version diffing
│   ├── 02-master-plan-review-01.json       # Cross-family rubric verdicts ({approved, rubricChecks[], blockingIssues[]})
│   └── 03-task-graph.json                  # Validated DAG (dependsOn, ownedPaths, verifyCmd, acceptanceCriteria)
└── .smartflows/                            # GITIGNORED volatile machine state
    ├── runtime.json                        # Active PIDs/PGIDs, live run cursor, timings, quota/retry counters
    ├── assets/                             # Deterministic ffmpeg/ffprobe media frames (no binary PNG bloat in git!)
    └── logs/                               # Full prompts and raw NDJSON CLI event transcripts
```

### 4.1 Key Zod / JSON Schemas (Enforced on Agent Outputs)

1. **`PlanSuggestionSchema` (`data/01-plan-suggestion-XX.json`):**
   - **Envelope (filled by engine):** `id` (`"S01"`), `createdAt`, `agentId`, `provider`, `configuredModel`, `reportedModel`, `family`, `isolationMode` (`"blind"` | `"informed"`), `inputNoteIds: string[]`, `basedOnSuggestions: string[]`.
   - **Agent payload (validated via `--json-schema` / `--output-schema` + Zod):**
     - `title: string`, `summary: string`
     - `problemAndConstraintsMd: string`
     - `existingPrimitivesToReuse: Array<{ path: string; symbolOrFeature: string; howUsed: string }>`
     - `architectureAndDataFlowMd: string`
     - `edgeCasesAndFailureModes: Array<{ scenario: string; mitigation: string }>`
     - `securityAndPolicyGuardrailsMd: string`
     - `verificationStrategyMd: string`
     - `explicitNonGoals: string[]`
     - `phasingMd?: string`
   - *Why JSON beats raw Markdown here:* Agents cannot omit *Explicit Non-Goals*, *Failure Modes*, or *Verification Strategy*, and conversational filler is eliminated before the engine renders `01-plan-suggestion-XX.md`.

2. **`PlanReviewSchema` (`data/01-plan-suggestion-XX-review-YY.json`):**
   - **Envelope (filled by engine):** `id` (`"S01-R01"`), `targetId` (`"S01"`), `reviewerAgentId`, `provider`, `reportedModel`, `family`.
   - **Agent payload:**
     - `verdictSummary: string`
     - `mustAdoptIdeas: Array<{ localId: string; title: string; sourcePlanId: string; rationale: string; citation?: string }>` $\rightarrow$ engine assigns global ID `S01-R01-A1`, `S01-R01-A2`...
     - `findings: Array<{ localId: string; category: "factual_error" | "gap" | "risk" | "unstated_assumption"; severity: "BLOCKER" | "MAJOR" | "MODERATE" | "MINOR"; title: string; evidence: string; suggestedFix: string }>` $\rightarrow$ engine assigns global ID `S01-R01-F1`...
     - `factChecks: Array<{ citedItem: string; status: "verified" | "wrong" | "unverified"; detail: string }>`
     - `designForks: Array<{ topic: string; optionsComparison: string; recommendation: string }>`

3. **`MasterPlanSchema` (`data/02-master-plan.json`):**
   - `revision: number`, `status: "DRAFT" | "APPROVED"`, `synthesizerAgentId`, `incorporatedNoteIds: string[]`.
   - Structured plan sections (same rigor as `PlanSuggestionSchema` plus `decisionSummaryMd` with explicit `[S01-R01-A1]` / `[NOTE-02]` citations).
   - `ledger: Array<{ itemId: string; resolution: "adopted" | "rejected" | "superseded_by_human_note"; wherePlacedOrWhyRejected: string }>` — **checked in TypeScript for 100% coverage of all active `mustAdoptIdeas` and `BLOCKER`/`MAJOR` `findings`**.
   - `decisions: Array<{ id: string; topic: string; chosen: string; rejectedAlternatives: string[]; rationale: string }>`.

4. **Handling Direct Human Edits to `.md` Files:**
   - `data/manifest.json` records `renderedMdSha256` whenever the engine renders `00-task-brief.md` or `02-master-plan.md`.
   - If the human edits `02-master-plan.md` directly in their editor, SmartFlows detects the hash change, stores the edited prose as `revision + 1` (`author: "human"`) in `data/02-master-plan.json` without wiping `ledger[]`, and lets the human either approve immediately or run a cross-family review pass on their edit.

---

## 5. Layer-by-Layer Engineering Specification

### 5.1 Layer 1: `@iserter/cli-agents` v0.3 Hardening (Incorporating All Review Findings)

| # | Change in `cli-agents` v0.3 | Detail (Verified Against v0.2.0 Source & Installed CLIs) |
|---|---|---|
| **L1** | **Enforced `mode: 'read-only' \| 'write'`** | Default `'read-only'`. Maps to:<br>• **`claude`:** `--permission-mode plan --strict-mcp-config --allowedTools Read,Glob,Grep` (no `--dangerously-skip-permissions`, no `WebFetch`/`Bash` exfiltration; never `--bare` which disables subscription OAuth).<br>• **`agy`:** `--mode plan --no-server --disable-slash-commands --sandbox` (removes v0.2.0's unconditional `--dangerously-skip-permissions` and maps `--effort`).<br>• **`codex`:** `exec --sandbox read-only --ephemeral` (unless resuming a session).<br>• **`opencode`:** `run --standalone --archived` + explicit non-interactive permission config denying `edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, and setting `*.env*` to `deny` (replacing `ask`, which hangs headless runs, and blocking `~/.opencode/plan/*` shared writes). |
| **L2** | **Strict Environment Allowlist** | Pass only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `TERM`, `TMPDIR`, `SSH_AUTH_SOCK`, plus OS credential vars (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `CODEX_HOME`, `CLAUDE_CODE_OAUTH_TOKEN`). **Never** inherit `CLAUDECODE`, `CLAUDE_CODE_*` session sockets/tokens, or `*_API_KEY` variables. |
| **L3** | **Zero-Token Subscription Auth Detection** | `detect()` runs `claude auth status --json` (checks `loggedIn` + `authMethod === "claude.ai"` + `loginExpiresAt`), `agy login --status`, `codex login status`, and `opencode auth list` (reporting auth type per provider: subscription vs. API key). |
| **L4** | **Complete Error, Timeout & Text Normalization** | Fix `AntigravityProvider` to propagate `error`, `timedOut`, and `quota-exceeded`; add `provider-not-authenticated` classification across all 4 providers; populate a uniform `CliRunResult.text` across all providers in both `stream-json` and `json` modes. |
| **L5** | **Schema Validation + Repair Hook** | Validate `structuredOutput` with a caller-supplied validator (Zod/Ajv) instead of silently falling back to raw strings on parse failure; support 1 automatic repair prompt (`--resume` or re-prompt with validation errors) critical for `opencode` (no native `--json-schema` flag). |
| **L6** | **Private Temp Folders & Process-Group Cleanup** | `mkdtemp` (`0700`) per run for `agy` prompt files and `codex` schema files (cleaned in `finally`). Spawn every CLI in its own POSIX process group and kill `-pgid` on cancel/timeout; return a per-run handle rather than a single mutable `this.current`. |
| **L7** | **Actual-Model & Family Reporting** | Extract `reportedModel` from init/result events where available (Claude `system.init`, `agy` init, OpenCode events) alongside `configuredModel` (`modelSource: 'reported' \| 'configured'`), mapped to `family`. |
| **L8** | **Cross-Process `RunQueue` & OS Lockfiles** | Enforce per-provider concurrency limits + `quota-exceeded` backoff backed by OS lockfiles (`~/.smartflows/locks/<provider>.lock`) so terminal CLI runs and `smartflows serve` can never concurrently corrupt `$CODEX_HOME/auth.json` or double-spend subscription windows. |

### 5.2 Layer 2: `smartflows` Engine, CLI & Universal `SKILL.md`

- **Typed TypeScript Workflow Engine (No Brittle Custom YAML DSL in MVP):**
  - Rather than building and debugging a custom YAML expression parser (`{{cross(...)}}`) for one workflow, the workflow state machine is written in typed TypeScript with Zod schemas and exports its node/artifact graph as JSON for the Web UI.
- **Dirty-Repo & Re-Plan Safe Blind Isolation:**
  - Read-only agents run against a clean detached `git worktree` snapshot (plus staged `00-task-brief.md`, `00-context.json`, and `.smartflows/assets/`), so uncommitted developer edits in the main working tree never cause false `git status` failures, and blind planners never see in-flight sibling files.
- **CLI Commands (Matching Every Workbench Action):**
  - `smartflows doctor` — checks all 4 CLIs, versions, subscription-only compliance, and `ffmpeg`/`ffprobe`.
  - `smartflows new <slug> [--brief-file ...] [--agents a,b,c]` — scaffolds `tasks/<slug>/00-task-brief.md` + `data/manifest.json`.
  - `smartflows plan <slug> [--agents a,b,...] [--reviews-per-plan N|all-peers]` — runs Inventory (+ optional Clarify) $\rightarrow$ initial blind Plan Suggestions $\rightarrow$ configured Cross-Reviews $\rightarrow$ pauses (`exit 42` in standalone CLI, or updates server state when delegated to `smartflows serve`).
  - `smartflows suggest <slug> [--agents ...] [--notes "..."] [--blind] [--auto-review]` — generates `01-plan-suggestion-(N+1)` (and more if multiple agents given), with or without extra notes.
  - `smartflows review <slug> --target <suggestion-XX|master> [--agents ...] [--notes "..."]` — runs additional cross-review(s) on any suggestion or on the Master Plan.
  - `smartflows master <slug> [--agent ...] [--notes "..."] [--review-rounds N] [--approve-if-clean]` — synthesizes or revises `02-master-plan`, runs the TypeScript ledger check + `N` cross-family rubric verify/revise rounds.
  - `smartflows approve <slug> [--split]` — marks the current `02-master-plan` as `APPROVED` (reconciling any direct human `.md` edits) and optionally generates `data/03-task-graph.json` + `tasks/NN-*.md`.
  - `smartflows split <slug>` — decomposes an `APPROVED` Master Plan into dependency-ordered tasks with Wave-0 contract locking and `ownedPaths` overlap checks.
- **Daemon Delegation & Universal `SKILL.md`:**
  - If `smartflows serve` is running locally, CLI commands delegate to its localhost API so live SSE progress appears in the Web UI and a single queue coordinates concurrency.
  - `.agents/skills/smartflows/SKILL.md` uses `--detach` + `wait --until-pause` so host agents (Claude Code, Antigravity, Codex, OpenCode) never hit foreground tool timeouts while relaying workbench choices and human notes in chat.

### 5.3 Layer 3: `smartflows serve` & Web UI (Local-First MVP)

Five focused screens served by a single Node.js + TypeScript process (Hono/Fastify + SSE + React/Vite SPA, no database required in MVP—`tasks/*/data/*.json` is already structured):

1. **Inbox & Tasks List:** Tasks awaiting direction (`READY_FOR_DIRECTION`), clarifying questions (`WAITING_CLARIFY`), quota/auth pauses, or `APPROVED` master plans ready to split. Create/edit `00-task-brief.md` and pick 2, 3, or 4+ agents for the run.
2. **Live Run Stream:** Per-agent cards streaming normalized `cli-agents` SSE events (thinking, read/grep calls, elapsed time, tokens/subscription usage) with per-agent cancel/retry.
3. **Planning Workbench (Core Screen):**
   - **Side-by-side reader & diff viewer:** Compare `01-plan-suggestion-01..0N` and `02-master-plan` revisions (`v1` vs `v2`).
   - **Structured Review & Ledger Explorer:** Filter every `mustAdopt` idea, `BLOCKER`/`MAJOR` finding, fact-check failure, and design fork across all reviews by status (*Open*, *Adopted*, *Rejected*, *Superseded*).
   - **Action Bar (Unbounded Iteration Controls):**
     - *"+ New Plan Suggestion"* (pick 1..N agents, blind vs. informed toggle, auto-review toggle, optional **Revisions / Extra Notes** textarea).
     - *"+ Add Cross-Review"* (pick target plan & reviewer agent(s), optional focus notes).
     - *"Generate / Revise Master Plan"* (pick synthesizer, default review rounds spinner `0..N`, optional **Revisions / Extra Notes** or tie-breaker picks, *"Draft"* vs *"Approve if rubric passes"*).
     - *"Approve Master Plan & Split Tasks"* (detects direct `.md` edits if any).
4. **Clarify Gate Form:** Multiple-choice cards with recommended defaults + custom text override when `00-clarifications.json` has questions.
5. **Settings & Doctor:**
   - Live status of `claude`, `agy`, `codex`, and `opencode` (version, subscription login health, expiry, `agy usage`).
   - Schema-driven **`smartflows.json` editor** (plus raw JSON tab): configure 2, 3, or 4+ agents, default planner list, default `reviewsPerSuggestion`, default `masterReviewRounds`, concurrency per provider, and project registry (`~/.smartflows/projects.json`).

**Localhost Security (Required in MVP):**
- Binds to `127.0.0.1:4317` by default.
- Generates a random startup/persistent secret (`~/.smartflows/server.token`, mode `0600`), prints a one-click login URL on startup, exchanges it for an `HttpOnly; SameSite=Strict` session cookie (compatible with native browser `EventSource` SSE without `?token=` URL leaks), and enforces strict `Host` and `Origin` header checks on every request to block browser CSRF and DNS-rebinding attacks.

### 5.4 `smartflows.json` Configuration (2 Agents Default, 3–4+ Configurable)

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "tasksDir": "tasks",
  "agents": {
    "claude-opus": {
      "provider": "claude-code",
      "model": "opus",
      "family": "anthropic",
      "effort": "high"
    },
    "agy-gemini": {
      "provider": "antigravity",
      "model": "gemini-3.1-pro",
      "family": "google",
      "effort": "high"
    },
    "codex": {
      "provider": "codex",
      "model": "gpt-5.3-codex",
      "family": "openai",
      "effort": "high"
    },
    "opencode-go": {
      "provider": "opencode",
      "model": "opencode-go/<configured-model>",
      "family": "other",
      "requireSubscriptionAuth": true
    }
  },
  "planning": {
    "defaultAgents": ["claude-opus", "agy-gemini"],
    "reconAgent": "agy-gemini",
    "clarify": {
      "enabled": true,
      "agent": "claude-opus"
    },
    "defaults": {
      "initialSuggestions": 2,
      "reviewsPerSuggestion": 1,
      "synthesizerAgent": "claude-opus",
      "masterReviewerPolicy": "different-family",
      "masterReviewRounds": 1,
      "decomposerAgent": "claude-opus"
    },
    "fallbacks": {
      "codex": ["agy-gemini", "claude-opus"],
      "agy-gemini": ["codex", "claude-opus"],
      "claude-opus": ["agy-gemini", "codex"]
    }
  },
  "concurrency": {
    "claude-code": 2,
    "antigravity": 2,
    "codex": 1,
    "opencode": 1
  },
  "safety": {
    "stepTimeoutMinutes": 20,
    "batchPauseAfterMinutes": 90,
    "commitIntermediateArtifacts": true
  },
  "server": {
    "host": "127.0.0.1",
    "port": 4317
  }
}
```

> **Scaling from 2 $\rightarrow$ 3 or 4 agents:** Set `"defaultAgents": ["claude-opus", "agy-gemini", "codex"]` (or all 4) and `"initialSuggestions": 3` (or `4`), with `"reviewsPerSuggestion": 1`, `2`, or `"all-peers"`. None of these numbers restricts how many extra suggestions, reviews, or Master Plan revisions the human can trigger afterward.

---

## 6. Phased Roadmap (Local MVP First $\rightarrow$ Dev Server & GitHub Phase 2 $\rightarrow$ Execution Phase 3)

### Phase 1 — Local MVP (Mac CLI + Engine + Local Web UI)
- **M0 — Prove the Process & Schemas Locally (Days):**
  1. Land the minimal safety/correctness slice in `@iserter/cli-agents` first: `mode: 'read-only'` (**L1**), env allowlist stripping `*_API_KEY` & `CLAUDE_CODE_*` (**L2**), `AntigravityProvider` error/timeout fix + `CliRunResult.text` (**L4**), and Zod schema validation/repair (**L5**).
  2. Replay 2–3 historical tasks with known blind spots (including the breakout-video task, **with** `ffmpeg` frame extraction into `.smartflows/assets/`) across 2-agent and 3-agent configs. Measure gap-capture rate, JSON schema reliability, and subscription quota cost before building the UI.
- **M1 — `@iserter/cli-agents` v0.3 Complete:**
  - Finish **L3** (`claude auth status --json`, `agy login --status`, `codex login status`, OpenCode subscription check), **L6** (`0700` `mkdtemp`, `-pgid` process-group tree termination, per-run handles), **L7** (reported model + family), and **L8** (cross-process lockfile `RunQueue`).
- **M2 — `smartflows` Engine, CLI & Universal `SKILL.md`:**
  - Implement `data/*.json` schemas + deterministic `.md` renderers, detached read-only worktree snapshots, 2–4+ agent blind planning & cross-review pairing, unbounded `suggest` / `review` / `master` / `approve` / `split` commands, TypeScript ledger verification, two-step cross-family rubric loop, direct `.md`-edit hash reconciliation, and `SKILL.md` (`--detach` / `wait`).
- **M3 — Local `smartflows serve` + Web UI:**
  - Ship the single-process server (`127.0.0.1:4317`, cookie auth + `Host`/`Origin` protection, PGID crash recovery on restart) and 5-screen React SPA featuring the iterative **Planning Workbench** (side-by-side plan/diff viewer, review ledger explorer, and action bar for unlimited suggestions, reviews, and Master Plan revisions with or without extra notes).

### Phase 2 — Always-On Dev Server & GitHub Automation
- **M4A — Always-On Dev Server:**
  - Run `smartflows serve` under a user `systemd` service reachable privately via Tailscale; validate headless Linux credential persistence (`claude setup-token`, persistent `$CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth`) without a desktop keyring, and surface token-expiry warnings in the UI Inbox.
- **M4B — GitHub Issue/PR Integration (Two Complementary Options):**
  1. **Default Issue Intake — Outbound `gh` REST `ETag` Poller inside `smartflows serve`:**
     - Polls watched private repos every 30–60s using conditional `If-None-Match` requests (`304 Not Modified` consumes **zero** GitHub API rate-limit quota).
     - Requires **zero Actions runners**, **zero `.github/workflows/*.yml` files in target repos**, and **zero inbound ports**; enforces `allowedActors` (single-user subscription ToS); runs inside `smartflows serve` (avoiding `exit 42` red CI builds and ephemeral `_work` loss); commits artifacts to `smartflows/<slug>` / Draft PR and posts Workbench links back to the issue.
  2. **Optional Native GitHub Actions Routing — [RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner):**
     - When native GitHub Actions workflow triggers or multi-machine routing are desired (`runs-on: ${{ needs.relay.outputs.runner }}`), RelayRunner routes jobs dynamically to **your local Mac first (when online) $\rightarrow$ dev server second** without editing repo workflow YAMLs.
     - **Required guardrails with RelayRunner:** (a) **disable cloud / `ubuntu-latest` fallback** for `smartflows` jobs (subscriptions cannot authenticate on ephemeral cloud runners); (b) have the Actions step execute `smartflows trigger` against the host's `smartflows serve` API (exiting `0` once queued) rather than spawning CLIs inside an ephemeral VM without host Keychain logins.

### Phase 3 — Sandboxed Execution Factory
- **M5 — Wave Execution & Cross-Family Code Verification:**
  - Execute `data/03-task-graph.json` across isolated git worktrees: Wave-0 shared interface locking, post-build diff-vs-`ownedPaths` checks + hot-file serialization, deterministic `typecheck && lint && test` gates, repo-aware cross-family diff verification, `PLAN_INVALIDATED` escalation back to the Planning Workbench, and OS/VM builder sandboxing (local **[Tart](https://github.com/cirruslabs/tart)** VMs on macOS, Docker/Bubblewrap on Linux, or RelayRunner isolated Linux VMs).

---

## 7. Risks & Mitigations

| Risk | Phase | Mitigation |
|---|---|---|
| An agent (especially `opencode` without native `--json-schema`) returns malformed JSON | Phase 1 | Zod validation on every step + 1 automatic repair retry with exact Zod field errors; raw output preserved in `.smartflows/logs/` so work is never lost. |
| Silent pay-per-token API-key billing via shell env vars or OpenCode stored API keys | Phase 1 | Strip `*_API_KEY` in `cli-agents` env allowlist; `doctor` blocks runs when a configured agent resolves to an API-key credential instead of a subscription. |
| Subscription quota exhausted mid-batch when running 3–4 agents + reviews | Phase 1 | Per-provider concurrency limits + OS lockfiles, `quota-exceeded` classification across all 4 CLIs, graceful pause (`PAUSED_QUOTA`) preserving finished sibling outputs, and configurable cross-family fallback agents. |
| Localhost daemon CSRF / DNS rebinding or prompt-injected secret exfiltration | Phase 1–2 | Startup token $\rightarrow$ `HttpOnly; SameSite=Strict` cookie + `Host`/`Origin` checks even on `127.0.0.1`; `mode: 'read-only'` disables `WebFetch`/`webfetch`/shell/untrusted MCP servers; Phase 2 GitHub intake restricted to `allowedActors`. |
| Unbounded iterations create messy folders or untracked context | Phase 1 | Strict sequential IDs (`01-plan-suggestion-01..NN`, `...-review-01..MM`, `02-master-plan-history/v1..RR.json`), `data/manifest.json` lineage tracking, and optional `commitIntermediateArtifacts: false` for lean feature PRs. |
| CLI flags or NDJSON stream schemas drift across weekly vendor releases | Phase 1–2 | Pin tested CLI versions in `cli-agents`, fixture tests from recorded real CLI outputs, ignore unknown stream events cleanly, and `smartflows doctor` live health checks. |

---

## 8. Remaining Decisions Before Starting M0

1. **Repository setup:** Monorepo in `smartflows` (`packages/engine`, `packages/server`, `apps/web`) consuming `@iserter/cli-agents` from GitHub/npm, or bring `cli-agents` into the workspace during rapid v0.3 iteration?
2. **Exact default model IDs** to lock in `smartflows.json` for `agy-gemini`, `codex` (after `codex login`), and your subscription-backed `opencode` provider.
3. **First 2 historical tasks** (alongside the breakout-video task) to run in the M0 benchmark.
