export type EditableDocKind = 'brief' | 'master'

export type EditorSessionStatus = 'idle' | 'editing' | 'dirty' | 'saving' | 'saved' | 'conflict'

export interface EditorSessionState {
  status: EditorSessionStatus
  kind: EditableDocKind | null
  /** Immutable SHA-256 captured at the moment editing began (never overwritten by SSE refetches) */
  baseSha256: string | null
  baseContent: string
  draftContent: string
  /** Latest on-disk SHA-256 observed via SSE refetch; if !== baseSha256, `drifted` is true */
  latestDiskSha256: string | null
  latestDiskContent: string | null
  drifted: boolean
  conflictSha256: string | null
  errorMessage: string | null
}

export type EditorSessionAction =
  | {
      type: 'START_EDIT'
      kind: EditableDocKind
      baseSha256: string | null
      baseContent: string
      restoredDraft?: string | null
    }
  | { type: 'CHANGE_DRAFT'; content: string }
  | {
      type: 'EXTERNAL_DISK_UPDATE'
      diskSha256: string | null
      diskContent: string | null
    }
  | { type: 'SAVE_START' }
  | { type: 'SAVE_SUCCESS'; newSha256: string; savedContent: string }
  | {
      type: 'SAVE_CONFLICT'
      currentSha256: string | null
      errorMessage: string
    }
  | { type: 'SAVE_ERROR'; errorMessage: string }
  | {
      type: 'REBASE_ON_DISK'
      newBaseSha256: string | null
      newBaseContent: string
      keepDraft: boolean
    }
  | { type: 'DISCARD' }

export function createInitialEditorSession(): EditorSessionState {
  return {
    status: 'idle',
    kind: null,
    baseSha256: null,
    baseContent: '',
    draftContent: '',
    latestDiskSha256: null,
    latestDiskContent: null,
    drifted: false,
    conflictSha256: null,
    errorMessage: null
  }
}

export function editorSessionReducer(
  state: EditorSessionState,
  action: EditorSessionAction
): EditorSessionState {
  switch (action.type) {
    case 'START_EDIT': {
      const draft =
        action.restoredDraft !== undefined && action.restoredDraft !== null
          ? action.restoredDraft
          : action.baseContent
      const isDirty = draft !== action.baseContent
      return {
        status: isDirty ? 'dirty' : 'editing',
        kind: action.kind,
        baseSha256: action.baseSha256,
        baseContent: action.baseContent,
        draftContent: draft,
        latestDiskSha256: action.baseSha256,
        latestDiskContent: action.baseContent,
        drifted: false,
        conflictSha256: null,
        errorMessage: null
      }
    }

    case 'CHANGE_DRAFT': {
      if (state.status === 'idle') return state
      const isDirty = action.content !== state.baseContent
      return {
        ...state,
        status: isDirty ? 'dirty' : 'editing',
        draftContent: action.content,
        errorMessage: null
      }
    }

    case 'EXTERNAL_DISK_UPDATE': {
      if (state.status === 'idle') return state
      // Critical CAS invariant: NEVER mutate `baseSha256` or `baseContent` on external refetch!
      const drifted = Boolean(
        action.diskSha256 && state.baseSha256 && action.diskSha256 !== state.baseSha256
      )
      return {
        ...state,
        latestDiskSha256: action.diskSha256,
        latestDiskContent: action.diskContent,
        drifted
      }
    }

    case 'SAVE_START': {
      if (state.status === 'idle') return state
      return {
        ...state,
        status: 'saving',
        errorMessage: null
      }
    }

    case 'SAVE_SUCCESS': {
      return {
        ...state,
        status: 'saved',
        baseSha256: action.newSha256,
        baseContent: action.savedContent,
        draftContent: action.savedContent,
        latestDiskSha256: action.newSha256,
        latestDiskContent: action.savedContent,
        drifted: false,
        conflictSha256: null,
        errorMessage: null
      }
    }

    case 'SAVE_CONFLICT': {
      // Preserve user's draftContent intact!
      return {
        ...state,
        status: 'conflict',
        conflictSha256: action.currentSha256,
        latestDiskSha256: action.currentSha256 ?? state.latestDiskSha256,
        drifted: true,
        errorMessage: action.errorMessage
      }
    }

    case 'SAVE_ERROR': {
      const isDirty = state.draftContent !== state.baseContent
      return {
        ...state,
        status: isDirty ? 'dirty' : 'editing',
        errorMessage: action.errorMessage
      }
    }

    case 'REBASE_ON_DISK': {
      const nextDraft = action.keepDraft ? state.draftContent : action.newBaseContent
      const isDirty = nextDraft !== action.newBaseContent
      return {
        ...state,
        status: isDirty ? 'dirty' : 'editing',
        baseSha256: action.newBaseSha256,
        baseContent: action.newBaseContent,
        draftContent: nextDraft,
        latestDiskSha256: action.newBaseSha256,
        latestDiskContent: action.newBaseContent,
        drifted: false,
        conflictSha256: null,
        errorMessage: null
      }
    }

    case 'DISCARD': {
      return createInitialEditorSession()
    }
  }
}

/** The text that would be lost with the editor, or null if everything is saved. */
export function unsavedDraft(state: EditorSessionState): string | null {
  const unsaved =
    state.status === 'dirty' || state.status === 'conflict' || state.status === 'saving'
  return unsaved && state.draftContent !== state.baseContent ? state.draftContent : null
}

export function buildDraftStorageKey(
  projectId: string,
  slug: string,
  kind: EditableDocKind
): string {
  return `sf.draft.${projectId}.${slug}.${kind}`
}

export function readDraftFromStorage(
  key: string,
  storage?: Pick<Storage, 'getItem'>
): string | null {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined)
    return store?.getItem(key) ?? null
  } catch {
    return null
  }
}

export function writeDraftToStorage(
  key: string,
  content: string,
  storage?: Pick<Storage, 'setItem'>
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined)
    store?.setItem(key, content)
  } catch {
    /* ignore quota/privacy errors */
  }
}

export function clearDraftFromStorage(
  key: string,
  storage?: Pick<Storage, 'removeItem'>
): void {
  try {
    const store = storage ?? (typeof window !== 'undefined' ? window.sessionStorage : undefined)
    store?.removeItem(key)
  } catch {
    /* ignore */
  }
}
