# Decision Summary: SmartFlows Master Plan (`02-master-plan.md`)

- **Date:** 2026-12-21
- **Master Plan:** [02-master-plan.md](./02-master-plan.md) · **Full Ledger:** [02-ledger.md](./02-ledger.md)
- **Process Lineage:** Synthesized after 6 plan suggestions (`01..06`) and 6 cross-family reviews between Claude Opus 5.5 and Gemini, plus human constraints `H1–H6`. Every item in `02-ledger.md` is placed or explicitly resolved.

---

## 1. What We Are Building (In One View)

1. **Three TypeScript Layers, Zero API Keys (`[H1, H2, D1]`):**
   - **Layer 1 (`@iserter/cli-agents` v0.3):** Hardens the existing v0.2.0 package (`claude`, `agy`, `codex`, `opencode`, `fake`) with enforced `read-only` tool restrictions (`claude --tools Read,Glob,Grep`, `agy --mode plan --no-server --disable-slash-commands --sandbox`, `codex --sandbox read-only --ephemeral`, OpenCode non-interactive deny-list), a strict env allowlist stripping `*_API_KEY` and `CLAUDE_CODE_*`, zero-token subscription auth checks (`claude auth status --json`, `agy login --status`, `codex login status`, OpenCode subscription check), uniform `CliRunResult.text`, Zod schema repair, `-pgid` process-tree kills, and `~/.smartflows/locks/<provider>.lock` (`[R1-E5, R3-F1..F6, R6-m5]`).
   - **Layer 2 (`smartflows` Engine, CLI & `SKILL.md`):** Deterministic code orchestrator computed over **artifact SHA-256 hashes** (`evaluateTaskState`) rather than a brittle step cursor (`[R5-B1]`).
   - **Layer 3 (`smartflows serve` + Web UI):** Single-process localhost daemon (`127.0.0.1:4317`, `HttpOnly; SameSite=Strict` cookie + `Host`/`Origin` CSRF/DNS-rebinding protection) serving a 5-screen React SPA centered on the **Planning Workbench** (`[H3, R3-M4]`).

2. **Unbounded Iterative Workbench with 2–4+ Agents & Configurable Review Passes (`[H5, H6, D2, D4]`):**
   - Default **2 planning agents** (`claude-opus`, `agy-gemini`), configurable to **3 or 4+ agents** (`codex`, `opencode-go`) in `smartflows.json` or per run.
   - `smartflows plan <slug>` runs deterministic code-only repo/media inventory (`00-context.json` + `ffmpeg` frames in `.smartflows/assets/`, `[R1-E6, R2-M3, R6-m8]`) $\rightarrow$ conditional Clarify Gate $\rightarrow$ blind parallel Plan Suggestions $\rightarrow$ configured Cross-Reviews, then pauses at the **Workbench**.
   - From the Workbench, humans can trigger **unlimited** follow-up `suggest`, `review --rubric ...`, or `master` runs—**with or without revisions/extra-notes** (`[H5]`).
   - Projects configure `0..N` ordered `masterReviewPasses[]` (and in Phase 3, `codeReviewPasses[]` / `integrationReviewPasses[]`) using built-in preset templates (`plan-standard`, `plan-deep`), running forward-only with provenance validity, diff-since-Pass-1 spot-checks, and diff-based human edit approval so passes never ping-pong and typo fixes never force full re-reviews (`[H6, R5-M2, R6-M1]`).

