# Plan Suggestion S02: SmartFlows Web UI Revamp — Unified Workspace Shell, Apple-HIG Polish & Dual-Theme System

## 1. Problem & Constraints

### Current UX & Technical Limitations
Inspecting the existing SPA in `web/` (`web/src/App.tsx`, `web/src/screens/*.tsx`, `web/src/components/MarkdownAndDiff.tsx`, `web/src/styles.css`) reveals five structural bottlenecks that create System-2 cognitive load and visual friction:

1. **Fragmented Navigation & Zero Deep-Linking:** `App.tsx` switches between 5 disconnected top-level screens (`inbox`, `runs`, `workbench`, `clarify`, `settings`) via local React state (`useState<ScreenId>`). Users cannot bookmark or share a task/document view, browser Back/Forward does not work, and watching live agent runs forces leaving the Planning Workbench entirely.
2. **Developer-Chrome Overload:** Primary surfaces expose raw enum strings (`HUMAN_EDITED_DIFF_READY`, `MASTER_NEEDS_REVISION`), truncated SHA-256 hashes, raw `Left: ...` / `Right: ...` `<select>` dropdowns, and stacked inline form drawers in `WorkbenchScreen.tsx` (1,075 lines in one component). Answering "where are we?", "what needs attention?", and "what is the single natural next step?" requires conscious decoding.
3. **Dark-Only Hard-Coded Palette:** `web/index.html` hard-codes `class="dark"` and `bg-slate-950`, `web/src/styles.css` hard-codes dark hex colors in `.markdown-body`, and every screen hard-codes dark Tailwind classes (`bg-slate-900/60`, `border-slate-800`, `text-slate-100`). There is no Light Mode, no System `prefers-color-scheme` sync, and no semantic design token layer.
4. **Underutilized Backend Capabilities & Subtle Client/Server Gaps:**
   - `src/server/app.ts` already implements `POST /api/tasks/:slug/notes` and `DELETE /api/projects/:id`, yet `web/src/api.ts` does not expose them.
   - `SettingsDoctorScreen.tsx` omits visual editing for `fallbacks`, agent `effort`, `planning.clarify`, `planning.crossReview`, `planning.synthesis`, `concurrency`, and `safety` thresholds.
   - `App.tsx` tears down and reconnects `EventSource('/api/events')` every time `activeProjectId` changes, and `src/server/app.ts` line 589 broadcasts async action failures to `defaultProject.id` instead of the resolved `projectId`.
   - `lucide-react` is already installed in `package.json` but unused across `web/src/`.
5. **Basic Reading, Diff & Live Stream Ergonomics:** `MarkdownViewer` renders unstyled plain monospace `<pre>` blocks without syntax highlighting or reading-measure control; `LineDiffViewer` supports only unified line diffs (no split diff, no word-level highlights, no line numbers); `LiveRunScreen` truncates tool-call JSON to 110 characters and lacks smart scroll-lock when users scroll up.

### Hard Constraints & Locked Clarifications
- **Unified Workspace Shell + Hash Routing:** Consolidate into a persistent sidebar + task-centric main canvas, Clarify Gate inline/sheet, and dockable Live Runs panel, with hash-based deep links that coexist safely with the `#token=...` bootstrap flow (`tasks/02-web-ui-revamp/00-clarifications.md`).
- **Curated Frontend Dependencies:** A small, curated set of well-maintained frontend dependencies (Radix UI headless primitives, `motion`, `shiki`) is approved where they materially improve accessibility and polish. Following existing `package.json` convention, all web-only libraries belong in `devDependencies` (bundled into `dist/web/` by Vite, keeping CLI runtime `dependencies` lean).
- **Viewport Target:** Desktop/laptop first (`>=1024px` fully polished) with graceful degradation below `1024px`.
- **Default Theme:** `system` (follow OS `prefers-color-scheme`) on first visit, with zero-flash pre-paint resolution and `Light` | `Dark` | `System` switching persisted in `localStorage`.
- **Functional & Security Invariants:** Preserve all 5 SmartFlows capabilities, `HttpOnly; SameSite=Strict` cookie auth, `#token=...` hash exchange, `Host`/`Origin` DNS-rebinding & CSRF guards, CAS conflict protection, and green `pnpm typecheck && pnpm test && pnpm build`.
- **TypeScript Boundary:** `web/tsconfig.json` compiles `web/src/**/*` against DOM libs without `@types/node`; browser code must never import Node-only modules (`node:fs`, `src/engine/*`).

---

