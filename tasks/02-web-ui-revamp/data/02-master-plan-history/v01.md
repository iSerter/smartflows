# Master Plan — Web UI Revamp: Unified Workspace Shell, System-1 Next-Action UX, Apple-HIG Polish, and Light/Dark/System Themes

**Task:** `02-web-ui-revamp` · **Inputs synthesized:** `00-task-brief.md`, `00-clarifications.md`, `data/00-context.json`, suggestions `S01` and `S02`, cross-reviews `S01-R01`, `S02-R01`, `S02-R02`.

**Locked clarifications (not re-litigated):**
1. A unified workspace shell (project/task sidebar, a task-centric main area, Clarify as a sheet, Live Runs as a dockable panel) with hash-based deep links.
2. A small, curated set of new dependencies: Radix primitives, Motion and Shiki.
3. Desktop/laptop first: fully polished at ≥1024px, graceful but basic below that.
4. The default theme for a first-time user is **System**.

**Synthesis stance:**
- From S02: the layout and feature breadth. That covers the compact horizontal document bar, the collapsible sidebar rail, the Task DAG view, the Human Notes tab, full visual Settings coverage, project-scoped Settings and Runs routes, `AbortController` guards, the large-diff fallback, and run-launch previews.
- From S01: correctness and security. That covers capturing the CAS base when an edit starts, brief CAS, the external `theme-boot.js` with a strict CSP, the strict token bootstrap, direct reuse of `src/engine/headings.ts`, the rAF-batched SSE store, the approval checklist and automated contrast tests.
- Every BLOCKER/MAJOR finding from the three reviews is fixed below. The Adoption Traceability table at the end maps each ID to its section.

---

## Problem & Constraints

### What is wrong today (verified in code)

1. **Fragmented navigation with no URL state.**
   - `web/src/App.tsx` switches five numbered screens through `useState`. Workbench and Clarify are disabled until a task is picked.
   - A reload always lands on the Inbox. Back/Forward does nothing.
   - Watching a live run means leaving the Workbench.
2. **Developer chrome on primary surfaces.**
   - Raw enum badges such as `HUMAN_EDITED_DIFF_READY` (`StatusBadge` in `web/src/components/MarkdownAndDiff.tsx`).
   - Truncated SHA-256 values in Inbox rows.
   - A single dense provenance line in the Workbench header.
   - Raw `Left: …` / `Right: …` `<select>`s and four stacked inline drawers in the 1,075-line `WorkbenchScreen.tsx`.
3. **No single next action.** The Workbench shows 4–5 equally weighted buttons and conditional banners. A disabled Approve button does not say why.
4. **Dark-only and hard-coded.**
   - `web/index.html` hard-codes `class="dark"` and `bg-slate-950`. `styles.css` hard-codes dark hex values.
   - Tailwind v4 is never told about a class-based `dark` variant, so the class has no effect.
   - There are no semantic tokens and no Light or System mode.
5. **Weak reading, diff and stream ergonomics.**
   - Code blocks are plain `<pre>` with no highlighting.
   - Diffs are unified-only: no split view, no word-level marks, no line numbers.
   - `LiveRunScreen.tsx` truncates tool-call JSON to 110 characters and has no smart scroll-lock.
6. **Latent bugs the revamp must fix, not carry over:**
   - **Master-plan CAS is defeated** (`S02-R01-F01`, `S02-R02-F01`). `handleSaveEditor` reads `state.masterPlanState.diskSha256` at *save* time. SSE-triggered refetches during an edit move that value to the agent's new SHA, so a human save silently overwrites an agent write and the 409 path never fires.
   - **Brief edits have no CAS at all.** `PUT /api/tasks/:slug/brief` calls `engine.updateBrief(slug, content)`, which writes without any check (`src/engine/workflows.ts:417-430`).
   - **The token bootstrap check is too loose** (`S02-R01-F02`). `bootstrapSessionFromUrlHash()` triggers on `hash.includes('token=')` and wipes the whole hash. Any deep link whose query contains `token=` would be destroyed or misread.
   - **The SSE connection churns.** `App.tsx` recreates `EventSource('/api/events')` on every `activeProjectId` change. It applies events from every project and refetches on every `task-updated` from any task.
   - **Errors are attributed to the wrong project.**
     - Async action errors are broadcast with `defaultProject.id` (`src/server/app.ts:610-617`) instead of the resolved project.
     - When Clarify "continue planning" fails, the error is only `console.error`'d (`app.ts:491-493`) and never broadcast.
   - **Heading jumps are fragile.** Jumping to the same heading twice does nothing. Duplicate headings produce duplicate DOM ids. There is no `h4` anchor. Lookups use a global `document.getElementById`, which breaks with two panes.
   - **Missing UI for existing server routes.** `POST /api/tasks/:slug/notes` and `DELETE /api/projects/:id` exist on the server but have no client in `web/src/api.ts`.
   - **Settings edits the effective config.** It seeds and saves the *effective* config as raw `smartflows.json`, which freezes preset defaults into the file. It has no visual editor for `fallbacks`, `effort`, `planning.*`, `concurrency` or `safety` thresholds.
   - **The preview endpoint fails for New Task and Master** (`S02-R01-F04`). Before a slug is typed, `POST /api/tasks/:slug/preview` hits `/api/tasks//preview` and returns 404. It ignores the New Task sheet's chosen `preset` and has no `skipInitialSynthesis`, so "Re-run passes only" over-reports by 2 runs.
   - **Static serving is loose** (`S02-R01-F03`). Any missing path falls back to `index.html` with HTTP 200. Containment uses `candidate.startsWith(staticDir)` with no separator boundary. There is no `Cache-Control`, no CSP, no `nosniff` and no `Referrer-Policy`. Remote images in agent-authored Markdown load freely.

### Hard constraints
- **Stack:** React 19, Vite 6, Tailwind CSS v4 (`@tailwindcss/vite`), lucide-react, react-markdown + remark-gfm, `diff`.
- **New dependencies:** exact-pinned **devDependencies** only (`radix-ui` or individual `@radix-ui/react-*`, `motion`, `shiki`), bundled by Vite into `dist/web`. Published runtime `dependencies` stay unchanged.
- **Hash routing** must coexist with the `#token=…` bootstrap URL that `src/server/app.ts` builds as `/#token=…`.
- **Security:** keep the `HttpOnly; SameSite=Strict` session cookie, the Host/Origin CSRF and DNS-rebinding guard (`src/server/security.ts`), and the token living only in the URL fragment.
- **Build:** `pnpm typecheck && pnpm test && pnpm build` stays green and deterministic.
- **TypeScript boundary** (`S01-R01-F04`, `S02-R02-F07`):
  - Browser code must not pull Node-coupled modules (`src/engine/state.ts` and `src/engine/workflows.ts` import `node:fs`, `node:path` and `@iserter/cli-agents`) into `web/tsconfig.json`.
  - `web/tsconfig.json` currently has no `types` array, so ambient `@types/node` leaks in and typecheck cannot catch `node:*` imports.
- **No capability regressions.** Everything stays reachable:
  - repo switch, register and remove;
  - task creation with preset, 2–4+ agents and run preview;
  - live SSE with per-run `-pgid` Cancel;
  - the full Workbench: read, compare, diff, CAS edit, staleBrief, blindness warnings, archive and restore, 3-way CONFLICT, ledger explorer, unbounded actions with optional notes, Approve & Split;
  - the Clarify gate;
  - Settings & Doctor with both the visual and the raw JSON editor.

---

## Existing Repo Primitives to Reuse

