import { useEffect } from 'react'
import { setProjectNotFoundHandler } from '../api'
import { pushToast } from '../ui'
import { liveEventsStore } from './liveEvents'
import { projectsQuery, queryClient } from './queries'
import { sessionStore, useSessionState } from './session'
import { liveSync } from './sync'

/** Keeps the page in step with the server while the user is signed in. */
export function useLiveSync(): void {
  const session = useSessionState()
  // Signing in again starts the stream anew, and its first message resyncs everything.
  const active = session.status === 'authenticated' && !session.reauthRequired

  useEffect(() => {
    if (!active) return
    liveEventsStore.setCallbacks({
      onEvent: (ev) => liveSync.handleEvent(ev),
      onConnected: () => liveSync.resync(),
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

    const resync = (): void => liveSync.resync()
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
}
