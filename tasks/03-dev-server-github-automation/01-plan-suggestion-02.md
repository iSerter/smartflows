# Plan Suggestion S02 — Phase 2: Optional GitHub Automation & Always-On Dev Server (`M4`)

## 1. Problem & Constraints

SmartFlows Phase 1 delivers a MacBook-first, subscription-native multi-agent planning workbench (`smartflows` CLI + localhost `smartflows serve` + React SPA). Phase 2 (`M4A` + `M4B`) adds two strictly opt-in capabilities without compromising the local MacBook workflow:

1. **Opt-in GitHub Issue & Draft PR Automation (`M4B`):** Allow a developer to trigger SmartFlows planning from GitHub issues (via label or slash comment) using an outbound `gh` REST `ETag` poller inside `smartflows serve`—requiring zero inbound ports, zero webhook tunnels, and zero `.github/workflows/*.yml` files in target repos—plus a thin `smartflows trigger` CLI command for optional RelayRunner / self-hosted Actions dispatch.
2. **Always-On Headless Linux Dev Server Readiness (`M4A`):** Make `smartflows serve` reliable unattended on a headless Linux host over Tailscale via `systemd --user`, proactive CLI/`gh` auth & expiry alerts in `doctor` and the Web UI Inbox, and preserved DNS-rebinding/CSRF/cookie security.

### Hard Constraints & Clarified Product Decisions
- **100% Additive & MacBook-First:** `github.enabled` defaults to `false`. When disabled, local CLI, `smartflows serve` (`127.0.0.1:4317`), `.agents/skills/smartflows/SKILL.md`, and `git.autoCommit: false` behave identically with zero polling or `gh` requirement.
- **Dirty-Checkout Isolation (Clarification `task-location`):** Issue-triggered tasks run **entirely inside a dedicated external git worktree** on `<branchPrefix><slug>` (default `smartflows/<slug>`). The user's primary working tree is never switched, committed, or written to; the task appears in the Web UI through worktree discovery.
- **Draft PR & Gate Comment Timing (Clarification `pr-timing`):** Push the `smartflows/<slug>` branch and open the Draft PR at the **first human gate** (`NEEDS_CLARIFICATION`, `WORKBENCH_READY`, `CONFLICT`, or `MASTER_VERIFIED`) with artifacts produced so far, then commit/push and update gate comments on every subsequent gate pause.
- **Workbench-Only Gate Resolution (Clarification `github-replies`):** GitHub issues/comments only trigger task intake. All clarifications, plan revisions, conflict resolutions, and approvals happen exclusively in the linked Workbench UI (`workbenchBaseUrl`).
- **Single-User Subscription & Read-Only Planning:** Enforce `actor ∈ github.allowedActors` (required non-empty when `github.enabled: true`) before creating tasks or invoking any agent. All planning/review runs remain strictly `mode: 'read-only'` with web/network/shell tools disabled.
- **Hook-Respecting Git Operations:** All automated commits inside task worktrees honor repository git hooks (never `--no-verify`) and task `.gitignore` policy (`applyTaskGitignorePolicy`).

---

## 2. Existing Repo Primitives to Reuse

- **Configuration & Schema Pipeline:**
  - `src/schemas/config.ts` (`RawSmartFlowsConfigSchema`, `EffectiveSmartFlowsConfigSchema`, `ServerConfigSchema`)
  - `src/schemas/presets.ts` (`BASE_SHARED`, `BUILTIN_PRESETS`, `resolveEffectiveConfig`)
  - `src/engine/configLoader.ts` (`loadProjectConfig`, `saveProjectConfig`, `runDoctor`, `DoctorReport`, `AgentDoctorEntry`)
  - `schemas/smartflows.schema.json` (kept in sync with Zod schemas)
- **Task Artifacts, State & Locking:**
  - `src/schemas/artifacts.ts` (`TaskManifestSchema`, `RuntimeStateSchema`)
  - `src/engine/locks.ts` (`withTaskLock`, `loadManifest`, `reapStaleInFlightRuns`)
  - `src/engine/state.ts` (`evaluateTaskState`, `EvaluatedTaskState`)
  - `src/engine/workflows.ts` (`SmartFlowsEngine`, `SmartFlowsLiveEvent`, `listTaskSlugs`, `getTaskDir`, `getTaskStatus`, `createTask`, `runPlanBatch`)
