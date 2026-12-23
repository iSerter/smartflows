import { Info } from 'lucide-react'
import React from 'react'
import type { FullTaskDetail } from '../../api'
import { shortSha } from '../../lib/format'
import { Button, CopyButton, Popover, StatusPill, Tooltip } from '../../ui'

export function ProvenanceDetails({ detail }: { detail: FullTaskDetail }) {
  const { state, manifest, records } = detail
  const mp = state.masterPlanState
  const ctx = records.context

  return (
    <div className="space-y-4 text-xs">
      <div className="space-y-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
          Checksums &amp; Revisions
        </div>
        <div className="space-y-1.5 rounded-xl border border-hairline bg-canvas p-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-fg-secondary">Brief SHA</span>
            <div className="flex items-center gap-1.5">
              <code className="font-mono text-[11px] text-fg">
                {shortSha(state.currentBriefSha256)}
              </code>
              {state.currentBriefSha256 && (
                <CopyButton value={state.currentBriefSha256} label="Copy" />
              )}
            </div>
          </div>

          {mp.exists && (
            <>
              <div className="flex items-center justify-between gap-2">
                <span className="text-fg-secondary">
                  Master v{manifest.masterPlan?.revision ?? 1} (disk)
                </span>
                <div className="flex items-center gap-1.5">
                  <code className="font-mono text-[11px] text-fg">
                    {shortSha(mp.diskSha256)}
                  </code>
                  {mp.diskSha256 && <CopyButton value={mp.diskSha256} label="Copy" />}
                </div>
              </div>
              {mp.lastVerifiedSha256 && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-fg-secondary">Last verified SHA</span>
                  <div className="flex items-center gap-1.5">
                    <code className="font-mono text-[11px] text-fg">
                      {shortSha(mp.lastVerifiedSha256)}
                    </code>
                    <CopyButton value={mp.lastVerifiedSha256} label="Copy" />
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Verification & Pass Lineage */}
      {mp.exists && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
            Verification &amp; Pass Lineage
          </div>
          <div className="space-y-2 rounded-xl border border-hairline bg-canvas p-2.5">
            <div className="flex items-center justify-between">
              <span className="text-fg-secondary">Required headings (7)</span>
              <StatusPill
                label={mp.headingsCheck?.ok ? 'Valid' : 'Missing'}
                tone={mp.headingsCheck?.ok ? 'success' : 'danger'}
              />
            </div>
            <div className="flex items-center justify-between">
              <span className="text-fg-secondary">Findings ledger</span>
              <StatusPill
                label={
                  mp.findingsLedgerCheck?.ok
                    ? `${mp.findingsLedgerCheck.resolvedCount}/${mp.findingsLedgerCheck.totalRequired} verified`
                    : `${mp.findingsLedgerCheck?.violations?.length ?? 0} violation(s)`
                }
                tone={mp.findingsLedgerCheck?.ok ? 'success' : 'attention'}
              />
            </div>
            {mp.passStatuses.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-hairline">
                {mp.passStatuses.map((p) => (
                  <div key={p.passId} className="flex items-center justify-between gap-2">
                    <span className="truncate text-fg-secondary">
                      {p.passId} <span className="text-fg-muted">({p.rubric})</span>
                    </span>
                    <StatusPill
                      label={p.verified ? p.verifiedVia : 'unverified'}
                      tone={p.verified ? 'success' : 'attention'}
                    />
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Repository Context */}
      {ctx && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
            Repository Context (`00-context.json`)
          </div>
          <div className="space-y-1 rounded-xl border border-hairline bg-canvas p-2.5 text-fg-secondary">
            <div className="flex items-center justify-between">
              <span>Branch</span>
              <code className="text-fg">{ctx.branch ?? 'detached'}</code>
            </div>
            <div className="flex items-center justify-between">
              <span>HEAD</span>
              <code className="text-fg">{shortSha(ctx.headSha)}</code>
            </div>
            <div className="flex items-center justify-between">
              <span>Dirty files overlaid</span>
              <span className="tabular-nums text-fg">{ctx.dirtyPathsApplied?.length ?? 0}</span>
            </div>
          </div>
        </div>
      )}

      {/* Model & Provider Audit */}
      {detail.documents.proposals.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-fg-muted">
            Plan Authors
          </div>
          <div className="space-y-1 rounded-xl border border-hairline bg-canvas p-2.5">
            {detail.documents.proposals.map((s) => (
              <div key={s.id} className="flex items-center justify-between gap-2">
                <span className="font-medium text-fg">
                  {s.id} · {s.agentId}
                </span>
                <span className="truncate font-mono text-[10px] text-fg-muted">
                  {s.reportedModel ?? s.configuredModel} ({s.family})
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}

export function ProvenancePopover({ detail }: { detail: FullTaskDetail }) {
  return (
    <Popover
      align="end"
      className="w-80 max-h-[75vh] overflow-y-auto"
      trigger={
        <span>
          <Tooltip content="Provenance, SHA-256 checksums, and pass lineage">
            <Button variant="ghost" size="xs" aria-label="Task provenance">
              <Info className="h-3.5 w-3.5" />
            </Button>
          </Tooltip>
        </span>
      }
    >
      <ProvenanceDetails detail={detail} />
    </Popover>
  )
}
