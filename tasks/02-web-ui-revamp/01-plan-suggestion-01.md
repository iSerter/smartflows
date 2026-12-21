# S01 — Web UI Revamp: Task-Centric Workspace Shell, Semantic Dual-Theme Tokens, Calm Next-Action UX

**Summary.** Replace the five screens that are switched by local state (`web/src/App.tsx`) with one **workspace shell**. It has a glass top bar, a project/task sidebar, a task-centric main area, a Clarify sheet, and a dockable Live Runs panel. Views are reachable through **hash deep links** that coexist safely with the `#token=` bootstrap. Everything sits on a **CSS-variable semantic token system** with Light, Dark and System themes and a blocking boot script so there is no flash on load. The work is frontend-first. The `src/server/` changes are small, additive, and covered by tests: a correct project ID on error broadcasts, optional CAS on brief saves, static MIME types and security headers. The decisions from `00-clarifications.md` are fixed: unified shell with hash routing; a small curated set of dependencies (Radix, Motion, Shiki); polished at ≥1024px and basic below that; System as the default theme.

---

## 1. Problem & Constraints

### What is wrong today (observed in code)
- **Navigation is numbered developer chrome.** `App.tsx:211-278` renders "1. Inbox & Projects … 5. Settings & Doctor" tabs. Workbench and Clarify are disabled until a task is picked. There is no URL state, so a reload always lands on the Inbox.
- **Raw state leaks into primary surfaces.** `StatusBadge` (`web/src/components/MarkdownAndDiff.tsx:132`) prints enum strings like `HUMAN_EDITED_DIFF_READY`. The Inbox row shows `diskSha256.slice(0,8)` (`InboxScreen.tsx:443`). The Workbench header packs counts, heading and ledger checks, and pass provenance into one line of text (`WorkbenchScreen.tsx:329-374`).
- **There is no single next action.** The Workbench header shows four to five equally weighted buttons, plus conditional banners and four stacked inline "drawers" (`WorkbenchScreen.tsx:496-817`).
- **Document navigation is two `<select>`s** labelled `Left: …` / `Right: …` (`WorkbenchScreen.tsx:848-875`), built from a flat list of 20+ options.
- **Dark only, hard-coded.** `web/index.html:2` sets `class="dark"`, the body uses `bg-slate-950`, and `styles.css` hard-codes hex colours for Markdown. Tailwind v4 is never told to use a class-based `dark` variant, so the `.dark` class does nothing today.
- **Latent correctness bugs the revamp must not carry over:**
  1. **Master-plan CAS is defeated during editing.** `handleSaveEditor` reads `state.masterPlanState.diskSha256` at *save* time (`WorkbenchScreen.tsx:298`). Any SSE-triggered `load()` during an edit refreshes that SHA, so the human silently overwrites an agent write. The base SHA has to be captured when editing *starts*.
  2. **Brief edits have no CAS at all** (`saveTaskBrief`, `PUT /api/tasks/:slug/brief`).
  3. **The SSE effect is torn down and recreated on every project switch** (`App.tsx:70-134`, deps include `activeProjectId`). It applies events from *all* projects to `liveRuns` and refetches on every `task-updated` from any task.
  4. **Async action errors are broadcast with `defaultProject.id`** (`src/server/app.ts:591`), so failures in non-default projects are attributed to the wrong project.
  5. **Jumping to a heading twice does nothing** (`MarkdownViewer` effect deps `[targetSlug, markdown]`). Duplicate headings produce duplicate DOM ids.
  6. **Queued actions yank the user to the Live Run screen** (`runAction` → `onOpenLiveRuns()`), which breaks spatial continuity.
  7. `POST /api/tasks/:slug/notes` exists on the server, but `web/src/api.ts` has no client for it, so there is no "add note" UX.

### Constraints
- Stack: React 19, Vite 6, Tailwind v4 (`@tailwindcss/vite`), lucide-react, react-markdown + remark-gfm, `diff`. Allowed additions: **Radix primitives, Motion, Shiki**, pinned and added as **devDependencies**, because the SPA is bundled into `dist/web`.
- Hash routing must not collide with `#token=` bootstrap (`api.ts:63-76`, bootstrap URL built at `src/server/app.ts:743` as `/#token=…`).
- Desktop first (≥1024px fully polished). Below 1024px: the sidebar becomes an overlay, the inspector collapses, and split diff falls back to unified.
- Default theme is **System**. The preference is stored in `localStorage` and applied before first paint.
- `pnpm typecheck && pnpm test && pnpm build` must pass. The security invariants stay: `HttpOnly; SameSite=Strict` cookie, the Host/Origin guard, and token only in the URL fragment.
- All capabilities stay reachable: repo switch/register, task creation with preset, 2–4+ agents and run preview, live SSE with cancel, the full Workbench (read, compare, diff, CAS edit, staleBrief, blindness, archive, 3-way conflict, ledger explorer, unbounded actions with notes), the Clarify gate, and Settings (Doctor, form, raw JSON).

---