- **Git & External Worktrees:**
  - `src/engine/gitPolicy.ts` (`applyTaskGitignorePolicy`, `maybeAutoCommitTask`, rebase/merge sentinel checks)
  - `src/engine/snapshots.ts` (`createScrubbedSnapshot`, `pruneOrphanedSnapshots` under `~/.smartflows/work/<repoId>/<runId>/`)
  - `src/engine/utils.ts` (`computeRepoId`, `getSmartFlowsHomeDir`, `sanitizeSlug`, `writeJsonAtomic`, `readJsonIfExists`)
- **Server, Registry, Security & CLI Delegation:**
  - `src/server/app.ts` (`createSmartFlowsApp`, `startSmartFlowsServer`, `broadcast`, `shutdown`, `/api/doctor`, `/api/config`, `/api/tasks/*`, `/api/events`)
  - `src/server/projectsRegistry.ts` (`ProjectsRegistry`, `~/.smartflows/projects.json`)
  - `src/server/security.ts` (`ensureServerBootstrapToken`, `buildAllowedHostSet`, `createHostAndOriginGuard`, `createApiAuthMiddleware`, `issueSessionCookie`)
  - `src/cli/serverClient.ts` (`readLocalServerToken`, `isLocalServerOnline`, `delegateActionToServer`)
  - `src/cli/bin.ts` (Commander CLI commands and `SIGTERM`/`SIGINT` server shutdown)
- **Revamped Web UI & Wire Types:**
  - `src/schemas/wireTypes.ts` (zero-import shared DTOs for Node + browser)
  - `web/src/api.ts`, `web/src/state/projectData.ts`, `web/src/app/AppShell.tsx`
  - `web/src/features/home/HomeView.tsx` ("Needs your attention" inbox area)
  - `web/src/features/settings/SettingsView.tsx`, `web/src/features/settings/DoctorTab.tsx`, `web/src/model/settingsModel.ts`, `web/src/lib/router.ts` (`SettingsTabId`, `formatRoute`)

---

## 3. Proposed Architecture & Data Flow

### 3.1 Configuration Schema & Settings UI (`github` block)

Add an opt-in `GithubConfigSchema` to `src/schemas/config.ts`, `src/schemas/presets.ts`, and `schemas/smartflows.schema.json`:

```ts
export const GithubConfigSchema = z.object({
  enabled: z.boolean().default(false),
  repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/).optional(), // auto-detected from git origin if omitted
  pollIntervalSeconds: z.number().int().min(15).max(3600).default(45),
  triggerLabel: z.string().min(1).default('smartflows:plan'),
  triggerComment: z.string().min(1).default('/smartflows plan'),
  allowedActors: z.array(z.string().min(1)).default([]),
  branchPrefix: z.string().min(1).default('smartflows/'),
  baseBranch: z.string().min(1).optional(), // defaults to repo remote HEAD branch
  createDraftPr: z.boolean().default(true),
  workbenchBaseUrl: z.string().url().optional() // defaults to http://<server.host>:<server.port>
}).superRefine((val, ctx) => {
  if (val.enabled && val.allowedActors.length === 0) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['allowedActors'],
      message: 'github.allowedActors must contain at least one GitHub username when github.enabled is true.'
    })
  }
})
```

- `BASE_SHARED` in `src/schemas/presets.ts` sets `github: { enabled: false, pollIntervalSeconds: 45, triggerLabel: 'smartflows:plan', triggerComment: '/smartflows plan', allowedActors: [], branchPrefix: 'smartflows/', createDraftPr: true }`.
- `RawSmartFlowsConfigSchema` accepts `github: GithubConfigSchema.partial().optional()`; `resolveEffectiveConfig()` merges `raw.github` over preset defaults and validates the combined object (so `enabled: true` with empty `allowedActors` fails fast on config load/save).
- **Web UI Settings (`web/src/features/settings/GitHubTab.tsx`):**
  - Add `'github'` to `SettingsTabId` in `web/src/lib/router.ts`, `TABS` in `SettingsView.tsx`, and `RawConfigObject` / `resetRawSlot` / `computePreviewEffective` in `web/src/model/settingsModel.ts`.
  - Provide clean visual controls: Enable toggle, Repository (`owner/repo`, placeholder auto-detected), Allowed Actors tag/comma list (with inline validation warning if enabled & empty), Trigger Label, Trigger Slash Comment, Poll Interval (s), Branch Prefix, Base Branch, Create Draft PR toggle, and Workbench Base URL (with live preview of generated deep link).
  - Changes stay synchronized with `JsonTab.tsx` via the existing `rawDraft` / `rawJsonText` flow.

