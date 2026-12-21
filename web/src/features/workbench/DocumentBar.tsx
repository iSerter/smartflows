import {
  AlertTriangle,
  Archive,
  ArchiveRestore,
  ArrowLeftRight,
  BookOpen,
  ChevronDown,
  Columns2,
  Edit3,
  FileDiff,
  History,
  Search
} from 'lucide-react'
import React, { useMemo, useState } from 'react'
import { cn } from '../../lib/cn'
import { familyColorClass } from '../../lib/format'
import type { TaskViewMode } from '../../lib/router'
import type {
  DocCatalog,
  DocCatalogItem,
  QuickComparePreset
} from '../../model/docCatalog'
import { Button, Popover, SegmentedControl } from '../../ui'

function PickerList({
  items,
  selectedKey,
  onSelect,
  showSearch = true,
  archivedItems = [],
  onToggleArchive
}: {
  items: DocCatalogItem[]
  selectedKey: string
  onSelect: (key: string) => void
  showSearch?: boolean
  archivedItems?: DocCatalogItem[]
  onToggleArchive?: (item: DocCatalogItem) => void
}) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()

  const filtered = useMemo(
    () =>
      items.filter(
        (i) =>
          !needle ||
          `${i.label} ${i.subtitle ?? ''} ${i.agentId ?? ''}`.toLowerCase().includes(needle)
      ),
    [items, needle]
  )

  const filteredArchived = useMemo(
    () =>
      archivedItems.filter(
        (i) =>
          !needle ||
          `${i.label} ${i.subtitle ?? ''} ${i.agentId ?? ''}`.toLowerCase().includes(needle)
      ),
    [archivedItems, needle]
  )

  const renderItem = (item: DocCatalogItem) => {
    const active = item.key === selectedKey
    return (
      <div
        key={item.key}
        className={cn(
          'flex items-center justify-between gap-2 rounded-lg px-2 py-1.5 transition-colors',
          active ? 'bg-accent/12 text-fg' : 'hover:bg-surface-subtle text-fg'
        )}
      >
        <button
          type="button"
          onClick={() => onSelect(item.key)}
          className="flex min-w-0 flex-1 items-center gap-2 text-left cursor-pointer"
        >
          {item.family && (
            <span
              className={cn('h-2 w-2 shrink-0 rounded-full', familyColorClass(item.family))}
              aria-hidden="true"
            />
          )}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium truncate">
              <span className="truncate">{item.label}</span>
              {item.blindnessViolated && (
                <AlertTriangle
                  className="h-3.5 w-3.5 shrink-0 text-attention-fg"
                  aria-label="Blindness audit warning"
                />
              )}
            </div>
            {item.subtitle && (
              <div className="truncate text-[10px] text-fg-muted">{item.subtitle}</div>
            )}
          </div>
        </button>

        {item.suggestionId && onToggleArchive && (
          <button
            type="button"
            title={
              item.suggestionStatus === 'inactive'
                ? 'Restore suggestion to active'
                : 'Archive suggestion'
            }
            aria-label={
              item.suggestionStatus === 'inactive'
                ? `Restore ${item.suggestionId}`
                : `Archive ${item.suggestionId}`
            }
            onClick={(e) => {
              e.stopPropagation()
              onToggleArchive(item)
            }}
            className="rounded-md p-1 text-fg-muted hover:bg-surface hover:text-fg cursor-pointer"
          >
            {item.suggestionStatus === 'inactive' ? (
              <ArchiveRestore className="h-3.5 w-3.5" />
            ) : (
              <Archive className="h-3.5 w-3.5" />
            )}
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-2">
      {showSearch && items.length + archivedItems.length > 4 && (
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-fg-muted" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter documents…"
            className="w-full rounded-lg border border-hairline bg-canvas pl-8 pr-2.5 py-1.5 text-xs text-fg focus:border-accent focus:outline-none"
          />
        </div>
      )}

      <div className="max-h-72 overflow-y-auto space-y-0.5">
        {filtered.length === 0 && filteredArchived.length === 0 ? (
          <div className="py-4 text-center text-xs text-fg-muted">No matching documents</div>
        ) : (
          <>
            {filtered.map(renderItem)}
            {filteredArchived.length > 0 && (
              <div className="pt-2 mt-2 border-t border-hairline space-y-0.5">
                <div className="px-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-fg-muted">
                  Archived ({filteredArchived.length})
                </div>
                {filteredArchived.map(renderItem)}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}

export function DocumentBar({
  catalog,
  primaryKey,
  secondaryKey,
  mode,
  compactViewport,
  onSelectPrimary,
  onSelectSecondary,
  onSwapPanes,
  onSelectMode,
  onQuickCompare,
  onToggleArchive
}: {
  catalog: DocCatalog
  primaryKey: string
  secondaryKey: string
  mode: TaskViewMode
  compactViewport: boolean
  onSelectPrimary: (key: string) => void
  onSelectSecondary: (key: string) => void
  onSwapPanes: () => void
  onSelectMode: (mode: TaskViewMode) => void
  onQuickCompare: (preset: QuickComparePreset) => void
  onToggleArchive: (item: DocCatalogItem) => void
}) {
  const [plansOpen, setPlansOpen] = useState(false)
  const [reviewsOpen, setReviewsOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [cmpPickerOpen, setCmpPickerOpen] = useState(false)

  const primaryDoc = catalog.byKey.get(primaryKey)
  const secondaryDoc = catalog.byKey.get(secondaryKey)
  const canEditPrimary = Boolean(primaryDoc?.editableKind)

  const isPlanSelected =
    primaryDoc?.group === 'plans' || primaryDoc?.group === 'archived'
  const isReviewSelected = primaryDoc?.group === 'reviews'
  const isHistorySelected = primaryDoc?.group === 'history'

  return (
    <div className="space-y-2.5 border-b border-hairline bg-surface px-5 py-3">
      {/* Row 1: Core Tabs + Grouped Pickers + Mode Control */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {catalog.coreTabs.map((tab) => {
            const active = tab.key === primaryKey
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onSelectPrimary(tab.key)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                  active
                    ? 'bg-accent-tint text-accent-link font-semibold'
                    : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                )}
              >
                <span>{tab.shortLabel}</span>
              </button>
            )
          })}

          {/* Plans Picker */}
          {(catalog.activePlans.length > 0 || catalog.archivedPlans.length > 0) && (
            <Popover
              open={plansOpen}
              onOpenChange={setPlansOpen}
              className="w-80"
              trigger={
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                    isPlanSelected
                      ? 'bg-accent-tint text-accent-link font-semibold'
                      : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                  )}
                >
                  <span>
                    Plans ({catalog.activePlans.length})
                    {isPlanSelected && primaryDoc ? `: ${primaryDoc.shortLabel}` : ''}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-fg-muted" />
                </button>
              }
            >
              <PickerList
                items={catalog.activePlans}
                archivedItems={catalog.archivedPlans}
                selectedKey={primaryKey}
                onSelect={(k) => {
                  onSelectPrimary(k)
                  setPlansOpen(false)
                }}
                onToggleArchive={onToggleArchive}
              />
            </Popover>
          )}

          {/* Reviews Picker (grouped by target) */}
          {catalog.reviewsByTarget.length > 0 && (
            <Popover
              open={reviewsOpen}
              onOpenChange={setReviewsOpen}
              className="w-80"
              trigger={
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                    isReviewSelected
                      ? 'bg-accent-tint text-accent-link font-semibold'
                      : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                  )}
                >
                  <span>
                    Reviews
                    {isReviewSelected && primaryDoc ? `: ${primaryDoc.shortLabel}` : ''}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-fg-muted" />
                </button>
              }
            >
              <div className="max-h-80 overflow-y-auto space-y-3">
                {catalog.reviewsByTarget.map((group) => (
                  <div key={group.target} className="space-y-1">
                    <div className="px-2 text-[10px] font-semibold uppercase tracking-wider text-fg-muted">
                      {group.target}
                    </div>
                    <PickerList
                      items={group.items}
                      selectedKey={primaryKey}
                      showSearch={false}
                      onSelect={(k) => {
                        onSelectPrimary(k)
                        setReviewsOpen(false)
                      }}
                    />
                  </div>
                ))}
              </div>
            </Popover>
          )}

          {/* Master History Picker */}
          {catalog.historyItems.length > 0 && (
            <Popover
              open={historyOpen}
              onOpenChange={setHistoryOpen}
              className="w-64"
              trigger={
                <button
                  type="button"
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors cursor-pointer',
                    isHistorySelected
                      ? 'bg-accent-tint text-accent-link font-semibold'
                      : 'text-fg-secondary hover:bg-surface-subtle hover:text-fg'
                  )}
                >
                  <History className="h-3.5 w-3.5" />
                  <span>
                    History
                    {isHistorySelected && primaryDoc ? ` (${primaryDoc.shortLabel})` : ''}
                  </span>
                  <ChevronDown className="h-3.5 w-3.5 text-fg-muted" />
                </button>
              }
            >
              <PickerList
                items={[...catalog.historyItems].reverse()}
                selectedKey={primaryKey}
                showSearch={false}
                onSelect={(k) => {
                  onSelectPrimary(k)
                  setHistoryOpen(false)
                }}
              />
            </Popover>
          )}

          {/* Conflict Candidate pill */}
          {catalog.conflictItem && (
            <button
              type="button"
              onClick={() => onSelectPrimary('candidate')}
              className={cn(
                'inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                primaryKey === 'candidate'
                  ? 'bg-danger-bg text-danger-fg font-semibold border border-danger-border/40'
                  : 'text-danger-fg hover:bg-danger-bg/60 border border-transparent'
              )}
            >
              <span>Candidate</span>
            </button>
          )}
        </div>

        {/* Mode Segmented Control */}
        <SegmentedControl<TaskViewMode>
          value={mode}
          onValueChange={onSelectMode}
          layoutId="sf-doc-mode"
          size="xs"
          ariaLabel="Document view mode"
          options={[
            {
              value: 'read',
              label: (
                <>
                  <BookOpen className="h-3 w-3" />
                  <span>Read</span>
                </>
              )
            },
            {
              value: 'compare',
              disabled: compactViewport || primaryDoc?.isDag,
              title: compactViewport ? 'Compare requires a ≥1024px viewport' : undefined,
              label: (
                <>
                  <Columns2 className="h-3 w-3" />
                  <span>Compare</span>
                </>
              )
            },
            {
              value: 'diff',
              disabled: primaryDoc?.isDag,
              label: (
                <>
                  <FileDiff className="h-3 w-3" />
                  <span>Diff</span>
                </>
              )
            },
            {
              value: 'edit',
              disabled: !canEditPrimary,
              title: canEditPrimary
                ? 'Edit with CAS protection'
                : 'Only Task Brief and Master Plan can be edited directly',
              label: (
                <>
                  <Edit3 className="h-3 w-3" />
                  <span>Edit</span>
                </>
              )
            }
          ]}
        />
      </div>

      {/* Row 2: Secondary doc picker (in Compare/Diff) + Quick-Compare Presets */}
      {(mode === 'compare' || mode === 'diff' || catalog.quickCompares.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          {(mode === 'compare' || mode === 'diff') ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-fg-muted">
                {mode === 'diff' ? 'Base:' : 'Left:'}
              </span>
              <span className="font-medium text-fg">{primaryDoc?.label ?? primaryKey}</span>
              <Button
                variant="ghost"
                size="xs"
                onClick={onSwapPanes}
                aria-label="Swap left and right documents"
              >
                <ArrowLeftRight className="h-3 w-3" />
              </Button>
              <span className="text-fg-muted">
                {mode === 'diff' ? 'Compare with:' : 'Right:'}
              </span>
              <Popover
                open={cmpPickerOpen}
                onOpenChange={setCmpPickerOpen}
                className="w-72"
                trigger={
                  <Button variant="secondary" size="xs">
                    <span className="max-w-[180px] truncate">
                      {secondaryDoc?.label ?? secondaryKey}
                    </span>
                    <ChevronDown className="h-3 w-3 text-fg-muted" />
                  </Button>
                }
              >
                <PickerList
                  items={catalog.items.filter((i) => !i.isDag)}
                  selectedKey={secondaryKey}
                  onSelect={(k) => {
                    onSelectSecondary(k)
                    setCmpPickerOpen(false)
                  }}
                />
              </Popover>
            </div>
          ) : (
            <div />
          )}

          {catalog.quickCompares.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-fg-muted">Quick compare:</span>
              {catalog.quickCompares.map((preset) => (
                <button
                  key={preset.id}
                  type="button"
                  onClick={() => onQuickCompare(preset)}
                  className="rounded-full border border-hairline bg-surface-subtle/80 px-3 py-1 text-xs font-medium text-fg-secondary hover:bg-accent-tint hover:text-accent-link transition-colors cursor-pointer"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
