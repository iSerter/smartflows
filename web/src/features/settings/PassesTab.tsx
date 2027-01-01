import { ArrowDown, ArrowUp, Plus, RotateCcw, Trash2 } from 'lucide-react'
import React from 'react'
import {
  listAgentOptions,
  reorderArray,
  resetRawSlot,
  type RawConfigObject
} from '../../model/settingsModel'
import { Button, StatusPill } from '../../ui'

export function PassesTab({
  raw,
  effective,
  scope = 'project',
  overriddenByDefaultWorkflow,
  onChangeRaw
}: {
  raw: RawConfigObject
  effective: any
  scope?: 'project' | 'workflow'
  overriddenByDefaultWorkflow?: string | null
  onChangeRaw: (next: RawConfigObject) => void
}) {
  const overridden = raw.planning?.masterReviewPasses !== undefined
  const passes: any[] = effective?.planning?.masterReviewPasses ?? []
  const agentIds = Object.keys(effective?.agents ?? {})

  const setPasses = (nextPasses: any[]) => {
    const next = structuredClone(raw)
    next.planning = next.planning ?? {}
    next.planning.masterReviewPasses = nextPasses
    onChangeRaw(next)
  }

  const updatePass = (idx: number, patch: Record<string, unknown>) => {
    const copy = structuredClone(passes)
    copy[idx] = { ...copy[idx], ...patch }
    setPasses(copy)
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-semibold text-fg">Master Review Passes</h2>
            <StatusPill
              label={
                scope === 'workflow'
                  ? overridden
                    ? 'From workflow'
                    : `From preset ${effective?.preset}`
                  : overridden
                    ? 'Custom override'
                    : `Inherited from ${effective?.preset}`
              }
              tone={overridden ? 'human' : 'neutral'}
            />
            {scope === 'project' && overriddenByDefaultWorkflow && (
              <StatusPill
                label={`Overridden by default workflow ${overriddenByDefaultWorkflow}`}
                tone="attention"
              />
            )}
          </div>
          <p className="text-xs text-fg-secondary">
            Forward-only ordered verification passes evaluated after master plan synthesis.
          </p>
        </div>

        <div className="flex items-center gap-2">
          {overridden && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'planning.masterReviewPasses'))}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>{scope === 'workflow' ? 'Reset' : 'Reset to preset'}</span>
            </Button>
          )}
          <Button
            variant="secondary"
            size="xs"
            onClick={() =>
              setPasses([
                ...structuredClone(passes),
                {
                  id: `pass-${passes.length + 1}`,
                  rubric: 'builtin:security',
                  reviewers: 'different-family',
                  count: 1,
                  defaultReviseRounds: 1
                }
              ])
            }
          >
            <Plus className="h-3.5 w-3.5" />
            <span>Add pass</span>
          </Button>
        </div>
      </div>

      <div className="space-y-2.5">
        {passes.map((p, idx) => {
          const isExplicit = Array.isArray(p.reviewers)
          return (
            <div
              key={`${p.id}-${idx}`}
              className="rounded-2xl border border-hairline bg-surface p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-fg-muted">
                  Pass {idx + 1}
                </span>
                <div className="flex items-center gap-1">
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={idx === 0}
                    aria-label="Move pass up"
                    onClick={() => setPasses(reorderArray(passes, idx, idx - 1))}
                  >
                    <ArrowUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={idx === passes.length - 1}
                    aria-label="Move pass down"
                    onClick={() => setPasses(reorderArray(passes, idx, idx + 1))}
                  >
                    <ArrowDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="xs"
                    aria-label={`Remove pass ${p.id}`}
                    onClick={() => setPasses(passes.filter((_, i) => i !== idx))}
                    className="text-danger-fg hover:bg-danger-bg"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>

              <div className="grid gap-3 md:grid-cols-4">
                <div className="space-y-1">
                  <label className="block text-fg-secondary">Pass ID</label>
                  <input
                    type="text"
                    value={p.id}
                    onChange={(e) => updatePass(idx, { id: e.target.value })}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-fg-secondary">Rubric</label>
                  <input
                    type="text"
                    value={p.rubric}
                    onChange={(e) => updatePass(idx, { rubric: e.target.value })}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                  />
                </div>
                <div className="space-y-1">
                  <label className="block text-fg-secondary">Reviewers selector</label>
                  <select
                    value={isExplicit ? 'explicit' : p.reviewers}
                    onChange={(e) => {
                      const val = e.target.value
                      if (val === 'explicit') {
                        // A new list starts with a defined agent, never an empty or unknown one.
                        if (agentIds[0]) updatePass(idx, { reviewers: [agentIds[0]] })
                      } else {
                        updatePass(idx, { reviewers: val })
                      }
                    }}
                    className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg"
                  >
                    <option value="different-family">different-family</option>
                    <option value="all-peers">all-peers</option>
                    <option value="explicit">explicit agents…</option>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <label className="block text-fg-secondary">Count</label>
                    <input
                      type="number"
                      min={1}
                      max={8}
                      disabled={isExplicit}
                      value={p.count ?? 1}
                      onChange={(e) =>
                        updatePass(idx, { count: Math.max(1, parseInt(e.target.value, 10) || 1) })
                      }
                      className="w-full rounded-lg border border-hairline bg-canvas px-2 py-1.5 text-fg tabular-nums disabled:opacity-40"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="block text-fg-secondary">Revise rds</label>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={p.defaultReviseRounds}
                      onChange={(e) =>
                        updatePass(idx, {
                          defaultReviseRounds: Math.max(0, parseInt(e.target.value, 10) || 0)
                        })
                      }
                      className="w-full rounded-lg border border-hairline bg-canvas px-2 py-1.5 text-fg tabular-nums"
                    />
                  </div>
                </div>
              </div>

              {isExplicit && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <span className="text-fg-muted">Explicit reviewers:</span>
                  {listAgentOptions(agentIds, p.reviewers).map(({ id, label }) => {
                    const selected = (p.reviewers as string[]).includes(id)
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          const cur = p.reviewers as string[]
                          const nextList = selected
                            ? cur.filter((x) => x !== id)
                            : [...cur, id]
                          if (nextList.length === 0) return
                          updatePass(idx, { reviewers: nextList })
                        }}
                        className={
                          selected
                            ? 'rounded-md border border-accent bg-accent/10 px-2 py-0.5 text-fg font-medium cursor-pointer'
                            : 'rounded-md border border-hairline bg-canvas px-2 py-0.5 text-fg-secondary cursor-pointer'
                        }
                      >
                        {label}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