### 3.2 Dedicated External Task Worktrees (Dirty-Checkout-Safe Isolation)

To honor Clarification `task-location` without conflicting with `createScrubbedSnapshot()` ephemeral snapshots:

- **Separate Storage Namespace:**
  - Ephemeral blind-run snapshots remain in `~/.smartflows/work/<repoId>/<runId>/` (pruned by `pruneOrphanedSnapshots()`).
  - Persistent GitHub task worktrees live in `~/.smartflows/worktrees/<repoId>/<slug>/` (`0700` parent dirs), managed by a new module `src/engine/taskWorktrees.ts`.
  - Metadata index `~/.smartflows/worktrees/<repoId>/index.json` (`0600`) records `{ slug, worktreeDir, branch, baseBranch, createdAt, source: 'github' }`.
- **Provisioning (`ensureTaskWorktree`):**
  1. Fetch latest base branch ref (`git fetch origin <baseBranch>`) without touching the primary working tree or `HEAD`.
  2. Resolve start ref (`origin/<baseBranch>`, falling back to local `<baseBranch>` or `HEAD`).
  3. Create branch `<branchPrefix><slug>` and attach worktree: `git worktree add -B <branch> <worktreeDir> <startRef>` (or reuse existing worktree if already attached and valid).
  4. Never run `git checkout` or write files in `repoRoot`.
- **Engine & Web UI Integration (`SmartFlowsEngine`):**
  - Add `resolveTaskLocation(slug)` returning `{ taskDir, repoRootForTask, isExternalWorktree, branch? }`:
    - Checks `<repoRoot>/<tasksDir>/<slug>` first; if absent, checks `~/.smartflows/worktrees/<repoId>/index.json` -> `<worktreeDir>/<tasksDir>/<slug>`.
  - `listTaskSlugs()` returns the sorted union of primary `<repoRoot>/<tasksDir>/*` and valid registered worktree task slugs.
  - `getTaskDir(slug)` delegates to `resolveTaskLocation(slug).taskDir`.
  - When running `buildDeterministicContext()`, `createScrubbedSnapshot()`, or `maybeAutoCommitTask()` for an external worktree task, `SmartFlowsEngine` passes `repoRootForTask` (the worktree root) and forces `includeWorkingTree: false` (or worktree HEAD) so uncommitted edits in the developer's primary checkout never leak into GitHub-triggered plans.
  - Expose lightweight provenance metadata (`githubIntake` from `data/00-github-intake.json`) in `GET /api/tasks` and `GET /api/tasks/:slug` so the Web UI can display the linked GitHub issue/PR badge and external link.
  - When a worktree task is resolved (`COMPLETED` or `CANCELLED`), provide an explicit cleanup helper (or keep the worktree until pruned/deleted) while never deleting the primary repo's branches unexpectedly.

### 3.3 Outbound `gh` REST `ETag` Poller (`src/github/`)

Split GitHub automation into three small, cohesive, testable modules under `src/github/`:

1. **`src/github/ghClient.ts` — Injectable `GhTransport` & `gh` CLI Wrapper:**
   - Defines `GhTransport` interface:
     - `apiGet({ endpoint, etag? }): Promise<{ status: 200 | 304 | number; etag?: string; body?: unknown; headers: Record<string, string> }>`
     - `apiPost({ endpoint, payload }): Promise<{ status: number; body: unknown }>`
     - `apiPatch({ endpoint, payload }): Promise<{ status: number; body: unknown }>`
     - `checkAuth(): Promise<{ installed: boolean; authenticated: boolean; account?: string; scopes?: string[]; detail: string }>`
   - Default `ExecFileGhTransport` uses `execFile('gh', ['api', '-i', ...])` (strict argv array, zero shell interpolation), passes `-H "If-None-Match: <etag>"` on conditional GETs, parses the HTTP status line and response headers (`ETag`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, `Retry-After`) + JSON body, and treats `304 Not Modified` as a normal zero-cost response.
   - Repo coordinate resolution: uses `config.github.repo` if set, otherwise parses `git remote get-url origin` (supporting both `git@github.com:owner/repo.git` and `https://github.com/owner/repo(.git)?`).