| Primitive | Location | How it is reused |
|---|---|---|
| `apiFetch` and all REST wrappers | `web/src/api.ts` | Stays the only transport. Gains `signal?: AbortSignal`, a global 401 hook and typed DTOs. New wrappers: `addTaskNote`, `removeProject`. `saveTaskBrief` gains optional `expectedSha256`. `previewBatchApi` gains `preset` and `skipInitialSynthesis`. |
| `GET /api/tasks/:slug` (`FullTaskDetail`) | `src/server/app.ts` | Already returns every document, record, manifest and state the workspace needs. **No new read endpoints.** |
| `EvaluatedTaskState` | `src/engine/state.ts:52-86` | The single source of truth for gating: `badge`, `unansweredClarificationsCount`, `conflict`, `inFlightRuns`, `masterPlanState.{diskSha256, headingsCheck, ledgerCheck, passStatuses, diffSinceLastVerified}`, `activeRequiredFindings`, `canApproveDirectly`, `requiresStaleBriefAckForApprove`, `canSplit`, `staleArtifactIds`, `currentBriefSha256`. The UI derives presentation from it and never re-implements gating. |
| `TaskLifecycleBadge` (10 states) | `src/engine/state.ts:30-40` | Moved verbatim into a new zero-import `src/schemas/wireTypes.ts` and re-exported from `state.ts` (no behaviour change). Type-imported by the web bundle for an exhaustive `Record<TaskLifecycleBadge, …>`. |
| `SmartFlowsLiveEvent` | `src/engine/workflows.ts:103-137` | Mirrored structurally as `LiveEventWire` in `src/schemas/wireTypes.ts`. A Node-side type-parity test asserts `SmartFlowsLiveEvent & {projectId}` is assignable to it. |
| `REQUIRED_PLAN_HEADINGS`, `normalizeHeadingTitle`, `parseMarkdownHeadings`, `validateRequiredPlanHeadings`, `findMatchingMasterHeading` | `src/engine/headings.ts` (zero imports) | **Imported directly** by the web bundle, so client heading matching equals server semantics by construction. Replaces `slugifyHeadingId`. No mirror is created. |
| `saveHumanMasterPlanEdit` locked CAS pattern | `src/engine/workflows.ts:435-452` | The template for brief CAS inside `withTaskLock`. |
| `withTaskLock`, `sha256FileIfExists`, `sha256Text`, `writeTextAtomic` | `src/engine/locks.ts`, `src/engine/utils.ts` | Used by the atomic brief CAS. |
| `previewBatchCost` | `src/engine/configLoader.ts:248-327` | The run-count source of truth shared with the CLI. Extended with optional `skipInitialSynthesis`. The route resolves a preset-overridden effective config. |
| `resolveEffectiveConfig`, `RawSmartFlowsConfigSchema`, `BUILTIN_PRESETS`, `validateAgentReferences` | `src/schemas/presets.ts`, `src/schemas/config.ts` | Settings sections come from the raw schema. Inherited preset values are shown as placeholders. Agent-removal checks mirror `validateAgentReferences`. |
| Live-run summary cache (250-event cap) and `GET /api/runs` | `src/server/app.ts` | Hydrates the Runs dock on load, on reconnect and when the "All repos" toggle is switched on. |
| `TaskGraph` schema (`wave`, `dependsOn`, `ownedPaths`) | `src/schemas/artifacts.ts:239-242` | Feeds `TaskDagView`. |
| `diffLines`, `diffWordsWithSpace` | `diff` package (already installed) | Unified and split diff, plus word-level marks within the size budget. |
| `react-markdown` + `remark-gfm` with no `rehype-raw` | `MarkdownAndDiff.tsx` | Becomes `MarkdownReader`. Raw HTML stays escaped. Custom `a`, `img`, `code` and `h1`–`h4` components are added. |
| Existing screen logic (doc catalog, combined findings, action payloads, config form mutations) | `web/src/screens/*.tsx` | Moved into pure `web/src/model/*` functions. **Payloads sent to `triggerTaskAction` stay byte-identical.** |
| `createHostAndOriginGuard`, `createApiAuthMiddleware`, `issueSessionCookie` | `src/server/security.ts` | **Untouched.** Only new assertions are added in tests. |
| `lucide-react` | already in devDependencies, currently unused | The icon set for the whole UI. |

---

## Proposed Architecture & Data Flow

### 1. Dependencies (exact-pinned devDependencies)
- **Radix primitives:** Dialog (sheets and modals), DropdownMenu, Popover, Tooltip, ToggleGroup (segmented controls), RadioGroup, Tabs, Collapsible, Switch, Toast.
- **`motion`** (`motion/react` with `LazyMotion` + `domAnimation`, `<MotionConfig reducedMotion="user">`).
- **`shiki`:**
  - Loaded through `shiki/core` with `createJavaScriptRegexEngine`. No WASM, so no `.wasm` MIME type is needed.
  - Rendered via **`codeToTokens` mapped straight to React `<span>`s**, with dual themes `{ light: 'github-light', dark: 'github-dark-dimmed' }` and `defaultColor: false`. Colours come from CSS variables, so a theme switch is pure CSS and nothing is re-tokenized.
  - **No `hast-util-to-jsx-runtime`.** That fixes `S01-R01-F01`: under pnpm it is only a transitive dependency and cannot be imported.
  - Trimmed, lazily loaded grammar set: ts, tsx, js, json, bash, diff, yaml, md, css, html, python, go, rust, sql.
  - Falls back to plain `<pre>` until loaded or on failure.
- **No router dependency.** The hash router is hand-rolled (about 120 LOC).
- **Lockfile** updated in the same commit, with no postinstall scripts.

### 2. Information architecture (workspace shell)

```
┌ TopBar (glass, 52px, sticky) ─────────────────────────────────────────────────┐
│ ≡  Repo ▾ / 02-web-ui-revamp  [Needs your answers]   ● 2 need you  ⟳ Runs(3) ☀☾⌘ │
├ Sidebar 260px ⇄ 56px rail ┬ Task Workspace ─────────────────────┬ Inspector 340px ┤
│ + New task                │ Brief ─ Clarify ─ Plans&Reviews ─    │ Outline         │
│ NEEDS YOU                 │   Master ─ Approved&Split  (caption) │ Findings        │
│  • 02-web-ui…  ◐          │ ┌ Next: Answer 4 questions [Answer→]┐│ Notes           │
│ RUNNING                   │ + Suggestion · + Review · Revise · ⋯ │ Info            │
│  • 03-auth…  ⟳            │ [Master][Summary][Brief][DAG] Plans▾ │ (pinned ≥1280px,│
│ DONE                      │  Reviews▾ History▾ · S01↔S02 · v↔v-1 │  sheet below)   │
│ ⚙ Settings & Doctor  ●    │ [Read|Compare|Diff|Edit]  ~68ch body │                 │
├───────────────────────────┴──────────────────────────────────────┴─────────────────┤
│ Runs Dock: minimized strip ⇄ docked ~340px ⇄ expanded (#/p/:id/runs)               │
└────────────────────────────────────────────────────────────────────────────────────┘
```

- **Layout budget at 1024px** (fixes the 4-column squeeze from `S01-R01-F06`):
  - The document navigation is a **horizontal Document Bar**, not a column. It has core tabs (Master Plan, Summary, Brief, Task DAG) and grouped popover pickers with type-ahead (Plans `S01…SNN` with agent-family dot, ⚠ blindness icon and an Archived subgroup; Reviews grouped by target; History `v1…vN`; Conflict Candidate). It scales to 20+ documents without taking reading width.
  - The sidebar collapses to a 56px icon rail.
  - The Inspector is **pinned at ≥1280px** and becomes a slide-over sheet at 1024–1279px.
  - Below 1024px: the sidebar becomes an overlay drawer, the Inspector a sheet, Compare and Split fall back to Read and Unified with a note, and the dock becomes a full-height sheet.
- **Home** (`#/p/:projectId`, alias `#/p/:projectId/inbox`):
  - "Needs you" cards, each with one CTA, plus recent activity.
  - A purposeful empty state ("Create your first task").
  - New Task and Register Repo open as Radix Dialog slide-over sheets.
- **Repo switcher** (TopBar DropdownMenu):
  - Lists repos with their name and a subtle path, plus "+ Register repository".
  - Has a per-repo **Remove** action. It calls `removeProject` (`DELETE /api/projects/:id`) and is **disabled for the last remaining repo and for the startup/default repo** (shown with a "Startup repo" badge).
  - Removing the active repo navigates to a remaining repo's Home and clears task state.
