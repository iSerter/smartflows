# Task Clarifications

- **Generated At:** 2026-12-29T06:19:55.402Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `18746b931c18`

## scope: The brief lists 38 independent follow-ups and gives no priorities. How much of it should this task's plan deliver?

- **Why code cannot answer:** The code shows which items are still open, but not which ones you want now. The choice decides whether the plan is a focused set of fixes or a very large build with new settings, UI and data formats.
- **Default:** Core reliability, speed and visibility: fix the wrong behavior and the build time, findings, progress and interruption items (mainly 8-16, 22, 24-38), and defer the agent settings redesign (17-21) and CLI research (1-5)
- **Options:**
  - Core reliability, speed and visibility: fix the wrong behavior and the build time, findings, progress and interruption items (mainly 8-16, 22, 24-38), and defer the agent settings redesign (17-21) and CLI research (1-5)
  - Everything: plan all 38 items in this task, ordered by priority
  - Only clear bugs and small fixes (such as 8, 10, 14, 15, 22, 24, 29, 30, 37, 38), and defer every new feature or setting
  - Only build time, findings and interruptions (24-28 and 34-38)
- **Answer:** **Core reliability, speed and visibility: fix the wrong behavior and the build time, findings, progress and interruption items (mainly 8-16, 22, 24-38), and defer the agent settings redesign (17-21) and CLI research (1-5)** _(answered at 2026-12-29T06:23:55.441Z)_

## cli-agents-package: Some items (such as 1 and 3, and possibly 2 and 4) may need changes in the separate package `@iserter/cli-agents`. May this task depend on such changes?

- **Why code cannot answer:** This repository only consumes the published version ^0.4.0. It does not say whether you are willing to change and release the other package as part of this task, and a build here cannot edit it.
- **Default:** No: change only this repository, and write down the needed `@iserter/cli-agents` changes as a separate follow-up
- **Options:**
  - No: change only this repository, and write down the needed `@iserter/cli-agents` changes as a separate follow-up
  - Yes: I will release a new `@iserter/cli-agents` version first, and the plan should specify what it must contain
  - Yes, but only as optional last subtasks that do not block the rest
- **Answer:** **you can change and release iserter/cli-agents too. I own that repo. it's already cloned on my computer. I can publish to npm after you release to github** _(answered at 2026-12-29T06:23:55.441Z)_

## minor-findings: What should happen to `MODERATE` and `MINOR` code review findings, which are recorded today but not acted on (item 28)?

- **Why code cannot answer:** The brief names several alternatives. They trade extra agent runs and build time against quality, and that is a product decision.
- **Default:** Pass them to a later subtask that owns the file, and list those still open with `READY_TO_MERGE`, without extra agent runs
- **Options:**
  - Pass them to a later subtask that owns the file, and list those still open with `READY_TO_MERGE`, without extra agent runs
  - Do the same, and also run one final clean-up step for those still open
  - Only list them with `READY_TO_MERGE`, and let the human decide
  - List them with `READY_TO_MERGE`, and let the human start an optional clean-up step from there
- **Answer:** **List them with `READY_TO_MERGE`, and let the human start an optional clean-up step from there** _(answered at 2026-12-29T06:23:55.441Z)_

## agents-folder: How should local builds treat files under `.agents/`, such as the shipped `SKILL.md` (item 12)?

- **Why code cannot answer:** The code deliberately treats these paths as agent configuration that a builder could use to influence later agent runs. Whether to relax that protection is a decision about accepted risk, and the brief leaves both options open.
- **Default:** Keep the protection: tell the split that such files cannot be built locally, and list them as manual work for the human
- **Options:**
  - Keep the protection: tell the split that such files cannot be built locally, and list them as manual work for the human
  - Allow a path under `.agents/` if the subtask owns it and a human has accepted it, and show reviewers the changed version
  - Allow only `.agents/skills/**` under those conditions, and keep everything else protected
- **Answer:** **Keep the protection: tell the split that such files cannot be built locally, and list them as manual work for the human** _(answered at 2026-12-29T06:23:55.441Z)_
