# AGENTS.md

SmartFlows (`@iserter/smartflows`) orchestrates coding-agent CLIs for planning, cross-reviews, a verified master plan and its implementation, on this machine or in a sandbox. TypeScript, ESM, Node >= 22, pnpm.

## Commands

```bash
pnpm typecheck                      # Node, web, web tests and e2e
pnpm test                           # Unit and integration tests, fake agents, no tokens
pnpm test src/engine/locks.matrix.test.ts   # One file
pnpm test:browser                   # Builds the UI, then runs web/e2e in a real Chromium
pnpm build                          # tsup + vite, into dist/
pnpm smartflows <command>           # Run the CLI from source
pnpm dev:web                        # Vite dev server, proxies /api to 127.0.0.1:4317
```

- There is no CI and no linter. Run `pnpm typecheck && pnpm test` before you call work done, and `pnpm test:browser` too if you changed `web/` or `src/server/`.
- If tests time out on a busy machine: `pnpm test --maxWorkers=4 --minWorkers=1`.
- `pnpm smoke:m0`, `pnpm smoke:local` and `pnpm smoke:sandbox` use the real CLIs or sandboxes on this machine. Run them only when asked.

## Layout

- `src/schemas/`: Zod schemas for config and artifacts, and the wire types shared with the browser
- `src/engine/`: deterministic engine. `workflows.ts` holds `SmartFlowsEngine`; `implementation/` is the experimental build factory
- `src/sandbox/`: local, Docker and Tart drivers, egress proxy, guest runner
- `src/server/`: Hono API, SSE and security. `src/cli/`: Commander CLI. `src/github/`: opt-in automation
- `web/src/`: React 19 and Tailwind v4 UI. `web/e2e/`: browser tests

Running the CLIs themselves (flags, env allowlist, queue) is the job of the separate package `@iserter/cli-agents`.

## Rules that must hold

- **Subscriptions only.** Never call model APIs or add API-key providers. The supported CLIs are `claude`, `agy`, `codex` and `opencode`. Google models go through `agy`, not Gemini CLI.
- **Planning and reviews are read-only.** Only the engine writes to `tasks/<slug>/`.
- **State is computed, not stored.** `evaluateTaskState` and `evaluateImplementationState` derive it from artifacts, records and git. Don't add a "current step" field.
- **Never overwrite human edits.** Writes to the master plan use compare-and-swap; a conflict becomes a staged candidate.
- **Builder code runs only through a driver.** Builds, setup, checks and repository hooks go through `src/sandbox/`, also with the default backend `local`, which has no sandbox. `local` is used only when it is configured or requested, never as a fallback, and needs a recorded human consent. An agent or `--yes` must not give it.
- **Lock order:** landing lock first, then `task.lock`. Hold `task.lock` for milliseconds only.
- **SSE events carry no page state.** They say what to load again. Only `web/src/state/sync.ts` decides on refetches, and start and undo buttons go through the guard in `web/src/state/actions.ts`.

## Conventions

- When you change a config key, update `src/schemas/config.ts` and `schemas/smartflows.schema.json` together. Tests compare them.
- `src/schemas/wireTypes.ts` must stay free of imports from `node:*`, Zod and Node-coupled engine modules. `web/src/guards.test.ts` limits what the UI may import, store and render.
- Use the current terms: *proposal*, *findings ledger*, *subtask* (a part of a *task*). Not "suggestion", or "task" for a subtask.
- Tests sit next to the code as `*.test.ts` and use the `fake` provider and the fixtures in `testing/` folders. They must not touch the real `~/.smartflows`; set `SMARTFLOWS_HOME` to a temporary folder.
- When behavior changes, update the matching guide in `docs/dev-guide/`, the README, and `.agents/skills/smartflows/SKILL.md`, which is shipped to users.
- Commits follow Conventional Commits with a scope, such as `feat(web): ...`. The body says why.

## Read before larger changes

- [Architecture](docs/dev-guide/architecture.md): invariants, locks, live state, disk layout
- [Implementation factory](docs/dev-guide/implementation-factory.md) and [Sandboxing](docs/dev-guide/sandboxing.md)
- [FindingsLedgerVerifier](docs/dev-guide/FindingsLedgerVerifier.md)
- [GitHub automation](docs/dev-guide/github-automation.md)
