import React from 'react'
import { cn } from '../lib/cn'

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'attention'
export type ButtonSize = 'xs' | 'sm' | 'md'

export interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant
  size?: ButtonSize
}

const VARIANT_CLASSES: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-accent-fg hover:bg-accent-hover shadow-sf-sm border border-transparent',
  secondary:
    'bg-surface text-fg border border-hairline hover:border-strong/50 hover:bg-surface-subtle shadow-sf-sm',
  ghost:
    'bg-transparent text-fg-secondary border border-transparent hover:bg-surface-subtle hover:text-fg',
  danger:
    'bg-danger-bg text-danger-fg border border-danger-border/35 hover:opacity-90',
  attention:
    'bg-attention-bg text-attention-fg border border-attention-border/35 hover:opacity-90'
}

/* SAGE GRIDS inspired pill geometry & generous clickable heights */
const SIZE_CLASSES: Record<ButtonSize, string> = {
  xs: 'h-8 px-3.5 text-[13px] gap-1.5 rounded-full',
  sm: 'h-9 px-4 text-sm gap-2 rounded-full',
  md: 'h-10 px-5 text-[15px] gap-2 rounded-full'
}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant = 'secondary', size = 'sm', type = 'button', ...props }, ref) => {
    return (
      <button
        ref={ref}
        type={type}
        className={cn(
          'inline-flex items-center justify-center font-medium transition-colors duration-200 ease-out select-none cursor-pointer disabled:opacity-45 disabled:pointer-events-none whitespace-nowrap',
          VARIANT_CLASSES[variant],
          SIZE_CLASSES[size],
          className
        )}
        {...props}
      />
    )
  }
)
Button.displayName = 'Button'
