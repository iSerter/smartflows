# Master Plan: SmartFlows — Subscription-Native Multi-Agent Planning & Software Factory

- **Status:** `DRAFT` (Ready for Human Approval)
- **Date:** 2026-12-21
- **Synthesized From:** `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, `01-plan-suggestion-01..06.md`, `01-plan-suggestion-01..06-review-01.md`, and human constraints `H1–H6`
- **Companion Documents:** `02-decision-summary.md` (1-page executive digest) and `02-ledger.md` (100% adoption/rejection ledger & architectural decision log)

---

## 1. Executive Summary & System Architecture

SmartFlows is a local-first, human-on-the-loop AI software factory built in TypeScript. It solves the weak single-agent planning problem—and scales cleanly into multi-agent code review and implementation—by orchestrating **2 to 4+ distinct coding-agent CLIs** (`claude`, `agy`, `codex`, `opencode`) strictly over the developer's **existing vendor subscriptions** (never raw AI API keys).

```
┌─────────────────────────── smartflows serve (single Node.js process) ──────────────────────────┐
│  Web UI (React SPA)  ◄── HTTP + Cookie-Auth SSE ──►  API  ──►  SmartFlows Engine               │
│                                                                 │ • evaluateTaskState (hashes) │
│                                                                 │ • LedgerVerifier (in code)   │
│                                                                 │ • Short task.lock + inFlight │
│                                                                 ▼                              │
│                                                          @iserter/cli-agents v0.3              │
│                                                                 │ (env allowlist, read-only,   │
│                                                                 │  provider lockfiles, -pgid)  │
│                                                                 ▼                              │
│                                                   claude  │  agy  │  codex  │  opencode        │
└────────────────────────────────────────────────────────────────────────────────────────────────┘
        ▲                                    ▲                                  ▲
  `smartflows` CLI                     Agent Skill                        Phase 2 GitHub Intake
  (delegates to `serve` if up,         (`.agents/skills/smartflows/`      (`gh` ETag poller or
   or runs standalone)                  via `--detach` + `wait`)           RelayRunner `trigger`)

  Repo files:    tasks/<slug>/*.md (prose) + tasks/<slug>/data/*.json (canonical records)
  Task runtime:  tasks/<slug>/.smartflows/ (gitignored locks, runtime.json, staging, logs, frames)
  External work: ~/.smartflows/work/<repoId>/<runId>/ (0700 scrubbed snapshots & Phase 3 worktrees)
```

| Layer | Package / Scope | Status & Rollout |
|---|---|---|
| **Layer 1** | **`@iserter/cli-agents` (v0.2.0 $\rightarrow$ v0.3)** | Published v0.2.0 (~4,900 LOC, 121 tests). Upgraded in **Phase 1 (M0/M1)** with enforced `read-only` mode, env allowlisting, subscription auth checks, uniform `result.text`, Zod validation/repair, `-pgid` process-tree cleanup, and cross-process provider lockfiles. |
| **Layer 2** | **`smartflows` Engine, CLI & `SKILL.md`** | Deterministic TypeScript engine over an **artifact-and-hash manifest** (no fragile step cursor). Built in **Phase 1 (M2)** with forward-compatible `Finding` and `LedgerVerifier` contracts ready for Phase 3 worktree builds. |
| **Layer 3** | **`smartflows serve` & Web UI** | Single-process localhost server (`127.0.0.1:4317`) + 5-screen React SPA centered on the unbounded **Planning Workbench**. Built in **Phase 1 (M3)**; deployed to an always-on Linux dev server + GitHub in **Phase 2 (M4)**; extended with Worktree Implementation in **Phase 3 (M5)**. |

---

## 2. Core Invariants & Subscription Guardrails

### 2.1 Subscriptions Only, Never AI API Keys

1. **Vendor Binaries Only:** SmartFlows never calls model HTTP APIs directly and never extracts OAuth tokens into third-party harnesses (Pi is excluded under Anthropic and Google Antigravity ToS; Archon is used solely as a design reference). Every run spawns the vendor's unmodified CLI (`claude`, `agy`, `codex`, `opencode`).
2. **Ambient API-Key Stripping:** `cli-agents` spawns every child process with a strict environment allowlist that strips all `*_API_KEY` variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, etc.) so an exported shell variable never silently switches a CLI from subscription usage to pay-per-token billing.
3. **Subscription Verification in `doctor`:** Before running, `smartflows doctor` (and the Settings UI) checks that each configured agent is authenticated via an allowed subscription:
   - `claude auth status --json` (`loggedIn === true` and `authMethod === "claude.ai"`, surfacing `planTier` and `loginExpiresAt`);
   - `agy login --status` (plus `agy usage` quota readout);
   - `codex login status`;
   - `opencode auth list` verified against allowed subscription integrations (e.g., `opencode-go`, ChatGPT, Copilot) rather than stored pay-per-token API keys.

### 2.2 Batch Defaults, Zero Iteration Ceilings

- Numeric settings in `smartflows.json` (number of initial planners, `reviewsPerSuggestion`, `masterReviewPasses[].defaultReviseRounds`) define **only how much runs automatically in one batch before pausing for human direction**.
- SmartFlows imposes **no cap** on total plan suggestions (`01..NN`), cross-reviews (`review-01..MM`), human notes (`NOTE-01..ZZ`), or Master Plan revisions (`v1..RR`). Humans steer iterations at the Workbench—**with or without revisions/extra-notes**—until they explicitly approve a Master Plan.

### 2.3 Prose in Native Markdown, Structured Records in Canonical JSON

- **Long-form prose lives natively in `.md`:** `00-task-brief.md`, `01-plan-suggestion-XX.md`, and `02-master-plan.md` are never wrapped inside escaped JSON string fields. The engine validates required `##` headings deterministically in TypeScript, keeping prose natural, avoiding JSON-escaping failures on `opencode`, and allowing direct human `.md` edits in any IDE.
- **Structured records live in `data/*.json`:** Everything code counts, branches on, links, or schedules (`00-context.json`, `00-clarifications.json`, `00-notes.json`, `*-review-*.json`, `02-ledger.json`, `02-decisions.json`, `03-task-graph.json`, `manifest.json`) is Zod-validated JSON, from which the engine deterministically renders human-readable `.md` views.

### 2.4 Read-Only Planning & Reviews, Sandboxed Worktree Builds

- **Reviews and planning are always `mode: 'read-only'`:** All intake, planning, cross-review, master synthesis, master review, task decomposition, and Phase 3 AI code-review runs execute in `read-only` mode with `WebFetch`/`webfetch`, arbitrary shell, and untrusted MCP servers disabled. Only the engine writes files into `tasks/<slug>/`.
- **Phase 3 code writers are isolated:** Only Phase 3 `implement` and code-`revise` runs use `mode: 'write'`, confined to external git worktrees (`~/.smartflows/work/<repoId>/<runId>/`) inside an OS/VM sandbox.

---

## 3. Iterative Workflow, Isolation & Artifact-Hash State Machine

### 3.1 End-to-End Lifecycle & Open Planning Workbench

1. **Brief & Deterministic Inventory (`00-task-brief.md` $\rightarrow$ `data/00-context.json`):**
   - When a human creates `00-task-brief.md` and runs `smartflows plan <slug>` (or clicks **Send to Planning** in the UI), SmartFlows builds `data/00-context.json` and extracts media frames into `tasks/<slug>/.smartflows/assets/` via `ffprobe`/`ffmpeg`.
   - If `planning.clarify.enabled` is `true`, a fast read-only pass checks strictly for product/UX/scope ambiguities that reading the codebase cannot answer (`data/00-clarifications.json`). If `questions.length === 0`, SmartFlows continues immediately; otherwise it pauses at the Clarify Gate (`exit 42` in standalone CLI).
2. **Initial Blind Plan Suggestions (Default: 2 Agents; Configurable to 3, 4+):**
   - Spawns `planning.suggestions.agents` concurrently in `mode: 'read-only'` inside scrubbed external snapshots.
   - Buffers outputs in `tasks/<slug>/.smartflows/staging/`, checks required `##` headings (*Problem & Constraints*, *Existing Repo Primitives to Reuse*, *Proposed Architecture & Data Flow*, *Edge Cases & Failure Modes*, *Security & Policy Guardrails*, *Verification Strategy*, *Explicit Non-Goals*), and atomically materializes `01-plan-suggestion-01..0K.md` only after all planners finish.
3. **Configured Cross-Reviews of Each Suggestion:**
   - Assigns reviewers per `planning.crossReview` (`reviewsPerSuggestion`: `1..N` or `"all-peers"`).
   - **Pairing rules enforced in code:** (a) never self-review (`reviewer.agentId !== author.agentId` and verified against `reportedModel`); (b) assign distinct `family` reviewers first; (c) if a 4-agent setup includes two agents sharing a model family across different CLIs under `"all-peers"`, assign same-family different-harness review last and tag `sameFamilyWarning: true`.
   - Each reviewer inspects its target suggestion *plus* sibling completed suggestions from the batch so it can emit both per-plan `findings[]` / `factChecks[]` and cross-plan `mustAdoptIdeas[]` / `designForks[]` into `data/01-plan-suggestion-XX-review-YY.json` ($\rightarrow$ rendered `.md`).
4. **Open Planning Workbench (Repeatable Without Limit):**
   - Once cross-reviews finish, the batch pauses at the Workbench. At any time—**with or without revisions/extra-notes**—the human can:
     - **Ask for new Plan Suggestion(s) (`smartflows suggest`):** Pick `1..N` agents, informed by prior plans/reviews or fresh `--blind`, optionally attaching notes and `--auto-review`.
     - **Ask for more Review(s) (`smartflows review`):** Target any suggestion (`S01..SNN`) or the Master Plan (`master`) with `1..N` agents and any `--rubric` (`builtin:*` or `prompts/*.md`).
     - **Ask for a Master Plan — Draft or Approved (`smartflows master`):** Synthesize or revise `02-master-plan.md` + `data/02-ledger.json` + `data/02-decisions.json`, automatically running configured `masterReviewPasses[]`.
     - **Edit `02-master-plan.md` or `00-task-brief.md` directly** in their IDE or the Web UI, or mark an abandoned suggestion `inactive`.
5. **Approval & Task DAG Decomposition (`smartflows approve` $\rightarrow$ `smartflows split`):**
   - Human approval records `status: "APPROVED"` in `data/manifest.json` and unlocks `smartflows split <slug>`, emitting `data/03-task-graph.json` and rendered `tasks/NN-*.md` with Wave-0 shared interface contracts and automatic serialization of overlapping `ownedPaths`.

### 3.2 Deterministic Context & External Scrubbed Snapshots

1. **Code-Only `data/00-context.json` (Zero Single-Model Framing Bias):**
   - Built **100% by deterministic TypeScript code** (never an LLM summary; any future model recon note is strictly opt-in and author-labeled). Contains:
     - repository tracked file tree (respecting `.gitignore`);
     - package manifests and available build/lint/typecheck/test scripts;
     - detected `AGENTS.md` / `CLAUDE.md` paths;
     - snapshot provenance (`headSha`, `includeWorkingTree`, `dirtyPathsApplied[]`);
     - media asset metadata (`ffprobe` dimensions, duration, codecs, alpha/audio streams) and extracted frame paths.
2. **External Snapshot Directory (`~/.smartflows/work/<repoId>/<runId>/`, mode `0700`):**
   - All temporary detached `git worktree` snapshots (and Phase 3 build worktrees) live **outside the repository** under `~/.smartflows/work/<repoId>/<runId>/`, never inside the main checkout or `tasks/<slug>/.smartflows/`. This prevents duplicate `package.json` / `tsconfig` collisions in Jest, `tsc`, ESLint, Docker contexts, and IDE file watchers, and removes relative-path (`../../../`) proximity to hidden sibling plans.
   - `smartflows serve` startup and `smartflows doctor` run `git worktree prune` and clean orphaned `<runId>` folders whose owning process is no longer alive.
   - When `--include-working-tree` is enabled (default `true` locally, `false` in CI), uncommitted diffs and untracked non-ignored files *outside* `tasksDir` are overlaid onto the external snapshot so briefs about in-progress code see live edits.
3. **Scrubbing `<tasksDir>` & Scoped Per-Run Notes:**
   - Immediately after creating the external snapshot, the engine **deletes `<snapshot>/<tasksDir>/`** and copies into `<snapshot>/<tasksDir>/<slug>/` only the authorized inputs for that invocation:
     - **Blind runs (`--blind` and initial suggestions):** `00-task-brief.md`, `data/00-context.json`, `00-clarifications.md` (if present), `.smartflows/assets/`, and a freshly rendered **`notes-for-run.md`** containing **only** notes whose `inputNoteIds` are explicitly scoped to that blind run (never full `00-notes.md`, which may mention earlier suggestions).
     - **Informed runs:** Adds the active suggestions, reviews, and notes in scope (`basedOnIds[]`).
4. **Cooperative Blindness & Read Audit:**
   - Because read-only CLI sandboxes do not block reads of world-readable host paths, blindness is workspace-sanitized and cooperative. After every blind run, the engine scans `cli-agents` `tool-call` events for any path outside `~/.smartflows/work/<repoId>/<runId>/`; any external read marks the artifact `blindnessViolated: true` in `manifest.json` and surfaces a warning badge in the UI.

### 3.3 Artifact-Hash Preconditions, Ordered Review Passes & Strict Ledger Verification

`data/manifest.json` stores **no mutable stage cursor**. Readiness is computed dynamically by `evaluateTaskState(manifest, ledger, config)`:

1. **Active Required Findings (`ActiveRequiredFindings`):**
   - Union of every `mustAdoptIdeas[]` item and every `BLOCKER`/`MAJOR` entry in `findings[]` across reviews of suggestions with `status === "active"`, **plus** every `BLOCKER`/`MAJOR` finding (`blockingIssues[]`) from Master Plan reviews (`02-master-plan-review-YY.json`).
   - Resolved entries in `data/02-ledger.json` carry forward across revisions unless (a) a newer review sets `reopensFindingId: "<id>"`, or (b) an `"adopted"` entry cites a `targetHeading` no longer present in `02-master-plan.md`.
2. **Strict `LedgerVerifier` Rules (Checked in TypeScript):**
   - `resolution === "adopted"` requires `targetHeading` to match an actual parsed `#`/`##`/`###` heading in `02-master-plan.md` plus `summaryOfChange` ($\ge 20$ chars).
   - `resolution === "rejected"` requires `rationale` ($\ge 40$ chars).
   - `resolution === "superseded_by_human_note"` requires a valid `noteId` in `data/00-notes.json` and an explanation.
   - Every Master Plan review rubric includes an **Adoption Spot-Check** verifying that sampled `adopted` items truly appear in substance under `targetHeading`.
3. **Two-Step Read-Only Synthesis (`Step A` + `Step B`):**
   - **Step A (Native Markdown):** `planning.synthesis.agent` runs in `mode: 'read-only'` (`stream-json`) and returns the complete `02-master-plan.md` in `CliRunResult.text`. The engine checks required `##` headings (retrying once if missing) and extracts the parsed heading list `H[]`.
   - **Step B (Structured Ledger & Decisions):** Resuming `sessionId` where supported (or passing `02-master-plan.md`, `H[]`, and open `ActiveRequiredFindings`), `synthesis.agent` emits `data/02-ledger.json` and `data/02-decisions.json` via `--json-schema`. `LedgerVerifier` validates 100% coverage (auto-retrying once on gap/heading mismatch), and the engine renders `02-ledger.md` and `02-decision-summary.md`.
4. **Ordered `masterReviewPasses[]` Execution Without Ping-Pong Loops:**
   - Passes $P_1 \dots P_K$ in `planning.masterReviewPasses[]` run strictly **in forward order**:
     - When Pass $P_k$ fails (`approved === false`) and rounds remain within both `P_k.defaultReviseRounds` and `maxAutoRevisionsPerInvocation` (defaulting to $\sum_i P_i.\text{defaultReviseRounds}$), **`synthesis.agent`** (always the reviser, never the critic) produces a new revision recording `revisionCause: { passId: P_k.id, reviewId }` and updates `02-ledger.json`, then re-verifies Pass $P_k$.
     - **Provenance validity (no backward ping-pong):** Earlier passes $P_j$ ($j < k$) remain valid on provenance as long as every subsequent auto-revision has a `revisionCause` whose findings are fully accounted for in `02-ledger.json`. To catch accidental regressions introduced while fixing Pass $P_k$, each pass $P_k$ ($k > 1$) also receives the **Markdown diff since $P_1$'s verified `sha256`** as part of its spot-check context.
     - If `maxAutoRevisionsPerInvocation` is reached with open issues, `smartflows master` stops cleanly and surfaces the remaining issues at the Workbench (the human can trigger additional passes or revisions at will).
5. **Human Edits & Diff-Based Approval (No Forced Full Re-Review for Typos):**
   - If the human edits `02-master-plan.md` directly after passes verified `lastVerifiedSha256`, `evaluateTaskState` detects `currentSha256 !== lastVerifiedSha256` (`lastAuthor: "human"`), re-runs the zero-token TypeScript heading + `LedgerVerifier` check immediately, and shows the **diff since `lastVerifiedSha256`** at `approve` / the Workbench.
   - The human can **approve directly against that diff** (recorded honestly as `{ status: "APPROVED", approvedBy: "human:<user>", approvedSha256: currentSha256, passesVerifiedOnSha256: lastVerifiedSha256 }`) **or** selectively re-run any pass(es) before approving.

### 3.4 Optimistic Concurrency for IDE Edits & Stale-Brief Tracking

1. **Compare-and-Swap Before Writing Target Prose Files:**
   - Every engine command that writes `02-master-plan.md` records `expectedTargetSha256` when the run starts (`inputs: [{ path, sha256 }]`).
   - Inside the short `task.lock` right before committing Step A/C output, the engine re-hashes `02-master-plan.md` on disk. If the file changed while the agent was running (because the human edited and saved it in their IDE), **the engine never overwrites the human's file**:
     - it writes `02-master-plan.candidate-vN.md` (and `data/02-ledger.candidate-vN.json`),
     - sets `conflict: { target: "02-master-plan.md", humanSha256, candidatePath }` in `manifest.json`, and
     - lets the human choose in the UI/CLI: *Keep my edited file*, *Accept candidate*, or *Synthesize merge of both*.
2. **Brief Provenance (`briefSha256` & `staleBrief`):**
   - Every suggestion, review, and Master Plan revision records `briefSha256` at creation time.
   - If `00-task-brief.md` is edited later, `evaluateTaskState` marks artifacts created against an older brief `staleBrief: true`, displays a clear banner in the Workbench, and requires explicit acknowledgment (`--acknowledge-stale-brief` or UI checkbox) before `approve`.

---

## 4. Configuration, Presets & Repeatable Review Passes

### 4.1 Preset Templates, Slot Override Rules & `ReviewPassConfig`

- **Built-in presets** (`"plan-standard"` and `"plan-deep"` in Phase 1; `"full-factory"` and `"quick-build"` added in Phase 3) supply complete default configuration objects—no `"extends"` inheritance DSL.
- **Unambiguous override rule:** Any top-level slot specified under `planning` in `smartflows.json` (`clarify`, `suggestions`, `crossReview`, `synthesis`, `masterReviewPasses`) **replaces that preset slot as a whole** (arrays replace cleanly, never implicitly merged). `planning.suggestions.agents` is the single source of truth for default initial planners.
- **Uniform `ReviewPassConfig` (used in `masterReviewPasses[]` now, and Phase 3 `codeReviewPasses[]` / `integrationReviewPasses[]` later):**
  ```ts
  interface ReviewPassConfig {
    id: string;                                             // e.g. "sufficiency", "security"
    rubric: string;                                         // "builtin:plan-sufficiency" | "prompts/security.md"
    reviewers: "different-family" | "all-peers" | string[]; // policy or explicit agent IDs
    count?: number;                                         // number of reviewers for "different-family" (default 1)
    defaultReviseRounds: number;                            // 0..N automatic revisions within a batch
  }
  ```

### 4.2 Reference `smartflows.json` Specification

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
      "allowAutoApproveForSplit": false,
      "maxAutoRevisionsPerInvocation": 2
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
  "git": {
    "autoCommit": false,
    "ignoreIntermediateArtifacts": false
  },
  "safety": {
    "stepTimeoutMinutes": 20,
    "batchPauseAfterMinutes": 90,
    "confirmBatchAboveRuns": 10,
    "includeWorkingTreeInSnapshots": true
  },
  "server": { "host": "127.0.0.1", "port": 4317 }
}
```

---

## 5. Filesystem Layout & Forward-Compatible Data Contracts

### 5.1 Repository, Data & External Workspace Layout

```text
# 1. Inside target project repository:
tasks/<slug>/
├── 00-task-brief.md                        # Human brief (native Markdown)
├── 00-notes.md                             # Rendered chronological human revision notes
├── 01-plan-suggestion-01..NN.md            # Native Markdown written by planners (checked for ## headings)
├── 01-plan-suggestion-XX-review-01..MM.md  # Rendered from data/*-review-*.json
├── 02-master-plan.md                       # Native Markdown (latest revision; IDE-editable with CAS protection)
├── 02-decision-summary.md                  # Rendered 1-page digest traced to finding/decision/note IDs
├── 02-ledger.md                            # Rendered adoption/rejection ledger + architectural decisions
├── 02-master-plan-review-01..MM.md         # Rendered Master Plan review verdicts
├── tasks/                                  # Rendered from data/03-task-graph.json once APPROVED
│   ├── 01-contracts.md
│   └── 02-feature-a.md
├── data/                                   # COMMITTED canonical JSON (2-space pretty JSON, Zod-validated)
│   ├── manifest.json                       # Artifact registry, input/output SHA-256s, briefSha256, approvals, conflicts
│   ├── 00-context.json                     # Code-generated repo map, scripts, AGENTS.md paths, media metadata
│   ├── 00-clarifications.json              # Optional clarify Q&A
│   ├── 00-notes.json                       # Human extra-notes / revision directives (NOTE-01..ZZ)
│   ├── 01-plan-suggestion-XX-review-YY.json
│   ├── 02-ledger.json                      # Active & carried-forward LedgerEntry[]
│   ├── 02-decisions.json                   # Architectural choices & rejected alternatives
│   ├── 02-master-plan-history/             # Snapshots of prior Master Plan revisions (v1.md, v2.md...) for UI diffs
│   ├── 02-master-plan-review-YY.json       # { passId?, targetSha256, approved, rubricChecks[], blockingIssues[] }
│   └── 03-task-graph.json                  # Validated DAG (dependsOn, wave, ownedPaths, verifyCommands, spec)
└── .smartflows/                            # GITIGNORED task-local runtime folder
    ├── task.lock                           # Short-lived metadata mutex (held for milliseconds only)
    ├── runtime.json                        # inFlight[] runs ({runId, command, pid, processStartTime}), timings, quotas
    ├── staging/                            # Atomic pre-commit output buffers & CAS conflict candidates
    ├── assets/                             # Deterministic ffmpeg/ffprobe extracted video frames
    └── logs/                               # Full prompts, scoped notes-for-run.md, raw NDJSON CLI transcripts

# 2. Outside the repository (never trips repo Jest/tsc/IDE watchers):
~/.smartflows/
├── projects.json                           # Local multi-repo switcher registry
├── server.token                            # Mode 0600 localhost/Tailscale session bootstrap secret
├── locks/<provider>.lock                   # Cross-process provider concurrency & CODEX_HOME mutexes
└── work/<repoId>/<runId>/                  # Mode 0700 scrubbed detached snapshots & Phase 3 build worktrees
```

### 5.2 Canonical JSON Schemas & Phase-3 Extension Seams

Four lightweight contracts are defined in Phase 1 so Phase 3 (`implementation`) drops in as an additive command set with zero schema migrations:

1. **Shared `Finding` Schema:**
   - `{ id, category, severity: "BLOCKER" | "MAJOR" | "MODERATE" | "MINOR", title, evidence, suggestedFix, reopensFindingId?, anchor }`
   - `anchor`: `{ kind: "plan_section"; targetId: string; heading?: string }` (Phase 1) **or** `{ kind: "code_location"; file: string; startLine?: number; endLine?: number }` (Phase 3).
2. **Target-Agnostic `LedgerVerifier`:**
   - Plan resolutions: `"adopted" | "rejected" | "superseded_by_human_note"` (validates `targetHeading` exists in `.md`).
   - Phase 3 code resolutions: `"fixed" | "rejected_false_positive" | "plan_invalidated"` (validates cited file/test or escalates back to the Planning Workbench).
3. **Named Rubrics (`--rubric <builtin:name | path.md>`):** First-class parameter on `smartflows review` and in `ReviewPassConfig.rubric`.
4. **Approval Provenance:** Distinguishes human `"APPROVED"` (`{ approvedBy: "human:<user>", approvedSha256, passesVerifiedOnSha256 }`) from machine `"APPROVED_AUTO"` (`--approve-if-clean`), requiring human `"APPROVED"` before `split` or Phase 3 execution by default.

### 5.3 Git Tracking & Auto-Commit Policy

- **`git.autoCommit` (`false` locally by default):** SmartFlows **never** runs `git commit` automatically on a developer's local checkout unless explicitly enabled. When enabled (e.g., on the Phase 2 dev server's dedicated `smartflows/<slug>` branch), it commits strictly `git commit --only -- tasks/<slug>`, refuses to commit if a rebase/merge/cherry-pick is in progress, and runs repo git hooks normally (surfacing any hook failure rather than bypassing `--no-verify`).
- **`git.ignoreIntermediateArtifacts` (`false` by default):** When set to `true`, `smartflows new` writes `tasks/<slug>/.gitignore` ignoring intermediate suggestion/review drafts while keeping `00-task-brief.md`, `02-master-plan.md`, `02-ledger.md`, `02-decision-summary.md`, `tasks/*`, and their corresponding `data/` files tracked for lean feature PRs.

---

## 6. Three-Layer Engineering Specification

### 6.1 Layer 1: `@iserter/cli-agents` v0.3 Hardening (L1–L8)

| # | Upgrade | Verified Implementation (`claude` 2.1.353, `agy` 1.6.1, `codex` 0.169.0, `opencode` 2.5.1) |
|---|---|---|
| **L1** | **Enforced `mode: 'read-only' \| 'write'`** | Default `'read-only'`:<br>• **`claude`:** `--tools Read,Glob,Grep --allowedTools Read,Glob,Grep --permission-mode plan --strict-mcp-config` (`--tools` removes `Bash`/`Edit`/`Write`/`WebFetch` from available built-in tools; falls back to `dontAsk` if `plan` mode restricts output; never `--bare` which disables subscription OAuth).<br>• **`agy`:** `--mode plan --no-server --disable-slash-commands --sandbox` (maps `--effort`; removes v0.2.0's unconditional `--dangerously-skip-permissions`; M0 verifies full Markdown returns in `result.text` rather than an external `<appDataDir>/brain/` artifact pointer).<br>• **`codex`:** `exec --sandbox read-only --ephemeral` (omits `--ephemeral` only when a `resumeSessionId` follow-up turn is planned).<br>• **`opencode`:** `run --standalone --archived` + explicit non-interactive permission config setting `edit`, `write`, `patch`, `shell`, `webfetch`, `websearch`, and `*.env*` to `deny` (fixing `.env: ask` headless hangs and `~/.opencode/plan/*` shared writes). |
| **L2** | **Strict Env Allowlist** | Pass only `PATH`, `HOME`, `USER`, `LOGNAME`, `LANG`, `TERM`, `TMPDIR`, `SSH_AUTH_SOCK`, and OS auth-path vars (`XDG_CONFIG_HOME`, `XDG_DATA_HOME`, `XDG_STATE_HOME`, `CODEX_HOME`, `CLAUDE_CODE_OAUTH_TOKEN`). Strip all `CLAUDECODE` / `CLAUDE_CODE_*` session vars and all `*_API_KEY` vars. |
| **L3** | **Zero-Token Subscription Auth Probes** | `detect()` executes `claude auth status --json`, `agy login --status`, `codex login status`, and `opencode auth list` (reporting subscription vs. API-key credential types). |
| **L4** | **Error, Timeout & Text Normalization** | Fix `AntigravityProvider` to propagate `error`, `timedOut`, `sessionId`, and `quota-exceeded`; add `provider-not-authenticated` classification across all 4 providers; populate a uniform `CliRunResult.text` across all providers in both `stream-json` and `json` modes. |
| **L5** | **Schema Validation + Repair Retry** | Validate `structuredOutput` with caller-supplied Zod/JSON Schema instead of returning raw unparsed strings on parse failure; execute 1 automatic repair retry passing exact validation errors (critical for `opencode`, which lacks a native schema flag). |
| **L6** | **Private Temp Dirs & Process-Group Kills** | Per-run `mkdtemp` (`0700`) for `agy` prompt files and `codex` schema files; spawn each CLI in its own POSIX process group (`detached: true`), send `SIGINT` $\rightarrow$ `SIGTERM` $\rightarrow$ `SIGKILL` to `-pgid`, and return per-run handles so parallel runs on one provider cancel independently. |
| **L7** | **Reported Model & Family** | Extract `reportedModel` from init/result events where available alongside `configuredModel` (`modelSource: 'reported' \| 'configured'`) and resolved `family`. |
| **L8** | **Cross-Process Provider Lockfiles** | `RunQueue` enforces per-provider concurrency limits and `quota-exceeded` backoff backed by `~/.smartflows/locks/<provider>.lock` so concurrent processes never corrupt `$CODEX_HOME/auth.json` or double-spend usage windows. |

### 6.2 Layer 2: Concurrency Locks, Conflict Matrix, CLI Commands & `SKILL.md`

1. **Two-Tier Task Concurrency Control:**
   - **Short metadata mutex (`tasks/<slug>/.smartflows/task.lock`):** Held for **milliseconds only** while allocating sequential IDs (`S03`, `S01-R02`, `NOTE-02`), registering/clearing `inFlight[]` entries, performing CAS checks + atomic staging renames, and writing `manifest.json`.
   - **In-flight run registry (`runtime.json -> inFlight[]`):** Records `{ runId, command, inputs[], outputs[], pid, processStartTime }`. Stale entries (dead `pid` or mismatched OS `processStartTime` after PID reuse) are automatically reaped while preserving staged outputs for `resume`.
   - **Single active runner rule:** Whenever `smartflows serve` is running locally, CLI and `SKILL.md` invocations delegate to `serve`'s HTTP API; standalone CLI acquires `task.lock` directly only when `serve` is offline.
   - **Command Conflict Matrix (checked inside `task.lock` when registering a new run):**

     | Starting $\downarrow$ / In-Flight $\rightarrow$ | `suggest` | `review` (suggestion) | `review` (master) | `master` | `split` |
     |---|---|---|---|---|---|
     | **`suggest`** | Allowed (parallel) | Allowed | Allowed | Warn (excluded from in-flight synthesis) | Allowed |
     | **`review` (suggestion)** | Allowed if target exists | Allowed (parallel) | Allowed | Warn | Allowed |
     | **`master`** | Block (or `--force`) | Block (or `--force`) | Block | Block | Block |
     | **`approve`** | Allowed (lists in-flight) | Warn | Block | Block | Block |

2. **Pre-Batch Cost & Quota Preview:**
   - Before launching multi-agent batches, CLI and UI show planned invocations per provider alongside live usage (`agy usage`, `claude` plan tier) and prompt for confirmation when total planned runs exceed `safety.confirmBatchAboveRuns` (default `10`, overridable via `--yes`).
3. **CLI Command Surface (Extension Point for Phase 3):**
   - `smartflows doctor`
   - `smartflows new <slug> [--preset ...] [--brief-file ...]`
   - `smartflows plan <slug> [--agents a,b,...] [--reviews-per-plan N|all-peers] [--no-include-working-tree]`
   - `smartflows suggest <slug> [--agents ...] [--notes "..."] [--blind] [--auto-review]`
   - `smartflows review <slug> --target <S01|master> [--rubric ...] [--agents ...] [--notes "..."]`
   - `smartflows master <slug> [--agent ...] [--notes "..."] [--approve-if-clean]`
   - `smartflows approve <slug> [--split] [--acknowledge-stale-brief]`
   - `smartflows split <slug>`
   - `smartflows archive-suggestion <slug> <SXX>`
   - `smartflows run <slug>` (stateless convergence driver until next human pause; exits `42` when paused)
   - `smartflows status [slug]` & `smartflows wait <slug> --until-pause` (used with `--detach` by `.agents/skills/smartflows/SKILL.md` so host agent sessions never hit foreground Bash timeouts).

### 6.3 Layer 3: `smartflows serve`, Localhost Security & Web UI

- **Single-Process Server:** Node.js + TypeScript (Hono/Fastify + SSE + React/Vite SPA), reading `tasks/<slug>/` directly (no database in MVP; optional SQLite read-index later for cross-run history/analytics). Reconciles stale `inFlight[]` entries and runs `git worktree prune` on startup.
- **Localhost & Tailscale Security:** Binds `127.0.0.1:4317` by default; exchanges `~/.smartflows/server.token` (`0600`) at `/api/session` for an `HttpOnly; SameSite=Strict` cookie (native browser `EventSource` SSE support without `?token=` URL leaks) and validates `Host` and `Origin` headers on every request to prevent browser CSRF and DNS rebinding.
- **Five Focused UI Screens:**
  1. **Inbox & Projects:** Tasks awaiting direction, clarify answers, CAS conflicts, or quota pauses; `~/.smartflows/projects.json` repo switcher; new-task form with preset selector, 2–4+ agent checkboxes, and run-count preview.
  2. **Live Run View:** Real-time SSE stream per in-flight agent (tool calls, thinking, elapsed time, usage) with per-run cancel/retry.
  3. **Planning Workbench:** Side-by-side Markdown reader & revision diff viewer (`S01` vs `S02`, `Master v1` vs `v2`, human edit diff since last verified SHA), `staleBrief` and `CONFLICT` resolution banners, filterable **Findings & Ledger Explorer**, and the **Unbounded Action Bar** (*+ New Plan Suggestion*, *+ Add Review + Rubric*, *Synthesize / Revise Master Plan*, *Approve & Split*—each with optional **Revisions / Extra Notes**).
  4. **Clarify Gate:** Multiple-choice question cards with defaults and free-text override.
  5. **Settings & Doctor:** Live CLI auth/version/quota health + JSON-Schema form for `smartflows.json` (*Load Preset Template* selector, `agents` editor, `planning.masterReviewPasses[]` list editor, and raw JSON tab).

---

## 7. Phased Delivery Roadmap & Verification Gates

### 7.1 Phase 1: Local MVP (M0 Benchmark Gate $\rightarrow$ M1–M3)

- **M0 — Prove Multi-Agent Planning & CLI Read-Only Mechanics Locally (Days):**
  1. Ship the minimal safety/correctness slice in `@iserter/cli-agents`: `mode: 'read-only'` (**L1**, including `claude --tools Read,Glob,Grep`), env allowlist (**L2**), `AntigravityProvider` error/timeout fix + `CliRunResult.text` (**L4**), and Zod validation/repair (**L5**). Authenticate `codex` locally (`codex login`).
  2. **Recorded Provider Smoke Tests:** Verify every provider in `read-only` mode exposes zero `Bash`/`Edit`/`Write`/`WebFetch` capabilities at startup and returns full Markdown in `result.text` for Step A (specifically validating `agy -p --mode plan` does not divert output to an external brain artifact).
  3. **Historical Backtest:** Replay 2–3 past tasks with known blind spots (including the breakout-video brief **with** `ffmpeg` frame extraction) comparing 1 top model vs. 2-agent `plan-standard` vs. 3-agent `plan-deep`.
  4. **Hard Go/No-Go Gate Before M2:** Advance to M2/M3 only if multi-agent blind planning + cross-review catches meaningfully more known high-impact gaps than a single strong model at reasonable subscription cost; otherwise iterate prompts/rubrics in M0 first.
- **M1 — Complete `@iserter/cli-agents` v0.3:**
  - Deliver **L3** (zero-token subscription auth probes), **L6** (`0700` `mkdtemp`, `-pgid` kills, per-run handles), **L7** (reported model/family), and **L8** (cross-process provider lockfiles), with stand-in binary unit tests (`pnpm typecheck && pnpm test`).
- **M2 — `smartflows` Engine, CLI & Universal `SKILL.md`:**
  - Deliver external scrubbed snapshots (`~/.smartflows/work/`), deterministic `00-context.json` + `ffmpeg` extraction, heading validator, `data/*.json` schemas + `.md` renderers, `evaluateTaskState`, `LedgerVerifier`, CAS edit protection, `task.lock` + `inFlight[]` conflict matrix, full CLI command set, and `SKILL.md` (`FakeProvider` integration tests covering blind isolation, CAS conflicts, ledger failures, and ordered `masterReviewPasses[]`).
- **M3 — Local `smartflows serve` + Web UI:**
  - Deliver cookie-authenticated localhost server (`127.0.0.1:4317`), SSE live streaming, startup PGID/worktree cleanup, and the 5-screen React SPA (Playwright/Vitest end-to-end UI gate & workbench tests against `FakeProvider`).

### 7.2 Phase 2: Always-On Dev Server & GitHub Automation (M4)

- **M4A — Linux Dev Server (`systemd` + Tailscale):** Validate unattended headless credential persistence (`claude setup-token`, `$CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth`) without an active desktop keyring; surface `loginExpiresAt` / auth warnings in the Inbox.
- **M4B — GitHub Issue/PR Integration:**
  - **Default Intake:** Built-in outbound **`gh` REST `ETag` poller** inside `smartflows serve` (`304 Not Modified` = 0 GitHub rate-limit cost; zero target-repo `.github/workflows/*.yml`; zero open ports; `allowedActors` single-user ToS guard; commits `tasks/<slug>` to `smartflows/<slug>` / Draft PR and posts Workbench links).
  - **Optional Actions Router:** **[RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner)** routing `Mac (when online) -> dev server` with cloud/`ubuntu-latest` fallback **disabled**, calling `smartflows trigger` on the host's `smartflows serve` (`exit 0` once queued).

### 7.3 Phase 3: Sandboxed Worktree Implementation Factory (M5)

- Add `smartflows implement` and `smartflows check` commands, `"full-factory"` / `"quick-build"` presets, and the optional `implementation` config block (`builder`, `checks`, `codeReviewPasses[]`, `integrationReviewPasses[]`, `worktreeSetupCmd`).
- Execute `03-task-graph.json` waves in `~/.smartflows/work/<repoId>/<runId>/` worktrees: Wave-0 shared contracts first, post-build diff-vs-`ownedPaths` + hot-file serialization, deterministic `typecheck && lint && test` gates *before* read-only repo-aware cross-family `codeReviewPasses[]` (checked by `LedgerVerifier`), `PLAN_INVALIDATED` escalation back to the Planning Workbench, and OS/VM builder sandboxing (**[Tart](https://github.com/cirruslabs/tart)** VMs on macOS, Docker/Bubblewrap on Linux, or RelayRunner isolated Linux VMs).

---

## 8. Risk Register & Mitigations

| # | Risk | Phase | Mitigation |
|---|---|---|---|
| **R1** | `opencode` (no native `--json-schema`) fails JSON extraction on reviews or task graphs | Phase 1 | Long-form plans stay native `.md`; JSON payloads are compact structured records backed by L5's Zod validation + 1 automatic repair retry. |
| **R2** | Silent API-key spend via ambient shell `*_API_KEY` vars or OpenCode stored API keys | Phase 1 | L2 strips all `*_API_KEY` vars; `doctor` verifies subscription auth (`claude auth status --json`, OpenCode provider auth type) before running. |
| **R3** | Multi-pass `masterReviewPasses[]` ping-pong indefinitely or human typo forces N-pass re-run | Phase 1 | Forward-only pass order ($1 \dots K$) with provenance validity + diff-since-Pass-1 spot-check, `maxAutoRevisionsPerInvocation` cap, and diff-based human edit approval. |
| **R4** | Long `master` run overwrites concurrent human IDE edits, or brief edit leaves silent stale plans | Phase 1 | CAS `expectedTargetSha256` check writes `.candidate-vN.md` + `CONFLICT` instead of overwriting; `briefSha256` flags `staleBrief` across artifacts. |
| **R5** | Snapshots/worktrees inside repo break Jest/`tsc`/IDE watchers or leak sibling plans | Phase 1 | All snapshots/worktrees live externally in `~/.smartflows/work/<repoId>/<runId>/` (`0700`) with `<tasksDir>` scrubbed, scoped `notes-for-run.md`, `git worktree prune`, and outside-read audit. |
| **R6** | Concurrent CLI / UI / `SKILL.md` commands corrupt `manifest.json` or `$CODEX_HOME/auth.json` | Phase 1 | Millisecond `task.lock` + `inFlight[]` conflict table (`pid` + `processStartTime` recovery) + CLI delegation to `serve` + `~/.smartflows/locks/<provider>.lock`. |
| **R7** | Localhost CSRF / DNS rebinding or prompt-injected secret exfiltration via web tools | Phase 1–2 | Token $\rightarrow$ `HttpOnly; SameSite=Strict` cookie + `Host`/`Origin` checks on `127.0.0.1:4317`; `claude --tools Read,Glob,Grep` & provider deny-lists block `WebFetch`/`webfetch`/shell; Phase 2 gated on `allowedActors`. |
| **R8** | Weekly vendor CLI updates alter flags or NDJSON event formats | Phase 1–2 | Tested CLI version bounds, recorded real-CLI parser fixtures, unknown stream events ignored cleanly, and `smartflows doctor` live checks. |

---

## 9. Explicit Non-Goals (MVP)

1. **No direct model API calls, API-key billing, or third-party OAuth token reuse** (Pi and Zed's Agent-SDK ACP wrapper are out).
2. **No custom YAML/JSON graph DSL, `"extends"` array-inheritance language, or drag-and-drop visual workflow builder** in MVP.
3. **No public unauthenticated internet exposure** of `smartflows serve` and **no multi-user subscription pooling** (personal single-user subscriptions only, per vendor ToS).
4. **No database dependency in Phase 1 MVP** (`tasks/<slug>/*.md` and `tasks/<slug>/data/*.json` are the sole durable store).
5. **No parallel code-writing worktrees in Phase 1 MVP** (deferred to Phase 3 M5 after planning proves its value in M0–M3).