2. **`src/github/poller.ts` — Multi-Project Conditional Poller:**
   - Managed by `createSmartFlowsApp()` in `src/server/app.ts` via a `GithubPollerManager`.
   - On server startup, iterates registered projects in `ProjectsRegistry`: only projects with `config.github.enabled === true` start a poll timer. When `PUT /api/config`, `POST /api/projects`, or `DELETE /api/projects/:id` runs, `pollerManager.reconcileProject(projectId)` starts, stops, or updates the interval live.
   - **Persisted State (`~/.smartflows/github/<repoId>/poller-state.json`, mode `0600`):**
     ```ts
     {
       version: 1,
       repo: 'owner/repo',
       endpoints: {
         issues: { etag?: string, lastPolledAt?: string },
         comments: { etag?: string, lastPolledAt?: string, since?: string }
       },
       processedTriggers: Record<string, { taskSlug: string, processedAt: string, actor: string }>,
       issueToSlug: Record<string, string> // issueNumber -> taskSlug
     }
     ```
   - **Poll Cycle (single-flight per project):**
     1. Conditional GET `/repos/{owner}/{repo}/issues?labels={triggerLabel}&state=open&sort=updated&direction=desc&per_page=30` with `If-None-Match`.
     2. Conditional GET `/repos/{owner}/{repo}/issues/comments?sort=updated&direction=desc&per_page=50[&since=...]` with `If-None-Match` (filtering comments matching `triggerComment` prefix/line).
     3. On `304`, update `lastPolledAt` and stop (0 rate-limit cost).
     4. On `200`, save new `etag` and inspect candidate triggers:
        - Skip pull requests returned by the `/issues` endpoint (`item.pull_request` present).
        - Compute canonical trigger key: `issue:<number>:label:<label>` or `comment:<commentId>`. Skip if already in `processedTriggers` or if `issueToSlug[number]` already has an active task (prevents duplicate task creation when both label and comment fire).
        - Enforce `allowedActors` (case-insensitive GitHub login match). Unauthorized actors are logged (audit warning) and recorded as ignored without creating tasks or spawning agents.
        - On authorized trigger: create worktree, snapshot `00-task-brief.md` + `data/00-github-intake.json`, record `processedTriggers` + `issueToSlug` atomically, broadcast `task-updated`, and enqueue `engine.runPlanBatch({ slug, includeWorkingTree: false })`.
   - **Graceful Shutdown:** `pollerManager.stopAll()` clears all timers and aborts in-flight `gh` child processes when `shutdown()` runs.