## 2. Existing Repo Primitives to Reuse

| Primitive | Location | Reuse |
|---|---|---|
| `apiFetch`, all REST clients, `bootstrapSessionFromUrlHash`, `loginWithToken` | `web/src/api.ts` | Keep as the only transport. Add `addTaskNote()` (server route already exists at `app.ts:437`) and an optional `expectedSha256` on `saveTaskBrief`. Tighten the hash check (see §3.2). |
| `FullTaskDetail` payload | `GET /api/tasks/:slug` (`app.ts:306-402`) | Already returns every document, record, manifest and state the Workbench needs. **No new read endpoints.** |
| `EvaluatedTaskState` (badge, `canApproveDirectly`, `requiresStaleBriefAckForApprove`, `canSplit`, `masterPlanState.*`, `passStatuses`, `inFlightRuns`, `nextRunStep`, `staleArtifactIds`, `activeRequiredFindings`) | `src/engine/state.ts:52-86` | The single source of truth for the lifecycle stepper, the next-action card and the approval checklist. The UI derives presentation from this and does **not** re-implement gating logic. |
| `TaskLifecycleBadge` union | `src/engine/state.ts:30-40` | Imported as a type into `web/src/model/taskPresentation.ts`, with an exhaustive `Record<TaskLifecycleBadge, …>` so a new badge breaks typecheck. |
| `normalizeHeadingTitle`, `parseMarkdownHeadings`, `REQUIRED_PLAN_HEADINGS` | `src/engine/headings.ts` (pure, no Node imports) | Imported directly by the web bundle for the Outline panel, heading anchors and ledger `targetHeading` matching, so client matching equals server `findMatchingMasterHeading` semantics. This replaces the duplicated `slugifyHeadingId`. |
| `SmartFlowsLiveEvent` union | `src/engine/workflows.ts:103-137` | Type-imported for a typed SSE reducer instead of `any`. |
| Live-run summary cache (250-event cap) and `GET /api/runs` | `src/server/app.ts:84-126, 602-610` | Hydrates the Runs dock on load and on SSE reconnect. |
| `diffLines` (`diff` pkg), `LineDiffViewer` logic | `MarkdownAndDiff.tsx:82-130` | Basis for the new unified diff. Add `diffWordsWithSpace` for intra-line highlights in split mode. |
| `MarkdownViewer` (react-markdown + remark-gfm, no raw HTML) | `MarkdownAndDiff.tsx:29-80` | Becomes `MarkdownReader`, keeping the safe default (no `rehype-raw`, default `urlTransform`). |
| Existing screen logic (doc catalog, combined findings, drawer payloads, preset run estimate, config form mutations) | `web/src/screens/*.tsx` | Moved into pure `model/` functions plus feature components. Payload shapes sent to `triggerTaskAction` stay **byte-identical**. |
| Security middleware and test harness | `src/server/security.ts`, `src/server/server.test.ts` | Unchanged. Extended with new assertions only. |
| `previewBatchApi` (`/api/tasks/:slug/preview`) | `api.ts:153` / `app.ts:481` | Gives live run-count previews in the New Task and action sheets, replacing the client-side estimate in `InboxScreen.tsx:53-63`. |

---

## 3. Proposed Architecture & Data Flow

### 3.1 Information architecture (workspace shell)

```
┌ TopBar (glass, sticky) ───────────────────────────────────────────────────────┐
│ ◉ SmartFlows  [Project ▾]        ● 2 need you        ⟳ Runs (3)  ◐ ☀/☾/⌘  ⚙  │
├ Sidebar (260px) ─┬ Task Workspace ────────────────────────────────┬ Inspector ┤
│ + New task       │ 02-web-ui-revamp                                │ Outline   │
│ NEEDS YOU        │ Brief ─ Clarify ─ Plans ─ Reviews ─ Master ─ ✓  │ Findings  │
│  • 02-web-ui…  ◐ │ ┌ Next: "Answer 4 questions"  [Answer →] ┐ ⋯  │ Info      │
│ IN PROGRESS      │ ├ Doc rail ┬ Reader  [Read|Compare|Diff|Edit] ┤ (SHA,     │
│  • 03-auth… ⟳    │ │ Brief    │                                  │  models,  │
│ DONE             │ │ Plans S01│      65–75ch Markdown            │  passes,  │
│  • 01-smart… ✓   │ │ Reviews  │                                  │  tokens)  │
│                  │ │ Master v3│                                  │           │
├──────────────────┴─┴──────────┴──────────────────────────────────┴───────────┤
│ Runs Dock (collapsible, resizable; scoped to current task, "All" toggle)      │
└───────────────────────────────────────────────────────────────────────────────┘
```

