# Task Brief: Phase 2 — Optional GitHub Automation & Always-On Dev Server (`M4`)

## 1. Objective

Implement **Phase 2 (`M4A` + `M4B`)** from [tasks/01-smart-dev-workflows/02-master-plan.md](../01-smart-dev-workflows/02-master-plan.md) (`§7.2`):
1. **Opt-in GitHub Issue & Draft PR Automation (`M4B`):** A lightweight outbound `gh` REST `ETag` poller inside `smartflows serve` (plus a thin `smartflows trigger` CLI command for optional RelayRunner / self-hosted Actions dispatch) that turns allowlisted GitHub issue triggers into SmartFlows planning tasks, branches/Draft PRs, and Workbench gate links.
2. **Always-On Headless Linux Dev Server Readiness (`M4A`):** Unattended subscription/auth health & expiry warnings in `doctor` and the Web UI Inbox, plus turnkey user-`systemd` + Tailscale deployment support and documentation.

### Core Product Constraint: 100% Additive & MacBook-First Compatible
- Phase 2 is **strictly an optional add-on**, never a replacement for local MacBook usage.
- When GitHub automation is disabled (the default), local MacBook workflows—`smartflows` CLI, local `smartflows serve` + Web UI (`127.0.0.1:4317`), `.agents/skills/smartflows/SKILL.md`, and `git.autoCommit: false`—must work identically with zero extra setup or background polling.
- When GitHub automation **is** enabled, it must work **both** on a local MacBook (whenever `smartflows serve` is running) **and** on an always-on Linux dev server over Tailscale—without ever clobbering or switching branches on a developer's dirty primary git checkout.

---

## 2. Core Deliverables

### 2.1 `M4B` — Outbound `gh` REST `ETag` Poller & Draft PR Sync
- **Opt-In `github` Configuration Block (`smartflows.json` + JSON Schema + Settings UI):**
  - Disabled by default (`enabled: false`).
  - Supports repo coordinates (auto-detected from git remote or explicit `owner/repo`), poll interval (default ~45–60s), trigger rules (e.g., issue label `smartflows:plan` and/or slash comment `/smartflows plan`), strict `allowedActors: string[]` (required non-empty when enabled), target branch prefix (`smartflows/`), Draft PR creation toggle, and optional `workbenchBaseUrl` (defaulting to `http://<server.host>:<server.port>` or a Tailscale URL for clickable gate links in GitHub comments).
  - Expose clean configuration controls in the revamped Web UI (`web/src/features/settings/`) alongside raw JSON editing.
- **Zero-Rate-Limit Conditional `gh` Poller (`If-None-Match` / `ETag`):**
  - Runs inside `smartflows serve` per enabled registered project (`~/.smartflows/projects.json`) using local `gh` CLI credentials—requiring **zero open inbound ports**, **zero webhook tunnels**, and **zero `.github/workflows/*.yml` files** in target repos.
  - Sends HTTP `If-None-Match` (`ETag`) headers via `gh api` so unchanged polls return `304 Not Modified` (0 GitHub REST rate-limit cost) and persists ETag/event cursors + processed trigger IDs on disk so server restarts never re-trigger already-ingested issues or comments.
- **Single-User Subscription & Prompt-Injection Guardrails (`R7` / Vendor ToS):**
  - Enforce `actor ∈ allowedActors` in code before creating any task or spawning any CLI agent, protecting personal single-user vendor subscriptions and blocking outsider prompt injection.
  - Snapshot the triggering issue title/body/comment at intake time (`data/` provenance metadata on the task), keeping all planning and review runs strictly `mode: 'read-only'` with web/network/shell tools disabled.
- **Dirty-Checkout-Safe Branch, Draft PR & Gate Comment Lifecycle:**
  - Because `smartflows serve` frequently runs on a developer's MacBook while they have uncommitted work on `main` or another feature branch, committing/pushing `tasks/<slug>` to `smartflows/<slug>` **must never run `git checkout` in the user's primary working tree** (use an isolated external git worktree or plumbing commit/push into `refs/heads/smartflows/<slug>`).
  - Respect repository git hooks (consistent with `src/engine/gitPolicy.ts`, never `--no-verify`), open or update a **Draft PR** via `gh`, and post concise, idempotent status comments on the Issue/PR with direct Workbench links whenever a run pauses for human input (`NEEDS_CLARIFICATION`, `WORKBENCH_READY`, `CONFLICT`, or `MASTER_VERIFIED` ready for approval).

