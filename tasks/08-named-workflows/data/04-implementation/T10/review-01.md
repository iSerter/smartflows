# Code review `review-01` of `T10`: approved

- **Pass:** `code-review` (`builtin:code-review`)
- **Reviewer:** `claude-opus-medium` (`claude-opus-5-6`, family `anthropic`)
- **Authors:** `claude-sonnet`
- **Build:** `build-01`
- **Tree:** `2bda1b902947b823577d1f89741123fad9f228ee`
- **Warning:** the reviewer shares a model family with an author.
- This review ran on the machine itself, without a sandbox.

## Summary

The diff delivers what the subtask asks for, and I found no blocking defects. I read the code but did not run it; I relied on the recorded results, where typecheck, 1670 unit tests and 46 browser tests passed. I checked the documentation against the CLI definitions, the layering module, the command conflict matrix, the lease check, the \`plan\` lease, the workflow-change preview and token, GitHub intake selection, and load/save validation. It matches the code except for one sentence in the quickstart. The browser tests cover every required flow, and \`forms.e2e.ts\` was adapted without weakening it: it now also asserts the Clarify run. The two UI changes are small fixes, and the selection fix has a unit test. No forbidden files were changed.

## Findings

### `T10-build-01-code-review-review-01-F01` MINOR: Quickstart understates which workflow errors stop the whole configuration from loading

- **Where:** `docs/dev-guide/quickstart.md:249`
- **Category:** documentation
- **Evidence:** The quickstart says a project-only key is refused, and that 'A workflow with another error, such as an unknown agent, only makes that entry unavailable: the project still loads'. In the code, \`extends\` is \`PresetNameSchema\`, names use \`WorkflowNameSchema\`, and \`WorkflowConfigSchema\` is strict (src/schemas/config.ts:287-308). \`loadProjectConfig\` parses the whole file with \`RawSmartFlowsConfigSchema\` first (src/engine/configLoader.ts:112). An unknown \`extends\`, a bad name, any unknown key or a wrong type therefore makes the whole project config fail to load. Only errors found while resolving a workflow, such as an unknown agent reference, are limited to that entry. The Master Plan's validation table makes the same distinction.
- **Suggested fix:** Reword it, for example: 'An unknown or project-only key, an invalid name, an unknown \`extends\` or a wrong type is refused, and the configuration does not load. A workflow that refers to an unknown agent only makes that entry unavailable: ...'

## Notes

- web/e2e/workflows.e2e.ts: the comment 'The task page may ask to confirm the count in a sheet first.' describes a step the test does not handle. It can be removed.
- web/e2e/workflows.e2e.ts: the final payload comparison would also pass if neither request had been captured (undefined equals undefined). Asserting that both slugs are present in \`payloads\` would make it stricter. The run counts already cover the main behavior.
