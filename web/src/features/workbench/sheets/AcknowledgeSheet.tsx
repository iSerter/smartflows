import React, { useEffect, useState } from 'react'
import { Button, Sheet } from '../../../ui'

export type Acknowledgement =
  | { kind: 'protected-paths'; subtaskId: string; paths: string[] }
  | { kind: 'baseline'; message: string; evidencePaths: string[] }

export function AcknowledgeSheet({
  request,
  onClose,
  busy,
  onViewDiff,
  onAccept
}: {
  request: Acknowledgement | null
  onClose: () => void
  busy: boolean
  onViewDiff: (subtaskId: string) => void
  onAccept: (request: Acknowledgement) => Promise<void>
}) {
  const [confirmed, setConfirmed] = useState(false)
  // A changed list needs a new confirmation.
  const key = JSON.stringify(request)
  useEffect(() => setConfirmed(false), [key])

  return (
    <Sheet
      open={request !== null}
      onOpenChange={(o) => !o && onClose()}
      size="md"
      title={
        request?.kind === 'baseline'
          ? 'Accept a failing baseline'
          : `Accept protected files of ${request?.subtaskId ?? ''}`
      }
      description={
        request?.kind === 'baseline'
          ? 'The checks already fail on the code the build starts from.'
          : 'These files can change what runs on your machine or in your automation once you merge.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant="attention"
            disabled={busy || !confirmed || !request}
            onClick={() => request && void onAccept(request)}
          >
            {request?.kind === 'baseline' ? 'Accept baseline' : 'Accept these files'}
          </Button>
        </>
      }
    >
      {request && (
        <div className="space-y-4 text-xs text-fg-secondary">
          {request.kind === 'protected-paths' ? (
            <>
              <ul className="space-y-1 rounded-xl border border-hairline bg-canvas p-3 font-mono text-fg">
                {request.paths.map((p) => (
                  <li key={p} className="break-all">
                    {p}
                  </li>
                ))}
              </ul>
              {/* Only subtasks have a diff view. `W<N>` is a fix of a whole wave. */}
              {!/^W\d+$/.test(request.subtaskId) && (
                <Button variant="secondary" size="xs" onClick={() => onViewDiff(request.subtaskId)}>
                  View the changes
                </Button>
              )}
            </>
          ) : (
            <>
              <p className="whitespace-pre-wrap break-words text-fg">{request.message}</p>
              {request.evidencePaths.length > 0 && (
                <ul className="space-y-1 font-mono">
                  {request.evidencePaths.map((p) => (
                    <li key={p} className="break-all">
                      data/04-implementation/{p}
                    </li>
                  ))}
                </ul>
              )}
              <p>Builders cannot tell these failures from their own, so expect weaker checks.</p>
            </>
          )}
          <label className="flex cursor-pointer items-start gap-2 text-fg">
            <input
              type="checkbox"
              className="mt-0.5"
              checked={confirmed}
              onChange={(e) => setConfirmed(e.target.checked)}
            />
            <span>
              {request.kind === 'baseline'
                ? 'I have read the failure and want to build on it anyway.'
                : `I have checked ${request.paths.length === 1 ? 'this file' : `all ${request.paths.length} files`} and accept the change.`}
            </span>
          </label>
        </div>
      )}
    </Sheet>
  )
}
