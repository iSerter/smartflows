# Review 01 of Plan Suggestion 03: Subscriptions Only, Our Own Engine, a Web UI

- **Reviewer:** Gemini (Antigravity CLI)
- **Date:** 2026-12-21
- **Target:** `tasks/01-smart-dev-workflows/01-plan-suggestion-03.md` (authored by Claude Opus 5.5)
- **Context Checked:**
  - `00-task-brief.md`, `docs/problems/weak-planning/weak-planning-problem.md`, and both review screenshots (`gemini-review-example.png`, `opus-review-example.png`).
  - Prior plans and reviews (`01-plan-suggestion-01.md`, `01-plan-suggestion-01-review-01.md`, `01-plan-suggestion-02.md`, `01-plan-suggestion-02-review-01.md`).
  - Full source inspection of local `@iserter/cli-agents` v0.2.0 (`/Users/iserter/Projects/iSerter/cli-agents/src/**`).
  - Direct CLI verification against the installed binaries on this machine (`claude` 2.1.353, `codex` 0.169.0, `agy` 1.6.1, `opencode` 2.5.1), including auth status and permission/agent configurations.

Claims marked **(verified)** were checked directly against `cli-agents` v0.2.0 source code or local CLI commands on 2026-12-21.

---

## 1. Executive Verdict

**Plan 03 lands on the right architecture.** Given the four constraints—subscriptions only (no AI API keys), local + dev-server + GitHub Actions execution, a first-class UI for config/briefs/runs/gates, and reusing `@iserter/cli-agents`—reversing Plan 02 to drop Pi, use Archon only as a design reference, and build a focused 3-layer TypeScript system on top of `cli-agents` is well-justified and coherent. Deferring parallel worktree execution (M5) and gating engineering effort on an M0 historical backtest also directly addresses the scope risks raised in earlier reviews.

However, checking Plan 03 against the **actual `cli-agents` v0.2.0 codebase**, **live local CLI behavior**, and **end-to-end execution traces** surfaces several critical gaps and risks that should be fixed before locking the master plan:

1. **Two workflow-breaking mechanics in Layer 2 (§4.2):**
   - The `redteam` loop either re-runs a read-only critic 3 times on an *unchanged* plan, or lets the critic edit `05-master-plan.md` itself (breaking cross-family separation on round 2).
   - Blind planners in S3 cannot *"write to [their] own private temp folder"* while running in `mode: read-only`, and multi-artifact stages (`synthesize`, `split`) have no defined file-emission mechanism under read-only/sandboxed execution.
2. **A split-brain execution bug between `smartflows serve` and GitHub Actions (§3, §5 — Phase 2 blocker, plus local CLI/server race in MVP):**
   - Deferring the dev server and GitHub Actions to **Phase 2** (focusing the MVP on local Mac execution) removes most of this from the MVP critical path—leaving only local CLI-vs-`serve` lockfile coordination for Phase 1. For Phase 2, running `smartflows run --until-gate` directly inside `actions/checkout@v4` strands uncommitted files in `_work` and fails CI on `exit 42`; see **Section 5** for cleaner Phase 2 designs (`gh` conditional polling, **RelayRunner**, or thin webhook/Actions dispatch).
3. **Unlisted `cli-agents` v0.2.0 bugs missing from C1–C8 (§4.1):**
   - `AntigravityProvider` silently drops `result.error`, `result.timedOut`, and quota classification; `'provider-not-authenticated'` is defined in types but **never emitted by any provider**; there is no uniform `result.text` across providers in streaming mode; and none of the providers validates `structuredOutput` against `jsonSchema`.
4. **Subscription-only & security leaks (§4.1, §4.3, §4.4, §5):**
   - Stored API keys in OpenCode (`opencode auth list`) and inherited `*_API_KEY` env vars can silently trigger pay-per-token billing; `codex` is currently logged out on this machine (`Not logged in`) while hardcoded into *every* tier; `"read-only"` CLIs still allow outbound network/web tools (`WebFetch`, `webfetch`, OpenCode `plan` shell access) that can exfiltrate private repo data on prompt-injected GitHub issues; and unauthenticated `127.0.0.1:4317` is exposed to browser CSRF / DNS-rebinding RCE.

**Recommendation:** Adopt Plan 03 as the foundation of the Master Plan after incorporating the fixes below.

---

## 2. What Plan 03 Gets Right (Preserve in Master Plan)

1. **Vendor-binary-only subscription compliance (§2.1–2.3):** Never touching OAuth tokens or model APIs directly—and instead spawning unmodified `claude`, `codex`, `agy`, and `opencode` binaries—is the only design that respects Anthropic, Google Antigravity, and OpenAI subscription terms simultaneously.
2. **Reusing `@iserter/cli-agents` as Layer 1 (§1, §4.1):** Starting from an existing, tested (~4,900 LOC, 121 tests) subprocess + event-normalization package removes the largest hidden engineering cost of a custom runner.
3. **One deterministic engine, four thin entrypoints (§3):** Having the CLI, Web UI, GitHub Actions, and `SKILL.md` all call the same deterministic code engine (never an LLM orchestrator), with markdown files in `tasks/<slug>/` as source of truth, keeps runs reproducible and git-auditable.
4. **Strong synthesis accountability (§4.2, §4.4):** Retaining `05-ledger.md` (every must-adopt idea and BLOCKER/MAJOR finding placed or rejected), source-traced `05-decision-summary.md`, `05-decisions.md`, a red-team rubric loop in **every** tier, and `family` configured per `(CLI, model)` pair solves the core weak-planning failure modes.
5. **Disciplined phasing (§7):** Running M0 backtests on historical tasks with known blind spots before building M1–M4, and deferring M5 execution worktrees until planning proves its value, keeps risk bounded.