- **Home** (`#/p/:projectId`, no task selected) replaces the Inbox. It shows "Needs you" cards (one CTA each), recent activity and an empty state with "Create your first task". Repo registration and New Task open as **sheets** (Radix Dialog with a slide-over Motion transition).
- **Task Workspace** (`#/p/:projectId/t/:slug`):
  - **LifecycleStepper** shows human labels for Brief → Clarify → Plans → Reviews → Master → Verified → Approved → Split. The current step comes from `taskPresentation.stepFor(state)`.
  - **NextActionCard** shows **one** primary CTA from `deriveNextAction(state, manifest)`, a one-sentence reason, and an attention tone (calm amber for human gates, red only for CONFLICT).
  - The **secondary action bar** has `+ Suggestion`, `+ Review`, `Revise master`, `Add note`, and `Edit` (with keyboard shortcuts shown in tooltips). It stays visible but visually lighter, so the open-ended actions remain one click away.
  - The **Document Rail** has collapsible groups: Brief · Plans (`S01`–`SNN` with agent-family dot, ⚠ blindness icon, archived sub-group) · Reviews (grouped under their target) · Master (version pills `v1 v2 … current`) · Decision Summary · Ledger · Tasks (grouped by DAG wave). Clicking an item sets the **primary** doc. The "Compare with…" hover affordance (or ⌥-click) sets the **secondary** doc.
  - The **Reader** uses a Radix ToggleGroup segmented control with Motion `layoutId` indicator: **Read** (single, 65–75ch measure), **Compare** (side-by-side, synced heading outline), **Diff** (Unified | Split sub-toggle; version scrubber when the primary is a Master version), **Edit** (brief/master only, CAS-protected).
  - The **Inspector** (collapsible, 320px) has three tabs. *Outline* lists headings of the primary doc with ✓/✗ against `REQUIRED_PLAN_HEADINGS`. *Findings* is the filterable ledger explorer (segmented resolution filter plus search; a row click jumps to the heading). *Info* shows SHA-256 values with copy buttons, model/provider IDs, pass provenance (`exact_sha` / `provenance`), and token counts. This is where the power-user detail lives, one click away.
- **Clarify** (`…/t/:slug/clarify`) is a large right-side sheet over the workspace. Cards use a Radix RadioGroup, with the "Recommended" chip on the default, an inline "Other…" override that auto-selects when typed into, and a "Why we're asking" disclosure. The primary button is "Save & continue planning" and the secondary is "Save only".
- **Runs Dock** (`?runs=1`, plus the full view `#/p/:projectId/runs`) is a bottom panel with run cards: agent, model chip, `tabular-nums` elapsed timer and tokens, Cancel with a confirm popover. The event stream has collapsible thinking and tool-call rows and smart scroll-lock. Queued actions **open the dock** instead of navigating away.
- **Settings** (`#/settings?tab=doctor|agents|passes|safety|json`) is a full-page view with a left tab list. Doctor shows health cards per agent (callable ✓, version, login expiry, quota) instead of a raw table. The JSON tab keeps the textarea, adding live parse validation and an "Unsaved changes" pill.

### 3.2 Hash router (hand-rolled, about 120 LOC; no router dependency)
- `web/src/lib/router.ts` contains `parseRoute(hash): Route | null`, `formatRoute(route): string`, and a `useRoute()` hook built on `useSyncExternalStore` with a `hashchange` subscription. `navigate(route, {replace})` wraps it.
- Grammar: `#/p/<projectId>[/t/<slug>[/clarify]]` · `#/p/<projectId>/runs` · `#/settings`. Query string inside the fragment: `doc=<key>&cmp=<key>&mode=read|compare|diff|edit&diff=unified|split&h=<heading>&runs=1`. All segments go through `encodeURIComponent`/`decodeURIComponent`. Keys are validated against `/^[\w:.\-\/]+$/` and later against the loaded catalog.
- **Token coexistence:** `bootstrapSessionFromUrlHash` changes from `hash.includes('token=')` to a strict `/^#token=([0-9a-f]{32,})$/i` match, applied only when the hash does **not** start with `#/`. On match it does `history.replaceState` to `#/` and then logs in. The router mounts **after** bootstrap resolves, so a token URL never reaches route parsing and a route containing `token=` (for example a heading in `h=`) is never mistaken for a credential.
- Ephemeral UI state (Inspector tab, sheet open) stays in component state. Anything worth sharing or restoring on reload (project, task, docs, mode, heading) lives in the hash. Doc and mode changes use `replace`; task and project changes use `push`.

### 3.3 Client data layer
- **`web/src/state/liveEvents.ts`** keeps a single module-level `EventSource('/api/events')`, created once after auth and never recreated on project switch. A typed reducer over `SmartFlowsLiveEvent & {projectId}` feeds a tiny external store consumed with `useSyncExternalStore`:
  - `runs: Map<agentRunId, RunView>`, with events capped at 250 (matching the server).
  - Updates are batched per `requestAnimationFrame`, so bursts of CLI events cause one render per frame.
  - A `connected` event after an `error` triggers **full rehydrate** (`fetchLiveRuns` plus project data) to cover missed events.
  - `taskChanged(projectId, slug)` notifications are **coalesced at 250ms**. Only the active project's task list and only the open task's detail refetch.
