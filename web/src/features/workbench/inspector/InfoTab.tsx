import {
  AlertTriangle,
  ExternalLink,
  GitBranch,
  GitPullRequest,
  RefreshCw,
  Settings,
  Trash2,
  Workflow
} from 'lucide-react'
import React, { useState } from 'react'
import {
  removeGithubTask,
  retryGithubSync,
  type FullTaskDetail
} from '../../../api'
import { canChangeTaskWorkflow, taskWorkflowDisplayName } from '../../../model/workflowModel'
import { Button, StatusPill, pushToast } from '../../../ui'
import { ProvenanceDetails } from '../ProvenancePopover'

export function InfoTab({
  detail,
  projectId,
  slug,
  onReloadDetail,
  onWorktreeRemoved,
  onOpenChangeWorkflow,
  onOpenWorkflowSettings
}: {
  detail: FullTaskDetail
  projectId?: string
  slug?: string
  onReloadDetail?: () => Promise<void>
  onWorktreeRemoved?: () => void
  onOpenChangeWorkflow?: () => void
  onOpenWorkflowSettings?: () => void
}) {
  const [busySync, setBusySync] = useState(false)
  const [busyRemove, setBusyRemove] = useState(false)
  const [removeError, setRemoveError] = useState<string | null>(null)

  const violated = detail.documents.proposals.filter((s) => s.blindnessViolated)
  const origin = detail.origin
  const effectiveProjectId = projectId ?? detail.projectId
  const effectiveSlug = slug ?? detail.state.slug
  const workflowName = taskWorkflowDisplayName(detail.workflow, detail.manifest?.preset)
  const workflowIssue = detail.state.workflowIssue
  const changeCheck = canChangeTaskWorkflow(detail.state)

  const handleRetrySync = async () => {
    setBusySync(true)
    setRemoveError(null)
    try {
      await retryGithubSync(effectiveProjectId, effectiveSlug)
      pushToast({
        title: 'GitHub gate sync triggered',
        description: `Queued sync for ${effectiveSlug}.`,
        tone: 'info'
      })
      if (onReloadDetail) await onReloadDetail()
    } catch (err: any) {
      pushToast({
        title: 'Retry sync failed',
        description: err?.message ?? String(err),
        tone: 'danger'
      })
    } finally {
      setBusySync(false)
    }
  }

  const handleRemoveWorktree = async () => {
    const confirmed = window.confirm(
      `Remove the local external worktree for '${effectiveSlug}'? Your remote branch and Draft PR on GitHub will be kept.`
    )
    if (!confirmed) return
    setBusyRemove(true)
    setRemoveError(null)
    try {
      await removeGithubTask(effectiveProjectId, effectiveSlug)
      pushToast({
        title: 'Worktree removed',
        description: `Removed local worktree for ${effectiveSlug}. Remote branch and PR were kept.`,
        tone: 'success'
      })
      onWorktreeRemoved?.()
    } catch (err: any) {
      const msg = err?.message ?? String(err)
      setRemoveError(msg)
      pushToast({
        title: 'Could not remove worktree',
        description: msg,
        tone: 'danger'
      })
    } finally {
      setBusyRemove(false)
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-hairline bg-surface p-3 text-xs space-y-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 font-semibold text-fg">
            <Workflow className="h-3.5 w-3.5 text-fg-muted" />
            <span>Workflow</span>
          </div>
          {onOpenChangeWorkflow && (
            <Button
              variant="secondary"
              size="xs"
              disabled={!changeCheck.allowed}
              title={changeCheck.reason}
              onClick={onOpenChangeWorkflow}
            >
              Change
            </Button>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-fg-secondary">
          <span className="font-medium text-fg">{workflowName}</span>
          <StatusPill
            label={
              workflowIssue
                ? 'Missing workflow'
                : detail.workflow?.choice === null
                  ? 'Project default'
                  : 'Named'
            }
            tone={workflowIssue ? 'danger' : 'neutral'}
          />
        </div>

        {workflowIssue && (
          <div className="rounded-lg border border-danger-border/40 bg-danger-bg px-2.5 py-2 text-[11px] text-danger-fg space-y-1.5">
            <p className="whitespace-pre-wrap break-words">{workflowIssue.reason}</p>
            {!workflowIssue.canChange && onOpenWorkflowSettings && (
              <Button variant="secondary" size="xs" onClick={onOpenWorkflowSettings}>
                <Settings className="h-3 w-3" />
                <span>Open Workflow Settings</span>
              </Button>
            )}
          </div>
        )}

        {!changeCheck.allowed && changeCheck.reason && (
          <p className="text-[11px] text-fg-muted">{changeCheck.reason}</p>
        )}
      </div>

      {origin?.kind === 'github' && (
        <div className="rounded-xl border border-hairline bg-surface p-3 text-xs space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 font-semibold text-fg">
              <GitBranch className="h-3.5 w-3.5 text-fg-muted" />
              <span>GitHub Automation</span>
            </div>
            {origin.syncState && (
              <StatusPill
                label={origin.syncState}
                tone={
                  origin.syncState === 'push-blocked' || origin.syncState === 'diverged'
                    ? 'danger'
                    : origin.syncState === 'paused'
                      ? 'success'
                      : 'info'
                }
              />
            )}
          </div>

          <div className="space-y-1 text-fg-secondary">
            <div className="flex items-center justify-between gap-2">
              <span>Branch</span>
              <code className="truncate max-w-[190px] text-fg">{origin.branch}</code>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span>Issue</span>
              {origin.issueUrl ? (
                <a
                  href={origin.issueUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-accent-link hover:underline"
                >
                  <span>#{origin.issueNumber}</span>
                  <ExternalLink className="h-3 w-3" />
                </a>
              ) : (
                <span className="text-fg">#{origin.issueNumber}</span>
              )}
            </div>
            {origin.prUrl && (
              <div className="flex items-center justify-between gap-2">
                <span>Draft PR</span>
                <a
                  href={origin.prUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-accent-link hover:underline"
                >
                  <GitPullRequest className="h-3 w-3" />
                  <span>Open PR</span>
                </a>
              </div>
            )}
          </div>

          {origin.syncError && (
            <div className="rounded-lg border border-danger-border/40 bg-danger-bg px-2.5 py-2 text-[11px] text-danger-fg whitespace-pre-wrap break-words">
              {origin.syncError}
            </div>
          )}

          {removeError && (
            <div className="rounded-lg border border-danger-border/40 bg-danger-bg px-2.5 py-2 text-[11px] text-danger-fg whitespace-pre-wrap break-words">
              {removeError}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              variant="secondary"
              size="xs"
              disabled={busySync}
              onClick={() => void handleRetrySync()}
            >
              <RefreshCw className={`h-3 w-3 ${busySync ? 'animate-spin' : ''}`} />
              <span>{busySync ? 'Syncing…' : 'Retry sync'}</span>
            </Button>
            <Button
              variant="ghost"
              size="xs"
              disabled={busyRemove}
              onClick={() => void handleRemoveWorktree()}
            >
              <Trash2 className="h-3 w-3 text-danger-fg" />
              <span className="text-danger-fg">
                {busyRemove ? 'Removing…' : 'Remove worktree'}
              </span>
            </Button>
          </div>
        </div>
      )}

      {violated.length > 0 && (
        <div className="rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-xs text-attention-fg space-y-1.5">
          <div className="flex items-center gap-1.5 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>Blindness Audit Warnings</span>
          </div>
          {violated.map((s) => (
            <div key={s.id} className="space-y-0.5 text-[11px]">
              <div className="font-medium">
                {s.id} ({s.agentId}) read outside its isolated snapshot:
              </div>
              {Array.isArray(s.outsideReads) && s.outsideReads.length > 0 && (
                <ul className="list-disc pl-4 font-mono text-[10px]">
                  {s.outsideReads.slice(0, 6).map((p: string, idx: number) => (
                    <li key={idx} className="break-all">
                      {p}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      )}

      <ProvenanceDetails detail={detail} />
    </div>
  )
}