3. **`src/github/sync.ts` — Gate-Triggered Branch Push, Draft PR & Idempotent Comments:**
   - Hooked into `SmartFlowsEngine` `task-updated` events inside `src/server/app.ts` (serialized per-slug via an in-memory promise queue so rapid transitions never race).
   - Gate badges that trigger GitHub sync: `NEEDS_CLARIFICATION`, `WORKBENCH_READY`, `CONFLICT`, `MASTER_VERIFIED` (when `inFlightRuns.length === 0`).
   - **Sync Steps:**
     1. Read `data/00-github-intake.json` from the task directory. If absent, skip (not a GitHub-triggered task).
     2. Compute gate fingerprint: `sha256(`${badge}|${briefSha}|${masterSha}|${unansweredClarifications}|${activeSuggestions}|${reviews}`)`. If equal to `intake.lastSyncedGateFingerprint`, skip (idempotent no-op).
     3. Inside the external task worktree (`gitCwd`):
        - Ensure `applyTaskGitignorePolicy(taskDir, config)` is applied.
        - Stage & commit `<tasksDir>/<slug>` using `git add -- <relTaskPath>` and `git commit --only -m "smartflows(<slug>): <badge>" -- <relTaskPath>` (honoring repository hooks, never `--no-verify`; skip commit if working tree has no diff).
        - Push branch: `git push -u origin <branch>`.
     4. If `config.github.createDraftPr` is true and `intake.prNumber` is not yet set:
        - Open Draft PR via `ghTransport.apiPost({ endpoint: '/repos/{owner}/{repo}/pulls', payload: { title: \`[SmartFlows] ${intake.issueTitle}\`, head: intake.branch, base: intake.baseBranch, body: renderedPrBody, draft: true } })` (with fallback lookup of existing open PR for `head: owner:branch` to stay idempotent across crashes).
        - Persist `prNumber` and `prUrl` into `data/00-github-intake.json`.
     5. Build Workbench deep link:
        - Base URL: `(config.github.workbenchBaseUrl || \`http://${serverHost}:${serverPort}\`).replace(/\/+$/, '')`.
        - Route: `NEEDS_CLARIFICATION` -> `${base}/#/p/${encodeURIComponent(projectId)}/t/${encodeURIComponent(slug)}/clarify`; all other gates -> `${base}/#/p/${encodeURIComponent(projectId)}/t/${encodeURIComponent(slug)}`.
     6. Post or update a single concise status comment on the Issue (and PR if `prNumber` exists) using an HTML marker `<!-- smartflows:status:${slug} -->`: if `intake.issueCommentId` exists, `PATCH /repos/{owner}/{repo}/issues/comments/{id}`; otherwise `POST /repos/{owner}/{repo}/issues/{number}/comments` and persist the returned comment ID.
     7. Save updated `lastSyncedGateFingerprint` and `lastSyncedAt` to `data/00-github-intake.json`.

### 3.4 Thin `smartflows trigger` CLI Command & RelayRunner Dispatch

- **Server Endpoint (`POST /api/github/trigger`):**
  - Authenticated via existing `X-SmartFlows-Token` middleware (and `Host`/`Origin` guard).
  - Accepts `{ projectId?, repoRoot?, issueNumber, commentId?, action?: 'plan' }`.
  - **Server-Side Verification:** Rather than trusting any CLI-supplied actor or body, the server fetches the issue (and optional comment) directly via `ghTransport.apiGet`, verifies `config.github.enabled === true` and `actor ∈ config.github.allowedActors`, deduplicates against `poller-state.json`, creates the worktree task if new, and enqueues `runPlanBatch` asynchronously.
  - Returns HTTP `202` `{ ok: true, queued: true, slug, deduplicated: boolean }` immediately without waiting for multi-agent execution (preventing `exit 42` CI failures and stranded `_work` artifacts).
- **CLI Subcommand (`smartflows trigger` in `src/cli/bin.ts`):**
  - `smartflows trigger --issue <number> [--comment-id <id>] [--repo <dir>] [--server-url <url>]`
  - Reads `~/.smartflows/server.token` via `readLocalServerToken()`, ensures the target repo is registered, calls `POST /api/github/trigger`, prints the JSON receipt, and exits `0`.
  - If `smartflows serve` is offline, exits `1` with an actionable error (`SmartFlows server is not running at ...; start 'smartflows serve' instead of running directly in CI`). Never falls back to in-process execution inside CI runners.
- **RelayRunner Reference Template:**
  - Add `contrib/relayrunner/smartflows-trigger.yml` and `docs/dev-guide/github-automation.md` showing a minimal workflow triggering on `issues: [labeled]` and `issue_comment: [created]` routed via `relayrunner/relayrunner` (`MacBook -> Linux dev server`, with `ubuntu-latest` cloud fallback explicitly disabled) calling `smartflows trigger --issue "${{ github.event.issue.number }}"`.

### 3.5 Always-On Headless Linux Dev Server (`M4A`) & Auth Health Surfacing

