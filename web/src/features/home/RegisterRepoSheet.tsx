import React, { useState } from 'react'
import { registerProject, type ProjectEntry } from '../../api'
import { Button, Sheet, pushToast } from '../../ui'

export function RegisterRepoSheet({
  open,
  onOpenChange,
  onRegistered
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onRegistered: (project: ProjectEntry) => void
}) {
  const [repoPath, setRepoPath] = useState('')
  const [repoName, setRepoName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!repoPath.trim()) return
    setBusy(true)
    setError(null)
    try {
      const res = await registerProject(repoPath.trim(), repoName.trim() || undefined)
      pushToast({
        title: 'Repository registered',
        description: `${res.project.name} added to ~/.smartflows/projects.json.`,
        tone: 'success'
      })
      setRepoPath('')
      setRepoName('')
      onOpenChange(false)
      onRegistered(res.project)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="Register Local Repository"
      description="Add a local git repository to SmartFlows so you can switch between workspaces without restarting the server."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form="register-repo-form" disabled={busy}>
            {busy ? 'Saving…' : 'Register repository'}
          </Button>
        </>
      }
    >
      <form id="register-repo-form" onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
        {error && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
            {error}
          </div>
        )}

        <div className="space-y-1.5">
          <label htmlFor="repo-path" className="block text-xs font-medium text-fg">
            Absolute repository path
          </label>
          <input
            id="repo-path"
            type="text"
            required
            placeholder="/Users/you/Projects/my-repo"
            value={repoPath}
            onChange={(e) => setRepoPath(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 font-mono text-xs text-fg focus:border-accent focus:outline-none"
          />
        </div>

        <div className="space-y-1.5">
          <label htmlFor="repo-name" className="block text-xs font-medium text-fg">
            Display name (optional)
          </label>
          <input
            id="repo-name"
            type="text"
            placeholder="Defaults to folder name"
            value={repoName}
            onChange={(e) => setRepoName(e.target.value)}
            className="w-full rounded-lg border border-hairline bg-canvas px-3 py-2 text-sm text-fg focus:border-accent focus:outline-none"
          />
        </div>
      </form>
    </Sheet>
  )
}