- **Task Workspace** (`#/p/:projectId/t/:slug`):
  - **LifecycleStepper:** 5 stages (Brief → Clarify → Plans & Reviews → Master Plan → Approved & Split), each marked `done | current | attention | upcoming`. The current stage carries a sub-status caption ("Verified", "Your edits are ready", "Split complete").
  - **NextActionCard:** exactly one primary CTA from `deriveNextAction()`, a one-sentence reason and an attention tone. Calm amber is used for human gates; a restrained red only for CONFLICT. Secondary gates show as chips.
  - **Secondary action bar:** `+ Suggestion`, `+ Review & rubric`, `Synthesize / Revise master`, `Add note`, `Edit`, plus an overflow menu. Keyboard hints appear in tooltips. Unbounded actions stay one click away.
  - **Provenance popover** (header ⓘ button): SHA-256 values with copy buttons, pass lineage (`exact_sha` / `provenance` / `unverified`), heading and ledger checks, `00-context.json` HEAD and dirty paths, and model/provider IDs.
- **Clarify** (`#/p/:projectId/t/:slug/clarify`) is a large right sheet over the workspace:
  - Radix RadioGroup cards with a "Recommended" chip on the default and an "Other…" input that auto-selects when typed into.
  - A "Why we're asking" disclosure.
  - Primary button "Save & continue planning", secondary "Save only".
- **Runs Dock** (`?runs=1`; full view at `#/p/:projectId/runs`) has three states: minimized, docked and expanded.
  - It is scoped to the active project by default. An **"All repos" toggle triggers an unfiltered `fetchLiveRuns()`**, so earlier runs from other repos are hydrated.
  - Run cards show agent, model chip, `tabular-nums` elapsed timer and tokens in/out, a task deep link, and Cancel with a confirm popover.
  - The event stream has collapsible thinking rows, structured tool-call accordions (formatted JSON with no 110-character truncation) and a highlighted final message.
  - **Queued actions open the dock in place and never navigate away.**
- **Settings & Doctor** (`#/p/:projectId/settings?tab=doctor|agents|planning|passes|safety|json`) is project-scoped because `/api/config` and `/api/doctor` are per-project (§8 below).

### 3. Hash router and token bootstrap (`web/src/lib/router.ts`, `web/src/lib/bootstrap.ts`)
- **Route grammar** (every segment passes through `encodeURIComponent`/`decodeURIComponent`):
  - `#/p/<projectId>` (alias `/inbox`)
  - `#/p/<projectId>/t/<slug>[/clarify]`
  - `#/p/<projectId>/runs`
  - `#/p/<projectId>/settings`
- **Fragment query parameters:** `doc`, `cmp`, `mode=read|compare|diff|edit`, `diff=unified|split`, `h=<heading>`, `inspector=outline|findings|notes|info`, `runs=1`, `tab=`. Keys are validated against `/^[\w:.\-\/@]+$/` and then against the loaded document catalog.
- **API:** `parseRoute(hash): Route | null`, `formatRoute(route)`, `useRoute()` (built on `useSyncExternalStore` over `hashchange`) and `navigate(route, {replace})`.
  - Doc and mode changes use `replace`; task and project changes use `push`.
  - Ephemeral state (sheet open, hover) stays in component state.
- **Strict token bootstrap** (fixes `S02-R01-F02`):
  - `isBootstrapTokenHash(hash)` returns a match only when the hash **does not start with `#/`** **and** matches the anchored regex `/^#token=([^&/#\s]{32,})$/`.
  - On a match: `history.replaceState(null, '', pathname + search + '#/')`, then `loginWithToken`.
  - **The router mounts only after bootstrap resolves**, so a token URL never reaches route parsing, and routes such as `#/p/x/t/y?h=token=rotation` are never treated as credentials.
  - The character class is deliberately broader than hex-only, because `ensureServerBootstrapToken` accepts any pre-existing token of ≥32 characters (`S01-R01-F09`). The anchor and the `#/` exclusion give the collision safety the reviews asked for.
- **Deep link while unauthenticated:** the intended route is kept in memory through SignIn and restored after login.

### 4. Client data layer (`web/src/state/*`)
- **`liveEvents.ts`: one persistent SSE store.**
  - A single module-level `EventSource('/api/events')`, created once after auth and **never recreated on project switch**.
  - A typed reducer over `LiveEventWire` feeds an external store read with `useSyncExternalStore`.
  - `runs: Map<agentRunId, RunView>`, with each run's event buffer **capped at 250** (matching the server).
  - Store notifications are **batched per `requestAnimationFrame`**, so bursts cause one render per frame.
  - **Project filtering:** events from non-active projects are stored but not shown, and the TopBar shows a "+N elsewhere" count.
  - **Refetch coalescing:** `task-updated` and `agent-run-finished` refetches are coalesced over **250ms**. Only the active project's task list and only the open slug's detail are refetched.
  - **Reconnect:** a `connected` event after an `error` triggers a full rehydrate (`fetchLiveRuns`, the task list and the open task detail).
  - **Permanently closed stream:** in `onerror`, if `readyState === EventSource.CLOSED` (for example after a 401), probe `/api/session/status`. If unauthenticated, raise the re-auth flow. Otherwise recreate the stream with exponential backoff (1s → 30s) and rehydrate.
  - `badge:'ERROR'` events surface as error toasts attributed to the correct project.
  - An unknown `agentRunId` creates a placeholder run that `fetchLiveRuns` later hydrates.
- **`projectData.ts` and `taskDetail.ts`: race-free fetching** (fixes `S01-R01-F05`, adopts `S02-R01-A01`).
  - `apiFetch` accepts `signal`. `useTaskDetail(projectId, slug)` and the project-data store keep an `AbortController` plus a **monotonic request sequence**.
  - Changing `projectId` or `slug` aborts the superseded request. A response is committed only if its `seq` is still the latest and its `(projectId, slug)` still matches the route.
  - Stale-while-revalidate: last-good data stays visible behind a subtle TopBar progress hairline, never a full-screen "Loading…".
  - Transient errors keep the last-good detail.
- **Draft-preserving 401 re-auth:**
  - `apiFetch` routes every 401 to a single `onUnauthorized` signal.
  - The shell shows a **SignIn sheet over the mounted workspace** instead of unmounting it. Editor and Settings buffers stay in memory and in `sessionStorage`.
  - After re-login, the failed request can be retried by the user and SSE is restarted.
- **Pure model modules** (`web/src/model/*`, React-free and unit-tested):
  - **`taskPresentation.ts`** holds an exhaustive `Record<TaskLifecycleBadge, {label, tone, icon, stage, caption}>`, type-imported from `src/schemas/wireTypes.ts`. A new badge breaks typecheck instead of rendering raw enum text.
  - **`deriveNextAction(state, manifest)`** applies explicit precedence: **CONFLICT > NEEDS_CLARIFICATION (unanswered > 0) > RUNNING (watch, which opens the dock) > badge-specific**:

    | Badge | Label | Primary CTA |
    |---|---|---|
    | NEW | Draft | Start planning |
    | RUNNING | Agents working | Watch live |
    | NEEDS_CLARIFICATION | Needs your answers | Answer N questions |
    | CONFLICT | Edit conflict | Resolve conflict |
    | WORKBENCH_READY | Plans ready | Synthesize master plan |
    | MASTER_NEEDS_REVISION | Needs revision | Review N open findings → Revise |
    | MASTER_VERIFIED | Ready to approve | Approve & split |
    | HUMAN_EDITED_DIFF_READY | Your edits are ready | Review edits & approve |
    | APPROVED | Approved | Split into tasks (when `canSplit`) |
    | SPLIT_COMPLETE | Done | View task DAG |

    A stale brief (`staleArtifactIds.length > 0` or `requiresStaleBriefAckForApprove`) adds a "Brief changed" chip and a checklist item, but does not replace the CTA.
  - **`approvalChecklist.ts`** returns typed items: `headingsOk`, `ledgerOk` (with the open-finding count), `passesOk` (per pass), `staleAckNeeded`, `conflictClear`. Each item has a human sentence and a fix link, so a disabled Approve always explains *why*.
  - **`docCatalog.ts`** builds stable keys (`brief`, `master`, `master@v2`, `sug:S01`, `srev:…`, `mrev:…`, `summary`, `ledger`, `candidate`, `dag`, `task:<path>`), the groups, default primary/secondary selection, and **quick-compare presets**: `S01 vs S02`, `Master vs Summary`, `Current vs Last verified`, `Master vs Candidate`, `vN vs vN-1`.
  - **`findings.ts`** provides combined findings, resolution filtering, search and tones, with parity to today's logic.
  - **`editorSession.ts`** is the CAS reducer described in §6.
  - **`diffModel.ts`** handles split/unified row alignment and the large-diff budget.

