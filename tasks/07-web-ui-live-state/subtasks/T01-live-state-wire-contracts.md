# T01: Shared wire contracts for change events, task activity and error codes

- **Wave:** 0 _(Wave-0 Shared Contracts)_
- **Depends On:** _None_
- **Owned Paths:** `src/schemas/wireTypes.ts`, `src/schemas/wireTypes.test.ts`
- **Verification Commands:**
  - `pnpm typecheck`
  - `pnpm exec vitest run src/schemas/wireTypes.test.ts web/src/state/liveEvents.test.ts`

---

## Goal

Define the types that the engine, the server, the file watcher and the browser all use, so those subtasks can be built independently. Types only, no behavior.

Master Plan sections: "Engine Lease and Note Events", "Operation Tracker for Accepted Work", "Typed Errors and Status Codes".

## Contracts

Add to `src/schemas/wireTypes.ts`, which must stay free of imports:

- Three new members of `LiveEventWire`:
  - `{ type: 'task-activity'; projectId: string; taskSlug: string; reason: string }`
  - `{ type: 'project-updated'; projectId: string }`
  - `{ type: 'projects-updated'; projectId: string }`
- `TaskOperationWire`: `{ id: string; action: string; startedAt: string }`
- `TaskActivityWire`: `{ token: string; operations: TaskOperationWire[] }`
- `ApiErrorCodeWire`: a union of `PROJECT_NOT_FOUND`, `TASK_NOT_FOUND`, `STALE_ACTIVITY`, `ALREADY_RUNNING`, `COMMAND_CONFLICT` and `CAS_CONFLICT`

Use `taskSlug` for the slug, like the existing events. `reason` is a short fixed text, never file content or an absolute path. Say this in a comment, and say that these events only tell the client what to refetch.

## Notes

- `project-updated` and `projects-updated` have no `taskSlug`. If this breaks a consumer's type check, stop and report it instead of making the field optional.
- Do not change existing members or badges.

## Acceptance criteria

- All type checks pass without edits outside the owned files.
- The existing test style in `wireTypes.test.ts` covers the new types, including that the file has no imports.
