# Plan Suggestion 01: SmartFlows (`sf`) — Filesystem-Native Multi-Model Software Factory

## 1. Executive Summary & Architectural Verdict

To solve [weak-planning-problem.md](../../docs/problems/weak-planning/weak-planning-problem.md) and scale into an end-to-end **AI-driven software factory with targeted human-in-the-loop (HITL) stages**, we should build **SmartFlows (`sf`)**:

> **A lightweight, zero-daemon, deterministic CLI state machine (Node.js v24 + TypeScript) configured via `smartflows.json`, backed entirely by plain git-auditable files in `tasks/<task-slug>/`, and exposed as universal Agent Skills (`.agents/skills/smartflows/SKILL.md`) across Claude Code, Antigravity (`agy`), Codex, Gemini CLI, and OpenCode.**

This hybrid (**Option 3: Universal Agent Skills + `smartflows.json`, backed by a thin deterministic CLI runner**) captures the deterministic pipeline and git-worktree rigor of **Archon** and the multi-model flexibility of **Pi**, while eliminating both tools' biggest drawbacks.

---

## 2. Research Findings: Why Opus + Gemini Worked (and Why Candidate Tools Fall Short)

### 2.1 Three Non-Negotiable Mechanics from Your Screenshots
Analyzing `gemini-review-example.png` and `opus-review-example.png` exposes three concrete conditions that produced those breakthroughs—and that our architecture must enforce by construction:

1. **Full Agentic Codebase & Multimodal Asset Inspection (Not Stateless LLM Chat APIs):**
   - Opus inspected actual pixels of `astronautexample.mp4` and checked `AGENTS.md §4` to invent the *Double-Plate Sandwich* and Packed-Alpha H.264 pipeline.
   - Gemini inspected `get_template_code`, the `sound-effects` collection, and headless WebGL behavior to invent the zero-cutout 3D card (`colorWrite: false, depthWrite: true`), tintable white effects, and CORS/byte-range requirements.
   - **Rule:** Every planner and reviewer must run inside a real **coding agent harness** with read access to code, docs, configs, and media assets.
2. **True Cross-Family Model Diversity:**
   - Multiple prompts on the *same* model share identical pre-training blind spots. Combining orthogonal model families (**Anthropic Claude** + **Google Gemini** + **OpenAI Codex/GPT**) yields complementary architectural priors.
3. **Blind Independent Drafting *Before* Cross-Review (Anti-Anchoring):**
   - Because both models wrote complete plans *before* reading each other's drafts, neither got anchored to the first model's framing. If Model B only critiques Model A's draft, it nitpicks edge cases instead of inventing alternative architectures.

### 2.2 Evaluation of Candidate Approaches Against Your Local Environment
Local environment inspection shows **`claude`, `codex`, `gemini`, `agy`, and `opencode` are all already installed** alongside `node` (v24.11.1), `python3`, `uv`, `git`, and `gh` (whereas `pi` and `bun` are not installed).

| Approach | Strengths | Why It Is Not Enough Alone |
| :--- | :--- | :--- |
| **Pi Agent (`pi.dev`)** | Clean minimalist 4-tool TypeScript harness & SDK (`createAgentSession`); tree sessions; 15+ API providers. | **Bypasses native vendor harnesses & subscriptions:** Requires raw pay-per-token API keys for every provider instead of leveraging your existing Claude/ChatGPT/Gemini/AGY CLI subscriptions, multimodal tools, and OS sandboxes. Also intentionally omits DAG orchestration, worktrees, and HITL gates. *(Can still be supported later as an optional CLI adapter in `smartflows.json`.)* |
| **Archon (`coleam00/Archon`)** | Strong SDLC philosophy ("workflow fixes the process, agent supplies judgment"), git worktree isolation, test-fix loops, human gates. | **Heavy & rigid:** Requires Bun + SQLite/Postgres + `.archon` platform layer; Claude-Code-centric with lagging adapters for `agy`/`gemini`; static YAML DAGs become awkward when a synthesized `master-plan.md` dynamically decomposes into `K` interdependent tasks (`task-01..K.md`) requiring wave scheduling. |
| **Pure Prompt-Only Agent Skills (`SKILL.md` only)** | Zero dependencies; works inside your active CLI; leverages installed agent CLIs. | **Context bloat & orchestrator drift:** Having an LLM manually spawn/poll multiple CLIs via bash burns host context tokens, cannot reliably enforce blind-draft isolation, and frequently skips steps or loses state across compactions on multi-hour runs. |
| **Recommended: Thin Deterministic CLI (`sf` + `smartflows.json`) + Universal `SKILL.md`** | Uses all 5 installed CLIs natively; deterministic parallel execution, isolation, retries, worktrees, and resumable filesystem state; zero daemon/DB. | ~800–1,200 LOC of focused TypeScript to build and own—small enough for total control, structured enough for rock-solid reliability. |

