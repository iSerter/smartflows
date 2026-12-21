# Plan Suggestion 03: Subscriptions only, our own engine, a web UI

- **Author:** Claude (Opus 5.5)
- **Date:** 2026-12-21
- **Builds on:** `01-plan-suggestion-01.md`, `01-plan-suggestion-02.md`, `01-plan-suggestion-01-review-01.md`
- **Why a third suggestion:** the human added constraints that neither earlier plan met:
  1. **Use subscriptions only, never AI API keys.** Work goes through Claude Code, Antigravity CLI (`agy`), OpenAI Codex CLI and OpenCode.
  2. Run **locally, on a development server, or in GitHub Actions**.
  3. Have a **UI** to:
     - configure `smartflows.json`;
     - write task briefs;
     - launch plan, review and other agent runs;
     - act at the human gates.
  4. Reuse the human's existing CLI-runner code, now published as **[iSerter/cli-agents](https://github.com/iSerter/cli-agents)**.

**This plan reverses plan 02's main recommendation.** Archon becomes a design reference rather than a dependency, and Pi is dropped. Section 2 explains why.

---

## 1. Summary

Build our own system in three layers, all TypeScript:

| Layer | What | Status |
|---|---|---|
| **1. `cli-agents`** | One interface over the vendors' own CLIs (`claude`, `codex`, `agy`, `opencode`). Normalized events, structured output, quota and auth error classes, a fake provider for tests. | **v0.2.0 published** (public, MIT, CI passing). Needs the hardening in §4.1. |
| **2. `smartflows` engine** | Runs the planning workflow: plans written blind to each other, cross-review, a merged plan with an adoption ledger, a red-team loop, human gates. State lives in `tasks/<slug>/`. | To build. |
| **3. `smartflows serve` + web UI** | Edit briefs, configure `smartflows.json` in a form, launch and watch runs, answer gates, read plans and reviews side by side. The same app runs on a laptop or a dev server. | To build. |

Deployment rule: **your own dev server is the always-on host**, registered as a **self-hosted GitHub Actions runner**. That way GitHub events can start runs on a machine where all four CLIs stay signed in to your subscriptions.

---

## 2. Findings that changed the plan

### 2.1 Neither Archon nor Pi can run the Antigravity CLI

- **Archon:**
  - Built-in providers are Claude Code, Codex and Pi. **OpenCode was removed in v0.19.**
  - Reaching `agy` takes either a shell step (`agy -p …`; its stdout becomes `$node.output`, untested), or a community provider plugin. A plugin means a TypeScript `IAgentProvider` that passes a test suite. None exists for `agy` or OpenCode.
  - Its web console runs and monitors workflows, but workflows are edited in YAML, not in the UI.
- **Pi:**
  - It is a harness that calls model APIs itself. It does not drive other CLIs.
  - It can sign in with an Antigravity account, but **Antigravity's terms forbid using its OAuth tokens in third-party tools.**
  - It cannot use a Claude Pro/Max subscription.
  - Under the subscription-only rule, Pi is out.

### 2.2 The subscription rule: only the vendor's own binary may use your plan

