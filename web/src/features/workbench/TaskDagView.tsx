import { ArrowRight, FileCode2, GitBranch, Layers } from 'lucide-react'
import React, { useMemo } from 'react'
import { EmptyState, StatusPill } from '../../ui'

interface TaskGraphNode {
  id: string
  slug: string
  title: string
  wave: number
  isSharedContractWave0?: boolean
  dependsOn: string[]
  ownedPaths: string[]
  verifyCommands?: string[]
}

export function TaskDagView({
  taskGraph,
  splitTaskPaths,
  onOpenTaskSpec
}: {
  taskGraph: {
    tasks: TaskGraphNode[]
    autoSerializedOverlaps?: Array<{
      earlierTaskId: string
      laterTaskId: string
      overlappingPaths: string[]
    }>
  } | null
  splitTaskPaths: string[]
  onOpenTaskSpec: (docKey: string) => void
}) {
  const waves = useMemo(() => {
    const map = new Map<number, TaskGraphNode[]>()
    for (const t of taskGraph?.tasks ?? []) {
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
          title="No Task DAG yet"
          description="Approve the Master Plan and run Split to generate wave-ordered execution tasks with non-overlapping owned paths."
        />
      </div>
    )
  }

  const findSpecKey = (node: TaskGraphNode): string | null => {
    const match =
      splitTaskPaths.find((p) => p.includes(node.slug)) ??
      splitTaskPaths.find((p) => p.toLowerCase().includes(node.id.toLowerCase()))
    return match ? `task:${match}` : null
  }

  return (
    <div className="h-full overflow-y-auto px-6 py-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-fg">Execution Task DAG</h2>
          <p className="text-xs text-fg-secondary">
            {taskGraph.tasks.length} task(s) across {waves.length} wave(s). Click any task to read its full specification.
          </p>
        </div>
        {(taskGraph.autoSerializedOverlaps?.length ?? 0) > 0 && (
          <StatusPill
            label={`${taskGraph.autoSerializedOverlaps!.length} overlap(s) auto-serialized`}
            tone="info"
          />
        )}
      </div>

      <div className="space-y-5">
        {waves.map(([waveNum, nodes]) => (
          <section key={waveNum} className="space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-fg-secondary">
              <Layers className="h-3.5 w-3.5 text-accent" />
              <span>
                Wave {waveNum}
                {waveNum === 0 ? ' · Shared contract' : ''}
              </span>
              <span className="text-fg-muted font-normal">({nodes.length} task{nodes.length === 1 ? '' : 's'})</span>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              {nodes.map((node) => {
                const specKey = findSpecKey(node)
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
                            onClick={() => onOpenTaskSpec(specKey)}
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
