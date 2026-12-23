# Task Clarifications

- **Generated At:** 2026-12-23T09:36:07.572Z
- **Clarifier Agent:** `claude-opus`
- **Brief SHA-256:** `54db795d75af`

## amend-split-scope: When `split` is run again after some tasks have already landed, it uses a separate amend prompt (`buildAmendSplitPrompt`) that the brief does not mention. How far should the sizing rules and soft target apply to amend splits?

- **Why code cannot answer:** The code shows that amend mode is a separate prompt and payload that keeps landed tasks frozen and prefers leaving unlanded tasks unchanged. The brief names only `buildSplitTaskGraphPrompt` and neither includes nor excludes amend mode. Whether an already oversized graph should be flagged or consolidated during an amend is a scope decision.
- **Default:** Apply the sizing rules to new and changed tasks only, and show over-target feedback for the whole graph without asking the decomposer to consolidate existing unlanded tasks
- **Options:**
  - Apply the sizing rules to new and changed tasks only, and show over-target feedback for the whole graph without asking the decomposer to consolidate existing unlanded tasks
  - Apply the sizing rules and target fully, and encourage the decomposer to merge undersized unlanded tasks during an amend
  - Leave amend splits out of scope: change only the initial split prompt and its feedback
- **Answer:** **Apply the sizing rules to new and changed tasks only, and show over-target feedback for the whole graph without asking the decomposer to consolidate existing unlanded tasks** _(answered at 2026-12-23T09:38:04.486Z)_