---

## 3. Verified Factual & Code Discrepancies (`cli-agents` v0.2.0 + Local CLIs)

### F1. `AntigravityProvider` drops `error`, `timedOut`, and quota errors—and no provider emits `provider-not-authenticated` (verified)
- **Plan claim (§1, §4.1, §8):** Layer 1 already provides *"quota and auth error classes"*, enabling C7 (`quota-exceeded` backoff) and *"paused: quota"* inbox states.
- **Actual `cli-agents` v0.2.0 code:**
  1. In `src/main/providers/antigravity.ts` (lines 189–226), `const { code } = await managed.exit` discards `timedOut`, and the returned `CliRunResult` omits `error` and `timedOut` altogether. In `src/main/streamParsers/antigravity-events.ts` (lines 61, 201), every error hardcodes `code: 'unknown'` with zero `QUOTA_TEXT` / 429 classification.
  2. Grepping `provider-not-authenticated` across `cli-agents/src/**` confirms it appears **only** in the `AgentErrorCode` union (`src/common/external-types.ts:10`)—none of the four providers ever classifies or emits it.
- **Fix (add to §4.1 / M1):** Propagate `error`, `timedOut`, and `sessionId` (conversation ID) in `AntigravityProvider`; add `quota-exceeded` and `provider-not-authenticated` classifiers across **all four** providers.

### F2. `cli-agents` v0.2.0 has no uniform final-text return field for markdown stages (verified)
- **Why it matters for M0 & M2:** Stages S3 (plans), S4 (reviews), and S5 (synthesis) produce markdown, not `jsonSchema` objects, so `cli-agents` runs them in default streaming mode (`isJsonMode === false`).
- **Actual `cli-agents` v0.2.0 behavior across providers when `jsonSchema` is omitted:**
  - `claude-code` (`stream-json`): `result.rawOutput` is `""` and `result.structuredOutput` is `undefined`; final text is only emitted via `onEvent({ kind: 'message', final: true })`.
  - `antigravity` (`stream-json`): `result.rawOutput` is `""` and `result.structuredOutput` is `undefined`; `onEvent` emits both incremental `text_delta` messages and a `final: true` message.
  - `codex` (`exec --json`): `onEvent` emits `message` without `final: true`, and `result.structuredOutput` holds the plain string `lastMessage`.
  - `opencode` (`run --format default`): `result.structuredOutput` is `undefined`, and `onEvent` emits line-by-line `message` chunks without `final: true`.
- **Fix (add to §4.1 / M1):** Add a normalized `text?: string` field to `CliRunResult` populated reliably by all four providers in both streaming and JSON modes.

### F3. `claude auth status --json` already exists; no LLM probe is needed for C3 (verified)
- **Plan claim (§4.1 C3):** *"Use `agy login --status`, `codex login status` and `opencode auth list`. For Claude, run a cheap probe or read its JSON `init` event."*
- **Verified locally (`claude` 2.1.353):** `claude auth status --json` completes instantaneously with zero token cost and outputs rich metadata:
  ```json
  {
    "loggedIn": true,
    "authMethod": "claude.ai",
    "apiProvider": "firstParty",
    "loginExpiresAt": "2027-01-11T21:35:04.619Z",
    "subscriptionType": "max",
    "planTier": "max_5x"
  }
  ```
- **Bonus benefit:** Checking `authMethod === "claude.ai"` lets `smartflows doctor` and the Settings UI verify that Claude is actually using a subscription rather than an API key, and warn ahead of `loginExpiresAt`.

### F4. Local machine auth check exposes two immediate traps for Constraint #1 ("Subscriptions only, never AI API keys") (verified)
- **Verified locally on 2026-12-21:**
  1. `codex login status` currently returns **`Not logged in`**, yet `smartflows.json` (§4.4) hardcodes `"codex"` as `redteam` in **every** tier (`quick`, `standard`, `airtight`) and as `synthesizer` in `airtight`, with no fallback policy.
  2. `opencode auth list` currently shows five stored credentials—**all five are API keys** (`OpenCode Go`, `Cerebras`, `Gemini API key`, `Groq`, `Nvidia`) and **no `openai` login exists**, whereas §4.4 configures `"opencode-gpt": { "provider": "opencode", "model": "openai/<model>", "family": "openai" }`.
- **Fix:**
  - `opencode auth list` alone cannot prove subscription-only compliance: `doctor` must check that the configured `<provider>/<model>` prefix in OpenCode maps to an allowed subscription integration (e.g., `opencode-go` / ChatGPT / Copilot) rather than a pay-per-token API key (`Gemini API key`, etc.).
  - C2's environment allowlist must explicitly **exclude `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, and `GOOGLE_API_KEY`** from child processes so an ambient developer shell variable never silently switches a CLI from subscription mode to API-key billing.

