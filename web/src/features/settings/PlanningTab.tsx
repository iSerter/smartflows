import { RotateCcw } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import { DEFAULT_TARGET_SUBTASKS, type TargetSubtasks } from '../../../../src/schemas/subtaskSizing'
import { cn } from '../../lib/cn'
import { editTargetSubtasks, resetRawSlot, type RawConfigObject } from '../../model/settingsModel'
import { Button, StatusPill, Switch } from '../../ui'

function TargetSubtasksInput({
  bound,
  label,
  target,
  onCommit
}: {
  bound: keyof TargetSubtasks
  label: string
  target: TargetSubtasks
  onCommit: (next: TargetSubtasks) => void
}) {
  const saved = String(target[bound])
  const [text, setText] = useState(saved)
  // Follow changes from outside, such as Reset, a preset change or the other bound.
  useEffect(() => setText(saved), [saved])

  const commit = () => {
    const next = editTargetSubtasks(target, bound, text)
    setText(next ? String(next[bound]) : saved)
    // Leaving an unchanged field must not create an override.
    if (next && (next.min !== target.min || next.max !== target.max)) onCommit(next)
  }

  return (
    <label className="block space-y-1">
      <span className="block text-fg-secondary">{label}</span>
      <input
        type="number"
        min={1}
        step={1}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit()
        }}
        aria-describedby="target-subtasks-hint"
        className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
      />
    </label>
  )
}

