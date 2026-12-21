import { m } from 'motion/react'
import { ToggleGroup } from 'radix-ui'
import React from 'react'
import { cn } from '../lib/cn'

export interface SegmentedOption<T extends string> {
  value: T
  label: React.ReactNode
  ariaLabel?: string
  disabled?: boolean
  title?: string
}

export function SegmentedControl<T extends string>({
  value,
  onValueChange,
  options,
  layoutId,
  size = 'sm',
  ariaLabel,
  className
}: {
  value: T
  onValueChange: (val: T) => void
  options: Array<SegmentedOption<T>>
  layoutId: string
  size?: 'xs' | 'sm'
  ariaLabel: string
  className?: string
}) {
  return (
    <ToggleGroup.Root
      type="single"
      value={value}
      onValueChange={(next) => {
        if (next) onValueChange(next as T)
      }}
      aria-label={ariaLabel}
      className={cn(
        'inline-flex items-center rounded-full bg-surface-subtle p-1 border border-hairline',
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value
        return (
          <ToggleGroup.Item
            key={opt.value}
            value={opt.value}
            disabled={opt.disabled}
            aria-label={opt.ariaLabel}
            title={opt.title}
            className={cn(
              'relative inline-flex items-center justify-center rounded-full font-medium transition-colors duration-150 cursor-pointer disabled:opacity-40 disabled:pointer-events-none select-none',
              size === 'xs' ? 'h-7 px-3 text-[13px] gap-1.5' : 'h-8 px-3.5 text-sm gap-1.5',
              active ? 'text-fg' : 'text-fg-secondary hover:text-fg'
            )}
          >
            {active && (
              <m.span
                layoutId={layoutId}
                transition={{ type: 'spring', stiffness: 460, damping: 38 }}
                className="absolute inset-0 rounded-full bg-surface shadow-sf-sm border border-hairline"
                aria-hidden="true"
              />
            )}
            <span className="relative z-10 inline-flex items-center gap-1.5">{opt.label}</span>
          </ToggleGroup.Item>
        )
      })}
    </ToggleGroup.Root>
  )
}
