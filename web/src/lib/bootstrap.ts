/**
 * Strict, anchored `#token=<secret>` bootstrap parser.
 * Never triggers on application hash routes starting with `#/`.
 */

const BOOTSTRAP_TOKEN_RE = /^#token=([^&/#\s]{32,})$/

export function isBootstrapTokenHash(hash: string): string | null {
  if (!hash || hash.startsWith('#/')) return null
  const match = BOOTSTRAP_TOKEN_RE.exec(hash)
  return match ? match[1]! : null
}

export async function runBootstrapSession(deps: {
  getHash: () => string
  replaceHashToRoot: () => void
  loginWithToken: (token: string) => Promise<void>
  getSessionStatus: () => Promise<{ authenticated: boolean; defaultProjectId?: string }>
}): Promise<{ authenticated: boolean; defaultProjectId?: string }> {
  const token = isBootstrapTokenHash(deps.getHash())
  if (token) {
    // Scrub token from URL and history BEFORE issuing any network request or mounting router
    deps.replaceHashToRoot()
    await deps.loginWithToken(token)
    const status = await deps.getSessionStatus().catch(
      (): { authenticated: boolean; defaultProjectId?: string } => ({
        authenticated: true
      })
    )
    return { authenticated: true, defaultProjectId: status.defaultProjectId }
  }

  try {
    const status = await deps.getSessionStatus()
    return {
      authenticated: Boolean(status.authenticated),
      defaultProjectId: status.defaultProjectId
    }
  } catch {
    return { authenticated: false }
  }
}
