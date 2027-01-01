import {
  AlertTriangle,
  CheckCircle2,
  Box,
  Copy,
  GitBranch,
  RefreshCw,
  Server,
  Terminal,
  XCircle
} from 'lucide-react'
import React from 'react'
import type { DoctorAlert } from '../../../../src/schemas/wireTypes'
import { LoadNotice, RefreshNotice } from '../../app/LoadNotice'
import { cn } from '../../lib/cn'
import { familyColorClass } from '../../lib/format'
import { alertPresentation, sortAlerts } from '../../model/alertsModel'
import type { SemanticTone } from '../../model/taskPresentation'
import { Button, CopyButton, StatusPill, pushToast } from '../../ui'

function isExpiringSoon(iso: string | undefined): boolean {
  if (!iso) return false
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && ms - Date.now() < 7 * 24 * 3600 * 1000
}

type BackendId = 'docker' | 'tart' | 'fake' | 'local' | 'bwrap' | 'relayrunner'

/**
 * Same shape as `SandboxDoctorSection` in `src/engine/configLoader.ts`, which cannot be
 * imported here because it pulls Node types into the web build. A test keeps them equal.
 */
export interface SandboxReport {
  enabled: boolean
  configuredBackend: string
  selected: BackendId | null
  detail?: string
  remediation?: string
  /** Local builds only: why no builder or reviewer is available. */
  agentProblem?: string
  /** Local builds only: the same for each named workflow. */
  workflowAgentProblems?: Array<{ workflow: string; detail: string }>
  tried: BackendId[]
  backends: Array<{
    driverId: BackendId
    status: 'ready' | 'unavailable' | 'timed-out' | 'skipped'
    image: 'present' | 'missing' | 'unknown'
    detail?: string
    remediation?: string
    version?: string
  }>
  git: { ok: boolean; version: string | null; minimum: string }
  logins: Array<{
    provider: string
    model?: string
    agentIds: string[]
    available: boolean
    unverified?: boolean
    detail?: string
    remediation?: string
  }>
  disk: { dependencyCacheBytes: number | null; buildTreeBytes: number | null }
  reaped: string[]
  teardownFailures: Array<{ driverId: BackendId | null; message: string }>
  unreadableOwnerRecords: string[]
}

const BACKEND_LABELS: Record<BackendId, string> = {
  docker: 'Docker',
  tart: 'Tart',
  fake: 'Fake (tests only)',
  local: 'This machine (no sandbox)',
  bwrap: 'Bubblewrap',
  relayrunner: 'RelayRunner'
}

const PROVIDER_LABELS: Record<string, string> = {
  'claude-code': 'Claude Code',
  antigravity: 'Antigravity',
  codex: 'Codex',
  opencode: 'OpenCode'
}

const COMMAND_RE = /^(smartflows|docker|tart|claude|codex|opencode|pnpm) /

function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Could not be measured'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let value = bytes / 1024
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`
}

/** Shows a fix as reported by the engine, whose commands are in backticks. */
function Fix({ label = 'Fix', text }: { label?: string; text: string }) {
  const parts = text.split('`')
  const command = parts.find((part, i) => i % 2 === 1 && COMMAND_RE.test(part))
  return (
    <div className="flex flex-wrap items-center gap-2">
      <p className="min-w-0 break-words text-fg">
        <span className="font-semibold">{label}:</span>{' '}
        {parts.map((part, i) =>
          i % 2 === 1 ? (
            <code key={i} className="rounded bg-surface-subtle px-1.5 py-0.5 text-[11px]">
              {part}
            </code>
          ) : (
            part
          )
        )}
      </p>
      {command && <CopyButton value={command} label="Copy command" />}
    </div>
  )
}

function backendStatus(
  backend: SandboxReport['backends'][number],
  isProblem: boolean
): { label: string; tone: SemanticTone } {
  if (backend.status === 'skipped') return { label: 'Unknown: not checked', tone: 'neutral' }
  if (backend.status === 'timed-out') return { label: 'Unknown: check timed out', tone: 'neutral' }
  if (backend.status === 'ready') return { label: 'Ready', tone: 'success' }
  if (backend.driverId === 'bwrap' || backend.driverId === 'relayrunner') {
    return { label: 'Not available in this version', tone: 'neutral' }
  }
  return {
    label: backend.image === 'missing' ? 'Image missing' : 'Not ready',
    tone: isProblem ? 'attention' : 'neutral'
  }
}