## 2. Existing Repo Primitives to Reuse

### Backend & Server Primitives (`src/server/`, `src/engine/`, `src/schemas/`)
- **`createSmartFlowsApp` (`src/server/app.ts`):** Reuse all existing REST & SSE endpoints without breaking CLI delegation (`src/cli/serverClient.ts`):
  - Auth: `POST /api/session`, `GET /api/session/status`, `GET /api/health`
  - Multi-repo: `GET /api/projects`, `POST /api/projects`, `DELETE /api/projects/:id`
  - Config & Doctor: `GET /api/presets`, `GET /api/doctor`, `GET /api/config`, `PUT /api/config`
  - Tasks & Workbench: `GET /api/tasks`, `POST /api/tasks`, `GET /api/tasks/:slug`, `PUT /api/tasks/:slug/brief`, `PUT /api/tasks/:slug/master-plan`, `POST /api/tasks/:slug/notes`, `POST /api/tasks/:slug/clarify`, `POST /api/tasks/:slug/preview`, `POST /api/tasks/:slug/actions/:action`
  - Live Runs & SSE: `GET /api/runs`, `POST /api/runs/:agentRunId/cancel`, `GET /api/events`
- **Security Middleware (`src/server/security.ts`):** Keep `ensureServerBootstrapToken`, `createHostAndOriginGuard`, `createApiAuthMiddleware`, `issueSessionCookie`, and `SESSION_COOKIE_NAME` completely untouched.
- **State & Heading Contracts (`src/engine/state.ts`, `src/engine/headings.ts`, `src/engine/configLoader.ts`):**
  - Mirror `REQUIRED_PLAN_HEADINGS` and `normalizeHeadingTitle` rules in `web/src/lib/headings.ts` so client-side heading jumps (levels `h1`–`h4`) and pre-save editor validation match `validateRequiredPlanHeadings` and `findMatchingMasterHeading` exactly.
  - Reuse `EvaluatedTaskState` (`badge`, `masterPlanState`, `passStatuses`, `activeRequiredFindings`, `canApproveDirectly`, `requiresStaleBriefAckForApprove`, `canSplit`, `staleArtifactIds`, `conflict`, `inFlightRuns`) and `BatchCostPreview` (`POST /api/tasks/:slug/preview`) directly rather than duplicating state-machine logic in the UI.
- **Build & Test Toolchain (`package.json`, `web/vite.config.ts`, `web/tsconfig.json`, `vitest.config.ts`):**
  - Reuse Vite 6 + `@vitejs/plugin-react` + `@tailwindcss/vite` (Tailwind CSS v4) building to `dist/web`.
  - Reuse already-installed `lucide-react`, `react-markdown`, `remark-gfm`, and `diff` (`diffLines`, `diffWordsWithSpace`).

### Existing Web Primitives to Evolve (`web/src/`)
- **`web/src/api.ts`:** Keep `apiFetch` (`credentials: 'same-origin'`), `bootstrapSessionFromUrlHash`, and all existing API wrappers; upgrade `any` payloads to strict TypeScript DTOs (`web/src/types.ts`), add `addTaskNote` and `removeProject`, add `AbortSignal` support for race-free task switching, and add a global `401` session-expired handler.
- **`web/src/components/MarkdownAndDiff.tsx`:** Split and upgrade `slugifyHeadingId`, `MarkdownViewer`, `LineDiffViewer`, and `StatusBadge` into focused, theme-aware components.

---

## 3. Proposed Architecture & Data Flow

### 3.1 Curated Dependency Additions (`package.json` `devDependencies`)
Add only high-leverage, React 19-compatible packages:
- **Headless A11y Primitives:** `@radix-ui/react-dialog` (slide-over sheets, focused modals, Clarify sheet), `@radix-ui/react-dropdown-menu` (repo switcher, overflow actions, document pickers), `@radix-ui/react-popover` (metadata/provenance inspector), `@radix-ui/react-tooltip` (crisp HIG tooltips), `@radix-ui/react-switch` (accessible boolean toggles).
- **Fluid Motion:** `motion` (`motion/react` using `LazyMotion` + `domAnimation` + `<MotionConfig reducedMotion="user">`) for 150–240ms spring/cubic-bezier transitions (sliding segmented-control pill via `layoutId`, sheet slide-ins, dock expand/collapse).
- **Dual-Theme Syntax Highlighting:** `shiki` (specifically `shiki/core` + `shiki/engine/javascript` pure-JS regex engine + lazy-loaded common grammars: `typescript`, `tsx`, `javascript`, `json`, `bash`, `markdown`, `diff`, `css`, `html`, `yaml`, `python`, `go`, `rust`, `sql` and themes `github-light` / `github-dark-dimmed`). Using the pure-JS engine eliminates `.wasm` asset loading and CSP issues, and rendering via `codeToTokens` produces pure React elements with zero `dangerouslySetInnerHTML`.

