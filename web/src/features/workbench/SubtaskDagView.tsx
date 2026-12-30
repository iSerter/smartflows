import { ArrowRight, FileCode2, GitBranch, Layers } from 'lucide-react'
import React, { useMemo } from 'react'
import type { EvaluatedTaskStateDto } from '../../api'
import {
  buildWaveBoard,
  deriveMergeInstructions,
  type BoardAction,
  type WaveBoard
} from '../../model/implementationModel'
import { findSubtaskSpecKey } from '../../model/docCatalog'
import { PAUSE_REASON_PRESENTATION } from '../../model/taskPresentation'
import { Button, CopyButton, EmptyState, StatusPill } from '../../ui'
import { ActivityLine, FlakyWarnings } from './ActivityLine'
import { SubtaskSizingNotice } from './SubtaskSizingNotice'
import { GateChips, WaveSubtaskCard } from './WaveSubtaskCard'

export interface BoardHandlers {
  busy: boolean
  onAction: (action: BoardAction, subtaskId?: string) => void
  onStart: () => void
  onStop: () => void
}

interface SubtaskGraphNode {
  id: string
  slug: string
  title: string
  wave: number
  isSharedContractWave0?: boolean
  dependsOn: string[]
  ownedPaths: string[]
  verifyCommands?: string[]
}

type ImplementationState = NonNullable<EvaluatedTaskStateDto['implementation']>