function sandboxSummary(s: SandboxReport): { label: string; tone: SemanticTone; text: string } {
  if (!s.enabled) {
    return {
      label: 'Implementation is off',
      tone: 'neutral',
      text: 'Nothing here needs fixing until you turn on implementation.'
    }
  }
  const unknown = s.tried
    .filter((id) =>
      s.backends.some(
        (b) => b.driverId === id && (b.status === 'skipped' || b.status === 'timed-out')
      )
    )
    .map((id) => BACKEND_LABELS[id])
  if (s.selected === 'local') {
    return s.agentProblem
      ? { label: 'No agent available', tone: 'attention', text: s.agentProblem }
      : {
          label: 'Builds on this machine',
          tone: 'success',
          text: 'A run uses the installed CLIs and their logins directly, without a sandbox.'
        }
  }
  if (s.selected) {
    const name = BACKEND_LABELS[s.selected]
    return {
      label: `Would use ${name}`,
      tone: 'success',
      text:
        unknown.length > 0
          ? `A run would use ${name} now. The state of ${unknown.join(' and ')} is unknown, and a run may prefer it.`
          : `A run would use ${name} now.`
    }
  }
  if (unknown.length > 0) {
    return {
      label: 'Unknown',
      tone: 'neutral',
      text: `The state of ${unknown.join(' and ')} is unknown, so Doctor cannot tell whether a run would start.`
    }
  }
  return {
    label: 'No sandbox ready',
    tone: 'attention',
    text: 'A run would pause, because no sandbox backend is ready.'
  }
}

function loginStatus(login: SandboxReport['logins'][number]): {
  label: string
  tone: SemanticTone
} {
  if (login.available) {
    return login.unverified
      ? { label: 'Unverified', tone: 'attention' }
      : { label: 'Available', tone: 'success' }
  }
  return login.provider === 'antigravity'
    ? { label: 'Not available in the sandbox yet', tone: 'neutral' }
    : { label: 'No usable login', tone: 'attention' }
}

const SANDBOX_CARD = 'rounded-xl border border-hairline bg-canvas p-3 space-y-1.5'

