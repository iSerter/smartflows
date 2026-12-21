# Cross-Review `S02-R02` of Plan Suggestion `S02`

- **Reviewer:** `claude-opus` (`claude-opus-5-5`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `c321b324d427`
- **Sibling Plans Compared:** `S01`

## Executive Summary

S02 is a strong, well-organized plan. It follows all four locked clarifications: unified shell with hash routing, curated Radix/Motion/Shiki devDependencies, polish at ≥1024px, and System as the default theme. Most of its repo claims check out: WorkbenchScreen.tsx is 1,075 lines, the error broadcast at app.ts:589-591 uses defaultProject.id, there are no notes or removeProject clients in api.ts, lucide-react is unused, index.html hard-codes class="dark", the SSE effect is recreated whenever activeProjectId changes, and tool-call JSON is truncated at 110 characters. Some of its choices beat S01: Settings and Doctor routes are scoped per project (config and doctor are per-project), task detail uses AbortController with sequence IDs, it adds a removeProject client plus a Human Notes composer, and large word-diffs fall back to line diffs above a threshold.

It has five significant gaps:
1. It never fixes the master-plan CAS bug. handleSaveEditor reads the on-disk SHA at save time (WorkbenchScreen.tsx:298), so the 409 recovery UI in §4.3 never triggers when an agent writes the file during an edit.
2. Brief edits still have no CAS at all.
3. The loose `hash.includes('token=')` bootstrap check is kept, which conflicts with deep links that carry query strings.
4. There is no CSP or remote-image blocking for agent-authored Markdown, even though §5 says "no remote assets". The inline pre-paint script also rules out a strict CSP later.
5. Settings still edits and saves the *effective* config as raw `smartflows.json`. This writes every preset default into the file and breaks preset slot-override semantics.

Smaller issues:
- The `web/src/lib/headings.ts` mirror is unnecessary because `src/engine/headings.ts` has no imports at all.
- The claim that `web/tsconfig.json` has no `@types/node` is wrong. There is no `types` array, so ambient `@types/node` is picked up, and typecheck will not catch `node:*` leakage.
- Several config field placements are wrong (`allowAutoApproveForSplit` is in `planning.synthesis`; there is no "default planner" field).
- `vitest.config.ts` currently only includes `src/**/*.test.ts`.
- Clarify continue-planning failures are only logged to the console and never broadcast, so the planned error toasts can't appear for them.

Compared with S01, the main design forks are: inline vs external theme-boot script, mirroring vs importing heading logic, per-project vs global settings route, the Shiki render path, server security headers, a tabbed picker vs a document rail, and a 5-stage vs 8-stage stepper.

## Findings

### `S02-R02-F01` [MAJOR] Master-plan CAS base SHA is still taken at save time, so the 409 recovery path never fires on agent writes
- **Category:** `correctness/data-loss` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** web/src/screens/WorkbenchScreen.tsx:298 sends `expectedSha256: state.masterPlanState.diskSha256` read at save time. App.tsx:106-129 refetches project and task data on every `agent-run-finished`/`task-updated` SSE event, so if an agent rewrites 02-master-plan.md during an edit, `diskSha256` is refreshed to the agent's SHA and the save silently overwrites it. S02 §4.3 ('Keep the editor open with user text intact on 409') assumes a 409 will happen but never moves base capture to edit start. S01 §1.1 and §3.4 identify and fix this.
- **Suggested Fix:** Store `{baseSha256, baseContent}` in editor state when Edit mode opens. Always send `expectedSha256 = baseSha256`. Show a non-blocking 'changed on disk since you started editing' banner when the SHA from SSE refreshes differs from base. Persist the draft to sessionStorage keyed by project/slug/kind. Add a unit test for the editor-state reducer.

### `S02-R02-F02` [MODERATE] Brief editing has no CAS protection
- **Category:** `correctness/data-loss` · **Anchor:** `S02 → 3.6 Data Flow & Minimal Server Adjustments (`src/server/app.ts`)`
- **Evidence:** PUT /api/tasks/:slug/brief (src/server/app.ts:405-415) takes only `{projectId, content}`, and `saveTaskBrief` (web/src/api.ts:122-127) sends no SHA. S02's Edit mode covers the brief as well as the master plan, but §3.6 adds no brief CAS, so an IDE or agent change to the brief is silently overwritten. A brief overwrite also cascades into staleBrief state for every artifact.
- **Suggested Fix:** Add an optional `expectedSha256` to the brief PUT. Compare it with `sha256FileIfExists(briefPath)` and return 409 with `currentSha256` on mismatch; behaviour is unchanged when the field is omitted (CLI compatibility). Add server tests for both cases. Reuse the edit-start base-SHA flow from F01.

### `S02-R02-F03` [MODERATE] The loose `hash.includes('token=')` bootstrap check is kept and can wipe or misread deep links
- **Category:** `security/routing` · **Anchor:** `S02 → 3.3 Hash-Based Deep-Link Router & Workspace Shell`
- **Evidence:** web/src/api.ts:65 triggers on any hash containing `token=` and runs `history.replaceState(null,'',pathname+search)`, which removes the whole hash. S02's router adds query params inside the fragment (`?heading=<slug>`, `doc=`, `compare=`). A heading or doc key containing `token=` would be stripped and could be mis-parsed. S02 §3.3.1 and §6 test 'non-interference' but plan no change to the check itself. S01 §3.2 replaces it with a strict `/^#token=([0-9a-f]{32,})$/i` applied only when the hash does not start with `#/`.
- **Suggested Fix:** Add an `isBootstrapTokenHash(hash)` helper with a strict anchored regex that skips `#/` routes. Use it in `bootstrapSessionFromUrlHash`, replace the hash with `#/` before login, and add router tests for `#/p/x/t/y?heading=token=1`.

### `S02-R02-F04` [MODERATE] Remote images in agent-authored Markdown are unhandled, there are no security headers, and the inline boot script blocks a strict CSP
- **Category:** `security/privacy` · **Anchor:** `S02 → 5. Security & Policy Guardrails`
- **Evidence:** S02 §5 promises 'Do not load ... remote assets', but react-markdown renders `![](http://...)` as `<img>`, so viewing an agent-authored plan can fire network beacons, including to LAN hosts. S02 adds no CSP, `nosniff` or `Referrer-Policy`, and the static handler (app.ts:696-699) sends only Content-Type. §3.2.1 puts the theme script inline in `<head>`, which would require a `'unsafe-inline'` or hash exception in any future `script-src`.
- **Suggested Fix:** Move the pre-paint logic into `web/public/theme-boot.js`, a classic synchronous script loaded before CSS. Add CSP (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer` to SPA responses only. Override the react-markdown `img` component to show a 'Remote image blocked' placeholder. Add server header tests.

### `S02-R02-F05` [MODERATE] The visual/raw config editor writes the effective config to disk, which freezes preset defaults and has no CAS
- **Category:** `correctness/config` · **Anchor:** `S02 → 3.5 Settings & Doctor View (`web/src/features/settings/SettingsDoctorView.tsx`)`
- **Evidence:** SettingsDoctorScreen.tsx:41-42 seeds both the form and the JSON textarea from `cfgRes.effective`, and line 73 saves it back. `saveProjectConfig` (configLoader.ts:51-59) writes the input as *raw* `smartflows.json`. Every preset-provided slot is therefore written out explicitly, which defeats the 'omitted slot falls back to preset' rule (config.ts:122-126), so changing `preset` later has no effect. S02 §3.5 adds more editable fields and a 'preset template loader' on the same model and does not mention raw vs effective. There is also no concurrency guard against IDE edits to `smartflows.json`.
- **Suggested Fix:** Edit `raw` in both tabs. Show effective values as inherited placeholders with an 'Override' affordance and a 'Reset to preset' action. Have the preset loader replace only `preset` unless the user explicitly materializes it. Optionally add an `expectedSha256`/mtime check on PUT /api/config, and add a test that the round trip keeps omitted slots omitted.

### `S02-R02-F06` [MODERATE] Mirroring heading logic in `web/src/lib/headings.ts` creates drift risk for no reason
- **Category:** `maintainability` · **Anchor:** `S02 → 2. Existing Repo Primitives to Reuse`
- **Evidence:** src/engine/headings.ts has zero imports (no `node:*`) and exports `REQUIRED_PLAN_HEADINGS`, `normalizeHeadingTitle`, `parseMarkdownHeadings`, `validateRequiredPlanHeadings` and `findMatchingMasterHeading`, so the web bundle can import it directly. S02 §2 plans a mirror plus a parity test. S02 also does not address duplicate heading DOM ids: the current `MarkdownViewer` produces identical `md-h-<slug>` ids, and the h4 renderer is missing (MarkdownAndDiff.tsx:70-74).
- **Suggested Fix:** Import `src/engine/headings.ts` directly from web code; the server and client then match by construction. Value-import only from that file and type-import everything else from `src/engine`. Add duplicate-id suffixing (`h-<norm>-n`) and h4 support in the reader.

### `S02-R02-F07` [MINOR] The assumption that the web tsconfig has no `@types/node` is wrong, so typecheck will not catch `node:*` leakage
- **Category:** `build/type-safety` · **Anchor:** `S02 → 1. Problem & Constraints`
- **Evidence:** web/tsconfig.json has no `types` array, so tsc auto-includes every `@types/*` visible in ancestor node_modules, and `@types/node` is a root devDependency. S02 §1 and §6.1 rely on `pnpm typecheck` to guarantee 'zero node:* import leakage'. src/engine/state.ts imports `node:fs`/`node:path`, so a value import from it into web/ would typecheck and then fail at runtime in the browser.
- **Suggested Fix:** Set `"types": ["vite/client"]` (or `[]`) in web/tsconfig.json. Add a static guard test that greps `web/src` for `from 'node:` and for value (non-type) imports from `src/engine/*` other than `headings.ts`.

### `S02-R02-F08` [MINOR] The Settings visual editor maps config fields to the wrong places
- **Category:** `accuracy` · **Anchor:** `S02 → 3.5 Settings & Doctor View (`web/src/features/settings/SettingsDoctorView.tsx`)`
- **Evidence:** §3.5 lists a 'default planner switch' (no such field in AgentConfigSchema, config.ts:28-34) and puts `allowAutoApproveForSplit` under 'Git & Safety' (it is `planning.synthesis.allowAutoApproveForSplit`, config.ts:71). It omits `planning.suggestions` (`agents`, `blind`) and the per-provider `concurrency` editor, even though §1.4 names concurrency as a gap.
- **Suggested Fix:** Derive the editor sections from `RawSmartFlowsConfigSchema`: Agents (provider/model/family/effort/requireSubscriptionAuth), Fallbacks (record of ordered arrays), Planning (clarify, suggestions, crossReview, synthesis incl. allowAutoApproveForSplit/maxAutoRevisionsPerInvocation, masterReviewPasses), Concurrency, Git, Safety (stepTimeoutMinutes, batchPauseAfterMinutes, confirmBatchAboveRuns, includeWorkingTreeInSnapshots).

### `S02-R02-F09` [MODERATE] Event floods and refetch storms are not addressed beyond keeping one EventSource
- **Category:** `performance` · **Anchor:** `S02 → 3.6 Data Flow & Minimal Server Adjustments (`src/server/app.ts`)`
- **Evidence:** Today every `agent-cli-event` triggers a `setLiveRuns` (App.tsx:95-104), and every `task-updated`/`agent-run-finished` from any project refetches tasks, config and runs for the active project (App.tsx:122-128). With 4 concurrent agents streaming thinking deltas this causes render storms. S02 §3.6 keeps a single EventSource but specifies no batching, no project filtering for refetch and no coalescing. §4.5 only caps the buffer.
- **Suggested Fix:** Feed SSE into an external store via `useSyncExternalStore` with requestAnimationFrame-batched updates. Ignore refetch triggers from non-active projects (show a '+N elsewhere' count). Coalesce `task-updated` refetches over about 250ms, and refetch task detail only for the open slug.

### `S02-R02-F10` [MINOR] Clarify 'Submit & Continue Planning' failures are never surfaced
- **Category:** `observability` · **Anchor:** `S02 → 3.6 Data Flow & Minimal Server Adjustments (`src/server/app.ts`)`
- **Evidence:** In src/server/app.ts:470-473, `runPlanBatch` started by `continuePlan` only calls `console.error` on failure and never broadcasts `task-updated` with `badge:'ERROR'`. S02 §3.6's error-toast strategy therefore never fires for the primary Clarify CTA, and the user sees nothing happen.
- **Suggested Fix:** In the clarify route, capture `projectId` from `getEngineForProject` and broadcast a `task-updated` ERROR event on catch, matching the §3.6.1 fix. Add a server test.

### `S02-R02-F11` [MINOR] An EventSource that gets a 401 closes for good, and the plan's recovery never sees it
- **Category:** `resilience` · **Anchor:** `S02 → 4. Edge Cases & Failure Modes`
- **Evidence:** /api/events sits behind `createApiAuthMiddleware` and returns 401 for an invalid session. On a non-200 response, EventSource moves to CLOSED and never retries, so no new `connected` event arrives. S02 §4.2 recovers only 'on SSE connected after a prior disconnect'.
- **Suggested Fix:** In `onerror`, check `es.readyState === EventSource.CLOSED`. Probe `/api/session/status`; if unauthenticated, route to sign-in with the current route stashed. Otherwise recreate the EventSource with backoff and rehydrate runs and tasks.

### `S02-R02-F12` [MINOR] No Shiki theme-switch strategy, bundle budget or pinning policy
- **Category:** `build/performance` · **Anchor:** `S02 → 3.1 Curated Dependency Additions (`package.json` `devDependencies`)`
- **Evidence:** §3.1 lazy-loads 14 grammars and two themes through `codeToTokens`, but does not say whether a theme switch re-tokenizes every code block or uses dual-theme CSS variables. There is no initial-JS budget and no exact pinning. §3.6.2 adds a `.wasm` MIME type even though the pure-JS engine needs no WASM.
- **Suggested Fix:** Use Shiki's multi-theme output (`themes: {light, dark}` with CSS-variable colours) so a theme switch is pure CSS. Trim the language set to what plans actually contain. Exact-pin Radix, motion and shiki. Set and check an initial-JS budget (for example ≤300 KB gzip) with Shiki in a lazy chunk.

### `S02-R02-F13` [MINOR] Queued actions still jump to the runs view, and there is no explicit CTA priority when gates overlap
- **Category:** `ux/flow` · **Anchor:** `S02 → 3.4 System-1 Task Presentation & Planning Workbench (`web/src/features/workbench/`)`
- **Evidence:** WorkbenchScreen.tsx:272 calls `onOpenLiveRuns()` after queuing an action, which pulls the user away from the Workbench. S02 introduces a dock but never says queued actions should open it in place. §3.4.1 lists CTAs per state but gives no priority when CONFLICT and an unanswered Clarify co-exist, or when a stale brief overlays MASTER_VERIFIED.
- **Suggested Fix:** State that queued actions open the dock (`docked` state) without changing route. Define `deriveNextAction` precedence (CONFLICT > Clarify > RUNNING watch > badge-specific), with secondary gates shown as chips, and cover it in taskPresentation tests.

## Must-Adopt Ideas

- **`S02-R02-A01` (S01) — Capture the CAS base SHA at edit start, keep a sessionStorage draft, and add optional brief CAS:** This is the only way the 409 recovery UI actually protects human edits from concurrent agent writes. Without it, the direct-editing invariant in the brief is silently broken.
- **`S02-R02-A02` (S01) — Strict anchored bootstrap-token regex, applied only to non-`#/` hashes:** Stops the token logic from colliding with hash-router deep links that carry query params, and keeps the token out of history.
- **`S02-R02-A03` (S02) — Per-project Settings/Doctor and Runs routes (`#/p/:projectId/settings`, `#/p/:projectId/runs`):** `GET/PUT /api/config` and `/api/doctor` are scoped by projectId, so a global `#/settings` route (S01) would make the target repo ambiguous after a project switch.
- **`S02-R02-A04` (S02) — A single persistent EventSource plus AbortController/sequence-guarded task detail fetches:** Removes reconnect churn on repo switch and stops stale out-of-order responses from rendering during fast task switching.
- **`S02-R02-A05` (S01) — Exhaustive `Record<TaskLifecycleBadge, …>` via type-only import, plus `deriveNextAction` with explicit gate precedence:** A newly added badge breaks typecheck instead of rendering raw enum text, and there is always exactly one primary CTA when gates overlap.
- **`S02-R02-A06` (S01) — Approval checklist model that explains why Approve is disabled:** Turns an opaque disabled button into fixable, linked reasons (open findings, missing headings, unverified pass, stale-brief ack), which is the core System-1 goal.
- **`S02-R02-A07` (S01) — Automated contrast test over the tokens.css light and dark blocks, plus a node:vm test of the theme boot script:** Makes the WCAG AA and zero-flash requirements in the brief checkable in `pnpm test` rather than left to manual QA.
- **`S02-R02-A08` (S01) — SPA CSP and security headers with an external theme-boot.js and a remote-image placeholder:** Agent-authored Markdown is untrusted. Blocking remote image beacons and allowing a strict `script-src 'self'` matches the local-first privacy guardrail.
- **`S02-R02-A09` (S02) — Run-launching sheets always show the server preview and a `requiresConfirmation` callout:** Uses `previewBatchCost`, the same source of truth as the CLI, so subscription usage over `safety.confirmBatchAboveRuns` is always explicit.
- **`S02-R02-A10` (S02) — Large-diff safety threshold: disable word-level diff above about 500 changed lines, and cap the per-run event buffer:** Keeps very large master diffs from freezing the UI. Combine it with S01's useDeferredValue and the collapsing of unchanged regions.
- **`S02-R02-A11` (S02) — Human Notes inspector tab with an inline composer, plus a `removeProject` client that is disabled for the last remaining repo:** Exposes existing server capabilities (POST notes, DELETE projects) that today have no UI, which completes the brief's 'with or without extra notes' and repo-management requirements.
- **`S02-R02-A12` (S01) — rAF-batched external SSE store, refetch coalescing, and filtering of non-active-project events:** Prevents render and refetch storms when 2–4+ agents stream at once, which is required for smooth Live Run streaming.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| WorkbenchScreen.tsx is a 1,075-line monolithic component | **verified** | A line count of web/src/screens/WorkbenchScreen.tsx returns 1075. |
| src/server/app.ts ~line 589 broadcasts async action failures with defaultProject.id | **verified** | Line 589 is the comment; `broadcast(defaultProject.id, {... badge:'ERROR'})` is at line 591. Line 509 destructures only `{ engine }` from getEngineForProject. |
| Server implements POST /api/tasks/:slug/notes and DELETE /api/projects/:id but web/src/api.ts does not expose them | **verified** | app.ts:212 (delete project) and app.ts:437 (notes). api.ts has no addTaskNote or removeProject function. |
| lucide-react is installed but unused in web/src | **verified** | Listed in package.json devDependencies (00-context.json); no lucide import in any web/src file. |
| web/index.html hard-codes class="dark" and bg-slate-950 | **verified** | web/index.html:2 `<html lang="en" class="dark">`; line 8 body `bg-slate-950 text-slate-100`. |
| App.tsx tears down and recreates EventSource whenever activeProjectId changes | **verified** | App.tsx:70-134; the effect deps are `[authReady, activeProjectId, refreshProjectData]`. |
| LiveRunScreen truncates tool-call JSON to 110 characters | **verified** | LiveRunScreen.tsx:129 `JSON.stringify(ev.input).slice(0, 110)`. |
| SettingsDoctorScreen omits visual editing for fallbacks, effort, planning.clarify/crossReview/synthesis, concurrency, safety thresholds | **verified** | Grep shows editors only for agents, masterReviewPasses and safety.includeWorkingTreeInSnapshots. fallbackAgentId is shown read-only from the doctor report (line 165). |
| web/tsconfig.json compiles without @types/node | **incorrect** | web/tsconfig.json has no `types` array, so tsc auto-includes all visible @types packages, including the root devDependency @types/node. |
| Client heading logic must be mirrored in web/src/lib/headings.ts because of the browser/Node boundary | **incorrect** | src/engine/headings.ts has no imports and is pure TS, so it can be imported directly by the web bundle. |
| All 10 TaskLifecycleBadge states exist | **verified** | src/engine/state.ts:30-40 defines exactly 10 badges, NEW through SPLIT_COMPLETE. |
| EvaluatedTaskState exposes unansweredClarificationsCount, conflict, inFlightRuns, canApproveDirectly, requiresStaleBriefAckForApprove, canSplit, staleArtifactIds, passStatuses | **verified** | state.ts:52-86. |
| Preview requiresConfirmation is totalPlannedRuns > safety.confirmBatchAboveRuns | **verified** | configLoader.ts:315-321. |
| Live 7-heading checklist for 02-master-plan.md | **verified** | REQUIRED_PLAN_HEADINGS in headings.ts:6-14 has 7 entries. Note: validateRequiredPlanHeadings checks only h2/h3, while findMatchingMasterHeading accepts h1-h4. |
| allowAutoApproveForSplit is a Git & Safety toggle | **incorrect** | config.ts:71: it belongs to SynthesisSlotSchema (`planning.synthesis.allowAutoApproveForSplit`). |
| Agents have a 'default planner' switch | **incorrect** | AgentConfigSchema (config.ts:28-34) has only provider, model, family, effort and requireSubscriptionAuth. |
| Static asset MIME map lacks .woff2/.png/.ico/.map | **verified** | app.ts:683-694 handles only .html, .js, .css, .svg and .json; everything else is octet-stream. No Cache-Control is set. |
| Frontend tests under web/src/**/*.test.ts run via vitest.config.ts | **incorrect** | vitest.config.ts:5 has `include: ['src/**/*.test.ts']` only. An explicit include change is required (S02 implies this but phrases it as if it already exists). |
| shiki/core + shiki/engine/javascript + codeToTokens give a WASM-free, innerHTML-free render path | **unverified** | shiki is not in package.json or pnpm-lock.yaml, so the API surface can't be checked in the repo. It is plausible for shiki ≥1.x/3.x. |
| (Sibling S01) hast-util-to-jsx-runtime is already available as a transitive dependency | **verified** | pnpm-lock.yaml:1187/2695 lists hast-util-to-jsx-runtime@2.3.7 as transitive only. Under pnpm's strict node_modules a direct import still requires declaring it as a devDependency. |
| (Sibling S01) master CAS is defeated because diskSha256 is read at save time | **verified** | WorkbenchScreen.tsx:298 `expectedSha256: state.masterPlanState.diskSha256 ?? undefined`, plus SSE-triggered refreshes in App.tsx:122-128. |

## Incompatible Design Forks

### Zero-flash theme boot script placement
- **`S02`:** Inline synchronous `<script>` in `web/index.html` `<head>`.
- **`S01`:** External classic script `web/public/theme-boot.js` loaded before CSS, so `script-src 'self'` works without inline exceptions; tested in node:vm.
- **Recommendation:** Adopt S01. The external script avoids flash just as well, keeps a strict CSP possible, and can be unit-tested. Keep S02's strict value validation and try/catch.

### Client heading normalization source
- **`S02`:** Mirror `REQUIRED_PLAN_HEADINGS`/`normalizeHeadingTitle` into `web/src/lib/headings.ts` with a parity test.
- **`S01`:** Import the pure `src/engine/headings.ts` directly from the web bundle.
- **Recommendation:** Adopt S01. headings.ts has zero imports, so a mirror only adds drift risk. Limit value imports from `src/engine` to this file and enforce that with a static guard test.

### Settings route scope
- **`S02`:** `#/p/:projectId/settings?tab=visual|json`, scoped per project.
- **`S01`:** Global `#/settings?tab=doctor|agents|passes|safety|json`.
- **Recommendation:** Adopt S02's per-project route, since config and doctor are per-project API calls, together with S01's finer tab split (doctor/agents/passes/safety/json).

### Shiki rendering path
- **`S02`:** `codeToTokens` mapped to React spans; github-light / github-dark-dimmed; 14 lazy grammars.
- **`S01`:** `codeToHast` → `hast-util-to-jsx-runtime` with dual-theme CSS variables; 8 grammars; plain `<pre>` fallback.
- **Recommendation:** Use either render path, but require dual-theme CSS-variable output so a theme switch needs no re-highlight, plus a trimmed grammar set and a `<pre>` fallback. If going through hast, declare `hast-util-to-jsx-runtime` as an explicit devDependency, because it is only transitive in the lockfile and pnpm is strict.

### Server-side hardening scope
- **`S02`:** Project-ID broadcast fix plus a MIME/Cache-Control expansion only.
- **`S01`:** Adds optional brief CAS, a CSP, nosniff and Referrer-Policy on SPA responses, along with the MIME/cache changes and the broadcast fix.
- **Recommendation:** Adopt S01's superset (all additive and backward-compatible), and also add an ERROR broadcast to the clarify continue-planning catch.

### Document navigation model
- **`S02`:** Top tabs for core artifacts plus grouped dropdown pills (Suggestions, Reviews, History, Candidate) and quick-compare preset chips.
- **`S01`:** Persistent left Document Rail with collapsible groups (primary click, ⌥/hover 'Compare with…' for secondary) plus a right Inspector (Outline/Findings/Info).
- **Recommendation:** Adopt S01's rail. It scales to 20+ documents and keeps the user oriented. Add S02's quick-compare preset chips and Human Notes tab to the inspector, and keep S02's provenance popover in the header for 1-click metadata.

### Lifecycle stepper granularity
- **`S02`:** 5 stages: Brief → Clarify → Plans & Reviews → Master Plan → Approved & Split.
- **`S01`:** 8 stages: Brief → Clarify → Plans → Reviews → Master → Verified → Approved → Split.
- **Recommendation:** Prefer S02's 5 stages, because fewer nodes are read faster. Show sub-status (for example 'Verified', 'Split complete') as a caption on the current stage, derived from the same `taskPresentation` model.
