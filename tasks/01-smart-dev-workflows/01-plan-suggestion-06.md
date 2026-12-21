# Plan Suggestion 06: Artifact-Driven Workbench, Configurable Review Passes, Native Markdown + JSON Ledgers

- **Author:** Gemini (Antigravity CLI)
- **Date:** 2026-12-21
- **Synthesizes:** `01-plan-suggestion-01..05.md` and `01-plan-suggestion-01..05-review-01.md`
- **Why Suggestion 06:** Resolves every open finding from Claude's reviews of Plans 04 and 05 while preserving declarative, per-project configurability in `smartflows.json` for multiple review and revision passes (in planning today, and in implementation in Phase 3):
  1. **Artifact-and-hash state, never a fragile pipeline cursor** *(fixes Plan 05 Review `[BLOCKER 1]`)*: Task readiness is computed purely from artifact SHA-256 hashes and ledger invariants, so ad-hoc human commands (`suggest`, `review`, `master`, or direct `.md` edits) never corrupt control flow.
  2. **Native Markdown for long-form plans + canonical `data/*.json` for structured records** *(fixes Plan 04 Review `[MAJOR 2]`)*: Agents write plans in natural, unescaped Markdown (checked for required `##` headings in TypeScript), while reviews, findings, ledgers, decisions, notes, clarifications, and task graphs are Zod-validated JSON in `data/*.json` ($\rightarrow$ engine-rendered `.md`).
  3. **Fixed phase slots + repeatable `reviewPasses[]` arrays + template presets** *(eliminates Plan 05 Review `[MAJOR 2]` & `[MAJOR 3]` while meeting the human's multi-review configurability requirement)*: No `"extends"` inheritance DSL, no heterogeneous stage reordering, and no visual workflow-graph builder in MVP—just unambiguous fixed slots where `masterReviewPasses[]` (and Phase 3 `codeReviewPasses[]` / `integrationReviewPasses[]`) accept `0..N` configured review-and-revision passes.
  4. **Hardened isolation, strict ledger semantics, and per-task locking** *(fixes Plan 04 Review `[MAJOR 1, 3, 4]` & `[MODERATE 5, 6]`, `[MINOR 7, 8]`)*.

---

## 1. Executive Summary

SmartFlows is a local-first, subscription-only AI software factory built in three TypeScript layers:

| Layer | Responsibility | Rollout |
|---|---|---|
| **1. `@iserter/cli-agents` (v0.2 $\rightarrow$ v0.3)** | Spawns unmodified vendor CLIs (`claude`, `agy`, `codex`, `opencode`, plus `fake` for tests) using the developer's existing subscriptions—never raw AI API keys. Enforces `mode: 'read-only' \| 'write'`, strict env allowlisting, zero-token subscription auth checks, uniform `CliRunResult.text`, Zod-validated structured outputs with 1 repair retry, `-pgid` process-tree cleanup, and cross-process provider lockfiles. | **Phase 1 (Local MVP)** |
| **2. `smartflows` Engine, CLI & `SKILL.md`** | Deterministic TypeScript engine over an **artifact-and-hash manifest** (no fragile step cursor). Supports 2 agents by default (configurable to 3, 4+ agents), configurable cross-reviews and `masterReviewPasses[]`, an unbounded **Planning Workbench** (`suggest`, `review`, `master`, `approve`, `split`, `run`—each usable as many times as desired, with or without extra human notes), and forward-compatible `Finding` / `LedgerVerifier` contracts for Phase 3 code builds. | **Phase 1 (Local MVP)** |
| **3. `smartflows serve` + Web UI** | Single-process localhost server (`127.0.0.1:4317`, cookie-authenticated with `Host`/`Origin` validation) + 5-screen React SPA: Inbox/Tasks, Live SSE Run Stream, side-by-side Planning Workbench & Ledger Explorer, Clarify Form, and JSON-Schema Settings editor with preset templates. | **Phase 1 (Local MVP)**; extended to Linux Dev Server + GitHub (`gh` `ETag` poller / **RelayRunner**) in **Phase 2**; Worktree Implementation in **Phase 3** |

---

## 2. Non-Negotiable Invariants

1. **Subscriptions Only, Never AI API Keys:**
   - SmartFlows never calls model HTTP APIs or handles third-party OAuth tokens (Pi remains excluded for vendor ToS compliance; Archon is a design reference only).
   - `cli-agents` strips `*_API_KEY` (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, etc.) from child environments so ambient shell variables never silently trigger pay-per-token billing.
   - `smartflows doctor` blocks runs if any configured agent resolves to an API key instead of an authenticated subscription (`claude auth status --json` checking `authMethod === "claude.ai"`, `agy login --status`, `codex login status`, and `opencode auth list` checked against subscription-backed providers).
2. **Batch Defaults, Zero Iteration Ceilings:**
   - Numbers in `smartflows.json` (`suggestions.count`, `crossReview.reviewsPerSuggestion`, `masterReviewPasses[].defaultReviseRounds`) govern **only how much runs automatically in one unattended batch before pausing for human direction**.
   - Humans can trigger new plan suggestions (`01..NN`), new cross-reviews (`review-01..MM`), new rubrics, or new Master Plan revisions (`v1..RR`) **indefinitely, with or without extra notes**.
3. **Prose in Native Markdown; Counts, Verdicts, Ledgers & Graphs in Canonical JSON:**
   - Long-form prose (`00-task-brief.md`, `01-plan-suggestion-XX.md`, `02-master-plan.md`) lives natively as `.md`—never stuffed inside escaped JSON string fields.
   - Everything code branches on, counts, cross-links, or schedules (`00-context.json`, `00-clarifications.json`, `00-notes.json`, `*-review-*.json`, `02-ledger.json`, `02-decisions.json`, `03-task-graph.json`, `manifest.json`) is Zod-validated JSON under `data/`, with clean `.md` views rendered deterministically by the engine.
4. **Reviews Are Always `read-only` (Both Plan and Code):**
   - Every planning, cross-review, master synthesis, master review, task split, and Phase 3 AI code-review step runs in `mode: 'read-only'` with outbound web-fetch and untrusted MCP tools disabled. Only Phase 3 `implement` and code-`revise` run in `mode: 'write'` inside isolated git worktrees + OS/VM sandboxes.

---

## 3. Workflow & State Model: Artifact-Hash Preconditions, Not a Linear Cursor

### 3.1 Lifecycle Overview

```
  00-task-brief.md
         │
         ▼
  [1] Inventory & Optional Clarify (`smartflows plan` / `run`)
      • Sanitized snapshot + ffmpeg video frames (.smartflows/assets/) + data/00-context.json
      • Optional clarify check (pauses ONLY when questions.length > 0)
         │
         ▼
  [2] Blind Plan Suggestions (Default: 2 agents; configurable to 3, 4+)
      • Concurrent read-only runs in sanitized snapshot (tasks/ stripped!)
      • Heading check in TS; atomically writes 01-plan-suggestion-01..0K.md after ALL finish
         │
         ▼
  [3] Configured Cross-Reviews of Each Suggestion
      • Peer agents (other families first) emit data/01-plan-suggestion-XX-review-YY.json -> .md
      • Batch pauses at the Planning Workbench
         │
         ▼
  ╔══════════════════════════════════════════════════════════════════════════════╗
  ║                    [4] HUMAN PLANNING WORKBENCH (No Limits)                  ║
  ║  • `suggest` : 1..N new plan suggestions (informed or --blind, +/- notes)    ║
  ║  • `review`  : 1..N extra reviews on any suggestion or master (+/- rubric)   ║
  ║  • `master`  : synthesize or revise 02-master-plan.md + 02-ledger.json       ║
  ║                + run configured masterReviewPasses[] (+/- extra notes)       ║
  ║  • Direct edit `02-master-plan.md` in IDE/UI (hash change auto-detected)     ║
  ║  • Mark obsolete suggestions `inactive`                                      ║
  ╚══════════════════════════════════════╤═══════════════════════════════════════╝
                                         │ `smartflows approve` (human sign-off;
                                         │ verifies ledger + pass preconditions)
                                         ▼
  [5] Task DAG Decomposition (`smartflows split`)
      • data/03-task-graph.json + rendered tasks/NN-*.md
      • Wave-0 shared contracts + ownedPaths overlap auto-serialization
                                         │
                                         ▼ (Phase 3 Rollout — same engine & UI)
  [6] Worktree Implementation (`implement` -> `checks` -> `codeReviewPasses[]` -> Merge Gate)
```

### 3.2 Sanitized Snapshots & Honest Cooperative Blindness (Fixes Plan 04 Review `[MAJOR 1]` & `[MODERATE 6]`)

CLI read-only sandboxes (such as `codex exec --sandbox read-only`, verified locally) block filesystem **writes**, not filesystem **reads** outside `cwd`, and git `HEAD` contains previously committed `tasks/<slug>/*` artifacts on re-plans. SmartFlows therefore handles snapshots explicitly:

1. **Working-Tree-Aware Detached Snapshot:**
   - Creates a temporary detached `git worktree` at `HEAD` under `.smartflows/snapshots/<runId>/`.
   - **`--include-working-tree` (default `true` locally, `false` in CI):** Applies uncommitted tracked diffs and untracked non-ignored files *outside* `tasksDir` onto the snapshot so briefs referencing WIP refactors see the developer's live code. `data/00-context.json` records `{ headSha, dirtyPathsApplied: [...] }`, and `plan` prints a notice when dirty files exist.
2. **Task-Folder Scrubbing (Fixes `--blind` Re-Plans):**
   - Immediately **deletes the entire `<snapshot>/<tasksDir>/` directory**, then copies into `<snapshot>/<tasksDir>/<slug>/` **only** the authorized inputs for that specific agent invocation:
     - **Blind run (`--blind` / initial suggestions):** `00-task-brief.md`, `data/00-context.json`, `00-clarifications.md` (if any), and explicitly scoped human notes (`00-notes.md`). Prior suggestions and reviews are **absent** from the snapshot even if committed to `HEAD`.
     - **Informed run (cross-reviews, follow-up suggestions, synthesis):** Adds only the active suggestions, reviews, and notes in scope, recorded in `manifest.json` (`basedOnIds[]`).
3. **Post-Run Read Audit:**
   - Blindness across local paths is **workspace-sanitized and cooperative** (prompts state permitted inputs). After each blind run, the engine scans normalized `cli-agents` `tool-call` events for any path accesses targeting the parent checkout or `<tasksDir>`; if detected, the artifact is flagged `blindnessViolated: true` in `manifest.json` and the UI.

### 3.3 Exact Artifact-Hash Preconditions & Strict Ledger Semantics (Fixes Plan 04 Review `[MAJOR 3]` & Plan 05 Review `[BLOCKER 1]`)

`data/manifest.json` holds **zero stage cursors**. Instead, a pure TypeScript function `evaluateTaskState(manifest, ledger, config)` computes readiness from current artifact SHA-256 hashes:

1. **Which Findings Count (`ActiveRequiredFindings`):**
   - Includes every `mustAdoptIdeas[]` entry and every `BLOCKER` or `MAJOR` entry in `findings[]` from reviews of any suggestion whose `status === "active"`, **plus** every `BLOCKER` or `MAJOR` finding (`blockingIssues[]`) from any Master Plan review (`02-master-plan-review-YY.json`).
   - **Deactivating abandoned branches:** Humans can mark a superseded suggestion `status: "inactive"` (`smartflows archive-suggestion <slug> S01` or UI toggle), removing its findings from the active gate while keeping the files in git history.
   - **Carry-forward & reopening across unlimited revisions:** Once a finding ID is resolved in `data/02-ledger.json`, that ledger entry carries forward automatically into subsequent Master Plan revisions *unless*:
     - a newer review explicitly cites `reopensFindingId: "<id>"`, or
     - its `resolution === "adopted"` names a `targetHeading` that no longer exists in the current `02-master-plan.md`.
2. **Strict Anti-Rubber-Stamp Ledger Verification (`LedgerVerifier` in TypeScript):**
   - Every ID in `ActiveRequiredFindings` must have an un-reopened entry in `data/02-ledger.json` satisfying:
     - `resolution === "adopted"` $\implies$ `targetHeading` **must match an actual parsed `#`/`##`/`###` heading** in the current `02-master-plan.md` (checked in code!), plus a non-empty `summaryOfChange` ($\ge 20$ chars).
     - `resolution === "rejected"` $\implies$ `rationale` must be non-empty ($\ge 40$ chars).
     - `resolution === "superseded_by_human_note"` $\implies$ `noteId` must exist in `data/00-notes.json` with a non-empty explanation.
   - Furthermore, every Master Plan review rubric includes an **Adoption Spot-Check** item instructing the cross-family reviewer to verify that `adopted` ledger claims actually appear in substance under their cited `targetHeading`.
3. **Configurable `masterReviewPasses[]` Freshness (Hash-Bound, Order-Preserving):**
   - Each pass `P` in `config.planning.masterReviewPasses[]` (`0..N` passes) is considered **verified** iff a review `02-master-plan-review-YY.json` exists with `passId === P.id`, `targetSha256 === masterPlan.sha256`, and `approved === true`.
   - Whenever `02-master-plan.md` changes (whether via `smartflows master`, an automated revision round, or a direct human `.md` edit in VS Code) or a new un-ledgered review/note arrives:
     - `masterPlan.sha256` updates,
     - any previous `APPROVED` / `APPROVED_AUTO` status transitions back to `DRAFT` (preserving prior approvals in `approvalHistory[]`), and
     - `evaluateTaskState` immediately reports whether the ledger needs updating and which `masterReviewPasses[]` have not yet verified the new `sha256`.
4. **How `smartflows master` Avoids Prose-in-JSON While Staying `read-only`:**
   - **Step A (Native Markdown Synthesis/Revision):** `synthesis.agent` runs in `mode: 'read-only'` (`stream-json`, no JSON wrapper) and outputs `02-master-plan.md` directly as clean Markdown (`CliRunResult.text`). The engine checks required `##` headings in TypeScript (running 1 repair turn if a heading is missing) and parses the exact heading list `H[]`.
   - **Step B (Structured Ledger & Decisions Extraction):** Using `--resume <sessionId>` where supported (or passing `02-master-plan.md`, `H[]`, and open `ActiveRequiredFindings`), `synthesis.agent` runs with `--json-schema` to output `data/02-ledger.json` and `data/02-decisions.json`. The engine runs `LedgerVerifier` (auto-retrying Step B/A once if any finding ID is missing or cites a non-existent heading) and deterministically renders `02-ledger.md` and `02-decision-summary.md`.
   - **Step C (Configured `masterReviewPasses[]` Loop):** Iterates through each pass `P` in `masterReviewPasses[]` not yet verified on `masterPlan.sha256`. For up to `P.defaultReviseRounds` rounds:
     1. `master_verify(P)`: **read-only**, fresh session, reviewer chosen by `P.reviewers` (cross-family from `synthesis.agent`), using `P.rubric` $\rightarrow$ writes `data/02-master-plan-review-YY.json` (`{ approved, rubricChecks[], blockingIssues[] }`). If `approved === true`, advances immediately to pass `P + 1`.
     2. `master_revise`: if `approved === false` and rounds remain, **`synthesis.agent`** (always the reviser—never the critic!) updates `02-master-plan.md` (Step A) and `02-ledger.json` (Step B, including the new `M-RYY` `blockingIssues[]`), updating `masterPlan.sha256` before re-verifying.

---

## 4. Declarative Presets & Configurable `reviewPasses[]` (Zero DSL Ambiguity)

To satisfy per-project workflow configurability in `smartflows.json` and the Web UI **without** Plan 05's `"extends"` DSL or visual stage-graph builder:

1. **Built-In Presets Are Simple Template Defaults (`"preset": "plan-standard" | "plan-deep"` in Phase 1; `"full-factory" | "quick-build"` added in Phase 3):**
   - No custom `"extends"` inheritance language. A preset simply supplies default objects for `planning` (and in Phase 3, `implementation`).
   - **Exact override rule:** If `smartflows.json` specifies a slot (`planning.suggestions`, `planning.crossReview`, `planning.synthesis`, or `planning.masterReviewPasses`), **that slot replaces the preset's slot as a whole** (arrays replace cleanly; never magic array-merging).
   - **Single source of truth for agent lists:** `planning.suggestions.agents` is the *only* list of default initial planners (default 2 agents; configurable to 3 or 4+ agents).
2. **Unambiguous Repeatable `ReviewPassConfig[]`:**
   - Every entry in `planning.masterReviewPasses[]` has one fixed schema:
     ```ts
     interface ReviewPassConfig {
       id: string;                                  // e.g. "sufficiency", "security"
       rubric: string;                              // "builtin:plan-sufficiency" | "prompts/security.md"
       reviewers: "different-family" | "all-peers" | string[]; // explicit agent IDs or policy
       count?: number;                              // used with "different-family" (default 1)
       defaultReviseRounds: number;                 // 0..N automatic synthesis/builder revisions
     }
     ```
   - Target is **always** `02-master-plan.md` (or in Phase 3 `codeReviewPasses[]`, the task worktree diff; in `integrationReviewPasses[]`, the integration branch diff).
   - Reviser is **always** `planning.synthesis.agent` (or in Phase 3, the task's `builder` agent, which automatically re-runs `implementation.checks` after revising).

### 4.1 `smartflows.json` Specification

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "tasksDir": "tasks",
  "preset": "plan-standard",
  "agents": {
    "claude-opus": { "provider": "claude-code", "model": "opus",                   "family": "anthropic", "effort": "high" },
    "agy-gemini":  { "provider": "antigravity", "model": "gemini-3.1-pro",         "family": "google",    "effort": "high" },
    "codex":       { "provider": "codex",       "model": "gpt-5.3-codex",          "family": "openai",    "effort": "high" },
    "opencode-go": { "provider": "opencode",    "model": "opencode-go/<model-id>", "family": "other",     "requireSubscriptionAuth": true }
  },
  "fallbacks": {
    "codex": ["agy-gemini", "claude-opus"],
    "agy-gemini": ["codex", "claude-opus"],
    "claude-opus": ["agy-gemini", "codex"]
  },
  "planning": {
    "clarify": { "enabled": true, "agent": "claude-opus" },
    "suggestions": {
      "agents": ["claude-opus", "agy-gemini"],
      "blind": true
    },
    "crossReview": {
      "reviewsPerSuggestion": 1,
      "policy": "different-family",
      "rubric": "builtin:cross-review"
    },
    "synthesis": {
      "agent": "claude-opus",
      "decomposerAgent": "claude-opus",
      "allowAutoApproveForSplit": false
    },
    "masterReviewPasses": [
      {
        "id": "sufficiency",
        "rubric": "builtin:plan-sufficiency",
        "reviewers": "different-family",
        "count": 1,
        "defaultReviseRounds": 1
      }
    ]
  },
  "concurrency": { "claude-code": 2, "antigravity": 2, "codex": 1, "opencode": 1 },
  "safety": {
    "stepTimeoutMinutes": 20,
    "batchPauseAfterMinutes": 90,
    "confirmBatchAboveRuns": 6,
    "includeWorkingTreeInSnapshots": true,
    "commitIntermediateArtifacts": true
  },
  "server": { "host": "127.0.0.1", "port": 4317 }
}
```

> **Scaling to 3–4 agents or multiple review passes:** Add `"codex"` and/or `"opencode-go"` to `planning.suggestions.agents`, set `reviewsPerSuggestion` to `1`, `2`, or `"all-peers"`, and append additional objects (e.g., `{ "id": "security", "rubric": "prompts/security.md", "reviewers": ["agy-gemini"], "defaultReviseRounds": 1 }`) to `masterReviewPasses`.
> **Phase 3 Seam:** When Phase 3 lands, an optional `"implementation": { "builder": ..., "checks": ..., "codeReviewPasses": [...], "integrationReviewPasses": [...] }` block uses the exact same `ReviewPassConfig` array schema—no Phase 1 files or UI forms need redesigning.

---

## 5. Filesystem Layout & Forward-Compatible Schemas

```text
tasks/<slug>/
├── 00-task-brief.md                        # Human brief (native Markdown)
├── 00-notes.md                             # Rendered chronological human revision notes
├── 01-plan-suggestion-01..NN.md            # Native Markdown written by planners (checked for ## headings)
├── 01-plan-suggestion-XX-review-01..MM.md  # Rendered by engine from data/*-review-*.json
├── 02-master-plan.md                       # Native Markdown (latest revision; human-editable in IDE or UI)
├── 02-decision-summary.md                  # Rendered 1-page digest traced to finding/decision/note IDs
├── 02-ledger.md                            # Rendered adoption/rejection ledger + architectural decisions
├── 02-master-plan-review-01..MM.md         # Rendered Master Plan rubric/custom review verdicts
├── tasks/                                  # Rendered from data/03-task-graph.json once APPROVED
│   ├── 01-contracts.md
│   └── 02-feature-a.md
├── data/                                   # COMMITTED canonical JSON (2-space formatted, Zod-validated)
│   ├── manifest.json                       # Artifact registry, SHA-256 hashes, lineage, approvalHistory[]
│   ├── 00-context.json                     # Neutral repo map, commands, AGENTS.md rules, snapshot base/dirty state
│   ├── 00-clarifications.json              # Optional clarify multiple-choice Q&A
│   ├── 00-notes.json                       # Human extra-notes / revision instructions (NOTE-01..ZZ)
│   ├── 01-plan-suggestion-XX-review-YY.json
│   ├── 02-ledger.json                      # Active & carried-forward LedgerEntry[]
│   ├── 02-decisions.json                   # Chosen designs & rejected alternatives
│   ├── 02-master-plan-history/             # Snapshots of prior Master Plan revisions (v1.md, v2.md...) for UI diffs
│   ├── 02-master-plan-review-YY.json       # { passId?, targetSha256, approved, rubricChecks[], blockingIssues[] }
│   └── 03-task-graph.json                  # Validated DAG (dependsOn, wave, ownedPaths, verifyCommands, spec)
└── .smartflows/                            # GITIGNORED volatile machine state
    ├── task.lock                           # Per-task exclusive writer lock (PID, startedAt, command)
    ├── runtime.json                        # Active child PGIDs, live run status, timings, quota counters
    ├── staging/                            # Atomic pre-commit buffers for parallel runs
    ├── snapshots/                          # Temporary scrubbed detached worktrees
    ├── assets/                             # Deterministic ffmpeg/ffprobe extracted video frames
    └── logs/                               # Full prompts and raw NDJSON CLI event transcripts
```

### 5.1 Four Forward-Compatible Contracts Built in Phase 1 (Zero Phase-3 Bloat)

1. **Unified `Finding` Schema:**
   - `{ id, category, severity: "BLOCKER" | "MAJOR" | "MODERATE" | "MINOR", title, evidence, suggestedFix, reopensFindingId?, anchor }`
   - `anchor` is a discriminated union: `{ kind: "plan_section"; targetId: string; heading?: string }` (Phase 1) **or** `{ kind: "code_location"; file: string; startLine?: number; endLine?: number }` (Phase 3).
2. **Target-Agnostic `LedgerVerifier`:**
   - Takes `(requiredFindings, ledgerEntries, targetValidator)` where plan resolutions are `"adopted" | "rejected" | "superseded_by_human_note"` (checking `targetHeading` exists in `.md`) and Phase 3 code resolutions are `"fixed" | "rejected_false_positive" | "plan_invalidated"` (checking cited file/test exists or escalating back to Planning).
3. **Named Rubrics (`--rubric <builtin:name | path.md>`):**
   - Supported uniformly on `smartflows review` and inside `ReviewPassConfig.rubric`.
4. **Approval Provenance Record:**
   - `smartflows approve` records `{ status: "APPROVED", approvedBy: "human:<user>", approvedAt, approvedSha256 }`.
   - `--approve-if-clean` records `{ status: "APPROVED_AUTO", approvedBy: "auto:<reviewId>", ... }`. `smartflows split` (and Phase 3 builds) require human `"APPROVED"` unless `planning.synthesis.allowAutoApproveForSplit` is explicitly `true`.

---

## 6. Layer-by-Layer Engineering Details

### 6.1 Layer 1: `@iserter/cli-agents` v0.3 Hardening

| # | Item | Verified Specification (`claude` 2.1.353, `agy` 1.6.1, `codex` 0.169.0, `opencode` 2.5.1) |
|---|---|---|
| **L1** | **`mode: 'read-only' \| 'write'`** | Default `'read-only'`:<br>• **`claude`:** `--permission-mode plan --strict-mcp-config --allowedTools Read,Glob,Grep` (no `--dangerously-skip-permissions`, no `WebFetch`/`Bash`; never `--bare` which disables subscription OAuth).<br>• **`agy`:** `--mode plan --no-server --disable-slash-commands --sandbox` (maps `--effort`; drops v0.2.0's unconditional `--dangerously-skip-permissions`).<br>• **`codex`:** `exec --sandbox read-only --ephemeral` (omits `--ephemeral` only when a `resumeSessionId` follow-up is planned).<br>• **`opencode`:** `run --standalone --archived` + explicit non-interactive permission config setting `edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, and `*.env*` to `deny` (eliminating `.env: ask` headless hangs and `~/.opencode/plan/*` shared writes). |
| **L2** | **Strict Env Allowlist** | Pass only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `TERM`, `TMPDIR`, `SSH_AUTH_SOCK`, and credential path vars (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `CODEX_HOME`, `CLAUDE_CODE_OAUTH_TOKEN`). Strip all `CLAUDECODE` / `CLAUDE_CODE_*` nesting vars and all `*_API_KEY` vars. |
| **L3** | **Zero-Token Subscription Auth Probes** | `detect()` uses `claude auth status --json` (`loggedIn`, `authMethod`, `loginExpiresAt`, `planTier`), `agy login --status`, `codex login status`, and `opencode auth list` (distinguishing subscription integrations from stored API keys). |
| **L4** | **Complete Error, Timeout & Text Normalization** | Fix `AntigravityProvider` to propagate `error`, `timedOut`, `sessionId`, and `quota-exceeded`; implement `provider-not-authenticated` across all 4 providers; populate a normalized `CliRunResult.text` in both `stream-json` and `json` modes across all providers. |
| **L5** | **Schema Validation + Repair Retry** | Validate `structuredOutput` with caller-supplied Zod/JSON Schema instead of returning raw unparsed text on failure; perform 1 automatic repair retry passing exact validation errors (essential for `opencode`). |
| **L6** | **Private Temp Dirs & Process-Group Kills** | Per-run `mkdtemp` (`0700`) for `agy` prompt files and `codex` schema files; spawn each CLI in its own POSIX process group (`detached: true`), send termination ladder (`SIGINT` $\rightarrow$ `SIGTERM` $\rightarrow$ `SIGKILL`) to `-pgid`, and return per-run handles so parallel runs on one provider cancel independently. |
| **L7** | **Reported Model & Family** | Extract `reportedModel` from stream init/result metadata where emitted alongside `configuredModel` (`modelSource: 'reported' \| 'configured'`) and resolved `family`. |
| **L8** | **Cross-Process Provider Lockfiles** | `RunQueue` coordinates per-provider concurrency limits and `quota-exceeded` backoff using OS lockfiles (`~/.smartflows/locks/<provider>.lock`) so concurrent terminal and daemon processes never corrupt `$CODEX_HOME/auth.json` or double-spend usage windows. |

### 6.2 Layer 2: Concurrency Locking, Batch Cost Preview & Command Set

- **Dual Locking (Fixes Plan 04 Review `[MAJOR 4]`):**
  1. **Per-task lock (`tasks/<slug>/.smartflows/task.lock`):** Exclusive writer lock holding `{ pid, startedAt, command }`. All artifact ID allocations (`S03`, `S01-R02`, `NOTE-02`), `.smartflows/staging/` renames, and atomic `manifest.json` writes happen inside `task.lock`. `master` refuses to start while a review on the same task holds the lock.
  2. **Single active runner rule:** When `smartflows serve` is running locally, CLI and `SKILL.md` commands delegate execution to `serve`'s HTTP API; standalone CLI acquires `task.lock` directly only when `serve` is not active.
- **Pre-Batch Cost & Quota Preview (Fixes Plan 04 Review `[MINOR 7]`):**
  - Before starting any multi-agent batch, CLI and UI display planned run counts per provider (e.g., *"4 suggestions + 12 all-peers reviews = 16 runs: 4 claude, 4 agy, 4 codex, 4 opencode"*) plus reported quota (`agy usage`, `claude` plan tier), requiring confirmation when total runs exceed `safety.confirmBatchAboveRuns` (default `6`, overridable via `--yes`).
- **Complete Command Set (Extension Point for Phase 3):**
  - `smartflows doctor` — verifies CLIs, versions, subscription-only auth, and `ffmpeg`/`ffprobe`.
  - `smartflows new <slug> [--preset ...] [--brief-file ...]` — scaffolds `00-task-brief.md` + `data/manifest.json`.
  - `smartflows plan <slug> [--agents a,b,...] [--reviews-per-plan N|all-peers] [--include-working-tree]` — runs Inventory (+ optional Clarify) $\rightarrow$ initial blind Plan Suggestions $\rightarrow$ Cross-Reviews $\rightarrow$ pauses (`exit 42` in standalone CLI).
  - `smartflows suggest <slug> [--agents ...] [--notes "..."] [--blind] [--auto-review]` — generates `01-plan-suggestion-(N+1)..`, with or without human notes.
  - `smartflows review <slug> --target <S01|master> [--rubric ...] [--agents ...] [--notes "..."]` — appends `...-review-(M+1)` with no limit.
  - `smartflows master <slug> [--agent ...] [--notes "..."] [--approve-if-clean]` — synthesizes or revises `02-master-plan.md` + `data/02-ledger.json` and runs any unverified `masterReviewPasses[]`.
  - `smartflows approve <slug> [--split]` — verifies ledger & pass preconditions (or `--force` human override recorded in `approvalHistory[]`), sets `status: "APPROVED"`, and optionally runs `split`.
  - `smartflows split <slug>` — emits `data/03-task-graph.json` + `tasks/NN-*.md` (re-runnable anytime after approval).
  - `smartflows run <slug>` — stateless convergence runner: inspects `evaluateTaskState` and executes remaining default batch steps until the next human pause.
  - `smartflows status [slug]` & `smartflows wait <slug> --until-pause` — powers `.agents/skills/smartflows/SKILL.md` (`--detach` + `wait`) so host agent sessions never hit foreground Bash timeouts.
  - *(Phase 3 adds `smartflows implement <slug> [--task NN]`, `smartflows check <slug>`, and extends `review --target task-NN|integration` onto the exact same lock, manifest, and UI).*

### 6.3 Layer 3: `smartflows serve` & Web UI (Local-First MVP)

- **Tech Stack:** Single Node.js + TypeScript process (Hono/Fastify + SSE + React/Vite SPA), reading/writing `tasks/<slug>/` directly (no database needed in MVP). On startup, reconciles any stale child PGIDs in `.smartflows/runtime.json` from interrupted runs so `resume`/`run` re-runs only unfinished agents.
- **Localhost Security:** Binds `127.0.0.1:4317`; exchanges `~/.smartflows/server.token` (`0600`) once at `/api/session` for an `HttpOnly; SameSite=Strict` cookie (native `EventSource` SSE support without URL query tokens) and validates `Host` and `Origin` headers on every request to block browser CSRF and DNS rebinding.
- **Five Focused Screens (No Premature Visual Workflow Builder):**
  1. **Inbox & Projects:** Tasks awaiting direction/clarification/approval, quota pauses, project switcher (`~/.smartflows/projects.json`), and brief creator with preset & agent checkboxes + batch run-count preview.
  2. **Live Run View:** Real-time SSE stream per agent (tool calls, thinking, duration, usage) with per-agent cancel/retry.
  3. **Planning Workbench:** Side-by-side Markdown reader & revision diff viewer (`S01` vs `S02`, `Master v1` vs `v2`), filterable **Findings & Ledger Explorer** (with active/inactive suggestion toggle), and the **Unbounded Action Bar** (*+ New Plan Suggestion*, *+ Add Review (with Rubric)*, *Synthesize / Revise Master Plan*, *Approve & Split*—every action offering an optional **Revisions / Extra Notes** input).
  4. **Clarify Gate:** Multiple-choice form with defaults when `00-clarifications.json` has open questions.
  5. **Settings & Doctor:** Live CLI subscription health + standard JSON-Schema form for `smartflows.json` (including a *"Load Preset Template"* button and clean list editor for `agents` and `planning.masterReviewPasses[]`, plus raw JSON tab).

---

## 7. Phased Rollout Roadmap (With Explicit M0 Decision Gate)

### Phase 1 — Local MVP (Mac CLI + Engine + Local Web UI)
- **M0 — Prove Multi-Agent Planning & Schemas Locally (Days):**
  1. Implement the minimal safety/correctness core in `@iserter/cli-agents`: `mode: 'read-only'` (**L1**), env allowlist stripping `*_API_KEY`/`CLAUDE_CODE_*` (**L2**), `AntigravityProvider` error/timeout propagation + `CliRunResult.text` (**L4**), and Zod validation/repair (**L5**). Sign in to `codex` locally (`codex login`).
  2. Replay 2–3 historical tasks with known blind spots (including the breakout-video brief **with** `ffmpeg` frame extraction into `.smartflows/assets/`) comparing 1 strong model vs. 2-agent `plan-standard` vs. 3-agent `plan-deep`.
  3. **Hard Go/No-Go Gate before M2:** Proceed to M2/M3 **only** if multi-agent blind planning + cross-review demonstrably catches the high-impact blind spots a single top model missed at acceptable subscription cost; otherwise tune prompts/rubrics in M0 first.
- **M1 — Complete `@iserter/cli-agents` v0.3:**
  - Ship **L3** (`claude auth status --json`, `agy login --status`, `codex login status`, OpenCode subscription check), **L6** (`0700` `mkdtemp`, `-pgid` kills, per-run handles), **L7** (reported model/family), and **L8** (cross-process provider lockfiles).
- **M2 — `smartflows` Engine, CLI & Universal `SKILL.md`:**
  - Ship scrubbed/dirty-aware snapshots, heading validator + `data/*.json` schemas + `.md` renderers, `evaluateTaskState` hash preconditions, strict `LedgerVerifier`, `task.lock`, `plan`/`suggest`/`review`/`master`/`approve`/`split`/`run` commands, batch cost preview, and `SKILL.md`.
- **M3 — Local `smartflows serve` + Web UI:**
  - Ship cookie-secured localhost server (`127.0.0.1:4317`), PGID crash recovery, SSE event streaming, and the 5-screen React SPA centered on the Planning Workbench.

### Phase 2 — Always-On Dev Server & GitHub Automation
- **M4A — Linux Dev Server (`systemd` + Tailscale):** Validate unattended headless credential persistence (`claude setup-token`, `$CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth`) without a desktop keyring; surface `loginExpiresAt` / auth alerts in the UI Inbox.
- **M4B — GitHub Issue/PR Intake:**
  - **Default:** Built-in outbound **`gh` REST `ETag` poller** inside `smartflows serve` (`304 Not Modified` = 0 GitHub rate-limit cost; zero `.github/workflows/*.yml` in target repos; zero open ports; `allowedActors` single-user ToS guard; commits to `smartflows/<slug>` / Draft PR and comments Workbench links).
  - **Optional Actions Router:** **[RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner)** routing `Mac (when online) -> dev server` with cloud/`ubuntu-latest` fallback **disabled**, calling `smartflows trigger` against the host's `smartflows serve` API (`exit 0` once queued).

### Phase 3 — Sandboxed Worktree Implementation & Configurable Code-Review Passes
- **M5 — Worktree Wave Execution:**
  - Add `implement` and `check` commands, `full-factory` / `quick-build` presets, and the optional `implementation` config block (`builder`, `checks`, `codeReviewPasses[]`, `integrationReviewPasses[]`).
  - Execute `03-task-graph.json` waves in isolated `.smartflows/worktrees/` (Wave-0 contracts first, post-build diff-vs-`ownedPaths` + hot-file checks, deterministic test gates before AI review, read-only cross-family `codeReviewPasses[]` verified by `LedgerVerifier`, `PLAN_INVALIDATED` escalation back to the Planning Workbench, and OS/VM builder sandboxes via **[Tart](https://github.com/cirruslabs/tart)** on macOS, Docker/Bubblewrap on Linux, or RelayRunner Linux VMs).

---

## 8. Risk Register

| Risk | Phase | Mitigation |
|---|---|---|
| OpenCode (no native `--json-schema`) fails JSON extraction on reviews or task graphs | Phase 1 | Long-form plans stay native `.md` (zero 15KB JSON-escaped prose); JSON schemas are compact structured records backed by L5's automatic Zod validation + 1 repair retry. |
| Silent API-key spend via ambient shell `*_API_KEY` vars or OpenCode stored API keys | Phase 1 | L2 strips all `*_API_KEY` vars; `doctor` verifies subscription auth (`claude auth status --json`, OpenCode provider auth type) before running. |
| Blindness leak on re-plans or accidental multi-writer corruption | Phase 1 | Scrub `<tasksDir>` from every snapshot before injecting permitted inputs + post-run read audit (`blindnessViolated`); enforce per-task `task.lock` + atomic `.smartflows/staging/` renames. |
| Rubber-stamped adoption ledger or stale Master Plan approved after new reviews/edits | Phase 1 | `LedgerVerifier` checks `targetHeading` exists in `02-master-plan.md` + rubric spot-check; SHA-256 hash tracking automatically reverts `APPROVED` to `DRAFT` and flags unverified `masterReviewPasses[]` on any edit or new finding. |
| Subscription 5-hour/weekly quota exhausted by large 3–4 agent batches | Phase 1 | Pre-batch run/quota preview + confirmation threshold, per-provider concurrency lockfiles, `quota-exceeded` pause preserving completed sibling runs, and cross-family `fallbacks`. |
| Localhost CSRF / DNS rebinding or prompt-injected secret exfiltration | Phase 1–2 | Token $\rightarrow$ `HttpOnly; SameSite=Strict` cookie + `Host`/`Origin` validation on `127.0.0.1:4317`; `read-only` disables `WebFetch`/`webfetch`/shell/untrusted MCP; Phase 2 GitHub triggers gated on `allowedActors`. |
| Weekly vendor CLI updates change flags or NDJSON event shapes | Phase 1–2 | Tested version bounds in `cli-agents`, recorded real-CLI parser fixtures, unknown stream events safely ignored, and `smartflows doctor` smoke probes. |
