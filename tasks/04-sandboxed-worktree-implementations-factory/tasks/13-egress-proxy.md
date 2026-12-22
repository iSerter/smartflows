# T13: Allowlisting egress proxy

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/sandbox/egressProxy.ts`, `src/sandbox/egressProxy.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/egressProxy.test.ts`

---

## Goal
A small `CONNECT` proxy that is the guest's only route out in networked phases (*Enforced network egress*).

## Implementation
- `startEgressProxy({ bindHost, port, allowedHosts, sessionToken, resolver, limits, signal })` returns an `EgressProxyHandle` with address, proxy URL and idempotent `close()`.
- Accept only `CONNECT host:443` by default. Reject plain HTTP proxy requests and other ports unless an allowlist entry names the port.
- Match host names exactly, with an explicit `*.example.com` form for subdomains. Normalize case and trailing dots. Reject IP literals, user info and malformed authorities.
- Resolve DNS in the proxy. Reject the connection if any selected address is private, loopback, link-local, multicast, unspecified, carrier-grade NAT or an IPv4-mapped equivalent. Connect to the validated address, so a second lookup cannot change it.
- Require the per-session token through `Proxy-Authorization`, compared in constant time.
- Do not intercept TLS. Log only host, verdict and byte counts, never tokens.
- Cap header size, handshake time, idle time and concurrent connections.
- The file must also run standalone for the Docker sidecar: a `main` entry that reads its configuration, including the token, from stdin. Use Node built-ins only, so no dependency install is needed.

## Tests
Use local sockets and an injected resolver. Cover allowed and denied hosts, wildcard edges, missing and wrong tokens, rebinding to private addresses, IPv6 forms, oversized headers, timeouts, abort, and closing active tunnels. The test path that permits a loopback upstream must be an explicit internal test option, off by default.
