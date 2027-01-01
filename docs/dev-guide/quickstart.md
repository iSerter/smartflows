# SmartFlows Developer Quickstart

SmartFlows (`@iserter/smartflows`) is a local-first, human-on-the-loop multi-agent planning engine and Web UI. It orchestrates **2 to 4+ coding-agent CLIs** (`claude`, `agy`, `codex`, `opencode`) strictly over your **existing vendor subscriptions**—never raw AI API keys—to produce blind competing plans, cross-family reviews, a 100% findings-ledger-verified Master Plan, and an execution-ready Subtask DAG.

---

## 1. Prerequisites

- **Node.js `>= 22`** and **`git`**
- **2 or more signed-in coding-agent CLIs** on your `PATH`:
  - **Claude Code (`claude`):** `claude login` (Pro / Max subscription via `claude.ai`)
  - **Antigravity (`agy`):** `agy login` (Google OAuth subscription)
  - **Codex (`codex`, optional 3rd/4th agent):** `codex login` (ChatGPT subscription)
  - **OpenCode (`opencode`, optional 3rd/4th agent):** works out of the box with built-in free models (`opencode/deepseek-v4.1-flash-free`) or subscription integrations (`opencode-go/*`, GitHub Copilot)
- **Optional media tools:** `ffmpeg` and `ffprobe` (`brew install ffmpeg` on macOS) for deterministic video keyframe extraction when task briefs reference `.mp4`/`.mov`/`.webm` files.

---

## 2. Installation & One-Time Global Setup

### Option A: Install from npm (Recommended)

```bash
npm install -g @iserter/smartflows
smartflows install
```

*(Zero-install alternative: `npx @iserter/smartflows install`)*

### Option B: Build & Install from Local Source

```bash
git clone https://github.com/iSerter/smartflows.git
cd smartflows
pnpm install
pnpm build
node dist/cli/bin.js install
```

### What `smartflows install` Sets Up
1. **Global Agent Skills:** Installs `SKILL.md` into:
   - `~/.agents/skills/smartflows/SKILL.md` (used by Antigravity `agy`, OpenCode, and Codex)
   - `~/.claude/skills/smartflows/SKILL.md` (used by Claude Code)
2. **Version-Independent CLI Binary (`~/.local/bin/smartflows`):** Symlinks `smartflows` into `~/.local/bin` so the command stays on `PATH` even when switching Node versions via `nvm` or running inside non-interactive AI agent subshells.
3. **Subscription Health Check:** Runs `smartflows doctor` automatically.

---

## 3. Verify Subscription Health (`smartflows doctor`)

Before launching runs in any project, verify your CLI installations and subscription logins:

```bash
smartflows doctor
```

Example output:

```text
SmartFlows Doctor — /Users/you/Projects/your-app
Preset: plan-standard (smartflows.json) · Overall: HEALTHY

Configured Agents:
  ✔ claude-opus   [claude-code v2.1.353 · opus · anthropic] — Signed in via claude.ai (max_5x)
  ✔ agy-gemini    [antigravity v1.6.1 · gemini-4-neon-high · google] — Signed in as you@example.com (Google OAuth).
  ⚠ codex         [codex v0.169.0 · gpt-5.3-codex · openai] — Not logged in to Codex CLI (`codex login`). → fallback: opencode
  ✔ opencode      [opencode v2.5.1 · opencode/deepseek-v4.1-flash-free · other] — Verified built-in free OpenCode model

Tools: git=/usr/bin/git · ffmpeg=/opt/homebrew/bin/ffmpeg · ffprobe=/opt/homebrew/bin/ffprobe
```