### 3.2 Dual-Theme Design Token System (Tailwind CSS v4)
1. **Zero-Flash Bootstrap (`web/index.html`):**
   - Remove hard-coded `class="dark"` and `bg-slate-950`.
   - Add a tiny synchronous inline `<script>` in `<head>` (before CSS/app execution) that reads `localStorage.getItem('smartflows.theme')` (`'system' | 'light' | 'dark'`, default `'system'`), resolves `window.matchMedia('(prefers-color-scheme: dark)').matches` when `'system'`, and sets `document.documentElement.classList.toggle('dark', isDark)`, `document.documentElement.dataset.theme = resolved`, and `document.documentElement.style.colorScheme = resolved`.
2. **Semantic CSS Tokens (`web/src/styles.css`):**
   - Declare `@custom-variant dark (&:where(.dark, .dark *));` so Tailwind v4 `dark:` utilities follow manual/system theme resolution.
   - Define `:root` (Light Mode) and `.dark` (Dark Mode) CSS variables mapped into Tailwind via `@theme inline`:
     - **Surfaces:** `--bg-canvas` (`#F5F5F7` light / `#0B0C10` dark), `--bg-surface` (`#FFFFFF` / `#14161D`), `--bg-surface-subtle` (`#EFEFF4` / `#1C1F2A`), `--bg-glass` (`rgba(255,255,255,0.78)` / `rgba(20,22,29,0.78)` with `backdrop-filter: blur(16px)`).
     - **Hairline Borders:** `--border-subtle` (`rgba(15,23,42,0.08)` / `rgba(255,255,255,0.08)`), `--border-strong` (`rgba(15,23,42,0.16)` / `rgba(255,255,255,0.16)`).
     - **Typography (WCAG AA >= 4.5:1):** `--text-primary` (`#1D1D1F` / `#F5F5F7`), `--text-secondary` (`#515158` / `#B4B8C5`), `--text-muted` (`#6E6E73` / `#8B90A0`).
     - **Accents & Status:** `--accent` (`#0071E3` / `#4F8BFF`), `--accent-hover`, semantic soft tints + high-contrast foregrounds for `success`, `warning`, `danger`, `info`, `purple` (human-edited), plus dedicated `--diff-add-bg/fg/word`, `--diff-del-bg/fg/word`, and `--code-bg`.
   - Apply native Apple system font stacks, `tabular-nums` utility for timers/counters/line numbers, subtle layered shadows (`--shadow-sm`, `--shadow-sheet`), and refined `.markdown-body` typography (`max-w-[70ch]`, `leading-[1.68]`, generous vertical rhythm, clean tables, and blockquotes).
3. **Theme Provider & Switcher (`web/src/state/theme.tsx`):**
   - Subscribes to `matchMedia('(prefers-color-scheme: dark)')` live changes when preference is `'system'`.
   - Exposes a crisp, accessible 3-way segmented control (`Sun` Light | `Moon` Dark | `Monitor` System) in the top header bar with keyboard arrow/tab support and sliding pill indicator.

### 3.3 Hash-Based Deep-Link Router & Workspace Shell
1. **Hash Router (`web/src/lib/router.ts`):**
   - Pure parser/serializer mapping `window.location.hash` <-> typed `AppRoute`:
     - `#/inbox` or `#/p/:projectId/inbox` — Repository overview & attention inbox
     - `#/p/:projectId/t/:slug` — Task Planning Workbench, supporting optional query params (`?mode=read|compare|diff|edit&doc=master&compare=summary&diffStyle=split|unified&heading=<slug>&inspector=ledger|notes|meta`)
     - `#/p/:projectId/t/:slug/clarify` — Task Workbench with Clarify Gate sheet opened immediately
     - `#/p/:projectId/settings` — Project Settings & CLI Doctor (`?tab=visual|json`)
     - `#/p/:projectId/runs` — Expanded Live Runs view (also accessible as a dockable bottom panel from any route without changing the active task)
   - **Strict Bootstrap Precedence:** On mount, `bootstrapSessionFromUrlHash()` executes *before* the router attaches `hashchange` or normalizes the URL. If `#token=<hex>` is present, it is immediately scrubbed via `window.history.replaceState`, exchanged for the `sf_session` cookie, and then the router initializes cleanly to `#/p/:defaultProjectId/inbox`.
