# T10: Generalize serverClient into postToServer

- **Wave:** 1
- **Depends On:** `T02`, `T01`
- **Owned Paths:** `src/cli/serverClient.ts`, `src/cli/serverClient.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/cli/serverClient.test.ts`

---

## Goal
Provide the reusable HTTP client for `smartflows trigger` (§3.7).

## `src/cli/serverClient.ts`
- **`postToServer<T>({ path, body, repoRoot?, serverUrl?, timeoutMs?, homeDir? })`:**
  - Resolve the base URL from `serverUrl`, then `process.env.SMARTFLOWS_SERVER_URL`, then the local server config / default `http://127.0.0.1:4317`.
  - Read the bearer token through `readLocalServerToken`. A missing token gives `{ kind: 'no-token' }`.
  - POST JSON with `Authorization: Bearer`.
  - Return a discriminated union:
    - `{ kind:'ok', status, json }`
    - `{ kind:'http-error', status, json }`
    - `{ kind:'offline', error }` for ECONNREFUSED, timeout or DNS failure
    - `{ kind:'no-token' }`
- **`delegateActionToServer`** is refactored onto `postToServer`, with unchanged signature, return values, error messages and exit behaviour.
- **`isLocalServerOnline`** is unchanged.
- **Never log the token.**

## Tests (`src/cli/serverClient.test.ts`)
- Start a tiny `http.createServer` on an ephemeral port:
  - 202 gives `ok`.
  - 403 gives `http-error` with the body.
  - A closed port gives `offline`.
  - A missing token file gives `no-token`.
- `SMARTFLOWS_SERVER_URL` env precedence.
- `delegateActionToServer` behaves as before for success and server-error cases.