3. **Native Markdown for Plans + Canonical `data/*.json` for Machine Invariants (`[D3, R4-M2, R4-M3]`):**
   - `00-task-brief.md`, `01-plan-suggestion-XX.md`, and `02-master-plan.md` stay native `.md` (checked for required `##` headings in TypeScript), keeping prose natural, reliable on `opencode`, and directly editable in any IDE (protected against mid-run overwrites via compare-and-swap `.candidate-vN.md` conflict handling and `briefSha256` staleness banners, `[R6-M2]`).
   - Reviews, `02-ledger.json`, `02-decisions.json`, notes, clarifications, and `03-task-graph.json` are Zod-validated JSON under `data/` ($\rightarrow$ engine-rendered `.md`), with `LedgerVerifier` checking in TypeScript that 100% of active `mustAdopt` and `BLOCKER`/`MAJOR` IDs map to real headings in `02-master-plan.md` (`[R1-G2, R4-M3]`).

4. **Clean External Isolation & Safe Concurrency (`[D5, R6-M3, R6-M4, R6-m6]`):**
   - Detached snapshots (and Phase 3 worktrees) live **outside the repo** in `~/.smartflows/work/<repoId>/<runId>/` (`0700`) with `<tasksDir>` scrubbed, scoped `notes-for-run.md`, optional `--include-working-tree` overlay, `git worktree prune`, and a post-run outside-read audit (`[R4-M1, R4-m6, R6-M3, R6-m7]`).
   - A millisecond `task.lock` paired with `runtime.json -> inFlight[]` (`pid` + `processStartTime` recovery and command conflict table) allows parallel reviews/suggestions while blocking unsafe concurrent synthesis (`[R6-M4]`). Local runs never auto-commit to git (`git.autoCommit: false`, `[R6-m6]`).

---

## 2. Phased Rollout (`[H4, D6, R1-G11]`)

- **Phase 1 (Local Mac MVP):**
  - **M0 (Days + Hard Go/No-Go Gate):** Minimal `cli-agents` read-only/env/schema slice + provider tool/Markdown smoke tests (including `agy --mode plan` stdout check, `[R6-m5]`) + historical backtest on 2–3 tasks with known blind spots (including breakout-video). Proceed to M2 only if multi-agent planning demonstrably beats a single top model (`[R1-G11]`).
  - **M1:** Remaining `@iserter/cli-agents` v0.3 hardening (`L3, L6–L8`).
  - **M2:** `smartflows` Engine, CLI (`doctor`, `new`, `plan`, `suggest`, `review`, `master`, `approve`, `split`, `run`, `wait`), and universal `SKILL.md`.
  - **M3:** Local `smartflows serve` (`127.0.0.1:4317`) + 5-screen React Planning Workbench UI.
- **Phase 2 (Always-On Linux Dev Server & GitHub Automation — M4):**
  - `systemd` + Tailscale deployment, outbound **`gh` REST `ETag` poller** inside `smartflows serve` (`304 Not Modified` = 0 rate-limit cost, zero `_work`/`exit 42` failures), and optional **[RelayRunner](https://github.com/relayrunner/relayrunner)** (`Mac -> dev server`, cloud fallback disabled, dispatching via `smartflows trigger`) (`[H4, D6, R3-B3]`).
- **Phase 3 (Sandboxed Worktree Implementation — M5):**
  - Plugs `implement` and `check` commands + `codeReviewPasses[]` + Wave-0 contracts + OS/VM builder sandboxes (**Tart** / Docker / Bubblewrap / RelayRunner VMs) onto the Phase 1 engine, `Finding` schema, `LedgerVerifier`, and Workbench UI (`[R1-A7, R1-G8, R4-m5]`).

---

## 3. Three Quick Startup Decisions Before Running M0

1. **Workspace packaging during M0/M1:** Consume `@iserter/cli-agents` via local `pnpm` workspace link (`../cli-agents`) while building v0.3, then tag `v0.3.0` on GitHub/npm? *(Recommended: local link during M0/M1, tag `v0.3.0` at M1 exit.)*
2. **Exact default model IDs in `smartflows.json`:** Confirm your preferred model strings for `agy-gemini`, `codex` (after `codex login`), and your subscription-backed `opencode` integration.
3. **M0 benchmark tasks:** Pick 1–2 additional historical tasks with known planning gaps alongside the breakout-video task.