2. **Unified Workspace Shell (`web/src/components/shell/WorkspaceShell.tsx`):**
   - **Left Sidebar (`260px` desktop, collapsible to `56px` icon rail; slide-over drawer below `1024px`):**
     - **Repo Switcher:** Radix Dropdown showing current repo name + subtle path, list of all repos from `~/.smartflows/projects.json`, `+ Register Repository` modal trigger, and per-repo remove button (`DELETE /api/projects/:id`, disabled for the sole remaining repo).
     - **Overview Link:** `Inbox` with calm attention badge count.
     - **Grouped Task List:** Automatically grouped into *Needs Attention* (Clarify, Conflict, Ready to Approve, Needs Revision, Plans Ready), *Running* (subtle animated dot), and *Active / Completed* (Draft, Approved, Split Complete) with inline quick-filter input when `tasks.length > 5`. Each row displays slug, status dot, and 1-line human status label (zero raw enum noise).
     - **Sidebar Footer:** `Settings & Doctor` item with live health indicator dot (green/amber) + `+ New Task` trigger.
   - **Top Glass Header (`52px`, sticky `backdrop-blur`):**
     - Left: Sidebar toggle + Breadcrumb (`Repo` / `Inbox` or `Task Slug` + human status pill).
     - Right: Live Runs status pill (shows active count & pulsing indicator when running; toggles bottom Live Runs dock) + SSE connection dot with tooltip + **Segmented Theme Switcher (`Light` | `Dark` | `System`)**.
   - **Dockable Live Runs Panel (`web/src/components/runs/LiveRunsDock.tsx`):**
     - Three states: `minimized` (slim bottom status strip visible only when runs exist or active), `docked` (smoothly animated bottom drawer `~340px` height while keeping the Workbench visible above), and `expanded` (full canvas view / `#/p/:projectId/runs`).
     - Filters runs to active project by default with a toggle for "All Repos", shows per-run `tabular-nums` elapsed timer, token usage (`in / out`), provider/model chip, task deep-link, and `-pgid` **Cancel** button.
     - **Smart Stream Log:** Collapsible thinking rows, structured tool-call accordions (tool icon + name + expandable formatted JSON args), final message highlight, and smart auto-scroll that locks to bottom unless the user scrolls up (showing a floating *"Jump to latest"* pill).

### 3.4 System-1 Task Presentation & Planning Workbench (`web/src/features/workbench/`)
Decompose the monolithic 1,075-line `WorkbenchScreen.tsx` into cohesive, testable modules:

1. **Deterministic Task Presentation Model (`web/src/lib/taskPresentation.ts`):**
   - Maps `EvaluatedTaskState` into:
     - Human-readable label & calm semantic color token (replacing raw `HUMAN_EDITED_DIFF_READY`, `MASTER_NEEDS_REVISION`, etc.).
     - **5-Stage Visual Stepper:** `Brief` -> `Clarify` -> `Plans & Reviews` -> `Master Plan` -> `Approved & Split` with exact state (`done`, `current`, `attention`, `upcoming`).
     - **Single Primary CTA** per state (e.g., `Answer Questions`, `Resolve Conflict`, `Start Planning`, `Synthesize Master Plan`, `Revise Master Plan`, `Approve & Split`, `Split into Tasks`, `Watch Live Run`), while secondary unbounded actions (`+ Suggestion`, `+ Review`, `Revise Master`, `Add Note`, `Edit`) sit cleanly in a secondary toolbar / overflow menu.
2. **Compact Task Header + Progressive-Disclosure Provenance Popover:**
   - Displays task title, human status pill, 5-stage stepper, Primary CTA, and compact secondary actions.
   - Moves low-level metadata (exact SHA-256 hashes, `passStatuses` with `exact_sha`/`provenance` lineage, heading validation details, `00-context.json` git HEAD/dirty paths, model/provider audit) into a 1-click **Inspector Popover** (`Info` / `ShieldCheck` button).