### 2.2 `M4B` — Thin `smartflows trigger` Command & Optional RelayRunner Guide
- **`smartflows trigger` CLI Subcommand:**
  - Enqueues a task intake / run request against the running `smartflows serve` HTTP API (`127.0.0.1` or configured local socket/port using `~/.smartflows/server.token`) and exits `0` immediately once queued.
  - Prevents split-brain execution bugs (`exit 42` failing CI jobs, uncommitted artifacts stranded in ephemeral Actions `_work` folders, and concurrent `$CODEX_HOME/auth.json` corruption).
- **Optional RelayRunner Reference Template & Docs:**
  - Document and provide a copy-pasteable example workflow + config for **[RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner)** routing `MacBook (when online) -> Linux dev server (fallback)` via `smartflows trigger`, with `ubuntu-latest` / cloud runner fallback explicitly **disabled**.

### 2.3 `M4A` — Headless Linux Dev Server (`systemd` + Tailscale) & Auth Expiry Alerts
- **Headless Auth & `gh` Readiness in `smartflows doctor`:**
  - Check `gh` installation + `gh auth status` health (warning when `github.enabled` is true and `gh` is unauthenticated).
  - Surface credential expiry / headless persistence warnings across configured agents (`claude auth status --json` `loginExpiresAt` / `setup-token` guidance, `$CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth list`), especially when running in a headless Linux session (no desktop keyring / GUI session).
- **Web UI Inbox & Doctor Auth Health Surfacing:**
  - Surface expiring or broken agent/`gh` auth alerts prominently in the revamped Web UI (`web/src/features/home/HomeView.tsx` attention area and `web/src/features/settings/DoctorTab.tsx`) so an unattended dev server or local daemon warns the user before queued runs fail.
- **Turnkey `systemd` + Tailscale Setup:**
  - Provide a user-level `systemd` unit template (e.g., `contrib/systemd/smartflows-serve.service` or CLI generator helper) and a concise deployment guide (`docs/dev-guide/`) covering Tailscale binding (`server.host`, `server.allowedHosts`, `workbenchBaseUrl`), `0600` `~/.smartflows/server.token` bootstrap (`#token=...`), graceful `SIGTERM` shutdown, and headless CLI sign-in steps.
  - Preserve strict `HttpOnly; SameSite=Strict` cookie auth and `Host`/`Origin` CSRF + DNS-rebinding enforcement across localhost and Tailscale interfaces (`src/server/security.ts`).

---

## 3. Existing Repo Primitives to Reuse

- **Config & Presets:** `src/schemas/config.ts`, `src/schemas/presets.ts`, `src/engine/configLoader.ts`, `schemas/smartflows.schema.json`
- **Git & External Worktrees:** `src/engine/gitPolicy.ts`, `src/engine/snapshots.ts`
- **Server, Multi-Project Registry & Security:** `src/server/app.ts`, `src/server/projectsRegistry.ts`, `src/server/security.ts`, `src/cli/serverClient.ts`, `src/cli/bin.ts`
- **Revamped Web UI:** `web/src/features/home/HomeView.tsx`, `web/src/features/settings/SettingsView.tsx`, `web/src/features/settings/DoctorTab.tsx`, `web/src/api.ts`, `src/schemas/wireTypes.ts`

---

## 4. Verification & Explicit Non-Goals

- **Deterministic Zero-Token Tests:** Add unit and integration tests using a fake/mocked `gh` transport covering `ETag` `200` vs. `304 Not Modified` polling, `allowedActors` enforcement, restart deduplication, dirty-working-tree safety when pushing `smartflows/<slug>` branches, `smartflows trigger` queueing, and doctor/UI auth warning rendering. `pnpm typecheck && pnpm test && pnpm build` must pass cleanly.
- **Explicit Non-Goals:**
  - Do **not** implement Phase 3 (`M5`) sandboxed code-writing execution (`smartflows implement`, `codeReviewPasses[]`, Tart/Docker code builders) in this task.
  - No public unauthenticated internet exposure of `smartflows serve`, no raw AI API keys, and no multi-user subscription pooling.
