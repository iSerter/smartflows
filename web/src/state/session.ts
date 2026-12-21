import { useSyncExternalStore } from 'react'

export interface SessionStoreState {
  status: 'bootstrapping' | 'authenticated' | 'unauthenticated'
  /** True when a 401 happened after initial login — keeps workspace & drafts mounted underneath */
  reauthRequired: boolean
  defaultProjectId: string
  /** Deep link captured before initial sign-in so it is restored right after login */
  stashedHash: string | null
}

class SessionStore {
  private state: SessionStoreState = {
    status: 'bootstrapping',
    reauthRequired: false,
    defaultProjectId: '',
    stashedHash: null
  }
  private listeners = new Set<() => void>()

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => {
      this.listeners.delete(fn)
    }
  }

  getSnapshot = (): SessionStoreState => this.state

  private set(patch: Partial<SessionStoreState>): void {
    this.state = { ...this.state, ...patch }
    for (const fn of this.listeners) fn()
  }

  setBootstrapResult(authenticated: boolean, defaultProjectId?: string, initialHash?: string): void {
    this.set({
      status: authenticated ? 'authenticated' : 'unauthenticated',
      reauthRequired: false,
      defaultProjectId: defaultProjectId ?? this.state.defaultProjectId,
      stashedHash:
        !authenticated && initialHash && initialHash.startsWith('#/')
          ? initialHash
          : null
    })
  }

  requireReauth(): void {
    if (this.state.status === 'authenticated') {
      this.set({ reauthRequired: true })
    } else {
      this.set({ status: 'unauthenticated' })
    }
  }

  markAuthenticated(defaultProjectId?: string): string | null {
    const restored = this.state.stashedHash
    this.set({
      status: 'authenticated',
      reauthRequired: false,
      defaultProjectId: defaultProjectId ?? this.state.defaultProjectId,
      stashedHash: null
    })
    return restored
  }
}

export const sessionStore = new SessionStore()

export function useSessionState(): SessionStoreState {
  return useSyncExternalStore(
    sessionStore.subscribe,
    sessionStore.getSnapshot,
    sessionStore.getSnapshot
  )
}