3. **Contextual Attention Banners & Clarify Gate Sheet (`ClarifySheet.tsx`):**
   - **Clarify Gate:** When `unansweredClarificationsCount > 0`, displays a calm amber banner with `Answer N Questions` opening `ClarifySheet` (also reachable via `#/p/:projectId/t/:slug/clarify`). Renders crisp Apple-style option cards with a `Recommended` pill on `defaultOption`, subtle disclosure for `whyCodeCannotAnswer`, custom override input, and clear `Save Answers Only` vs `Submit & Continue Planning` CTAs.
   - **CAS Conflict Banner:** Clear action strip with `Inspect Diff` (opens Master vs Candidate split diff immediately), `Keep Mine`, `Accept Candidate`, and `Synthesize Merge`.
   - **Stale Brief Banner:** Lists stale artifact IDs clearly, offering 1-click `Re-synthesize Master` or inline stale-brief acknowledgment state carried into the Approve sheet.
4. **Spatial Document Navigation & Multi-Mode Canvas (`DocumentToolbar.tsx`, `MarkdownViewer.tsx`, `DiffViewer.tsx`, `MarkdownEditor.tsx`):**
   - **Categorized Document Picker:** Replaces raw `Left: ...` / `Right: ...` `<select>` tags with quick-access document tabs for core artifacts (`Master Plan`, `Summary`, `Brief`, `Task DAG`) plus grouped dropdown pills for `Suggestions (S01..SNN)` (showing agent, active/inactive status, archive/restore toggle, and `blindnessViolated` badge), `Reviews`, `History (v1..vN)`, and `Conflict Candidate`.
   - **Segmented Mode Switcher (`Read` | `Compare` | `Diff` | `Edit`):**
     - **Read:** Centered `~68ch` reading column on elevated paper surface, sticky subtle Table of Contents outline on wide screens, Shiki-highlighted code blocks with 1-click Copy button, and smooth heading scroll + pulse highlight.
     - **Compare (Side-by-Side):** Dual synced/independent panes with quick-compare preset chips (`S01 vs S02`, `Master vs Summary`, `Current vs vN`) and 1-click pane swap.
     - **Diff:** Toggle between **Split** and **Unified** views using `diffLines` + inline `diffWordsWithSpace` highlighting, tabular line numbers, `+N / -M` change summary, and quick presets (`Current vs Last Verified`, `Master vs Candidate`, `vN vs vN-1`).
     - **Edit (CAS-Protected):** Distraction-free monospace Markdown editor with `Write` | `Split Preview` toggle, live 7-heading checklist pill bar when editing `02-master-plan.md`, dirty-state indicator, `Cmd/Ctrl+S` shortcut, and non-destructive `409` CAS conflict recovery UI.
   - **Task DAG Visualization (`TaskDagView.tsx`):** When `records.taskGraph` exists, renders decomposed `tasks/NN-*.md` grouped cleanly by `wave` (`Wave 0` shared contract, `Wave 1..N`), showing `dependsOn` chips, `ownedPaths`, and click-to-read task specs.
5. **Docked Findings, Adoption Ledger & Human Notes Inspector (`FindingsNotesPanel.tsx`):**
   - Docked as a toggleable right panel (`~360px`) on `>=1280px` or slide-over sheet on `1024–1279px` so users never lose reading position when inspecting findings.
   - **Findings & Ledger Tab:** Resolution summary bar (`100%` or `N open`), segmented filter (`All` | `Open` | `Adopted` | `Rejected` | `Superseded`), search input, severity/source chips, and 1-click `Jump to Heading` buttons that focus `02-master-plan.md`, scroll to the exact heading, and trigger a brief highlight pulse.
   - **Human Notes Tab:** Lists `records.notes` (`NOTE-01..NN`) with scope badges (`global` / `scoped`) and provides an inline composer calling `POST /api/tasks/:slug/notes` so users can attach guidance without launching an agent immediately.
6. **Focused Action Sheets (`ActionSheets.tsx` via Radix Dialog):**
   - Replace stacked inline drawers with crisp slide-over sheets for **New Task**, **+ Plan Suggestion**, **+ Targeted Review + Rubric**, **Synthesize / Revise Master Plan**, and **Approve & Split**.
   - Every run-launching sheet queries `POST /api/tasks/:slug/preview` (debounced, with client-side fallback estimate while loading) to display exact planned CLI run count breakdown by agent/provider and an explicit confirmation callout when `requiresConfirmation` is true (`totalPlannedRuns > safety.confirmBatchAboveRuns`).