- **`web/src/state/projectData.ts`** holds projects, tasks and config per active project, with `refresh()` and stale-while-revalidate (keep showing old data and show a subtle top-bar progress hairline, never a full-screen "Loading…").
- **`web/src/state/taskDetail.ts`** provides `useTaskDetail(projectId, slug)`, which returns `{detail, refreshing, error}` and keeps the last good detail on transient errors.
- **`web/src/model/`** (pure, unit-tested, no React):
  - `taskPresentation.ts` holds the badge → `{label, tone, icon, step, description}` map plus `deriveNextAction()`:

    | Badge | Label | Primary CTA |
    |---|---|---|
    | NEW | Draft | Start planning |
    | RUNNING | Agents working | Watch live (opens dock) |
    | NEEDS_CLARIFICATION | Needs your answers | Answer N questions |
    | CONFLICT | Edit conflict | Resolve conflict |
    | WORKBENCH_READY | Plans ready | Synthesize master plan |
    | MASTER_NEEDS_REVISION | Needs revision | Review N open findings → Revise |
    | MASTER_VERIFIED | Ready to approve | Approve & split |
    | HUMAN_EDITED_DIFF_READY | Your edits are ready | Review edits & approve |
    | APPROVED | Approved | Split into tasks (if `canSplit`) |
    | SPLIT_COMPLETE | Done | View tasks |

    A stale brief adds a "Brief changed" notice to the card and to the approval checklist.
  - `docCatalog.ts` turns `FullTaskDetail` into grouped `DocItem`s with stable keys (`brief`, `master`, `master@v2`, `sug:S01`, `srev:…`, `mrev:…`, `summary`, `ledger`, `candidate`, `task:<path>`) and default primary/secondary selection (the logic from `WorkbenchScreen.tsx:84-188`).
  - `findings.ts` provides combined findings, filtering and resolution tones (from `WorkbenchScreen.tsx:206-240`).
  - `approvalChecklist.ts` returns `{headingsOk, ledgerOk, passesOk, staleAckNeeded}` with human sentences. It explains *why* Approve is disabled instead of showing one opaque warning.

### 3.4 Workbench interactions (spatial continuity)
- **Jump to heading:** a findings row click calls `focusHeading(targetHeading)`. That sets the primary doc to `master` (if master is already the secondary in Compare, that pane is used instead), keeps the current mode unless it is Edit or Diff (which drop to Read), and writes `h=` to the hash. `MarkdownReader` assigns anchor ids `h-<normalized>[-n]` with **duplicate suffixing**, matches with `normalizeHeadingTitle`, scrolls **its own scroll container** (`scrollTo({top, behavior})`, `behavior:'auto'` under reduced motion), and applies a 1.2s highlight fade. A `nonce` lets repeated clicks re-trigger the scroll.
- **Compare:** two panes with independent scroll. Optional "sync by heading" scrolls the secondary to the same normalized heading when the primary's top heading changes (IntersectionObserver).
- **Diff:** `useMemo` plus `useDeferredValue` on the inputs. Unified view uses gutter line numbers and `+`/`−` glyphs that are `aria-hidden` (screen readers get "added"/"removed" visually-hidden text). Split view pairs removed/added hunks, uses word-level marks, and collapses unchanged runs longer than 6 lines behind "Show N unchanged lines".
- **Edit:** `MarkdownEditor` is a monospace textarea with Write/Preview toggle, word and line count, and ⌘S to save. **The CAS base is captured at edit start:** `{baseSha, baseContent}` is stored in editor state. On save, `expectedSha256 = baseSha` for master and the new optional `expectedSha256` for brief. If SSE shows the on-disk SHA moving while editing, a non-blocking banner says "This file changed on disk since you started editing" with buttons [View diff] [Keep editing]. A 409 opens a resolution sheet showing a diff of mine vs disk, with buttons [Copy my draft] [Reload disk version]. The draft is saved to `sessionStorage` (`sf.draft.<projectId>.<slug>.<kind>`) and guarded on navigation with a dirty-state confirm.
- **Conflict (CAS candidate):** a red-tinted (not saturated) banner at the top of the workspace. [Inspect diff] sets `doc=master&cmp=candidate&mode=diff`. The three choices are radio cards ("Keep mine", "Accept candidate", "Synthesize merge") with a one-line consequence each and a single Confirm button.
- **Action sheets** (Suggest / Review / Master / Approve / Note) are Radix Dialog slide-overs with agent chip pickers (provider and family dot) and a live `previewBatchApi` run count ("≈ 4 subscription runs"). Notes are always optional. **The payloads match the current `runAction` calls exactly.** Approve shows the checklist, a stale-brief acknowledgement toggle (only when `requiresStaleBriefAckForApprove`), and the `diffSinceLastVerified` diff rendered with the new diff component.
- **Archive/restore suggestion:** this is the rail item context menu (Radix DropdownMenu) plus a button in the reader header. Archived items move to the "Archived" group with an Undo toast.
- **Blindness violation:** a ⚠ icon on the rail item, a calm amber inline notice at the top of the reader, and details under Inspector › Info.

