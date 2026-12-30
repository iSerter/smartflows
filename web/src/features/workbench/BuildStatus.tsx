import React, { useEffect, useState } from 'react'
import type {
  CleanupStateWire,
  ImplementationStateWire,
  ManualWorkWire,
  MinorFindingWire
} from '../../../../src/schemas/wireTypes'
import { useNow } from '../../lib/useNow'
import {
  BACKEND_NAMES,
  activeScopes,
  activityLabel,
  canCleanUp,
  flakyChecks,
  isSilent,
  lastVerifiedCommit,
  silenceKey,
  wavePaths,
  type ActiveScope
} from '../../model/buildActivity'
import { PAUSE_REASON_PRESENTATION } from '../../model/taskPresentation'
import { liveSync } from '../../state/sync'
import { Button } from '../../ui'
import { FlakyWarnings } from './ActivityLine'

const BOX = 'space-y-2 rounded-2xl border border-hairline bg-surface p-4 text-xs text-fg-secondary'
const WARNING_BOX =
  'space-y-2 rounded-2xl border border-attention-border/40 bg-attention-bg/45 p-4 text-xs text-fg-secondary'

/** Silent scopes that are still silent after the task was loaded once more. */
function useSilentScopes(pid: string, slug: string, scopes: ActiveScope[], now: number): Set<string> {
  const silent = scopes.filter((s) => isSilent(s.activity, now))
  const keys = JSON.stringify(silent.map(silenceKey))
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    let current = true
    for (const key of JSON.parse(keys) as string[]) {
      void liveSync.checkSilence(pid, slug, key).then(() => {
        if (current) setChecked((before) => new Set(before).add(key))
      })
    }
    return () => {
      current = false
    }
  }, [pid, slug, keys])
  return new Set(silent.filter((s) => checked.has(silenceKey(s))).map((s) => s.scopeId))
}

function Progress({
  projectId,
  slug,
  state,
  stale
}: {
  projectId: string
  slug: string
  state: ImplementationStateWire
  stale: boolean
}) {
  const scopes = activeScopes(state)
  const now = useNow(scopes.length > 0)
  const silent = useSilentScopes(projectId, slug, scopes, now)
  const backend = state.backend ? (BACKEND_NAMES[state.backend] ?? state.backend) : null

  return (
    <section aria-label="Build progress" className={BOX}>
      <p className="break-words">
        Work happens in separate copies of the repository
        {state.workDir && (
          <>
            {' under '}
            <code className="break-all">{state.workDir}</code>
          </>
        )}
        {backend && ` (${backend})`}
        {state.branch && (
          <>
            {' and lands on branch '}
            <code className="break-all">{state.branch}</code>
          </>
        )}
        . Your checkout does not change.
      </p>
      {state.activeBuilder && (
        <p>
          Active builder: <span className="font-medium text-fg">{state.activeBuilder}</span>
        </p>
      )}
      {scopes.length > 0 && (
        <ul aria-label="Active work" className="space-y-1">
          {scopes.map(({ scopeId, activity }) => (
            <li key={scopeId} className="tabular-nums">
              <code className="font-semibold text-fg">{scopeId}</code>{' '}
              {activityLabel(activity, now)}
            </li>
          ))}
        </ul>
      )}
      {/* Data that could not be loaded again proves no silence. */}
      {!stale && silent.size > 0 && (
        <p role="status" className="text-attention-fg">
          No output from {[...silent].join(', ')} for 5 minutes. The agent may be thinking, or the
          machine may have slept.
        </p>
      )}
    </section>
  )
}

