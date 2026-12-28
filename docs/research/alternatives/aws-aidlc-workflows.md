# AWS AI-DLC Workflows (`awslabs/aidlc-workflows`) vs. SmartFlows

> **Snapshot:** Compared against `awslabs/aidlc-workflows` v2.12.0 (`MIT-0`, TypeScript/Bun native binary, ~7.5k stars as of 2026-12-28) and SmartFlows (`@iserter/smartflows`).

## TL;DR

Both projects replace ad-hoc AI coding with a **deterministic TypeScript engine, explicit artifacts, human approval gates, and worktree-based parallel implementation**. They differ sharply in **where they sit** and **what failure mode they optimize against**:

- **SmartFlows** is an **external multi-vendor orchestrator** built around *epistemic diversity*: blind planning from 2–4+ vendor CLIs (`claude`, `agy`, `codex`, `opencode`) over developer subscriptions, mandatory cross-family reviews, deterministic findings-ledger verification, a local Web UI, and optional Docker/Tart build sandboxes.
- **AWS AI-DLC** is an **in-harness SDLC framework** ("one core, many harnesses") compiled into native skills, agents, and hooks inside a *single chosen harness* (Claude Code, Kiro IDE/CLI, Codex CLI, Cursor, OpenCode, GitHub Copilot). It covers the full 5-phase software lifecycle (Ideation through Operation) with adaptive workflow profiles, role-based personas, team knowledge/rules, a self-learning loop, and multi-team unit claiming.

---

## Side-by-Side Feature Comparison