### 3.5 Design system and theming
- **Tokens** (`web/src/styles/tokens.css`): `:root` (light) and `.dark` define `--sf-*` variables in hex/rgba (testable). Tailwind v4 maps them via `@theme inline { --color-canvas: var(--sf-canvas); … }`, which gives utilities like `bg-canvas`, `bg-surface`, `bg-elevated`, `bg-glass`, `border-hairline`, `border-strong`, `text-fg`, `text-fg-secondary`, `text-fg-muted`, `accent`, `accent-fg`, `attention`, `danger`, `success`, `info`, `diff-add-bg/fg`, `diff-del-bg/fg`, `code-bg`, `focus-ring`.
  - Light: warm neutral canvas (≈ `#F7F7F5`), white surfaces, `rgba(0,0,0,.08)` hairlines, `#1D1D1F` primary text.
  - Dark: deep calm canvas (≈ `#0F1012`), elevated `#17181B`, `rgba(255,255,255,.08)` hairlines, `#ECECEE` text.
  - Accent is a single restrained indigo/blue tuned per theme.
- `styles.css` gets `@custom-variant dark (&:where(.dark, .dark *));`. The `.markdown-body` rules are rewritten to use tokens, with a 70ch measure, line-height 1.7, a typographic scale (h1 1.6rem / h2 1.25rem / h3 1.05rem, `text-wrap: balance` on headings), zebra-free hairline tables, `tabular-nums` utility, and a monospace stack.
- **Motion:** `<MotionConfig reducedMotion="user" transition={{duration:0.18, ease:[0.2,0.8,0.2,1]}}>`. Sheets use spring `{stiffness:420, damping:38}`. Colour and hover transitions use CSS (150ms). A global `@media (prefers-reduced-motion: reduce)` rule zeroes CSS transitions.
- **Zero-flash boot:** `web/public/theme-boot.js` is a classic, synchronous script referenced in `<head>` **before** CSS. It reads `localStorage['sf.theme']` inside try/catch, validates against `light|dark|system` (defaulting to `system`), resolves with `matchMedia`, and sets `documentElement.classList` `dark`, `data-theme-pref` and `style.colorScheme`. `index.html` drops the hard-coded `class="dark"` and slate body classes and adds `<meta name="color-scheme" content="light dark">` plus two `theme-color` metas with media queries. Using an external file (not inline) keeps a strict `script-src 'self'` CSP possible.
- **`useTheme()`** (`web/src/lib/theme.ts`) holds the preference state and `setPreference()` (persist, then apply). It suppresses transitions for one frame during a switch via a `.sf-theme-switching` class, listens to `matchMedia('change')` only in `system` mode, and syncs across tabs via the `storage` event. **ThemeSwitcher** is a Radix ToggleGroup (☀ Light / ☾ Dark / ⌘ System) with `aria-label`s and tooltips.
- **UI primitives** (`web/src/ui/`) are thin wrappers over Radix: `Button` (primary/secondary/ghost/danger, sizes), `SegmentedControl`, `Sheet`, `Dialog`, `Tooltip`, `Menu`, `Collapsible`, `Tabs`, `RadioCards`, `Toast` (Radix Toast; also surfaces server `badge:'ERROR'` events), `StatusPill`, `EmptyState`, `Kbd`, `CopyButton`, `Hairline`. Icons are lucide-react.
- **Code highlighting:** Shiki is **lazy-loaded** via `shiki/core` with `createJavaScriptRegexEngine` (no WASM), a fixed language set (ts, tsx, js, json, bash, diff, yaml, md) and two themes (`github-light`, `github-dark`, via the dual-theme CSS-variable output). Output is rendered with `codeToHast` → `hast-util-to-jsx-runtime` (already a transitive dependency of react-markdown), so there is **no `dangerouslySetInnerHTML`**. Until loaded, or on failure, it falls back to a plain `<pre>`.

### 3.6 Server-side adjustments (`src/server/app.ts`; additive only)
1. **Error broadcast project fix:** capture `projectId` from `getEngineForProject(...)` at line 509 and use it in the catch broadcast (line 591) instead of `defaultProject.id`.
2. **Optional brief CAS:** `PUT /api/tasks/:slug/brief` accepts optional `expectedSha256`. If present and it differs from `sha256FileIfExists(briefPath)` (`src/engine/utils.ts`), it returns 409 with `{ok:false, error, currentSha256}`. Behaviour is unchanged when the field is omitted (CLI compatibility).
3. **Static serving:** add MIME types for `.woff2`, `.png`, `.ico`, `.map`, `.webmanifest`, `.wasm`. Send `Cache-Control: no-cache` for `index.html` and `public, max-age=31536000, immutable` for `/assets/*`. Add headers `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and the CSP `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'`. Motion and Radix use inline style attributes, so `style-src 'unsafe-inline'` is required. It applies only to SPA responses, not to `/api/*` JSON.