### 3.5 Settings & Doctor View (`web/src/features/settings/SettingsDoctorView.tsx`)
- **CLI Doctor Health Grid:** Clean card/table view of every configured agent with subscription status badge, provider + version, model + family, fallback badge, expiry warning (`<7d`), host binaries (`git`, `ffmpeg`, `ffprobe`), formatted Antigravity quota readout, and `Re-Probe CLIs` button.
- **Visual & Raw JSON `smartflows.json` Editor:**
  - Segmented toggle (`Visual Editor` | `Raw JSON`) with live JSON syntax validation, preset template loader (`plan-standard`, `plan-deep`, etc.), unsaved-change pill, and `Save Configuration` button.
  - Visual sections with progressive disclosure:
    1. *Agents & Fallbacks* (provider, model, family, `effort`, default planner switch, ordered fallback selector, add/remove agent).
    2. *Planning Pipeline & Review Passes* (clarify toggle/agent, cross-review policy/count/rubric, synthesis & decomposer agents, max auto-revisions, ordered `masterReviewPasses[]` with reorder up/down & add/remove).
    3. *Git & Safety Policy* (switches for `includeWorkingTreeInSnapshots`, `autoCommit`, `ignoreIntermediateArtifacts`, `allowAutoApproveForSplit`, plus numeric controls for `confirmBatchAboveRuns` and timeouts).

### 3.6 Data Flow & Minimal Server Adjustments (`src/server/app.ts`)
- **Centralized Workspace State (`web/src/state/workspace.tsx`):**
  - Owns `authReady`, `projects`, `activeProjectId`, `tasks`, `config`, `liveRuns`, `sseConnected`, and a lightweight toast queue (`ToastProvider`).
  - Maintains a **single persistent `EventSource('/api/events')`** per authenticated session (using refs for `activeProjectId` and active refresh listeners) instead of reconnecting on repo switches.
  - Listens for `task-updated` events with `badge === 'ERROR'` and surfaces them as actionable error toasts rather than failing silently.
  - Uses `AbortController` / request sequence IDs in `fetchTaskDetail` so rapid task or repo switching can never render stale responses.
- **Surgical Backend Polish (`src/server/app.ts`, zero breaking changes):**
  1. Fix async action `.catch` broadcast (`src/server/app.ts` ~line 589) to pass the resolved `projectId` rather than `defaultProject.id`.
  2. Expand static asset MIME map in `src/server/app.ts` (`dist/web` handler) with `.woff2`, `.png`, `.ico`, `.wasm`, `.map` and set `Cache-Control: no-cache` on `index.html` vs `Cache-Control: public, max-age=31536000, immutable` on `/assets/*`.

---

## 4. Edge Cases & Failure Modes

1. **Hash Bootstrap Token vs. Hash Router Collision:**
   - *Failure Mode:* Hash router initializes on `/#token=<secret>` and overwrites the hash before `bootstrapSessionFromUrlHash()` reads the token, breaking automatic sign-in from `smartflows serve`.
   - *Mitigation:* Gate router mounting behind `authReady === true`. Run `bootstrapSessionFromUrlHash()` first, immediately scrubbing `#token=...` via `history.replaceState` before exchanging at `POST /api/session`. If an unauthenticated user visits a deep link like `#/p/abc/t/02-web-ui-revamp`, stash the intended hash route in React memory during sign-in and restore it after login succeeds.
