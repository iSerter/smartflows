# T08: Doctor github/headless sections, collectAuthAlerts, config load/save safety

- **Wave:** 2
- **Depends On:** `T01`, `T02`, `T07`
- **Owned Paths:** `src/engine/configLoader.ts`, `src/engine/headless.ts`, `src/engine/alerts.ts`, `src/engine/alerts.test.ts`, `src/engine/headless.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/engine/alerts.test.ts src/engine/headless.test.ts src/engine/engine.test.ts`

---

## Goal
The M4A readiness signals (§3.8 Doctor and Alert rules), plus load- and save-time GitHub safety (D08).

## `src/engine/headless.ts` (new)
- **`probeHeadless({ env=process.env, platform=process.platform, execFileImpl? })`** returns `{ platform, isHeadless: platform==='linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY, hasDbusSession: !!env.DBUS_SESSION_BUS_ADDRESS, underSystemd: !!env.INVOCATION_ID, lingerEnabled?: boolean }`.
  - `lingerEnabled` comes from `loginctl show-user $USER --property=Linger`. It is best-effort, with a timeout, and undefined on error.
- **`checkCodexAuthFilePerms(env)`** warns when `$CODEX_HOME/auth.json` (default `~/.codex/auth.json`) is group- or world-readable.

## `src/engine/alerts.ts` (new)
- **`collectAuthAlerts({ config, agents: AgentDoctorEntry[]/DetectionResult, ghAuth?: GhAuthStatus|null, ghInstalled, headless, hostname, now, serverHost, missingBinaries })`** is **pure**. It takes no I/O and returns `DoctorAlert[]` with stable IDs.
- **Agent rules:**
  - A required agent that is unauthenticated or non-compliant: critical.
  - `loginExpiresAt` under 24 h or already past: critical. Under 7 days: warning.
  - Remediation strings: `claude setup-token`, `chmod 600 $CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth list`.
- **GitHub rules:**
  - `github.enabled` with `gh` missing or unauthenticated: critical, with `gh auth login`.
  - Unsafe GitHub config: critical, listing the issue paths.
  - Enabled with empty `pollerHosts`: warning.
  - `allowedActors.length > 1`: warning (ToS).
- **Server rules:**
  - `server.host` is `0.0.0.0` / `::`, or a non-loopback address outside `100.64.0.0/10` / `fd7a:115c:a1e0::/48`: critical. Export a `classifyBindHost(host)` helper that handles IPv4, IPv6 and hostnames. A MagicDNS `*.ts.net` name counts as a warning-free Tailscale name.
  - A loopback (or null) `workbenchBaseUrl` on a headless host with GitHub enabled: info.
  - `underSystemd` with required agent binaries missing from `PATH`: critical.
- **Sorting:** results are sorted by `alertSeverityRank`.

## `src/engine/configLoader.ts`
- **`loadProjectConfig`:** after resolving the effective config, if `github.enabled && !validateGithubSafety(...).ok`, return the config with `github.enabled = false` and attach the safety issues, for example as `meta.githubSafetyIssues`, or exposed through a separate `getGithubSafety(config)`. It must **never throw** for this.
- **`saveProjectConfig`:** run `validateGithubSafety` on the would-be effective config, and throw a typed `ConfigValidationError { issues: {path,message}[] }`. The server maps it to 400.
- **`runDoctor`:**
  - Add `tools.gh` (via `whichBinary('gh')`).
  - Add a `github` section `{ enabled, effectiveSafe, installed, auth, repo, pollerHostMatch }`. It calls `gh auth status --hostname github.com` only when `gh` is installed, through an injectable `ghAuthProbe` param so tests stay offline.
  - Add a `headless` section via `probeHeadless`.
  - Add `alerts: DoctorAlert[]` via `collectAuthAlerts`.
  - Keep `warnings: string[]`, and also append the alert titles to it.
  - The existing prune of snapshots also iterates `validateIndex(...).valid`, calling `pruneOrphanedSnapshots(entry.worktreeDir, workRootDir)`. That loop is skipped cheaply when no index exists.
- **Shared primitive:** export a lightweight `collectAlertsForProject({ repoRoot, homeDir, forceDetect:false })` that runs non-forced detection, does **no pruning**, and calls `collectAuthAlerts`. The `/api/alerts` route uses it.

## Tests
- **`alerts.test.ts`:**
  - Expiry thresholds at 23 h (critical), 6 days (warning), 8 days (none) and in the past (critical).
  - The `gh` alert only when enabled.
  - Unsafe config gives a critical alert.
  - The `pollerHosts` and multi-actor warnings.
  - `classifyBindHost` for `127.0.0.1`, `0.0.0.0`, `100.101.1.2`, `192.168.1.5`, `fd7a:115c:a1e0::1` and `::1`.
  - Missing binaries under systemd.
- **`headless.test.ts`:** env-driven detection, and the codex perms check with a temp file at `0644` versus `0600`.
- **Config:** loading an unsafe config returns `enabled:false` without throwing, and saving it throws `ConfigValidationError`.
- **Regression:** `engine.test.ts` passes unchanged.
