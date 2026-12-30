# SmartFlows (`@iserter/smartflows`)

Local-first, subscription-native multi-agent planning & software factory built in TypeScript. SmartFlows orchestrates **2 to 4+ coding-agent CLIs** (`claude`, `agy`, `codex`, `opencode`) strictly over your existing vendor subscriptions—never raw AI API keys.

## Why SmartFlows?

A single AI agent often misses important points when it writes a plan, and you may only find out after it has built the wrong thing. Below, Gemini and Opus planned the same feature separately, then reviewed each other's plan. Each one found good ideas it had missed:

![Two cross-reviews of the same feature. Top: Gemini lists five ideas from Opus's plan that it missed. Bottom: Opus lists seven ideas from Gemini's plan that it missed.](./docs/problems/weak-planning/cross-review-collage.png)

SmartFlows automates this process, so you don't have to prompt each step by hand:

1. **Blind proposals:** agents from different vendors plan the same brief without seeing each other's work.
2. **Cross-reviews:** a different agent, from another vendor whenever possible, checks each plan for gaps and mistakes.
3. **One master plan:** the best ideas are merged, and a findings ledger checks that every required finding was either adopted or rejected with a reason.
4. **Your approval:** nothing is built until you approve the plan.

Here is a verified master plan in the Web UI, ready to approve and split into subtasks:

![The SmartFlows Web UI showing a master plan marked "Ready to approve", with its progress steps, an "Approve & split" button, and a checklist of 7 out of 7 required sections.](./assets/demo/smartflows-example-task.png)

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

# Synthesize 02-master-plan.md + 100% verified 02-findings-ledger.md, then approve & split
smartflows master 01-my-feature
smartflows approve 01-my-feature --split

