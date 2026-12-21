import { RotateCcw } from 'lucide-react'
import React from 'react'
import { resetRawSlot, type RawConfigObject } from '../../model/settingsModel'
import { Button, StatusPill, Switch } from '../../ui'

const PROVIDERS = ['claude-code', 'antigravity', 'codex', 'opencode'] as const

export function SafetyTab({
  raw,
  effective,
  onChangeRaw
}: {
  raw: RawConfigObject
  effective: any
  onChangeRaw: (next: RawConfigObject) => void
}) {
  const updatePartial = (
    section: 'concurrency' | 'git' | 'safety',
    key: string,
    value: unknown
  ) => {
    const next = structuredClone(raw)
    ;(next as any)[section] = { ...((next as any)[section] ?? {}), [key]: value }
    onChangeRaw(next)
  }

  return (
    <div className="space-y-5 text-xs">
      {/* Concurrency */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Per-Provider Concurrency</h3>
            <StatusPill
              label={raw.concurrency ? 'Override' : 'Inherited'}
              tone={raw.concurrency ? 'human' : 'neutral'}
            />
          </div>
          {raw.concurrency && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'concurrency'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="grid gap-3 sm:grid-cols-4">
          {PROVIDERS.map((prov) => (
            <div key={prov} className="space-y-1">
              <label className="block font-mono text-[11px] text-fg-secondary">{prov}</label>
              <input
                type="number"
                min={1}
                max={16}
                value={effective?.concurrency?.[prov] ?? 1}
                onChange={(e) =>
                  updatePartial(
                    'concurrency',
                    prov,
                    Math.max(1, parseInt(e.target.value, 10) || 1)
                  )
                }
                className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
              />
            </div>
          ))}
        </div>
      </section>

      {/* Git Policy */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Git Policy</h3>
            <StatusPill
              label={raw.git ? 'Override' : 'Inherited'}
              tone={raw.git ? 'human' : 'neutral'}
            />
          </div>
          {raw.git && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'git'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <div className="space-y-2.5">
          <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
            <div>
              <div className="font-medium text-fg">Auto-commit task artifacts</div>
              <div className="text-[11px] text-fg-muted">
                Keep disabled locally if you prefer manual commits.
              </div>
            </div>
            <Switch
              checked={Boolean(effective?.git?.autoCommit)}
              onCheckedChange={(v) => updatePartial('git', 'autoCommit', v)}
              ariaLabel="Auto-commit task artifacts"
            />
          </label>

          <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
            <div>
              <div className="font-medium text-fg">Ignore intermediate drafts (lean PRs)</div>
              <div className="text-[11px] text-fg-muted">
                Gitignore intermediate suggestion/review drafts inside <code>tasks/&lt;slug&gt;</code>.
              </div>
            </div>
            <Switch
              checked={Boolean(effective?.git?.ignoreIntermediateArtifacts)}
              onCheckedChange={(v) =>
                updatePartial('git', 'ignoreIntermediateArtifacts', v)
              }
              ariaLabel="Ignore intermediate drafts"
            />
          </label>
        </div>
      </section>

      {/* Safety Thresholds */}
      <section className="rounded-2xl border border-hairline bg-surface p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-semibold text-fg">Safety &amp; Snapshots</h3>
            <StatusPill
              label={raw.safety ? 'Override' : 'Inherited'}
              tone={raw.safety ? 'human' : 'neutral'}
            />
          </div>
          {raw.safety && (
            <Button
              variant="ghost"
              size="xs"
              onClick={() => onChangeRaw(resetRawSlot(raw, 'safety'))}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset</span>
            </Button>
          )}
        </div>

        <label className="flex items-center justify-between rounded-xl border border-hairline bg-canvas px-3 py-2 cursor-pointer">
          <div>
            <div className="font-medium text-fg">Include dirty working-tree files in snapshots</div>
            <div className="text-[11px] text-fg-muted">
              Overlay uncommitted code changes into isolated agent snapshots.
            </div>
          </div>
          <Switch
            checked={Boolean(effective?.safety?.includeWorkingTreeInSnapshots)}
            onCheckedChange={(v) =>
              updatePartial('safety', 'includeWorkingTreeInSnapshots', v)
            }
            ariaLabel="Include working tree in snapshots"
          />
        </label>

        <div className="grid gap-3 sm:grid-cols-3">
          <div className="space-y-1">
            <label className="block text-fg-secondary">Step timeout (minutes)</label>
            <input
              type="number"
              min={1}
              step={1}
              value={effective?.safety?.stepTimeoutMinutes ?? 20}
              onChange={(e) =>
                updatePartial(
                  'safety',
                  'stepTimeoutMinutes',
                  Math.max(0.5, Number(e.target.value) || 20)
                )
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Batch pause after (minutes)</label>
            <input
              type="number"
              min={1}
              step={5}
              value={effective?.safety?.batchPauseAfterMinutes ?? 90}
              onChange={(e) =>
                updatePartial(
                  'safety',
                  'batchPauseAfterMinutes',
                  Math.max(1, Number(e.target.value) || 90)
                )
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
          <div className="space-y-1">
            <label className="block text-fg-secondary">Confirm batch above (runs)</label>
            <input
              type="number"
              min={1}
              step={1}
              value={effective?.safety?.confirmBatchAboveRuns ?? 10}
              onChange={(e) =>
                updatePartial(
                  'safety',
                  'confirmBatchAboveRuns',
                  Math.max(1, parseInt(e.target.value, 10) || 10)
                )
              }
              className="w-full rounded-lg border border-hairline bg-canvas px-2.5 py-1.5 text-fg tabular-nums"
            />
          </div>
        </div>
      </section>
    </div>
  )
}
