import { Check, ChevronDown, FolderGit2, Plus, Trash2 } from 'lucide-react'
import React, { useState } from 'react'
import { removeProject, type ProjectEntry } from '../api'
import { cn } from '../lib/cn'
import {
  Button,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuRoot,
  MenuSeparator,
  MenuTrigger,
  ModalDialog,
  pushToast
} from '../ui'

export function RepoSwitcher({
  projects,
  activeProjectId,
  defaultProjectId,
  onSelectProject,
  onOpenRegister,
  onRemovedProject
}: {
  projects: ProjectEntry[]
  activeProjectId: string
  defaultProjectId: string
  onSelectProject: (id: string) => void
  onOpenRegister: () => void
  onRemovedProject: (removedId: string) => void
}) {
  const [confirmRemove, setConfirmRemove] = useState<ProjectEntry | null>(null)
  const [removing, setRemoving] = useState(false)

  const active = projects.find((p) => p.id === activeProjectId) ?? projects[0]

  const handleConfirmRemove = async () => {
    if (!confirmRemove) return
    setRemoving(true)
    try {
      await removeProject(confirmRemove.id)
      pushToast({
        title: 'Repository removed',
        description: `${confirmRemove.name} was removed from SmartFlows.`,
        tone: 'neutral'
      })
      const removedId = confirmRemove.id
      setConfirmRemove(null)
      onRemovedProject(removedId)
    } catch (err: any) {
      pushToast({
        title: 'Could not remove repository',
        description: err?.message ?? String(err),
        tone: 'danger'
      })
    } finally {
      setRemoving(false)
    }
  }

  return (
    <>
      <MenuRoot>
        <MenuTrigger asChild>
          <button
            type="button"
            className="inline-flex max-w-[240px] items-center gap-2 rounded-full px-3 py-1.5 text-[15px] font-semibold tracking-tight text-fg hover:bg-surface-subtle transition-colors cursor-pointer"
          >
            <FolderGit2 className="h-4 w-4 shrink-0 text-brand" />
            <span className="truncate">{active?.name ?? 'Repository'}</span>
            <ChevronDown className="h-4 w-4 shrink-0 text-fg-muted" />
          </button>
        </MenuTrigger>

        <MenuContent align="start" className="w-88">
          <MenuLabel>Registered repositories</MenuLabel>
          <div className="max-h-72 overflow-y-auto space-y-1">
            {projects.map((p) => {
              const isActive = p.id === activeProjectId
              const isDefault = p.id === defaultProjectId
              const canRemove = !isDefault && projects.length > 1
              return (
                <div
                  key={p.id}
                  className={cn(
                    'flex items-center justify-between gap-2 rounded-xl px-2.5 py-2',
                    isActive ? 'bg-accent-tint' : 'hover:bg-surface-subtle/70'
                  )}
                >
                  <button
                    type="button"
                    onClick={() => onSelectProject(p.id)}
                    className="min-w-0 flex-1 text-left cursor-pointer"
                  >
                    <div className="flex items-center gap-2">
                      {isActive && <Check className="h-4 w-4 shrink-0 text-accent-link" />}
                      <span className="truncate text-sm font-medium text-fg">{p.name}</span>
                      {isDefault && (
                        <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-medium text-fg-muted border border-hairline">
                          Startup repo
                        </span>
                      )}
                    </div>
                    <div className="truncate font-mono text-xs text-fg-muted mt-0.5">
                      {p.path}
                    </div>
                  </button>

                  <button
                    type="button"
                    disabled={!canRemove}
                    title={
                      isDefault
                        ? 'Startup repository cannot be removed'
                        : projects.length <= 1
                          ? 'At least one repository is required'
                          : `Remove ${p.name}`
                    }
                    aria-label={`Remove ${p.name}`}
                    onClick={(e) => {
                      e.stopPropagation()
                      if (canRemove) setConfirmRemove(p)
                    }}
                    className="rounded-md p-1 text-fg-muted hover:bg-danger-bg hover:text-danger-fg disabled:opacity-30 disabled:pointer-events-none cursor-pointer"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              )
            })}
          </div>
          <MenuSeparator />
          <MenuItem onSelect={onOpenRegister}>
            <Plus className="h-3.5 w-3.5" />
            <span>Register repository…</span>
          </MenuItem>
        </MenuContent>
      </MenuRoot>

      <ModalDialog
        open={Boolean(confirmRemove)}
        onOpenChange={(open) => {
          if (!open) setConfirmRemove(null)
        }}
        size="sm"
        title="Remove repository from SmartFlows?"
        description="This unregisters the repository from ~/.smartflows/projects.json. No files on disk are deleted."
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmRemove(null)} disabled={removing}>
              Cancel
            </Button>
            <Button
              variant="danger"
              disabled={removing}
              onClick={() => void handleConfirmRemove()}
            >
              {removing ? 'Removing…' : 'Remove repository'}
            </Button>
          </>
        }
      >
        {confirmRemove && (
          <div className="rounded-xl border border-hairline bg-surface-subtle p-3 space-y-1">
            <div className="text-xs font-semibold text-fg">{confirmRemove.name}</div>
            <div className="font-mono text-[11px] text-fg-secondary break-all">
              {confirmRemove.path}
            </div>
          </div>
        )}
      </ModalDialog>
    </>
  )
}