export function PlanningTab({
  raw,
  effective,
  onChangeRaw
}: {
  raw: RawConfigObject
  effective: any
  onChangeRaw: (next: RawConfigObject) => void
}) {
  const agentIds = Object.keys(effective?.agents ?? {})
  const effPlan = effective?.planning ?? {}
  const targetSubtasks: TargetSubtasks = { ...DEFAULT_TARGET_SUBTASKS, ...effPlan.synthesis?.targetSubtasks }
  const commitTargetSubtasks = (next: TargetSubtasks) => updateSlot('synthesis', { targetSubtasks: next })

  const updateSlot = <K extends 'clarify' | 'proposals' | 'crossReview' | 'synthesis'>(
    slot: K,
    patch: Record<string, unknown>
  ) => {
    const next = structuredClone(raw)
    next.planning = next.planning ?? {}
    const current = structuredClone(raw.planning?.[slot] ?? effPlan[slot] ?? {})
    ;(next.planning as any)[slot] = { ...current, ...patch }
    onChangeRaw(next)
  }

  return (
    <div className="space-y-5">
      {/* Clarify Gate */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Clarify Gate</h3>
            <StatusPill
              label={raw.planning?.clarify ? 'Override' : 'Inherited'}
              tone={raw.planning?.clarify ? 'human' : 'neutral'}
            />
          </div>
          {raw.planning?.clarify && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'planning.clarify'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-2 items-center">
          <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
            <span className="text-fg">Enable clarify check before blind plans</span>
            <Switch
              checked={Boolean(effPlan.clarify?.enabled)}
              onCheckedChange={(enabled) => updateSlot('clarify', { enabled })}
              ariaLabel="Enable clarify gate"
            />
          </label>
          <div className="flex items-center gap-2">
            <span className="text-fg-secondary shrink-0">Clarify agent:</span>
            <select
              value={effPlan.clarify?.agent ?? agentIds[0] ?? ''}
              onChange={(e) => updateSlot('clarify', { agent: e.target.value })}
              className="flex-1 rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              {agentIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
        </div>
      </section>

      {/* Proposals */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Plan Proposals</h3>
            <StatusPill
              label={raw.planning?.proposals ? 'Override' : 'Inherited'}
              tone={raw.planning?.proposals ? 'human' : 'neutral'}
            />
          </div>
          {raw.planning?.proposals && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'planning.proposals'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="space-y-2">
          <div className="text-fg-secondary">Default blind planning agents:</div>
          <div className="flex flex-wrap gap-2">
            {agentIds.map((id) => {
              const cur: string[] = effPlan.proposals?.agents ?? []
              const active = cur.includes(id)
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => {
                    const nextAgents = active
                      ? cur.filter((x) => x !== id)
                      : [...cur, id]
                    if (nextAgents.length === 0) return
                    updateSlot('proposals', { agents: nextAgents })
                  }}
                  className={cn(
                    'rounded-lg border px-3 py-1.5 text-xs cursor-pointer transition-colors',
                    active
                      ? 'border-accent bg-accent/10 text-fg font-medium'
                      : 'border-hairline bg-canvas text-fg-secondary hover:bg-surface-subtle'
                  )}
                >
                  {id}
                </button>
              )
            })}
          </div>
        </div>

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
          <span className="text-fg">Enforce blind snapshots by default</span>
          <Switch
            checked={effPlan.proposals?.blind !== false}
            onCheckedChange={(blind) => updateSlot('proposals', { blind })}
            ariaLabel="Blind snapshots by default"
          />
        </label>
      </section>

      {/* Cross-Review */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Cross-Review</h3>
            <StatusPill
              label={raw.planning?.crossReview ? 'Override' : 'Inherited'}
              tone={raw.planning?.crossReview ? 'human' : 'neutral'}
            />
          </div>
          {raw.planning?.crossReview && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'planning.crossReview'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-fg-secondary">Pairing policy</label>
            <select
              value={effPlan.crossReview?.policy ?? 'different-family'}
              onChange={(e) => updateSlot('crossReview', { policy: e.target.value })}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              <option value="different-family">different-family</option>
              <option value="all-peers">all-peers</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Reviews per proposal</label>
            <select
              value={String(effPlan.crossReview?.reviewsPerProposal ?? 1)}
              onChange={(e) => {
                const v = e.target.value
                updateSlot('crossReview', {
                  reviewsPerProposal: v === 'all-peers' ? 'all-peers' : Number(v)
                })
              }}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              <option value="0">0</option>
              <option value="1">1</option>
              <option value="2">2</option>
              <option value="3">3</option>
              <option value="all-peers">all-peers</option>
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Rubric</label>
            <input
              type="text"
              value={effPlan.crossReview?.rubric ?? 'builtin:cross-review'}
              onChange={(e) => updateSlot('crossReview', { rubric: e.target.value })}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            />
          </div>
        </div>
      </section>

      {/* Synthesis */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3 text-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Synthesis &amp; Decomposition</h3>
            <StatusPill
              label={raw.planning?.synthesis ? 'Override' : 'Inherited'}
              tone={raw.planning?.synthesis ? 'human' : 'neutral'}
            />
          </div>
          {raw.planning?.synthesis && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'planning.synthesis'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-fg-secondary">Synthesizer agent</label>
            <select
              value={effPlan.synthesis?.agent ?? agentIds[0] ?? ''}
              onChange={(e) => updateSlot('synthesis', { agent: e.target.value })}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              {agentIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Decomposer agent (Split)</label>
            <select
              value={effPlan.synthesis?.decomposerAgent ?? agentIds[0] ?? ''}
              onChange={(e) => updateSlot('synthesis', { decomposerAgent: e.target.value })}
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
            >
              {agentIds.map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Max auto-revisions / run</label>
            <input
              type="number"
              min={0}
              max={10}
              value={effPlan.synthesis?.maxAutoRevisionsPerInvocation ?? 2}
              onChange={(e) =>
                updateSlot('synthesis', {
                  maxAutoRevisionsPerInvocation: Math.max(0, parseInt(e.target.value, 10) || 0)
                })
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="grid gap-3 sm:grid-cols-3">
            <TargetSubtasksInput
              bound="min"
              label="Minimum subtasks per split"
              target={targetSubtasks}
              onCommit={commitTargetSubtasks}
            />
            <TargetSubtasksInput
              bound="max"
              label="Maximum subtasks per split"
              target={targetSubtasks}
              onCommit={commitTargetSubtasks}
            />
          </div>
          <p id="target-subtasks-hint" className="text-fg-muted">
            A soft target. A split may use fewer subtasks, or more with a justification.
          </p>
        </div>

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
          <span className="text-fg">Allow auto-approve for split (<code>allowAutoApproveForSplit</code>)</span>
          <Switch
            checked={Boolean(effPlan.synthesis?.allowAutoApproveForSplit)}
            onCheckedChange={(allowAutoApproveForSplit) =>
              updateSlot('synthesis', { allowAutoApproveForSplit })
            }
            ariaLabel="Allow auto approve for split"
          />
        </label>
      </section>
    </div>
  )
}