export function SandboxSection({ sandbox }: { sandbox: SandboxReport | undefined }) {
  if (!sandbox) {
    return (
      <section
        aria-label="Implementation environment"
        className="rounded-2xl border border-hairline bg-surface p-4 space-y-1 text-xs"
      >
        <h3 className="text-sm font-semibold text-fg">Implementation environment</h3>
        <p className="text-fg-secondary">
          This report has no sandbox information, because an older version of SmartFlows made it.
          Restart the SmartFlows server, then select Re-probe.
        </p>
      </section>
    )
  }

  const summary = sandboxSummary(sandbox)
  // The engine repeats the reasons of the backends it tried, which have their own cards.
  const explainedByBackend = sandbox.backends.some(
    (b) => sandbox.tried.includes(b.driverId) && b.status !== 'ready'
  )
  return (
    <section
      aria-label="Implementation environment"
      className="rounded-2xl border border-hairline bg-surface p-4 space-y-4 text-xs"
    >
      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
            <Box className="h-4 w-4 text-fg-muted" aria-hidden="true" />
            <span>Implementation environment</span>
            <StatusPill label="Experimental" tone="attention" />
          </h3>
          <StatusPill label={summary.label} tone={summary.tone} />
        </div>
        <p className="text-fg-secondary">
          {summary.text} Configured backend: <code>{sandbox.configuredBackend}</code>.
        </p>
        {sandbox.workflowAgentProblems?.map((p) => (
          <p
            key={p.workflow}
            role="note"
            className="break-words rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg"
          >
            <span className="font-semibold">No agent available for workflow {p.workflow}:</span>{' '}
            {p.detail}
          </p>
        ))}
        {sandbox.enabled && !sandbox.selected && !explainedByBackend && (
          <>
            {sandbox.detail && <p className="text-fg-secondary">{sandbox.detail}</p>}
            {sandbox.remediation && <Fix text={sandbox.remediation} />}
          </>
        )}
      </div>

      <div className="space-y-2">
        <h4 className="font-semibold text-fg">Backends</h4>
        <ul className="grid gap-2 md:grid-cols-2">
          {sandbox.backends.map((b) => {
            const isProblem =
              sandbox.enabled &&
              !sandbox.selected &&
              b.status === 'unavailable' &&
              sandbox.tried.includes(b.driverId)
            const status = backendStatus(b, isProblem)
            const usable = b.driverId === 'docker' || b.driverId === 'tart'
            return (
              <li
                key={b.driverId}
                className={cn(
                  SANDBOX_CARD,
                  status.tone === 'danger' && 'border-danger-border bg-danger-bg'
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-fg">
                    {BACKEND_LABELS[b.driverId] ?? b.driverId}
                    {b.version && <span className="text-fg-muted"> {b.version}</span>}
                  </span>
                  <StatusPill label={status.label} tone={status.tone} />
                </div>
                {usable && (
                  <p className="text-fg-secondary">
                    Image:{' '}
                    {b.image === 'present' ? 'ready' : b.image === 'missing' ? 'missing' : 'unknown'}
                  </p>
                )}
                {b.detail && <p className="break-words text-fg-secondary">{b.detail}</p>}
                {b.remediation && (usable || isProblem) && (
                  <Fix label={isProblem ? 'Fix' : 'To use it'} text={b.remediation} />
                )}
              </li>
            )
          })}
        </ul>
      </div>

      <div className="space-y-2">
        <h4 className="font-semibold text-fg">Logins for building</h4>
        {sandbox.logins.length === 0 ? (
          <p className="text-fg-secondary">
            {sandbox.configuredBackend === 'local'
              ? 'Builds use the logins shown under the agents.'
              : sandbox.enabled
              ? 'No agents are configured.'
              : 'Not checked while implementation is off.'}
          </p>
        ) : (
          <ul className="grid gap-2 md:grid-cols-2">
            {sandbox.logins.map((l) => {
              const status = loginStatus(l)
              return (
                <li key={`${l.provider} ${l.model ?? ''}`} className={SANDBOX_CARD}>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium text-fg">
                      {PROVIDER_LABELS[l.provider] ?? l.provider}
                    </span>
                    <StatusPill label={status.label} tone={status.tone} />
                  </div>
                  <p className="break-words text-fg-secondary">
                    Used by {l.agentIds.join(', ')}
                    {l.model && (
                      <>
                        {' '}
                        with <code>{l.model}</code>
                      </>
                    )}
                  </p>
                  {l.available && l.unverified && (
                    <p className="text-fg-secondary">
                      A login was found, but nobody has confirmed yet that it works inside a sandbox.
                    </p>
                  )}
                  {l.provider === 'codex' && (
                    <p className="text-fg-secondary">
                      Codex can build, but cannot review in the sandbox.
                    </p>
                  )}
                  {l.detail && <p className="break-words text-fg-secondary">{l.detail}</p>}
                  {!l.available && l.remediation && <Fix text={l.remediation} />}
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="grid gap-2 md:grid-cols-2">
        <div className={SANDBOX_CARD}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-semibold text-fg">Git version</h4>
            <StatusPill
              label={sandbox.git.ok ? 'OK' : sandbox.git.version ? 'Too old' : 'Unknown'}
              tone={sandbox.git.ok ? 'success' : sandbox.enabled ? 'attention' : 'neutral'}
            />
          </div>
          <p className="text-fg-secondary">
            {sandbox.git.version
              ? `Git ${sandbox.git.version} is installed. `
              : 'The git version could not be read. '}
            Implementation needs {sandbox.git.minimum} or later.
          </p>
          {!sandbox.git.ok && (
            <Fix
              label={sandbox.enabled ? 'Fix' : 'To use it'}
              text={`Install git ${sandbox.git.minimum} or later.`}
            />
          )}
        </div>

        <div className={SANDBOX_CARD}>
          <h4 className="font-semibold text-fg">Disk usage, all repositories</h4>
          <dl className="space-y-1 text-fg-secondary">
            <div className="flex justify-between gap-2">
              <dt>Dependency caches</dt>
              <dd className="tabular-nums text-fg">
                {formatBytes(sandbox.disk.dependencyCacheBytes)}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Build trees and planning snapshots</dt>
              <dd className="tabular-nums text-fg">{formatBytes(sandbox.disk.buildTreeBytes)}</dd>
            </div>
          </dl>
          {(sandbox.disk.dependencyCacheBytes ?? 0) > 0 && (
            <Fix label="To free space" text="Run `smartflows sandbox prune`." />
          )}
        </div>
      </div>

      <div className="space-y-2">
        <h4 className="font-semibold text-fg">Leftover sandboxes</h4>
        {sandbox.reaped.length === 0 ? (
          <p className="text-fg-secondary">This check removed nothing.</p>
        ) : (
          <div className="text-fg-secondary">
            <p>This check removed what stopped runs had left behind:</p>
            <ul className="list-disc pl-5">
              {sandbox.reaped.map((name) => (
                <li key={name}>
                  <code className="break-all">{name}</code>
                </li>
              ))}
            </ul>
          </div>
        )}
        {sandbox.teardownFailures.length > 0 && (
          <div className="space-y-1 rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg">
            <p className="font-semibold">Some leftovers could not be removed</p>
            <ul className="list-disc pl-5">
              {sandbox.teardownFailures.map((f, i) => (
                <li key={i} className="break-words">
                  {f.driverId && `${BACKEND_LABELS[f.driverId] ?? f.driverId}: `}
                  {f.message}
                </li>
              ))}
            </ul>
            <Fix text="Select Re-probe to try again." />
          </div>
        )}
        {sandbox.unreadableOwnerRecords.length > 0 && (
          <div className="space-y-1 rounded-xl border border-attention-border/40 bg-attention-bg p-3 text-attention-fg">
            <p className="font-semibold">
              These records cannot be read, so SmartFlows does not remove what they describe
            </p>
            <ul className="list-disc pl-5">
              {sandbox.unreadableOwnerRecords.map((file) => (
                <li key={file}>
                  <code className="break-all">{file}</code>
                </li>
              ))}
            </ul>
            <Fix text="When no run is active, remove any leftover sandbox yourself, then delete these files." />
          </div>
        )}
      </div>
    </section>
  )
}

export function DoctorTab({
  doctor,
  error,
  probing,
  onReprobe
}: {
  doctor: any | null
  /** Of the last probe. It can come with a report from before. */
  error: string | null
  probing: boolean
  onReprobe: () => void
}) {
  const agents: any[] = doctor?.agents ?? []
  const structuredAlerts: DoctorAlert[] = Array.isArray(doctor?.alerts)
    ? sortAlerts(doctor.alerts)
    : []

  const copyCommand = (cmd: string) => {
    void navigator.clipboard?.writeText(cmd).then(() => {
      pushToast({ title: 'Copied remediation command', tone: 'info' })
    })
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-fg">
            Subscription &amp; CLI Health
          </h2>
          <p className="text-sm text-fg-secondary">
            Zero-token verification for subscription auth, versions, fallbacks, Antigravity quota, and host binaries.
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          {doctor && (
            <StatusPill
              label={doctor.overallHealthy ? 'All roles callable' : 'Attention needed'}
              tone={doctor.overallHealthy ? 'success' : 'attention'}
            />
          )}
          <Button variant="secondary" size="sm" disabled={probing} onClick={onReprobe}>
            <RefreshCw className={cn('h-4 w-4', probing && 'animate-spin')} />
            <span>{probing ? 'Probing…' : 'Re-probe'}</span>
          </Button>
        </div>
      </div>

      {error !== null &&
        (doctor ? (
          <RefreshNotice detail={error} onRetry={onReprobe} />
        ) : (
          <LoadNotice title="The health check failed" detail={error} onRetry={onReprobe} />
        ))}

      {!doctor && error !== null ? null : !doctor ? (
        <div className="grid gap-3 md:grid-cols-2">
          {[1, 2, 3, 4].map((n) => (
            <div
              key={n}
              className="h-28 animate-pulse rounded-2xl border border-hairline bg-surface-subtle/60"
            />
          ))}
        </div>
      ) : (
        <>
          {/* Agent Cards */}
          <div className="grid gap-3 md:grid-cols-2">
            {agents.map((a) => {
              const expiring = isExpiringSoon(a.loginExpiresAt)
              return (
                <div
                  key={a.agentId}
                  className={cn(
                    'rounded-2xl border bg-surface p-4 space-y-2.5 shadow-sf-sm transition-opacity',
                    a.callable ? 'border-hairline' : 'border-attention-border/45',
                    probing && 'opacity-70'
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className={cn('h-2.5 w-2.5 rounded-full shrink-0', familyColorClass(a.family))}
                        aria-hidden="true"
                      />
                      <span className="font-semibold text-sm text-fg truncate">
                        {a.agentId}
                      </span>
                    </div>
                    <StatusPill
                      label={a.callable ? 'Callable' : 'Unavailable'}
                      tone={a.callable ? 'success' : 'attention'}
                    />
                  </div>

                  <div className="space-y-1 text-xs text-fg-secondary">
                    <div className="flex items-center justify-between gap-2">
                      <span>Provider</span>
                      <code className="text-fg">
                        {a.provider} {a.version ? `v${a.version}` : '(missing)'}
                      </code>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>Model &amp; family</span>
                      <code className="truncate max-w-[200px] text-fg">
                        {a.model} · {a.family}
                      </code>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span>Auth</span>
                      <span className="truncate max-w-[210px] text-fg">{a.detail}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {a.fallbackAgentId && (
                      <StatusPill label={`Fallback: ${a.fallbackAgentId}`} tone="info" />
                    )}
                    {expiring && (
                      <StatusPill
                        label={`Expires ${new Date(a.loginExpiresAt).toLocaleDateString()}`}
                        tone="attention"
                      />
                    )}
                  </div>
                </div>
              )
            })}
          </div>

          {/* Host Binaries + Antigravity Quota + Warnings */}
          <div className="grid gap-3 md:grid-cols-2">
            <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-fg">
                <Terminal className="h-3.5 w-3.5 text-fg-muted" />
                <span>Host binaries</span>
              </div>
              <div className="flex flex-wrap gap-2 text-xs">
                {(['git', 'gh', 'ffmpeg', 'ffprobe'] as const).map((bin) => {
                  const ok = Boolean(doctor?.tools?.[bin])
                  return (
                    <span
                      key={bin}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-mono text-[11px]',
                        ok
                          ? 'border-success-border/35 bg-success-bg/70 text-success-fg'
                          : 'border-attention-border/40 bg-attention-bg text-attention-fg'
                      )}
                    >
                      {ok ? (
                        <CheckCircle2 className="h-3.5 w-3.5" />
                      ) : (
                        <XCircle className="h-3.5 w-3.5" />
                      )}
                      <span>{bin}</span>
                    </span>
                  )
                })}
              </div>
            </div>

            {doctor?.github && (
              <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 font-semibold text-fg">
                    <GitBranch className="h-3.5 w-3.5 text-fg-muted" />
                    <span>GitHub CLI &amp; Automation</span>
                  </div>
                  <StatusPill
                    label={
                      !doctor.github.enabled
                        ? 'Disabled'
                        : doctor.github.effectiveSafe && doctor.github.auth?.ok
                          ? 'Ready'
                          : 'Action needed'
                    }
                    tone={
                      !doctor.github.enabled
                        ? 'neutral'
                        : doctor.github.effectiveSafe && doctor.github.auth?.ok
                          ? 'success'
                          : 'danger'
                    }
                  />
                </div>
                <div className="space-y-1 text-fg-secondary">
                  <div className="flex items-center justify-between gap-2">
                    <span>gh CLI</span>
                    <span className="font-mono text-fg">
                      {doctor.github.installed
                        ? doctor.github.auth?.ok
                          ? `ok (${doctor.github.auth?.account ?? 'signed in'})`
                          : 'unauthenticated'
                        : 'not installed'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Repo</span>
                    <code className="text-fg">{doctor.github.repo ?? '(not detected)'}</code>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Poller host match</span>
                    <span className="text-fg">
                      {doctor.github.pollerHostMatch ? 'Yes' : 'Standby'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Config safety</span>
                    <span className="text-fg">
                      {doctor.github.effectiveSafe ? 'Safe' : 'Unsafe (disabled)'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {doctor?.headless && (
              <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-2 text-xs">
                <div className="flex items-center gap-1.5 font-semibold text-fg">
                  <Server className="h-3.5 w-3.5 text-fg-muted" />
                  <span>Dev Server / Headless Environment</span>
                </div>
                <div className="space-y-1 text-fg-secondary">
                  <div className="flex items-center justify-between gap-2">
                    <span>Platform / Headless</span>
                    <code className="text-fg">
                      {doctor.headless.platform} · {doctor.headless.isHeadless ? 'headless' : 'desktop'}
                    </code>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>Under systemd</span>
                    <span className="text-fg">{doctor.headless.underSystemd ? 'Yes' : 'No'}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span>D-Bus session</span>
                    <span className="text-fg">{doctor.headless.hasDbusSession ? 'Yes' : 'No'}</span>
                  </div>
                  {doctor.headless.lingerEnabled !== undefined && (
                    <div className="flex items-center justify-between gap-2">
                      <span>loginctl linger</span>
                      <span className="text-fg">
                        {doctor.headless.lingerEnabled ? 'Enabled' : 'Disabled'}
                      </span>
                    </div>
                  )}
                </div>
              </div>
            )}

            {doctor?.antigravityUsage && (
              <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-2">
                <div className="text-xs font-semibold text-fg">Antigravity Quota</div>
                <pre className="max-h-28 overflow-auto rounded-lg border border-hairline bg-code-bg p-2 font-mono text-[11px] text-code-fg whitespace-pre-wrap break-all">
                  {typeof doctor.antigravityUsage === 'string'
                    ? doctor.antigravityUsage
                    : JSON.stringify(doctor.antigravityUsage, null, 2)}
                </pre>
              </div>
            )}
          </div>

          {doctor && <SandboxSection sandbox={doctor.sandbox} />}

          {structuredAlerts.length > 0 && (
            <div className="rounded-2xl border border-hairline bg-surface p-4 space-y-2.5 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-fg">
                <AlertTriangle className="h-4 w-4 text-attention-fg" />
                <span>Health Alerts ({structuredAlerts.length})</span>
              </div>
              <div className="space-y-2">
                {structuredAlerts.map((alert) => {
                  const pres = alertPresentation(alert.severity)
                  return (
                    <div
                      key={alert.id}
                      className="rounded-xl border border-hairline bg-canvas p-3 space-y-1"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusPill label={pres.label} tone={pres.tone} />
                        <span className="font-semibold text-fg">{alert.title}</span>
                      </div>
                      <p className="text-fg-secondary">{alert.detail}</p>
                      {alert.remediation && (
                        <div className="flex items-center gap-2 pt-1">
                          <code className="rounded bg-surface-subtle px-2 py-0.5 font-mono text-[11px] text-fg">
                            {alert.remediation}
                          </code>
                          <button
                            type="button"
                            onClick={() => copyCommand(alert.remediation!)}
                            className="inline-flex items-center gap-1 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                          >
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                          </button>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {(doctor?.warnings?.length ?? 0) > 0 && (
            <div className="rounded-2xl border border-attention-border/40 bg-attention-bg p-4 space-y-1.5 text-xs text-attention-fg">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle className="h-4 w-4" />
                <span>Warnings</span>
              </div>
              <ul className="list-disc pl-5 space-y-1">
                {doctor.warnings.map((w: string, i: number) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </div>
  )
}