function BoardHeader({
  board,
  state,
  handlers
}: {
  board: WaveBoard
  state: ImplementationState
  handlers: BoardHandlers
}) {
  const merge = deriveMergeInstructions(state)
  // The escalation banner above the board already says why the build stopped.
  const pause = state.openEscalations.length > 0 ? null : state.pause
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">Wave Board</h2>
          <p className="text-xs text-fg-secondary" aria-live="polite">
            {board.landedCount} of {board.totalCount} subtasks landed
            {state.branch && (
              <>
                {' on '}
                <code className="break-all">{state.branch}</code>
              </>
            )}
          </p>
        </div>
        {board.control === 'stop' && (
          <Button variant="attention" disabled={handlers.busy} onClick={handlers.onStop}>
            Stop build
          </Button>
        )}
        {(board.control === 'start' || board.control === 'resume') && (
          <Button variant="primary" disabled={handlers.busy} onClick={handlers.onStart}>
            {board.control === 'start' ? 'Start build…' : 'Resume build…'}
          </Button>
        )}
      </div>

      {pause && (
        <section
          aria-label="Why the build is paused"
          className="space-y-1.5 rounded-2xl border border-attention-border/40 bg-attention-bg/45 p-4 text-xs text-fg-secondary"
        >
          <h3 className="text-sm font-semibold text-fg">
            {PAUSE_REASON_PRESENTATION[pause.reason].title}
          </h3>
          <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words">{pause.message}</p>
          <p>{PAUSE_REASON_PRESENTATION[pause.reason].guidance}</p>
          {pause.evidencePaths.length > 0 && (
            <ul aria-label="Evidence" className="space-y-0.5 font-mono text-[11px]">
              {pause.evidencePaths.map((p) => (
                <li key={p} className="break-all">
                  data/04-implementation/{p}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {merge && (
        <section
          aria-label="Merge the branch"
          className="space-y-2.5 rounded-2xl border border-success-border/40 bg-success-bg/40 p-4 text-xs text-fg-secondary"
        >
          <h3 className="text-sm font-semibold text-fg">Ready for you to merge</h3>
          <p className="break-all">
            <code>{merge.branch}</code>
            {merge.tipSha && (
              <>
                {' at '}
                <code>{merge.tipSha}</code>
              </>
            )}
          </p>
          <div className="flex items-start justify-between gap-3 rounded-xl border border-hairline bg-code-bg p-3 text-code-fg">
            <pre className="min-w-0 flex-1 overflow-x-auto font-mono">{merge.commands.join('\n')}</pre>
            <CopyButton value={merge.commands.join('\n')} label="Copy commands" />
          </div>
        </section>
      )}

      {state.warnings.length > 0 && (
        <ul
          aria-label="Warnings"
          className="list-disc space-y-1 rounded-xl border border-hairline bg-surface py-3 pl-7 pr-3 text-xs text-fg-secondary"
        >
          {state.warnings.map((w) => (
            <li key={w} className="break-words">
              {w}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function SubtaskDagView({
  taskGraph,
  subtaskPaths,
  onOpenSubtaskSpec,
  state,
  handlers
}: {
  taskGraph: {
    subtasks: SubtaskGraphNode[]
    autoSerializedOverlaps?: Array<{
      earlierSubtaskId: string
      laterSubtaskId: string
      overlappingPaths: string[]
    }>
    sizing?: { targetSubtasks: { min: number; max: number }; justification?: string }
  } | null
  subtaskPaths: string[]
  onOpenSubtaskSpec: (docKey: string) => void
  state: EvaluatedTaskStateDto
  handlers: BoardHandlers
}) {
  const board = useMemo(
    () => buildWaveBoard(state.implementation, { canImplement: Boolean(state.canImplement) }),
    [state.implementation, state.canImplement]
  )
  const waves = useMemo(() => {
    const map = new Map<number, SubtaskGraphNode[]>()
    for (const t of taskGraph?.subtasks ?? []) {
      const list = map.get(t.wave) ?? []
      list.push(t)
      map.set(t.wave, list)
    }
    return [...map.entries()].sort((a, b) => a[0] - b[0])
  }, [taskGraph])

  if (!taskGraph || waves.length === 0) {
    return (
      <div className="p-6">
        <EmptyState
          icon={<GitBranch className="h-5 w-5" />}
          title="No Subtask DAG yet"
          description="Approve the Master Plan and run Split to generate wave-ordered execution subtasks with non-overlapping owned paths."
        />
      </div>
    )
  }

  if (board && board.totalCount > 0) {
    const nodes = new Map(taskGraph.subtasks.map((t) => [t.id, t]))
    return (
      <div className="h-full overflow-y-auto px-6 py-6 space-y-6">
        <BoardHeader board={board} state={state.implementation!} handlers={handlers} />
        <SubtaskSizingNotice graph={taskGraph} />
        {board.waves.map((wave) => (
          <section key={wave.wave} aria-label={`Wave ${wave.wave}`} className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-fg-secondary">
                <Layers className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                <h3>Wave {wave.wave}</h3>
                <StatusPill label={wave.status.label} tone={wave.status.tone} />
                <span className="font-normal text-fg-muted tabular-nums">
                  {wave.landedCount} of {wave.totalCount} landed
                </span>
              </div>
              {wave.runAction && (
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={handlers.busy}
                  onClick={() => handlers.onAction(wave.runAction!)}
                >
                  {wave.runAction.label}
                </Button>
              )}
            </div>
            {wave.activity && <ActivityLine activity={wave.activity} />}
            <FlakyWarnings flaky={wave.flakyChecks} />
            {(wave.status.id === 'gate-pending' || wave.status.id === 'passed') && (
              <GateChips checks={wave.checks} passes={wave.passes} />
            )}
            <div className="grid gap-3 md:grid-cols-2">
              {wave.cards.map((card) => {
                const node = nodes.get(card.subtaskId)
                const specKey = node ? findSubtaskSpecKey(subtaskPaths, node.id) : null
                return (
                  <WaveSubtaskCard
                    key={card.subtaskId}
                    card={card}
                    dependsOn={node?.dependsOn ?? []}
                    ownedPaths={node?.ownedPaths ?? []}
                    onOpenSpec={specKey ? () => onOpenSubtaskSpec(specKey) : undefined}
                    busy={handlers.busy}
                    onAction={(action) => handlers.onAction(action, card.subtaskId)}
                  />
                )
              })}
            </div>
          </section>
        ))}
      </div>
    )
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-fg">Execution Subtask DAG</h2>
          <p className="text-xs text-fg-secondary">
            {taskGraph.subtasks.length} subtask(s) across {waves.length} wave(s). Click any subtask to read its full specification.
          </p>
        </div>
        {(taskGraph.autoSerializedOverlaps?.length ?? 0) > 0 && (
          <StatusPill
            label={`${taskGraph.autoSerializedOverlaps!.length} overlap(s) auto-serialized`}
            tone="info"
          />
        )}
      </div>

      <SubtaskSizingNotice graph={taskGraph} />

      <div className="space-y-5">
        {waves.map(([waveNum, nodes]) => (
          <section key={waveNum} className="space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-fg-secondary">
              <Layers className="h-3.5 w-3.5 text-accent" />
              <span>
                Wave {waveNum}
                {waveNum === 0 && nodes.some((n) => n.isSharedContractWave0) ? ' · Shared contract' : ''}
              </span>
              <span className="text-fg-muted font-normal">({nodes.length} subtask{nodes.length === 1 ? '' : 's'})</span>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {nodes.map((node) => {
                const specKey = findSubtaskSpecKey(subtaskPaths, node.id)
                return (
                  <div
                    key={node.id}
                    className="flex flex-col justify-between gap-3 rounded-2xl border border-hairline bg-surface p-4 shadow-sf-sm hover:border-strong/60 transition-colors"
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <code className="rounded-md bg-surface-subtle px-1.5 py-0.5 text-[11px] font-semibold text-fg">
                            {node.id}
                          </code>
                          <h3 className="text-sm font-semibold text-fg truncate">
                            {node.title}
                          </h3>
                        </div>
                        {specKey && (
                          <button
                            type="button"
                            onClick={() => onOpenSubtaskSpec(specKey)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-accent-link hover:bg-surface-subtle cursor-pointer"
                          >
                            <span>Spec</span>
                            <ArrowRight className="h-3 w-3" />
                          </button>
                        )}
                      </div>

                      {node.dependsOn.length > 0 && (
                        <div className="flex flex-wrap items-center gap-1 text-[11px]">
                          <span className="text-fg-muted">Depends on:</span>
                          {node.dependsOn.map((dep) => (
                            <span
                              key={dep}
                              className="rounded border border-hairline bg-surface-subtle px-1.5 py-0.5 font-mono text-[10px] text-fg-secondary"
                            >
                              {dep}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="space-y-1">
                        <div className="flex items-center gap-1 text-[11px] text-fg-muted">
                          <FileCode2 className="h-3 w-3" />
                          <span>Owned paths</span>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {node.ownedPaths.map((p) => (
                            <code
                              key={p}
                              className="rounded bg-code-bg px-1.5 py-0.5 text-[10px] text-code-fg border border-hairline"
                            >
                              {p}
                            </code>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