| Dimension | SmartFlows (`@iserter/smartflows`) | AWS AI-DLC (`awslabs/aidlc-workflows`) |
|---|---|---|
| **Primary thesis** | Eliminate single-model blind spots via blind multi-vendor proposals, cross-family reviews, and verified synthesis before building. | Eliminate context drift across the full SDLC via structured phases/stages, persistent team knowledge, and audited human gates inside your existing assistant. |
| **Orchestration model** | External engine (`smartflows` CLI / `serve`) spawns multiple vendor CLIs as isolated subprocesses via `@iserter/cli-agents`. | In-harness conductor (`SKILL.md`) loops against a local deterministic engine (`aidlc-orchestrate.ts` `next`/`report`/`park`) inside one active harness session. |
| **Supported assistants / CLIs** | `claude`, `agy` (Antigravity/Google), `codex`, `opencode` (orchestrated *together* in one workflow). | Claude Code, Kiro IDE/CLI, Codex CLI, Cursor, OpenCode, GitHub Copilot (compiled per harness; one harness drives a run). |
| **Billing / auth model** | **Subscriptions only** by invariant: strict env allowlist strips `*_API_KEY`, zero-token `doctor` login probes, cross-process provider slot locks. | **Provider-agnostic:** uses whatever subscription, AWS Bedrock, or API credentials the host harness is configured with. |
| **Lifecycle coverage** | Focused on **Brief → Clarify → Blind Proposals → Cross-Reviews → Master Plan → Subtask DAG → Build & Review Factory**. | Full **5 phases, 33 stages**: Initialization, Ideation (market research, UX mockups), Inception (reverse engineering, practices, domain/contract design), Construction, Operation (CI/CD, deployment, observability, feedback). |
| **Workflow sizing / profiles** | Config presets (`plan-standard`, `plan-deep`, `quick-build`, `full-factory`) + unbounded Workbench follow-up proposals/reviews. | **11 workflow profiles (scopes)** (`express` 7 stages, `poc` 5, `bugfix` 6, `classic` 15, `feature`/`enterprise` 30, `infra`, `security-patch`, `workshop`, etc.) + **Adaptive Composer** agent that scores task entropy to propose a custom stage graph. |
| **Agent model** | Heterogeneous model families acting as independent planners, cross-reviewers, synthesizer, and builders. | **14 personas** in one harness: 11 broad domain experts (product, architect, developer, QA, DevSecOps, AWS platform, compliance, SRE, etc.), 2 reviewers, 1 composer; mostly inline, 4 dispatched (`subagent`/`pipeline`/`mob`). |
| **Planning & review rigor** | **Blind parallel proposals** in scrubbed external worktrees; **mandatory cross-family review** (anti-self-review); `FindingsLedgerVerifier` enforces 100% adoption or justified rejection of active required findings. | **2 role-based subagent reviewers** (`product-lead`, `architecture-reviewer`) using same harness/provider (isolated from builder's `memory.md`), advisory or adversarial classes, plus deterministic **Sensors** (`required-sections`, `linter`, etc.) at hooks/gates. |
| **Read-only enforcement** | Hard CLI-level `mode: 'read-only'` across all planning/review steps (write, shell, web, and MCP disabled; engine is the sole writer to `tasks/<slug>/`). | Soft/harness-managed: agents inherit host tools and `.mcp.json` servers unless manually narrowed; hooks enforce audit, guard policy (`strict`/`relaxed`/`off`), and review freshness. |
| **State & storage** | **Computed state** (`evaluateTaskState` / `evaluateImplementationState` from artifact SHA-256 hashes + git; zero mutable cursor). Native `.md` prose + canonical `data/*.json` + CAS human-edit conflict protection. | **Explicit state machine** (`aidlc-state.md`) + 145-event sharded `audit/` log + compiled `stage-graph.json`. Organizes work into **Spaces** and **Intents** (`aidlc/spaces/<space>/intents/<YYMMDD>-<label>/`). |
| **Team knowledge & learning** | Per-task deterministic inventory (`00-context.json` + `ffmpeg` keyframes) and custom review rubrics (`prompts/*.md`). No cross-task learning loop. | **Two-tier Knowledge** (shipped methodology + team standards), durable **CodeKB** brownfield scans, **layered rules** (`org.md` → `team.md` → `project.md` → phase), and a **self-learning loop** that turns confirmed human corrections into persistent rules. |
| **Implementation & parallelism** | Experimental wave-based **Subtask DAG** with automatic `ownedPaths` overlap serialization, path-class audits (`Forbidden`/`Protected`/`Owned`/`Hot`), cross-family code & integration review, lands on `smartflows/<slug>` (human merges). | Solo Unit-major (serial, optional walking skeleton) or stage-major **Swarm** in `.aidlc/worktrees/bolt-*`, plus **Multi-Team / Workshop Mode** (`unit claim`, `publish`, `pin`, `gate`, `land`) for multiple humans/clones across repos. |
| **Build sandboxing** | Pluggable drivers: `local` (explicit human consent outside repo, never `--yes`), **Docker** (per-phase hardened container + egress proxy + stdin-injected logins), **Tart** VM driver (macOS Apple silicon, experimental). | Relies on host harness permissions/sandboxing; no dedicated container/VM runner or egress proxy. |
| **Commit provenance** | Gate records tied to content hashes and git refs; task artifacts committed per policy. | Dedicated **`aidlc attest resolve`**: commits SHA-256-fingerprinted reviewed-source TSV manifests into git so any commit/diff can be reverse-attributed to reviewed units with drift checks. |
| **UI & integrations** | **5-screen React 19 Web UI** (`smartflows serve`, multi-repo switcher, SSE, Wave Board, CAS conflict resolution, Tailscale guide) + CLI + `SKILL.md` + **opt-in GitHub Issue/Draft PR poller** (`gh` ETag). | **Conversational in-harness UX** (`/aidlc` / `$aidlc`, interactive Q&A, statusline hook) + `aidlc` CLI (`config`, `doctor`, `attest`). No Web UI and no built-in GitHub issue automation. |
| **Extensibility & distribution** | npm package (`@iserter/smartflows`), `smartflows.json` (JSON Schema), custom rubric `.md` files. macOS/Linux focus. | Native compiled `aidlc` binary + macOS/Linux/WSL/Windows installers, **install-time additive Plugin System** (stages, agents, sensors, scopes, prose contributions via host plugin stores), SLSA supply-chain attestations. |

---

## Key Architectural Differences

1. **Multi-model ensemble vs. single-harness lifecycle.**
   SmartFlows' core premise is that one model family checking its own work has correlated blind spots. It therefore lives *above* the CLIs, enforcing blindness via external scrubbed worktrees (`~/.smartflows/work/`) and pairing different vendor families for every review. AWS AI-DLC lives *inside* one harness at a time: its agents are specialized prompts/personas sharing the host's model provider and MCP environment.

2. **Minimal computed state vs. full organizational memory.**
   SmartFlows intentionally avoids mutable workflow cursors and global memory so human IDE edits and out-of-order Workbench actions always stay valid via hash checks and CAS. AWS AI-DLC invests heavily in long-lived workspace structure—Spaces, Intents, CodeKB, org/team/project rule hierarchies, and a 145-event audit log—aimed at regulated or multi-team enterprise delivery.

3. **Isolation and execution boundaries.**
   SmartFlows treats untrusted planning/build execution as a security boundary: strict read-only CLI flags for planning, stripped `*_API_KEY` env allowlists, protected path classes, explicit non-automatable consent for local builds, and optional Docker/Tart sandboxes with egress control. AWS AI-DLC delegates execution isolation to the host harness's permission prompts and focuses its guards on workflow compliance (Guard Policy, sensor checks, review-evidence integrity, and SLSA release provenance).

---

## When to Choose Which

- **Choose SmartFlows** when you want **cross-vendor plan & code critique** (e.g., Claude + Gemini + Codex checking each other) on personal coding subscriptions, hard read-only planning guarantees, a dedicated **visual Planning Workbench / Wave Board**, GitHub issue-to-Draft-PR intake, or container-isolated builds.
- **Choose AWS AI-DLC** when you want to stay **entirely inside one IDE/CLI chat** (including Cursor, Kiro, Copilot, or Windows), need **full SDLC coverage** beyond planning/coding (ideation, UX, AWS infra, operations), want **team-wide persistent rules/knowledge and a learning loop**, or coordinate **multiple human developers** claiming units in parallel.

---

## Ideas Worth Watching for SmartFlows

Without compromising SmartFlows' core strengths (cross-vendor diversity, strict read-only isolation, subscription-only enforcement, and computed state), several patterns from `aidlc-workflows` are worth considering:

1. **Self-learning correction capture:** Offering to save recurring human review feedback or plan edits into durable project rules (e.g., a lightweight project conventions file injected into planner/reviewer prompts).
2. **Task-sized workflow profiles:** Extending presets beyond `plan-standard`/`plan-deep` to targeted lightweight routes (e.g., `bugfix`, `refactor`, `security-patch`) with tuned rubrics and reduced ceremony.
3. **Deterministic pre-gate sensors:** Lightweight, declarative non-AI checks on plan/subtask artifacts (beyond SmartFlows' built-in 7-heading and findings-ledger checks) that run before invoking paid/quota-limited reviewer turns.
4. **Committed review provenance (`attest`):** Recording compact, content-addressed reviewed-file manifests alongside landed subtasks to support post-hoc diff attribution and drift checks.
