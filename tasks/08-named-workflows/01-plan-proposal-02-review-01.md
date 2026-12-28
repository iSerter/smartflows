# Cross-Review `P02-R01` of Plan Proposal `P02`

- **Reviewer:** `claude-opus` (`claude-opus-5-6`, family: `anthropic`, source: `reported`)
- **Rubric:** `builtin:cross-review`
- **Target SHA-256:** `572351f474a1`
- **Sibling Plans Compared:** `P01`

## Executive Summary

P02 is thorough and mostly accurate about the repository. It covers all four clarification topics, creation-time validation, missing-workflow recovery, server/CLI/UI surfaces and NOTE-01. It is not ready to adopt as written. Main problems: (1) it narrows the human's precedence answer, so a named default workflow never receives the project's process overrides; (2) it stores the default's name in every new task, so changing the project default silently changes open tasks and can disable builds; (3) strict config resolution in implementationOwner blocks stop, details and diff when a workflow is missing; (4) there is an unguarded race, and mixed configuration, between resolving a config and registering a lease; (5) pass verification matches only passId, so a different rubric under the same ID counts as verified; (6) issue labels are trusted without checking who applied them, and mapped labels also become intake triggers. The run-count preview also stays inaccurate. Recommendation: keep P02's detailed surfaces, tests and recovery UX, and take P01's default handling, shared resolver input, two-accessor split, lease check, rubric identity and label rules.

## Findings

### `P02-R01-F01` [MAJOR] Named default workflows never receive project process overrides, contrary to the human's answer
- **Category:** `requirements` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** The answer to `override-precedence` in 00-clarifications.md says: 'Project process overrides apply in full only when the task uses the project's default.' P02 section 1 rewrites this to 'only when a task uses the project's top-level preset default', and Branch C applies only repository facts 'whether chosen explicitly or via defaultWorkflow'. Once `defaultWorkflow: "feature"` is set, top-level `planning.*`, `implementation.enabled` and both review pass lists apply to no newly resolved task. Legacy tasks, which use the project default, lose them too. Nothing warns the user that these settings no longer work.
- **Suggested Fix:** Apply the project's process overrides whenever the resolved name is the project's default, including a named one, and then apply the workflow's own slots on top. If the master plan prefers P02's rule that one name always gives one config, record it as an explicit deviation for the human to confirm, and warn in Settings and Doctor about top-level process slots that have no effect.

### `P02-R01-F02` [MAJOR] Storing the default's name in every new task makes later default changes alter open tasks
- **Category:** `backward-compatibility` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 `createTask` persists `manifest.workflow = params.workflow ?? params.preset ?? getDefaultWorkflowName(raw)`, so a task without a choice stores e.g. `plan-standard`. Branch A applies process overrides only while that name is the default. This repository's smartflows.json uses `preset: plan-standard` with top-level `implementation.enabled: true`. If the user later sets `defaultWorkflow: feature`, every open task that stored `plan-standard` falls into Branch B, loses the project's review passes and gets `implementation.enabled: false`, possibly in the middle of a build. Today tasks simply follow the project config through `getConfig()` (src/engine/workflows.ts:402). The manifest also cannot distinguish an explicit choice from an inherited default.
- **Suggested Fix:** Store `workflow` only for an explicit choice. Leave it absent to mean 'follow the project's default', which is also the legacy rule. The form should send no name when the default stays selected. Before saving a changed default, Settings should list the open tasks it affects.

### `P02-R01-F03` [MAJOR] A missing workflow blocks stopping a running build and viewing implementation details
- **Category:** `failure-recovery` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 switches `implementationOwner` to strict `getTaskConfig(slug)`, which throws. In src/engine/workflows.ts, `stopImplementation` (3450), `dismissEscalation` (3460), `getImplementation` (3518), `getImplementationDiff` (3526) and `openArtifactGates` (3535) all go through `implementationOwner` (3320) or `requireImplementationOwner`. Deleting a workflow during a build would therefore make the graceful stop fail. GET /api/tasks/:slug/implementation and its diff route would also fail for COMPLETED tasks, contradicting P02's own edge case that such a task 'remains viewable'. GitHub sync calls `openArtifactGates` for built branches (src/github/sync.ts:712), but P02 gives only the timeout lookup a fallback.
- **Suggested Fix:** Define two task accessors: a tolerant one that returns the config plus an issue, and a strict one that throws. Use the tolerant one for status, details, diff, stop and dismiss. Use the strict one only where work starts or a gate opens. Specify what GitHub sync does when the workflow is missing. Test deletion during a live run and after completion.

