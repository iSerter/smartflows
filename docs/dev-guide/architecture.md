# SmartFlows Architecture & Engineering Guide

SmartFlows is a three-layer TypeScript system designed around a single premise: **orchestrate heterogeneous vendor coding-agent CLIs (`claude`, `agy`, `codex`, `opencode`) over existing developer subscriptions using deterministic code invariants, native Markdown prose, canonical JSON findings ledgers, and external workspace isolation.**

---

## 1. Three-Layer System Overview

```mermaid
flowchart TD
  subgraph Entrypoints["Thin Entrypoints"]
    UI["React 19 Web UI (5 Views)"]
    CLI["smartflows CLI (bin.ts)"]
    SKILL["Universal Agent Skill (.agents/skills/smartflows/SKILL.md)"]
  end

  subgraph L3["Layer 3: smartflows serve (src/server/)"]
    GUARD["Host DNS-Rebinding + Origin CSRF + HttpOnly SameSite=Strict Cookie"]
    API["Hono REST API + /api/events SSE Hub"]
    PROJ["Multi-Repo Registry (~/.smartflows/projects.json)"]
  end

  subgraph L2["Layer 2: Deterministic Engine (src/engine/ & src/schemas/)"]
    STATE["evaluateTaskState (Pure Artifact SHA-256 Preconditions)"]
    INV["Deterministic Inventory (00-context.json + ffprobe/ffmpeg)"]
    SNAP["External Scrubbed Snapshots (~/.smartflows/work/<repoId>/<runId>/)"]
    PAIR["Cross-Family Reviewer Pairing & Anti-Self-Review Fallbacks"]
    VER["Heading Validator + FindingsLedgerVerifier + Ordered Pass Provenance"]
    LOCK["Millisecond task.lock + runtime.json inFlight[] Matrix + CAS"]
    DAG["TaskGraph Validator (Wave-0 Contracts + ownedPaths Serialization)"]
  end

  subgraph L1["Layer 1: @iserter/cli-agents v0.3"]
    QUEUE["RunQueue + Cross-Process Locks (~/.smartflows/locks/<provider>.slot-N.lock)"]
    ENV["Strict Env Allowlist (Strips *_API_KEY & CLAUDE_CODE_*)"]
    VAL["JSON-Schema / Zod Validator + 1 Automatic Repair Retry"]
    PM["ProcessManager (0700 Temp Dirs + POSIX -pgid Termination)"]
    ADAPT["Providers: claude-code | antigravity | codex | opencode | fake"]
  end

  UI <-->|"REST + Cookie EventSource SSE"| GUARD
  GUARD --> API
  CLI -->|"Delegates if online, else direct"| API
  SKILL -->|"--detach + wait --until-pause"| CLI
  CLI --> STATE
  API --> PROJ
  API --> STATE
  STATE --> INV
  STATE --> SNAP
  STATE --> PAIR
  STATE --> VER
  STATE --> LOCK
  STATE --> DAG
  LOCK --> QUEUE
  QUEUE --> ENV
  ENV --> VAL
  VAL --> PM
  PM --> ADAPT
```

### Repository Module Map

