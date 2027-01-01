# Code review `review-01` of `T06`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `a41dda5864b1cedd2a020d2e9a31d8459a3e1de0`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

Approved with one MINOR finding. By reading the code (I did not run any tests), I compared the diff with the T06 spec, the Master Plan, flattenWorkflow, the server's resolveWorkflow and validateAgentReferences, and the callers AgentsTab, SettingsView and WorkflowsTab. #3: The project check uses the same flattened config as the server. It falls back to raw.fallbacks only when the default workflow has its own agents. Paths point to where the slot is set, and duplicates are merged in a stable order. Both call forms still work, and there is no runtime import cycle. #4: Every select and list named in the spec shows and marks unknown agents. Option values stay plain IDs, the last-agent rule is kept, and new explicit lists start with a defined agent. #6: Preset lookups use own properties and accept only strings, and the returned preset field is normalized. #9: The selection order matches the spec, and removing a workflow resets the pick to null. The new tests assert exact lists and target the changed behaviour. No existing test was weakened.

## Findings

### `T06-build-01-code-review-review-01-F01` MINOR: Planning tab now throws when \`proposals.agents\` is a string in the JSON draft

- **Where:** `web/src/features/settings/PlanningTab.tsx:86`
- **Category:** robustness
- **Evidence:** The raw JSON tab accepts any valid JSON, and SettingsView passes the parsed draft to the tabs before server validation. With \`"proposals": { "agents": "codex" }\`, computePreviewEffective passes the string through, so \`proposalAgents\` is a string. \`listAgentOptions(agentIds, proposalAgents)\` then calls \`usedIds.filter\`, which strings do not have, so rendering PlanningTab throws a TypeError. Before this change the render only called \`cur.includes(id)\`, which works on a string. The \`string\[\]\` annotation hides this because \`effPlan\` is \`any\`. It needs a malformed, unsaved draft, so the impact is small.
- **Suggested fix:** Normalize the value: \`const proposalAgents: string\[\] = Array.isArray(effPlan.proposals?.agents) ? effPlan.proposals.agents : \[\]\`. Optionally add a render case to unknownAgents.test.ts.

## Notes

- Outside this subtask's files and not introduced here: SettingsView.tsx:136 and :231-233 render \`defaultWorkflowName(rawDraft)\` as the text of an option. If \`defaultWorkflow\` is an object in the JSON draft, React rejects it as a child, so the page can still fail although the preview functions now handle that value. This could be a follow-up.
- The last-agent rule and deselecting an unknown agent are implemented, but the static-markup tests cannot exercise clicks. The browser part of row 4, which belongs to T08, is the natural place to cover them.
