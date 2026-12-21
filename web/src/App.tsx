import React, { useEffect } from 'react'
import { bootstrapSessionFromUrlHash, setUnauthorizedHandler } from './api'
import { AppShell } from './app/AppShell'
import { SignInForm } from './app/SignInSheet'
import { isBootstrapTokenHash } from './lib/bootstrap'
import { formatRoute, parseRoute } from './lib/router'
import { sessionStore, useSessionState } from './state/session'

export function App() {
  const session = useSessionState()

  useEffect(() => {
    setUnauthorizedHandler(() => {
      sessionStore.requireReauth()
    })
    return () => setUnauthorizedHandler(null)
  }, [])

  // Bootstrap MUST finish before mounting the router / AppShell
  useEffect(() => {
    const initialHash = window.location.hash
    const hadToken = Boolean(isBootstrapTokenHash(initialHash))

    bootstrapSessionFromUrlHash()
      .then((res) => {
        sessionStore.setBootstrapResult(
          res.authenticated,
          res.defaultProjectId,
          hadToken ? undefined : initialHash
        )
      })
      .catch(() => {
        sessionStore.setBootstrapResult(false, undefined, hadToken ? undefined : initialHash)
      })
  }, [])

  if (session.status === 'bootstrapping') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-xs text-fg-muted">
        Connecting to SmartFlows local server…
      </div>
    )
  }

  if (session.status === 'unauthenticated') {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas p-4">
        <div className="w-full max-w-md rounded-2xl border border-hairline bg-surface p-6 shadow-sf-sheet space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-xs font-bold text-accent-fg">
              SF
            </span>
            <div>
              <h1 className="text-base font-semibold tracking-tight text-fg">
                SmartFlows
              </h1>
              <p className="text-[11px] text-fg-muted">Local session sign-in</p>
            </div>
          </div>

          <SignInForm
            onAuthenticated={(defaultPid) => {
              const stashed = sessionStore.markAuthenticated(defaultPid)
              if (stashed && parseRoute(stashed)) {
                window.location.hash = stashed
              } else if (defaultPid && !parseRoute(window.location.hash)) {
                window.location.hash = formatRoute({ kind: 'home', projectId: defaultPid })
              }
            }}
          />
        </div>
      </div>
    )
  }

  return <AppShell />
}
