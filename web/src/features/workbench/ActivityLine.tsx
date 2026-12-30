import React from 'react'
import type { FlakyCheckWire, ImplementationActivityWire } from '../../../../src/schemas/wireTypes'
import { useNow } from '../../lib/useNow'
import { activityLabel, flakyWarning } from '../../model/buildActivity'

export function ActivityLine({ activity }: { activity: ImplementationActivityWire }) {
  const now = useNow(true)
  return <p className="text-xs font-medium text-fg tabular-nums">{activityLabel(activity, now)}</p>
}

export function FlakyWarnings({ flaky }: { flaky: FlakyCheckWire[] }) {
  if (flaky.length === 0) return null
  return (
    <ul
      aria-label="Flaky checks"
      className="space-y-1 rounded-xl border border-attention-border/40 bg-attention-bg p-2.5 text-xs text-attention-fg"
    >
      {flaky.map((f, i) => (
        <li key={i} className="break-words">
          {flakyWarning(f)}
        </li>
      ))}
    </ul>
  )
}