---

## 3. Core Architecture & End-to-End Factory Lifecycle

SmartFlows separates **deterministic process control** (`sf` CLI) from **cognitive judgment** (the spawned agent CLIs) and **interactive human collaboration** (terminal or host Agent Skill).

### 3.1 The 7-Stage Pipeline & "3 + 1" HITL Gate Strategy

Humans should only be interrupted at **high-leverage commitment boundaries** or **unrecoverable exceptions**:

1. **Stage 0 — Intake & Tier Selection (`00-task-brief.md`)**
   - Supports three workflow tiers so small tasks don't pay 3-model overhead:
     - `quick`: 1 planner + 1 cross-family reviewer -> `master-plan.md` -> single-worktree build.
     - `standard` *(default)*: 2 blind planners (e.g., Claude Opus + Gemini Pro) -> bilateral cross-review -> synthesis -> worktree DAG execution.
     - `airtight`: 3 blind planners (Claude Opus + Gemini Pro + Codex) -> 3-way cross-review -> synthesis + bounded peer verification -> worktree DAG execution.

2. **Stage 1 — Fast Codebase Recon & Ambiguity Gate (**HITL Gate #1: Conditional**)**
   - Before 3 models spend 10 minutes writing divergent plans over an underspecified brief, a fast recon pass scans the repo and checks **only for unresolvable product/UX/scope ambiguities** (never asking humans questions that reading the codebase answers).
   - If ambiguities exist, `sf` writes multiple-choice questions with recommended defaults to `01-clarifications.md` and exits with status `42` (`PAUSED_FOR_HUMAN`). Otherwise, it emits `01-locked-brief.md` directly and proceeds.

3. **Stage 2 — Physically Isolated Blind Parallel Planning (`plans/plan-01-<agent>.md`)**
   - `sf` spawns 2–3 distinct-family agents concurrently in **read-only / plan mode**.
   - **Anti-Leakage Mechanism:** If planners write directly into `tasks/<slug>/` while running concurrently, Planner B can `ls tasks/<slug>/` and read Planner A's partial file, breaking blind independence. Instead:
     - `sf` runs blind planners against a clean read-only git worktree snapshot (excluding `tasks/<slug>/plans/`) and captures outputs into OS temp buffers (`/tmp/smartflows-<runId>/`).
     - Only after **all** blind planners finish (and `git status --porcelain` verifies zero unauthorized repo mutations) does `sf` atomically materialize `plans/plan-01-claude.md`, `plans/plan-02-gemini.md`, `plans/plan-03-codex.md`.
   - Every blind plan must satisfy a strict section template: *Problem & Constraints*, *Existing Repo Primitives to Reuse*, *Proposed Architecture & Data Flow*, *Edge Cases & Failure Modes*, *Security/Policy Guardrails*, *Verification Strategy*, and *Explicit Non-Goals*.

4. **Stage 3 — Structured Cross-Pollination & Codebase Fact-Check (`reviews/review-by-<agent>.md`)**
   - All reviewers run in parallel with access to the codebase + all blind plans.
   - To prevent both sycophancy (*"LGTM"*) and defensive ego, the review prompt enforces a **4-part rubric** modeled directly on your Opus/Gemini screenshots:
     1. **Must-Adopt Ideas from Peer Plans:** High-leverage insights peers spotted in the codebase/assets that this model missed.
     2. **Codebase & Constraint Fact-Check:** Verify every file path, symbol, CLI flag, schema, and `AGENTS.md` rule cited across all plans; flag hallucinations or false assumptions (`[BLOCKER]` / `[MAJOR]`).
     3. **Incompatible Design Fork Trade-Offs:** Side-by-side resolution table where plans propose mutually exclusive architectures.
     4. **Missing Failure Modes & Test Scenarios:** Concrete edge cases and automated checks required to prove correctness.

5. **Stage 4 — Master Plan Synthesis & Bounded Convergence (**HITL Gate #2: Mandatory**)**
   - The synthesizer merges validated breakthroughs and resolves flagged flaws into:
     - `02-master-plan.md`: Canonical implementation blueprint + explicit verification commands.
     - `02-decision-summary.md`: A **1-page human digest** highlighting what was adopted from each model, what flaws were rejected, and any genuine architectural tie-breakers needing human judgment.
   - **Bounded Peer Sign-Off (Airtight tier):** Reviewers perform one fast verification pass returning structured verdicts (`APPROVE` vs `BLOCKER`). If a `BLOCKER` is raised, the synthesizer runs **at most 1 revision round** (`maxPlanConvergenceRounds: 2` hard cap to prevent infinite debate). Unresolved disagreements are surfaced explicitly in `02-decision-summary.md`.
   - **HITL Gate #2:** Pipeline pauses (`PAUSED_FOR_HUMAN`). You review the 1-page `02-decision-summary.md` and `02-master-plan.md` (no need to read 6 raw files unless curious), optionally edit `02-master-plan.md`, and run `sf approve <slug>`.

6. **Stage 5 — Interface-First DAG Decomposition (`dag/task-graph.json` + `dag/task-01..N.md`)**
   - **Solving Parallel Agent Merge Hell:** The #1 failure mode of parallel coding agents is two sibling worktrees inventing incompatible types/APIs or editing overlapping files. Stage 5 solves this via two rules:
     1. **Wave 0 Contract Locking:** Shared TypeScript interfaces, schemas, config contracts, and stub exports are isolated into `task-01` (Wave 0) and merged *before* parallel feature tasks branch off.
     2. **Disjoint File Ownership Enforcement:** Every task in `task-graph.json` declares `ownedPaths: string[]` (globs) and `dependsOn: string[]`. `sf` deterministically validates the DAG: if two tasks in the same topological wave have overlapping `ownedPaths`, `sf` automatically adds a serialization edge so they never collide in git!

7. **Stage 6 — Git Worktree Wave Execution + Cross-Family Adversarial Verification**
   - Creates integration branch `feat/<slug>`. For each wave in `task-graph.json`:
     - Spawns an isolated git worktree `.smartflows/worktrees/<slug>/<task-id>` branched from `feat/<slug>`.
     - **Builder Loop:** Builder agent implements `task-XX.md`. `sf` deterministically runs `verification.typecheckCmd`, `lintCmd`, and task-scoped `testCmd`. If checks fail, error output is fed back to the builder (up to `maxTaskBuildRetries: 3`).
     - **Cross-Family Adversarial Code Review:** Once deterministic tests pass, `sf` selects a verifier agent where **`verifier.family !== builder.family`** (e.g., if Claude or Codex wrote the code, Gemini reviews `git diff feat/<slug>...HEAD` against `task-XX.md` and `02-master-plan.md`). If the verifier flags a `[BLOCKER]` or `[MAJOR]` defect (e.g., skipped requirement, fake test stub, security bug), the builder gets a targeted fix turn.
     - **Circuit-Breaker HITL (Exception-Only):** If a task fails to converge after `maxTaskBuildRetries` or triggers a `PLAN_INVALIDATED` escalation, `sf` pauses that branch and writes an escalation report for human intervention without corrupting `feat/<slug>`.
     - **Clean Merge:** Verified worktrees merge (`--no-ff`) into `feat/<slug>`, run full-suite regression checks, and clean up the worktree.

8. **Stage 7 — Scenario Verification & PR Walkthrough (**HITL Gate #3: Mandatory**)**
   - Runs end-to-end acceptance checks from `01-locked-brief.md`, generates `runs/final-walkthrough.md` (summary of changes, verification matrix, residual risks), and pauses for final human merge / `gh pr create`.

---

## 4. Critical Subprocess Engineering Details (Where CLI Orchestrators Usually Break)

Calling external coding agent CLIs from an orchestrator has five sharp edges that `sf`'s adapter layer must handle cleanly:

1. **Prompt Delivery via `stdin` / Prompt File (Never Giant `argv` Strings):**
   - Synthesized review prompts easily exceed 30–100 KB, hitting OS `ARG_MAX` limits or breaking quoting if interpolated into `-p "{prompt}"`.
   - **Solution:** `sf` writes every prompt to `runs/<stage>/<agent>-prompt.md` (giving full auditability!) and either pipes it over `stdin` (`claude -p`, `gemini -p`, `codex exec -`) or passes a short pointer prompt (`"Read and execute instructions in <path>"`).
2. **Environment Variable Sanitization for Nested Invocations:**
   - When `sf` is triggered *from inside* an active Claude Code, Antigravity, or OpenCode session via a `SKILL.md`, inherited environment variables (such as `CLAUDECODE=1`, parent IPC sockets, or session tokens) can cause child CLIs to refuse nested startup or attach to the wrong server.
   - **Solution:** The subprocess runner strips known nesting variables (`CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT`, etc.) while preserving `PATH`, `HOME`, and auth/API credentials, and passes `--no-server` to `agy` and `--standalone` to `opencode`.
3. **Normalized Output Extraction Modes:**
   - Different CLIs emit outputs differently (`codex exec -o <file>`, `agy --output-format json --json-schema <file>`, `claude -p --output-format json`, `gemini -p` stdout).
   - Each adapter in `smartflows.json` declares `inputMode` (`"stdin"` | `"arg"` | `"file-pointer"`) and `outputMode` (`"stdout"` | `"output-file"`), plus deterministic markdown/JSON envelope extraction (stripping ANSI codes and CLI banner noise).
4. **Process-Group Lifecycle, Heartbeats & Timeouts:**
   - Spawns each CLI in its own POSIX process group (`detached: true`), streaming `stdout`/`stderr` to `runs/<stage>/<agent>.log` so `sf status` / `sf watch` shows live progress, and sends `SIGTERM` -> `SIGKILL` to the entire process tree if `stepTimeoutSeconds` expires or the user hits `Ctrl+C`.
5. **Idempotent Crash Recovery via `status.json` + Artifact Checksums:**
   - Every completed step records artifact SHA-256 hashes, exit codes, wall-clock duration, and stage state in `tasks/<slug>/status.json`. If a laptop sleeps or 1 of 3 planners times out, `sf resume <slug>` re-runs *only* the incomplete agent, never wasting tokens re-running finished peers.

---

## 5. Filesystem Layout & Configuration Contracts

### 5.1 Task Workspace Layout (`tasks/<task-slug>/`)

```text
tasks/
└── <task-slug>/
    ├── status.json                      # State machine cursor, hashes, timings, pause reason
    ├── 00-task-brief.md                 # Human input brief
    ├── 01-clarifications.md             # (If HITL Gate #1 triggered) Questions + human answers
    ├── 01-locked-brief.md               # Frozen scope & acceptance criteria
    ├── plans/                           # Atomically materialized after ALL blind drafts complete
    │   ├── plan-01-claude-opus.md
    │   ├── plan-02-gemini-pro.md
    │   └── plan-03-codex.md
    ├── reviews/
    │   ├── review-by-claude-opus.md
    │   ├── review-by-gemini-pro.md
    │   └── review-by-codex.md
    ├── 02-decision-summary.md           # 1-page human review digest for HITL Gate #2
    ├── 02-master-plan.md                # Canonical approved plan
    ├── dag/
    │   ├── task-graph.json              # Validated DAG + ownedPaths + verification commands
    │   ├── task-01-contracts.md
    │   ├── task-02-feature-a.md
    │   └── task-03-feature-b.md
    └── runs/                            # Full prompt audit trail, raw CLI logs, verifier verdicts
        ├── stage-2-blind-plan/
        ├── stage-3-cross-review/
        ├── stage-6-execution/
        └── final-walkthrough.md         # Final verification report for HITL Gate #3
```

### 5.2 `smartflows.json` Configuration Design (Mapped to Installed Binaries)

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "defaultTier": "standard",
  "tasksDir": "tasks",
  "worktreesDir": ".smartflows/worktrees",
  "limits": {
    "maxPlanConvergenceRounds": 2,
    "maxTaskBuildRetries": 3,
    "maxParallelWorktrees": 3,
    "stepTimeoutSeconds": 900
  },
  "verification": {
    "typecheckCmd": "npm run typecheck",
    "lintCmd": "npm run lint",
    "testCmd": "npm test"
  },
  "envSanitize": {
    "unset": ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]
  },
  "agents": {
    "claude-opus": {
      "family": "anthropic",
      "inputMode": "stdin",
      "outputMode": "stdout",
      "planArgs": ["claude", "-p", "--model", "claude-opus-4-6", "--allowedTools", "Read,Glob,Grep"],
      "buildArgs": ["claude", "-p", "--model", "claude-sonnet-4-6", "--dangerously-skip-permissions"]
    },
    "gemini-pro": {
      "family": "google",
      "inputMode": "stdin",
      "outputMode": "stdout",
      "planArgs": ["gemini", "-p", "", "--approval-mode", "plan"],
      "buildArgs": ["gemini", "-p", "", "--approval-mode", "auto_edit"]
    },
    "codex": {
      "family": "openai",
      "inputMode": "stdin",
      "outputMode": "output-file",
      "planArgs": ["codex", "exec", "--sandbox", "read-only", "-o", "{outputFile}", "-"],
      "buildArgs": ["codex", "exec", "--sandbox", "workspace-write", "-o", "{outputFile}", "-"]
    },
    "agy": {
      "family": "antigravity",
      "inputMode": "stdin",
      "outputMode": "stdout",
      "planArgs": ["agy", "-p", "--mode", "plan", "--no-server"],
      "structuredArgs": ["agy", "-p", "--mode", "plan", "--json-schema", "{schemaFile}", "--output-format", "json", "--no-server"]
    },
    "opencode": {
      "family": "opencode",
      "inputMode": "file-pointer",
      "outputMode": "stdout",
      "planArgs": ["opencode", "--standalone", "--auto", "-p", "{pointerPrompt}"],
      "buildArgs": ["opencode", "--standalone", "--auto", "-p", "{pointerPrompt}"]
    }
  },
  "tiers": {
    "quick": {
      "recon": "claude-opus",
      "planners": ["claude-opus"],
      "reviewers": ["gemini-pro"],
      "synthesizer": "claude-opus",
      "decomposer": "claude-opus",
      "builders": ["codex"],
      "verifierPolicy": "different-family"
    },
    "standard": {
      "recon": "gemini-pro",
      "planners": ["claude-opus", "gemini-pro"],
      "reviewers": ["claude-opus", "gemini-pro"],
      "synthesizer": "claude-opus",
      "decomposer": "claude-opus",
      "builders": ["codex", "claude-opus"],
      "verifierPolicy": "different-family"
    },
    "airtight": {
      "recon": "gemini-pro",
      "planners": ["claude-opus", "gemini-pro", "codex"],
      "reviewers": ["claude-opus", "gemini-pro", "codex"],
      "synthesizer": "claude-opus",
      "decomposer": "agy",
      "builders": ["codex", "claude-opus"],
      "verifierPolicy": "different-family"
    }
  }
}
```

---

## 6. Dual UX: Standalone CLI + Universal Agent Skill

1. **Direct Terminal Commands (`sf`):**
   - `sf doctor` — Smoke-tests configured CLIs in `smartflows.json` (checks binary path, auth health, and headless flag compatibility).
   - `sf new <slug> [--brief "..."] [--tier quick|standard|airtight]` — Scaffolds `tasks/<slug>/00-task-brief.md` + `status.json`.
   - `sf plan <slug>` — Runs Stages 1–4; exits `0` when ready or `42` (`PAUSED_FOR_HUMAN`) at HITL Gates #1 / #2.
   - `sf approve <slug>` — Records human sign-off on `01-clarifications.md` or `02-master-plan.md`.
   - `sf decompose <slug>` — Runs Stage 5 (`dag/task-graph.json` + `dag/task-01..N.md`) and validates DAG acyclicity + `ownedPaths` disjointness.
   - `sf build <slug>` — Runs Stages 6–7 across parallel git worktrees with deterministic test gates + cross-family adversarial code review.
   - `sf run <slug>` — Advances automatically through the pipeline until the next HITL gate or completion (`sf resume <slug>` continues after approval or interruption).
   - `sf status [slug]` — Prints current stage, active child agent PIDs, elapsed time, and pending HITL actions.

2. **Universal Agent Skill (`.agents/skills/smartflows/SKILL.md`):**
   - Installable globally (`~/.agents/skills/smartflows/`) or per-repo so `agy`, `claude`, `gemini`, `codex`, and `opencode` all discover it automatically.
   - **Strict Anti-Drift Contract:** The skill instructs the host agent *never* to ad-hoc orchestrate peer CLIs manually; instead, the host agent calls `sf run <slug>`, intercepts exit code `42` (`PAUSED_FOR_HUMAN`), presents `01-clarifications.md` or `02-decision-summary.md` directly to the user in the interactive conversation, writes the user's answers/edits back to the markdown files, calls `sf approve <slug>`, and resumes `sf run <slug>`.

---

## 7. Proposed Repository Structure & Phased Implementation Roadmap

### 7.1 SmartFlows Source Layout
Built on **Node.js v24 + TypeScript** (using minimal dependencies: `zod` for config/DAG schema validation, `commander` or `citty` for CLI parsing, and `vitest` for tests):

```text
smartflows/
├── package.json
├── tsconfig.json
├── smartflows.example.json
├── schemas/
│   ├── smartflows.schema.json
│   └── task-graph.schema.json
├── src/
│   ├── cli.ts                        # Entrypoint (`sf` commands & exit codes)
│   ├── config.ts                     # Zod schema validation & tier resolution
│   ├── state.ts                      # Atomic status.json transitions & SHA-256 artifact tracking
│   ├── runner/
│   │   ├── adapter.ts                # Subprocess spawner, env sanitization, stdin/file I/O, timeouts
│   │   └── doctor.ts                 # CLI capability & auth health probes
│   ├── stages/
│   │   ├── s1-recon.ts               # Ambiguity check & HITL Gate #1
│   │   ├── s2-blind-plan.ts          # Read-only snapshot + temp-buffered blind parallel drafting
│   │   ├── s3-cross-review.ts        # 4-part cross-pollination & codebase fact-check
│   │   ├── s4-synthesize.ts          # Master plan + 1-page decision summary + bounded sign-off
│   │   ├── s5-decompose.ts           # Task DAG generation + Wave 0 contract & file-overlap serializer
│   │   ├── s6-execute-waves.ts       # Git worktree lifecycle, test loop, cross-family diff verifier
│   │   └── s7-walkthrough.ts         # Acceptance scenario verification & PR walkthrough
│   └── prompts/                      # Versioned prompt templates & output rubrics
├── skills/
│   └── smartflows/
│       └── SKILL.md                  # Universal Agent Skill wrapper
└── test/
    ├── fixtures/mock-agent-cli.mjs   # Deterministic fake CLI for fast, zero-token integration tests
    ├── blind-isolation.test.ts
    ├── dag-serializer.test.ts
    └── worktree-pipeline.test.ts
```

### 7.2 Phased Delivery Milestones

- **Milestone 1 — Core Runner, `sf doctor`, & Blind Multi-Model Planning Engine (Stages 0–4):**
  - Deliver `smartflows.json` loader, subprocess adapter (`claude`, `gemini`, `codex`, `agy`, `opencode`) with `env` sanitization & `stdin` prompt delivery, `sf doctor`, temp-buffered blind drafting, 4-part cross-review, `02-master-plan.md` + `02-decision-summary.md` synthesis, HITL Gates #1 & #2, and mock-CLI integration tests.
  - *Immediate value:* Completely automates your multi-model planning & cross-review loop on any repo right away.
- **Milestone 2 — Universal Agent Skill (`skills/smartflows/SKILL.md`):**
  - Wire interactive HITL Gate #1/#2 handling inside `agy`, `claude`, `gemini`, `codex`, and `opencode`, plus global symlink/install helper (`sf skill install`).
- **Milestone 3 — DAG Decomposer & Git Worktree Execution Engine (Stages 5–7):**
  - Deliver `task-graph.json` schema + `ownedPaths` overlap serializer, `.smartflows/worktrees/` manager, deterministic lint/typecheck/test retry loop, cross-family adversarial diff verifier, Circuit-Breaker HITL escalation, and `final-walkthrough.md` generator.
- **Milestone 4 — Ergonomics & Issue/PR Integrations:**
  - Live `sf watch` terminal dashboard, cost/duration telemetry summary per task, `gh issue` intake (`sf new --from-issue 123`), and `gh pr create` integration at HITL Gate #3.