```text
smartflows/
├── schemas/smartflows.schema.json     # Published JSON Schema for smartflows.json IDEs/forms
├── .agents/skills/smartflows/SKILL.md # Universal host-agent skill installed by `smartflows install`
├── src/
│   ├── schemas/
│   │   ├── config.ts                  # Zod config schemas (AgentConfig, ReviewPassConfig, slots)
│   │   ├── presets.ts                 # Built-in presets + whole-slot override resolver
│   │   ├── workflowLayers.ts          # Import-free layering of project + workflow, shared with the browser
│   │   ├── workflowCatalog.ts         # Workflow list for the form, Settings and CLI
│   │   ├── findings.ts                # Forward-compatible Finding (plan_section | code_location)
│   │   ├── artifacts.ts               # Canonical data/*.json & manifest.json Zod schemas
│   │   └── jsonSchemas.ts             # Closed draft-07 JSON Schemas passed to CLI --json-schema
│   ├── engine/
│   │   ├── inventory.ts               # 100% deterministic 00-context.json + ffmpeg keyframes
│   │   ├── snapshots.ts               # External ~/.smartflows/work/ snapshots & blindness audit
│   │   ├── headings.ts                # ATX heading parser (fence-aware) & 7-heading validator
│   │   ├── findingsLedgerVerifier.ts  # ActiveRequiredFindings & strict TypeScript FindingsLedgerVerifier
│   │   ├── state.ts                   # Pure evaluateTaskState & forward-only pass provenance
│   │   ├── locks.ts                   # Short task.lock, inFlight[] conflict matrix, CAS commits
│   │   ├── pairing.ts                 # Cross-family pairing (active team primary pool + overflow)
│   │   ├── rubrics.ts                 # Built-in rubrics (cross-review, plan-sufficiency, security)
│   │   ├── renderers.ts               # Deterministic JSON -> Markdown renderers
│   │   ├── taskGraph.ts               # Acyclic DAG check, Wave-0 contracts, ownedPaths serializer
│   │   ├── gitPolicy.ts               # git.autoCommit & git.ignoreIntermediateArtifacts
│   │   ├── configLoader.ts            # Config persistence, `doctor` health, batch cost preview
│   │   ├── workflowChange.ts          # Preview and token of a task's workflow change
│   │   ├── workflows.ts               # SmartFlowsEngine orchestrating all task lifecycle commands
│   │   └── implementation/            # Phase 3: git plumbing, gates, landing, scheduler, records
│   ├── buildInfo.ts                   # Version and buildId
│   ├── sandbox/                       # Local, Docker and Tart drivers, egress proxy, logins, guest runner
│   ├── cli/
│   │   ├── bin.ts                     # Commander CLI, --detach worker spawn, exit-42 gates, trigger
│   │   ├── implementCommands.ts       # implement, check, stop, open and the human decisions
│   │   ├── detach.ts                  # The shared --detach helper
│   │   ├── sandboxCommands.ts         # sandbox build and prune
│   │   ├── serverClient.ts            # Single-runner HTTP delegation & postToServer helper
│   │   └── installer.ts               # `smartflows install` & `smartflows init`
│   ├── github/                        # Opt-in M4B automation (disabled by default: github.enabled=false)
│   └── server/
│       ├── security.ts                # 0600 server.token, HMAC cookie (Secure over HTTPS), Host & Origin guards
│       ├── projectsRegistry.ts        # Multi-repo switcher persistence (~/.smartflows/projects.json)
│       ├── implementationRoutes.ts    # Build actions, records and diffs
│       ├── operations.ts              # Accepted work, activity token, refused starts
│       ├── projectWatcher.ts          # Changes on disk and from --direct runs
│       ├── githubRoutes.ts            # /api/alerts, /api/github/status, /api/github/trigger & task sync
│       └── app.ts                     # Hono REST routes, SSE hub, static dist/web SPA serving
└── web/src/                           # React 19 + Vite 6 + Tailwind v4 SPA (5 focused views)
```

> **Phase 2 Opt-In Extensions:** See [Opt-In GitHub Automation](./github-automation.md) (off by default via `github.enabled: false`) and [Always-On Linux Dev Server & Tailscale](./dev-server-tailscale.md).

---

## 2. Core Architectural Invariants

1. **Subscriptions Only, Never AI API Keys:**
   - SmartFlows never calls model HTTP APIs directly and never extracts OAuth tokens into third-party harnesses. Every invocation spawns the vendor's unmodified CLI binary (`claude`, `agy`, `codex`, `opencode`).
   - Child processes receive a strict environment allowlist stripping all `*_API_KEY` variables so ambient developer keys never trigger silent pay-per-token spend.
2. **Hybrid Storage — Native Markdown for Prose, Canonical JSON for Invariants:**
   - Long-form documents (`00-task-brief.md`, `01-plan-proposal-XX.md`, `02-master-plan.md`) are stored natively as `.md`—never escaped inside 20KB JSON string fields (which degrades prose quality, breaks `opencode` extraction, and prevents direct IDE editing).
   - Machine-counted records (`manifest.json`, `00-context.json`, `00-clarifications.json`, `00-notes.json`, `*-review-*.json`, `02-findings-ledger.json`, `02-decisions.json`, `03-task-graph.json`) live in Zod-validated `data/*.json`, from which human-readable `.md` views are deterministically rendered.
3. **Read-Only Planning & Reviews:**
   - Every planning step (clarify, propose, cross-review, master synthesis, master review, split) executes strictly with `mode: 'read-only'`—write, shell, web-exfiltration (`WebFetch`/`webfetch`), and untrusted MCP servers are disabled at the CLI layer. Only the SmartFlows engine writes files into `tasks/<slug>/`.
4. **Zero Mutable Stage Cursor:**
   - `data/manifest.json` stores artifact hashes and provenance—never a linear `currentStep` pointer. Readiness is computed purely by `evaluateTaskState(taskDir, manifest, config)` so unbounded human Workbench actions and direct IDE `.md` edits never desynchronize state.

---

## 3. Layer 1: `@iserter/cli-agents` v0.3 Hardening (`L1–L8`)

### 3.1 Enforced `mode: 'read-only'` Mapping Across Vendor CLIs (`L1`)