2. **Mid-Session Auth Expiration (`401`) & SSE Disconnect/Reconnect:**
   - *Failure Mode:* Daemon restarts or session expires while user is viewing or editing; `EventSource` silently stops or `apiFetch` throws opaque errors.
   - *Mitigation:* Intercept HTTP `401` in `apiFetch` to trigger a clean re-auth prompt (preserving unsaved editor content in memory/warning banner so work isn't lost). On SSE `connected` after a prior disconnect, automatically resync `fetchTasks` and `fetchLiveRuns` to recover missed events.
3. **CAS Conflict (`409`) & Unsaved Markdown Editor State:**
   - *Failure Mode:* User edits `02-master-plan.md` in the browser while an IDE save or agent run modifies it on disk; saving throws `409` and losing the editor state destroys human edits.
   - *Mitigation:* Keep the editor open with user text intact on `409`, display an inline conflict banner with *Reload Latest* and *Compare My Draft vs Disk* actions. Warn before discarding dirty editor buffers on route/mode changes or `beforeunload`.
4. **Heading Jump Edge Cases (Numbered Headings, Re-Clicking Same Heading, Hidden Master View):**
   - *Failure Mode:* Clicking a Ledger `targetHeading` while viewing `S01` or `Diff` does nothing, or clicking the same heading twice fails to re-scroll because React state didn't change, or `h4` headings lack IDs.
   - *Mitigation:* Support `h1`–`h4` heading IDs matching `normalizeHeadingTitle`, track `{ heading: string; nonce: number }` so repeated clicks always re-scroll and replay the highlight pulse, auto-switch the active reading pane to `master` when needed, and show a subtle non-blocking toast if the heading is absent after a human edit.
5. **High-Frequency SSE Streams & Large Diffs:**
   - *Failure Mode:* Concurrent agents streaming rapid events cause scroll jank or fight user scroll position; 5,000-line diffs freeze word-level diffing.
   - *Mitigation:* Implement bottom-sticky scroll-lock (`threshold < 32px`) with a *"Jump to latest"* pill in `LiveRunsDock`; cap client-side event buffer per run at 250 entries; disable per-line `diffWordsWithSpace` automatically when a diff exceeds 500 changed lines, falling back smoothly to line-level diffing.
6. **Stale Deep Links & Cross-Repo Race Conditions:**
   - *Failure Mode:* Deep link points to a deleted repo or non-existent task slug, or fast switching between tasks renders the slower previous response.
   - *Mitigation:* Validate deep-linked `projectId` against loaded `projects` (falling back to `defaultProjectId` + toast) and handle `404` task detail cleanly by navigating back to Inbox with a clear notice. Abort/ignore out-of-order `fetchTaskDetail` responses via `AbortController`.
7. **Restricted `localStorage` & Theme Initialization:**
   - *Failure Mode:* Browser privacy mode throws on `localStorage` access during pre-paint theme script or toggle.
   - *Mitigation:* Wrap all `localStorage` calls (both in `web/index.html` inline script and `ThemeProvider`) in `try/catch` and validate values strictly against `'light' | 'dark' | 'system'`, defaulting to `'system'`.

---

## 5. Security & Policy Guardrails

- **Zero Regression on Server Security Controls:** Do not relax or bypass `createHostAndOriginGuard` (DNS-rebinding `Host` allowlist + `Origin`/`Sec-Fetch-Site` CSRF blocking), `createApiAuthMiddleware`, `HttpOnly; SameSite=Strict` `sf_session` cookie issuance, or `0600` `~/.smartflows/server.token` enforcement in `src/server/security.ts`.
- **Zero Token Leakage in URLs, Storage, or Logs:** Never persist the bootstrap token in `localStorage`, `sessionStorage`, hash routes, or query strings (`?token=`). Always scrub `#token=` from `window.location` via `history.replaceState` before any route or network side effect.
- **XSS-Safe Markdown, Code Highlighting & Agent Stream Rendering:**
  - Never add `rehype-raw` to `react-markdown` and never use `dangerouslySetInnerHTML` anywhere in `web/src/`.
  - Render Shiki output strictly via `codeToTokens` mapped to React `<span>` nodes (zero HTML string injection).
  - Restrict rendered Markdown link `href` schemes via a safe URL transform allowing only `http:`, `https:`, `mailto:`, and relative `#` anchors (blocking `javascript:` and `data:` URIs), with `rel="noopener noreferrer"` on external links.
- **Local-First Privacy & Offline Reliability:** Do not load external Google Fonts, CDN scripts, or remote assets; rely exclusively on native OS system font stacks and locally bundled Vite assets.
- **Static Inline Pre-Paint Script Discipline:** The `web/index.html` theme bootstrap script must contain only static, minimal logic reading `localStorage` and `matchMedia` and toggling `<html>` classes/attributes—never interpolating URL params or user content.
- **No Unintended Runtime Dependency Creep:** Keep all new UI libraries (`@radix-ui/react-*`, `motion`, `shiki`) in `devDependencies` so Vite bundles them into `dist/web/` while published Node CLI `dependencies` remain untouched.

---

## 6. Verification Strategy

### Automated Verification
1. **Type Safety & Production Build:**
   - Run `pnpm typecheck` (`tsc --noEmit && tsc --noEmit -p web/tsconfig.json`) to ensure strict TypeScript compilation across both Node backend and React 19 SPA with zero `node:*` import leakage into `web/`.
   - Run `pnpm build` (`pnpm build:node && pnpm build:web`) and verify `dist/web/index.html` and hashed chunks emit cleanly with reasonable chunk splitting (Shiki grammars lazy-loaded).
2. **Deterministic Unit & Server Regression Tests (`pnpm test`):**
   - Preserve and run all existing suites (`src/engine/engine.test.ts`, `src/server/server.test.ts`).
   - Add server tests in `src/server/server.test.ts` verifying:
     - Static asset MIME headers & `Cache-Control` behavior (`index.html` vs `/assets/*`).
     - Async action error SSE broadcast targets the resolved `projectId` (not `defaultProject.id`).
   - Add pure frontend logic unit tests (included in `vitest.config.ts` via `web/src/**/*.test.ts`, running fast in Node):
     - `web/src/lib/router.test.ts`: hash route parsing/serialization, deep links, query params, and `#token=...` non-interference.
     - `web/src/lib/taskPresentation.test.ts`: mapping all 10 `TaskLifecycleBadge` states to human labels, 5-step progress states, and primary CTAs.
     - `web/src/lib/headings.test.ts`: parity with `src/engine/headings.ts` (`normalizeHeadingTitle` / `validateRequiredPlanHeadings` on numbered, backticked, and `h1`–`h4` headings).
     - `web/src/lib/theme.test.ts`: `system`/`light`/`dark` resolution and corrupted-storage fallback.
     - `web/src/lib/diff.test.ts`: split & unified diff row alignment and large-diff word-diff fallback threshold.

### Manual & Visual Verification Checklist (Live `smartflows serve` + Browser)
1. **Theme & Contrast Audit:**
   - Verify first load with cleared `localStorage` matches OS appearance (`system`) with **zero flash** on hard reload in both OS Light and Dark modes.
   - Toggle `Light` | `Dark` | `System` via top-bar segmented control; verify all surfaces, Markdown tables/code blocks, Shiki syntax tokens, diff add/del lines, focus rings, and badges meet WCAG AA contrast.
2. **Workspace Shell & Deep-Link Flows (at `1024px`, `1280px`, `1440px`, and `<1024px` degradation):**
   - Open `#token=...` bootstrap URL -> verify token is scrubbed immediately and redirects cleanly to Inbox.
   - Switch repos, register a repo, remove a repo, create a task with live batch run preview, and reload deep-linked `#/p/:id/t/:slug?mode=compare&doc=master&compare=summary` URLs.
3. **Workbench, Clarify, CAS Conflict & Live Runs E2E:**
   - Complete Clarify Gate sheet (default selection + custom override).
   - Compare `S01` vs `S02`, inspect unified & split diffs (`Current vs Last Verified`), edit `02-master-plan.md` inline (verify live 7-heading check + `409` conflict preservation), add a standalone Human Note, click a Ledger finding `targetHeading` and verify smooth scroll + highlight pulse.
   - Launch a run, verify dockable Live Runs panel auto-scrolls, pauses auto-scroll when scrolling up, shows structured tool-call rows, updates `tabular-nums` elapsed timer, and cancels cleanly via `-pgid`.
   - Open Settings & Doctor: verify live subscription readout, edit agents/fallbacks/`masterReviewPasses[]` visually and via Raw JSON, save `smartflows.json`, and confirm persistence.
4. **Keyboard & Reduced-Motion Accessibility:**
   - Tab through sidebar, segmented controls, dialogs (Escape closes, focus returns to trigger), and verify animations disable/reduce cleanly with OS `prefers-reduced-motion: reduce`.

---

## 7. Explicit Non-Goals

- **No Core Planning Engine Semantics Changes:** Do not alter blind snapshot isolation, cross-family pairing, `LedgerVerifier` rules, `masterReviewPasses[]` provenance rules, or artifact schemas in `src/engine/` and `src/schemas/`.
- **No Mobile-First / Phone-Optimized Layout:** Per the locked clarification (`viewport-target`), full polish targets desktop/laptop (`>=1024px`); smaller viewports receive graceful, functional fallback (collapsible drawer / stacked panes) without mobile-specific redesigns.
- **No Full WYSIWYG Rich-Text Editor or CodeMirror/Monaco Bundle:** Keep inline Markdown editing lightweight, fast, and predictable with a clean monospace editor + optional live Markdown preview pane rather than shipping a multi-megabyte IDE editor.
- **No Multi-User Accounts, Cloud Sync, or Remote Telemetry:** SmartFlows remains a strictly local-first, single-user localhost daemon authenticated via `~/.smartflows/server.token` and `HttpOnly; SameSite=Strict` cookies.
- **No Server-Side Routing (`BrowserRouter`) Overhaul:** Deep linking uses hash-based routes (`#/p/...`) per the locked clarification so static serving and `#token=...` bootstrap remain simple and zero-config.
- **No Phase-3 Autonomous Implementation Execution UI:** Scope covers the existing Phase 1/2 planning lifecycle (Inbox, Live Runs, Workbench, Clarify Gate, Approve & Split Task DAG viewer, Settings & Doctor) and does not introduce new autonomous code-execution or PR-merging workflows.