### 3.7 File layout (representative)
```
web/index.html                         (boot script, metas, no hard-coded theme)
web/public/theme-boot.js
web/src/main.tsx                       (MotionConfig, Tooltip/Toast providers)
web/src/App.tsx                        (auth gate → <AppShell/>)
web/src/styles.css, styles/tokens.css, styles/markdown.css
web/src/lib/{router,theme,cn,format}.ts
web/src/state/{liveEvents,projectData,taskDetail}.ts
web/src/model/{taskPresentation,docCatalog,findings,approvalChecklist}.ts (+ .test.ts)
web/src/ui/*.tsx                       (Radix-wrapped primitives)
web/src/app/{AppShell,TopBar,Sidebar,RunsDock,SignIn}.tsx
web/src/features/home/{HomeView,NewTaskSheet,RegisterRepoSheet}.tsx
web/src/features/workbench/{TaskWorkspace,LifecycleStepper,NextActionCard,DocumentRail,
  ReaderCanvas,MarkdownReader,DiffView,MarkdownEditor,ConflictPanel,Inspector/*,sheets/*}.tsx
web/src/features/runs/{RunsPanel,RunCard,EventStream}.tsx
web/src/features/clarify/ClarifySheet.tsx
web/src/features/settings/{SettingsView,DoctorTab,AgentsTab,PassesTab,SafetyTab,JsonTab}.tsx
```
`web/src/screens/*` and `components/MarkdownAndDiff.tsx` are deleted once their logic has moved.

### 3.8 Implementation waves (dependency order)
1. **Foundation:** tokens, the Tailwind dark variant, the boot script, `useTheme`, UI primitives, the router plus the stricter token bootstrap, the state stores, and the `model/` modules with tests.
2. **Shell:** AppShell, TopBar (project switcher, attention count, theme switcher), Sidebar, Home, the New Task and Register Repo sheets, and the SignIn restyle.
3. **Workbench:** DocumentRail, Reader (Read/Compare/Diff/Edit with CAS-at-start), Inspector (Outline/Findings/Info), action sheets plus the Note sheet, Conflict, Stale and Approve flows.
4. **Runs, Clarify, Settings:** RunsDock with smart scroll-lock, ClarifySheet, the Settings tabs.
5. **Server and hardening:** the §3.6 changes and tests, the contrast test, accessibility pass, bundle-budget check, deletion of the old screens.

---

## 4. Edge Cases & Failure Modes

**Routing and auth**
- **`#token=` link while a route is present:** the strict regex runs only on non-`#/` hashes. It is replaced with `#/` before login, so the token never stays in history.
- **Deep link opened while unauthenticated:** the route is kept in memory through the SignIn form and restored after `loginWithToken` succeeds.
- **Deep link to an unknown project, slug or doc key:** the route falls back to the nearest valid level (project home, then the default project) with an info toast ("Task `x` not found in this repo"). Invalid `doc`/`cmp` keys fall back to the catalog defaults.
- **Project deleted from the registry or path missing:** the sidebar shows an "Unavailable" state with a re-register CTA instead of an endless error.

**Theme**
- **`localStorage` throws** (privacy mode or quota): try/catch in both the boot script and the hook keeps the preference in memory only, defaulting to `system`.
- **Corrupt stored value:** treated as `system` and overwritten on the next explicit choice.
- **OS theme changes while in an explicit `light`/`dark` preference:** ignored. The listener is active only in `system` mode.
- **Multi-tab:** a `storage` event syncs the preference to other tabs.
- **Transition flicker on switch:** transitions are disabled for one frame.
- **Shiki theme mismatch:** dual-theme CSS variables mean no re-highlight is needed on switch.

**Live data**
- **SSE drops or the server restarts:** the dot turns amber with "Reconnecting…". `EventSource` auto-retries. On `connected` the client rehydrates runs and task data. A 401 on rehydrate (token rotated) sends the user to SignIn.
- **Event floods (thinking deltas):** rAF batching, a 250-event cap per run, memoized rows, and a long-text clamp with "Show more".
- **Smart scroll-lock:** auto-scroll only while the user is within 48px of the bottom. Otherwise a "↓ N new events" pill appears. Expanding a collapsed row never triggers an auto-scroll jump.
- **Cancel races with run completion:** `{cancelled:false}` shows "Run already finished". The Cancel button is disabled while the request is in flight.
- **`agent-cli-event` for an unknown run** (dock opened mid-run): a placeholder run is created and then hydrated by `fetchLiveRuns`.
- **Events from a non-active project:** stored but not shown. The top-bar count can show "+1 elsewhere".