| Provider | Binary | Enforced `mode: 'read-only'` Flags & Isolation |
|---|---|---|
| `claude-code` | `claude` | `--print --output-format stream-json\|json --verbose --tools Read,Glob,Grep --allowedTools Read,Glob,Grep --permission-mode dontAsk --strict-mcp-config` (`--tools` removes `Bash`, `Edit`, `Write`, `WebFetch` from available built-in tools without injecting `/plan`'s `~/.claude/plans/` file-write prompt). |
| `antigravity` | `agy` | `--output-format stream-json\|json --no-server --disable-slash-commands --mode plan --sandbox` (prompt staged in a `0700` `mkdtemp` file; maps `--effort` and `--resume`). Read-only runs also pass a session-only `--settings` allowlist of read-only shell commands (`grep`, `find`, `ls`, ...): headless `agy` denies every other command and ends the turn with an empty response. The engine resumes such a session once before failing. |
| `codex` | `codex` | `exec --json --skip-git-repo-check --color never -C <cwd> --sandbox read-only --ephemeral` (omits `--ephemeral` and uses `exec resume <id>` only when session continuation is requested). |
| `opencode` | `opencode` | `run --standalone --archived --format json` + per-run `0700` `XDG_CONFIG_HOME` writing `<tmp>/xdg-config/opencode/opencode.json` with V2 `permissions` (`effect: "deny"` on `edit`, `write`, `patch`, `shell`, `bash`, `webfetch`, `websearch`, `browser`, `question`, and `read: *.env*`) and `mcp: { servers: {} }`, while keeping auth credentials intact in `XDG_DATA_HOME` (`~/.local/share/opencode`). |
| `fake` | in-memory | Test double that replays scripted outputs/events and fails with `file-write-blocked` if a step attempts `writeFiles` in `read-only` mode. |

### 3.2 Subprocess Safety, Validation & Cross-Process Locks (`L2–L8`)

- **Strict Env Allowlist (`L2`, `envAllowlist.ts`):** Passes only standard POSIX/XDG/keychain variables (`PATH`, `HOME`, `USER`, `LANG`, `TERM`, `TMPDIR`, `SSH_AUTH_SOCK`, `XDG_*`, `CODEX_HOME`, `CLAUDE_CODE_OAUTH_TOKEN`, `PWD`) while rejecting `/_API_KEY$/i` and `CLAUDECODE` / `CLAUDE_CODE_*` session sockets.
- **Zero-Token Subscription Probes (`L3`, `detection.ts`):** Executes `claude auth status --json`, `agy login --status` (+ `agy usage --json`), `codex login status`, and `opencode auth list` (`verifyOpenCodeModelSubscription` allows built-in `opencode/*-free`, `opencode-go/*`, and OAuth providers while blocking stored third-party pay-per-token API keys).
- **Uniform `CliRunResult.text` & Error Classification (`L4`):** Normalizes final assistant Markdown/text into `result.text` across all providers in both `stream-json` and `json` modes, and classifies `quota-exceeded` and `provider-not-authenticated` (including expired tokens/keys) for automatic cross-family fallback.
- **Schema Validation + 1 Repair Turn (`L5`, `schemaValidator.ts`):** Validates structured outputs against both JSON Schema and caller Zod schemas (`validateOutput`). On malformed JSON or field mismatch, runs 1 automatic repair turn passing exact field errors (resuming `sessionId` when available) before failing with `tool-validation-failed`.
- **POSIX Process-Group Termination (`L6`, `processManager.ts`):** Spawns each CLI with `detached: true` (`pgid === child.pid`) and escalates `SIGINT` $\rightarrow$ `SIGTERM` $\rightarrow$ `SIGKILL` to `-child.pid` so grandchild tools and embedded language servers never leak zombies. Supports independent cancellation of concurrent runs on the same provider.
- **Reported Model & Family (`L7`, `modelFamily.ts`):** Extracts `reportedModel` from CLI telemetry (`modelSource: 'reported' | 'configured'`) and resolves canonical `family` (`anthropic`, `google`, `openai`, `other`).
- **Cross-Process Provider Lockfiles (`L8`, `runQueue.ts`):** Coordinates concurrency limits (`claude-code: 2`, `antigravity: 2`, `codex: 1`, `opencode: 1`) across separate OS processes via atomic `wx` slot lockfiles (`~/.smartflows/locks/<provider>.slot-N.lock`) storing `{ pid, processStartTime, runId }`. Dead lock owners are reaped safely by comparing `ps -p <pid> -o lstart=` against `processStartTime` to prevent PID-reuse false positives.

---

## 4. Layer 2: Deterministic Engine Mechanics

### 4.1 External Scrubbed Snapshots & Cooperative Blindness (`snapshots.ts`)

Planners and reviewers never run directly inside your main git working copy:

1. **External Detached Worktree (`~/.smartflows/work/<repoId>/<runId>/`, mode `0700`):**
   - Created via `git worktree add --detach` **outside** the repository so nested `package.json` / `tsconfig.json` copies never break `tsc`, Vitest/Jest, ESLint, Docker build contexts, or IDE watchers, and sibling plans never sit `../../../` away.
2. **Working-Tree Overlay (`includeWorkingTreeInSnapshots: true`):**
   - Uncommitted edits, deletions, and untracked non-ignored files *outside* `<tasksDir>` are overlaid onto the snapshot (`dirtyPathsApplied[]` in `00-context.json`) so briefs about in-progress local code see live edits.
3. **Complete `<tasksDir>` Scrubbing & Scoped Notes:**
   - Immediately after snapshot creation, `<snapshot>/<tasksDir>/` is **deleted completely**.
   - Only authorized inputs for that specific run are staged back into `<snapshot>/<tasksDir>/<slug>/`:
     - **Blind runs:** `00-task-brief.md`, `data/00-context.json`, `00-clarifications.md` (if present), `.smartflows/assets/`, and a freshly rendered **`notes-for-run.md`** containing **only** notes explicitly scoped to that run (`inputNoteIds`)—never full `00-notes.md`, which may mention earlier plans.
     - **Informed runs:** Adds active proposals, reviews, and Master Plan files in scope.
4. **Post-Run Cooperative Blindness Audit:**
   - Because read-only CLI sandboxes block *writes* rather than reads of world-readable host paths, `auditOutsideSnapshotReads` scans every `tool-call` event after each blind run. Any path resolving outside `<snapshotDir>` flags `blindnessViolated: true` and `outsideReads[]` in `manifest.json` and surfaces a warning banner in the Workbench.

### 4.2 Cross-Family Reviewer Pairing (`pairing.ts`)

- **Active Team Primary Pool:** `assignCrossReviewers` and `selectMasterPassReviewers` prioritize the active `planning.proposals.agents` team first (so a 2-agent `plan-standard` run with `claude-opus` + `agy-gemini` pairs those two directly with each other without unexpectedly spawning a 3rd catalog agent). Inactive catalog agents in `config.agents` act strictly as an overflow/fallback pool.
- **Anti-Self-Review Invariant:** Reviewers must satisfy `reviewer.agentId !== author.agentId` (and never share `(provider, model)`), preferring distinct `family` peers first and tagging `sameFamilyWarning: true` only when falling back to same-family different-harness peers under `"all-peers"`. Runtime fallbacks on `quota-exceeded` / `provider-not-authenticated` preserve `avoidAgentIds: [targetAuthor]` so a fallback can never self-review.

### 4.3 Two-Step Synthesis, `FindingsLedgerVerifier` & Forward-Only Review Passes

```mermaid
sequenceDiagram
  participant Engine as SmartFlowsEngine
  participant Synth as synthesis.agent (Read-Only)
  participant Verifier as HeadingParser + FindingsLedgerVerifier
  participant P1 as Pass 1: sufficiency (Cross-Family)
  participant P2 as Pass 2: security (Cross-Family)

  Engine->>Synth: Step A (stream-json) -> Native Markdown 02-master-plan.md (v1)
  Synth-->>Verifier: Validate 7 required ## headings (1 retry if missing), parse headings H[]
  Engine->>Synth: Step B (--json-schema) -> 02-findings-ledger.json + 02-decisions.json
  Synth-->>Verifier: Verify 100% ActiveRequiredFindings & real targetHeading in H[] (1 retry on gap)
  Engine->>P1: Review Master v1
  P1-->>Engine: approved: true (verified on sha_v1)
  Engine->>P2: Review Master v1
  P2-->>Engine: approved: false, blockingIssues: [M-R02-B01]
  Engine->>Synth: Auto-revise v2 with revisionCause { passId: "security", reviewId: "M-R02" }
  Synth-->>Verifier: Re-verify headings + FindingsLedgerVerifier (includes M-R02-B01)
  Note over Engine,P1: Pass 1 stays valid via provenance (zero backward ping-pong!)
  Engine->>P2: Re-verify Pass 2 on Master v2 (+ diff since sha_v1)
  P2-->>Engine: approved: true
```

1. **`ActiveRequiredFindings` (`findingsLedgerVerifier.ts`):**
   - Dynamically computed union of every `mustAdoptIdeas[]` item and `BLOCKER`/`MAJOR` finding across reviews of `status === 'active'` proposals, plus every `BLOCKER`/`MAJOR` `blockingIssues[]` entry from Master Plan reviews.
   - Carried-forward resolutions remain valid across revisions unless reopened (`reopensFindingId`) or citing a `targetHeading` no longer present in `02-master-plan.md`.
2. **Strict `FindingsLedgerVerifier` Rules:**
   - `"adopted"`: `targetHeading` must match a parsed `#`/`##`/`###` heading (ignoring fenced code blocks) in `02-master-plan.md` AND `summaryOfChange` $\ge 20$ chars.
   - `"rejected"`: `rationale` $\ge 40$ chars.
   - `"superseded_by_human_note"`: `noteId` must exist in `data/00-notes.json` with explanation $\ge 15$ chars.
3. **Provenance Validity Across Ordered `masterReviewPasses[]` (`state.ts`):**
   - Passes $P_1 \dots P_K$ run strictly in forward order. When Pass $P_k$ requests changes, **`synthesis.agent`** (always the reviser, never the critic) produces a new revision tagged `revisionCause: { passId: P_k.id, reviewId }`.
   - Earlier passes $P_j$ ($j < k$) remain **`provenance`-verified** as long as every subsequent revision has a `revisionCause` from a later pass whose blocking findings are 100% accounted for in `02-findings-ledger.json`. Later passes also receive the unified diff since $P_1$'s verified SHA for regression spot-checking.
4. **Diff-Based Human Edit Approval:**
   - When a human edits `02-master-plan.md` directly after `lastVerifiedSha256`, `evaluateTaskState` detects the hash delta (`HUMAN_EDITED_DIFF_READY`), runs zero-token heading + `FindingsLedgerVerifier` validation, computes `diffSinceLastVerified`, and allows direct human approval (`{ status: "APPROVED", approvedSha256, passesVerifiedOnSha256 }`) without forcing N expensive re-reviews for prose tweaks.

### 4.4 Two-Tier Task Concurrency & Compare-and-Swap (`locks.ts`)

1. **Short Metadata Mutex (`tasks/<slug>/.smartflows/task.lock`):**
   - Held for **milliseconds only** during sequential ID allocation (`P03`, `P01-R02`, `NOTE-02`), `inFlight[]` registration, CAS checks, and atomic file renames.
2. **In-Flight Run Registry (`runtime.json -> inFlight[]`) & Command Conflict Matrix:**
   - Tracks `{ runId, command, inputs[], outputs[], pid, processStartTime }`. Dead `(pid, processStartTime)` entries are automatically reaped while preserving `.smartflows/staging/`.

   | Starting $\downarrow$ / In-Flight $\rightarrow$ | `propose` | `review-proposal` | `review-master` | `master` | `split` |
   |---|---|---|---|---|---|
   | **`plan`** | **Block** (`--force`) | **Block** (`--force`) | **Block** | **Block** | **Block** |
   | **`propose`** | Allowed | Allowed | Allowed | Warn | Allowed |
   | **`review-proposal`** | Allowed | Allowed | Allowed | Warn | Allowed |
   | **`review-master`** | Allowed | Allowed | Allowed | **Block** | **Block** |
   | **`master`** | **Block** (`--force`) | **Block** (`--force`) | **Block** | **Block** | **Block** |
   | **`approve`** | Allowed (warn) | Warn | **Block** | **Block** | **Block** |
   | **`split`** | Allowed | Allowed | **Block** | **Block** | **Block** |

   While a `plan` runs, another `plan` and `master` are refused, also with `--force`.

3. **Optimistic Compare-and-Swap (CAS) for IDE Edits:**
   - `runMaster` records `expectedTargetSha256` of `02-master-plan.md` before starting. Inside `task.lock` at commit time, if `02-master-plan.md` changed on disk while the agent ran, SmartFlows **never overwrites the human's file**—it writes `.smartflows/staging/02-master-plan.candidate-vN.md` (+ candidate JSONs) and sets `manifest.conflict`, surfacing 3-way resolution (*Keep Human*, *Accept Candidate*, *Synthesize Merge*).
4. **Resolving a Conflict:**
   - `manifest.conflict` stays until the commit that resolves it. If a merge or an accept fails before that, all three choices remain. A failed merge also leaves its scoped note.
   - A choice applies only to the conflict it was made for, identified by `detectedAt` and `candidatePath` and checked again under `task.lock`. A merge checks it when its run is registered, so a conflict resolved meanwhile means that no agent starts.
   - While a `master` run is live, *Keep Human* and *Accept Candidate* are refused (HTTP `409`), and the conflict matrix refuses a second merge. A choice for a conflict that is gone or was replaced is refused with `409` too.
   - *Accept Candidate* expects the plan as it was when the conflict was detected. After a later edit nothing is overwritten: the candidate is staged again under a new conflict and the call fails with `409`. Accepting again commits it. A merge likewise stages a new candidate if the plan is edited while it runs.
5. **State After a Run with a Broken Config:** if `smartflows.json` can no longer be loaded when a command has finished its work, the returned state is evaluated with the configuration the run used, so finished work is not reported as failed. Any other error is still thrown. Nothing is started with that configuration.

### 4.5 Workflows: Layering, Accessors and Change

```text
smartflows.json ─┐
                 ├─ flattenWorkflow(raw, choice, presets) ─ plain raw config ─┬─ resolveEffectiveConfig (Node)
manifest.workflow┘        src/schemas/workflowLayers.ts                       └─ computePreviewEffective (browser)
```

- **Layering.** `workflowLayers.ts` imports nothing, so Node and the browser apply the same [precedence rule](./quickstart.md#precedence-rule). The choice is `null` (follow the project) or a name. `manifest.workflow` stores only the name; `manifest.preset` is still written for older versions but never used to resolve.
- **Three accessors.** `getProjectConfig()` follows the project (paths, task lists, `server`, `github`, sandbox registry). `requireTaskConfig(slug)` is for commands that run or gate work, and throws on a missing workflow. `getTaskConfig(slug)` never throws because of a workflow: it returns the project's config plus an `issue`, for reading, stopping and dismissing.
- **One command, one configuration.** A command resolves once and passes the result to its nested steps.
- **Lease check.** `registerInFlightCommand` receives the workflow choice the command resolved and compares it with `manifest.workflow` under `task.lock`. If another process changed it, the command is refused before any agent starts.
- **The `plan` lease.** `runPlanBatch` holds a `plan` lease from before context building through Clarify, proposals and cross-reviews. It ends before the final status and `task-updated`, also on a pause at the Clarify Gate and on failure.
- **`workflowIssue`.** `evaluateTaskState` reports it for an open task whose workflow is missing or unavailable: nothing can be approved, split or built, no pass counts as verified and the task is never ready to merge. It adds no badge; the UI lists the task under "Needs your attention". Closed tasks stay viewable.
- **Change and token.** `previewTaskWorkflow` evaluates the task under both configs (`workflowChange.ts`) and returns the effects with a token: a hash of both choices and configs, the plan, ledger and review hashes, the approval and the effects. `setTaskWorkflow` recomputes it under `task.lock` and writes only if it matches. Over HTTP these are `POST /api/tasks/:slug/workflow/preview` and `POST /api/tasks/:slug/actions/set-workflow`.
- **Rubric identity.** A review verifies a pass only if both the pass ID and the rubric match.

### 4.6 Subtask DAG Validation & `ownedPaths` Auto-Serialization (`taskGraph.ts`)

- Requires human `status: "APPROVED"` (refusing machine `"APPROVED_AUTO"` unless `allowAutoApproveForSplit: true`).
- Validates unique IDs and zero dependency cycles via topological sort.
- Locks `isSharedContractWave0` / `wave: 0` subtasks ahead of all subsequent waves.
- Conservatively compares `ownedPaths[]` globs across subtasks scheduled in the same wave; any overlapping pair (e.g. `src/server/**` and `src/server/security.ts`) automatically receives a `dependsOn` edge, increments downstream wave numbers, and records the adjustment in `autoSerializedOverlaps[]`.

---

### 4.7 Implementation Factory (`implementation/` and `src/sandbox/`, Experimental)

The workflow is in the [Implementation Factory](./implementation-factory.md) guide, and the trust model in [Sandboxing](./sandboxing.md). These rules hold everywhere:

1. **Builder code runs only through a driver.** Builders, setup, checks, repository hooks and reviews run through `sandbox/registry.ts`: with the default backend `local` directly on this machine, after a recorded human consent, otherwise in a sandbox. SmartFlows itself only handles git objects, with hooks, filters and attributes of the built tree switched off (`gitPlumbing.ts`).
2. **State is computed, not stored.** Write-once JSON records and git facts go into the pure function `evaluateImplementationState`. A crash leaves nothing to repair by hand.
3. **Every gate is tied to a tree SHA.** A pass is never carried over to different code. A review survives a rebase only if the patch is the same.
4. **Landed subtasks are frozen.** `amendSplit.ts` puts them back unchanged when a plan is split again.
5. **The primary checkout is not touched**, except for `tasks/<slug>/`. Branches advance by compare-and-swap.

| Module | Role |
|---|---|
| `service.ts` | Behind the thin methods of `SmartFlowsEngine` |
| `scheduler.ts`, `waveGate.ts` | Order of subtasks and waves |
| `subtaskRunner.ts` | One subtask: build, audit, hooks, checks, review, repair |
| `builder.ts`, `codeReview.ts`, `checks.ts`, `setup.ts`, `hooks.ts` | The single phases |
| `landing.ts`, `integrationBranch.ts` | Rebase, commit, compare-and-swap, crash recovery |
| `activity.ts` | What a running build is doing, for display only |
| `openResult.ts` | `smartflows open`: folders with a result, without running code |
| `keepAwake.ts` | Keeps the machine awake during a run |
| `localConsent.ts` | Whether a human agreed to build on this machine. Stored in `~/.smartflows/local-mode/`, never in the repository |
| `records.ts`, `state.ts` | Records and the state computed from them. A check counts only in the environment it ran in |
| `sandbox/registry.ts`, `sandbox/drivers/` | Sandbox sessions, ownership and cleanup |
| `sandbox/authBridge.ts`, `sandbox/egressProxy.ts` | Logins and allowed hosts |

**Lock order:** the landing lock first, then `task.lock`.

#### Activity: display data only

While `implement` runs, `ActivityReporter` keeps one map by scope and writes the whole snapshot atomically to `.smartflows/implement-activity.json`, only when a phase or agent changes. The file is removed at the end. **No engine decision reads it**: state comes from records and git, and a stale or damaged file must not be able to change it.

`overlayActivity` adds the file to the state in the read path, only for the CLI and the UI, and only while a live `implement` lease has the ID stored in the file. So a crash leaves nothing misleading. It turns `ready` into `in-progress` and adds `workDir`. The time of the last output is the modification time of the agent's log. `evaluateImplementationState` stays pure, and `04-implementation.md` is rendered from the pure state, so it holds no activity times or local paths.

#### Opened results

`smartflows open` uses `HardenedGit` for worktrees, so that no hook or filter of model-written code runs. A paused subtask is restored from its checkpoint into a standalone repository with no remote or link to yours. Folders go to `~/.smartflows/open/<repoId>/`, and the index `+index.json` there records every folder that `open` made, also with `--path`. Only those are updated or removed. Nothing is written into the opened folder.

---

## 5. Layer 3: `smartflows serve` Security & Web UI (`src/server/` & `web/`)

- **Localhost CSRF & DNS-Rebinding Defense (`security.ts`):**
  1. Binds `127.0.0.1:4317` by default.
  2. Every HTTP request checks `Host` against an explicit allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`, plus configured `server.allowedHosts`) to defeat DNS rebinding.
  3. Every mutating request (`POST`, `PUT`, `PATCH`, `DELETE`) validates `Origin` (and rejects `Sec-Fetch-Site: cross-site`) to defeat browser drive-by CSRF.
  4. Bootstrap secret `~/.smartflows/server.token` (`0600`) is delivered in the `#token=...` URL fragment (never sent over HTTP query lines or `Referer` headers), exchanged at `POST /api/session` for an HMAC-SHA256 signed `HttpOnly; SameSite=Strict` cookie (`sf_session`), and immediately scrubbed from `window.location`.
  5. Native browser `EventSource('/api/events')` authenticates automatically via the `HttpOnly` cookie with zero `?token=` query leaks.
- **Single-Runner CLI Delegation (`serverClient.ts`):**
  - When `smartflows serve` is active locally, CLI invocations authenticate via `X-SmartFlows-Token`, register `cwd` in `~/.smartflows/projects.json`, and delegate execution to `serve` so one Node.js process owns `RunQueue`, `$CODEX_HOME`, and live SSE streams.
- **Outdated server (`buildInfo.ts`, `probeLocalServer`):** `buildId` is a content hash of the non-test files in `src/`, injected by `tsup`, or computed at start when running from source. `/api/health` returns it with the version. When it differs or is missing, actions that start or change work are refused. `stop` writes the stop request directly, which the runner reads. `cancel` is still sent, because only that process can abort its agents. `trigger` does not check, and `doctor` warns.
- **Detach (`detach.ts`):** the parent confirms the batch, starts the child with `--yes`, and waits until the child holds a lease with its PID, or has a history entry with that `pid` that started after the spawn. The run history in `runtime.json` records `pid` for this. `implement` waits for its new run record instead.

### 5.1 Live State: Events Only Say What to Load Again

An event never carries state for the page. It names what changed, and the page loads that from the normal API. So a lost or repeated event cannot show wrong data. The one exception is the output of a running agent, which the Runs panel shows directly.

| Event | Loads again |
|---|---|
| `agent-cli-event` | Nothing. Agent output for the Runs panel. |
| `agent-run-started`, `task-activity`, `implementation-updated`, `task-updated` | The task and the task list. With the badge `ERROR`, also the alerts. |
| `agent-run-finished` | The task, the task list and the alerts |
| `project-updated` | Everything of the repository, except Doctor and previews |
| `projects-updated` | The list of repositories |

`task-activity` means "something about this task changed", for example a lease, a note or a file. GitHub sync reacts only to `task-updated` and `agent-run-finished`, so the other types can never start one (`src/github/manager.ts`).

### 5.2 Accepted Work, Activity Token and Start Handshake (`operations.ts`)

- **Operations:** the server records work from the request until its last step ends. Leases in `runtime.json` cover only single steps and begin later. While an operation is active, the routes report the badge `RUNNING` or `IMPLEMENTING`. The engine, the CLI and GitHub sync still see the plain badge.
- **Activity token:** `GET /api/tasks`, `GET /api/tasks/:slug` and `POST /api/tasks` return `activity: { token, operations }`. The token changes with every start and every result, but not with the brief or notes. The UI sends it back as `expectedActivity`. If it is outdated, the server answers `409 STALE_ACTIVITY` and starts nothing. A client that sends no token, such as the CLI, skips this check.
- **Second plan:** a second `plan` for the same task is refused with `409 ALREADY_RUNNING`, with or without a token.
- **Handshake:** a start request is answered when its work has begun or failed, and after 3 seconds at the latest. So a conflict or a missing task is an HTTP error, and the first read after `queued` shows the run.
- Operations live in memory. A restart ends the work and the record together.

### 5.3 File Watcher (`projectWatcher.ts`)

An IDE, `git` and `smartflows --direct` change files without going through the server. The watcher reports these changes with `fs.watch`, without polling.

- **Allowlist:** `.md` and `.json` files of a task, `.smartflows/runtime.json`, `.smartflows/implement-activity.json`, `smartflows.json` and the worktree index. Everything else is ignored. This matters, because every status read creates and deletes `task.lock`. If that counted, each read would cause the next one.
- **Timing:** changes are grouped per task until 300 ms pass without another one, for 1 second at most.
- **Delivery:** to open pages only. Saving a file in an IDE never starts a GitHub sync.
- **Lifetime:** a repository is watched once a page has read it, while a page is connected and for 60 seconds longer.
- **Fallback:** if recursive watching is not available, or the system runs out of watchers, the repository gets one watcher per directory. If that fails too, the server logs one warning, and changes appear when the window gets focus.
- `createSmartFlowsApp({ watchFiles: false })` turns it off, for tests.

### 5.4 Client Data (`web/src/state/`)

- **`queries.ts`:** every server answer lives in a TanStack Query cache under a key with its repository and task. A view can therefore never show data of another one, and loading, failed and empty are separate states.
- **`sync.ts`:** the only place that decides what to load again. It groups events for 250 ms and allows one request in flight per key, plus one that follows it. It also loads everything on screen after each connection and when the window gets focus. A hidden tab waits until it is visible.
- **`actions.ts`:** all start and undo buttons go through one guard. It blocks a second click at once and stays busy until the page shows the result.
- **`eventsWorker.ts`:** a `SharedWorker` holds one `/api/events` connection for all tabs, because browsers allow only about six connections per server over HTTP/1.1. Tabs report every 30 seconds that they are alive and are dropped after 3 minutes of silence. A tab that joins or returns loads its data again. After an expired session there is one check for all tabs, and one sign-in is enough.
- **`tabStream.ts`:** the tab's side. If the worker is missing or does not load, the tab opens its own stream and closes it while hidden.
- **`sseConnection.ts`:** the connection itself with its reconnect delay and session check. Used by both.

---

## 6. Filesystem Layout & Forward-Compatible Phase 2 / Phase 3 Seams

### 6.1 Disk Layout

```text
# Inside each target repository:
tasks/<slug>/
├── 00-task-brief.md                        # Human brief (native Markdown)
├── 00-clarifications.md                    # Rendered Q&A from data/00-clarifications.json
├── 00-notes.md                             # Rendered human directives
├── 01-plan-proposal-01..NN.md              # Native Markdown plans (validated for 7 ## headings)
├── 01-plan-proposal-XX-review-01..MM.md    # Rendered cross-reviews
├── 02-master-plan.md                       # Native Markdown Master Plan (CAS-protected)
├── 02-decision-summary.md                  # Rendered 1-page executive digest
├── 02-findings-ledger.md                   # Rendered 100% adoption/rejection findings ledger & decisions
├── 02-master-plan-review-01..MM.md         # Rendered Master Plan pass reviews
├── subtasks/TNN-<slug>.md                  # Rendered Subtask DAG wave specs (post-APPROVE & split)
├── 04-implementation.md                    # Rendered build summary (Phase 3)
├── data/                                   # Committed canonical JSON records (2-space pretty JSON)
│   ├── manifest.json
│   ├── 00-context.json
│   ├── 00-clarifications.json
│   ├── 00-notes.json
│   ├── 01-plan-proposal-XX-review-YY.json
│   ├── 02-findings-ledger.json
│   ├── 02-decisions.json
│   ├── 02-master-plan-history/v01..vNN.md
│   ├── 02-master-plan-review-YY.json
│   ├── 03-task-graph.json
│   └── 04-implementation/                  # Write-once build records (Phase 3)
└── .smartflows/                            # Gitignored task-local runtime directory
    ├── task.lock
    ├── runtime.json                        # Live leases and run history, with each run's pid
    ├── implement-activity.json             # What a running build does; display only
    ├── staging/
    ├── assets/                             # Deterministic ffmpeg keyframe PNGs
    └── logs/                               # Full prompts & NDJSON CLI event transcripts

# Outside all repositories:
~/.smartflows/
├── projects.json                           # Registered local repos for multi-repo Web UI
├── server.token                            # Mode 0600 localhost session bootstrap secret
├── open/<repoId>/                          # Folders made by `open`, and +index.json
├── locks/<provider>.slot-N.lock            # Cross-process provider concurrency & cooldown locks
└── work/<repoId>/<runId>/                  # Mode 0700 scrubbed detached worktree snapshots
```

### 6.2 Extension Seams Used by Phase 2 & Phase 3

Four Phase 1 contracts were designed to be polymorphic, so Phase 2 (Always-On Dev Server & GitHub Intake) and Phase 3 (Sandboxed Implementation) could build on them without schema migrations:
1. **`Finding.anchor` Discriminated Union (`findings.ts`):** Already supports `{ kind: "plan_section", targetId, heading? }` (Phase 1) and `{ kind: "code_location", file, startLine?, endLine? }` (Phase 3).
2. **Target-Agnostic `FindingsLedgerVerifier` (`findingsLedgerVerifier.ts`):** Already validates both Phase 1 plan resolutions (`adopted | rejected | superseded_by_human_note`) and Phase 3 code-review resolutions (`fixed | rejected_false_positive | plan_invalidated` with `citedFile`/`citedTest`).
3. **Uniform `ReviewPassConfig` (`config.ts`):** Shared across `planning.masterReviewPasses[]` today and `implementation.codeReviewPasses[]` / `integrationReviewPasses[]` in Phase 3.
4. **Approval Provenance (`artifacts.ts`):** Distinguishes human `"APPROVED"` from machine `"APPROVED_AUTO"`, gating `split` and Phase 3 worktree code execution on explicit human sign-off by default.