### `P02-R01-F04` [MAJOR] A workflow change can race with a starting command and split one batch across two configurations
- **Category:** `concurrency` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** Commands resolve their config first and register a lease later. For example, `runSplit` resolves config, awaits status and agent detection, and only then calls `startCommand` (workflows.ts:2811-2848). `setTaskWorkflow` checks only for in-flight runs under `task.lock`, so it succeeds inside that window and the command continues with the old workflow. src/server/operations.ts states that leases 'only cover single steps, and begin seconds after the request'. `runPlanBatch` also calls `executeClarifyCheck` and `runPropose`, which each re-read the config (lines 1118 and 1275), so a switch or edit between steps mixes configurations. The `expectedActivity` guard does not close this: `TaskOperations.token` (operations.ts:105-119) contains no workflow, and a CLI process does not share the server's operation counter.
- **Suggested Fix:** Resolve the config once per command and pass it to nested steps. Pass the resolved workflow name to `registerInFlightCommand`, compare it with the manifest under `task.lock`, and refuse on a mismatch before any agent starts. Refuse a workflow change while a server operation is accepted. Add `manifest.workflow` to the activity token, and test the race.

### `P02-R01-F05` [MAJOR] Pass verification ignores the rubric, so another workflow's review can satisfy a different pass
- **Category:** `correctness` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `evaluatePassProvenance` selects reviews with `r.passId === pass.id` only (src/engine/state.ts:458). With named workflows, `feature.security` may use `builtin:security` while `payments.security` uses a stricter project rubric. After a switch the old review verifies the new pass, so P02's impact preview reports nothing outdated and keeps the approval. The data needed to prevent this exists: `MasterReviewArtifactSchema` stores `rubric`. P02 does not mention the problem.
- **Suggested Fix:** Require the review's `rubric` to match the pass's rubric for both exact-SHA and provenance verification. Add a test that switches between two workflows with the same pass ID and different rubrics. State the effect on existing projects that change a pass's rubric, because their pass will become open.

### `P02-R01-F06` [MAJOR] Label fallback trusts labels without checking who applied them, and mapped labels become triggers
- **Category:** `security` · **Anchor:** `P02 → 5. Security & Policy Guardrails`
- **Evidence:** In Stage 1, step 2 takes the first `labelWorkflows` key present in `issue.labels`. That list does not say who applied a label. A slash command from an allowed actor would therefore pick up a label set by someone outside `allowedActors`, although section 5 claims that selection is gated by `allowedActors`. In addition, `candidatesFromIssueEvents` would accept every mapped label as an intake trigger. Mapping a common label such as `bug` would start a planning batch, and use subscription quota, whenever an allowed actor applies it. The brief asks only for choosing a workflow by label.
- **Suggested Fix:** Let mapped labels select only, and keep `triggers.label` and the slash command as the only triggers. During intake, read the issue's `labeled` events and accept a mapped label only if it is still present and was applied by an allowed actor. Define the order for several labels and the behavior when events cannot be loaded. If labels should also trigger, make that an explicit setting.

