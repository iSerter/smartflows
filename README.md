# SmartFlows (`@iserter/smartflows`)

Local-first, subscription-native multi-agent planning & software factory built in TypeScript. SmartFlows orchestrates **2 to 4+ coding-agent CLIs** (`claude`, `agy`, `codex`, `opencode`) strictly over your existing vendor subscriptions—never raw AI API keys.

## Install & Global Setup

```bash
npm install -g @iserter/smartflows
smartflows install
```

`smartflows install` sets up:
- Global AI agent skills in `~/.agents/skills/smartflows/SKILL.md` (Antigravity `agy`, OpenCode, Codex) and `~/.claude/skills/smartflows/SKILL.md` (Claude Code);
- `~/.local/bin/smartflows` symlink so `smartflows` works across all repositories and `nvm` Node versions;
- Live `smartflows doctor` subscription auth check.

*(Zero-install alternative: `npx @iserter/smartflows install` or `npx @iserter/smartflows serve`.)*

## Using SmartFlows in Any Project

```bash
cd /path/to/your-project

# Optional: write smartflows.json and register repo in the Web UI switcher
smartflows init --preset plan-standard

# Create a task brief and run blind multi-agent planning + cross-family reviews
smartflows new 01-my-feature
smartflows plan 01-my-feature

# Synthesize 02-master-plan.md + 100% verified 02-ledger.md, then approve & split
smartflows master 01-my-feature
smartflows approve 01-my-feature --split

# Or manage all your repositories visually in the Planning Workbench Web UI (127.0.0.1:4317)
smartflows serve
```

## CLI Commands

- `smartflows install [--init]` — Install global `SKILL.md` files, link `~/.local/bin/smartflows`, and run `doctor`.
- `smartflows init [--preset plan-standard|plan-deep] [--lean-pr]` — Write `smartflows.json` in a project and register it in `~/.smartflows/projects.json`.
- `smartflows doctor [--json]` — Verify subscription logins (`claude`, `agy`, `codex`, `opencode`), `ffmpeg`/`ffprobe`, and prune orphaned worktrees.
- `smartflows new <slug> [--preset plan-standard|plan-deep]` — Create `tasks/<slug>/00-task-brief.md` and `data/manifest.json`.
- `smartflows plan <slug> [--agents a,b,...] [--detach]` — Run deterministic inventory (`data/00-context.json` + `ffmpeg` frames), conditional Clarify Gate, parallel blind suggestions, and cross-reviews.
- `smartflows suggest <slug> [--agents ...] [--blind] [--auto-review] [--notes "..."]` — Unbounded follow-up plan suggestions.
- `smartflows review <slug> --target <S01|master> [--rubric builtin:plan-sufficiency|prompts/*.md]` — Unbounded follow-up reviews.
- `smartflows master <slug> [--notes "..."]` — Two-step read-only synthesis (`02-master-plan.md` + `LedgerVerifier`-checked `data/02-ledger.json`) and forward-only `masterReviewPasses[]`.
- `smartflows approve <slug> [--split]` — Human approval (including diff-based approval on direct IDE edits) and optional Task DAG decomposition.
- `smartflows split <slug>` — Emit `data/03-task-graph.json` and `tasks/<slug>/tasks/NN-*.md` with Wave-0 contracts and automatic `ownedPaths` overlap serialization.
- `smartflows serve [--print-systemd-unit]` — Launch the cookie-authenticated localhost server and 5-screen React Planning Workbench UI (or print a user `systemd` unit).
- `smartflows trigger --issue <n> [--comment-id <id> | --event-id <id>]` — Thin CLI trigger for optional RelayRunner dispatch when opt-in GitHub automation is enabled.

## Documentation

- [Developer Quickstart](./docs/dev-guide/quickstart.md) — Prerequisites, global installation (`smartflows install`), `doctor` verification, end-to-end CLI & Web UI walkthrough, host-agent `SKILL.md` usage, and `smartflows.json` preset customization.
- [Architecture & Engineering Guide](./docs/dev-guide/architecture.md) — Three-layer system diagram, Layer 1 (`@iserter/cli-agents` v0.3) read-only sandboxing & cross-process lockfiles, external scrubbed snapshots, `LedgerVerifier` & forward-only review provenance, CAS IDE edit conflict protection, localhost CSRF/DNS-rebinding security, and Phase 2/3 extension seams.
- [LedgerVerifier Reference](./docs/dev-guide/LedgerVerifier.md) — How `ActiveRequiredFindings` and deterministic 100% adoption/rejection verification work across synthesis, revisions, and human edits.
- [Opt-In GitHub Automation](./docs/dev-guide/github-automation.md) — Off by default (`github.enabled: false`). Outbound `gh` ETag poller, isolated external task worktrees, Draft PR sync at human gates, and optional RelayRunner dispatch.
- [Always-On Linux Dev Server & Tailscale](./docs/dev-guide/dev-server-tailscale.md) — User `systemd` service setup, `tailscale serve` HTTPS access, headless CLI sign-in, and Doctor health alerts.

## License

MIT
