export function formatDurationMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms) || ms < 0) return '0s'
  if (ms < 1000) return `${Math.round(ms)}ms`
  const sec = ms / 1000
  if (sec < 60) return `${sec.toFixed(sec < 10 ? 1 : 0)}s`
  const m = Math.floor(sec / 60)
  const rem = Math.floor(sec % 60)
  return `${m}m ${rem}s`
}

export function formatElapsedFromIso(startedAt: string, nowMs = Date.now()): string {
  const start = Date.parse(startedAt)
  if (!Number.isFinite(start)) return '0s'
  return formatDurationMs(Math.max(0, nowMs - start))
}

export function formatTokenCount(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '0'
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

export function shortSha(sha: string | null | undefined): string {
  if (!sha) return '—'
  return sha.slice(0, 8)
}

export function formatRelativeTime(iso: string | undefined, nowMs = Date.now()): string {
  if (!iso) return ''
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 10) return 'just now'
  if (diffSec < 60) return `${diffSec}s ago`
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin}m ago`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr}h ago`
  const diffDay = Math.floor(diffHr / 24)
  return `${diffDay}d ago`
}

export function familyColorClass(family: string | undefined): string {
  switch (family) {
    case 'anthropic':
      return 'bg-amber-500'
    case 'google':
      return 'bg-sky-500'
    case 'openai':
      return 'bg-emerald-500'
    default:
      return 'bg-purple-500'
  }
}
