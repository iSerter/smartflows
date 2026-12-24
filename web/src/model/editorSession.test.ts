import { describe, expect, it } from 'vitest'
import {
  buildDraftStorageKey,
  clearDraftFromStorage,
  createInitialEditorSession,
  editorSessionReducer,
  readDraftFromStorage,
  unsavedDraft,
  writeDraftToStorage
} from './editorSession'

describe('editorSession CAS reducer', () => {
  it('captures baseSha256 at edit start and keeps it immutable when SSE refetches bring a new disk SHA', () => {
    let state = createInitialEditorSession()
    state = editorSessionReducer(state, {
      type: 'START_EDIT',
      kind: 'master',
      baseSha256: 'sha-base-1',
      baseContent: '# Original\n'
    })
    expect(state.status).toBe('editing')
    expect(state.baseSha256).toBe('sha-base-1')

    // User edits draft
    state = editorSessionReducer(state, {
      type: 'CHANGE_DRAFT',
      content: '# Human Edit\n'
    })
    expect(state.status).toBe('dirty')

    // Background SSE refetch delivers a newer on-disk SHA from an agent write
    state = editorSessionReducer(state, {
      type: 'EXTERNAL_DISK_UPDATE',
      diskSha256: 'sha-agent-2',
      diskContent: '# Agent Rewrite\n'
    })
    // Critical invariant: baseSha256 stays at edit-start SHA so save triggers 409!
    expect(state.baseSha256).toBe('sha-base-1')
    expect(state.drifted).toBe(true)
    expect(state.latestDiskSha256).toBe('sha-agent-2')

    // Save attempts with baseSha256 -> server responds 409 CAS_CONFLICT
    state = editorSessionReducer(state, { type: 'SAVE_START' })
    state = editorSessionReducer(state, {
      type: 'SAVE_CONFLICT',
      currentSha256: 'sha-agent-2',
      errorMessage: 'CAS conflict'
    })
    expect(state.status).toBe('conflict')
    expect(state.conflictSha256).toBe('sha-agent-2')
    // User draft is NEVER discarded automatically
    expect(state.draftContent).toBe('# Human Edit\n')

    // Explicit rebase after reviewing disk diff updates baseSha256 while preserving draft
    state = editorSessionReducer(state, {
      type: 'REBASE_ON_DISK',
      newBaseSha256: 'sha-agent-2',
      newBaseContent: '# Agent Rewrite\n',
      keepDraft: true
    })
    expect(state.baseSha256).toBe('sha-agent-2')
    expect(state.drifted).toBe(false)
    expect(state.draftContent).toBe('# Human Edit\n')
    expect(state.status).toBe('dirty')
  })

  it('persists and clears drafts via sessionStorage helpers', () => {
    const backing = new Map<string, string>()
    const memStorage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => void backing.set(k, v),
      removeItem: (k: string) => void backing.delete(k)
    }
    const key = buildDraftStorageKey('proj-1', '02-ui', 'brief')
    expect(key).toBe('sf.draft.proj-1.02-ui.brief')
    writeDraftToStorage(key, '# Draft', memStorage)
    expect(readDraftFromStorage(key, memStorage)).toBe('# Draft')
    clearDraftFromStorage(key, memStorage)
    expect(readDraftFromStorage(key, memStorage)).toBeNull()
  })
})

describe('unsavedDraft', () => {
  it('returns text that only this page has, and never a saved one', () => {
    const started = editorSessionReducer(createInitialEditorSession(), {
      type: 'START_EDIT',
      kind: 'brief',
      baseSha256: 'sha-1',
      baseContent: 'old'
    })
    expect(unsavedDraft(started)).toBeNull()
    const changed = editorSessionReducer(started, { type: 'CHANGE_DRAFT', content: 'new' })
    expect(unsavedDraft(changed)).toBe('new')
    const saving = editorSessionReducer(changed, { type: 'SAVE_START' })
    expect(unsavedDraft(saving)).toBe('new')
    expect(
      unsavedDraft(
        editorSessionReducer(saving, {
          type: 'SAVE_CONFLICT',
          currentSha256: 'sha-2',
          errorMessage: 'conflict'
        })
      )
    ).toBe('new')
    expect(
      unsavedDraft(
        editorSessionReducer(saving, {
          type: 'SAVE_SUCCESS',
          newSha256: 'sha-3',
          savedContent: 'new'
        })
      )
    ).toBeNull()
  })
})
