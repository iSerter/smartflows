# SmartFlows

Local-first, subscription-native multi-agent planning & software factory built in TypeScript. SmartFlows orchestrates **2 to 4+ coding-agent CLIs** (`claude`, `agy`, `codex`, `opencode`) over your existing vendor subscriptions—never raw AI API keys.

## Quick Start

```bash
pnpm install
pnpm build

# Check CLI installations, subscription auth, and quota status
pnpm smartflows doctor

# Start the localhost Planning Workbench Web UI (127.0.0.1:4317)
pnpm smartflows serve
```

## CLI Commands

- `smartflows doctor [--json]` — Verify subscription logins (`claude`, `agy`, `codex`, `opencode`), `ffmpeg`/`ffprobe`, and prune orphaned worktrees.
- `smartflows new <slug> [--preset plan-standard|plan-deep]` — Create `tasks/<slug>/00-task-brief.md` and `data/manifest.json`.
- `smartflows plan <slug> [--agents a,b,...] [--detach]` — Run deterministic inventory (`data/00-context.json` + `ffmpeg` frames), conditional Clarify Gate, parallel blind suggestions, and cross-reviews.
- `smartflows suggest <slug> [--agents ...] [--blind] [--auto-review] [--notes "..."]` — Unbounded follow-up plan suggestions.
- `smartflows review <slug> --target <S01|master> [--rubric builtin:plan-sufficiency|prompts/*.md]` — Unbounded follow-up reviews.
- `smartflows master <slug> [--notes "..."]` — Two-step read-only synthesis (`02-master-plan.md` + `LedgerVerifier`-checked `data/02-ledger.json`) and forward-only `masterReviewPasses[]`.
- `smartflows approve <slug> [--split]` — Human approval (including diff-based approval on direct IDE edits) and optional Task DAG decomposition.
- `smartflows split <slug>` — Emit `data/03-task-graph.json` and `tasks/<slug>/tasks/NN-*.md` with Wave-0 contracts and automatic `ownedPaths` overlap serialization.
- `smartflows serve` — Launch the cookie-authenticated localhost server and 5-screen React Planning Workbench UI.
