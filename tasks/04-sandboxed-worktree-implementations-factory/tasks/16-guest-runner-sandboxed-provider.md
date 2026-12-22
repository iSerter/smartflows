# T16: Guest runner bundle and host SandboxedProvider

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T03`, `T09`
- **Owned Paths:** `src/sandbox/guest/runner.ts`, `src/sandbox/guest/runner.test.ts`, `src/sandbox/guest/repository.ts`, `src/sandbox/sandboxedProvider.ts`, `src/sandbox/sandboxedProvider.test.ts`, `tsup.config.ts`, `package.json`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/guest/runner.test.ts src/sandbox/sandboxedProvider.test.ts`
  - `pnpm build:node`

---

## Goal
Run unmodified vendor CLIs through `cli-agents` inside the guest, while the host still uses `RunQueue` and the normal event path.

## Guest runner
- Read one protocol request from stdin, place credential files in the memory-backed guest home, then remove the request from memory where practical.
- Create the synthetic repository: one root commit whose tree equals the task base, no remote, no parent and no host path. Assert `HEAD^{tree}` equals the expected SHA before the phase starts. Put this in `repository.ts` so hooks and setup can reuse it.
- Support operations: run an agent request, prepare the repository, and perform a real `git commit` with repository hooks active.
- Use `CliAgentRegistry` from `cli-agents` in the guest. Emit `CliEvent` frames and one final result on stdout; send diagnostics to stderr.
- Apply the environment allowlist again. Forward termination to the CLI process group.

## Host provider
- `SandboxedProvider` implements `CliAgentProvider` for a real provider ID, wrapping an injected session opener and `CredentialBridge`. Register it in a run-specific `CliAgentRegistry` built with constructor overrides.
- Detection is delegated to the host registry, with bridge availability merged in.
- `run()` opens the correct phase session, sends the request over stdin, streams events, honours abort and timeout, and always closes the session.
- `validateOutput` is a function and cannot cross the boundary: send `jsonSchema`, then validate again on the host. Treat all guest output as untrusted.
- Preserve error codes, especially `quota-exceeded` and `provider-not-authenticated`, and restage credentials once on login expiry.
- If T03 chose the output-mount fallback for structured write results, implement it here.

## Packaging
- `tsup.config.ts`: separate self-contained entries for the guest runner and proxy, bundling their dependencies without type declarations. Keep existing entry outputs.
- `package.json`: add `contrib/sandbox` to `files` and the script `smoke:sandbox` (`tsx scripts/sandbox-smoke.ts`, delivered by T37). Add no new dependencies.

## Tests
Fake provider and session: event streaming, host revalidation, malformed frames, cancellation, timeout, restage once, secret absence from specs, clean guest `git status`, and base tree mismatch.
