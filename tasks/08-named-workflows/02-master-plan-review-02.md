# Master Plan Review `M-R02` — APPROVED

- **Pass ID:** `sufficiency` · **Rubric:** `builtin:plan-sufficiency`
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family: `google`)
- **Target Master SHA-256:** `e38071952f49`

## Summary

Master Plan `02-master-plan.md` is approved for deterministic subtask decomposition. It provides concrete schemas, module boundaries, caller mappings, concurrency and lock semantics, error handling, security guardrails, and verification criteria grounded in the repository. All 7 directives in `notes-for-run.md` (NOTE-02) are faithfully applied, and all 14 sampled adopted entries in `data/02-findings-ledger.json` are verified in substance under their cited headings. Zero BLOCKER or MAJOR issues remain.

## Rubric Checks

| Criterion | Passed | Notes |
|---|---|---|
| Concrete data contracts, schemas, and file paths for deterministic subtask decomposition | PASS | All schema changes (RawSmartFlowsConfigSchema, WorkflowConfigSchema, GithubConfig, TaskManifestSchema, wireTypes.ts, smartflows.schema.json), the zero-import shared layering module (src/schemas/workflowLayers.ts), resolver APIs (resolveWorkflow, describeWorkflows), engine accessors (getProjectConfig, getTaskConfig, requireTaskConfig), workflowChange.ts, CLI commands, server routes, GitHub intake/sync behavior, and Web UI components are concretely specified with exact file paths and caller ownership across subtasks 1-10. |
| Error handling, concurrency, locks, and security guardrails | PASS | Error mappings (UnknownWorkflowError -> 400 UNKNOWN_WORKFLOW, WorkflowUnavailableError, 409 on refused changes, strict save vs tolerant load), concurrency controls (single resolved config per command, workflow comparison under task.lock during registerInFlightCommand, overarching plan lease released before status read and task-updated on both completion and Clarify pause, preview token CAS under task.lock, TaskOperations.token including manifest.workflow), and safety guardrails (project-only sandbox/setup/hotFiles/branchPrefix, human approval and local consent unchanged, GitHub label attribution requiring actor.type === 'User' and allowedActors without blocking the queue) are all completely specified. |
| Honor all scoped human directives in notes-for-run.md (NOTE-02) | PASS | All 7 directives in NOTE-02 are fully incorporated: (1) SKILL.md excluded from all subtasks including subtask 10 and deferred to manual update before merge; (2) Subtask 2 owns all getConfig() rename sites across src/engine, src/cli, src/server, src/github and affected tests, with typecheck and unit tests green after every subtask; (3) Subtask 8 owns shared client additions in web/src/lib/router.ts (including 'workflows' tab id) and web/src/api.ts, with Subtask 9 depending on 8; (4) plan lease ends before getTaskStatus and task-updated on Clarify pause as well as completion; (5) evaluateTaskState explicitly gates allPassesVerified and readyToMerge with !workflowIssue; (6) deriveNextAction checks workflowIssue after closed tasks and before CONFLICT only when no run is live, preserving existing priority order; (7) unusable GitHub issue workflow alerts, stays/returns queued before worktree creation, and returns false from processOne so later issues are not blocked. |
| Verification strategy and subtask build/test discipline | PASS | Verification covers unit tests for every precedence row, Node/browser parity, schema parity, engine concurrency/race/missing-workflow/rubric-identity/workflow-change cases, CLI/server/GitHub label & queue tests, web model tests, and browser E2E tests isolated to Subtask 10, with pnpm typecheck && pnpm test required after every subtask. |
| Findings ledger adoption spot-check | PASS | Sampled 14 adopted entries across all major plan sections in data/02-findings-ledger.json; every entry appears in full substance under its cited targetHeading in 02-master-plan.md. |

## Adoption Spot-Checks

