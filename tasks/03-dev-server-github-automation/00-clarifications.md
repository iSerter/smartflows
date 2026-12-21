# Task Clarifications

- **Generated At:** 2026-12-21T09:12:01.963Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `c2ed9215b924`

## pr-timing: When should the poller push the `smartflows/<slug>` branch and open the Draft PR for an issue-triggered task?

- **Why code cannot answer:** The brief requires a Draft PR and gate comments but doesn't say when the PR first appears or how often the branch gets updated. That choice decides how much noise GitHub sees and what the PR contains, and it's a product decision.
- **Default:** Open the Draft PR at the first human gate (e.g. NEEDS_CLARIFICATION or WORKBENCH_READY) with the artifacts so far, then push updates at every later gate pause
- **Options:**
  - Open the Draft PR at the first human gate (e.g. NEEDS_CLARIFICATION or WORKBENCH_READY) with the artifacts so far, then push updates at every later gate pause
  - Comment on the Issue only, with Workbench links, during planning; open the Draft PR only once MASTER_VERIFIED is ready for approval
  - Open the Draft PR right after intake (brief snapshot commit), then push after every completed stage
- **Answer:** **Open the Draft PR at the first human gate (e.g. NEEDS_CLARIFICATION or WORKBENCH_READY) with the artifacts so far, then push updates at every later gate pause** _(answered at 2026-12-21T09:16:02.606Z)_

## github-replies: Can allowlisted actors move a paused run forward from GitHub itself, for example by answering clarifications or approving with a reply or slash comment, or do gates have to be resolved in the Workbench?

- **Why code cannot answer:** The brief says 'post status comments with Workbench links' but doesn't say whether GitHub comments are also an input channel past intake. That changes scope a lot: comment parsing, more prompt-injection surface, and approval semantics.
- **Default:** Workbench only: GitHub comments just trigger intake; every gate is resolved through the linked Workbench
- **Options:**
  - Workbench only: GitHub comments just trigger intake; every gate is resolved through the linked Workbench
  - Allow a small set of slash commands from allowlisted actors (e.g. `/smartflows approve`, `/smartflows cancel`); clarifications still go through the Workbench
  - Full GitHub round-trip: allowlisted actors can answer clarifications and approve through issue/PR comments
- **Answer:** **Workbench only: GitHub comments just trigger intake; every gate is resolved through the linked Workbench** _(answered at 2026-12-21T09:16:02.606Z)_

## task-location: Where should issue-triggered task runs live and write their `tasks/<slug>/` artifacts?

- **Why code cannot answer:** The brief forbids `git checkout` in the primary tree but doesn't say whether the user should also see the task in their primary checkout's `tasks/` folder. That's a UX choice about local visibility versus keeping the checkout fully isolated.
- **Default:** Run entirely inside a dedicated external git worktree on `smartflows/<slug>`; the primary checkout is never touched and the task shows up in the Web UI through the worktree
- **Options:**
  - Run entirely inside a dedicated external git worktree on `smartflows/<slug>`; the primary checkout is never touched and the task shows up in the Web UI through the worktree
  - Write artifacts into the primary checkout's `tasks/<slug>/` (untracked, like local tasks), then mirror them into `refs/heads/smartflows/<slug>` with plumbing commits for push
- **Answer:** **Run entirely inside a dedicated external git worktree on `smartflows/<slug>`; the primary checkout is never touched and the task shows up in the Web UI through the worktree** _(answered at 2026-12-21T09:16:02.606Z)_
