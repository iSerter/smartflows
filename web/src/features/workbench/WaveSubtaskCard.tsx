import { ArrowRight, MoreHorizontal } from 'lucide-react'
import React from 'react'
import type { BoardAction, PassBadge, StatusLabel, WaveBoardCard } from '../../model/implementationModel'
import {
  Button,
  CollapsibleSection,
  MenuContent,
  MenuItem,
  MenuRoot,
  MenuTrigger,
  StatusPill
} from '../../ui'
import { ActivityLine, FlakyWarnings } from './ActivityLine'

export function GateChips({
  audit,
  checks,
  passes
}: {
  audit?: StatusLabel
  checks: StatusLabel
  passes: PassBadge[]
}) {
  return (
    <ul className="flex flex-wrap gap-1.5">
      {audit && (
        <li>
          <StatusPill label={`Scope: ${audit.label}`} tone={audit.tone} />
        </li>
      )}
      <li>
        <StatusPill label={`Checks: ${checks.label}`} tone={checks.tone} />
      </li>
      {passes.map((pass) => (
        <li key={pass.passId}>
          <StatusPill
            label={
              <span className="whitespace-normal break-words">
                {pass.passId}: {pass.label}
                {pass.openFindingCount > 0 && ` (${pass.openFindingCount} open)`}
                {pass.sameFamilyWarning && ' · same model family as the author'}
              </span>
            }
            tone={pass.sameFamilyWarning && pass.tone === 'success' ? 'attention' : pass.tone}
          />
        </li>
      ))}
    </ul>
  )
}

export function WaveSubtaskCard({
  card,
  dependsOn,
  ownedPaths,
  onOpenSpec,
  busy,
  onAction
}: {
  card: WaveBoardCard
  dependsOn: string[]
  ownedPaths: string[]
  onOpenSpec?: () => void
  busy: boolean
  onAction: (action: BoardAction) => void
}) {
  const facts = [
    card.builderAgentId && `Built by ${card.builderAgentId}`,
    card.landedCommitSha && `Landed as ${card.landedCommitSha.slice(0, 10)}`
  ].filter(Boolean)

  return (
    <article
      aria-label={`${card.subtaskId} ${card.title}`}
      className="flex flex-col justify-between gap-3 rounded-2xl border border-hairline bg-surface p-4 shadow-sf-sm"
    >
      <div className="space-y-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <code className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-[11px] font-semibold text-fg">
              {card.subtaskId}
            </code>
            <h3 className="truncate text-sm font-semibold text-fg" title={card.title}>
              {card.title}
            </h3>
          </div>
          <StatusPill
            label={card.status.label}
            tone={card.status.tone}
            pulse={card.primaryAction?.id === 'watch-live'}
            className="shrink-0"
          />
        </div>

        {card.detail && (
          <p className="line-clamp-4 break-words text-xs text-fg-secondary" title={card.detail}>
            {card.detail}
          </p>
        )}

        {card.activity && <ActivityLine activity={card.activity} />}
        <FlakyWarnings flaky={card.flakyChecks} />
        <GateChips audit={card.audit} checks={card.checks} passes={card.passes} />
        {card.unsandboxed && <StatusPill label="Built on this machine" tone="neutral" />}
        {facts.length > 0 && <p className="text-[11px] text-fg-muted">{facts.join(' · ')}</p>}

        <CollapsibleSection triggerLabel="Scope and dependencies">
          <dl className="space-y-1.5 text-[11px]">
            <div>
              <dt className="text-fg-muted">Depends on</dt>
              <dd className="font-mono text-fg-secondary">{dependsOn.join(', ') || 'nothing'}</dd>
            </div>
            <div>
              <dt className="text-fg-muted">Owned paths</dt>
              <dd className="space-y-0.5 break-all font-mono text-fg-secondary">
                {ownedPaths.map((p) => (
                  <div key={p}>{p}</div>
                ))}
              </dd>
            </div>
          </dl>
        </CollapsibleSection>
      </div>

      <div className="flex items-center justify-between gap-2">
        {onOpenSpec ? (
          <button
            type="button"
            onClick={onOpenSpec}
            className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs font-medium text-accent-link hover:bg-surface-subtle cursor-pointer"
          >
            <span>Spec</span>
            <ArrowRight className="h-3 w-3" />
          </button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-1.5">
          {card.menuActions.length > 0 && (
            <MenuRoot>
              <MenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="xs"
                  className="px-2"
                  aria-label={`More actions for ${card.subtaskId}`}
                >
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </MenuTrigger>
              <MenuContent>
                {card.menuActions.map((action) => (
                  <MenuItem
                    key={action.id}
                    disabled={busy}
                    destructive={action.id === 'rebuild-fresh'}
                    onSelect={() => onAction(action)}
                  >
                    {action.label}
                    {action.needsConfirmation && '…'}
                  </MenuItem>
                ))}
              </MenuContent>
            </MenuRoot>
          )}
          {card.primaryAction && (
            <Button
              variant={card.status.id === 'landed' ? 'secondary' : 'primary'}
              size="xs"
              disabled={busy}
              onClick={() => onAction(card.primaryAction!)}
            >
              {card.primaryAction.label}
            </Button>
          )}
        </div>
      </div>
    </article>
  )
}