> **Subscription Guardrail:** SmartFlows automatically strips all `*_API_KEY` environment variables (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`, etc.) from spawned CLI subprocesses so an exported shell key never silently triggers pay-per-token billing.

---

## 4. End-to-End CLI Walkthrough (In Any Repository)

You can use SmartFlows inside **any** git repository—zero config files are required to start (it defaults to the `plan-standard` 2-agent preset).

### Step 1: Initialize Project Config (Optional)

```bash
cd /path/to/your-project

# Writes smartflows.json and registers this repo in ~/.smartflows/projects.json for the Web UI
smartflows init --preset plan-standard
```

*(Add `--lean-pr` if you want intermediate proposal/review drafts gitignored while keeping `00-task-brief.md`, `02-master-plan.md`, `02-findings-ledger.md`, `02-decision-summary.md`, and `subtasks/*` tracked.)*

### Step 2: Create a Task & Write the Brief

```bash
smartflows new 01-realtime-sync
```

Edit `tasks/01-realtime-sync/00-task-brief.md` in your IDE (or pass `--brief-file ./my-notes.md` during `new`).
- If your brief references a video or image inside the repo or task folder (e.g. `` `demo.mp4` ``), SmartFlows automatically probes dimensions/codecs via `ffprobe` and extracts PNG keyframes into `tasks/01-realtime-sync/.smartflows/assets/` so read-only planners can inspect the frames.

### Step 3: Run Blind Multi-Agent Planning & Cross-Reviews

```bash
smartflows plan 01-realtime-sync
```

What happens under the hood:
1. **Deterministic Inventory (`data/00-context.json`):** 100% TypeScript code builds a framing-neutral repo file map, `package.json` scripts summary, `AGENTS.md`/`CLAUDE.md` list, and media frame metadata.
2. **Conditional Clarify Gate:** A fast read-only pass checks strictly for product/UX/scope ambiguities that reading the codebase cannot answer.
   - If `questions.length === 0`, planning continues immediately.
   - If questions exist, `smartflows plan` pauses cleanly with **exit code `42`**. Answer them in the Web UI or via CLI, then re-run `smartflows plan`:
     ```bash
     # Accept recommended defaults, or answer specific question IDs:
     smartflows clarify 01-realtime-sync --answer Q1="File-backed JSON" --defaults
     smartflows plan 01-realtime-sync
     ```
3. **Blind Parallel Proposals (`01-plan-proposal-01..02.md`):** `claude-opus` and `agy-gemini` run concurrently in `mode: 'read-only'` inside isolated external snapshots (`~/.smartflows/work/<repoId>/<runId>/`) with `<tasksDir>` scrubbed so neither planner can see the other's draft. Required `##` headings are validated deterministically.
4. **Cross-Family Reviews (`01-plan-proposal-XX-review-01.md`):** Each planner cross-reviews the peer family's proposal (while comparing sibling plans side-by-side to extract `findings[]`, `factChecks[]`, `mustAdoptIdeas[]`, and `designForks[]`), then pauses at the **Open Planning Workbench**.

### Step 4: Iterate at the Workbench & Synthesize the Master Plan

At the Workbench, there are **zero iteration caps**. You can go straight to Master Plan synthesis or trigger additional proposals and reviews—with or without extra notes:

```bash
# Optional: ask for an additional informed (or --blind) proposal with extra direction
smartflows propose 01-realtime-sync --agents claude-opus --notes "Keep WebSocket payloads binary" --auto-review

# Optional: run an extra security review pass on P01 or on master
smartflows review 01-realtime-sync --target P01 --rubric builtin:security

# Optional: mark an abandoned proposal inactive so its findings leave the active findings ledger gate
smartflows archive-proposal 01-realtime-sync P02

# Synthesize 02-master-plan.md + 100% verified 02-findings-ledger.md + run masterReviewPasses[]
smartflows master 01-realtime-sync
```

During `smartflows master`:
- **Step A** emits native Markdown `02-master-plan.md` (validated for all 7 required `##` headings).
- **Step B** emits `data/02-findings-ledger.json` and `data/02-decisions.json`, verified in TypeScript by `FindingsLedgerVerifier` (every active `mustAdopt` idea and `BLOCKER`/`MAJOR` finding must map to an actual `#`/`##`/`###` heading in `02-master-plan.md`, be rejected with $\ge 40$-char rationale, or be superseded by a valid `NOTE-XX`).
- **Ordered `masterReviewPasses[]`** verify the Master Plan in forward order (auto-revising via the synthesizer up to `maxAutoRevisionsPerInvocation` without backward ping-pong loops).

### Step 5: Edit in IDE (Optional), Approve & Split into Subtask DAG

You can edit `tasks/01-realtime-sync/02-master-plan.md` directly in your IDE at any time:
- Minor human edits do **not** force re-running every AI review pass: SmartFlows runs zero-token heading + `FindingsLedgerVerifier` checks immediately and lets you approve directly against the diff since the last verified SHA.
- Once satisfied, record human approval and decompose the plan into a Subtask DAG:

```bash
smartflows approve 01-realtime-sync --split
```

`split` also prints the **longest dependency chain**, which is the order in which subtasks have to wait for each other. It lists **manual work**, such as changes to `.claude/` or `.agents/`, which a local build cannot make. No subtask owns those files. You make the changes by hand.

This emits:
- `tasks/01-realtime-sync/data/03-task-graph.json` (validated acyclic DAG with automatic wave serialization of any subtasks with overlapping `ownedPaths`; Wave 0 appears only when several subtasks share a contract)
- `tasks/01-realtime-sync/subtasks/T01-*.md`, `T02-*.md`, ...

The split aims for 3–10 subtasks. This is a soft target: small plans may use fewer, and a split above it still succeeds. The CLI and the Web UI then show the subtask count and the decomposer's reason, so you can accept the result or split again. See [the setting](#subtask-count-target) to change it.

### Step 6: Build It (Optional, Experimental)

With `implementation.enabled: true`, SmartFlows can also build the approved subtasks. It needs only the agent CLIs, from two different families, so that one can review the other. The builds run directly on this machine, and you agree to that once per project. Docker and Tart sandboxes are an option. The result is the branch `smartflows/01-realtime-sync`. Your checkout does not change, and you do the merge.

```bash
smartflows doctor                        # shows whether builders and reviewers are ready
smartflows implement 01-realtime-sync    # shows the start text and asks first
smartflows open 01-realtime-sync         # the result in a folder you can run
```

Before you agree, `implement` shows the place of the build, the run counts, the builders, the longest dependency chain and, if it was measured before, the time of one check run. That is not an estimate of the build time. Add `--detach` to return once the run has started.

When the branch is ready to merge, smaller findings may be listed. `smartflows implement 01-realtime-sync --cleanup` is an optional run that fixes or rejects them, and it is reviewed again. It never starts by itself. `smartflows open` runs no project code, but what you run in that folder runs on your machine.

Read [Implementation Factory](./implementation-factory.md) and [Sandboxing](./sandboxing.md) before your first build.

---

## 5. Using the Web UI (`smartflows serve`)

Launch the single-process localhost server and React Planning Workbench UI (`127.0.0.1:4317`):

```bash
smartflows serve
```

`smartflows serve` prints a bootstrap URL:

```text
SmartFlows Server listening on http://127.0.0.1:4317
Bootstrap Web UI session URL (token auto-exchanged for HttpOnly cookie):
  http://127.0.0.1:4317/#token=<64-char-hex>
```

Open that URL in your browser:
- The `#token=...` URL fragment is exchanged once at `POST /api/session` for an `HttpOnly; SameSite=Strict` session cookie and immediately stripped from the address bar so tokens never leak in URLs or SSE query strings.
- **One server manages all your local repos:** Use the **Repository** dropdown or **`+ Register Repo`** in **1. Inbox & Projects** to switch between any number of local projects (`~/.smartflows/projects.json`).
- Whenever `smartflows serve` is running, terminal `smartflows` CLI commands automatically delegate to the running server so live tool calls and reasoning stream into **2. Live Run View**.
- **Restart the server after an update or rebuild.** If it is from another build, commands that start or change work are refused: restart it, or use `--direct`. `stop` still works, `cancel` is still sent with a warning, and `status` and `wait` read from disk. `doctor` warns about the mismatch.

---

## 6. Driving SmartFlows from an AI Coding Agent (`SKILL.md`)

Because `smartflows install` registers `~/.agents/skills/smartflows/SKILL.md` and `~/.claude/skills/smartflows/SKILL.md`, you can ask **Claude Code**, **Antigravity (`agy`)**, **Codex**, or **OpenCode** inside any project:

> *"Use smartflows to create and run multi-agent planning for `<feature>`."*

Host agents use `--detach` + `smartflows wait <slug> --until-pause` so multi-minute planning batches never hit foreground shell tool timeouts:

```bash
smartflows plan 01-realtime-sync --detach
smartflows wait 01-realtime-sync --until-pause   # exits 42 when paused at Clarify Gate or Workbench
smartflows status 01-realtime-sync --json
```

`--detach` works for `plan`, `propose`, `review`, `master`, `run` and `implement`. It returns once the background run has registered itself, with its log file and the `wait` command. If the run ends first, you get the end of its log and its exit code.

**The batch confirmation comes before detaching.** A planning command that exceeds `safety.confirmBatchAboveRuns` now asks first. Without a terminal it fails, so a host agent passes `--yes` once the human has agreed to the number of runs. `--yes` never answers the consent to build on this machine.

`wait` returns after two idle checks in a row, so the gap between two steps of `run` does not end it.

---

## 7. Customizing `smartflows.json` & Presets

Presets are the built-in starting points. [Named workflows](#named-workflows) build on them.

### Built-In Presets
- **`plan-standard` (default):** 2 blind planners (`claude-opus`, `agy-gemini`), 1 cross-family review per plan, 1 `sufficiency` Master review pass.
- **`plan-deep`:** 3 blind planners (`claude-opus`, `agy-gemini`, `opencode`), `"all-peers"` cross-reviews, and 2 ordered Master review passes (`sufficiency` $\rightarrow$ `security`).

- **`full-factory`:** the planning of `plan-deep`, plus builds with a code review and a security review per subtask.
- **`quick-build`:** 2 planners without a clarify step, plus builds with one code review per subtask and an integration review of the last wave.

> With `full-factory` and `quick-build`, `smartflows run` can continue into builds after a human approved the plan and confirmed the batch.

### Named Workflows

`workflows` defines your own entries. Each one extends a built-in preset (workflows cannot extend each other):

```json
{
  "version": 1,
  "defaultWorkflow": "feature",
  "implementation": { "checks": ["pnpm typecheck", "pnpm test"] },
  "workflows": {
    "feature": { "extends": "full-factory", "description": "New features" },
    "bugfix": { "extends": "quick-build", "planning": { "masterReviewPasses": [] } }
  }
}
```

A name matches `^[a-z0-9][a-z0-9-]{0,39}$` and is not a preset name, `constructor` or `prototype`. `defaultWorkflow` may name a preset or a workflow, and wins over `preset`.

| A workflow may contain | Project-only |
|---|---|
| `extends` (required), `description` | `tasksDir`, `server`, `concurrency`, `git`, `safety`, `github` |
| `agents`, `fallbacks` | `implementation.sandbox` |
| All five `planning` slots | `implementation.setup`, `implementation.worktreeSetupCmd` |
| `implementation.enabled`, `builder`, `checks`, `finalChecks`, `codeReviewPasses`, `integrationReviewPasses` | `implementation.integration.branchPrefix` |
| `implementation.integration.reviewWaves` | `implementation.integration.hotFiles` |

Two kinds of errors differ:

- **Errors in the structure stop the whole configuration from loading:** a project-only or unknown key inside a workflow, an invalid name, an unknown `extends`, or a value of the wrong type.
- **Errors found when the workflow is resolved**, such as an unknown agent, only make that entry unavailable. The project still loads, but saving from the Settings page is refused. If that entry is the `defaultWorkflow`, the configuration does not load.

A refused save points at a place in the file: `workflows.<name>.<slot>` if the workflow sets the broken slot, the top-level slot if the workflow inherits it (or `workflows.<name>.agents` if only the workflow's own `agents` map lacks the agent), and otherwise the `agents` map (`workflows.<name>.agents` or `agents`) that lacks the agent. If the place is outside the workflow, the message names the workflow.

### Precedence Rule

> **A task that follows the project gets everything the project says. A task that names a workflow gets that workflow, plus the project's repository facts.**

| Layer (later wins) | Follows the project | Names a workflow |
|---|---|---|
| 1. Base preset | `preset`, or the default workflow's `extends` | the named preset, or the workflow's `extends` |
| 2. Project facts: `agents`, `fallbacks`, `checks`, `finalChecks`, `worktreeSetupCmd`, `setup`, `builder`, `sandbox`, `branchPrefix`, `hotFiles` | applied | applied |
| 3. Project process: `planning.*`, `implementation.enabled`, both review pass lists, `reviewWaves` | applied | **ignored** |
| 4. The workflow's own settings | those of the default workflow, if it is a named one | applied |

So in a project that enables builds at the top level, a task that names `plan-deep` does not build. Naming the workflow that happens to be the default is not the same as following the project: the CLI and the Web UI say so when the results differ. A task that names a workflow is never changed by a new default.

### Choosing and Changing the Workflow of a Task

```bash
smartflows workflows                         # catalog, default, and why an entry is unavailable
smartflows new 02-fix --workflow bugfix      # --preset is an older alias
smartflows workflow 02-fix                   # show it
smartflows workflow 02-fix feature           # show the effects, then ask (--yes without a terminal)
smartflows workflow 02-fix --follow-project
```

With `--preset`, or the API field `preset`, a value that equals the current default makes the task follow the project.

A task stores only the name, and `smartflows.json` is read again for every command. If a workflow is removed, its tasks stop with a clear message and appear under **Needs your attention**. Restore the entry or choose another one. A change keeps all artifacts, shows which review passes become open, and withdraws the approval if there are new unverified passes. It is refused while a run is live, for closed tasks, and once implementation has started.

If the CLI loses the connection to `smartflows serve` during a change, it reads the task again and reports success only if the new choice is there. Otherwise it exits with code `1` and asks you to check with `smartflows workflow <slug>`. It does not send the change a second time.

### Slot Override Rule
Any top-level slot specified under `planning` in `smartflows.json` (`clarify`, `proposals`, `crossReview`, `synthesis`, `masterReviewPasses`) **replaces that preset slot as a whole**—arrays are never implicitly merged:

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "preset": "plan-standard",
  "planning": {
    "masterReviewPasses": [
      {
        "id": "sufficiency",
        "rubric": "builtin:plan-sufficiency",
        "reviewers": "different-family",
        "count": 1,
        "defaultReviseRounds": 1
      },
      {
        "id": "custom-arch",
        "rubric": "prompts/architecture-rubric.md",
        "reviewers": ["agy-gemini"],
        "defaultReviseRounds": 1
      }
    ]
  },
  "git": {
    "autoCommit": false,
    "ignoreIntermediateArtifacts": false
  }
}
```

### Subtask Count Target
`planning.synthesis.targetSubtasks` sets the soft number of subtasks for `smartflows split`. Both keys are required, and `min` must not exceed `max`:

```json
{
  "planning": {
    "synthesis": {
      "agent": "claude-opus",
      "decomposerAgent": "claude-opus",
      "targetSubtasks": { "min": 3, "max": 10 }
    }
  }
}
```

A `synthesis` override replaces the whole slot, so include its other fields too. If `targetSubtasks` is missing, the default of 3–10 applies.

---

## 8. CLI Command Reference

| Command | Purpose |
|---|---|
| `smartflows install [--init]` | Install global `SKILL.md` files, link `~/.local/bin/smartflows`, and run `doctor`. |
| `smartflows init [--preset ...] [--lean-pr]` | Write `smartflows.json` in current repo and register in `~/.smartflows/projects.json`. |
| `smartflows doctor [--json]` | Check CLI versions, subscription logins, quotas, `ffmpeg`/`ffprobe`, and prune orphaned snapshots. |
| `smartflows new <slug> [--workflow <name>] [--brief-file ...] [--brief ...]` | Create `tasks/<slug>/00-task-brief.md` and `data/manifest.json`. `--preset` is an alias. |
| `smartflows workflows [--json]` | List the workflow catalog. |
| `smartflows workflow <slug> [<name> \| --follow-project] [--yes] [--json]` | Show or change the workflow of a task. A change goes through a running server unless `--direct` is set. |
| `smartflows plan <slug> [--agents a,b] [--detach]` | Run deterministic inventory $\rightarrow$ Clarify Gate $\rightarrow$ blind proposals $\rightarrow$ cross-reviews. |
| `smartflows clarify <slug> --answer Q1="..." [--defaults]` | Record answers to `data/00-clarifications.json`. |
| `smartflows propose <slug> [--agents ...] [--blind] [--notes "..."] [--detach]` | Request `1..N` additional plan proposals (`--auto-review` optional). |
| `smartflows review <slug> --target <P01\|master> [--rubric ...] [--detach]` | Run `1..N` read-only reviews with `builtin:*` or `prompts/*.md` rubric. |
| `smartflows master <slug> [--notes "..."] [--only-passes] [--detach]` | Synthesize/revise `02-master-plan.md` + `02-findings-ledger.json` and run `masterReviewPasses[]`. |
| `smartflows approve <slug> [--split] [--acknowledge-stale-brief]` | Record human `APPROVED` status (supports diff-based IDE edit approval) and optionally split. |
| `smartflows split <slug>` | Decompose `APPROVED` Master Plan into `data/03-task-graph.json` and `subtasks/TNN-*.md`. Shows the longest dependency chain and manual work. |
| `smartflows archive-proposal <slug> <PXX> [--restore]` | Toggle a proposal `inactive` / `active`. |
| `smartflows resolve-conflict <slug> --strategy <mode>` | Resolve a CAS edit conflict (`keep-human` \| `accept-candidate` \| `merge`). Exits `42` if a conflict remains, `1` if the choice is refused. |
| `smartflows run <slug> [--detach]` | Drive statelessly until the next human gate (exits `42` when paused, `0` when split). Continues into `implement` when implementation is enabled. |
| `smartflows implement <slug> [--wave n] [--subtask T03] [--resume] [--fresh] [--detach]` | *Experimental.* Build the approved task graph on this machine or in a sandbox (exits `42` when paused, `0` when ready to merge). |
| `smartflows implement <slug> --cleanup` | Optional: fix or reject the smaller findings of a task that is ready to merge. |
| `smartflows open <slug> [--subtask T03] [--path <dir>] [--remove]` | Put a built result into a folder you can run. Runs no code. |
| `smartflows check <slug> [--subtask T03]` | Run the checks on built work, without AI (exits `1` when they fail). |
| `smartflows stop <slug>` | Stop a build after its current step. |
| `smartflows ack-protected-paths <slug>`, `ack-baseline <slug>` | Human decisions: accept changes to protected files, or checks that failed before the build. |
| `smartflows master <slug> --from-escalation`, `dismiss-escalation <slug> <E01>` | Human decisions: revise a plan that turned out wrong, or keep it. |
| `smartflows allow-local <slug>` | Human decision: this task may be built on this machine, without a sandbox. |
| `smartflows sandbox build`, `sandbox prune` | Build the image for the optional sandbox, or remove leftovers and unused caches. |
| `smartflows status [slug] [--json]` | Inspect computed artifact-hash readiness state for one or all tasks. |
| `smartflows wait <slug> --until-pause` | Wait for detached/in-flight runs on `<slug>` to settle. |
| `smartflows serve [--host 127.0.0.1] [--port 4317]` | Start localhost HTTP + SSE server and 5-screen React Planning Workbench UI. |

**Conflicts.** A choice is refused while a merge or another `master` run is in progress: wait for it or cancel it. If you edit the plan after the conflict was detected, `accept-candidate` overwrites nothing and records a new conflict. Compare the texts and accept again. If you edit the plan during a `merge`, the merged text is saved as a new candidate, and the command prints the conflict and exits with `42`.
