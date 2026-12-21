import { KeyRound } from 'lucide-react'
import React, { useState } from 'react'
import { getSessionStatus, loginWithToken } from '../api'
import { Button, ModalDialog } from '../ui'

export function SignInForm({
  onAuthenticated,
  reason
}: {
  onAuthenticated: (defaultProjectId?: string) => void
  reason?: string
}) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!token.trim()) return
    setBusy(true)
    setError(null)
    try {
      await loginWithToken(token.trim())
      const status = await getSessionStatus().catch(
        (): { authenticated: boolean; defaultProjectId?: string } => ({
          authenticated: true
        })
      )
      setToken('')
      onAuthenticated(status.defaultProjectId)
    } catch (err: any) {
      setError(err?.message ?? 'Invalid token')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
      <p className="text-xs text-fg-secondary leading-relaxed">
        {reason ??
          'Open the bootstrap URL printed by smartflows serve, or paste the contents of ~/.smartflows/server.token below to establish an HttpOnly; SameSite=Strict session cookie.'}
      </p>

      {error && (
        <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3 py-2 text-xs text-danger-fg">
          {error}
        </div>
      )}

      <div className="space-y-1.5">
        <label htmlFor="sf-server-token" className="block text-xs font-medium text-fg">
          Server token
        </label>
        <input
          id="sf-server-token"
          type="password"
          autoFocus
          required
          placeholder="Paste ~/.smartflows/server.token"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 font-mono text-xs text-fg focus:border-accent focus:outline-none"
        />
      </div>

      <Button variant="primary" size="md" type="submit" disabled={busy} className="w-full">
        <KeyRound className="h-4 w-4" />
        <span>{busy ? 'Establishing session…' : 'Establish local session'}</span>
      </Button>
    </form>
  )
}

/**
 * Draft-preserving 401 re-authentication sheet rendered OVER the mounted workspace
 * so editor and Settings drafts stay intact in memory and sessionStorage.
 */
export function ReauthOverlaySheet({
  open,
  onAuthenticated
}: {
  open: boolean
  onAuthenticated: (defaultProjectId?: string) => void
}) {
  return (
    <ModalDialog
      open={open}
      onOpenChange={() => {}}
      preventDismiss
      size="sm"
      title="Session expired — sign in to continue"
      description="Your unsaved editor and settings drafts are safely preserved underneath."
    >
      <SignInForm
        onAuthenticated={onAuthenticated}
        reason="The local SmartFlows server restarted or rotated its token. Paste ~/.smartflows/server.token to resume without losing your open work."
      />
    </ModalDialog>
  )
}