# Or manage all your repositories visually in the Planning Workbench Web UI (127.0.0.1:4317)
smartflows serve
```

## Workflows

A task either **follows the project** or **names a workflow**: a built-in preset (`plan-standard`, `plan-deep`, `full-factory`, `quick-build`) or an entry of `workflows` in `smartflows.json`.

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

> **A task that follows the project gets everything the project says. A task that names a workflow gets that workflow, plus the project's repository facts** (such as agents, builder, checks, setup and sandbox). The project's `planning` slots, `implementation.enabled`, review passes and `reviewWaves` do not apply to it.

```bash
smartflows workflows                          # what is available, and what each one runs
smartflows new 02-fix --workflow bugfix       # without --workflow, the task follows the project
smartflows workflow 02-fix feature            # preview the effects, then change it
smartflows workflow 02-fix --follow-project
```

The New Task form, the task page and **Settings → Workflows** in the Web UI do the same. Which settings a workflow may contain, and the full precedence rule, are in the [Quickstart](./docs/dev-guide/quickstart.md#named-workflows). Changes of behavior are in the [changelog](./CHANGELOG.md).

## CLI Commands

- `smartflows install [--init]` — Install global `SKILL.md` files, link `~/.local/bin/smartflows`, and run `doctor`.
- `smartflows init [--preset plan-standard|plan-deep|full-factory|quick-build] [--lean-pr]` — Write `smartflows.json` in a project and register it in `~/.smartflows/projects.json`.
- `smartflows doctor [--json]` — Verify subscription logins (`claude`, `agy`, `codex`, `opencode`), `ffmpeg`/`ffprobe`, and prune orphaned worktrees.
- `smartflows new <slug> [--workflow <name>]` — Create `tasks/<slug>/00-task-brief.md` and `data/manifest.json`. `--preset` is an older alias.
- `smartflows workflows [--json]` — List the workflows, the default, and why an entry is unavailable.
- `smartflows workflow <slug> [<name> | --follow-project] [--yes]` — Show or change the workflow of a task.
- `smartflows plan <slug> [--agents a,b,...] [--detach]` — Run deterministic inventory (`data/00-context.json` + `ffmpeg` frames), conditional Clarify Gate, parallel blind proposals, and cross-reviews.
- `smartflows propose <slug> [--agents ...] [--blind] [--auto-review] [--notes "..."]` — Unbounded follow-up plan proposals.
- `smartflows review <slug> --target <P01|master> [--rubric builtin:plan-sufficiency|prompts/*.md]` — Unbounded follow-up reviews.
- `smartflows master <slug> [--notes "..."]` — Two-step read-only synthesis (`02-master-plan.md` + `FindingsLedgerVerifier`-checked `data/02-findings-ledger.json`) and forward-only `masterReviewPasses[]`.
- `smartflows approve <slug> [--split]` — Human approval (including diff-based approval on direct IDE edits) and optional Subtask DAG decomposition.
- `smartflows split <slug>` — Emit `data/03-task-graph.json` and `tasks/<slug>/subtasks/TNN-*.md` with automatic `ownedPaths` overlap serialization. It shows the longest dependency chain and the manual work, such as agent settings that a build cannot change. It aims for 3–10 subtasks, a soft target you can change with `planning.synthesis.targetSubtasks`. Wave 0 is used only when several subtasks share a contract.
- `smartflows implement <slug> [--wave n] [--subtask T03] [--resume] [--detach]` — **Experimental.** Build the approved task graph on this machine or in Docker or Tart sandboxes, with checks and code review by another agent, on its own branch. It shows the run counts, builders and longest dependency chain before it asks. You do the merge.
- `smartflows implement <slug> --cleanup` — Optional, once a task is ready to merge: fix or reject the smaller findings, then review again. It never starts by itself.
- `smartflows open <slug> [--subtask T03] [--path <dir>] [--remove]` — Put a built result into a folder you can run. It runs no code itself.
- `smartflows check <slug>` / `smartflows stop <slug>` — Run the checks again without AI, or stop a build after its current step.
- `smartflows allow-local <slug>` — Agree to build a task on this machine, without a sandbox.
- `smartflows sandbox build` / `smartflows sandbox prune` — Build the image for the optional sandbox, or remove leftovers.
- `smartflows serve [--print-systemd-unit]` — Launch the cookie-authenticated localhost server and 5-screen React Planning Workbench UI (or print a user `systemd` unit). Restart it after an update: an outdated server refuses to start work.
- `smartflows trigger --issue <n> [--comment-id <id> | --event-id <id>]` — Thin CLI trigger for optional RelayRunner dispatch when opt-in GitHub automation is enabled.

`plan`, `propose`, `review`, `master`, `run` and `implement` take `--detach`: they return once the background run has registered itself, and `smartflows wait <slug> --until-pause` follows it. Planning commands now ask for the batch confirmation before they detach, so without a terminal a large batch needs `--yes`.

## Development

```bash
pnpm typecheck
pnpm test                 # Unit and integration tests, with fake agents
pnpm build
pnpm test:browser         # The built UI in a real browser, against a real server
```

If tests time out on a busy machine, limit the workers: `pnpm test --maxWorkers=4 --minWorkers=1`.

`pnpm test:browser` needs a Chromium. Install one with `pnpm exec playwright install chromium`, or set `SMARTFLOWS_TEST_CHROME` to the path of an installed Chrome. The tests use temporary repositories and a temporary home directory, never `~/.smartflows`, and no tokens.

**Before a release**, run `pnpm test:browser` yourself. This repository has no CI, and `prepublishOnly` does not include it. `SMARTFLOWS_IDLE_SECONDS=300 pnpm test:browser web/e2e/idle.e2e.ts` also checks that an open page stays quiet for five minutes.

## Documentation

- [Developer Quickstart](./docs/dev-guide/quickstart.md) — Prerequisites, global installation (`smartflows install`), `doctor` verification, end-to-end CLI & Web UI walkthrough, host-agent `SKILL.md` usage, and `smartflows.json` workflows and presets.
- [Architecture & Engineering Guide](./docs/dev-guide/architecture.md) — Three-layer system diagram, Layer 1 (`@iserter/cli-agents` v0.3) read-only sandboxing & cross-process lockfiles, external scrubbed snapshots, `FindingsLedgerVerifier` & forward-only review provenance, CAS IDE edit conflict protection, localhost CSRF/DNS-rebinding security, and Phase 2/3 extension seams.
- [Implementation Factory](./docs/dev-guide/implementation-factory.md) — Experimental builds: workflow, gates, pause reasons, escalation, resuming and merging.
- [Sandboxing](./docs/dev-guide/sandboxing.md) — Building on this machine or in a sandbox: backends, logins, network limits, hooks, the risks you accept, and what has been tested.
- [FindingsLedgerVerifier Reference](./docs/dev-guide/FindingsLedgerVerifier.md) — How `ActiveRequiredFindings` and deterministic 100% adoption/rejection verification work across synthesis, revisions, and human edits.
- [Opt-In GitHub Automation](./docs/dev-guide/github-automation.md) — Off by default (`github.enabled: false`). Outbound `gh` ETag poller, isolated external task worktrees, Draft PR sync at human gates, and optional RelayRunner dispatch.
- [Always-On Linux Dev Server & Tailscale](./docs/dev-guide/dev-server-tailscale.md) — User `systemd` service setup, `tailscale serve` HTTPS access, headless CLI sign-in, and Doctor health alerts.

## License

MIT