**Workbench**
- **Agent writes master or brief while the human edits:** detected from the SHA delta via SSE (non-blocking banner). Save uses the start-of-edit base SHA, so the server returns 409, the draft is preserved, and the conflict sheet opens. The CAS bug noted in §1 is closed.
- **Navigating away with an unsaved draft:** a confirm dialog appears and the draft is restored from `sessionStorage` on return.
- **Master missing:** master group hidden, Next action is "Synthesize". The ledger "Jump" button is disabled with a tooltip ("No master plan yet").
- **`targetHeading` not found in master** (renamed by an edit): a toast reads "Heading not found in current master — showing closest match" (best `normalizeHeadingTitle` prefix match) or "not present".
- **Duplicate headings:** suffixed ids. The jump targets the first match and the Outline lists all of them.
- **Very large docs or diffs:** deferred diff computation, unchanged-region collapsing, and memoized Markdown render keyed on content hash.
- **Zero suggestions, reviews or findings:** each group has a purposeful empty state with the relevant CTA.
- **Approve disabled:** the checklist explains each unmet condition with a link to fix it (open findings, missing headings, unverified pass). The stale-brief toggle appears only when required.
- **CONFLICT and NEEDS_CLARIFICATION at the same time:** priority order for the single CTA is CONFLICT > Clarify > others. The secondary gate shows as a chip.
- **Double submits:** the primary button stays in a busy state until the request resolves. Queued async actions show a toast plus open the dock.
- **`badge:'ERROR'` task-updated event:** an error toast with the reason, attributed to the correct project after server fix §3.6.1.

**Clarify and Settings**
- **Zero questions or all already answered:** the sheet shows "Nothing to answer" and its primary action is "Continue planning".
- **Custom override typed and then cleared:** it reverts to the previously selected option, not empty.
- **Invalid raw JSON:** inline parse error with the line number, and Save is disabled. A server Zod 400 message is shown verbatim in the tab.
- **Switching Form ↔ JSON with unparseable JSON:** blocked with an explanation, so no edits are lost.
- **Doctor probe is slow:** each card has its own skeleton, and the previous report stays visible during re-probe.

**Viewport below 1024px**
- The sidebar becomes an overlay drawer, the inspector becomes a sheet, and Compare/Split diff fall back to Read/Unified with a note. The Runs dock becomes a full-height sheet.

---

## 5. Security & Policy Guardrails
- **Session model untouched:** there are no changes to `security.ts`, the cookie attributes, the Host/Origin guard or `/api/session`. The token is never written to `localStorage`/`sessionStorage`, never placed in a route, and never logged. The strict bootstrap regex and `replaceState` run *before* any router or analytics-free rendering.
- **The only persisted client data** is `sf.theme` (localStorage) and editor drafts (sessionStorage, per-tab, same-origin, cleared on successful save). There are no cross-origin requests, telemetry, remote fonts or CDNs. Everything is bundled into `dist/web`.
- **Untrusted Markdown** (agent-authored) is handled as follows:
  - react-markdown without `rehype-raw`, so raw HTML stays escaped.
  - The default `urlTransform` blocks `javascript:`/`data:` links.
  - External links render with `target="_blank" rel="noopener noreferrer"`.
  - Remote images are blocked by CSP `img-src 'self' data:` and render as a "Remote image blocked" placeholder showing the URL. This stops "viewed" beacons from agent-authored plans.
- **No HTML injection sinks:** Shiki output goes through hast → JSX. A lint check confirms no `dangerouslySetInnerHTML` in `web/src`.
- **CSP and headers** on SPA responses (§3.6.3). Keeping the theme boot script external allows `script-src 'self'` with no inline exception.
- **Mutations are unchanged in shape:** same endpoints, same JSON payloads, same-origin `fetch` with `credentials:'same-origin'`. The brief `expectedSha256` is optional and backwards compatible. A route parameter is never used as a filesystem path on the client, and the server keeps `sanitizeSlug`.
- **Destructive or expensive actions need explicit confirmation:** run cancel, accept candidate, keep mine, archive (with Undo), and batch launches (which show the run-count preview). Nothing auto-launches agent runs.
- **Supply chain:**
  - Exact-pinned devDependencies: `radix-ui` (or individual `@radix-ui/react-*`), `motion`, `shiki`, all MIT.
  - Lockfile updated in the same commit, no postinstall scripts.
  - Bundle budget: initial JS ≤ 300 KB gzip, Shiki in a lazy chunk.
  - Published package `dependencies` stay unchanged.

---

## 6. Verification Strategy

**Automated (must pass: `pnpm typecheck && pnpm test && pnpm build`)**
- `vitest.config.ts` gets an `include` entry for `web/src/**/*.test.ts` (node environment; the logic tests are pure).
- `web/src/lib/router.test.ts`:
  - parse/format round-trip for every route shape;
  - encoded slugs and headings with spaces, `&` and `#`;
  - `#token=abc…` → `null` route;
  - `#/p/x/t/y?h=token=1` is not treated as a token by `isBootstrapTokenHash`;
  - malformed hashes → `null`.
