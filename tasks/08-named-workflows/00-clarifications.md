# Task Clarifications

- **Generated At:** 2026-12-28T06:37:59.250Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `22a106c2af79`

## override-precedence: When a task chooses a workflow or built-in preset other than the project's default, what should happen to the project's own top-level overrides (`agents`, `planning.*`, `implementation.*`)?

- **Why code cannot answer:** Today there is only one layer: project overrides replace the slots of a single preset. The brief leaves the combination rule open. Its criteria also pull in two directions: a task with `plan-deep` must get that preset's planners, effort, reviews and passes, but a project such as this one overrides `agents` (which includes effort), `checks` and review passes at the top level. Which intent wins is a product decision.
- **Default:** The chosen workflow or preset wins for what defines its process (planning slots, review passes, effort, implementation on/off). Project overrides still supply the facts about the repository (agent models, checks, setup, sandbox) and apply in full only to the project's default.
- **Options:**
  - Project overrides are shared by all workflows, and only slots written inside a named workflow beat them: built-in preset < project overrides < workflow's own slots. A project override of a slot also applies to a task that picks `plan-deep`.
  - The chosen workflow or preset wins for what defines its process (planning slots, review passes, effort, implementation on/off). Project overrides still supply the facts about the repository (agent models, checks, setup, sandbox) and apply in full only to the project's default.
  - The chosen workflow or preset stands alone: project `planning` and `implementation` overrides apply only to tasks that use the project's default, and a workflow must repeat everything it needs, including checks and setup.
- **Answer:** **The chosen workflow or preset wins for what defines its process: all planning slots, codeReviewPasses, integrationReviewPasses, reviewWaves and implementation.enabled. The project's top-level overrides supply the repository facts to every workflow: agents (each with its model AND effort), fallbacks, checks, worktreeSetupCmd, setup, builder, sandbox. If the project does not override agents, the preset's own agents and effort apply. A named workflow may override any allowed slot itself, and that wins over everything. Slots are always replaced as a whole, never merged; effort is not split from an agent, because some model names contain it. Project process overrides apply in full only when the task uses the project's default. Consequence that is accepted: in a project that enables builds at the top level, a task with plan-deep does not build.** _(answered at 2026-12-28T07:27:26.101Z)_

## workflow-edit-lifetime: When a workflow is edited, renamed or deleted in the settings, what should happen to tasks that already use it?

- **Why code cannot answer:** The engine currently reads the project configuration live at every step, so a change to the review passes can already change a task's computed approval state. Whether named workflows should keep that behavior or protect tasks in progress is a choice between predictability and easy correction. The brief asks for a comparison and states no preference.
- **Default:** Read live: the task stores only the name. Edits apply to open tasks from their next step. A task whose workflow is missing stops with a clear message until another workflow is chosen.
- **Options:**
  - Read live: the task stores only the name. Edits apply to open tasks from their next step. A task whose workflow is missing stops with a clear message until another workflow is chosen.
  - Store a copy in the task at creation: later edits never affect it, and a deleted workflow does no harm. Taking over a newer version is an explicit action.
  - Hybrid: read live until the master plan is approved, then freeze a copy for split, build and code reviews.
- **Answer:** **Read live: the task stores only the name. Edits apply to open tasks from their next step. A task whose workflow is missing stops with a clear message until the workflow is restored or another one is chosen.** _(answered at 2026-12-28T07:27:26.101Z)_

## existing-tasks-preset: How should tasks created before this feature be treated? Their manifest already contains a `preset` that never had any effect.

- **Why code cannot answer:** The manifest always contains a preset, either chosen by the user or copied from the project's default at that time, and nothing records which of the two it was. The code therefore cannot show whether a user expects the stored value to start counting, which could change the agents, passes or approval state of open tasks.
- **Default:** Ignore the old value: existing tasks keep using the project's configuration as before, and a user can explicitly assign a workflow to them.
- **Options:**
  - Ignore the old value: existing tasks keep using the project's configuration as before, and a user can explicitly assign a workflow to them.
  - Honor the old value for all existing tasks from the upgrade on, and mention it in the release notes.
  - Honor the old value only for tasks without any proposals yet. Tasks that have started keep the project's configuration.
- **Answer:** **Ignore the old value: existing tasks keep using the project's configuration as before, and a user can explicitly assign a workflow to them.** _(answered at 2026-12-28T07:27:26.101Z)_

## change-workflow-after-creation: Should a user be able to change a task's workflow after it was created, and until when?

- **Why code cannot answer:** No such action exists today, and the brief lists this as an open question without including it in the goals or acceptance criteria. It decides whether this task needs an additional CLI command, API route and control on the task page, and whether finished reviews and approvals may become outdated because of a switch.
- **Default:** Yes, until the implementation starts. The user first sees which passes or approvals become outdated, and existing artifacts are kept.
- **Options:**
  - No: the workflow is fixed at creation. To use another one, create a new task.
  - Yes, until the first proposal starts. After that it is fixed.
  - Yes, until the implementation starts. The user first sees which passes or approvals become outdated, and existing artifacts are kept.
  - Yes, at any time when no run is active, including during the implementation, for the remaining steps.
- **Answer:** **Yes, until the implementation starts. The user first sees which passes or approvals become outdated, and existing artifacts are kept.** _(answered at 2026-12-28T07:27:26.101Z)_
