# Plan Suggestion 05: Structured Lifecycle Presets with Configurable Sub-Stage Pipelines

- **Author:** Gemini (Antigravity CLI)
- **Date:** 2026-12-21
- **Alternative to:** `01-plan-suggestion-04.md` (keeps Plan 04's subscription-only `cli-agents` v0.3 foundation, JSON-canonical + rendered-Markdown storage, 2–4+ agent unbounded reviews/revisions, and Local-First MVP phasing, while upgrading the workflow architecture so **Implementation and fine-grained review/revision sub-stages** plug in cleanly without over-engineering a free-form DAG language).

---

## 1. Executive Summary & Architectural Verdict

Plan 04 nailed **iterative planning**, **JSON-canonical + rendered-Markdown files**, and **Local-First MVP phasing**, but hardcoded a planning-only state machine (`planning: { ... }`), leaving future **implementation, multi-AI code reviews, and code-revision stages** bolted on outside the core model. On the other extreme, building a completely free-form "any node in any order" DAG engine turns `smartflows.json` into verbose boilerplate and degrades the Web UI into a generic CI log viewer.

**Recommended Path Forward — Option C ("Structured Lifecycle Backbone + Named Presets + Configurable Sub-Stage Lists"):**

1. **Fixed 4-Phase Software Lifecycle Backbone:** Every workflow moves through up to four well-typed macro phases—**`intake` $\rightarrow$ `planning` $\rightarrow$ `decomposition` $\rightarrow$ `implementation`**—each with clear artifact contracts and purpose-built Web UI views (Planning Workbench vs. Worktree Diff & Merge Workbench). Any phase can be toggled on or off per preset (e.g., `implementation.enabled: false` in the MVP `plan-standard` preset; `planning.enabled: false` in a future `quick-fix` preset).
2. **Fine-Grained Configurable Sub-Stages *Inside* Each Phase:** Within `planning` and `implementation` (both `perTask` worktrees and final `integration`), you can configure **any number of ordered review, deterministic check, revision, and human-workbench sub-stages**—e.g., chaining a *Correctness Review + Revise* pass, a *Security & Edge-Case Multi-AI Review + Revise* pass, and a *Final Cross-Family Sign-Off*—while keeping unbounded on-demand iterations (with or without extra human notes) at every Workbench gate.
3. **Built-In Presets with Minimal Overrides:** Out of the box, users pick a preset (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`) in 5 lines of JSON or a UI dropdown, and only customize `subStages[]` when they want extra review/revision passes or specialized reviewer prompts.
4. **Zero-Rewrite MVP-to-Implementation Seam:** In **Phase 1 (Local MVP)**, we build the Phase/Sub-Stage Runner, target-agnostic Review + Ledger engine, and Planning + Decomposition handlers (`plan-standard` / `plan-deep` presets). In **Phase 3**, turning on `implementation` simply registers worktree `write` and `command-check` sub-stage handlers onto the **exact same engine, schemas, ledger verifier, and Web UI**.

---

## 2. Trade-Off Analysis: Three Ways to Model Workflows

| Dimension | **Option A: Hardcoded Pipeline + Numeric Knobs** *(Plan 04 as written)* | **Option B: Fully Free-Form Stage DAG** *(Arbitrary `stages[]` graph, mini-Archon/Actions)* | **Option C: Structured Phases + Presets + Configurable Sub-Stages** *(Recommended — Plan 05)* |
|---|---|---|---|
| **Core idea** | Fixed TypeScript state machine (`Suggestions -> Cross-Review -> Master -> Split`), plus a separate fixed build loop later. Only counts & agent IDs vary. | Every step is an abstract node (`generate`, `review`, `revise`, `check`, `fanout`, `gate`) wired in any user-defined graph. | Fixed 4-phase lifecycle (`intake`, `planning`, `decomposition`, `implementation`), shipped with **Presets**, where `planning` and `implementation` each accept an ordered list of typed **sub-stages**. |
| **Out-of-the-box config simplicity** | **Excellent** (~15 lines; flat settings). | **Poor** (50–100 lines of node wiring per workflow; easy to misconfigure producer/consumer schemas). | **Excellent** (~10 lines using `"preset": "plan-standard"`, with optional per-phase `subStages` overrides only where needed). |
| **Fine-grained control over review & revision stages** | **Weak.** Adding a 2nd specialized review stage (e.g., Security review after Logic review + fix) requires editing engine & UI source code. | **Maximum.** Any topology can be expressed. | **High where it actually matters.** Add/reorder any number of AI review passes (with custom rubrics/agents), test checks, revision loops, and human gates inside `planning`, `perTask` implementation, or `integration`. |
| **Adding Implementation later without rewrites** | **Awkward.** Requires a second parallel state machine, new `smartflows.json` top-level blocks, and separate UI gate logic. | **Supported**, if you pay the full abstraction tax upfront in M2. | **Seamless.** `implementation` phase schema, target-agnostic `Finding[]` / `LedgerEntry[]`, and `PLAN_INVALIDATED` phase jump-backs are defined once; worktree handlers plug in cleanly in Phase 3. |
| **Web UI & Workbench quality** | **Great for planning**, bolted-on later for code. | **Mediocre.** Generic node graphs lead to generic log/JSON viewers; building a visual DAG editor is a major scope trap. | **Best of both worlds.** Dedicated **Planning Workbench** (side-by-side markdown/plan diffs) and **Implementation Workbench** (git diffs, test badges, per-file review findings), plus clean card-based sub-stage settings (no node-graph canvas needed). |
| **Domain safety & code-enforced invariants** | **Strong** (hardcoded in TS). | **Fragile** (easy for users to wire a `write` step outside a worktree or drop Wave-0 contract locking). | **Strong.** Phase boundaries guarantee blind isolation in `planning`, DAG/`ownedPaths` validation in `decomposition`, and git-worktree + sandbox isolation in `implementation`. |
| **MVP build effort (Phase 1)** | **Lowest** (`1.0×` baseline). | **High** (`~1.7–2.0×`; custom graph validator, cross-node ref resolver, dynamic schema typing). | **Low-Moderate** (`~1.15×` over Plan 04; clean phase loop + pluggable sub-stage registry). |

### Why Option C Wins
In software development, the **macro order of artifacts** is stable (`Brief` $\rightarrow$ `Approved Master Plan` $\rightarrow$ `Task DAG` $\rightarrow$ `Implemented & Verified Branch`), so making users wire those macro transitions by hand (Option B) adds complexity with zero practical upside. Conversely, **how thoroughly you generate, review, test, and revise *within* planning and *within* implementation** varies constantly by project and risk level—which is exactly where Option A feels boxed-in and Option C gives full sub-stage configurability backed by one-line presets.

---

## 3. How Option C Works: Phases, Presets, and Sub-Stages

### 3.1 The 4 Macro Lifecycle Phases

```
┌──────────────────┐    ┌──────────────────────────┐    ┌─────────────────────┐    ┌──────────────────────────────┐
│ Phase 1: INTAKE  │───►│ Phase 2: PLANNING        │───►│ Phase 3: DECOMPOSE  │───►│ Phase 4: IMPLEMENTATION      │
│ (optional)       │    │ (optional in quick-fix)  │    │ (optional if 1 task)│    │ (enabled in Phase 3 rollout) │
├──────────────────┤    ├──────────────────────────┤    ├─────────────────────┤    ├──────────────────────────────┤
│ • Repo + ffmpeg  │    │ Configurable subStages:  │    │ • Generate & check  │    │ A. perTask subStages         │
│   media inventory│    │ • Blind suggestions(2-4+)│    │   03-task-graph.json│    │    (isolated git worktrees): │
│ • Optional       │    │ • Cross-reviews (1..N)   │    │ • Wave-0 contracts  │    │    • implement               │
│   clarify Q&A    │    │ • Planning Workbench     │    │ • Auto-serialize    │    │    • check (lint/type/test)  │
│                  │    │ • Synthesize + Ledger    │    │   overlapping       │    │    • review Pass 1..K +      │
│                  │    │ • Review/Revise Pass 1..K│    │   ownedPaths        │    │      revise loops + ledger   │
│                  │    │ • Approval Workbench     │    │ • Optional DAG gate │    │ B. integration subStages:    │
│                  │    │                          │    │                     │    │    • full test suite         │
│                  │    │        ▲                 │    │                     │    │    • holistic branch reviews │
│                  │    │        └─────────────────┼────┼─────────────────────┼────┤    • final revise            │
│                  │    │     PLAN_INVALIDATED     │    │                     │    │    • Merge Workbench         │
└──────────────────┘    └──────────────────────────┘    └─────────────────────┘    └──────────────────────────────┘
```

### 3.2 Reusable Sub-Stage Types Within `planning` and `implementation`

Each phase restricts its `subStages[]` to valid, type-safe operations for that phase while sharing the same core runner, event stream, and review/ledger engine:

| Sub-Stage Type | Used In | Execution Substrate | Configurable Knobs |
|---|---|---|---|
| **`suggestions`** | `planning` | `read-only` (detached worktree snapshot) | `agents` (default 2; supports 3, 4+), `blind: true \| false`. Atomically emits `01-plan-suggestion-01..0N`. |
| **`implement`** | `implementation.perTask` | `write` (isolated task git worktree + sandbox) | `agent` (or round-robin `builderAgents`), `enforceOwnedPaths: true`. Commits changes in task worktree and records structured implementation summary. |
| **`checks`** | `implementation` (`perTask` & `integration`) | Deterministic shell commands in worktree (0 LLM tokens) | `commands: string[]` (`typecheck`, `lint`, `test`), `autoFix`: `{ enabled: true, defaultRounds: 2, agent: "same-as-implementer" }`. |
| **`ai-review`** | `planning`, `implementation` (`perTask` & `integration`) | `read-only` over target artifact **or** git diff + worktree | `id` (e.g., `"cross-review"`, `"security-review"`, `"arch-review"`), `agents` or `policy` (`"different-family"` \| `"all-peers"`), `reviewsPerTarget` (`1..N`), `rubric` / `focusPrompt`, optional `autoRevise`: `{ defaultRounds: 1..N, requireLedger: true }`. |
| **`synthesize`** | `planning` | `read-only` (JSON $\rightarrow$ rendered `.md`) | `agent`, `requireLedger: true` (TypeScript 100% check against all active `mustAdopt` & `BLOCKER`/`MAJOR` IDs). |
| **`revise`** | `planning`, `implementation` | `read-only` (Master Plan) **or** `write` (worktree code) | Standalone or paired with `ai-review` / `checks`. Resolves open `BLOCKER`/`MAJOR` findings + human notes, enforces resolution ledger, and re-runs preceding `checks` automatically in code mode. |
| **`workbench`** | Any boundary | Human interactive pause (Web UI / CLI / `SKILL.md`) | `requireApproval?: boolean`. **Never hard-caps iterations:** human can trigger extra suggestions, extra `ai-review` passes, or extra `revise` passes **with or without extra notes**, or escalate `PLAN_INVALIDATED` back to `planning`. |

### 3.3 Built-In Presets (Zero-Boilerplate Defaults, Full Override Power)

SmartFlows ships four built-in presets selectable per repo (`defaultPreset`) or per task (`smartflows new <slug> --preset ...` / Web UI dropdown):

1. **`plan-standard` *(Phase 1 MVP default)*:**
   - `intake` (inventory + conditional clarify) $\rightarrow$ `planning` (2 agents blind suggestions $\rightarrow$ 1 cross-family review per plan $\rightarrow$ **Workbench** $\rightarrow$ synthesize Master Plan + ledger $\rightarrow$ 1 cross-family rubric review/revise round $\rightarrow$ **Approval Workbench**) $\rightarrow$ `decomposition` (split into `03-task-graph.json` + `tasks/NN-*.md`). `implementation.enabled: false`.
2. **`plan-deep` *(3–4 agents, multi-pass review)*:**
   - Same as `plan-standard`, pre-configured for 3 or 4 agents, `reviewsPerTarget: "all-peers"` (or `2`), and 2 sequential Master Plan review passes (Rubric completeness + Adversarial red-team).
3. **`full-factory` *(Unlocked in Phase 3)*:**
   - Runs `plan-standard` (or `plan-deep`), then `implementation`:
     - **`perTask.subStages`:** `implement` $\rightarrow$ `checks` (`typecheck`, `lint`, `test` with up to 2 auto-fix retries) $\rightarrow$ `ai-review: "correctness-and-spec"` (`different-family`, 1 auto-revise + recheck round with code-review ledger) $\rightarrow$ `ai-review: "security-and-edge-cases"` (optional 2nd reviewer family, 1 auto-revise + recheck round).
     - **`integration.subStages`:** `checks` (full test suite on `feat/<slug>`) $\rightarrow$ `ai-review: "holistic-branch-review"` (2 cross-family agents) $\rightarrow$ `revise` (if needed) $\rightarrow$ `workbench` (**Merge Gate**).
4. **`quick-build` *(Unlocked in Phase 3 for small, well-defined tasks)*:**
   - Skips multi-agent plan suggestions (`planning.enabled: false`, `decomposition.enabled: false`); runs `intake` $\rightarrow$ single-worktree `implementation` (`implement` $\rightarrow$ `checks` $\rightarrow$ 2-agent `ai-review` + `revise` $\rightarrow$ `workbench` Merge Gate).

### 3.4 How `smartflows.json` Looks (Clean Presets + Fine-Grained Sub-Stage Customization)

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "tasksDir": "tasks",
  "defaultPreset": "plan-standard",
  "agents": {
    "claude-opus": { "provider": "claude-code", "model": "opus",                     "family": "anthropic", "effort": "high" },
    "agy-gemini":  { "provider": "antigravity", "model": "gemini-3.1-pro",           "family": "google",    "effort": "high" },
    "codex":       { "provider": "codex",       "model": "gpt-5.3-codex",            "family": "openai",    "effort": "high" },
    "opencode-go": { "provider": "opencode",    "model": "opencode-go/<model-id>",   "family": "other",     "requireSubscriptionAuth": true }
  },
  "defaultAgents": ["claude-opus", "agy-gemini"],
  "fallbacks": {
    "codex": ["agy-gemini", "claude-opus"],
    "agy-gemini": ["codex", "claude-opus"],
    "claude-opus": ["agy-gemini", "codex"]
  },
  "presets": {
    "my-strict-factory": {
      "extends": "full-factory",
      "planning": {
        "agents": ["claude-opus", "agy-gemini", "codex"],
        "subStages": [
          { "id": "drafts",        "type": "suggestions", "blind": true },
          { "id": "peer-reviews",  "type": "ai-review",   "reviewsPerTarget": 2, "policy": "different-family" },
          { "id": "plan-bench",    "type": "workbench" },
          { "id": "master",        "type": "synthesize",  "agent": "claude-opus", "requireLedger": true },
          { "id": "rubric-pass",   "type": "ai-review",   "policy": "different-family", "rubric": "builtin:plan-sufficiency", "autoRevise": { "defaultRounds": 1 } },
          { "id": "security-pass", "type": "ai-review",   "agents": ["agy-gemini"],     "rubric": "prompts/security-review.md", "autoRevise": { "defaultRounds": 1 } },
          { "id": "approve-plan",  "type": "workbench",   "requireApproval": true }
        ]
      },
      "implementation": {
        "enabled": true,
        "builderAgents": ["codex", "claude-opus"],
        "perTask": {
          "subStages": [
            { "id": "code",          "type": "implement" },
            { "id": "verify",        "type": "checks",    "commands": ["pnpm typecheck", "pnpm lint", "pnpm test"], "autoFix": { "defaultRounds": 2 } },
            { "id": "spec-review",   "type": "ai-review", "policy": "different-family", "rubric": "builtin:code-spec-compliance", "autoRevise": { "defaultRounds": 1, "requireLedger": true } },
            { "id": "adversarial",   "type": "ai-review", "agents": ["claude-opus", "agy-gemini"], "rubric": "builtin:code-bugs-and-security", "autoRevise": { "defaultRounds": 1, "requireLedger": true } }
          ]
        },
        "integration": {
          "subStages": [
            { "id": "full-suite",    "type": "checks",    "commands": ["pnpm build", "pnpm test"] },
            { "id": "branch-review", "type": "ai-review", "policy": "different-family", "reviewsPerTarget": 2, "autoRevise": { "defaultRounds": 1 } },
            { "id": "merge-bench",   "type": "workbench", "requireApproval": true }
          ]
        }
      }
    }
  },
  "concurrency": { "claude-code": 2, "antigravity": 2, "codex": 1, "opencode": 1 },
  "safety": { "stepTimeoutMinutes": 20, "batchPauseAfterMinutes": 90, "commitIntermediateArtifacts": true },
  "server": { "host": "127.0.0.1", "port": 4317 }
}
```

> **Notice two properties of this config:**
> 1. If you *don't* define custom `presets`, `smartflows.json` is just `agents` + `"defaultPreset": "plan-standard"` + `"defaultAgents": ["claude-opus", "agy-gemini"]` (easily bumped to 3 or 4 agents).
> 2. When you *do* want fine-grained control, you can chain **any number of `ai-review`, `checks`, `revise`, and `workbench` sub-stages** inside `planning`, `implementation.perTask`, and `implementation.integration`, and every `defaultRounds` count is purely an unattended batch default—never a hard cap on human-triggered reviews or revisions.

---

## 4. Target-Agnostic JSON-Canonical + Rendered-Markdown Storage

To make Phase 3 (`implementation`) plug in with zero schema breaking changes, `tasks/<slug>/` uses **one unified review & ledger data model** across both **Plans** and **Code**:

```text
tasks/<slug>/
├── 00-task-brief.md                        # Human input brief
├── 00-notes.md                             # Chronological human extra-notes / revision instructions
├── 01-plan-suggestion-01..NN.md            # Rendered from data/01-plan-suggestion-XX.json
├── 01-plan-suggestion-XX-review-01..MM.md  # Rendered from data/01-plan-suggestion-XX-review-YY.json
├── 02-master-plan.md                       # Rendered latest Master Plan (DRAFT / APPROVED)
├── 02-decision-summary.md                  # 1-page human digest traced to finding & note IDs
├── 02-ledger.md                            # Rendered planning adoption/rejection ledger
├── tasks/                                  # Rendered from data/03-task-graph.json
│   ├── 01-contracts.md
│   └── 02-feature-a.md
├── implementation/                         # (Created when Phase 4 Implementation runs)
│   ├── task-01-walkthrough.md              # Rendered summary, checks, code-review ledger for task-01
│   └── integration-walkthrough.md          # Final PR summary, verification matrix & residual risks
├── data/                                   # COMMITTED canonical JSON (Zod-validated)
│   ├── manifest.json                       # Active preset, phase cursor, sub-stage history, MD SHA-256 hashes
│   ├── 00-context.json                     # Repo inventory + media metadata
│   ├── 00-clarifications.json              # Optional clarify Q&A
│   ├── 00-notes.json                       # Human extra-notes attached at any planning or build workbench
│   ├── 01-plan-suggestion-XX.json
│   ├── 01-plan-suggestion-XX-review-YY.json
│   ├── 02-master-plan.json                 # Master Plan sections + ledger[] + decisions[] + revision
│   ├── 02-master-plan-history/v1..RR.json
│   ├── 02-master-plan-review-YY.json
│   ├── 03-task-graph.json                  # Validated DAG (dependsOn, ownedPaths, verifyCmd, wave)
│   └── 04-implementation/                  # (Phase 3 rollout — reserved cleanly in manifest schema now)
│       ├── task-01/
│       │   ├── build-r1..RN.json           # Commit SHA, changedFiles[], ownedPathsCheck, builder notes
│       │   ├── checks-r1..RN.json          # Exit codes & stderr excerpts for typecheck/lint/test
│       │   ├── review-<subStageId>-YY.json # Same Finding[] schema, anchored to {file, lineRange}!
│       │   └── ledger.json                 # Deterministic check: every BLOCKER/MAJOR fixed or escalated
│       └── integration/
│           ├── checks-r1..RN.json
│           └── review-<subStageId>-YY.json
└── .smartflows/                            # GITIGNORED volatile machine state
    ├── runtime.json                        # Active PIDs/PGIDs, lock status, live sub-stage cursor, timings
    ├── assets/                             # ffmpeg/ffprobe extracted frames
    ├── worktrees/                          # (Phase 3) Isolated git worktrees per task + integration branch
    └── logs/                               # Full prompts and raw NDJSON CLI transcripts
```

### 4.1 The Shared `ReviewArtifact` & `ResolutionLedger` Seam (Why Docs and Code Share 80% of the Engine)

- **`Finding` schema (shared by Plan Reviews and Code Reviews):**
  - Common fields: `id` (`"S01-R01-F1"` or `"T02-SPEC-R01-F1"`), `severity` (`"BLOCKER" | "MAJOR" | "MODERATE" | "MINOR"`), `category`, `title`, `evidence`, `suggestedFix`.
  - Target anchor union: `{ kind: "plan_section"; planId: string; section: string }` **or** `{ kind: "code_location"; file: string; startLine?: number; endLine?: number }`.
- **`LedgerVerifier` (100% deterministic TypeScript check before advancing):**
  - **In Planning (`02-master-plan.json`):** Every `mustAdopt` idea and `BLOCKER`/`MAJOR` finding across active reviews must have a `ledger[]` entry (`"adopted" | "rejected" | "superseded_by_human_note"`) citing the target section or rejection rationale.
  - **In Implementation (`04-implementation/<task>/ledger.json`):** Every `BLOCKER`/`MAJOR` code-review finding must have a `ledger[]` entry (`"fixed"` with commit/file/test citation, `"rejected_false_positive"` escalated to next cross-family check or human gate, or `"plan_invalidated"` triggering a structured jump back to the Planning Workbench!).

---

## 5. Three-Layer Technical Design (Retaining All Hardening from Plan 04 & Review 03)

### 5.1 Layer 1: `@iserter/cli-agents` v0.3 (Subscriptions Only, Read-Only & Sandboxed Write Modes)

All eight hardening items (**L1–L8**) from Plan 04 carry over intact, with `mode` cleanly supporting both Phase 1 (`read-only`) and Phase 3 (`write`):
- **L1 (`mode: 'read-only' | 'write'`):**
  - `'read-only'` (used for **all** `intake`, `planning`, `decomposition`, and `ai-review` sub-stages, even during Phase 3 code reviews!): `claude --permission-mode plan --strict-mcp-config --allowedTools Read,Glob,Grep` (no `WebFetch`/`Bash`), `agy --mode plan --no-server --disable-slash-commands --sandbox`, `codex exec --sandbox read-only --ephemeral`, `opencode run --standalone --archived` with explicit non-interactive deny-list (`edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, and `*.env* -> deny`).
  - `'write'` (used **only** for `implement` and code-`revise` sub-stages inside an isolated task `git worktree` in Phase 3): `cwd` locked to the task worktree + OS/VM sandbox wrapper (Codex `workspace-write`, Claude/Antigravity/OpenCode inside macOS Seatbelt / **[Tart](https://github.com/cirruslabs/tart)** VM / Linux Docker or Bubblewrap with restricted network and zero host secrets).
- **L2–L8:** Strict env allowlist stripping `*_API_KEY` & `CLAUDE_CODE_*` (**L2**); zero-token subscription auth checks via `claude auth status --json`, `agy login --status`, `codex login status`, and OpenCode subscription-provider check (**L3**); `AntigravityProvider` error/timeout/quota fix + `provider-not-authenticated` across all 4 CLIs + uniform `CliRunResult.text` (**L4**); Zod schema validation + 1 repair retry (**L5**); `0700` `mkdtemp` + `-pgid` process-group termination + per-run handles (**L6**); reported model + family tracking (**L7**); cross-process OS lockfiles (`~/.smartflows/locks/<provider>.lock`) protecting `$CODEX_HOME/auth.json` and per-provider concurrency (**L8**).

### 5.2 Layer 2: `smartflows` Phase & Sub-Stage Engine + CLI + `SKILL.md`

- **Pluggable Sub-Stage Registry:**
  - `PhaseRunner` iterates through active phases (`intake` $\rightarrow$ `planning` $\rightarrow$ `decomposition` $\rightarrow$ `implementation`) and dispatches each configured entry in `subStages[]` to a registered `SubStageHandler`.
  - **Phase 1 MVP ships 5 handlers:** `InventoryAndClarifyHandler`, `PlanSuggestionsHandler`, `AiReviewHandler` (plan target), `MasterSynthesizeAndReviseHandler`, `DecomposeTasksHandler`, plus `WorkbenchPauseHandler`.
  - **Phase 3 adds 3 handlers to the same registry:** `WorktreeImplementHandler`, `DeterministicChecksHandler`, and `WorktreeCodeReviseHandler` (plus `code_location` diff context in `AiReviewHandler` and `WaveScheduler` over `03-task-graph.json`).
- **Unbounded Human Steering Commands (Work Identically at Planning & Implementation Workbenches):**
  - `smartflows doctor` | `smartflows new <slug> [--preset ...]` | `smartflows run <slug>` (runs active preset until next `workbench` pause; exits `42` in standalone CLI or updates `smartflows serve`).
  - `smartflows suggest <slug> [--agents ...] [--notes "..."] [--blind] [--auto-review]` — adds new plan suggestion(s) `01..NN` at any time.
  - `smartflows review <slug> --target <suggestion-XX|master|task-XX|integration> [--rubric ...] [--agents ...] [--notes "..."]` — runs additional AI review pass(es) on any plan or worktree diff at any time.
  - `smartflows revise <slug> --target <master|task-XX|integration> [--agent ...] [--notes "..."] [--review-rounds N]` — synthesizes/revises the Master Plan (or revises task/integration code in Phase 3), with or without extra human notes.
  - `smartflows approve <slug>` — approves the current `workbench` gate (reconciling direct human `.md` edits via `manifest.json` SHA-256 hashes) and advances to the next sub-stage or phase.

### 5.3 Layer 3: `smartflows serve` + Web UI

- **Localhost Security from Day 1:** Binds `127.0.0.1:4317`, exchanges `~/.smartflows/server.token` (`0600`) for an `HttpOnly; SameSite=Strict` cookie (native `EventSource` SSE support without URL token leaks), and validates `Host`/`Origin` headers to prevent browser CSRF and DNS rebinding.
- **Preset & Sub-Stage Visual Configurator (No Complex Node-Graph Canvas Needed):**
  - In **Settings** (and per-task launch override), users pick a **Preset** (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`, or custom) and see the 4 lifecycle phases as clean vertical columns with **reorderable/toggleable Sub-Stage cards** (e.g., click *"+ Add AI Review Sub-Stage"*, pick agents/policy, pick rubric, set default auto-revise rounds).
- **Phase-Specific Workbench Views Sharing One Action Bar:**
  - During **Planning**, the Workbench displays side-by-side rendered Markdown plans, version diffs, and the interactive Adoption Ledger.
  - During **Implementation** (Phase 3), the same Workbench shell switches its center pane to a **Worktree Diff, Test Output & Code-Review Findings** viewer—while keeping the exact same bottom Steering Bar (*+ Add Review*, *Revise with/without Extra Notes*, *Escalate to Plan Revision*, *Approve & Advance*).

---

## 6. Phased Rollout Roadmap

### Phase 1 — Local MVP (Mac CLI + Sub-Stage Engine + Planning Workbench UI)
- **M0 — Prove the Process & Schemas Locally (Days):**
  - Ship minimal `cli-agents` v0.3 safety slice (`mode: 'read-only'`, env allowlist stripping `*_API_KEY`/`CLAUDE_CODE_*`, `AntigravityProvider` error/timeout fix, uniform `CliRunResult.text`, Zod validation/repair).
  - Backtest `plan-standard` (2 agents) vs. `plan-deep` (3 agents) on 2–3 historical tasks with known gaps (including breakout-video with `ffmpeg` frame extraction into `.smartflows/assets/`).
- **M1 — Complete `@iserter/cli-agents` v0.3:**
  - Subscription auth probes (`claude auth status --json`, `agy login --status`, `codex login status`, OpenCode subscription check), `0700` `mkdtemp`, `-pgid` process-group tree kills, reported model/family metadata, and cross-process OS lockfiles (`~/.smartflows/locks/<provider>.lock`).
- **M2 — `smartflows` Phase/Sub-Stage Engine, CLI & `SKILL.md`:**
  - Implement `WorkflowPreset` loader (`extends` + `subStages[]`), `data/*.json` schemas + deterministic `.md` renderers, detached read-only worktree snapshots, 2–4+ agent planning & cross-review handlers, TypeScript `LedgerVerifier`, unbounded `suggest` / `review` / `revise` / `approve` commands, and `SKILL.md` (`--detach` / `wait`).
- **M3 — Local `smartflows serve` + Web UI:**
  - Single-process server (`127.0.0.1:4317`, cookie auth + `Host`/`Origin` checks, PGID crash recovery) + 5-screen React SPA with the **Planning Workbench** and card-based **Preset / Sub-Stage Configurator**.

### Phase 2 — Always-On Dev Server & GitHub Automation
- **M4A — Linux Dev Server (`systemd` + Tailscale):** Validate unattended headless credential persistence and surface token-expiry alerts in the Inbox.
- **M4B — GitHub Issue/PR Integration:**
  - **Default:** Built-in outbound **`gh` REST `ETag` poller** inside `smartflows serve` (0 rate-limit cost on `304 Not Modified`, zero target-repo workflow files, zero open ports, `allowedActors` ToS guard, Draft PR / issue comment gate links).
  - **Optional Actions Router:** **[RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner)** routing `Mac (when awake) -> dev server` with cloud fallback **disabled**, calling `smartflows trigger` on the host's `smartflows serve` (and later providing isolated Linux VMs for Phase 3 test verification).

### Phase 3 — Implementation Phase & Configurable Code-Review/Revision Sub-Stages
- **M5 — Plug Worktree Implementation Handlers into Phase 4:**
  - Enable `implementation` in presets (`full-factory`, `quick-build`): wave scheduler over `03-task-graph.json` (Wave-0 contract task first), isolated `.smartflows/worktrees/`, post-build diff-vs-`ownedPaths` + hot-file checks, `DeterministicChecksHandler` (`typecheck`/`lint`/`test` auto-fix loop), multi-stage `AiReviewHandler` + `WorktreeCodeReviseHandler` with code-review `LedgerVerifier`, `PLAN_INVALIDATED` jump-back to Phase 2 Planning, OS/VM builder sandboxes (**[Tart](https://github.com/cirruslabs/tart)** / Docker / Bubblewrap / RelayRunner VMs), and the UI Diff & Merge Workbench.

---

## 7. How Plan 04 and Plan 05 Compare (Decision Summary for Human)

| Question | Plan Suggestion 04 | Plan Suggestion 05 *(Recommended)* |
|---|---|---|
| **Subscriptions, `cli-agents` v0.3, `data/*.json` + `*.md`, 2–4+ agents, unbounded reviews/revisions with optional notes, Local MVP $\rightarrow$ Phase 2 GitHub** | Identical | Identical |
| **How workflows are configured** | Fixed `"planning"` config block (`initialSuggestions`, `reviewsPerSuggestion`, `masterReviewRounds`). | **Named Presets** (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`) over a **4-Phase backbone** with customizable **`subStages[]`** inside `planning` and `implementation`. |
| **Multiple distinct AI review & revision stages** (e.g., *Spec Review + Fix* $\rightarrow$ *Security Review + Fix* $\rightarrow$ *Final Sign-Off*) | Requires engine code changes beyond 1 rubric loop. | Supported natively by adding entries to `planning.subStages`, `implementation.perTask.subStages`, or `implementation.integration.subStages`. |
| **Cost in Phase 1 MVP** | Baseline (`1.0×`). | `~1.15×` (adds preset inheritance + sub-stage handler registry now to avoid refactoring engine, `manifest.json`, and Settings UI in Phase 3). |
