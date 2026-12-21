# Task Brief: Web UI Revamp — System-1 UX, Apple-Inspired Polish, and Light/Dark Mode

## 1. Objective

Revamp the SmartFlows Web UI (`web/` React 19 + Vite + Tailwind CSS v4 SPA, plus any helpful UI-facing adjustments in `src/server/`) so that it feels dramatically clearer, smoother, and effortless to use—guided by **System-1-thinking UX principles**, inspired by **Apple Human Interface Guidelines (HIG)**, and supporting first-class **Light Mode and Dark Mode** (plus System auto-sync).

---

## 2. Core UX & Design Pillars

### 2.1 System-1-Thinking UX (Fast, Intuitive, Zero Cognitive Friction)
- **1-Second State Comprehension:** Opening the app or any task must make three things immediately obvious without conscious decoding (System-2 effort):
  1. *Where are we right now?* (clear visual lifecycle progress without cryptic raw enum badges like `HUMAN_EDITED_DIFF_READY` or raw SHA-256 strings cluttering primary headers).
  2. *What needs my attention?* (calm, unmistakable visual priority on human gates: Clarify questions, CAS conflicts, open findings, or ready-to-approve plans).
  3. *What is the single most natural next action?* (one clear primary CTA per state, while keeping all unbounded Workbench actions—new suggestions, extra reviews, master synthesis, direct editing, notes—effortlessly accessible).
- **Progressive Disclosure Over Raw Developer Chrome:**
  - Replace dense form controls, raw `Left: ...` / `Right: ...` `<select>` dropdowns, and stacked inline drawers with scannable visual navigation (e.g., segmented controls, document sidebar/pills, clean slide-over sheets or focused modals, and collapsible metadata inspectors).
  - Keep power-user details (SHA-256 provenance, exact model/provider IDs, pass verification lineage, token counts, raw JSON config) 1 click/hover away without crowding primary reading and decision surfaces.
- **Direct Manipulation & Spatial Continuity:**
  - Comparing two suggestions (`S01` vs `S02`), inspecting `Master v1` vs `v2` diffs, jumping from a Ledger finding to its exact section in `02-master-plan.md`, or editing Markdown directly should feel cohesive and spatially anchored rather than switching disconnected modes.

### 2.2 Apple Human Interface Guidelines (HIG) Inspiration
- **Clarity:**
  - Refined typographic scale, comfortable reading measure (~65–75ch) and generous line-height/spacing for long-form Markdown plans and reviews, crisp monospace styling for code/diffs, and `tabular-nums` for live timers and token counters.
  - Human-friendly labels, iconography, and empty states across all 5 views.
- **Deference:**
  - Let the prose artifacts, diffs, and findings take center stage. Use subtle translucent surfaces (`backdrop-blur`), hairline borders, soft layered shadows, and restrained semantic accent colors rather than heavy high-contrast boxes everywhere.
- **Depth & Smoothness:**
  - Fluid, snappy micro-interactions and layout transitions (`150–240ms` spring/cubic-bezier easing, honoring `prefers-reduced-motion`).
  - Smooth streaming updates in **Live Run View** (auto-scroll with smart scroll-lock when the user scrolls up, clean collapsible thinking/tool-call rows) and smooth scroll-and-highlight when jumping to headings in the **Planning Workbench**.

### 2.3 First-Class Light Mode & Dark Mode (`Light` | `Dark` | `System`)
- **True Dual-Theme Design Token System:**
  - Design dedicated semantic tokens (background canvas, elevated surfaces, glass headers, subtle/strong borders, primary/secondary/muted text, accent states, code blocks, and green/red diff highlights) tuned specifically for **Light Mode** (clean, warm/neutral daylight legibility—never harsh inverted colors) and **Dark Mode** (deep, calm, eye-friendly contrast).
- **Zero-Flash Theme Switching & Persistence:**
  - Persist user preference (`light` | `dark` | `system`) in `localStorage`, apply before first paint in `web/index.html` so reloads never flash the wrong theme, react live to OS `prefers-color-scheme` changes in `system` mode, and expose an accessible segmented theme switcher in the top bar.
- **WCAG AA Contrast & Keyboard Accessibility:**
  - Ensure badges, diff lines, Markdown tables/code blocks, focus rings, and interactive controls meet contrast and keyboard-navigation standards in both themes.

---

## 3. Scope & Functional Invariants to Preserve

All five core SmartFlows capabilities must remain intact (and become much easier and more pleasant to use), whether kept as 5 refined top-level views or unified into a cleaner workspace shell:

1. **Inbox & Multi-Repo Switcher (`~/.smartflows/projects.json`):** Switching/registering repos, triaging tasks awaiting human direction, and creating new tasks with preset selection, 2–4+ agent pickers, and pre-batch run-count preview.
2. **Live Run View (Real-Time SSE):** Watching concurrent CLI agents (`claude`, `agy`, `codex`, `opencode`) stream thinking/tool-calls/messages with elapsed timers, usage, and per-run `-pgid` **Cancel**.
3. **Open Planning Workbench:**
   - Reading & comparing brief, suggestions (`S01..SNN`), cross-reviews, `02-decision-summary.md`, `02-master-plan.md` revisions, and decomposed `tasks/NN-*.md` DAG waves.
   - Side-by-side reader, clean unified/split diff viewer, and CAS-protected inline Markdown editor.
   - Clear UX for `staleBrief` acknowledgments, `blindnessViolated` read-audit warnings, `inactive` suggestion archiving, and 3-way `CONFLICT` resolution (*Keep Mine*, *Accept Candidate*, *Synthesize Merge*).
   - Filterable **Findings & 100% Adoption Ledger Explorer** with click-to-jump to `targetHeading`.
   - Unbounded iterations (*+ New Suggestion*, *+ Add Review + Rubric*, *Synthesize / Revise Master Plan*, *Approve & Split*)—with or without extra notes.
4. **Clarify Gate:** Clean, low-friction multiple-choice cards with recommended defaults and custom override input.
5. **Settings & Doctor:** Live CLI subscription/version/quota health readout + intuitive visual editor and raw JSON editor for `smartflows.json` (presets, agents, fallbacks, ordered `masterReviewPasses[]`, git/safety toggles).
6. **Security & Zero-Backend-Regression Invariants:** Keep `HttpOnly; SameSite=Strict` session cookie bootstrap (`#token=...` hash exchange), `Host`/`Origin` CSRF & DNS-rebinding guards, and deterministic `pnpm typecheck && pnpm test && pnpm build` passing cleanly.