### `P02-R01-F07` [MAJOR] Using the task's config does not make the previewed run count accurate
- **Category:** `requirements` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** The brief requires that 'the preview shows the run count that is really planned'. P02 changes only which config `previewBatchCost` receives. The function (src/engine/configLoader.ts:984) always counts Clarify when enabled, although `runPlanBatch` skips it once answered for the current brief (workflows.ts:1049-1055). For `all-peers` it counts `Math.max(1, planners.length - 1)`, so one planner gets one review, while `assignCrossReviewers` returns no peer for it. It also ignores unavailable agents and same-family rules in src/engine/pairing.ts. P02's parity test would expose this, but no design step fixes it.
- **Suggested Fix:** Build the plan, propose and master counts with `assignCrossReviewers` and the real pass reviewer selection, using cached detections. Count Clarify only if it would run. Test for each preset that the preview equals the number of fake-agent starts when Clarify asks nothing.

### `P02-R01-F08` [MODERATE] One dangling reference in smartflows.json blocks the whole project
- **Category:** `resilience` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** `validateWorkflowDefinitions` runs on every `loadProjectConfig` and throws for an unknown `github.workflow`, an unknown `labelWorkflows` target, or any broken custom workflow. `loadProjectConfig` is behind `getConfig()`, task lists and GET /api/config. Deleting a workflow by hand while a label still points to it would therefore make every task and the Settings page fail, instead of reaching P02's own `missingWorkflow` recovery. The existing rule is the opposite: src/schemas/githubSafety.ts says an unsafe enabled config is treated as disabled 'so local workflows are never locked out'.
- **Suggested Fix:** Refuse these references strictly on save. On load, treat invalid GitHub targets as GitHub safety issues that turn automation off with an alert. Decide explicitly whether one broken workflow may block unrelated tasks. Marking only that workflow unavailable would fit the recovery design better.

### `P02-R01-F09` [MODERATE] Any workflow change can withdraw a valid approval of a human-edited plan
- **Category:** `correctness` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 sets `approvalOutdated` when an approval exists and `outdatedMasterPasses.length > 0`, where that list holds every unverified pass of the new config. A human may approve an edited plan with unverified passes: `canApproveDirectly` accepts `allPassesVerified || humanEditedOnDisk` (src/engine/state.ts:288-295). Switching such a task to a workflow with identical passes would still clear the approval. The edge-case table is also inaccurate for these plans: without an approval, a human-edited plan with valid headings and ledger gets `HUMAN_EDITED_DIFF_READY`, not `MASTER_NEEDS_REVISION` (state.ts:276-281).
- **Suggested Fix:** Withdraw the approval only if the new workflow has an unverified pass that was not already open under the old one, compared by ID and rubric. Cover human-edited plans and `APPROVED_AUTO` in tests, and correct the expected badge.

### `P02-R01-F10` [MODERATE] Per-workflow sandbox settings let a label change isolation and split the shared slot limit
- **Category:** `security` · **Anchor:** `P02 → 5. Security & Policy Guardrails`
- **Evidence:** P02 allows the full `implementation.sandbox` slot in a workflow. A mapped GitHub label could then move a later build from Docker to `local` or widen `setupAllowedHosts`. Local consent still applies, but a wider host list inside a sandbox needs no consent. Also, `getSandboxRegistry` keys registries by `[image, maxConcurrent]` (workflows.ts:350-351), and each registry has its own `Limiter` (src/sandbox/registry.ts:267). Two workflows with different values therefore get separate slot pools and can together exceed the project's `maxConcurrent`. P02 presents this as useful isolation.
- **Suggested Fix:** Make `implementation.sandbox` project-only in the first version. The clarification lets a workflow override any 'allowed' slot, so this is compatible. If it stays allowed, keep `maxConcurrent` project-wide, share one limiter, and show backend and host changes in the workflow summary and change preview.

### `P02-R01-F11` [MODERATE] Replacing getConfig() directly breaks folders that contain only a brief
- **Category:** `correctness` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 tells the engine to switch task methods from `this.getConfig()` to `this.getTaskConfig(slug)`, which reads the manifest. These methods load the config before `requireTask`, for example `runPlanBatch` at workflows.ts:998 and 1006. `requireTask` is what adopts a folder with only `00-task-brief.md` and creates its manifest (lines 674-684). `loadManifest` reads the file directly, so `smartflows plan` on such a folder would fail before adoption. P02 also does not say what `adoptExistingTaskFolder` writes, although it states that all newly created tasks write `manifest.workflow`.
- **Suggested Fix:** Specify the order: load the project config, resolve the location, call `requireTask`, then resolve the task config from the manifest. Define the workflow of adopted folders, preferably none, and add a regression test for a folder with only a brief.

