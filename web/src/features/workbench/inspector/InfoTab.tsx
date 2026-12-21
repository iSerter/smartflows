import { AlertTriangle } from 'lucide-react'
import React from 'react'
import type { FullTaskDetail } from '../../../api'
import { ProvenanceDetails } from '../ProvenancePopover'

export function InfoTab({ detail }: { detail: FullTaskDetail }) {
  const violated = detail.documents.suggestions.filter((s) => s.blindnessViolated)

  return (
    <div className="space-y-4">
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
