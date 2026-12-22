# T23: Write-mode builder invoker with safe fallback

- **Wave:** 3
- **Depends On:** `T01`, `T02`, `T03`, `T06`, `T08`, `T10`, `T16`
- **Owned Paths:** `src/engine/implementation/builder.ts`, `src/engine/implementation/builder.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/implementation/builder.test.ts`

---

## Goal
Run one build, repair, revision or integration-fix attempt. `SmartFlowsEngine.invokeCliAgent` stays read-only and is not used here.

## Implementation
- Resolve the builder in this order: explicit `--builder`, `perTask`, `perWave`, `builder.agent`. Resolve callability through `resolveCallableAgentId`, including sandbox login availability.
- Materialize the starting tree, then prepare a read-only context mount outside the repository with the task spec, approved plan, human notes, prior failures and the current ledger.
- Run with `mode: 'write'` through `RunQueue` and the run-specific `CliAgentRegistry` from T16. Refuse to run if the provider is not a `SandboxedProvider`, except in the separately marked `unsafe-local` mode.
- On `quota-exceeded` or `provider-not-authenticated`, discard the working directory and rebuild it from the attempt's starting tree before trying the next fallback. Never let a second agent inherit partial edits.
- Validate the final `BuilderReport`. Host validation is authoritative.
- Capture the tree, create the checkpoint ref before writing the build record, and record the cause, the actual agent and family, base and tree SHAs, `codeTreeSha` and the report. Capture partial work after a timeout as a checkpoint, but mark the attempt failed.
- If nothing changed, return a no-op outcome with `noChangeReason`; the task runner decides whether it is acceptable.
- Emit the existing live agent events with command `implement`, and write logs to `.smartflows/logs/`.
- Always clean up the build tree and session. Map no available agent to `agent-unavailable` and user abort to `stopped`.

## Tests
Override precedence, tree reset between agents, actual builder recorded, checkpoint before record, refusal of an unsandboxed provider, invalid report, no change, timeout, abort, cleanup, and the primary checkout unchanged.
