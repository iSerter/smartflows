import { ArrowUpRight, Search } from 'lucide-react'
import React, { useMemo, useState } from 'react'
import type { FullTaskDetail } from '../../../api'
import {
  buildCombinedFindings,
  filterFindings,
  summarizeFindings,
  type FindingResolutionFilter
} from '../../../model/findings'
import { Button, SegmentedControl, StatusPill, Tooltip } from '../../../ui'

export function FindingsTab({
  detail,
  onJumpToMasterHeading
}: {
  detail: FullTaskDetail
  onJumpToMasterHeading: (heading: string) => void
}) {
  const [filterRes, setFilterRes] = useState<FindingResolutionFilter>('all')
  const [search, setSearch] = useState('')

  const allItems = useMemo(
    () =>
      buildCombinedFindings({
        activeRequiredFindings: detail.state.activeRequiredFindings ?? [],
        ledgerEntries: detail.records.ledger?.entries ?? []
      }),
    [detail.state.activeRequiredFindings, detail.records.ledger]
  )

  const summary = useMemo(() => summarizeFindings(allItems), [allItems])
  const filtered = useMemo(
    () => filterFindings(allItems, filterRes, search),
    [allItems, filterRes, search]
  )

  const masterExists = detail.state.masterPlanState.exists

  return (
    <div className="space-y-3">
      {/* Resolution Summary Bar */}
      <div className="rounded-2xl border border-hairline bg-canvas p-3.5 space-y-2">
        <div className="flex items-center justify-between text-[13px]">
          <span className="font-semibold text-fg">
            {summary.total === 0
              ? 'No required findings yet'
              : summary.openCount === 0
                ? '100% accounted for'
                : `${summary.openCount} open of ${summary.total}`}
          </span>
          <span className="font-mono text-xs text-fg-muted tabular-nums">
            {summary.resolvedPercent}%
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-subtle">
          <div
            className="h-full rounded-full bg-success-border transition-[width] duration-200"
            style={{ width: `${summary.resolvedPercent}%` }}
          />
        </div>
      </div>

      {/* Filter & Search */}
      <div className="space-y-2">
        <SegmentedControl<FindingResolutionFilter>
          value={filterRes}
          onValueChange={setFilterRes}
          layoutId="sf-findings-filter"
          size="xs"
          ariaLabel="Filter findings by resolution"
          className="w-full justify-between"
          options={[
            { value: 'all', label: 'All' },
            { value: 'open', label: `Open (${summary.openCount})` },
            { value: 'adopted', label: 'Adopted' },
            { value: 'rejected', label: 'Rej.' },
            { value: 'superseded_by_human_note', label: 'Note' }
          ]}
        />

        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-fg-muted" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter by ID, title, or heading…"
            className="h-9 w-full rounded-xl border border-hairline bg-canvas pl-9 pr-3 text-[13px] text-fg focus:border-accent focus:outline-none"
          />
        </div>
      </div>

      {/* Findings list */}
      {filtered.length === 0 ? (
        <div className="rounded-2xl border border-hairline bg-canvas p-6 text-center text-[13px] text-fg-muted">
          {allItems.length === 0
            ? 'Run cross-reviews or master passes to populate findings.'
            : 'No findings match the current filter.'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {filtered.map((item) => (
            <div
              key={item.id}
              className="rounded-2xl border border-hairline bg-canvas p-3.5 space-y-2 text-[13px]"
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <code className="font-mono text-xs font-semibold text-fg">
                  {item.id}
                </code>
                <span className="rounded-full bg-surface-subtle px-2 py-0.5 text-[11px] text-fg-secondary">
                  {item.sourceId} · {item.severity}
                </span>
                <StatusPill
                  label={
                    item.resolution === 'superseded_by_human_note'
                      ? 'Superseded'
                      : item.resolution
                  }
                  tone={item.resolutionTone}
                />
              </div>

              <div className="font-medium text-fg leading-snug">{item.title}</div>

              {item.summary && (
                <p className="text-xs text-fg-secondary leading-relaxed">
                  {item.summary}
                </p>
              )}

              {item.targetHeading && (
                <div className="pt-0.5">
                  {masterExists ? (
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onJumpToMasterHeading(item.targetHeading!)}
                      className="-ml-2 text-accent-link"
                    >
                      <span className="truncate max-w-[220px]">
                        Jump to {item.targetHeading}
                      </span>
                      <ArrowUpRight className="h-3 w-3 shrink-0" />
                    </Button>
                  ) : (
                    <Tooltip content="Synthesize the Master Plan first to jump to sections">
                      <span>
                        <Button variant="ghost" size="xs" disabled className="-ml-2">
                          <span>Jump to {item.targetHeading}</span>
                        </Button>
                      </span>
                    </Tooltip>
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
