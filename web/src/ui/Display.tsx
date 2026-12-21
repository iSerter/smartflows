import { Check, Copy, Monitor, Moon, Sun } from 'lucide-react'
import { ToggleGroup } from 'radix-ui'
import React, { useState } from 'react'
import { cn } from '../lib/cn'
import type { ThemePreference } from '../lib/theme'
import type { SemanticTone } from '../model/taskPresentation'
import { Tooltip } from './Primitives'

/* Soft borderless tints inspired by SAGE GRIDS Badge variants */
const TONE_PILL_CLASSES: Record<SemanticTone, string> = {
  neutral: 'bg-surface-subtle text-fg-secondary border-transparent',
  info: 'bg-info-bg text-info-fg border-transparent',
  attention: 'bg-attention-bg text-attention-fg border-transparent',
  danger: 'bg-danger-bg text-danger-fg border-transparent',
  success: 'bg-success-bg text-success-fg border-transparent',
  human: 'bg-human-bg text-human-fg border-transparent'
}

export function StatusPill({
  label,
  tone = 'neutral',
  pulse = false,
  className
}: {
  label: React.ReactNode
  tone?: SemanticTone
  pulse?: boolean
  className?: string
}) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-0.5 text-xs font-medium whitespace-nowrap',
        TONE_PILL_CLASSES[tone],
        className
      )}
    >
      {pulse && (
        <span className="h-2 w-2 rounded-full bg-current animate-pulse" aria-hidden="true" />
      )}
      {label}
    </span>
  )
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className
}: {
  icon?: React.ReactNode
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        'flex flex-col items-center justify-center rounded-2xl border border-hairline bg-surface px-8 py-12 text-center shadow-sf-sm',
        className
      )}
    >
      {icon && (
        <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-tint text-accent-link">
          {icon}
        </div>
      )}
      <h3 className="text-base font-semibold tracking-tight text-fg">{title}</h3>
      {description && (
        <p className="mt-1.5 max-w-md text-sm text-fg-secondary leading-relaxed">
          {description}
        </p>
      )}
      {action && <div className="mt-5">{action}</div>}
    </div>
  )
}

export function Kbd({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <kbd
      className={cn(
        'inline-flex items-center rounded-md border border-hairline bg-surface-subtle px-2 py-0.5 font-mono text-xs font-medium text-fg-secondary',
        className
      )}
    >
      {children}
    </kbd>
  )
}

export function CopyButton({
  value,
  label = 'Copy',
  className
}: {
  value: string
  label?: string
  className?: string
}) {
  const [copied, setCopied] = useState(false)

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      /* ignore clipboard failures */
    }
  }

  return (
    <button
      type="button"
      onClick={() => void handleCopy()}
      aria-label={copied ? 'Copied' : label}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border border-hairline bg-surface px-3 py-1 text-xs font-medium text-fg-secondary hover:bg-surface-subtle hover:text-fg transition-colors cursor-pointer',
        className
      )}
    >
      {copied ? <Check className="h-3.5 w-3.5 text-success-fg" /> : <Copy className="h-3.5 w-3.5" />}
      <span>{copied ? 'Copied' : label}</span>
    </button>
  )
}

export function ThemeSwitcher({
  preference,
  onChange
}: {
  preference: ThemePreference
  onChange: (next: ThemePreference) => void
}) {
  const items: Array<{ value: ThemePreference; label: string; icon: React.ReactNode }> = [
    { value: 'light', label: 'Light theme', icon: <Sun className="h-4 w-4" /> },
    { value: 'dark', label: 'Dark theme', icon: <Moon className="h-4 w-4" /> },
    { value: 'system', label: 'System theme', icon: <Monitor className="h-4 w-4" /> }
  ]

  return (
    <ToggleGroup.Root
      type="single"
      value={preference}
      onValueChange={(val) => {
        if (val) onChange(val as ThemePreference)
      }}
      aria-label="Theme preference"
      className="inline-flex items-center rounded-full border border-hairline bg-surface-subtle p-1"
    >
      {items.map((item) => {
        const active = preference === item.value
        return (
          <Tooltip key={item.value} content={item.label}>
            <ToggleGroup.Item
              value={item.value}
              aria-label={item.label}
              className={cn(
                'inline-flex h-7 w-7 items-center justify-center rounded-full transition-colors duration-150 cursor-pointer',
                active
                  ? 'bg-surface text-fg shadow-sf-sm'
                  : 'text-fg-muted hover:text-fg'
              )}
            >
              {item.icon}
            </ToggleGroup.Item>
          </Tooltip>
        )
      })}
    </ToggleGroup.Root>
  )
}
