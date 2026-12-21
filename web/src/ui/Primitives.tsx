import { ChevronDown } from 'lucide-react'
import {
  Collapsible as RadixCollapsible,
  DropdownMenu,
  Popover as RadixPopover,
  RadioGroup,
  Switch as RadixSwitch,
  Tabs as RadixTabs,
  Tooltip as RadixTooltip
} from 'radix-ui'
import React from 'react'
import { cn } from '../lib/cn'

export function Tooltip({
  content,
  children,
  side = 'bottom'
}: {
  content: React.ReactNode
  children: React.ReactNode
  side?: 'top' | 'bottom' | 'left' | 'right'
}) {
  return (
    <RadixTooltip.Root delayDuration={280}>
      <RadixTooltip.Trigger asChild>{children}</RadixTooltip.Trigger>
      <RadixTooltip.Portal>
        <RadixTooltip.Content
          side={side}
          sideOffset={6}
          className="z-50 max-w-xs rounded-xl border border-hairline bg-surface px-3 py-2 text-[13px] text-fg shadow-sf-float"
        >
          {content}
        </RadixTooltip.Content>
      </RadixTooltip.Portal>
    </RadixTooltip.Root>
  )
}

export function Popover({
  trigger,
  children,
  open,
  onOpenChange,
  align = 'start',
  className
}: {
  trigger: React.ReactNode
  children: React.ReactNode
  open?: boolean
  onOpenChange?: (open: boolean) => void
  align?: 'start' | 'center' | 'end'
  className?: string
}) {
  return (
    <RadixPopover.Root open={open} onOpenChange={onOpenChange}>
      <RadixPopover.Trigger asChild>{trigger}</RadixPopover.Trigger>
      <RadixPopover.Portal>
        <RadixPopover.Content
          align={align}
          sideOffset={6}
          className={cn(
            'z-50 rounded-2xl border border-hairline bg-surface p-3.5 text-fg shadow-sf-float outline-none',
            className
          )}
        >
          {children}
        </RadixPopover.Content>
      </RadixPopover.Portal>
    </RadixPopover.Root>
  )
}

export const MenuRoot = DropdownMenu.Root
export const MenuTrigger = DropdownMenu.Trigger

export function MenuContent({
  children,
  align = 'end',
  className
}: {
  children: React.ReactNode
  align?: 'start' | 'center' | 'end'
  className?: string
}) {
  return (
    <DropdownMenu.Portal>
      <DropdownMenu.Content
        align={align}
        sideOffset={6}
        className={cn(
          'z-50 min-w-[220px] rounded-2xl border border-hairline bg-surface p-2 text-fg shadow-sf-float outline-none',
          className
        )}
      >
        {children}
      </DropdownMenu.Content>
    </DropdownMenu.Portal>
  )
}

export function MenuItem({
  children,
  onSelect,
  disabled,
  destructive,
  className
}: {
  children: React.ReactNode
  onSelect?: () => void
  disabled?: boolean
  destructive?: boolean
  className?: string
}) {
  return (
    <DropdownMenu.Item
      disabled={disabled}
      onSelect={onSelect}
      className={cn(
        'flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm outline-none select-none cursor-pointer transition-colors data-[disabled]:opacity-40 data-[disabled]:pointer-events-none',
        destructive
          ? 'text-danger-fg data-[highlighted]:bg-danger-bg'
          : 'text-fg data-[highlighted]:bg-surface-subtle',
        className
      )}
    >
      {children}
    </DropdownMenu.Item>
  )
}

export function MenuSeparator() {
  return <DropdownMenu.Separator className="my-1 h-px bg-hairline" />
}

export function MenuLabel({ children }: { children: React.ReactNode }) {
  return (
    <DropdownMenu.Label className="px-3 py-1.5 text-xs font-semibold text-fg-muted">
      {children}
    </DropdownMenu.Label>
  )
}

export const TabsRoot = RadixTabs.Root
export const TabsList = RadixTabs.List
export const TabsTrigger = RadixTabs.Trigger
export const TabsContent = RadixTabs.Content

export interface RadioCardOption {
  value: string
  title: React.ReactNode
  description?: React.ReactNode
  badge?: React.ReactNode
}

export function RadioCards({
  value,
  onValueChange,
  options,
  ariaLabel,
  className
}: {
  value: string
  onValueChange: (val: string) => void
  options: RadioCardOption[]
  ariaLabel: string
  className?: string
}) {
  return (
    <RadioGroup.Root
      value={value}
      onValueChange={onValueChange}
      aria-label={ariaLabel}
      className={cn('space-y-2', className)}
    >
      {options.map((opt) => {
        const selected = value === opt.value
        return (
          <RadioGroup.Item
            key={opt.value}
            value={opt.value}
            className={cn(
              'flex w-full items-start gap-3.5 rounded-2xl border p-4 text-left transition-colors duration-150 cursor-pointer outline-none',
              selected
                ? 'border-brand bg-accent-tint text-fg'
                : 'border-hairline bg-surface hover:bg-surface-subtle text-fg'
            )}
          >
            <span
              className={cn(
                'mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border',
                selected ? 'border-accent bg-accent' : 'border-strong bg-surface'
              )}
            >
              <RadioGroup.Indicator className="h-2 w-2 rounded-full bg-accent-fg" />
            </span>
            <span className="min-w-0 flex-1 space-y-1">
              <span className="flex items-center justify-between gap-2 text-sm font-medium text-fg">
                <span>{opt.title}</span>
                {opt.badge}
              </span>
              {opt.description && (
                <span className="block text-[13px] text-fg-secondary leading-relaxed">{opt.description}</span>
              )}
            </span>
          </RadioGroup.Item>
        )
      })}
    </RadioGroup.Root>
  )
}

export function Switch({
  checked,
  onCheckedChange,
  disabled,
  id,
  ariaLabel
}: {
  checked: boolean
  onCheckedChange: (checked: boolean) => void
  disabled?: boolean
  id?: string
  ariaLabel?: string
}) {
  return (
    <RadixSwitch.Root
      id={id}
      checked={checked}
      onCheckedChange={onCheckedChange}
      disabled={disabled}
      aria-label={ariaLabel}
      className={cn(
        'relative inline-flex h-5 w-9 shrink-0 items-center rounded-full border border-transparent transition-colors duration-150 cursor-pointer disabled:opacity-45 disabled:pointer-events-none',
        checked ? 'bg-accent' : 'bg-strong/45'
      )}
    >
      <RadixSwitch.Thumb
        className={cn(
          'block h-4 w-4 rounded-full bg-white shadow-sf-sm transition-transform duration-150',
          checked ? 'translate-x-4' : 'translate-x-0.5'
        )}
      />
    </RadixSwitch.Root>
  )
}

export function CollapsibleSection({
  triggerLabel,
  defaultOpen = false,
  children,
  className
}: {
  triggerLabel: React.ReactNode
  defaultOpen?: boolean
  children: React.ReactNode
  className?: string
}) {
  const [open, setOpen] = React.useState(defaultOpen)
  return (
    <RadixCollapsible.Root open={open} onOpenChange={setOpen} className={className}>
      <RadixCollapsible.Trigger asChild>
        <button
          type="button"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-fg-secondary hover:text-fg transition-colors cursor-pointer"
        >
          <ChevronDown
            className={cn('h-3.5 w-3.5 transition-transform duration-150', open && 'rotate-180')}
          />
          <span>{triggerLabel}</span>
        </button>
      </RadixCollapsible.Trigger>
      <RadixCollapsible.Content className="mt-2">{children}</RadixCollapsible.Content>
    </RadixCollapsible.Root>
  )
}