| Vendor | Third-party harness with subscription login | Source |
|---|---|---|
| Anthropic | **Banned.** Technical blocks from 9 Jan 2026, policy clarified 19 Feb, enforcement widened 4 Apr. Signing in to the unmodified `claude` binary is fine. | [The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access), [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) |
| Google Antigravity | **Banned** for OAuth tokens in third-party tools. Terms §6 explicitly **allows** headless `agy` and calling it from another harness. No pooling or reselling of entitlements. | [Antigravity terms](https://antigravity.google/terms) |
| OpenAI | ChatGPT sign-in works in Codex and in tools OpenAI supports. API keys are recommended for CI. | [Codex auth](https://learn.chatgpt.com/docs/auth) |
| OpenCode | Can use ChatGPT, GitHub Copilot or OpenCode Go logins. **Claude Pro/Max OAuth was removed in v1.3.0** (Mar 2026). It can reach Claude only by running your local Claude Code. | [OpenCode v1.3.0](https://opencode.ai/changelog/v1.3.0.md), [providers](https://opencode.ai/docs/providers/) |

**What this means for the design:** smartflows never touches model APIs or tokens. It **spawns the vendor CLIs**, which handle their own sign-in. This is exactly what `cli-agents` does.

### 2.3 Where the subscriptions can run unattended

| | Local Mac | Your dev server | GitHub-hosted Actions runner |
|---|---|---|---|
| Claude Code | ✅ | ✅ `claude setup-token` creates a one-year `CLAUDE_CODE_OAUTH_TOKEN` | ✅ Same token, **only for your own repos** ([docs](https://code.claude.com/docs/en/github-actions)) |
| Codex | ✅ | ✅ Keep a persistent `CODEX_HOME` with `auth.json` | ⚠️ Private repos only. Restore and save the refreshed `auth.json` around every job; no concurrent jobs ([CI/CD auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth)) |
| Antigravity | ✅ | ✅ `agy login --no-browser` | ❌ No documented way to carry a subscription login to a fresh runner. The `agy` engine of GitHub's agentic workflows (gh-aw) accepts only `GEMINI_API_KEY`. |
| OpenCode | ✅ | ✅ `opencode auth` | ⚠️ The docs show only API keys. An OpenCode Go key is plausible but unconfirmed. |

**Decision:** run all GitHub automation on a **self-hosted runner on the dev server**. Never point it at public repos.

**Rules from the vendors' terms:**
- Plan limits assume one person's ordinary use.
- Don't share credentials.
- Don't use the system to proxy models for other people.

### 2.4 UIs: no open-source tool meets all three needs

I checked 13 tools on 2026-12-21. The needs were: (a) a fixed multi-step workflow you define, (b) human approval gates, (c) Antigravity support.

| Tool | Runs `agy` | Fixed workflow + gates | Problem |
|---|---|---|---|
| [Archon](https://github.com/coleam00/Archon) | ❌ | ✅ | No `agy` or OpenCode |
| [Omnigent](https://github.com/omnigent-ai/omnigent) | ✅ | Partly | A supervisor agent chooses the steps; gates pause single actions, not stages |
| [Orca](https://orca.dev/docs/cli/orchestration) | ✅ | Partly, experimental | Also driven by a coordinator agent |
| [Paseo](https://paseo.sh/docs/orchestration) | ✅ | ❌ no gates | A daemon plus SDK you could build on; its license is unclear |
| T3 Code, Emdash, Jean, Paradev | ✅ | ❌ | Only run sessions side by side |
| Vibe Kanban, Claude Squad, Nimbalyst | ❌ | ❌ | |

### 2.5 What the installed CLIs offer (checked locally)

| CLI | Headless run | Structured output | Other ways to drive it | Headless sign-in |
|---|---|---|---|---|
| `claude` 2.1.353 | `-p --output-format stream-json\|json` | `--json-schema` | none built in (Zed ships an ACP adapter on the Agent SDK; avoid it, §4.1) | `setup-token` |
| `codex` 0.169.0 | `exec --json` (stdin `-`) | `--output-schema` | `app-server` (JSON-RPC, experimental) | `login` (device auth), `--with-api-key` |
| `agy` 1.6.1 | `-p --output-format stream-json\|json` | `--json-schema` | **`acp`** (stdio ACP server), `--hub` (its own web UI), `server`, `--remote-agent` | `login --no-browser`, `login --status`, `usage` |
| `opencode` 2.5.1 | `run --format json` | none (text, then extract) | **`acp`**, `serve` (API + web) | `auth` |

**ACP** (Agent Client Protocol) is a stdio protocol for driving coding agents. It carries sessions, streamed updates and permission requests. Two of the four CLIs support it natively, so a later version of `cli-agents` can add ACP as a second way to drive those two.

---

## 3. Architecture

```
┌──────────────────────── smartflows serve (one Node process) ───────────────────────┐
│  Web UI (SPA)  ◄── HTTP + SSE ──►  API  ──►  Engine (workflow runner, gate inbox)  │
│                                              │                                     │
│                                              ▼                                     │
│                                         cli-agents  ──spawn──► claude / codex /    │
│                                              │                 agy / opencode      │
│                       files: tasks/<slug>/*  │  state: tasks/<slug>/.smartflows/   │
└──────────────────────────────────────────────┴─────────────────────────────────────┘
        ▲                         ▲                                ▲
   `smartflows` CLI        GitHub Actions job                 Agent Skill
   (laptop or server)      on self-hosted runner              (host agent calls the CLI/API)
```

- **One engine, several front ends.** The CLI, the web UI, GitHub Actions and an Agent Skill all call the same engine. None of them orchestrates on its own.
- **Files are the source of truth.** Briefs, plans, reviews, ledgers and decisions are markdown in `tasks/<slug>/`, so they can be reviewed in git. Run state and logs live in `tasks/<slug>/.smartflows/`, which is gitignored (review G12).
- **The engine is a program, not a model.** Step order, stop rules, gates, retries and budgets are code. Models only produce the content of each step (the point plan 01 made, review §6).

---

## 4. The three layers in detail

### 4.1 Layer 1: `cli-agents` (v0.2.0 → v0.3)

**What exists** (I read all ~4,900 lines before publishing):
- providers for all four CLIs plus `fake` (Gemini CLI removed in v0.2.0: it is obsolete, and Google models go through `agy`);
- stream parsers for each CLI's output format;
- native JSON-schema flags where available, plus a tolerant JSON extractor;
- quota and auth error classes;
- stdin or prompt-file delivery;
- graceful SIGINT → SIGTERM → SIGKILL cancellation;
- timeouts and session resume;
- 121 tests using stand-in binaries.

**Gaps against smartflows' needs**, mapped to the review findings:

| # | Gap | Why it matters | v0.2 change |
|---|---|---|---|
| C1 | **No read-only mode.** `agy` always gets `--dangerously-skip-permissions`; Claude streaming mode always skips permissions. | Planners and reviewers must be read-only (review E6/G8). | Add `mode: 'read-only' \| 'write' \| 'unrestricted'` per run, mapped to `claude --permission-mode plan` / allowlisted tools, `codex --sandbox read-only`, `agy --mode plan`, and an OpenCode permission config. |
| C2 | **The child inherits the parent's whole environment.** | Leaks the parent session's tokens, and nested Claude sessions misbehave (review E5). | Env allowlist plus per-provider extra variables. |
| C3 | **`detect()` always reports `authStatus: 'unknown'`.** | The UI and `doctor` can't show "signed in". | Use `agy login --status`, `codex login status` and `opencode auth list`. For Claude, run a cheap probe or read its JSON `init` event. |
| C4 | **No record of which model actually answered.** | The cross-family rule can't be enforced (review G3). | Read the model from init/result events (Claude `system.init`, Codex thread metadata, `agy` init, OpenCode step events). Return it as `result.model`. |
| C5 | **Antigravity's prompt file sits in a shared tmpdir with a predictable name.** | Other agents can find the file, which breaks blind isolation (review G13). | Give each run its own `mkdtemp` folder with mode 0700, deleted afterwards. |
| C6 | **Only the CLI process itself is killed, not its children.** `cancel()` on a provider stops only the most recent run. | Leaves orphaned tool processes behind. Breaks cancelling several parallel runs on one provider. | Spawn each CLI in its own process group and kill the whole group. Return a handle per run. |
| C7 | **No concurrency limit or backoff.** | Running agents in parallel on subscriptions hits usage windows (review G9). | Add a per-provider concurrency limit plus `quota-exceeded` backoff, as an optional `RunQueue` wrapper. |
| C8 | **No family metadata.** | The engine needs to know which company each model comes from. | Add `family` to run results, from a (provider, model) → family map that the caller can override. |
| C9 | **(Later) ACP transport for `agy` and `opencode`.** | Richer events and permission prompts the UI could surface. | Optional `transport: 'acp'`. Keep print mode as the default. Don't use Zed's Claude ACP adapter, which runs on the Agent SDK and so risks the third-party login rule; drive `claude` itself. |

### 4.2 Layer 2: the `smartflows` engine (planning stages first)

**Stages.** These merge plan 01's mechanics with the review's fixes:

| # | Stage | Agents | Output | Gate |
|---|---|---|---|---|
| S0 | Intake + tier (`quick` / `standard` / `airtight`) | none | `00-task-brief.md`, `smartflows` run record | none |
| S1 | Clarify: questions only where reading the code can't answer, as multiple choice with defaults | 1, read-only | `01-clarifications.md` | **G1, conditional** (skipped when there are no questions) |
| S2 | Neutral inventory: relevant files, `AGENTS.md` constraints, build and test commands, **frames and metadata extracted from media** (fixed `ffprobe`/`ffmpeg` step, review E6) | 1 + a fixed script | `02-context.md`, `02-assets/` | none |
| S3 | Blind planning: 2–3 families, read-only, each writing to its own private temp folder; outputs captured only after all finish, then a `git status` check (plan 01) | 2–3 | `03-plans/plan-<agent>.md` (fixed section template) | none |
| S4 | Cross-review: ideas to adopt, a fact-check of every cited path/symbol/flag, a table of design forks, missing failure modes, verdicts | 2–3, each reviewing the other families' plans | `04-reviews/review-of-<x>-by-<y>.md` | none |
| S5 | Synthesis: master plan, an **adoption ledger** (every must-adopt idea and every BLOCKER/MAJOR finding is placed or rejected), and a decision summary that traces back to sources | 1 (preferably not a planner in `airtight`) | `05-master-plan.md`, `05-ledger.md`, `05-decision-summary.md`, `05-decisions.md` | none |
| S6 | Red-team loop in **every tier**: a rubric, a ledger check, structured `{approved, blocking_issues[]}`, a different family from the synthesizer, at most 3 rounds | 1 | `06-redteam-rN.md` | Escalate to a human when exhausted |
| S7 | Human approval: **approve**, or **reject with feedback** back to S5 or S3 (review G4) | human | `07-approval.md` | **G2** |
| S8 | Split into tasks: each with scope, acceptance criteria, a verification command, owned paths and dependencies | 1 | `08-tasks/NN-*.md`, `08-task-graph.json` | none |

Execution stages (worktrees, builds, cross-family code review, merge gate G3) are **deferred** (§7, M5).

**Workflow definition.** Declarative YAML, borrowing Archon's ideas. The engine is ours.

```yaml
# workflows/plan-forge.yaml (sketch)
name: plan-forge
inputs: [slug, tier]
nodes:
  - id: clarify
    agent: "{{tier.clarifier}}"
    mode: read-only
    prompt: prompts/clarify.md
    output_schema: schemas/clarify.json
  - id: gate_clarify
    wait: { form: answers, skip_if: "clarify.output.questions.length == 0" }
  - id: inventory
    run: scripts/inventory.ts          # deterministic: file map, media frames
    then: { agent: "{{tier.recon}}", mode: read-only, prompt: prompts/inventory.md }
  - id: plan
    foreach: "{{tier.planners}}"
    blind: true                         # private temp dirs, capture after all finish
    mode: read-only
    prompt: prompts/plan.md
  - id: review
    foreach: "{{cross(tier.reviewers, plan)}}"   # never review own family's plan
    prompt: prompts/cross-review.md
  - id: synthesize
    agent: "{{tier.synthesizer}}"
    prompt: prompts/synthesize.md
  - id: redteam
    agent: "{{pick_family_other_than(synthesize)}}"
    output_schema: schemas/redteam.json
    loop: { until: "output.approved", max: 3, on_exhausted: escalate }
  - id: gate_approve
    wait: { form: approve_reject, feedback_to: [synthesize, plan] }
  - id: split
    agent: "{{tier.decomposer}}"
    output_schema: schemas/task-graph.json
```

**What the engine enforces in code, not in prompts:**
- blind isolation;
- the cross-family rule, checked against the model that **actually** answered (C4);
- loop limits;
- budgets (time, tokens, runs per provider);
- resume: a step that finished is never re-run unless its inputs changed (checksums, plan 01 §4.5);
- exit code `42` = paused for a human.

### 4.3 Layer 3: `smartflows serve` and the web UI

**Screens:**
1. **Inbox.** Gates waiting on you, failed runs, and runs that hit a budget or quota. This is the screen you'd open on your phone.
2. **Tasks.**
   - Create or edit `00-task-brief.md` in a markdown editor, with a template.
   - Pick a tier.
   - Optionally import a GitHub issue as the brief.
3. **Run view.**
   - A timeline of stages and agents, each with a live event stream (tool calls, messages, cost), streamed from `cli-agents` events over SSE.
   - Artifacts open as they appear.
   - Plans can be read side by side, and plan versions diffed.
4. **Gate view.**
   - Clarify: answer the multiple-choice questions.
   - Approve: shows the decision summary with links to the ledger, plans and reviews. Approve, or reject with feedback and choose where the feedback goes.
5. **Settings.**
   - **Agents:** each detected CLI with version, sign-in status (C3), and usage where the CLI reports it (`agy usage`).
   - **`smartflows.json` editor:** a form generated from its JSON Schema, with a raw JSON tab. It covers agents (provider, model, family, default mode), tiers (who plans, reviews, synthesizes and red-teams), limits, concurrency per provider and budgets.
   - **Workflows:** read-only view first, YAML editing later.
6. **Runs history.** Duration, tokens and cost or quota used per run, and later model-comparison stats (which family's ideas survived synthesis).

**Tech, kept boring and single-process:**
- Node + TypeScript server (Hono or Fastify);
- SSE for live events;
- React + Vite SPA served by the same process;
- no database at first, because files are the source of truth. Add SQLite later only for indexing and history.

**Security:**
- binds to `127.0.0.1` by default;
- remote access only through Tailscale or an SSH tunnel, plus a bearer token;
- never exposed publicly. It can spawn agents with write access.

### 4.4 `smartflows.json` (sketch)

```json
{
  "$schema": "./schemas/smartflows.schema.json",
  "version": 1,
  "tasksDir": "tasks",
  "agents": {
    "claude-opus":  { "provider": "claude-code", "model": "opus",            "family": "anthropic" },
    "codex":        { "provider": "codex",       "model": "<codex-model>",   "family": "openai" },
    "agy-gemini":   { "provider": "antigravity", "model": "<gemini-model>",  "family": "google" },
    "opencode-gpt": { "provider": "opencode",    "model": "openai/<model>",  "family": "openai" }
  },
  "tiers": {
    "quick":    { "clarifier": "claude-opus", "planners": ["claude-opus"], "reviewers": ["agy-gemini"], "synthesizer": "claude-opus", "redteam": "codex" },
    "standard": { "clarifier": "claude-opus", "planners": ["claude-opus", "agy-gemini"], "reviewers": ["claude-opus", "agy-gemini"], "synthesizer": "claude-opus", "redteam": "codex" },
    "airtight": { "clarifier": "claude-opus", "planners": ["claude-opus", "agy-gemini", "codex"], "reviewers": ["claude-opus", "agy-gemini", "codex"], "synthesizer": "codex", "redteam": "agy-gemini" }
  },
  "limits": { "redteamRounds": 3, "stepTimeoutMinutes": 20 },
  "concurrency": { "claude-code": 2, "codex": 1, "antigravity": 2, "opencode": 1 },
  "budgets": { "perRunMinutes": 120 },
  "server": { "host": "127.0.0.1", "port": 4317 }
}
```

`family` is set per agent, meaning per (CLI, model) pair, not per CLI (review G3). The engine checks it against the model that actually answered.

---

## 5. Deployment modes

| Mode | How | Notes |
|---|---|---|
| **Local Mac** | `smartflows serve`, or `smartflows run <slug>` | All four CLIs signed in normally. Best place for M0–M3. |
| **Dev server** (recommended always-on host) | `smartflows serve` as a systemd service under your user. CLIs signed in once: `claude setup-token` or login, `codex login --device-auth`, `agy login --no-browser`, `opencode auth`. Reached over Tailscale. | Keep `CODEX_HOME` and the other CLI config folders persistent. Never run two Codex jobs on the same `auth.json` at once. |
| **GitHub Actions** | `runs-on: [self-hosted, smartflows]` on the dev server. A job calls `smartflows run --until-gate` or the local API. Gate notifications go back as an issue or PR comment linking to the UI. | **Private repos only.** GitHub-hosted runners can do Claude only (OAuth token); don't plan around them. |
| **Agent Skill** | A thin `SKILL.md` that calls `smartflows run --detach`, then `wait --until-pause` (review G10), and relays gate content to the user in the chat | The skill never orchestrates by itself. |

Example trigger:

```yaml
# .github/workflows/smartflows.yml in a target repo (sketch)
on:
  issues: { types: [labeled] }
jobs:
  plan:
    if: github.event.label.name == 'smartflows:plan'
    runs-on: [self-hosted, smartflows]
    steps:
      - uses: actions/checkout@v4
      - run: smartflows new --from-issue ${{ github.event.issue.number }} --tier standard
      - run: smartflows run --until-gate   # exits 42 at a gate; the UI/inbox takes over
```

Treat issue text as untrusted data in every prompt. Planners run read-only. Builders (later) run in a sandbox (review G8).

---

## 6. Changes compared with plans 01 and 02

| Topic | Plan 01 | Plan 02 | Plan 03 |
|---|---|---|---|
| Engine | Custom `sf` CLI | Archon | Custom engine + server, **reusing `cli-agents`** |
| Gemini/Antigravity | `gemini`, `agy` adapters | Through Pi (API key or AI Ultra) | Through `agy` (subscription). Gemini CLI dropped as obsolete. |
| Pi | Optional adapter | Gemini route | **Dropped** (third-party token rules) |
| UI | Terminal dashboard in M4 | Archon web console | **First-class web UI** (§4.3) |
| Where it runs | Local | Local / server | Local, dev server, self-hosted Actions runner |
| Execution stages | Built in M3 | Archon | **Deferred** until planning is proven, then build vs. borrow |
| Review fixes (G1–G15, E1–E7) | | | Built into §4.1 and §4.2 |

---

## 7. Roadmap

- **M0: prove the process (days).** A ~150-line script on `cli-agents` runs S3 → S6 on 2–3 past tasks with known gaps. One is the video-breakout planning from the screenshots. Score how many gaps each tier catches, and what it costs in time and quota. **Stop or adjust if it doesn't beat a single strong plan.**
- **M1: `cli-agents` v0.3.** C1–C8, with tests for each mode mapping, and a `doctor` script.
- **M2: engine, planning stages S0–S8, plus the `smartflows` CLI.**
  - Engine features: the workflow YAML, the checks enforced in code (§4.2), resume, budgets, exit 42.
  - Prompts, rubric and schemas are versioned in this repo.
- **M3: `smartflows serve` + UI.** Inbox, tasks, run view, gates, settings (schema-driven `smartflows.json` form, agent sign-in status).
- **M4: server and GitHub.** systemd unit, Tailscale guide, self-hosted runner workflow, issue intake, gate notifications.
- **M5: execution stages.** Worktree waves, Wave-0 contracts, diff-vs-ownership checks, sandboxed builders, cross-family code review, merge gate (review G5–G8). Decide then: build it ourselves, or call Archon / `archon-software-factory` through shell steps for this part only.

---

## 8. Risks

| Risk | Mitigation |
|---|---|
| CLI flags or output formats change (four CLIs, weekly releases) | Pin tested versions per provider. Parser tests from captured real output. Unknown events are ignored (already true). `doctor` checks. |
| Vendors tighten subscription terms for automation | Keep usage personal and private. Every vendor offers an API-key fallback that `cli-agents` can add per provider without touching the engine. |
| Quotas exhausted mid-run | Per-provider concurrency, backoff on `quota-exceeded`, budgets, and a "paused: quota" state in the inbox |
| The UI grows into a big project | M3 has five screens. No workflow editor until there's a need. |
| A server that spawns agents gets exposed | Localhost by default, Tailscale/SSH plus a token, read-only planners, sandboxed builders |
| Building our own takes longer than adopting a tool | M0 first. Execution stages deferred. Archon stays an option for M5. |

---

## 9. Open questions for the human

1. **Repo layout:** a smartflows monorepo (`packages/engine`, `packages/server`, `apps/web`) with `cli-agents` as a dependency (current plan), or also move `cli-agents` in?
2. **Publish `cli-agents` to npm** as `@iserter/cli-agents`, or keep installing from GitHub? It's set up for GitHub installs today.
3. **Gate notifications:** GitHub comments only, or also a push channel (ntfy, Slack, email)?
4. **Default models** per agent in `smartflows.json`: pick the exact Codex, Gemini and OpenCode model ids you want to pay quota for.
5. **First pilot task** for M0.

---

## 10. Sources

- cli-agents: https://github.com/iSerter/cli-agents
- Archon: [providers](https://archon.diy/getting-started/ai-assistants/) · [community providers](https://archon.diy/contributing/adding-a-community-provider/) · [web UI](https://archon.diy/adapters/web/) · [workflow language](https://archon.diy/reference/workflow-language/)
- Pi: [subscriptions](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/subscriptions.md)
- Claude: [authentication](https://code.claude.com/docs/en/authentication) · [GitHub Actions](https://code.claude.com/docs/en/github-actions) · [legal and compliance](https://code.claude.com/docs/en/legal-and-compliance) · [Consumer Terms](https://www.anthropic.com/legal/consumer-terms) · [The Register on third-party access](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access)
- Codex: [auth](https://learn.chatgpt.com/docs/auth) · [CI/CD auth](https://learn.chatgpt.com/docs/auth/ci-cd-auth) · [codex-action](https://github.com/openai/codex-action)
- Antigravity: [CLI install](https://antigravity.google/docs/cli/install) · [terms](https://antigravity.google/terms) · [gh-aw agy engine](https://github.github.com/gh-aw/engines/agy/)
- OpenCode: [providers](https://opencode.ai/docs/providers/) · [v1.3.0 changelog](https://opencode.ai/changelog/v1.3.0.md) · [GitHub](https://opencode.ai/docs/github/) · [CLI](https://opencode.ai/docs/cli/)
- UIs: [Omnigent](https://github.com/omnigent-ai/omnigent) · [Orca](https://orca.dev/docs/cli/orchestration) · [Paseo](https://paseo.sh/docs/orchestration) · [T3 Code](https://github.com/pingdotgg/t3code) · [Emdash](https://emdash.com/docs/providers) · [Vibe Kanban](https://vibekanban.com/docs/supported-coding-agents)
- Local `--help` output of `claude` 2.1.353, `codex` 0.169.0, `agy` 1.6.1, `opencode` 2.5.1 (2026-12-21)