### F5. Outdated/missing CLI flags in `cli-agents` providers and C1's `read-only` mapping (verified)
- **Antigravity (`agy` 1.6.1):**
  - `antigravity.ts:125` states *"Antigravity has no reasoning-effort flag, so `req.effort` is ignored."* Local `agy --help` shows `--effort (none|low|medium|high|xhigh|max)` is now supported.
  - `antigravity.ts` does not pass `--no-server` (risking shared daemon attachment/contention across parallel headless runs) or `--disable-slash-commands` (allowing untrusted issue text starting with `/...` to trigger slash/skill expansion in print mode).
- **OpenCode (`opencode` 2.5.1):**
  - `opencode.ts:104` spawns `opencode run` **without `--standalone` and without `--archived`**, attaching to any background OpenCode service and cluttering interactive session lists.
  - In C1 (`mode: 'read-only'`), mapping OpenCode naively to its built-in `--agent plan` is **not read-only or headless-safe**: inspecting `opencode debug agents --standalone` shows the built-in `plan` agent has `action: "*" -> allow` (**shell commands are allowed!**), `edit: "~/.opencode/plan/*" -> allow` (shared path across runs, breaking blind isolation!), and `read: "*.env*" -> ask` (which **hangs headless runs** waiting for interactive confirmation until the 20-minute timeout!). OpenCode read-only mode must supply an explicit non-interactive permission config denying `edit`, `write`, `patch`, `shell`/`bash`, `webfetch`, and `.env*` (`deny`, never `ask`).
- **Codex (`codex` 0.169.0):**
  - Supports `--ephemeral` (*"Run without persisting session files to disk"*), which `cli-agents` should enable for stateless workflow steps so automated runs don't pollute `codex resume`.

### F6. C4 (`result.model` from CLI events) is not emitted by every CLI's JSON stream (verified)
- **Plan claim (§4.1 C4):** *"Read the model from init/result events (Claude `system.init`, Codex thread metadata, `agy` init, OpenCode step events)."*
- **Actual stream parser schemas in `cli-agents`:** `codex-events.ts` (`{"type":"thread.started","thread_id":"…"}`) does **not** carry a resolved `model` field, and `antigravity-events.ts` (`case 'init'`) / `opencode-events.ts` (`step_start` / `step_finish`) do not extract one today.
- **Fix:** Require every agent entry in `smartflows.json` to specify an explicit `model` string (never rely on implicit CLI defaults), extract the answered model ID where the CLI emits it, and record `modelSource: 'reported' | 'configured'` so cross-family enforcement never silently passes an unknown default model.

---

## 4. Architectural, Workflow & Security Gaps (Ordered by Severity)

