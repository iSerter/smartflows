# Task Clarifications

- **Generated At:** 2026-12-21T07:29:20.380Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `2664683266f2`

## navigation-shell: Should the revamp keep the 5 separate top-level views, or merge them into a single workspace shell (a project/task sidebar with the Workbench as the main area, Clarify shown inline or as a sheet, and Live Runs as a docked panel)? Should views also get URL routes so they can be deep-linked?

- **Why code cannot answer:** The brief leaves this open on purpose ('whether kept as 5 refined top-level views or unified into a cleaner workspace shell'). Right now App.tsx switches screens through local state with no router, so the code shows what exists today, not which information architecture you want.
- **Default:** Unified workspace shell (sidebar + task-centric main area, Clarify inline/sheet, Live Runs as dockable panel) with hash-based deep links
- **Options:**
  - Unified workspace shell (sidebar + task-centric main area, Clarify inline/sheet, Live Runs as dockable panel) with hash-based deep links
  - Keep 5 refined top-level views, add hash-based deep links
  - Unified workspace shell, no URL routing (state-only navigation as today)
  - Keep 5 refined top-level views, state-only navigation as today
- **Answer:** **Unified workspace shell (sidebar + task-centric main area, Clarify inline/sheet, Live Runs as dockable panel) with hash-based deep links** _(answered at 2026-12-21T07:31:47.837Z)_

## new-dependencies: Can the revamp add new frontend dependencies (for example, headless accessible primitives like Radix UI, an animation library like Motion, a lightweight router, or a syntax highlighter like Shiki), or should it stick to the current stack (React 19, Tailwind v4, lucide-react, react-markdown, remark-gfm, diff)?

- **Why code cannot answer:** package.json only lists today's dependencies. It doesn't say how strict you want to be about bundle size or supply chain for an npm-published local tool, and that choice changes how the sheets, segmented controls, transitions, and code highlighting get built.
- **Default:** Allow only headless a11y primitives (e.g., Radix); hand-roll animations with CSS transitions
- **Options:**
  - Allow a small, curated set of well-maintained deps (e.g., Radix primitives + Motion + Shiki) where they materially improve a11y/polish
  - Allow only headless a11y primitives (e.g., Radix); hand-roll animations with CSS transitions
  - Zero new runtime dependencies — build everything with existing stack + CSS
- **Answer:** **Allow a small, curated set of well-maintained deps (e.g., Radix primitives + Motion + Shiki) where they materially improve a11y/polish** _(answered at 2026-12-21T07:31:47.837Z)_

## viewport-target: Which screen sizes should the revamped UI fully support?

- **Why code cannot answer:** The brief doesn't mention responsiveness. The current layout uses max-w-7xl with some flex-wrap, but that doesn't say whether tablet or phone use matters for this localhost daemon UI. The answer decides whether side-by-side diffs, sidebars, and inspectors need collapsed layouts for small screens.
- **Default:** Desktop/laptop first (≥1024px fully polished), graceful but basic degradation below
- **Options:**
  - Desktop/laptop first (≥1024px fully polished), graceful but basic degradation below
  - Desktop + tablet (≥768px) fully polished
  - Fully responsive down to mobile phones (≥375px)
- **Answer:** **Desktop/laptop first (≥1024px fully polished), graceful but basic degradation below** _(answered at 2026-12-21T07:31:47.837Z)_

## default-theme: What theme should a first-time user (with no stored preference) see?

- **Why code cannot answer:** Today index.html hard-codes class="dark". The brief adds a Light/Dark/System preference but doesn't say which one is the default.
- **Default:** System (follow OS prefers-color-scheme)
- **Options:**
  - System (follow OS prefers-color-scheme)
  - Dark (preserve current look by default)
  - Light
- **Answer:** **System (follow OS prefers-color-scheme)** _(answered at 2026-12-21T07:31:47.837Z)_
