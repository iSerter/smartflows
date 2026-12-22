# T33: GitHub milestone sync with hook-safe commits and pushes

- **Wave:** 7
- **Depends On:** `T01`, `T02`, `T03`, `T25`, `T28`, `T30`
- **Owned Paths:** `src/github/sync.ts`, `src/github/sync.test.ts`, `src/github/manager.ts`, `src/github/manager.test.ts`, `src/github/render.ts`, `src/github/render.test.ts`, `src/server/githubAutomation.e2e.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/github src/server/githubAutomation.e2e.test.ts`

---

## Goal
Post one concise update per milestone while an `implement` lease is live, and keep all git work hook-safe once code has landed.

## `GateSyncer`
- Add `syncMilestone(event)`. It ignores only the calling `implement` lease; any other in-flight run still skips. `syncNow` keeps its normal in-flight skip.
- Milestones are wave completion, pause, escalation and `READY_TO_MERGE`. Serialize with the existing per-slug queue and share T25's landing mutex. The wave-boundary call already holds that mutex, so accept its lock token instead of acquiring it again.
- Include an implementation digest (tip, wave status, reason, escalation IDs) in `computeSyncFingerprint`, so each milestone posts once. Without implementation state, the fingerprint must be byte-for-byte the same as today, or existing tasks would re-post.
- `IMPLEMENTATION_PAUSED` and `PLAN_INVALIDATED` join `HUMAN_GATE_BADGES`. `READY_TO_MERGE` joins that set and `TERMINAL_BADGES`.
- Edit the existing status comment for every milestone. Send new pings only for pauses, escalations and `READY_TO_MERGE`. A second pause for a different reason should ping again; an identical one should not.
- Before any landing, keep `commitTaskDirectory` and the current push. After a landing, use T28's artifact commit and exact-SHA push. Map results to the existing blocked and diverged stages, with the copy-paste push command.

## Manager and rendering
- Connect the engine's awaited milestone handler when a project is enabled, and remove it on teardown.
- Render wave progress, plain-language reason and links. Escape and bound agent text, neutralize mentions, and omit raw logs.
- The PR stays a draft. No GitHub event may start `implement`, and no `gh` call happens when GitHub is disabled.

## Tests
One update per wave, repeat suppression, unchanged legacy fingerprints, ping rules, other leases still blocking, no deadlock at a wave boundary, resume after an artifact commit, blocked `pre-push`, disabled mode, and an extended end-to-end run with the fake driver.