### `P02-R01-F12` [MODERATE] The three-branch precedence logic would exist twice, in Node and in the browser
- **Category:** `maintainability` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** The browser has its own resolver, `computePreviewEffective` in web/src/model/settingsModel.ts:352, because Settings previews unsaved drafts. P02 adds branches, `extends` chains and split `integration` handling to `resolveEffectiveConfig`, and separately plans a browser `resolveWorkflowPreview`. It names no shared code and no test that compares the two results, so Settings could show a different workflow than the engine runs.
- **Suggested Fix:** Put layering into one pure module without Node or Zod imports that reduces raw config plus workflow name to an ordinary raw config, and feed both existing resolvers from it. Add a test that compares browser and server results for a set of configs.

### `P02-R01-F13` [MINOR] The workflow name pattern does not exclude `constructor` or `prototype`
- **Category:** `security` · **Anchor:** `P02 → 5. Security & Policy Guardrails`
- **Evidence:** P02 says twice that `/^[a-z0-9][a-z0-9._-]{0,63}$/` prevents `__proto__`, `constructor` and `prototype`. Only `__proto__` is excluded, because it starts with an underscore. The other two consist of lowercase letters and match. The planned `Object.hasOwn` lookups are the protection that actually works.
- **Suggested Fix:** Correct the claim, require `Object.hasOwn` in every lookup, including the browser and the label map, and test the name `constructor`. Reserve these names explicitly if they should be refused.

### `P02-R01-F14` [MINOR] Custom agents from the New Task form are lost after a Clarify pause
- **Category:** `requirements` · **Anchor:** `P02 → 3. Proposed Architecture & Data Flow`
- **Evidence:** P02 keeps the agent picker and sends `{ agents }` with the first plan request. If Clarify asks questions, planning continues through POST /clarify, which calls `runPlanBatch({ slug, skipClarify: true })` without agents (src/server/app.ts:721). The user's agents are silently replaced by the workflow's planners. This remains a case in which the form and the task page lead to different runs.
- **Suggested Fix:** Remove the one-off agent picker from this form, since named workflows and the Propose sheet cover the need. Otherwise carry the choice through the Clarify pause and test it.

## Must-Adopt Ideas

- **`P02-R01-A01` (P02) — Validate the workflow before creating any folder, with an error that carries all valid names:** `UnknownWorkflowError` with `validNames`, raised before the first `mkdir`, fixes the corrupt-manifest bug for the CLI, API and GitHub intake in one place and meets the acceptance criterion directly.
- **`P02-R01-A02` (P02) — Keep tasks with a missing workflow readable, and offer recovery where the user sees them:** A structured `missingWorkflow` state with available names, a 'Needs your attention' entry and a 'Change workflow' next action turns a config mistake into a guided fix instead of an `UNREADABLE` task.
- **`P02-R01-A03` (P02) — Workflow catalog with availability and a resolved summary:** One server-built catalog for the form, Settings and CLI, with `available` and `unavailableReason`, prevents promises such as a security pass that never runs. It also handles presets whose agents the project removed.
- **`P02-R01-A04` (P02) — Per-task config in every surface that starts or previews work:** P02 names the CLI commands, `refuseEarly`, `loadImplementationPreview`, the preview route and startup sandbox cleanup. Missing any of them would leave the original bug in place there.
- **`P02-R01-A05` (P02) — Rename in Settings updates all config references, and agent removal checks workflows:** Updating `defaultWorkflow` and the GitHub references together avoids dangling names, and extending `findAgentReferences` to workflows prevents saving a config that no longer resolves.
- **`P02-R01-A06` (P01) — Leave the workflow absent for tasks that follow the project's default:** One rule covers legacy tasks and new default tasks, keeps today's behavior when the project config changes, and records an explicit choice as such.
- **`P02-R01-A07` (P01) — Separate project, tolerant task and strict task accessors, and remove the ambiguous `getConfig()`:** Renaming forces a decision at every call site and keeps stop, details and diff usable when a workflow is missing.
- **`P02-R01-A08` (P01) — One configuration per command, checked against the manifest when the lease is registered:** This closes the race between a workflow change and a starting command, also across processes, and prevents a batch from mixing two configurations.
- **`P02-R01-A09` (P01) — Compare the rubric as part of a master pass's identity:** Without it, a review made under another workflow can verify a pass with the same ID and preserve an approval that should be withdrawn.
- **`P02-R01-A10` (P01) — One shared, import-free layering module for Node and the browser:** Reducing a workflow to an ordinary raw config leaves both existing resolvers in place and avoids two implementations of the precedence rule.
- **`P02-R01-A11` (P01) — Compute run counts with the real reviewer selection:** This is needed for the acceptance criterion that the preview shows the planned run count. Loading the right config alone does not achieve it.
- **`P02-R01-A12` (P02) — A single final integration subtask owns the browser tests:** NOTE-01 requires it: this subtask depends on all others, updates `web/e2e` and is the only one with `pnpm test:browser` among its verify commands. smartflows.json, AGENTS.md and CLAUDE.md stay unchanged.