- **Doctor Enhancements (`src/engine/configLoader.ts`):**
  - Extend `DoctorReport` with:
    - `tools.gh: string | null`
    - `github: { enabled: boolean; installed: boolean; authenticated: boolean; account?: string; detail: string }`
    - `environment: { platform: string; headless: boolean }` (detects Linux without `DISPLAY` / `WAYLAND_DISPLAY` / `DBUS_SESSION_BUS_ADDRESS`)
    - `authAlerts: DoctorAuthAlert[]` (`{ id, severity: 'error' | 'warning', source: 'agent' | 'github', title, detail, remediation, expiresAt? }`)
  - Alert rules:
    - Any configured required agent with `authStatus !== 'ok'` or `!subscriptionCompliant` -> `error` alert with provider-specific headless remediation (`claude setup-token`, `codex login` / `$CODEX_HOME/auth.json`, `agy login --no-browser`, `opencode auth list`).
    - Any agent with `loginExpiresAt` within 7 days (or already expired) -> `warning` (or `error` if expired) alert with expiry timestamp and refresh command.
    - When `config.github.enabled === true` and `gh` is missing or `gh auth status` fails -> `error` alert recommending `gh auth login` or `GH_TOKEN` in `~/.smartflows/env` (`0600`).
    - On headless Linux, if an agent relies on desktop keyring or expiring interactive login, include a headless persistence tip (`claude setup-token`, `agy login --no-browser`).
  - Keep `runDoctor` fast and zero-token; support injectable `ghTransport` / `env` for deterministic unit tests.
- **Web UI Inbox & Doctor Tab Surfacing:**
  - Fetch lightweight `fetchDoctor(activeProjectId, signal, { usage: false })` alongside `fetchTasks`/`fetchConfig` in `useProjectData` (non-blocking, so a slow probe never blocks task rendering) and expose `doctorAlerts`.
  - In `web/src/features/home/HomeView.tsx`, render a compact **Auth & Daemon Health** alert banner at the top of the workspace (above/alongside "Needs your attention") whenever `authAlerts.length > 0`, showing severity, concise message, and a "View in Doctor" button navigating to `#/p/<projectId>/settings?tab=doctor`.
  - In `web/src/features/settings/DoctorTab.tsx`, add `gh` to the Host Binaries card, render a dedicated GitHub CLI (`gh`) status card, show headless environment indicator when applicable, and render structured `authAlerts` with copyable remediation commands.
- **Turnkey `systemd` + Tailscale Support:**
  - Add `contrib/systemd/smartflows-serve.service` (user unit with `UMask=0077`, `Restart=on-failure`, `RestartSec=5`, `KillSignal=SIGTERM`, `TimeoutStopSec=30`, `EnvironmentFile=-%h/.smartflows/env`, `WantedBy=default.target`).
  - Add `smartflows systemd-unit [--host <ip>] [--port <port>]` (or `smartflows serve --print-systemd-unit`) CLI helper that prints a ready-to-install user unit resolved to the current `node`/`smartflows` binary and repo path.
  - Preserve and verify `src/server/security.ts` for Tailscale deployments:
    - `buildAllowedHostSet()` accepts Tailscale IPs (`100.x.y.z`) and MagicDNS hostnames (`devbox.tailnet.ts.net`) configured in `server.allowedHosts`.
    - When accessed behind `tailscale serve` HTTPS (`X-Forwarded-Proto: https` or `https:` request URL), set `Secure` on the `sf_session` cookie while keeping `HttpOnly; SameSite=Strict` intact.
  - Add `docs/dev-guide/dev-server-tailscale.md` covering `loginctl enable-linger`, `systemd --user`, Tailscale binding + `server.allowedHosts` + `workbenchBaseUrl`, `0600` `~/.smartflows/server.token` `#token=` bootstrap, and headless CLI sign-in.

---

## 4. Edge Cases & Failure Modes

