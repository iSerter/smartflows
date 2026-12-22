# T31: Server actions, reads, live events and startup reaping

- **Wave:** 7
- **Depends On:** `T01`, `T02`, `T03`, `T09`, `T26`, `T30`
- **Owned Paths:** `src/server/app.ts`, `src/server/implementationRoutes.ts`, `src/server/implementationRoutes.test.ts`, `src/server/server.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/server/implementationRoutes.test.ts src/server/server.test.ts src/server/security.test.ts`

---

## Goal
Expose implementation runs through the existing server without weakening its guards.

## Actions
Extend `POST /api/tasks/:slug/actions/:action` with `implement`, `check`, `stop-implementation`, `dismiss-escalation`, `ack-protected-paths` and `ack-baseline`. Keep current project lookup and `wait: true` behaviour.
- Validate bodies with Zod. Pass only known options to the engine: wave, task ID, builder, sandbox, resume, fresh and note.
- `implement` and `check` are asynchronous unless `wait` is true. The other four are fast actions that return their result.
- Client input alone cannot enable `unsafe-local`; the engine still requires the config opt-in.
- `cancel` keeps marking the whole task `CANCELLED` and now also aborts the scheduler through the engine. `stop-implementation` stops only the run.
- Background failures broadcast a useful message, as existing actions do.

## Reads (`implementationRoutes.ts`)
- `GET /api/tasks/:slug/implementation`: derived state, bounded record summaries, code ledger entries and open escalations.
- `GET /api/tasks/:slug/implementation/diff?task=T01`: validate the task ID against the graph, generate the diff with the hardened helpers, cap its size and return a truncated flag. Never accept a ref or path from the client.
- Register both behind the existing host, origin and session guards.

## Other changes
- `/preview` accepts `implement` and `check` and loads the graph and landed IDs.
- Broadcast `implementation-updated` over SSE.
- On startup, reap sandbox resources whose owner is dead without delaying readiness. On shutdown, abort schedulers and wait a bounded time for sandbox teardown.

## Tests
Use `FakeProvider` and the fake driver. Cover authentication and origin rejection on every new route, invalid bodies, async and waiting modes, stop versus cancel, unknown tasks, diff cap, SSE delivery, startup reaping, and unchanged responses for planning-only tasks.