## Codebase & CLI Fact-Checks

| Claim | Verdict | Evidence |
|---|---|---|
| `SmartFlowsEngine.getConfig()` takes no task, and no engine step reads `manifest.preset`. | **verified** | src/engine/workflows.ts:402-404 returns `loadProjectConfig(this.configRoot).effective`. A search for `preset` in src/engine finds only writes to the manifest (lines 702 and 826) and no read of `manifest.preset`. |
| NewTaskSheet offers only two presets and always overrides `reviewsPerPlan`. | **verified** | web/src/features/home/NewTaskSheet.tsx:11 defines the two-value type, line 63 computes `'all-peers'` or 1, and line 99 always sends `{ agents, reviewsPerPlan }`. |
| The preview route lays `body.preset` over the full raw project config, so project process overrides still mask the preset. | **verified** | src/server/app.ts:736-738 calls `resolveEffectiveConfig({ ...raw, preset: body.preset })`, and otherwise uses `engine.getConfig()`. |
| `createTask` writes an invalid preset without validation, which makes the task unreadable. | **verified** | src/cli/bin.ts:309 casts the option to `PresetName`. workflows.ts:826 writes it with `writeJsonAtomic`, while `TaskManifestSchema.preset` is the strict enum (src/schemas/artifacts.ts:409) that `loadManifest` parses. |
| CLI help for `--preset` lists only `plan-standard` and `plan-deep`. | **verified** | src/cli/bin.ts:201, 238 and 301. `PresetNameSchema` in src/schemas/config.ts:22-27 has four values. |
| Worktree delegates read configuration from the primary repository. | **verified** | `getOrCreateDelegate` passes `configRoot: this.configRoot` (workflows.ts:439-450), and `getConfig` reads from `configRoot`. |
| The `WorkflowNameSchema` pattern prevents `__proto__`, `constructor` and `prototype`. | **incorrect** | `/^[a-z0-9][a-z0-9._-]{0,63}$/` matches both `constructor` and `prototype`. Only `__proto__` is refused. |
| `expectedActivity` ensures that stale tabs cannot race after a workflow change. | **incorrect** | The token inputs in src/server/operations.ts:105-119 contain no workflow or config. A change made by the CLI in another process does not alter the token. A change through the server alters it only through the operation counter. |
| Workflow selection by label is gated by `github.allowedActors`. | **incorrect** | `classifyCandidates` checks the actor of the triggering event only (src/github/triggers.ts:191). P02's step 2 reads `issue.labels`, which does not contain who applied each label. |
| Differing sandbox images and limits are isolated by `getSandboxRegistry(taskConfig)`. | **verified** | workflows.ts:350-360 keys registries by image and `maxConcurrent`. The side effect is that each registry has a separate limiter (src/sandbox/registry.ts:267), so the limit is no longer shared. |
| Keeping `manifest.preset` as a root preset keeps new manifests readable for older versions. | **verified** | `TaskManifestSchema` is not strict (artifacts.ts:404-450), so older code can parse it. However, Zod drops the unknown `workflow` key, so the next manifest save by an older version would remove the task's workflow without a message. |
| After switching to a workflow with a new unverified pass, the badge becomes `MASTER_NEEDS_REVISION`. | **incorrect** | This holds for agent-written plans only. A human-edited plan with valid headings and ledger becomes `HUMAN_EDITED_DIFF_READY` first (src/engine/state.ts:276-281). |
| `hasImplementationRecords(taskDir)` can decide whether implementation has started. | **unverified** | No such function is exported from src/engine/implementation/records.ts, and P02 does not list it as new. `loadImplementationRecords` (line 190) exists and could support it. The plan must define which records count as started. |

