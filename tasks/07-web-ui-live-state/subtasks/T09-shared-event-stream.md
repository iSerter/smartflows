# T09: One event stream for all tabs through a SharedWorker

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T05`
- **Owned Paths:** `web/src/state/sseConnection.ts`, `web/src/state/sseConnection.test.ts`, `web/src/state/eventsWorker.ts`, `web/src/state/eventsWorker.test.ts`, `web/src/state/liveEvents.ts`, `web/src/state/liveEvents.test.ts`, `web/src/state/useLiveSync.ts`, `web/src/state/session.ts`, `web/src/app/SignInSheet.tsx`, `web/vite.config.ts`, `web/e2e/shared-stream.e2e.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run web/src`
  - `pnpm build:web`
  - `pnpm test:browser web/e2e/shared-stream.e2e.ts web/e2e/smoke.e2e.ts`

---

## Goal

At least 10 tabs work at the same time, because they share one `/api/events` connection.

Master Plan sections: "Shared Event Stream for All Tabs", "Security & Policy Guardrails". Decision D04.

## Changes

- **`sseConnection.ts`:** a class without React that owns the `EventSource`, the reconnect delay with jitter and the session probe. Move this logic out of `LiveEventsStore`, and keep the injected scheduler, probe and factory.
- **`eventsWorker.ts`:** runs one `SseConnection` and sends events and status to all ports. Keep the port handling in a class that tests can use without a worker. Declare the few worker interfaces in this file, and do not add the `WebWorker` library.
- **`LiveEventsStore`:** only consumes events and status. Its public snapshot and the resync on each `connected` status stay as T05 left them.
- Implement the port rules in the plan: a synthetic `connected` for late tabs, `bye` on `pagehide`, a heartbeat every 30 seconds, removal after 3 minutes, return of a dropped tab, and closing the stream without ports. A page restored from the back/forward cache must attach again.
- After sign-in in any tab, that tab asks the worker to reconnect. The other tabs then check the session, resync and close their sign-in sheet if it is valid.
- Without `SharedWorker`, or if the worker fails to start, the tab runs `SseConnection` itself. It closes the stream while hidden and resyncs when visible.

## Constraints

- The worker must be emitted as a same-origin file under `assets/`, not as `blob:` or inline. The CSP and `guards.test.ts` stay unchanged, so read the guard rules first.
- The worker has no `window` or DOM. Check what `api.ts` does on import before using it for the probe, including its handler for 401 answers.
- No token goes into a URL or a worker message.
- Do not edit `AppShell.tsx`, which T06 changes at the same time. The wiring is in `useLiveSync.ts`.

## Tests

- The `SseConnection` and worker item of "Client Unit Tests".
- Change `it.fails` to `it` in `shared-stream.e2e.ts` and complete each `it.todo`: 10 tabs with one SSE client on the server, the same without `SharedWorker` and with one visible tab, and the worker under the real CSP without violations.
- Add a browser test for an expired session with several tabs: one probe, a sign-in sheet in every tab, and all sheets closed after one sign-in. Drafts stay.

## Acceptance criteria

- With 10 tabs open, all load, all show a change, and the server has one SSE client.
- A server restart causes one reconnect, not one per tab.