### 5. Workbench reading, comparing and diffing
- **Read:** a centred ~68ch column on an elevated surface with a sticky outline on wide screens. Code blocks use Shiki with a Copy button.
- **Heading anchors** (adopts `S01-R01-A05`):
  - `MarkdownReader` instruments `h1`–`h4`. Ids are `h-<normalizeHeadingTitle>` with **per-render duplicate suffixing** (`-2`, `-3`).
  - Lookups are **scoped to the reader's own container ref**, never a global `document.getElementById`.
  - Jumps take `{heading, nonce}`, so repeated clicks always re-scroll and replay the highlight.
  - Scrolling uses `container.scrollTo({top, behavior})`, with `auto` under reduced motion, followed by a 1.2s highlight fade.
- **Jump from a finding:** `focusHeading(targetHeading)` makes `master` the primary doc (or uses its pane if it is already shown in Compare). Edit and Diff drop to Read. `h=` is written to the hash and matching goes through `findMatchingMasterHeading`. If no heading matches, a non-blocking toast says so and offers the closest normalized prefix match when one exists.
- **Compare:** two independently scrolling panes, an optional "sync by heading" (IntersectionObserver plus normalized-title match), a pane swap and quick-compare chips.
- **Diff** (adopts `S02-R01-A04`, `S02-R02-A10`, `S01-R01-A06`):
  - `Unified | Split` toggle; inputs pass through `useMemo` + `useDeferredValue`.
  - Unified view has a line-number gutter and `+/−` glyphs that are `aria-hidden`, with visually hidden "added"/"removed" text for screen readers.
  - Split view pairs hunks with **`diffWordsWithSpace` marks only when changed lines ≤ 500**. Above that it falls back to line-level highlights with a notice ("Word highlights off for large diffs").
  - Unchanged runs longer than 6 lines collapse behind "Show N unchanged lines".
  - The header shows a `+N / −M` summary.
- **Task DAG** (`TaskDagView`, adopts `S02-R01-A02`):
  - When `records.taskGraph` exists, tasks are grouped by `wave` ("Wave 0 · Shared contract", "Wave 1…N") with `dependsOn` chips and an `ownedPaths` list.
  - Clicking a task opens its `tasks/NN-*.md` spec from `documents.splitTasks` in the Reader.
- **Archive and restore suggestions:** from the picker item's context menu and from the reader header, with an Undo toast.
- **Blindness violation:** a ⚠ on the picker item, a calm amber inline notice at the top of the reader, and details in Inspector › Info.

### 6. CAS-safe editing (adopts `S01-R01-A01`, `S02-R01-A05`, `S02-R02-A01`; fixes `S02-R01-F01`, `S02-R02-F01`)
- **`editorSession` reducer states:** `idle → editing(base) → dirty → saving → saved | conflict(currentSha256)`.
- **The base is captured when editing starts.** Entering Edit stores an immutable `{baseSha256, baseContent}`:
  - for master, from `masterPlanState.diskSha256`;
  - for the brief, from `currentBriefSha256`.
- **Save always sends `expectedSha256 = baseSha256`,** never the live state value.
- **Drift banner:** when an SSE-driven refetch shows the on-disk SHA ≠ base, a non-blocking banner reads "This file changed on disk since you started editing", with [View diff (mine vs disk)] [Keep editing].
- **409 conflict sheet:** shows a diff of draft vs disk, with [Copy my draft] [Reload disk version] [Keep editing and rebase]. The last option sets a new base after showing the user the disk version. The draft is never discarded automatically.
- **Draft safety:**
  - Drafts persist to `sessionStorage['sf.draft.<projectId>.<slug>.<kind>']` (debounced), are restored on return, and are cleared on a successful save.
  - Navigation and `beforeunload` guards apply while dirty.
- **Editor features:** monospace textarea, Write | Split Preview, ⌘/Ctrl+S, and word and line counts. For the master plan there is a live checklist of the 7 required headings built from the imported `validateRequiredPlanHeadings`.

### 7. Action sheets and run previews (adopts `S02-R02-A09`; fixes `S02-R01-F04`)
- **Sheets:** Suggest, Review + rubric, Synthesize/Revise master, Approve & Split, Add note and New Task are Radix Dialog slide-overs. Agent chip pickers show provider and family dot. Notes are always optional. **Payloads match today's `runAction` calls byte for byte.**
- **Every run-launching sheet calls `POST /api/tasks/:slug/preview`** (debounced 200ms, `AbortController`). An instant client-side estimate is shown while it loads. The UI displays:
  - `totalPlannedRuns` with the `byAgent`/`byProvider` breakdown;
  - an explicit confirmation callout and a required acknowledgement checkbox when `requiresConfirmation` (`totalPlannedRuns > safety.confirmBatchAboveRuns`).
- **Preview contract fixes:**
  - New Task sends the sentinel slug `_new` when no slug has been typed (the route never uses the slug), so it can no longer produce `/api/tasks//preview`.
  - The route accepts an optional **`preset`**. When present it computes `resolveEffectiveConfig({ ...loadProjectConfig(repoRoot).raw, preset })` instead of the on-disk effective config.
  - `previewBatchCost` accepts an optional **`skipInitialSynthesis`**. When true for `action:'master'`, it omits the 2 synthesizer runs and counts only the review passes.
- **Approve sheet:** the approval checklist, a stale-brief acknowledgement toggle (only when `requiresStaleBriefAckForApprove`), and a rendering of `diffSinceLastVerified` in the new diff component.
- **Conflict sheet:** radio cards for "Keep mine", "Accept candidate" and "Synthesize merge", each with a one-line consequence, and a single Confirm. [Inspect diff] sets `doc=master&cmp=candidate&mode=diff`.

### 8. Inspector tabs and the Notes panel
- **Outline:** the primary doc's headings with ✓/✗ against `REQUIRED_PLAN_HEADINGS`. Clicking a heading jumps to it.
- **Findings:** a resolution summary bar (`100% adopted` or `N open`), a segmented filter (All | Open | Adopted | Rejected | Superseded), search, severity and source chips, and Jump buttons.
- **Notes** (adopts `S02-R01-A02`, `S02-R02-A11`): lists `records.notes` (`NOTE-01…NN`) with `global`/`scoped` badges, plus an inline composer that calls the new `addTaskNote()` (`POST /api/tasks/:slug/notes`). Adding a note never launches an agent.
- **Info:** full provenance (the same data as the header popover, laid out at full width).

### 9. Settings & Doctor (adopts `S02-R01-A03`, `S02-R02-A03`)
- **Doctor tab:** health cards per agent (callable ✓, provider + version, model + family, fallback badge, expiry warning when < 7 days, quota readout), host binaries (`git`, `ffmpeg`, `ffprobe`), and a Re-probe button. Each card has its own skeleton and the previous report stays visible while re-probing.
- **The visual editor edits `raw`, not `effective`:**
  - Inherited preset values appear as placeholders with an "Override" control and a "Reset to preset" action.
  - The preset selector changes only `preset`.
  - Saving preserves omitted slots as omitted.
- **Sections derived from `RawSmartFlowsConfigSchema`:**
  - **Agents:** provider, model, family, `effort`, `requireSubscriptionAuth`; add and remove.
  - **Fallbacks:** an ordered list per agent, with reorder controls.
  - **Planning:** `clarify` (enabled, agent); `suggestions` (agents, blind); `crossReview` (policy, reviews per suggestion, rubric); `synthesis` (agent, decomposer, `maxAutoRevisionsPerInvocation`, `allowAutoApproveForSplit`).
  - **Passes:** ordered `masterReviewPasses[]` with add, remove and reorder.
  - **Concurrency:** per-provider limits.
  - **Git & Safety:** `includeWorkingTreeInSnapshots`, `autoCommit`, `ignoreIntermediateArtifacts`, `stepTimeoutMinutes`, `batchPauseAfterMinutes`, `confirmBatchAboveRuns`.
- **Agent removal is guarded:** the UI lists every slot that references the agent (clarify, suggestions, synthesis, decomposer, explicit pass reviewers, fallbacks) and blocks removal until those references are reassigned.
- **JSON tab:** live parse validation with the line number and an "Unsaved changes" pill. **Switching to the visual editor is blocked while the JSON does not parse.** Server Zod 400 messages are shown verbatim.
- **`beforeunload` and navigation guard** while Settings has unsaved changes.

