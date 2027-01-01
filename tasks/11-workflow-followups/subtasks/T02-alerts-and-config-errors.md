# T02: Sandbox login alerts, build problems per workflow and save error paths

- **Wave:** 1
- **Depends On:** `T01`
- **Owned Paths:** `src/engine/alerts.ts`, `src/engine/alerts.test.ts`, `src/engine/configLoader.ts`, `src/engine/configLoader.implementation.test.ts`, `src/engine/configLoader.workflows.test.ts`, `src/engine/pairing.ts`, `src/cli/implementCommands.ts`, `src/cli/implementCommands.test.ts`, `web/src/features/settings/DoctorTab.tsx`, `web/src/features/settings/implementationSettings.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm test src/engine/alerts.test.ts src/engine/configLoader.implementation.test.ts src/engine/configLoader.workflows.test.ts src/cli/implementCommands.test.ts web/src/features/settings/implementationSettings.test.ts`

---

# T02: Alerts and config (findings #1, #2, #5, #14)

Master Plan sections: "Sandbox login alerts (#1)", "Build problems per workflow (#2)", "Where a save error is reported (#5)", "Doc comment (#14)", the matching rows of "Edge Cases & Failure Modes", and rows 1, 2, 5 and 14 of "Test matrix".

Write each regression test first and see it fail.

## #1 Sandbox login alerts (`collectSandboxAlerts` in `alerts.ts`)

- Replace `loginOf` with `loginForAgent(agentId, config, logins)`. It returns `undefined` when the config does not define the agent (`Object.hasOwn(config.agents, agentId)`). Otherwise it matches agent ID **and** provider, plus the model for OpenCode. `BuilderLoginDoctorEntry.model` is set only for OpenCode.
- Look up fallbacks through the same function with the same config. Fallback chains may name undefined agents: skip them and never throw.
- Remove `seenBuilderIds`. Group results by agent ID, provider and OpenCode model. The worst severity wins, whatever the order: if one workflow has a usable fallback and another has none, there is one critical alert that names no fallback.
- Alert IDs: `sandbox-builder-login-<agentId>` while the agent has one binding. With several, **every** ID gets the provider suffix, plus the model for OpenCode. Count an agent's distinct bindings as builder across **all** building configs, including those whose login works. The OpenCode title names the model.

## #2 Build problems per workflow

- `buildingConfigs` becomes a list of `{ workflow: string | null; config }`. `null` is the project's own config. Export one named type for it. Update `evaluateNamedWorkflows`, `probeBuilderLogins`, `collectSandboxReadiness`, `collectAuthAlerts` (including its default of `[config]`), and both callers, `runDoctor` and `collectAlertsForProject`. `probeBuilderLogins` and `collectSandboxAlerts` receive plain configs.
- `findMissingAgent` lives in `src/engine/implementation/preflight.ts`. Use it as it is.
- Add `workflowAgentProblems?: { workflow: string; detail: string }[]` to `SandboxReadinessSection`. Leave it out when empty.
- The loop at lines 634-649 no longer stops at the first problem. `agentProblem` describes only the `null` entry. Every named workflow with a problem gets its own entry.
- Both callers pass the default workflow's name to `collectSandboxReadiness`, but only if `raw.defaultWorkflow` is an own key of `raw.workflows`. The `agentProblem` text then starts with `Default workflow '<name>':`. Skip the default workflow's own entry if its text equals the project's. Compare **before** adding the prefix.
- `alerts.ts`: `local-build-agents` stays critical and keeps its ID. Each workflow problem becomes the warning `local-build-agents-<workflow>`, whose title names the workflow.
- `describeSandbox` (`implementCommands.ts:506`): one extra line per workflow problem, in the style of the existing `agentProblem` line.
- `DoctorTab.tsx`: add the same optional field to `SandboxReport` and show one notice per workflow. The summary pill still depends only on `agentProblem`. The type test in `implementationSettings.test.ts` must keep both types equal.

## #5 Path of save errors (`saveProjectConfig`)

Add one pure helper that both the default check and the loop over workflows use. It turns the path of a `WorkflowUnavailableError` into a path that exists in the file, in the three steps of the plan section.

- Slot lookup: cut the path at the first `[`, then take its first two parts. This also covers `implementation.builder.perWave[0]` and pass IDs that contain a dot. In steps 1 and 2 the reported path keeps its full form.
- Step 2 (top level): for the project's own config, every top-level slot applies. For a **named** workflow, only `implementation.builder` of the checked slots is inherited, so never blame a top-level `planning.*` slot or a top-level review pass list.
- Step 2, agents replaced by the workflow: report `workflows.<name>.agents` if the workflow has its own `agents` and the top-level slot is valid without them. Decide this directly in `configLoader.ts`, by checking the IDs in the top-level slot against `raw.agents`, or the base preset's agents if `raw.agents` is not set. `src/schemas/presets.ts` and the error class do not change.
- Step 3 (preset slot): report the `agents` map that lacks the ID, which is `workflows.<name>.agents` if the workflow defines `agents`, otherwise `agents`.
- If the loop reports a path outside `workflows.<name>`, add the workflow's name to the message.
- An error without a path keeps today's behavior. Use `Object.hasOwn` for every lookup by a name from the config.

## #14

Move the type `ProposalForCrossReview` above the doc comment in `src/engine/pairing.ts:136-152`, so that the comment belongs to `assignCrossReviewers`. No behavior change and no test.

## Tests

- `alerts.test.ts`: give the `login()` helper a provider parameter. One agent ID with two providers, and with two OpenCode models: the right one is named. Critical wins in both orders. With two bindings the ID is the same whether one or both logins are missing. Custom `agents` with inherited preset fallbacks and a missing login does not throw. Workflow problems become warnings.
- `configLoader.implementation.test.ts`: a healthy project with two broken workflows gives two named warnings and no `local-build-agents`. A broken named default is named once, both in `runDoctor` and in `collectAlertsForProject`.
- `configLoader.workflows.test.ts`: slot from the workflow, the top level and the preset, each for the default and for another workflow. An unknown reviewer in `masterReviewPasses` and in `codeReviewPasses`, one with a dot in the pass ID. A workflow that replaces `agents` gives `workflows.<name>.agents`. A named workflow that fails on a preset slot does not blame the same top-level slot. A top-level `agents` that lacks a preset slot's agent gives `agents`.
- `implementationSettings.test.ts`: Doctor renders one notice per workflow. T06 needs this file to keep working but does not edit it.

## Acceptance criteria

- No caller uses the old `buildingConfigs` shape.
- `/api/alerts` and Doctor never throw because of an undefined fallback agent.
- Alerts contain no secrets, only agent IDs, providers, models and the existing kind of detail text.