- `web/src/lib/theme.test.ts`: `resolveTheme(pref, systemDark)` truth table; invalid and absent stored values → `system`; throwing storage handled.
- `web/public/theme-boot.test.ts`: run `theme-boot.js` in `node:vm` with stub `localStorage`/`matchMedia`/`document.documentElement`, then assert the `dark` class and `colorScheme` for all six combinations, including when storage throws.
- `web/src/model/taskPresentation.test.ts`: every `TaskLifecycleBadge` has a label, tone and step (the exhaustive `Record` also fails typecheck); `deriveNextAction` cases cover CONFLICT priority, clarify count, the master/no-master branches, `canSplit` after APPROVED, and the stale-brief overlay.
- `docCatalog.test.ts` (grouping, archived group, master versions, default primary/secondary selection, candidate presence), `findings.test.ts` (filter and search parity with the current logic), `approvalChecklist.test.ts`.
- `headingAnchors.test.ts`: numbered headings (`## 3. Proposed Architecture …`) match a `targetHeading` without the number via `normalizeHeadingTitle`; duplicate suffixing.
- `liveEvents.test.ts`: reducer for started/cli-event/finished, the 250 cap, project filtering, unknown-run placeholder, rehydrate merge.
- **Contrast test** (`web/src/styles/tokens.test.ts`): parse `tokens.css` `:root` and `.dark` blocks and assert WCAG ratios for each declared pair in both themes: ≥ 4.5 for fg, fg-secondary, accent-fg-on-accent, diff fg/bg and badge text/bg; ≥ 3 for fg-muted on large text, focus-ring on canvas, and borders-strong.
- **Server tests** (`src/server/server.test.ts`, extended):
  - brief PUT with a stale `expectedSha256` → 409, without it → 200 (backwards compatible);
  - a SPA `GET /` has the CSP, `nosniff`, `Referrer-Policy` and `no-cache` headers;
  - `/assets/x.js` has the immutable cache header;
  - `.woff2` MIME type;
  - an error broadcast from a non-default project carries that `projectId`;
  - all existing security assertions still pass unchanged.
- **Static guard test:** grep `web/src` for `dangerouslySetInnerHTML` and `localStorage.setItem(` keys other than `sf.theme` → fail.

**Build and bundle**
- `pnpm build`, then record `dist/web/assets/*` gzip sizes in the PR description. Shiki must sit in a separate lazy chunk and initial JS must stay ≤ 300 KB gzip. Confirm `dist/web/theme-boot.js` exists.

**Manual end-to-end QA (both themes, at 1440px and 1024px, plus a smoke check at 800px)**
1. `pnpm smartflows serve` → open the bootstrap URL. The cookie is set, the hash becomes `#/`, and the token does not appear in history (check DevTools › Application and the back button).
2. Reload with System set to dark, then light, with CPU 6× throttle: no flash. Toggle the OS appearance with the preference on System and the UI follows live. Choose an explicit Light and confirm an OS toggle is ignored. Two tabs sync.
3. Create a task (preset, 3 agents, preview count shown) → Clarify sheet → "Save & continue" → the Runs dock opens without leaving the workspace. Watch streaming, scroll up to engage the scroll-lock pill, and cancel one run.
4. In the Workbench: compare S01 vs S02, diff Master v1 vs current (unified and split), click a ledger finding to jump and see the highlight, click it again to re-scroll, copy the deep link and open it in a new tab to restore the same view.
5. CAS: start editing master, then write to `02-master-plan.md` externally. The banner appears, Save returns 409, the draft is preserved, and the conflict sheet works. Repeat for the brief.
6. Trigger a CONFLICT and exercise Keep / Accept / Merge. Archive and restore a suggestion with Undo. Confirm the blindness warning shows. Approve with a stale-brief acknowledgement and the checklist.
7. Settings: Doctor cards, edit an agent in the form, round-trip invalid JSON, save, and see the effective config refresh.
8. Security regression: `curl -H 'Origin: http://evil.test' -X POST …/api/tasks` → 403; a bad `Host` → 403; an `<img src="http://…">` in a suggestion is blocked by CSP (console shows the violation and the UI shows the placeholder).
9. Accessibility: a keyboard-only pass through shell, sheets (focus trap, Esc, focus return), rail, segmented controls and Clarify radios. Lighthouse/axe accessibility ≥ 95 in both themes. Turn on reduced motion and confirm no sheet or indicator animation.

---

## 7. Explicit Non-Goals
- No changes to engine workflows, the state evaluation (`src/engine/state.ts`), lifecycle badges, artifact formats, the CLI, or the auth/session/CSRF design. Server edits are limited to §3.6.
- No new REST read endpoints, pagination, server-side search, or WebSocket transport. SSE plus the existing payloads are enough.
- No mobile-phone polish (<768px gets only basic usability), no PWA or offline mode, no native app packaging.
- No rich WYSIWYG or CodeMirror/Monaco editor. Editing stays a monospace textarea with preview and CAS.
- No command palette, customizable keymaps, user-defined themes or accent pickers beyond Light/Dark/System.
- No bundled web fonts. The system font stack (SF Pro on Apple platforms) is used.
- No animation or routing libraries beyond the approved set: no React Router, TanStack, Framer variants beyond `motion`, or CSS-in-JS.
- No i18n or localization framework. The copy is English and human-friendly.
- No telemetry, analytics or remote error reporting.
- No visual-regression or E2E browser test infrastructure (Playwright) in this task. Verification is unit tests plus the manual QA script above.
