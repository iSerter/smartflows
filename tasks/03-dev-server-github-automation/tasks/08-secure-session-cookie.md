# T09: Secure session cookie over HTTPS / tailscale serve

- **Wave:** 1
- **Depends On:** `T01`, `T02`
- **Owned Paths:** `src/server/security.ts`, `src/server/security.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/server/security.test.ts src/server/server.test.ts`

---

## Goal
Implement the cookie hardening in §3.8 and guardrail 9.

## `src/server/security.ts`
- **`issueSessionCookie(c, token)`** sets `secure: true` when either:
  - `new URL(c.req.url).protocol === 'https:'`, or
  - the `X-Forwarded-Proto` header equals `https` **and** the peer address is loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`). The peer comes from `@hono/node-server`'s `c.env.incoming.socket.remoteAddress`, with a guarded access.
- Keep `HttpOnly`, `SameSite=Strict` and the path exactly as today. Plain-HTTP localhost gets no `Secure`.
- Export a helper `isSecureRequest(c)` for testing.
- Do not change the Host/Origin guard semantics. Add a test confirming that a MagicDNS host listed in `server.allowedHosts` passes `buildAllowedHostSet` / `createHostAndOriginGuard`, and that an unknown host is blocked.

## Tests (`src/server/security.test.ts`, new)
- An HTTPS URL gives a `Set-Cookie` containing `Secure`, `HttpOnly` and `SameSite=Strict`.
- `X-Forwarded-Proto: https` from a loopback peer gives `Secure`. The same header from a non-loopback peer gives no `Secure`.
- Plain `http://127.0.0.1` gives no `Secure`.
- `my-box.tailnet.ts.net` in `allowedHosts` passes the guard, and `evil.example` gets 403.
- The existing `server.test.ts` still passes.
