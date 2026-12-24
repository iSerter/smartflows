import { useEffect, useRef } from 'react'
import { getSessionStatus, setProjectNotFoundHandler } from '../api'
import { pushToast } from '../ui'
import { liveEventsStore } from './liveEvents'
import { projectsQuery, queryClient } from './queries'
import { sessionStore, useSessionState } from './session'
import { liveSync } from './sync'

const isExpired = (): boolean => sessionStore.getSnapshot().reauthRequired

/** The stream is open, so perhaps the user has signed in again in another tab. */
async function leaveSignIn(): Promise<void> {
  const session = await getSessionStatus().catch(() => null)
  if (session?.authenticated && isExpired()) sessionStore.markAuthenticated(session.defaultProjectId)
}

/** Keeps the page in step with the server while the user is signed in. */
export function useLiveSync(): void {
  const session = useSessionState()
  // Also with an expired session, because this tab must hear about a sign-in in another one.
  const active = session.status === 'authenticated'

  useEffect(() => {
    if (!active) return
    liveEventsStore.setCallbacks({
      onEvent: (ev) => liveSync.handleEvent(ev),
      onConnected: () => (isExpired() ? void leaveSignIn() : liveSync.resync()),
      onErrorToast: (pid, slug, reason) => {
        const project = queryClient
          .getQueryData(projectsQuery().queryKey)
          ?.projects.find((p) => p.id === pid)
        pushToast({
          title: `Background run failed (${slug})`,
          description: project ? `[${project.name}] ${reason}` : reason,
          tone: 'danger',
          durationMs: 8000
        })
      },
      onUnauthorized: () => sessionStore.requireReauth()
    })
    // The repository was removed elsewhere. The new list leads the page away from it.
    setProjectNotFoundHandler(() => void liveSync.refetchProjects())
    liveEventsStore.start()

    const resync = (): void => {
      if (!isExpired()) liveSync.resync()
    }
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') resync()
    }
    window.addEventListener('focus', resync)
    window.addEventListener('pageshow', resync)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', resync)
      window.removeEventListener('pageshow', resync)
      document.removeEventListener('visibilitychange', onVisibility)
      setProjectNotFoundHandler(null)
      liveEventsStore.stop()
      liveSync.dispose()
    }
  }, [active])

  const { reauthRequired } = session
  const wasExpired = useRef(false)
  useEffect(() => {
    if (wasExpired.current && !reauthRequired) {
      liveEventsStore.reconnect()
      liveSync.resync()
    }
    wasExpired.current = reauthRequired
  }, [reauthRequired])
}