- **Primary Checkout Dirty / Mid-Rebase:** Because GitHub tasks live exclusively in `~/.smartflows/worktrees/<repoId>/<slug>/`, uncommitted edits, staged hunks, or an active rebase/merge in the developer's primary checkout never block or corrupt GitHub automation, and `git checkout` is never executed in the primary tree.
- **Server Restarts & Duplicate Triggers:** `poller-state.json` persists both endpoint ETags and `processedTriggers` / `issueToSlug` atomically via `writeJsonAtomic`. Restarting `smartflows serve` resumes from saved ETags and never re-ingests already-processed issues or comments.
- **Simultaneous Label + Slash Comment Trigger:** Keying active tasks by `issueToSlug[issueNumber]` guarantees that applying `smartflows:plan` and posting `/smartflows plan` on the same issue creates exactly one task and one worktree.
- **GitHub Rate Limiting / Transient Network Outages:** `304 Not Modified` consumes 0 quota. If `403`/`429` or network errors occur, the poller backs off exponentially (respecting `Retry-After` / `X-RateLimit-Reset`), preserves the last valid `ETag`, logs a warning, and retries without crashing `smartflows serve`.
- **Git Hook Failures on Automated Commit:** Commits run without `--no-verify`. If a repo pre-commit hook fails inside the task worktree, `syncTaskGateToGitHub` catches the error, surfaces it via `task-updated` SSE + server logs, and skips pushing broken state without corrupting task artifacts.
- **Branch Push / Draft PR Partial Failure:** If `git push` succeeds but `gh pr create` fails transiently, the next gate sync checks for an existing PR by `head` branch before creating a new one, and `lastSyncedGateFingerprint` is only updated after PR + comment sync succeed.
- **Orphan Snapshot Pruning vs. Persistent Task Worktrees:** `pruneOrphanedSnapshots()` scans only `~/.smartflows/work/<repoId>/` and never touches `~/.smartflows/worktrees/<repoId>/`. If a user manually deletes a worktree directory, `listTaskSlugs()` skips missing paths gracefully and prunes stale entries from `index.json`.
- **Concurrent `smartflows trigger` + Poller Race:** Both paths acquire the same per-repo intake mutex and consult the same `poller-state.json` (`issueToSlug` + `processedTriggers`), eliminating duplicate task creation when RelayRunner and the poller see the same event.
- **Tailscale / `workbenchBaseUrl` Misconfiguration:** If `github.enabled: true` and `server.host` is `127.0.0.1` without an explicit `workbenchBaseUrl`, comments still link to `http://127.0.0.1:<port>/#/...` (valid for MacBook-local use), while `doctor` emits an informational note on headless Linux reminding the user to set `github.workbenchBaseUrl` to their Tailscale URL.

---

## 5. Security & Policy Guardrails

