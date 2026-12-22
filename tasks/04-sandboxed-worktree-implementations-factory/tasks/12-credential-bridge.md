# T12: Subscription credential bridge

- **Wave:** 1
- **Depends On:** `T01`, `T02`, `T03`
- **Owned Paths:** `src/sandbox/authBridge.ts`, `src/sandbox/authBridge.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/sandbox/authBridge.test.ts`

---

## Goal
Prepare the one vendor login a builder or reviewer needs, without exposing anything else (*Credential bridge*).

## Implementation
Implement `CredentialBridge` with injectable home directory, environment, platform and clock. For the selected provider it returns an in-memory payload of guest-relative files and runner process environment, or a typed unavailable result with remediation text.

| Provider | Rule |
|---|---|
| Claude Code on Linux | Only `~/.claude/.credentials.json`, never the whole directory |
| Claude Code on macOS | Only a user-supplied `CLAUDE_CODE_OAUTH_TOKEN`. Never read the Keychain |
| Codex | `$CODEX_HOME/auth.json`; refuse it if it contains an API key |
| OpenCode | Copy only the auth entry for the selected subscription; refuse API-key entries. Built-in free models may need no credentials |
| Antigravity | Available only if T03 confirmed exact files; otherwise unavailable for building |

- Remove refresh tokens where the format allows and the CLI still works according to the T03 report.
- Require the access token to outlast the step timeout when an expiry is known. Otherwise report the login as expired or too short.
- Provide `restage()` for the single retry after an in-guest login expiry.
- Provide the guest environment allowlist. Never forward `*_API_KEY`, `GH_TOKEN`, `GITHUB_TOKEN`, `AWS_*`, `SSH_AUTH_SOCK`, `~/.ssh` or `~/.aws`.
- Payloads are delivered on stdin. Never write them to a host file, argument, log or error message, and give the payload type a redacting `toJSON` and inspect output.
- Reject symlinked credential files that resolve outside the expected directory. Nothing is ever written back.
- Export per-provider vendor endpoint allowlists for the build and review phases.

## Tests
Use synthetic credentials only. Cover poisoned environments, API-key files, OpenCode filtering, short expiry, missing files, macOS behaviour, redaction in logs and errors, and unchanged source files.
