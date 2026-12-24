import React from 'react'
import { cn } from '../../../lib/cn'
import { familyColorClass } from '../../../lib/format'
import { missingAgents } from '../../../model/formDefaults'

/** Buttons to select agents. A selected agent that left the config stays, marked. */
export function AgentPicker({
  agents,
  selected,
  onChange,
  describe
}: {
  agents: Record<string, any>
  selected: string[]
  onChange: (next: string[]) => void
  /** A short note after the name. */
  describe?: (agent: any) => string
}) {
  const configured = Object.keys(agents)
  return (
    <div className="flex flex-wrap gap-2">
      {[...configured, ...missingAgents(selected, configured)].map((id) => {
        const agent = agents[id]
        const active = selected.includes(id)
        return (
          <button
            key={id}
            type="button"
            aria-pressed={active}
            onClick={() =>
              onChange(active ? selected.filter((x) => x !== id) : [...selected, id])
            }
            className={cn(
              'inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-xs transition-colors cursor-pointer',
              !agent
                ? 'border-danger-border/45 bg-danger-bg text-danger-fg'
                : active
                  ? 'border-accent bg-accent/10 text-fg font-medium'
                  : 'border-hairline bg-canvas text-fg-secondary hover:bg-surface-subtle'
            )}
          >
            <span
              className={cn('h-2 w-2 rounded-full', familyColorClass(agent?.family))}
              aria-hidden="true"
            />
            <span>{id}</span>
            {!agent ? (
              <span className="text-[11px]">no longer configured</span>
            ) : (
              describe && <span className="text-[11px] text-fg-muted">{describe(agent)}</span>
            )}
          </button>
        )
      })}
    </div>
  )
}

/** Options of a select for one agent, with the same rule. */
export function AgentOptions({ agents, selected }: { agents: Record<string, any>; selected: string }) {
  const configured = Object.keys(agents)
  return (
    <>
      {configured.map((id) => (
        <option key={id} value={id}>
          {id} ({agents[id]?.provider}:{agents[id]?.model})
        </option>
      ))}
      {selected && !configured.includes(selected) && (
        <option value={selected}>{selected} (no longer configured)</option>
      )}
    </>
  )
}