## Incompatible Design Forks

### What a task stores when the user keeps the default workflow
- **`P02`:** Always store a name. Without a choice, store the project's current default. An absent name identifies a legacy task only.
- **`P01`:** Store a name only for an explicit choice. An absent name means the project's default, for old and new tasks.
- **Recommendation:** P01. It keeps today's live behavior and needs no special legacy case. With P02, changing the project's default removes process overrides from open tasks that stored the old name.

### Whether project process overrides apply to a named default workflow
- **`P02`:** Never. A named workflow resolves to the same config whether it is the default or chosen explicitly.
- **`P01`:** Yes. The default receives all project overrides, then its own slots. Any other workflow receives repository facts only.
- **Recommendation:** P01, because it matches the wording of the human's answer. Its drawback is that a named workflow's config changes when it becomes or stops being the default, so Settings must show this before saving.

### Whether workflows may extend other workflows
- **`P02`:** `extends` accepts presets and other workflows, with cycle detection, chained layers and cascading renames. It defaults to `plan-standard`.
- **`P01`:** `extends` is required and accepts built-in presets only.
- **Recommendation:** P01 for the first version. The brief calls workflow inheritance optional, and it can be added later without breaking files. A required `extends` also avoids a hidden base.

### Whether a workflow may contain sandbox and setup settings
- **`P02`:** Every implementation slot is allowed, including `sandbox`, `setup` and `worktreeSetupCmd`.
- **`P01`:** `sandbox`, `setup`, `worktreeSetupCmd`, `branchPrefix` and `hotFiles` stay project-only.
- **Recommendation:** P01, at least for `sandbox`. A GitHub label then cannot change isolation, and the sandbox slot limit stays shared. The setup fields carry less risk and could be allowed later if there is a need.

### How GitHub labels choose a workflow
- **`P02`:** Mapped labels both trigger an intake and choose the workflow. Otherwise the first mapped label on the issue counts, without checking who set it.
- **`P01`:** Mapped labels only choose. The newest label still present and applied by an allowed actor wins, based on the issue's label events.
- **Recommendation:** P01. It avoids unexpected planning runs from ordinary labels and enforces the allowlist. It costs one more API read per intake, and the documentation must say to set the workflow label before the planning label.

### Agent selection in the New Task form
- **`P02`:** Keep the agent picker, preset it from the workflow, and send agents only when customized.
- **`P01`:** Remove the picker and the review override. One-off agents stay available in the Propose sheet and with `plan --agents`.
- **Recommendation:** P01. It guarantees that the form and the task page start the same run, also after a Clarify pause, where one-off agents are lost today. If the picker is considered essential, the choice must survive that pause.

### Handling of invalid workflow references when a config is loaded
- **`P02`:** Loading fails for any invalid workflow, default or GitHub reference.
- **`P01`:** Invalid workflows and defaults fail. Invalid GitHub targets only turn automation off with an alert, while saving is still refused.
- **Recommendation:** P01, because it follows the existing GitHub safety rule that local work is never locked out. The master plan should also consider marking a single broken workflow unavailable instead of failing the whole project.
