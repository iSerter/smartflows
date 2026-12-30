# Integration review `review-01` of `W0`: approved

- **Pass:** `integration-review` (`builtin:integration-review`)
- **Reviewer:** `agy-gemini` (`gemini-4-neon-high`, family `google`)
- **Authors:** `claude-sonnet`
- **Tree:** `e8421b36e140e8b92ce125702debfbe883dc1afd`
- This review ran on the machine itself, without a sandbox.

## Summary

Approved wave 0 integration (\`T01\`). All shared contracts—configuration (\`finalChecks\`, \`reviewWaves: 'multi-and-final'\`), Zod record schemas, wire types, gate config hashes, zero-import wave helpers (\`src/schemas/waves.ts\`), split output JSON schemas, \`RunHistoryEntry.pid\` recording in \`locks.ts\`, and E01 test fixture updates—align across Node, JSON Schema, and browser modules and leave a clean foundation for waves 1+. One non-blocking \`MODERATE\` finding was noted for unbounded brace expansion in \`src/engine/implementation/agentSettingsPaths.ts\`.

## Findings

### `W0-integration-review-review-01-F01` MODERATE: Unbounded brace expansion in \`agentSettingsPaths.ts\` duplicates \`diffAudit.ts\` without its expansion limit

- **Where:** `src/engine/implementation/agentSettingsPaths.ts:4-12`
- **Category:** security-and-duplication
- **Evidence:** \`expandBraces\` in \`src/engine/implementation/agentSettingsPaths.ts\` (lines 4–12) recursively expands every \`{a,b}\` brace group with no upper bound on generated alternatives. By contrast, \`src/engine/implementation/diffAudit.ts\` (lines 4 and 38–60) caps brace expansion at \`MAX\_BRACE\_EXPANSIONS = 1024\` specifically so hostile patterns stay cheap. Because \`findAgentSettingsPaths\` will be called by T02 (preflight) and T03 (split) directly on model-generated \`SubtaskNode.ownedPaths\` before \`diffAudit\` runs, a pattern containing many brace pairs (e.g. 25 repeated \`{a,b}\` groups) would trigger exponential recursion and OOM/hang the process.
- **Suggested fix:** Guard \`expandBraces\` in \`src/engine/implementation/agentSettingsPaths.ts\` with a cap matching \`diffAudit.ts\` (e.g. \`MAX\_BRACE\_EXPANSIONS = 1024\`), stopping expansion or reusing an exported bounded \`expandBraces\` helper from \`diffAudit.ts\` in a follow-up so model-supplied \`ownedPaths\` cannot cause exponential expansion.

## Notes

- Verified config and type parity across \`src/schemas/config.ts\`, \`src/schemas/presets.ts\`, \`src/schemas/workflowLayers.ts\`, \`schemas/smartflows.schema.json\`, \`web/src/model/settingsModel.ts\`, \`web/src/model/workflowSettings.ts\`, and \`web/src/features/settings/ImplementationTab.tsx\`.
- Verified \`computeGateConfigHash\` stays pinned and unaffected by \`finalChecks\`, \`computeFinalGateConfigHash\` matches the plan, \`src/schemas/waves.ts\` has zero imports and clean structural types for downstream waves, \`pid\` is written in both \`src/engine/locks.ts\` history paths, and the E01 test files only added \`manualWork: \[\]\` with no assertion changes.