### `[BLOCKER 1]` S6 `redteam` Loop Either Never Revises the Plan or Violates Cross-Family Separation
- **Where:** §4.2 Stage table (S6) and `workflows/plan-forge.yaml` (`redteam` node).
- **The Problem:**
  ```yaml
  - id: redteam
    agent: "{{pick_family_other_than(synthesize)}}"
    output_schema: schemas/redteam.json
    loop: { until: "output.approved", max: 3, on_exhausted: escalate }
  ```
  When round 1 returns `{ approved: false, blocking_issues: [...] }`, **who updates `05-master-plan.md` and `05-ledger.md` before round 2?**
  - If `redteam` is a read-only critic returning JSON, **nothing modifies the master plan between iterations**, so rounds 2 and 3 re-evaluate the exact same text and burn 3× quota for identical errors.
  - If `redteam` instead edits `05-master-plan.md` itself, then in round 2 the red-team family is reviewing **its own edits** (repeating Review 02 `[BLOCKER 2]`, violating the cross-family rule, and losing the synthesizer's cross-plan context).
- **Fix:** Make S6 a two-step loop (`max: 3`):
  1. `redteam_verify` (**read-only**, fresh session, family $\neq$ synthesizer) $\rightarrow$ outputs `{ approved, blocking_issues[] }`. If `approved === true`, exit loop immediately.
  2. `synthesize_revise` (runs **only when `approved === false`** and round $< max$, using `tier.synthesizer`) $\rightarrow$ applies `blocking_issues` to `05-master-plan.md`, `05-ledger.md`, and `05-decision-summary.md`, then feeds the next fresh `redteam_verify`.

### `[BLOCKER 2]` `mode: read-only` Contradicts Temp-Folder File Output in S3 (and Leaves Multi-File Stages Undefined)
- **Where:** §4.2 S3, S5, S8 and `workflows/plan-forge.yaml`.
- **The Problem:**
  1. S3 states: *"Blind planning: 2–3 families, read-only, each writing to its own private temp folder."* An agent running under `codex --sandbox read-only`, `claude --permission-mode plan`, or `agy --mode plan` **cannot write files anywhere on disk—including `/tmp`**. (Plan 03 appears to conflate C5, where `cli-agents` stages `agy`'s *input* prompt file, with how planners emit their *output* plan.)
  2. Conversely, in `plan-forge.yaml`, `review`, `synthesize`, `redteam`, and `split` omit `mode: read-only`. If those stages run in `write` mode so agents can create `05-master-plan.md`, `05-ledger.md`, `05-decision-summary.md`, `05-decisions.md`, and `08-tasks/NN-*.md` directly in the repo, then **untrusted GitHub issue text (§5) reaches write-enabled agents during planning**—breaking §5's safety claim (*"Planners run read-only"*).
- **Fix:** Keep **every** planning stage (S1–S8) strictly `mode: read-only` over the repository, and let **only the engine** write files into `tasks/<slug>/`:
  - Single-document stages (S3 `plan`, S4 `review`) emit markdown via stdout (`CliRunResult.text`), which the engine buffers in memory / `.smartflows/staging/` and atomically writes into `03-plans/` once all parallel planners complete.
  - Multi-document stages (S5 `synthesize`, S8 `split`) emit structured JSON (`{ master_plan_md, ledger_md, decision_summary_md, decisions_md }` and `{ tasks: [{ slug, content_md, ... }], graph }`), validated by Zod/Ajv and materialized to disk by the engine.

### `[BLOCKER 3 — Phase 2 / Local Concurrency]` Split-Brain Between `smartflows serve` and CLI / GitHub Actions (`exit 42`, Ephemeral `_work`, and `$CODEX_HOME` Corruption)
- **Where:** §3 Architecture diagram, §4.1 C7, §5 Deployment modes & `.github/workflows/smartflows.yml`.
- **Scope note:** With the **MVP scoped to Local Mac** and **Dev Server + GitHub Actions moved to Phase 2**, items (1) and (2) below become Phase 2 blockers, while **item (3) still applies in the Local MVP** whenever a user runs `smartflows run` in a terminal while `smartflows serve` is running locally.
- **The Problem:**
  1. **`exit 42` fails the GitHub Actions job (Phase 2):** In GitHub Actions, a step exiting with non-zero code `42` immediately fails the job and marks CI red.
  2. **Ephemeral runner checkout vs. Web UI state (Phase 2):** `actions/checkout@v4` runs inside the Actions runner's `_work/<repo>/<repo>` directory. When `smartflows run --until-gate` pauses at Gate G1 or G2, `tasks/<slug>/*` and `.smartflows/` exist only as uncommitted files inside `_work`—invisible to `smartflows serve` (unless pointed at `_work`, which the next `actions/checkout@v4` wipes clean!), and when the human clicks **Approve** in the Web UI, the Actions job is already dead so nothing commits or pushes the approved plan/tasks back to GitHub.
  3. **Process-local `RunQueue` bypass & Codex auth race (MVP + Phase 2):** §5 warns *"Never run two Codex jobs on the same `auth.json` at once."* Putting concurrency limits in an in-memory `cli-agents` `RunQueue` wrapper (C7) only coordinates within **one** Node process. If `smartflows run` (terminal or runner) executes alongside `smartflows serve`, the two processes bypass each other's `RunQueue` and collide on `$CODEX_HOME/auth.json`.
- **Fix:**
  - **MVP (Local Mac):** When `smartflows serve` is running locally, have `smartflows` CLI commands delegate to the local server API so **one process** owns `RunQueue`, `$CODEX_HOME`, and live SSE streams; back `RunQueue` with an OS file lock (`~/.smartflows/locks/<provider>.lock`) for standalone CLI runs.
  - **Phase 2 (Dev Server & GitHub):** Never run the multi-gate pipeline inside an Actions `_work` checkout—either skip Actions runners entirely via outbound `gh` polling / webhooks in `smartflows serve`, or use **RelayRunner** / self-hosted Actions purely as a thin trigger into `smartflows serve` (see **Section 5**).

### `[MAJOR 4]` Unauthenticated Localhost Web Server (`127.0.0.1:4317`) Is Vulnerable to Browser CSRF & DNS Rebinding
- **Where:** §4.3 (`smartflows serve` Security) and §4.4 (`"host": "127.0.0.1", "port": 4317`).
- **The Problem:**
  1. §4.3 specifies a bearer token for *remote* access (Tailscale/SSH) while binding to `127.0.0.1` locally. On a developer's Mac, **any malicious website open in the browser** can issue cross-origin `POST` requests to `http://127.0.0.1:4317` (or use DNS rebinding if `Host`/`Origin` headers aren't checked) to edit `smartflows.json` or launch runs—a classic local-daemon drive-by RCE vector.
  2. Browser `EventSource` (used for live SSE in §4.3) **cannot attach custom `Authorization: Bearer` headers**, often tempting implementations to leak tokens in `?token=` URL query strings.
- **Fix:**
  - Require authentication **on `127.0.0.1` as well**: generate/persist a secret token (`~/.smartflows/server.token`, mode `0600`), exchange it once at `/api/session` for an `HttpOnly; SameSite=Strict` cookie (which native `EventSource` sends automatically without URL leaks!), and strictly validate `Host` and `Origin` headers on every HTTP request.

### `[MAJOR 5]` "Read-Only" Planners Still Have Outbound Network / Exfiltration Paths Under Untrusted Issue Intake
- **Where:** §4.1 C1, §5 GitHub Actions (`issues: labeled`).
- **The Problem:** §5 relies on *"Treat issue text as untrusted data in every prompt. Planners run read-only."* Read-only filesystem flags stop repo **modification**, not secret **exfiltration**:
  - If a prompt-injected issue body instructs an agent to read sensitive private files or configs and call `WebFetch` / `WebSearch` (Claude, `agy`, OpenCode `webfetch`) or an outbound MCP tool, data leaves the machine during S1–S4.
  - Furthermore, on a private repo with collaborators or issue-sync bots (Linear/Sentry/Slack), anyone who can label or edit an issue could trigger runs against **your personal single-user subscriptions** (violating §2.3 vendor ToS).
- **Fix:**
  - In `cli-agents` `mode: 'read-only'`, disable web/network tools and non-allowlisted MCP servers by default (`claude --strict-mcp-config --allowedTools Read,Glob,Grep` with no `WebFetch`/`Bash`; `codex --sandbox read-only`; `opencode` deny-list on `webfetch`, `websearch`, `shell`, and `*.env*`; `agy --mode plan --no-server --disable-slash-commands --sandbox`).
  - Gate GitHub triggers on `github.actor == '<owner>'` (allowlisted GitHub username) and snapshot the issue payload at trigger time.

### `[MAJOR 6]` Schema Mismatch Between `smartflows.json` (§4.4) and `plan-forge.yaml` (§4.2) + No Provider Fallback Policy
- **Where:** §4.2 `plan-forge.yaml`, §4.3 Settings form, §4.4 `smartflows.json`.
- **The Problem:**
  1. `plan-forge.yaml` references `{{tier.recon}}` and `{{tier.decomposer}}`, neither of which exists in `smartflows.json` §4.4 (`tiers` only defines `clarifier`, `planners`, `reviewers`, `synthesizer`, `redteam`). Because the UI form is generated from `schemas/smartflows.schema.json` (§4.3), this mismatch breaks config validation.
  2. §4.2 S5 says *"preferably not a planner in `airtight`"*, yet §4.4 sets `"synthesizer": "codex"` while `"codex"` is already in `airtight.planners` (inevitable when all 3 model families are planners—clarify that a **fresh session** + **adoption ledger** + **cross-family red-team** is the invariant, not a 4th family).
  3. If one vendor subscription hits a 5-hour/weekly quota window or auth expires (like `codex` on this machine today), runs stall completely with no fallback rule.
- **Fix:** Align `smartflows.schema.json` and workflow role names (`recon`, `clarifier`, `planners`, `reviewers`, `synthesizer`, `redteam`, `decomposer`), and allow ordered fallback arrays or a UI *"Resume with alternate cross-family agent"* action when a provider hits `quota-exceeded` or `provider-not-authenticated`.

### `[MAJOR 7]` Three Workflow Regressions from Review 02 (`S1/S2` Order, `O(N²)` Pairwise Reviews, and Schema Validation)
- **Where:** §4.2 S1–S4 and `workflows/plan-forge.yaml`.
- **The Problems & Fixes:**
  1. **`S1 Clarify` runs before `S2 Neutral Inventory`:** Running `clarify` *before* `scripts/inventory.ts` and `02-context.md` forces `clarify` to crawl the repo from scratch (duplicating S2's token spend) and leaves `clarify` blind to `02-assets/` media frames extracted in S2. **Fix:** Run deterministic `scripts/inventory.ts` + fast neutral `02-context.md` **first (S1)**, then conditional `clarify` + `G1` **(S2)**.
  2. **Pairwise `review-of-<x>-by-<y>.md` explodes to 6 runs in `airtight` and blocks 3-way fork comparison:** `cross(3 planners, 3 reviewers)` launches $3 \times 2 = 6$ review sessions (burning double the subscription quota) while scoping each session to a single target plan `<x>`, making it impossible for any reviewer to compare Plans A, B, and C side-by-side in the *"table of design forks"* S4 asks for. **Fix:** Run **1 holistic cross-review per reviewer** (`04-reviews/review-by-<agent>.md`, $O(N)$ = 2 runs in `standard`, 3 in `airtight`), where each reviewer inspects all blind plans together while focusing critique/adoption on peer families' plans.
  3. **Unvalidated `structuredOutput` on control-flow steps:** None of the `cli-agents` providers validates `structuredOutput` against `jsonSchema`—if JSON parsing fails, all four silently return the raw string in `structuredOutput` with `error: undefined` (**verified** in `claude-code.ts:324`, `codex.ts:191`, `antigravity.ts:207`, `opencode.ts:171`). **Fix:** Validate every schema-bearing step (`clarify`, `redteam`, `split`) with Zod/Ajv in the engine and run 1 schema-repair retry before failing.

### `[MODERATE 8]` M0 Roadmap Ordering Runs Unsafe `cli-agents` v0.2.0 Before C1/C2 Fixes
- **Where:** §7 Roadmap (M0 vs. M1).
- **The Problem:** M0 proposes running a ~150-line script on `cli-agents` v0.2.0 across S3→S6 *before* M1 implements C1 (`mode: 'read-only'`) and C2 (env allowlist). Today, `cli-agents` v0.2.0 passes `--dangerously-skip-permissions` to `agy` and streaming `claude`, and inherits parent `CLAUDE_CODE_*` env vars. Running M0 on a real codebase (like the breakout-video repo) risks "planners" modifying repo files, failing nested CLI startup, and skipping S2's `ffmpeg` frame extraction (which was the exact catalyst for Opus's breakthrough in the screenshot).
- **Fix:** Implement the minimal safety core of `cli-agents` v0.3 (**C1 read-only mode, C2 env allowlist, F1 `agy` error propagation, F2 `result.text`**) + `codex login` *before* running M0, and include S2 media-frame extraction in the M0 replay.

### `[MODERATE 9]` Multi-Repo Model & Dirty Working-Tree Isolation Are Underspecified
- **Where:** §3, §4.2 S3 (`git status` check), §4.3, §5.
- **The Problem:**
  1. On a local Mac, developers routinely have uncommitted files (including the newly created `tasks/<slug>/00-task-brief.md`!). A naive post-S3 `git status --porcelain == ""` check will false-fail on every dirty checkout.
  2. On a G2 *"reject with feedback back to S3"* re-plan (§4.2 S7), Round 1's `03-plans/` and `04-reviews/` are already inside `tasks/<slug>/`—leaking prior peer plans into Round 2's "blind" planning unless archived/hidden!
  3. §5 runs `smartflows serve` as a single always-on user `systemd` service, whereas §4.4 models `smartflows.json` as a single-repo config file. It is unclear whether one server manages multiple registered project repos or one daemon runs per repo.
- **Fix:**
  - Support a lightweight project registry in `~/.smartflows/projects.json` (each project pointing to a repo path with its own `smartflows.json` and `tasks/`), while defaulting `smartflows serve` inside a repo to that repo.
  - Run read-only stages against a clean detached `git worktree` snapshot (or compare pre/post `git status --porcelain` snapshots while archiving prior rounds to `.smartflows/archive/round-N/` before a G2$\rightarrow$S3 re-plan).

### `[MODERATE 10]` Custom YAML Expression Interpreter in M2 Is Unnecessary Scope Creep
- **Where:** §4.2 `workflows/plan-forge.yaml`, §4.3 Workflows screen.
- **The Problem:** `plan-forge.yaml` embeds a custom expression/DSL language (`{{cross(tier.reviewers, plan)}}`, `{{pick_family_other_than(synthesize)}}`, `skip_if: "clarify.output.questions.length == 0"`, `until: "output.approved"`, `run` + `then`). Building, typing, and debugging a custom YAML DAG & expression evaluator for **one** fixed workflow—when §4.3 explicitly defers any YAML editor—adds brittle interpreter complexity to M2.
- **Fix:** Define `plan-forge` in M2 as a **typed TypeScript workflow graph** (`defineWorkflow(...)` with real TS predicates and Zod schemas) that exports static node/edge metadata as JSON for the UI's read-only workflow view. Add YAML compilation later only if user-authored custom workflows become a real need.

### `[MODERATE 11]` Missing Manual-Edit Reconciliation at Gate G2 & Crash Recovery on Server Restart
- **Where:** §4.2 (checksums & S7), §4.3 (Gate view), §5 (`systemd` service).
- **The Problems & Fixes:**
  1. **Human direct edits to `05-master-plan.md`:** If a human tweaks 5 lines of `05-master-plan.md` in their editor or the UI before clicking Approve, strict checksum verification will flag an unexpected hash mismatch, while blindly accepting edits skips ledger/rubric checks. **Fix:** Detect file hash deltas at G2 and offer *"Approve with my edits directly to S8"* (recording `approved_with_human_edits` and updating the baseline hash) vs *"Run 1 red-team check on my edits first"*.
  2. **Daemon restart mid-stage:** If `smartflows serve` restarts while 3 planners are running, in-flight `.smartflows/state.json` entries stay stuck in `"running"` and orphaned child tool trees may survive. **Fix:** Persist spawned PGIDs + start times in `.smartflows/state.json`; on boot, reap/reconcile dead PGIDs and mark interrupted steps `"interrupted"` so `resume` re-runs *only* unfinished agents.

### `[MINOR 12]` Committing `02-assets/` Binary Frames & All Drafts Bloats Target Git Repos
- **Where:** §3, §4.2 S2 (`02-assets/`).
- **The Problem:** Committing `ffmpeg`-extracted PNG frames in `tasks/<slug>/02-assets/` checks binary media blobs into target application repos, and committing 10+ intermediate plan/review/redteam drafts adds thousands of lines of non-code noise to feature PRs.
- **Fix:** Store extracted media frames in gitignored `tasks/<slug>/.smartflows/assets/` (reproducible deterministically from `scripts/inventory.ts`), and add a `git.commitIntermediateDrafts` boolean in `smartflows.json` (keeping `00-task-brief.md`, `05-master-plan.md`, `05-ledger.md`, `05-decisions.md`, and `08-tasks/` always committed).

---

## 5. Phasing Strategy & Phase 2 GitHub Integration Options (RelayRunner vs. Alternatives)

Scoping **Phase 1 (MVP)** strictly to **Local Mac (`cli-agents` v0.3 + `smartflows` CLI + local `smartflows serve` UI)** and moving **Dev Server + GitHub automation to Phase 2** is the right call: it lets M0–M3 prove planning quality and gate UX without touching Linux headless keyrings, Tailscale, or GitHub runner plumbing.

When Phase 2 arrives, it helps to separate **two distinct jobs** that Plan 03 §5 bundles into a self-hosted GitHub Actions runner:
1. **Event intake** (reacting to an issue labeled `smartflows:plan` or a `/plan` comment on private repos and posting gate links/PRs back).
2. **Compute routing & sandboxing** (deciding whether a job runs on your Mac when awake vs. an always-on dev server, and isolating untrusted M5 build/test runs).

### Evaluating [RelayRunner (`relayrunner/relayrunner`)](https://github.com/relayrunner/relayrunner) and Alternatives for Phase 2

| Option | How It Works | Strengths for `smartflows` | Trade-offs & Guardrails |
|---|---|---|---|
| **A. Outbound `gh` / REST `ETag` Poller inside `smartflows serve` *(Recommended simplest Phase 2 default)*** | `smartflows serve` polls watched private repos every ~30–60s via existing `gh` auth using HTTP `If-None-Match` (`ETag`). (`304 Not Modified` responses consume **zero** GitHub API rate-limit quota.) | **Zero Actions runner needed.** No `.github/workflows/*.yml` required in target repos, no inbound ports/tunnels, works identically on a laptop (runs when Mac wakes) or dev server, cannot be triggered by public fork PRs, and keeps 100% of state/SSE/`RunQueue` inside `smartflows serve`. | ~30s trigger latency instead of sub-second push; doesn't run general repo CI workflows by itself (posts issue comments / Draft PRs via `gh`). |
| **B. [RelayRunner](https://github.com/relayrunner/relayrunner) (`npx relayrunner connect` + `relay.yml`)** | Open-source GitHub Actions CI router + CLI/macOS app that dynamically routes `runs-on: ${{ needs.relay.outputs.runner }}` across a priority list (e.g., **your local Mac first $\rightarrow$ dev server second**) without editing repo workflow YAMLs, with optional Linux VM / sandbox isolation. | **1) Ideal Mac $\rightarrow$ Dev-Server transition:** use your Mac as an on-demand runner early, then add a dev server in RelayRunner's dashboard later with zero YAML changes.<br>**2) Great for M5 Execution CI:** its isolated Linux VMs (on Apple Silicon) / Linux sandboxes cleanly isolate untrusted M5 test & build verification. | **Three required guardrails:**<br>1. **Disable cloud/`ubuntu-latest` fallback** for `smartflows` jobs (`agy`/`codex` subscriptions cannot run on ephemeral cloud runners).<br>2. **Host logins vs. VM isolation:** an isolated Linux VM won't have your host macOS Keychain logins (`claude`, `agy`, `codex`, `opencode`), so for planning stages have the RelayRunner job call `smartflows serve`'s host API (`smartflows trigger`) rather than spawning CLIs inside a fresh VM.<br>3. Relies on RelayRunner's routing service (`relayrunner/actions`) for job dispatch. |
| **C. GitHub App Webhook $\rightarrow$ Tailscale Funnel / Cloudflare Tunnel $\rightarrow$ `smartflows serve`** | A private GitHub App installed on your account sends signed `issues.labeled` / `issue_comment` webhooks directly to `smartflows serve` on the dev server. | Instant push triggers with **zero Actions runner containers**, no `exit 42` CI failures, and single-install coverage across all your repos (no per-repo `.github/workflows/smartflows.yml`). | Requires an inbound tunnel endpoint (`Tailscale Funnel`, `cloudflared`, or `smee.io` in dev) and webhook HMAC verification. |
| **D. Local VM Sandboxes ([Tart](https://github.com/cirruslabs/tart) on macOS / Docker or Bubblewrap on Linux)** | `smartflows` engine spawns disposable local VMs/containers directly for **M5 builder tasks** while keeping orchestration and subscription planning on the host. | Solves M5 builder sandboxing (`G8`) locally in MVP/Phase 2 without coupling orchestration to GitHub Actions at all. | Only needed once M5 (code execution stages) begins. |

**Suggested Phase 2 Combination:**
- For **triggering `smartflows` planning runs from GitHub issues**: start with **Option A (built-in `gh` `ETag` poller inside `smartflows serve`)**—it takes ~50 lines of TypeScript, works on your local Mac *before* you even set up a dev server, requires zero per-repo workflow files, and avoids every `_work` / `exit 42` pitfall.
- Add **Option B (RelayRunner)** when you want **native GitHub Actions integration across multiple machines** (routing jobs to your Mac when online and falling back to your dev server—with cloud fallback disabled—dispatching via `smartflows trigger` to the host's `smartflows serve`, or running M5 sandboxed test/verification jobs in RelayRunner's isolated Linux VMs).

---

## 6. Additional Risks Beyond Plan 03 §8

| # | Risk | Phase | Likelihood | Impact | Mitigation |
|---|---|---|---|---|---|
| **R1** | Headless OAuth refresh decay on Linux `systemd` (`agy`, `codex`, `opencode`) when no desktop keyring / TTY is present | Phase 2 | High | High | Verify headless Linux credential storage (`XDG_CONFIG_HOME`, unlocked keyring vs file store) before dev-server rollout; surface `loginExpiresAt` / auth health checks in `doctor` and Inbox alerts. |
| **R2** | Silent API-key spend via ambient `*_API_KEY` env vars or OpenCode stored API keys (`opencode auth list`) | Phase 1 (MVP) | High | High | Strip `*_API_KEY` in C2's env allowlist; validate OpenCode provider auth type in `doctor` so only subscription-backed providers are permitted. |
| **R3** | Concurrent `smartflows serve` + CLI runs corrupt `$CODEX_HOME/auth.json` or double-spend quotas | Phase 1 (MVP) | Medium | High | Delegate CLI runs through `smartflows serve` when active, backed by cross-process OS lockfiles (`~/.smartflows/locks/<provider>.lock`). |
| **R4** | Localhost CSRF / DNS rebinding against `127.0.0.1:4317` spawns unauthorized runs or mutates `smartflows.json` | Phase 1 (MVP) | Medium | High | Enforce token $\rightarrow$ `HttpOnly; SameSite=Strict` cookie auth even on `127.0.0.1`, plus strict `Host` and `Origin` header validation. |
| **R5** | Exfiltration of private repo secrets via web-fetch/MCP tools during "read-only" planning on untrusted briefs/issues | Phase 1–2 | Medium | High | Disable `WebFetch`/`webfetch`/shell/untrusted MCP tools in C1 `read-only` mode; restrict Phase 2 GitHub triggers to `allowedActors`. |
| **R6** | Custom YAML expression/DAG DSL delays M2 and introduces runtime type bugs on malformed model JSON | Phase 1 (MVP) | Medium | Medium | Implement `plan-forge` as a typed TypeScript workflow in M2 with Zod validation + 1 repair retry on all structured outputs. |

---

## 7. Recommended Changes in Priority Order (Aligned to Local MVP $\rightarrow$ Phase 2)

### Phase 1A — Before Running M0 (Local Historical Backtest)
- [ ] Sign in to Codex locally (`codex login`) or configure an available cross-family fallback, and ensure OpenCode uses subscription auth rather than stored pay-per-token API keys (**F4**).
- [ ] Ship the minimal safety/correctness slice of `cli-agents` v0.3 first: safe `mode: 'read-only'` (**C1 / F5**), env allowlist stripping `*_API_KEY` and `CLAUDE_CODE_*` while preserving OS keychain/XDG paths (**C2 / F4**), `AntigravityProvider` `error`/`timedOut` propagation (**F1**), and uniform `CliRunResult.text` (**F2**).
- [ ] Include S2 deterministic `ffmpeg`/`ffprobe` frame extraction in the M0 replay so read-only planners can inspect video frames on the breakout-video benchmark (**M8**).

### Phase 1B — Local MVP (`cli-agents` v0.3, Engine/CLI, and Local `smartflows serve` UI)
- [ ] **M1 (`cli-agents` v0.3):**
  - Use `claude auth status --json` (not an LLM probe) alongside `agy login --status`, `codex login status`, and `opencode auth list` provider verification (**F3, F4**).
  - Implement `quota-exceeded` and `provider-not-authenticated` classification across all four providers, including `agy` (**F1**).
  - Pass `--no-server --disable-slash-commands` (and `--effort`) to `agy`, `--standalone --archived` plus an explicit non-interactive read-only permission config (no shell, no `.env: ask`, no shared `~/.opencode/plan/*`) to `opencode run`, `--strict-mcp-config` + read-only tool allowlist (no `WebFetch`) to `claude`, and `--ephemeral` to stateless `codex exec` runs (**F5, M5**).
  - Back `RunQueue` (C7) with cross-process lockfiles (`~/.smartflows/locks/<provider>.lock`) so terminal CLI runs and `smartflows serve` cannot race `$CODEX_HOME/auth.json` (**B3**).
- [ ] **M2 (`smartflows` Engine & CLI):**
  - Split S6 `redteam` into a two-step `[redteam_verify (read-only, cross-family) -> synthesize_revise (synthesizer)]` loop (**B1**).
  - Keep all planning stages S1–S8 `mode: read-only`; have the engine materialize markdown and Zod-validated multi-file JSON envelopes to `tasks/<slug>/`, moving `02-assets/` into `.smartflows/assets/` (**B2, M7, m12**).
  - Swap S1 and S2 (`inventory` before conditional `clarify`), and switch S4 from $O(N^2)$ pairwise `review-of-<x>-by-<y>.md` to $O(N)$ holistic `review-by-<agent>.md` (**M7**).
  - Align `smartflows.schema.json` roles (`recon`, `clarifier`, `planners`, `reviewers`, `synthesizer`, `redteam`, `decomposer`), add quota/auth fallback policies, and express `plan-forge` as a typed TypeScript workflow first rather than building a custom YAML expression parser (**M6, M10**).
  - Use detached read-only worktrees (or pre/post `git status` diffs) and archive prior rounds on G2$\rightarrow$S3 rejections so blind isolation holds on dirty local repos and re-plans (**M9**).
- [ ] **M3 (Local `smartflows serve` + Web UI):**
  - Require token $\rightarrow$ `HttpOnly; SameSite=Strict` cookie auth + `Host`/`Origin` checks even on `127.0.0.1:4317` (**M4**).
  - Delegate CLI commands to `smartflows serve` when active, support a local `~/.smartflows/projects.json` multi-repo switcher, and reconcile orphaned PGIDs + human G2 direct edits cleanly (**B3, M9, M11**).

### Phase 2 — Always-On Dev Server & GitHub Automation (M4)
- [ ] Validate headless Linux credential persistence (`claude setup-token`, `codex login --device-auth`, `agy login --no-browser`, `opencode auth`) under a clean user `systemd` environment without an active desktop keyring (**R1**).
- [ ] Start GitHub issue intake with a lightweight outbound **`gh` REST `ETag` poller** built into `smartflows serve` (zero workflow files, zero open ports, `allowedActors` check), and/or adopt **RelayRunner** (`Mac -> dev server` priority, cloud fallback **disabled**, thin `smartflows trigger` dispatch to host `smartflows serve`) when native GitHub Actions visibility or isolated VM CI runs are desired (**§5, B3, M5**).
