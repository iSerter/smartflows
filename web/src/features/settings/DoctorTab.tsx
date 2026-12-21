import {
  AlertTriangle,
  CheckCircle2,
  RefreshCw,
  Terminal,
  XCircle
} from 'lucide-react'
import React from 'react'
import { cn } from '../../lib/cn'
import { familyColorClass } from '../../lib/format'
import { Button, StatusPill } from '../../ui'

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
                {(['git', 'ffmpeg', 'ffprobe'] as const).map((bin) => {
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
