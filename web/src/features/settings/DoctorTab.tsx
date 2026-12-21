import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  GitBranch,
  RefreshCw,
  Server,
  Terminal,
  XCircle
} from 'lucide-react'
import React from 'react'
import type { DoctorAlert } from '../../../../src/schemas/wireTypes'
import { cn } from '../../lib/cn'
import { familyColorClass } from '../../lib/format'
import { alertPresentation, sortAlerts } from '../../model/alertsModel'
import { Button, StatusPill, pushToast } from '../../ui'

function isExpiringSoon(iso: string | undefined): boolean {
  if (!iso) return false
  const ms = Date.parse(iso)
  return Number.isFinite(ms) && ms - Date.now() < 7 * 24 * 3600 * 1000
}

export function DoctorTab({
  doctor,
  probing,
  onReprobe
}: {
  doctor: any | null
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

      {!doctor && probing ? (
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