| Finding ID | Target Heading | Verified in Substance | Notes |
|---|---|---|---|
| `P02-R01-A01` | `### Manifest and task creation` | YES | Verified in substance: specifies `createTask({ slug, workflow? })` resolves the workflow and reads `--brief-file` before the first `mkdir`, paired with `UnknownWorkflowError` carrying `validNames` and HTTP 400 `UNKNOWN_WORKFLOW`. |
| `P02-R01-A02` | `### Missing workflow state and recovery` | YES | Verified in substance: defines `workflowIssue: { name, reason, validNames, canChange }`, explicit `!workflowIssue` gating on `allPassesVerified` and `readyToMerge`, `needsAttention(state)` in HomeView/Sidebar/AppShell, and `deriveNextAction` recovery offering `change-workflow` or `restore-workflow`. |
| `P02-R01-A03` | `### Validation and the workflow catalog` | YES | Verified in substance: specifies `describeWorkflows(raw)` building one catalog for form, Settings, and CLI with follow-the-project, presets, project workflows, availability with reason, and resolved summary. |
| `P02-R01-A05` | `### Web UI` | YES | Verified in substance: specifies renaming updates `defaultWorkflow`, `github.workflow`, and `github.workflowLabels` together, removal is blocked while referenced, and `findAgentReferences` covers all workflows so `AgentsTab` blocks removing referenced agents. |
| `P02-R01-A09` | `### Rubric as part of pass identity` | YES | Verified in substance: specifies `evaluatePassProvenance` requiring both `passId` and `rubric` to match for exact SHA, provenance, and later passes causing revisions, noting the effect on existing projects for release notes. |
| `P02-R01-A12` | `### Subtasks and order` | YES | Verified in substance: Subtask 10 depends on all others and is the sole subtask modifying `web/e2e` and running `pnpm test:browser`, while protected repo files are untouched and `SKILL.md` is updated manually after Subtask 10. |
| `P02-R01-F01` | `### The precedence rule` | YES | Verified in substance: the four-layer precedence table explicitly applies project process overrides for tasks that follow the project (even under a named default, with default workflow slots on top) and marks overridden project slots in Settings. |
| `P01-R01-F01` | `### The precedence rule` | YES | Verified in substance: tasks that name a workflow explicitly ignore project process overrides (Layer 3) so changing `defaultWorkflow` never alters a task that names a workflow. |
| `P01-R01-A01` | `### Engine accessors and one configuration per command` | YES | Verified in substance: defines `getProjectConfig()` (renamed from `getConfig()`), tolerant `getTaskConfig(slug)`, and strict `requireTaskConfig(slug)` with a complete caller table, and Subtask 2 enumerates all call sites across `src/engine`, `src/cli`, `src/server`, `src/github`, and tests. |
| `P01-R01-F02` | `### Engine accessors and one configuration per command` | YES | Verified in substance: specifies `runPlanBatch` registering a `plan` lease before `buildDeterministicContext`, ending it before `getTaskStatus` and `task-updated` on both normal completion and Clarify pause (and on failure), plus workflow handoff and lease check for `approve --split`. |
| `P01-R01-A03` | `### Configuration schema and workflow contents` | YES | Verified in substance: project-only table column explicitly excludes `implementation.sandbox`, `setup`, `worktreeSetupCmd`, `branchPrefix`, and `hotFiles`, with strict `WorkflowConfigSchema` and a `reviewWaves`-only `integration` object. |
| `P01-R01-A04` | `### Changing the workflow of a task` | YES | Verified in substance: specifies `src/engine/workflowChange.ts` preview returning effects and a hash token recomputed and verified under `task.lock`, `(id, rubric)` comparison, approval withdrawal rules, and `manifest.workflow` in `TaskOperations.token`. |
| `P01-R01-F05` | `### GitHub workflow selection` | YES | Verified in substance: specifies `actor.type === 'User'`, full oldest-first pagination via `Link rel="next"`, keeping issues queued without blocking later issues on failed loads or unusable workflows, and adding a required valid-names list to `validateGithubSafety` and `effectiveGithubEnabled`. |
| `P01-R01-F06` | `### Run counts, Doctor and startup cleanup` | YES | Verified in substance: specifies `previewBatchCost` remaining synchronous with optional `detections` and `skipClarify`, using real pairing functions (`resolveCallableAgentId`, `assignCrossReviewers`, `selectMasterPassReviewers`), and turning `AgentUnavailableError`/`NoReviewerAvailableError` into notes. |

## Blocking Issues

_None._

## Non-Blocking Notes

- In web/src/model/taskPresentation.ts (Subtask 8), when excluding the `plan` lease from displayed agent run counts (`r?.command !== 'plan'`), keep live-run detection accepting entries without a `command` field so existing `taskPresentation.test.ts` fixtures (`[{ runId: 'r1' }]`) stay green unchanged.
- In src/engine/state.ts (Subtask 2), when gating `readyToMerge` with `!workflowIssue`, copy the returned `implementation` wire object (`{ ...implementation, readyToMerge: false }`) rather than mutating the input object.
- In src/engine/workflows.ts (Subtask 2), ensure `adoptExistingTaskFolder` writes `preset: basePreset` (matching `resolveWorkflow(raw, null).basePreset`) and leaves `workflow` absent.
- In Subtask 1, remember that `src/schemas/githubConfig.test.ts` asserts exact key parity between `GithubConfigBaseSchema` and `schemas/smartflows.schema.json` in addition to `implementationConfig.test.ts`'s recursive object count check.