function CleanupWarning({
  cleanup,
  paths,
  busy,
  onReviewPaths
}: {
  cleanup: CleanupStateWire
  paths: string[]
  busy: boolean
  onReviewPaths: (scopeId: string) => void
}) {
  return (
    <section aria-label="Stopped clean-up" className={WARNING_BOX}>
      <h3 className="text-sm font-semibold text-fg">
        The clean-up stopped: {PAUSE_REASON_PRESENTATION[cleanup.reason].title}
      </h3>
      <p>The branch is still ready to merge without it.</p>
      <p className="max-h-32 overflow-y-auto whitespace-pre-wrap break-words">{cleanup.message}</p>
      {cleanup.evidencePaths.length > 0 && (
        <ul aria-label="Evidence" className="space-y-0.5 font-mono text-[11px]">
          {cleanup.evidencePaths.map((p) => (
            <li key={p} className="break-all">
              data/04-implementation/{p}
            </li>
          ))}
        </ul>
      )}
      {paths.length > 0 && (
        <Button
          variant="attention"
          size="xs"
          disabled={busy}
          onClick={() => onReviewPaths(`W${cleanup.wave}`)}
        >
          Review protected files…
        </Button>
      )}
    </section>
  )
}

function Findings({ findings }: { findings: MinorFindingWire[] }) {
  return (
    <ul aria-label="Open findings" className="max-h-56 space-y-2 overflow-y-auto">
      {findings.map((f) => (
        <li key={`${f.scopeId} ${f.sourceId} ${f.id}`} className="space-y-0.5 break-words">
          <p className="font-medium text-fg">
            {f.severity} · {f.scopeId} · {f.title}
            {f.maybeFixed && <span className="font-normal text-fg-muted"> (may already be fixed)</span>}
          </p>
          <p className="break-all font-mono text-[11px]">
            {f.file}
            {f.startLine !== undefined && `:${f.startLine}`}
          </p>
          <p className="whitespace-pre-wrap">{f.evidence}</p>
          <p className="whitespace-pre-wrap">Suggested fix: {f.suggestedFix}</p>
        </li>
      ))}
    </ul>
  )
}

function ManualWork({ items }: { items: ManualWorkWire[] }) {
  return (
    <section aria-label="Manual work" className={BOX}>
      <h3 className="text-sm font-semibold text-fg">Manual work for you</h3>
      <p>Builders cannot change these files.</p>
      <ul className="max-h-40 space-y-1.5 overflow-y-auto">
        {items.map((m) => (
          <li key={m.path} className="break-words">
            <code className="break-all font-semibold text-fg">{m.path}</code>
            <p className="whitespace-pre-wrap">{m.instructions}</p>
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * What is going on with the build, and what is left for the human. Findings, messages and
 * instructions come from agents, so they are rendered as text only.
 */
export function BuildStatus({
  projectId,
  slug,
  state,
  manualWork,
  canImplement,
  stale,
  busy,
  onCleanUp,
  onReviewPaths
}: {
  projectId: string
  slug: string
  state: ImplementationStateWire | undefined
  manualWork: ManualWorkWire[]
  canImplement: boolean
  /** The latest reload of the task failed. */
  stale: boolean
  busy: boolean
  onCleanUp: () => void
  onReviewPaths: (scopeId: string) => void
}) {
  const active = state && (state.started || state.running)
  const findings = state?.readyToMerge ? (state.minorFindings ?? []) : []
  const verified = state ? lastVerifiedCommit(state) : null
  const flaky = state ? flakyChecks(state) : []
  if (!active && findings.length === 0 && manualWork.length === 0) return null

  return (
    <div className="max-h-[35vh] shrink-0 space-y-3 overflow-y-auto">
      {active && <Progress projectId={projectId} slug={slug} state={state} stale={stale} />}
      <FlakyWarnings flaky={flaky} />
      {state?.cleanup && (
        <CleanupWarning
          cleanup={state.cleanup}
          paths={state.running ? [] : wavePaths(state, state.cleanup.wave)}
          busy={busy}
          onReviewPaths={onReviewPaths}
        />
      )}
      {verified && (
        <p className={BOX}>
          Last verified commit, which can still be merged: <code className="break-all">{verified}</code>
        </p>
      )}
      {findings.length > 0 && (
        <section aria-label="Smaller findings" className={BOX}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-fg">{findings.length} open finding(s)</h3>
            {canCleanUp(state, { canImplement }) && (
              <Button variant="secondary" size="xs" disabled={busy} onClick={onCleanUp}>
                Clean up findings…
              </Button>
            )}
          </div>
          <Findings findings={findings} />
        </section>
      )}
      {manualWork.length > 0 && <ManualWork items={manualWork} />}
    </div>
  )
}