- **Strict Actor Allowlist (`R7` / Vendor ToS):** `github.enabled: true` requires a non-empty `github.allowedActors` array (enforced in Zod schema and JSON Schema). Both the outbound poller and `POST /api/github/trigger` verify `actor.toLowerCase() ∈ allowedActors` using GitHub API responses (never trusting unverified CLI flags) before creating any task, worktree, or agent run.
- **Untrusted Issue Content Isolation & Prompt-Injection Defense:** Issue titles, bodies, and triggering comments are treated as untrusted text snapshotted into `00-task-brief.md` and `data/00-github-intake.json`. All triggered planning and review agents run strictly in `mode: 'read-only'` inside scrubbed external snapshots (`createScrubbedSnapshot`) with shell/network/web tools disabled, and GitHub comments past intake are never parsed as commands (`github-replies: Workbench only`).
- **Zero-Shell Subprocess Execution:** All `gh` and `git` invocations use `execFile` / `execFileSync` with explicit argument arrays (`--` separators before paths/branches/messages) to prevent command or argument injection from malicious issue titles or branch names.
- **No Inbound Exposure & Preserved HTTP Security:** Outbound `gh` polling requires zero open inbound ports. `smartflows serve` preserves `0600` `~/.smartflows/server.token`, `HttpOnly; SameSite=Strict` session cookies (adding `Secure` over HTTPS), `Host` DNS-rebinding enforcement (`server.allowedHosts`), and `Origin` / `Sec-Fetch-Site` CSRF blocking across localhost and Tailscale interfaces.
- **Secret Hygiene:** Never store raw AI API keys or embed `server.token` in GitHub comments, PR descriptions, `smartflows.json`, or `00-github-intake.json`. GitHub comments contain only `#/p/<projectId>/t/<slug>` Workbench routes (authenticated via the user's existing browser cookie or Sign-In sheet). `poller-state.json` and systemd `EnvironmentFile` use `0600` permissions.

---

## 6. Verification Strategy

All verification is **100% deterministic and zero-token** (using `FakeProvider` + a new `FakeGhTransport` in Vitest):

1. **Schema & Config Tests (`src/engine/engine.test.ts` / `src/github/github.test.ts`):**
   - Default config has `github.enabled === false` and preserves identical MacBook-first behavior.
   - Enabling `github.enabled: true` with empty `allowedActors` fails Zod validation cleanly.
   - `schemas/smartflows.schema.json` accepts valid `github` blocks and rejects unknown keys.
2. **Outbound `ETag` Poller Tests (`src/github/poller.test.ts`):**
   - First poll returns `200` + `ETag: "abc"`, creates task in external worktree, and persists `poller-state.json`.
   - Second poll sends `If-None-Match: "abc"`, receives `304 Not Modified`, performs 0 intake mutations.
   - Unauthorized actor trigger is rejected (no worktree, no task, no agent run).
   - Server restart with persisted `poller-state.json` does not re-trigger already-ingested issues or comments.
   - Simultaneous label + `/smartflows plan` comment on the same issue deduplicates to a single task.
   - `429` / `Retry-After` triggers backoff without losing saved `ETag`.
3. **Dirty-Checkout Isolation & Draft PR Sync Tests (`src/github/sync.test.ts`):**
   - Primary repo has uncommitted dirty changes and is checked out on a feature branch; issue-triggered task runs in `~/.smartflows/worktrees/<repoId>/<slug>/`, commits `<tasksDir>/<slug>` to `smartflows/<slug>`, pushes to a bare local `origin` remote, and leaves the primary repo's `HEAD`, branch, and dirty working tree byte-for-byte untouched.
   - Draft PR is opened at the first human gate (`NEEDS_CLARIFICATION` or `WORKBENCH_READY`), not before, and subsequent gate transitions push updates and patch the existing idempotent status comment (`<!-- smartflows:status:<slug> -->`) with the configured `workbenchBaseUrl` link.
   - `pruneOrphanedSnapshots()` removes dead ephemeral snapshots under `~/.smartflows/work/` while preserving active task worktrees under `~/.smartflows/worktrees/`.
   - Repository `pre-commit` hook is executed (not bypassed with `--no-verify`) and hook failure surfaces cleanly.
4. **`smartflows trigger` & Server API Tests (`src/server/server.test.ts`):**
   - `POST /api/github/trigger` with `X-SmartFlows-Token` verifies actor via `FakeGhTransport`, returns `202` `{ ok: true, queued: true }` immediately, and rejects unauthenticated or non-allowlisted requests.
   - `smartflows trigger --issue 42` exits `0` when server is online and exits `1` cleanly when server is offline.
   - Tailscale `server.allowedHosts` accepts MagicDNS `Host`/`Origin` headers while still blocking unapproved hosts/origins.
5. **Doctor & Web UI Tests (`src/engine/engine.test.ts`, `web/src/model/settingsModel.test.ts`, `web/src/lib/router.test.ts`):**
   - `runDoctor()` reports `gh` auth status, headless Linux detection, expiring `loginExpiresAt` warnings, and structured `authAlerts` when `github.enabled: true` and `gh` is unauthenticated.
   - Router & settings model tests cover `#/p/:id/settings?tab=github`, `raw.github` slot editing, and preview computation.
6. **Full Workspace Gate:**
   - `pnpm typecheck && pnpm test && pnpm build` passes with zero errors.

---

## 7. Explicit Non-Goals

- **No Phase 3 (`M5`) Code-Writing Execution:** Do not implement `smartflows implement`, `codeReviewPasses[]`, or Tart/Docker code-builder sandboxes in this task.
- **No GitHub Comment Gate Commands:** Do not parse GitHub issue/PR replies for clarification answers, `/smartflows approve`, or `/smartflows cancel`; all human gates are resolved solely in the Workbench UI.
- **No Public Internet Exposure or Inbound Webhooks:** Do not add webhook HTTP endpoints, ngrok/Cloudflare tunnels, or unauthenticated public access to `smartflows serve`.
- **No Raw AI API Keys or Multi-User Pooling:** Do not introduce raw vendor API key billing or multi-user shared subscription pools; `allowedActors` remains strictly for personal single-user subscription governance.
- **No Cloud Actions Runner Fallback:** RelayRunner templates must explicitly forbid falling back to `ubuntu-latest` / GitHub-hosted runners.
