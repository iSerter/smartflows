# Human Notes & Revision Directives

## NOTE-01 — 2026-12-27T14:41:16.992Z (human)

Direction for the master plan. Use P01 as the base and take the named parts from P02.

1. Execution: keep the runner as a child process behind a thin `local` driver (P01), so that processes and folders are cleaned up after SmartFlows was killed. Also handle background children that outlive a CLI that exits normally (P02-R01-F02). Add P02's explicit check that the unsandboxed provider is only used when the selected driver is `local`.
2. Consent: P01's store outside the repository, one notice per project, and GitHub confirmations tied to the issue number. One engine-level check covers implement, check and artifact hooks. `--yes` never grants consent. Define exactly what each of these entry points returns without consent (P01-R01-F04).
3. Re-checking after a switch between local mode and a sandbox: a check counts only in the environment class it really ran in. Compare what is recorded on each check, not the configured backend, because `--sandbox` can override it. Existing sandbox results must not become stale (P01-R01-F02, P02-R01-F05).
4. Environment of setup, checks and hooks: start from the existing `commandEnv` filter, which removes keys and tokens (P01).
5. Legacy `unsafe-local` and `allowUnsafeLocal`: normalize them on every load and save path. Keep them valid but marked as deprecated in the published JSON schema, so editors do not report existing files. Show one informational notice.
6. Context files: decide by the real CLI test. Leave them outside the tree if every CLI can read them there. Otherwise copy them into the tree, hidden from git, search and capture.
7. Changing and releasing `@iserter/cli-agents` is allowed when a CLI needs other flags. Put flag changes there, not in this repository. State exactly which changes are needed, and say how SmartFlows can be developed against the unreleased version. Publishing to npm is a step for the human.
8. Test the real CLIs first, and switch the default to `local` last.
9. The work is done directly on `main`. Every step must leave `main` working, with tests passing.
10. Prefer the smallest solution that meets the brief. Do not add settings, abstractions or migrations that the brief does not need.