### 10. Design system and theming (adopts `S01-R01-A02`, `S02-R01-A06`, `S02-R02-A07`, `S02-R02-A08`)
- **Tokens** (`web/src/styles/tokens.css`): `:root` (light) and `.dark` define `--sf-*` hex/rgba variables, mapped through `@theme inline` to utilities: `bg-canvas`, `bg-surface`, `bg-surface-subtle`, `bg-glass`, `border-hairline`, `border-strong`, `text-fg`, `text-fg-secondary`, `text-fg-muted`, `accent`/`accent-fg`, `attention`, `danger`, `success`, `info`, `human` (purple), `diff-add-bg/fg/word`, `diff-del-bg/fg/word`, `code-bg`, `focus-ring`, `shadow-sm`, `shadow-sheet`.
  - **Light:** warm neutral canvas `#F5F5F7`, white surfaces, `rgba(0,0,0,.08)` hairlines, text `#1D1D1F` / `#515158` / **`#5C5C62`** (muted, raised from S02's `#6E6E73`, which measured 4.42:1), accent `#0071E3` with white text.
  - **Dark:** canvas `#0B0C10`, surface `#14161D`, subtle surface `#1C1F2A`, `rgba(255,255,255,.08)` hairlines, text `#F5F5F7` / `#B4B8C5` / `#8B90A0`. The **accent button background is `#2F6FEB` with white text** (≈4.57:1), replacing S02's 3.25:1 `#4F8BFF`. `#6EA3FF` is kept as the link-on-canvas accent.
  - All values are provisional. **The automated contrast test is the gate.**
- **`styles.css`:**
  - `@custom-variant dark (&:where(.dark, .dark *));`
  - `.markdown-body` rewritten on tokens: 68ch measure, line-height 1.68, an h1/h2/h3 scale with `text-wrap: balance`, hairline tables, the system font stack, a monospace stack, and a `tabular-nums` utility.
- **Motion:**
  - Durations of 150–240ms; `<MotionConfig reducedMotion="user" transition={{duration:0.18, ease:[0.2,0.8,0.2,1]}}>`.
  - Sheets use a spring `{stiffness:420, damping:38}`. Segmented controls slide a `layoutId` pill.
  - Colour and hover transitions are 150ms CSS. A global `prefers-reduced-motion: reduce` rule zeroes them.
- **Zero-flash boot:**
  - `web/public/theme-boot.js` is a **classic synchronous external script** referenced in `<head>` before CSS.
  - It reads `localStorage['sf.theme']` inside try/catch, validates against `light|dark|system` (anything else becomes `system`), resolves through `matchMedia('(prefers-color-scheme: dark)')`, and sets the `dark` class, `data-theme`, `data-theme-pref` and `style.colorScheme`.
  - It never reads the URL or any user content.
  - `index.html` drops `class="dark"` and the slate body classes, and adds `<meta name="color-scheme" content="light dark">` plus two media-scoped `theme-color` metas.
  - Keeping the script external is what allows `script-src 'self'` with no inline exception.
- **`useTheme()`** (`web/src/lib/theme.ts`):
  - `setPreference()` persists and applies the choice, suppressing transitions for one frame via `.sf-theme-switching`.
  - The `matchMedia('change')` listener is active only in `system` mode.
  - A `storage` event syncs the choice across tabs.
  - **ThemeSwitcher** is a Radix ToggleGroup (Sun Light | Moon Dark | Monitor System) with `aria-label`s and tooltips.
- **UI primitives** (`web/src/ui/*`): Button, SegmentedControl, Sheet, Dialog, Tooltip, Menu, Popover, Tabs, RadioCards, Collapsible, Switch, Toast, StatusPill, EmptyState, Kbd, CopyButton.

### 11. Server and engine adjustments (additive and backwards compatible)
1. **Atomic brief CAS** (adopts `S01-R01-A04`; fixes `S01-R01-F03`):
   - `SmartFlowsEngine.updateBrief(slug, markdown, opts?: {expectedSha256?: string})` checks `sha256FileIfExists(briefPath)` **inside `withTaskLock`**, mirroring `saveHumanMasterPlanEdit`.
   - A new exported `CasConflictError {currentSha256}` is thrown by both brief and master CAS.
   - `PUT /api/tasks/:slug/brief` maps `CasConflictError` to **409 `{ok:false, code:'CAS_CONFLICT', error, currentSha256}`** and other errors to 400. Omitting the field keeps today's behaviour, which preserves CLI compatibility.
   - The master route keeps its existing 409 behaviour and adds `code` and `currentSha256`.
2. **Error attribution:**
   - The async action catch broadcasts with the `projectId` from `getEngineForProject(...)` instead of `defaultProject.id`.
   - The Clarify `continuePlan` catch now **broadcasts a `task-updated` `badge:'ERROR'`** event for the resolved project as well as logging.
3. **Preview:** optional `preset` and `skipInitialSynthesis` (§7). `previewBatchCost` gains the optional `skipInitialSynthesis` parameter.
4. **Project removal:**
   - `DELETE /api/projects/:id` refuses the startup `defaultProject.id` (409 with a clear message).
   - It evicts the cached engine with `engines.delete(id)`.
5. **Static serving hardening** (fixes `S02-R01-F03`):
   - **Containment:** `const rel = path.relative(staticDir, candidate)`; reject when `rel.startsWith('..') || path.isAbsolute(rel)`.
   - **404 instead of SPA fallback** for a missing `/assets/*` file or for any missing path with a file extension. The `index.html` fallback applies only to extensionless paths.
   - **Caching:** `Cache-Control: no-cache` for `index.html` and `/theme-boot.js`; `public, max-age=31536000, immutable` **only for files that exist under `staticDir/assets/`**.
   - **MIME types** added: `.woff2`, `.png`, `.ico`, `.map`, `.webmanifest`, `.txt`.
   - **SPA (non-`/api/*`) response headers:**
     - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`
     - `X-Content-Type-Options: nosniff`
     - `Referrer-Policy: no-referrer`
   - `style-src 'unsafe-inline'` is needed for Motion, Radix and Shiki inline style attributes. `connect-src 'self'` covers same-origin SSE.
6. **Type sharing** (fixes `S01-R01-F04`):
   - New zero-import `src/schemas/wireTypes.ts` with `TaskLifecycleBadge` (moved; `state.ts` re-exports it) and `LiveEventWire` / `WireCliEvent` (structural; `event: { type: string; [k: string]: unknown }`).
   - `src/schemas/wireTypes.test.ts` holds compile-time parity assertions:
     - `SmartFlowsLiveEvent & {projectId: string}` is assignable to `LiveEventWire`;
     - the re-exported badge union is identical.
   - These are checked by the root `tsc`.

### 12. File layout (representative)
```
web/index.html                      (external boot script, color-scheme metas, no hard-coded theme)
web/public/theme-boot.js            (only shipped public script; no tests in public/)
web/tsconfig.json                   (+ "types": ["vite/client"], exclude src/**/*.test.ts)
web/tsconfig.test.json              (extends web, + node types, includes src/**/*.test.ts)
web/src/main.tsx, App.tsx           (bootstrap → router → <AppShell/>)
web/src/lib/{router,bootstrap,theme,cn,format}.ts
web/src/state/{liveEvents,projectData,taskDetail,session}.ts
web/src/model/{taskPresentation,approvalChecklist,docCatalog,findings,editorSession,diffModel}.ts
web/src/ui/*.tsx
web/src/app/{AppShell,TopBar,Sidebar,RepoSwitcher,RunsDock,SignInSheet}.tsx
web/src/features/home/{HomeView,NewTaskSheet,RegisterRepoSheet}.tsx
web/src/features/workbench/{TaskWorkspace,LifecycleStepper,NextActionCard,DocumentBar,ReaderCanvas,
  MarkdownReader,CodeBlock,DiffView,MarkdownEditor,TaskDagView,ConflictSheet,ProvenancePopover,
  inspector/{Outline,Findings,Notes,Info},sheets/*}.tsx
web/src/features/runs/{RunsPanel,RunCard,EventStream}.tsx
web/src/features/clarify/ClarifySheet.tsx
web/src/features/settings/{SettingsView,DoctorTab,AgentsTab,PlanningTab,PassesTab,SafetyTab,JsonTab}.tsx
src/schemas/wireTypes.ts (+ .test.ts)
```
`web/src/screens/*` and `components/MarkdownAndDiff.tsx` are deleted once their logic has moved.

- `package.json` `typecheck` becomes `tsc --noEmit && tsc --noEmit -p web/tsconfig.json && tsc --noEmit -p web/tsconfig.test.json`.
- `vitest.config.ts` `include` becomes `['src/**/*.test.ts', 'web/src/**/*.test.ts']` (node environment).

### 13. Implementation waves (dependency order)
1. **Wave 0, shared contract:**
   - `wireTypes.ts` and its parity test; the tsconfig split; the vitest include.
   - `CasConflictError` and brief CAS; the preview options; the broadcast fixes; the delete guard; static hardening and headers.
   - All of these with server tests.
2. **Wave 1, foundation:** tokens and the contrast test, the dark variant, `theme-boot.js` and its vm test, `useTheme`, UI primitives, router and bootstrap, the state stores, the `model/*` modules and their tests.
3. **Wave 2, shell:** AppShell, TopBar, Sidebar and its rail, RepoSwitcher with remove, Home, the New Task and Register sheets, the SignIn sheet with 401 handling, and the Runs Dock.
4. **Wave 3, workbench:** DocumentBar, Reader, Compare, Diff, Edit with the CAS session, TaskDagView, the Inspector tabs including Notes, the action, Approve and Conflict sheets, and Clarify.
5. **Wave 4, Settings and hardening:** the Settings tabs on raw config, an accessibility pass, the bundle budget check, the static guard tests, and deletion of the old screens.

---

## Edge Cases & Failure Modes

### Routing and auth
- **`#token=` URL:** it matches only as a non-`#/` anchored hash. It is replaced with `#/` before login and never stays in history. A route containing `token=` (for example `?h=token=rotation`) is left alone.
- **Non-hex custom server token (≥32 characters):** accepted by the bootstrap regex.
- **Deep link while unauthenticated:** the route is stashed in memory and restored after login.
- **Unknown project, slug or doc key:** falls back to the nearest valid level (project Home, then the default project) with an info toast. Invalid `doc`/`cmp` values fall back to catalog defaults. A task-detail 404 navigates to Home with a notice.
- **Registered repo path missing:** the sidebar shows an "Unavailable" state with Re-register and Remove actions.
- **Removing the active repo:** navigates to another repo's Home and clears task state. Removing the last repo or the startup repo is disabled in the UI and refused by the server.
- **401 mid-session** (daemon restart or token rotation): the SignIn sheet appears over the intact workspace, drafts survive in memory and in `sessionStorage`, and SSE restarts after re-login.

### Live data
- **SSE drop or server restart:** the status dot turns amber ("Reconnecting…"). On `connected`, everything is fully rehydrated. A CLOSED stream gets a session probe, then either re-auth or a backoff reconnect.
- **Event floods** (thinking deltas from 4 or more agents): rAF batching, a 250-event cap per run, memoized rows, and long-text clamps with "Show more".
- **Smart scroll-lock:**
  - Auto-scroll only while the view is within 32–48px of the bottom. Otherwise a "↓ N new events / Jump to latest" pill appears.
  - Expanding a row never causes an auto-scroll jump.
- **Cancel racing with completion:** `{cancelled:false}` shows "Run already finished". The button is disabled while the request is in flight.
- **Events from a non-active project:** stored, shown only as a "+N elsewhere" count, and never trigger a refetch of the active project.
- **Rapid task or repo switching:** superseded requests are aborted and sequence-guarded commits mean an old response can never overwrite the current view or its `diskSha256`.

### Workbench and CAS
- **Agent or IDE writes master or brief during an edit:**
  - The drift banner appears.
  - Save sends the start-of-edit base and gets a 409.
  - The conflict sheet opens with the draft preserved.
  - Concurrent brief saves are serialized by `withTaskLock`, so there is no TOCTOU window.
- **Leaving with an unsaved draft:** a confirm dialog appears and the draft is restored from `sessionStorage` on return.
- **Master missing:** the Master tab and history are hidden, the next action is "Synthesize", and Jump is disabled with a tooltip.
- **`targetHeading` absent after an edit:** a toast offers the closest match or says "not present".
- **Duplicate headings:** ids get suffixes, the jump targets the first match and the Outline lists all of them.
- **Two panes with the same headings:** lookups are scoped to each container.
- **Very large diffs:** word marks are off above 500 changed lines, computation is deferred, unchanged runs collapse, and Markdown rendering is memoized by content hash.
- **Overlapping gates:** CONFLICT, then Clarify, then RUNNING, then the badge's own CTA. The other gates appear as chips.
- **Stale brief on MASTER_VERIFIED:** the CTA stays "Approve & split", and the checklist requires the acknowledgement.
- **Approve disabled:** every unmet checklist item has a reason and a fix link.
- **Double submits:** the primary button stays busy until the request resolves. A queued action shows a toast and opens the dock.
- **`badge:'ERROR'` events,** including Clarify continue-planning failures: an error toast for the correct project.
- **No suggestions, reviews, findings, notes or DAG yet:** each shows a purposeful empty state with the relevant CTA.

### Previews
- **New Task before a slug is typed:** uses the `_new` sentinel, so it never 404s. Changing the preset re-previews with `preset`.
- **Master "Re-run passes only":** `skipInitialSynthesis` gives an exact count.
- **Preview request fails:** the client estimate is shown, labelled "estimate". Launching is still allowed, behind the confirmation threshold check computed client-side.

### Theme
- **`localStorage` throws:** both the boot script and the hook keep the preference in memory only, defaulting to `system`.
- **Corrupt stored value:** treated as `system` and overwritten on the next explicit choice.
- **OS theme change while on an explicit Light or Dark preference:** ignored.
- **Multiple tabs:** a `storage` event syncs them.
- **Flicker during a switch:** suppressed for one frame. Shiki needs no re-highlight because colours are CSS variables.

### Static serving
- **Stale tab requesting an old `/assets/x.js`:** returns 404, so `index.html` is never cached as immutable.
- **Path traversal:** `path.relative` containment rejects it.
- **Missing `/theme-boot.js` in dev:** Vite serves it from `public/`. In production it is served with `no-cache`.

### Settings
- **Invalid JSON:** inline error with the line number. Save and the switch to the visual editor are both disabled.
- **Removing a referenced agent:** blocked, with the list of slots that reference it.
- **Preset change:** only `preset` is written, and inherited values update.
- **Slow Doctor probe:** skeleton per card, with the previous report kept visible.

---

## Security & Policy Guardrails

- **Session model untouched:** no changes to `src/server/security.ts`, the cookie attributes, the Host/Origin guard or `/api/session`. Every new route behaviour sits behind the existing middleware.
- **The token is never persisted** (`localStorage`, `sessionStorage`, routes, query strings) or logged. It is scrubbed with `replaceState` before the router mounts or any other network side effect runs, and it is matched only by the anchored, non-`#/` regex.
- **Client persistence allowlist:** `localStorage['sf.theme']` and `sessionStorage['sf.draft.*']` only. Drafts are per-tab and same-origin, and cleared on save.
- **No telemetry, CDNs, remote fonts or remote assets.** Everything is bundled into `dist/web`, and the system font stack is used.
- **Untrusted agent-authored Markdown:**
  - Rendered by react-markdown with **no `rehype-raw`**.
  - The link `urlTransform` allows only `http:`, `https:`, `mailto:` and relative or `#` links; `javascript:`, `data:` and `vbscript:` links are blocked.
  - External links get `target="_blank" rel="noopener noreferrer"`.
  - **Remote images:** a custom `img` component renders a "Remote image blocked" placeholder showing the URL and never creates an `<img>` for non-same-origin or non-`data:` sources. The CSP `img-src 'self' data:` backs this up.
- **No HTML injection sinks:** Shiki goes through `codeToTokens` to React spans. **No `dangerouslySetInnerHTML` anywhere in `web/src`**, enforced by a test.
- **CSP and headers on SPA responses** (§11.5). The external `theme-boot.js` keeps `script-src 'self'` strict. The boot script only touches `localStorage`, `matchMedia` and `<html>` attributes.
- **Static serving:** `path.relative` containment, 404 for missing assets, `immutable` only on resolved hashed assets.
- **Mutation shapes unchanged:** same endpoints, same JSON, same-origin `credentials:'same-origin'`. Brief `expectedSha256`, preview `preset`/`skipInitialSynthesis` and the `CasConflictError` fields are all optional and additive. Route parameters are never used as client file paths, and the server keeps `sanitizeSlug`.
- **Destructive or expensive actions need explicit confirmation:** Cancel run, Keep mine, Accept candidate, Remove repo, archive (with Undo), and any batch with `requiresConfirmation` (acknowledgement checkbox). **Nothing auto-launches agent runs.** Adding a note never starts a run.
- **TypeScript boundary:**
  - `web/tsconfig.json` sets `"types": ["vite/client"]`, so `node:*` imports fail typecheck.
  - Web code may value-import only `src/engine/headings.ts` and type-import only `src/schemas/wireTypes.ts`. Both rules are enforced by a static guard test.
- **Supply chain:**
  - Exact-pinned MIT devDependencies (Radix, `motion`, `shiki`), lockfile in the same commit, no postinstall scripts.
  - Published `dependencies` unchanged.
  - No test files under `web/public/`, so nothing test-related ships in `dist/web/` or the npm tarball.

---

## Verification Strategy

### Gate: `pnpm typecheck && pnpm test && pnpm build` passes cleanly
- `typecheck` runs the root, `web/tsconfig.json` (no Node types) and `web/tsconfig.test.json`.
- `vitest.config.ts` includes `web/src/**/*.test.ts`. **No test lives in `web/public/`** (fixes `S01-R01-F02`).

### Unit tests (pure, node environment)
- **`web/src/lib/router.test.ts`:**
  - parse/format round-trip for every route shape;
  - encoded slugs and headings containing spaces, `&` and `#`;
  - malformed hashes return `null`;
  - the `/inbox` alias.
- **`web/src/lib/bootstrap.test.ts`** for `isBootstrapTokenHash`:
  - `#token=<64 hex>` matches;
  - `#token=<32+ non-hex>` matches;
  - `#/p/x/t/y?h=token=1` does not match;
  - `#token=short`, `#token=a&x=1` and `#foo=token=…` do not match.
- **`web/src/lib/theme.test.ts`:** the `resolveTheme(pref, systemDark)` truth table; invalid or absent storage falls back to `system`; throwing storage is handled.
- **`web/src/lib/themeBoot.test.ts`:** reads `web/public/theme-boot.js` with `node:fs` and runs it in **`node:vm`** with stubbed `localStorage`/`matchMedia`/`document.documentElement`. Asserts the `dark` class, `colorScheme` and `data-theme` for all six pref × OS combinations, plus throwing storage and a corrupt value.
- **`web/src/styles/tokens.test.ts`, the automated WCAG contrast check:**
  - Parses the `:root` and `.dark` blocks of `tokens.css`.
  - Asserts **≥ 4.5:1** for fg, fg-secondary and fg-muted on canvas, surface and surface-subtle; accent-fg on accent; diff-add/del fg on bg; badge text on badge bg; code on code-bg.
  - Asserts **≥ 3:1** for focus-ring on canvas and surface, and for border-strong.
- **`web/src/model/taskPresentation.test.ts`:**
  - every badge maps to a label, tone and stage (the exhaustive `Record` also fails typecheck);
  - `deriveNextAction` precedence: CONFLICT beats Clarify, Clarify beats RUNNING;
  - the master and no-master branches;
  - `canSplit` after APPROVED;
  - the stale-brief chip overlay.
- **`approvalChecklist.test.ts`:** each unmet condition produces a reason and a fix target.
- **`docCatalog.test.ts`:** groups, the archived group, master versions, defaults, candidate presence and the quick-compare presets.
- **`findings.test.ts`:** filter and search parity with current logic.
- **`editorSession.test.ts`:**
  - the base is captured at edit start and **stays unchanged when a refetch brings a new disk SHA**;
  - drift raises the banner;
  - save sends the base SHA;
  - a 409 moves to `conflict` with the draft kept;
  - a successful save clears the `sessionStorage` key.
- **`diffModel.test.ts`:** split and unified alignment; word marks on at 500 changed lines and off at 501; unchanged-run collapsing.
- **`headingAnchors.test.ts`:** numbered headings (`## 3. Proposed Architecture …`) match their un-numbered `targetHeading` through the imported `normalizeHeadingTitle`/`findMatchingMasterHeading`; duplicate suffixing; h1–h4 coverage.
- **`liveEvents.test.ts`:**
  - the reducer for started, cli-event and finished events;
  - the 250-event cap;
  - non-active-project filtering and the "+N elsewhere" count;
  - unknown-run placeholders and the rehydrate merge;
  - rAF batching (one notify per frame with a fake rAF);
  - 250ms refetch coalescing with fake timers;
  - CLOSED-state handling.
- **`taskDetail.test.ts`:** an out-of-order response (A resolves after B) is discarded; abort is called on slug change.
- **`settingsModel.test.ts`:**
  - a raw-config round trip keeps omitted slots omitted;
  - preset change writes only `preset`;
  - agent-removal reference detection;
  - the JSON-to-visual switch is blocked on invalid JSON.

### Server and engine tests (`src/server/server.test.ts`, `src/engine/engine.test.ts`, extended)
- Brief PUT:
  - a stale `expectedSha256` returns **409** with `code:'CAS_CONFLICT'` and `currentSha256`;
  - a matching SHA returns 200;
  - an omitted SHA returns 200 (backwards compatible).
- Two concurrent brief PUTs with the same base: exactly one succeeds. This proves the check runs under `withTaskLock`.
- Preview:
  - slug `_new` returns 200;
  - `preset:'plan-deep'` changes the review count against a `plan-standard` repo;
  - `action:'master', skipInitialSynthesis:true` equals the full count minus 2.
- An async action error from a non-default project broadcasts that project's `projectId`.
- A Clarify `continuePlan` failure broadcasts `badge:'ERROR'`.
- `DELETE /api/projects/<defaultId>` returns 409. Deleting another project removes it and evicts the cached engine.
- Static serving:
  - `GET /` has the CSP, `nosniff`, `Referrer-Policy` and `no-cache` headers;
  - `/theme-boot.js` is served `no-cache`;
  - an existing `/assets/x.js` is served `immutable` with JS MIME;
  - a **missing `/assets/old.js` returns 404**, not `index.html`;
  - a missing `/foo.png` returns 404;
  - `/deep/route` falls back to `index.html`;
  - `/../etc/passwd`-style traversal does not escape `staticDir`;
  - the `.woff2` MIME type is correct.
- `/api/*` responses carry no SPA CSP. **All existing security assertions pass unchanged.**
- `src/schemas/wireTypes.test.ts`: the compile-time parity assertions.

### Static guard tests (`web/src/guards.test.ts`)
- Grep `web/src` (excluding tests) and fail on any of:
  - `dangerouslySetInnerHTML`;
  - `from 'node:`;
  - value imports from `src/engine/` other than `headings`;
  - type imports from `src/engine/state` or `src/engine/workflows`;
  - `localStorage.setItem(` with a key other than `sf.theme`;
  - `rehype-raw`.
- Assert that `web/public/` contains no `*.test.*` files.

### Build and bundle
- After `pnpm build`, a script or test checks that:
  - `dist/web/theme-boot.js` exists;
  - `dist/web` contains no test files;
  - Shiki and its grammars are in separate lazy chunks;
  - **initial JS is ≤ 300 KB gzip**.
- Record the chunk sizes in the PR description.

### Manual end-to-end QA (both themes, at 1440 / 1280 / 1024px, smoke check at 800px)
1. **Bootstrap:** run `pnpm smartflows serve` and open the bootstrap URL. The cookie is set, the hash becomes `#/`, the token is not in history (check Back and DevTools), and a deep link containing `h=token=x` survives a reload.
2. **Theme:** with storage cleared, the UI follows the OS. A hard reload with 6× CPU throttle shows no flash. In System mode an OS toggle follows live; with an explicit preference it is ignored. Two tabs stay in sync. Reduced motion disables sheet and pill animation.
3. **New Task:** preset, 3 agents, the preview appears before a slug is typed, and the confirmation callout shows above the threshold. Then Clarify sheet → "Save & continue". The dock opens in place, streaming works, scrolling up raises the scroll-lock pill, one run is cancelled, and "All repos" hydrates runs from other repos.
4. **Workbench:**
   - Quick-compare S01 vs S02.
   - Diff Master v1 vs current in unified and split, then a >500-line diff showing the fallback notice.
   - Click a ledger finding twice and see it re-scroll both times.
   - Check that the Task DAG waves render.
   - Add a Note without starting a run.
   - Copy a deep link into a new tab and get the same view.
5. **CAS:** start editing master, then write `02-master-plan.md` externally. The drift banner appears, Save returns 409, the draft is preserved, and the conflict sheet works. Repeat for the brief. Reload mid-edit and the draft is restored.
6. **Gates:** exercise CONFLICT with Keep, Accept and Merge. Archive and restore a suggestion with Undo. Check the blindness warning. Approve with a stale-brief acknowledgement and confirm the checklist explains the disabled states.
7. **Settings:**
   - Edit fallbacks, effort, planning, concurrency and safety in the visual editor, save, and check `smartflows.json` contains only explicit overrides.
   - Invalid JSON blocks the switch to the visual editor.
   - Removing a referenced agent is blocked.
   - Removing the startup repo is disabled.
8. **Security regression:**
   - `curl -H 'Origin: http://evil.test' -X POST …/api/tasks` returns 403.
   - A bad `Host` header returns 403.
   - `![x](http://example.com/p.png)` in a suggestion shows the placeholder and makes no network request.
   - A stale asset URL returns 404.
9. **Accessibility:**
   - Keyboard-only pass through the shell, sheets (focus trap, Esc, focus return), DocumentBar pickers, segmented controls and Clarify radios.
   - axe/Lighthouse accessibility ≥ 95 in both themes.

---

## Explicit Non-Goals

- **No engine semantics changes.** Blind snapshots, cross-family pairing, `LedgerVerifier`, `masterReviewPasses[]` provenance, state evaluation logic, lifecycle badges and artifact schemas stay the same. The only engine and schema changes are:
  - optional brief CAS inside `updateBrief`;
  - `CasConflictError`;
  - optional `skipInitialSynthesis` in `previewBatchCost`;
  - moving `TaskLifecycleBadge` into `wireTypes.ts` with a re-export.
- **No new REST read endpoints,** pagination, server-side search or WebSocket transport. SSE plus the existing payloads are enough.
- **No changes to the auth, session or CSRF design** or to `src/server/security.ts`.
- **No CAS on `PUT /api/config`** in this task. `smartflows.json` has no task lock, and switching Settings to edit the raw config removes the preset-freezing risk. A locked config CAS can follow later.
- **No mobile-phone polish.** Below 1024px gets basic functional degradation only. No PWA, offline mode or native packaging.
- **No WYSIWYG or CodeMirror/Monaco editor.** Editing stays a monospace textarea with preview and CAS.
- **No router library,** CSS-in-JS, or dependencies beyond Radix, `motion` and `shiki`. No `hast-util-to-jsx-runtime`.
- **No command palette,** custom keymaps, user themes or accent pickers beyond Light, Dark and System.
- **No bundled web fonts.** The system font stack is used.
- **No i18n,** telemetry, analytics or remote error reporting.
- **No Playwright or visual-regression infrastructure.** Verification is unit, server and static-guard tests plus the manual QA script above.
- **No Phase-3 autonomous execution or PR-merge UI.**

---

## Adoption Traceability

| ID | Resolution | Where integrated |
|---|---|---|
| `S02-R01-A01` | Adopted | Arch §4 (AbortController and sequence guards, draft-preserving 401 re-auth) |
| `S02-R01-A02` | Adopted | Arch §5 (TaskDagView), §8 (Notes tab) |
| `S02-R01-A03` | Adopted | Arch §9 (full visual Settings coverage), §3 (`#/p/:projectId/settings`), §2/§11.4 (repo removal with default guard) |
| `S02-R01-A04` | Adopted | Arch §5 (500-line word-diff cutoff, quick-compare presets), §4 (`docCatalog` presets) |
| `S02-R01-A05` | Adopted | Arch §6 (base capture at edit start, drafts), §11.1 (brief CAS) |
| `S02-R01-A06` | Adopted | Arch §10 (external `theme-boot.js`), §11.5 (CSP), Verification (contrast and vm tests) |
| `S02-R01-A07` | Adopted with refinement | Arch §3 (anchored, `#/`-excluded regex, broadened from hex-only per `S01-R01-F09`), §4 (rAF `useSyncExternalStore` store) |
| `S02-R01-F01` | Fixed | Arch §6, §11.1; Verification (`editorSession` and brief CAS tests) |
| `S02-R01-F02` | Fixed | Arch §3 (`isBootstrapTokenHash`); Verification (bootstrap tests) |
| `S02-R01-F03` | Fixed | Arch §10, §11.5; Security; Verification (static and header tests) |
| `S02-R01-F04` | Fixed | Arch §7 (`_new` sentinel, `preset`, `skipInitialSynthesis`), §11.3; Verification (preview tests) |
| `S01-R01-A01` | Adopted | Arch §6 (base SHA, SSE drift banner, `sessionStorage`) |
| `S01-R01-A02` | Adopted | Arch §10, §11.5; Verification (contrast and no-sink guard tests) |
| `S01-R01-A03` | Adopted | Arch §4 (single EventSource, rAF batching, 250ms coalescing, reconnect rehydrate) |
| `S01-R01-A04` | Adopted | Arch §11.1 (atomic, inside `withTaskLock`), §11.2 (`projectId` fix) |
| `S01-R01-A05` | Adopted | Arch §5 (direct `headings.ts` import, duplicate suffixing, nonce jump) |
| `S01-R01-A06` | Adopted | Arch §1 (`codeToTokens` dual-theme), §5 (large-diff cutoff) |
| `S01-R01-A07` | Adopted | Arch §4 (AbortController), §5 (DAG), §8 (Notes), §2 (repo removal), §9 (Settings parity) |
| `S01-R01-F01` | Fixed | Arch §1 (`codeToTokens`, no `hast-util-to-jsx-runtime`); Non-Goals |
| `S01-R01-F02` | Fixed | Arch §12 (test in `web/src/lib/themeBoot.test.ts`, tsconfig split); Verification (guard: no tests in `public/`) |
| `S01-R01-F03` | Fixed | Arch §11.1 (CAS inside `withTaskLock`); Verification (concurrent PUT test) |
| `S01-R01-F04` | Fixed | Arch §11.6 (`src/schemas/wireTypes.ts` with parity test); Security (TypeScript boundary) |
| `S01-R01-F05` | Fixed | Arch §4 (abort plus sequence); Verification (`taskDetail.test.ts`) |
| `S02-R02-A01` | Adopted | Arch §6, §11.1 |
| `S02-R02-A02` | Adopted | Arch §3 |
| `S02-R02-A03` | Adopted | Arch §3 (`#/p/:projectId/settings`, `#/p/:projectId/runs`), §9 |
| `S02-R02-A04` | Adopted | Arch §4 |
| `S02-R02-A05` | Adopted with refinement | Arch §4 (exhaustive `Record` via type-only import from the zero-Node `wireTypes.ts`, which reconciles with `S01-R01-F04`; explicit precedence) |
| `S02-R02-A06` | Adopted | Arch §4 (`approvalChecklist.ts`), §7 (Approve sheet) |
| `S02-R02-A07` | Adopted | Verification (`tokens.test.ts`, `themeBoot.test.ts` with `node:vm`) |
| `S02-R02-A08` | Adopted | Arch §10, §11.5; Security (remote-image placeholder) |
| `S02-R02-A09` | Adopted | Arch §7 (server preview and `requiresConfirmation` callout on every run-launching sheet) |
| `S02-R02-A10` | Adopted | Arch §5 (500-line cutoff), §4 (250-event cap per run) |
| `S02-R02-A11` | Adopted | Arch §8 (Notes tab and composer), §2 (`removeProject`, disabled for the last or startup repo) |
| `S02-R02-A12` | Adopted | Arch §4 (rAF store, coalescing, non-active-project filtering) |
| `S02-R02-F01` | Fixed | Arch §6; Verification (base stays unchanged when a refetch brings a new SHA) |
