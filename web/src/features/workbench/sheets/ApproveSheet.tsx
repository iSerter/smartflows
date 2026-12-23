import { CheckCircle2, XCircle } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import { shortSha } from '../../../lib/format'
import {
  buildApprovalChecklist,
  type ChecklistFixTarget
} from '../../../model/approvalChecklist'
import { Button, Sheet, Switch } from '../../../ui'
import { DiffView } from '../DiffView'
import { SubtaskSizingNotice } from '../SubtaskSizingNotice'
import { BatchPreviewBox, useActionPreview } from './BatchPreviewBox'

export function ApproveSheet({
  open,
  onOpenChange,
  slug,
  projectId,
  detail,
  busy,
  onApprove,
  onSplitOnly,
  onFixTarget
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slug: string
  projectId: string
  detail: FullTaskDetail
  busy: boolean
  onApprove: (params: { split: boolean; acknowledgeStaleBrief: boolean }) => Promise<void>
  onSplitOnly: () => Promise<void>
  onFixTarget: (target: ChecklistFixTarget) => void
}) {
  const { state, config } = detail
  const [ackStale, setAckStale] = useState(false)
  const [confirmedSplit, setConfirmedSplit] = useState(false)

  const checklist = useMemo(
    () => buildApprovalChecklist(state, ackStale),
    [state, ackStale]
  )

  const splitPreview = useActionPreview({
    enabled: open && (checklist.canApprove || state.canSplit),
    slug,
    projectId,
    action: 'split',
    clientEstimateRuns: 1,
    confirmThreshold: config?.safety?.confirmBatchAboveRuns ?? 10
  })

  // Parse last verified vs current text when human edited on disk
  const verifiedHist = state.masterPlanState.lastVerifiedSha256
    ? detail.documents.masterHistory.find(
        (h) => h.sha256 === state.masterPlanState.lastVerifiedSha256
      )
    : null

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="lg"
      title="Approve & Split Master Plan"
      description="Review verification checks before recording approval and decomposing into an execution Subtask DAG."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          {state.canSplit && (
            <Button
              variant="secondary"
              disabled={busy || (splitPreview.requiresConfirmation && !confirmedSplit)}
              onClick={() => void onSplitOnly()}
            >
              Run split only
            </Button>
          )}
          <Button
            variant="secondary"
            disabled={busy || !checklist.canApprove}
            onClick={() =>
              void onApprove({ split: false, acknowledgeStaleBrief: ackStale })
            }
          >
            Approve only
          </Button>
          <Button
            variant="primary"
            disabled={
              busy ||
              !checklist.canApprove ||
              (splitPreview.requiresConfirmation && !confirmedSplit)
            }
            onClick={() =>
              void onApprove({ split: true, acknowledgeStaleBrief: ackStale })
            }
          >
            {busy ? 'Approving…' : 'Approve & split into subtasks'}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {/* Approval Checklist */}
        <div className="space-y-2">
          <div className="text-xs font-semibold text-fg">Readiness checklist</div>
          <div className="divide-y divide-hairline overflow-hidden rounded-xl border border-hairline bg-canvas">
            {checklist.items.map((item) => (
              <div
                key={item.id}
                className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
              >
                <div className="flex items-start gap-2.5 min-w-0">
                  {item.passed ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success-fg" />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-danger-fg" />
                  )}
                  <div className="space-y-0.5 min-w-0">
                    <div className="font-medium text-fg">{item.label}</div>
                    <div className="text-[11px] text-fg-secondary">{item.detail}</div>
                  </div>
                </div>
                {!item.passed && item.fixTarget && item.fixLabel && (
                  <Button
                    variant="secondary"
                    size="xs"
                    onClick={() => {
                      if (item.fixTarget!.kind === 'ack-stale-brief') {
                        setAckStale(true)
                      } else {
                        onOpenChange(false)
                        onFixTarget(item.fixTarget!)
                      }
                    }}
                  >
                    {item.fixLabel}
                  </Button>
                )}
              </div>
            ))}
          </div>
        </div>

        {/* Conditional stale-brief acknowledgement toggle */}
        {state.requiresStaleBriefAckForApprove && (
          <div className="rounded-xl border border-attention-border/40 bg-attention-bg/70 p-3.5 text-xs text-attention-fg">
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="space-y-0.5">
                <div className="font-semibold">Acknowledge updated task brief</div>
                <div className="text-[11px] opacity-90">
                  <code>00-task-brief.md</code> changed after{' '}
                  <code>{state.staleArtifactIds.join(', ')}</code>. Toggle to confirm approval anyway.
                </div>
              </div>
              <Switch
                checked={ackStale}
                onCheckedChange={setAckStale}
                ariaLabel="Acknowledge stale brief"
              />
            </label>
          </div>
        )}

        {/* Diff since last verified SHA when human edited */}
        {state.masterPlanState.humanEditedOnDisk &&
          state.masterPlanState.diffSinceLastVerified && (
            <div className="space-y-2">
              <div className="text-xs font-semibold text-fg">
                Your edits since last verified revision (
                <code>{shortSha(state.masterPlanState.lastVerifiedSha256)}</code>)
              </div>
              {verifiedHist && detail.documents.masterPlanMarkdown !== null ? (
                <DiffView
                  leftTitle={`Verified v${verifiedHist.revision}`}
                  leftText={verifiedHist.markdown}
                  rightTitle="Current 02-master-plan.md"
                  rightText={detail.documents.masterPlanMarkdown}
                  layout="unified"
                  maxHeightClass="max-h-60"
                />
              ) : (
                <pre className="max-h-56 overflow-auto rounded-xl border border-hairline bg-code-bg p-3 font-mono text-[11px] text-code-fg">
                  {state.masterPlanState.diffSinceLastVerified}
                </pre>
              )}
            </div>
          )}

        {detail.records.taskGraph && <SubtaskSizingNotice graph={detail.records.taskGraph} />}

        {(checklist.canApprove || state.canSplit) && (
          <BatchPreviewBox
            {...splitPreview}
            confirmed={confirmedSplit}
            onConfirmedChange={setConfirmedSplit}
          />
        )}
      </div>
    </Sheet>
  )
}
