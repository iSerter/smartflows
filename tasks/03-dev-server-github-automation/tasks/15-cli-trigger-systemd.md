# T18: CLI: smartflows trigger and serve --print-systemd-unit

- **Wave:** 2
- **Depends On:** `T02`, `T10`, `T11`, `T01`
- **Owned Paths:** `src/cli/bin.ts`, `src/cli/trigger.ts`, `src/cli/trigger.test.ts`, `src/cli/systemdUnit.ts`, `src/cli/systemdUnit.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/cli/trigger.test.ts src/cli/systemdUnit.test.ts`

---

## Goal
The CLI surfaces from §3.7 and §3.8.

## `src/cli/trigger.ts`
- **`runTriggerCommand({ issue, commentId?, eventId?, repo?, serverUrl? }): Promise<number>`.**
  - Validate that `issue` is a positive integer and that `commentId` and `eventId` are not both set; otherwise exit 1 with a usage message.
  - Build a `TriggerRequest` with `repoRoot` = resolved `--repo`, or cwd if absent. Accept **no actor or body fields**.
  - Call `postToServer({ path:'/api/github/trigger', body })`.
- **Mapping to exit codes (`TRIGGER_EXIT`):**
  - `ok` with 202, queued or deduplicated: 0. Print `queued <slug?>` or `deduplicated`.
  - `offline` or `no-token`: 2. Print a retryable hint.
  - `http-error` with 403 or 422: 3. Print the rejection reason.
  - Anything else: 1.
- **Never return 42.** Never run agents in-process.

## `src/cli/systemdUnit.ts`
- **`renderSystemdUnit({ nodePath=process.execPath, cliPath, repoRoot, pathEnv=process.env.PATH })`.** Read `contrib/systemd/smartflows-serve.service` if it can be resolved relative to the package; otherwise use an embedded copy of the identical template string (tsup bundles code, not contrib). Then substitute `@NODE@`, `@SMARTFLOWS_CLI@`, `@REPO@` and `@PATH@`.
- **Quoting:** quote paths containing spaces per systemd rules.
- **No secrets:** never include tokens or env values other than `PATH`.

## `src/cli/bin.ts`
- Add a `trigger` subcommand: `--issue <n>` (required), `--comment-id <id>`, `--event-id <id>`, `--server-url <url>`, plus the global `--repo`. It runs `process.exitCode = await runTriggerCommand(...)`.
- Add a `serve --print-systemd-unit` flag. It prints `renderSystemdUnit(...)` to stdout and exits 0 **without starting the server**. `cliPath` is resolved from `process.argv[1]` with `fs.realpathSync`.
- Existing commands and exit codes are unchanged.

## Tests
- **`trigger.test.ts`:** inject a stubbed `postToServer`.
  - 202 gives 0. A dedupe gives 0.
  - Offline gives 2. `no-token` gives 2.
  - 403 gives 3. 422 gives 3. 500 gives 1.
  - Both IDs set gives 1.
  - The request body never contains `actor`.
- **`systemdUnit.test.ts`:**
  - The output contains `ExecStart=<node> <cli> --repo <repo> serve`, `Environment=PATH=<path>`, `UMask=0077`, `Restart=on-failure`, `KillSignal=SIGTERM`, `TimeoutStopSec=30`, `EnvironmentFile=-%h/.smartflows/env` and `WantedBy=default.target`.
  - No `@…@` placeholders remain.
  - The embedded template equals the `contrib/` file (parity test reading the repo file).
