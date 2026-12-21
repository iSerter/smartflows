import { X } from 'lucide-react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import React from 'react'
import { cn } from '../lib/cn'

export function Sheet({
  open,
  onOpenChange,
  title,
  description,
  side = 'right',
  size = 'md',
  children,
  footer,
  preventDismiss = false
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  side?: 'right' | 'left'
  size?: 'sm' | 'md' | 'lg' | 'xl'
  children: React.ReactNode
  footer?: React.ReactNode
  preventDismiss?: boolean
}) {
  const widthClass =
    size === 'sm'
      ? 'max-w-md'
      : size === 'lg'
        ? 'max-w-2xl'
        : size === 'xl'
          ? 'max-w-3xl'
          : 'max-w-xl'

  const fromX = side === 'right' ? 36 : -36

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && preventDismiss) return
        onOpenChange(next)
      }}
    >
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.16 }}
                className="fixed inset-0 z-40 bg-black/40 backdrop-blur-[2px]"
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              onEscapeKeyDown={(e) => {
                if (preventDismiss) e.preventDefault()
              }}
              onInteractOutside={(e) => {
                if (preventDismiss) e.preventDefault()
              }}
            >
              <m.div
                initial={{ x: fromX, opacity: 0.6 }}
                animate={{ x: 0, opacity: 1 }}
                exit={{ x: fromX, opacity: 0 }}
                transition={{ type: 'spring', stiffness: 420, damping: 38 }}
                className={cn(
                  'fixed top-0 bottom-0 z-50 flex w-full flex-col bg-surface text-fg border-hairline shadow-sf-sheet outline-none',
                  widthClass,
                  side === 'right' ? 'right-0 border-l' : 'left-0 border-r'
                )}
              >
                <div className="flex items-start justify-between gap-3 border-b border-hairline px-6 py-5">
                  <div className="min-w-0 space-y-1">
                    <Dialog.Title className="text-lg font-semibold tracking-tight text-fg">
                      {title}
                    </Dialog.Title>
                    {description && (
                      <Dialog.Description className="text-sm text-fg-secondary">
                        {description}
                      </Dialog.Description>
                    )}
                  </div>
                  {!preventDismiss && (
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="Close"
                        className="rounded-full p-2 text-fg-muted hover:bg-surface-subtle hover:text-fg transition-colors cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  )}
                </div>

                <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>

                {footer && (
                  <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-hairline bg-surface-subtle/40 px-6 py-4">
                    {footer}
                  </div>
                )}
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

export function ModalDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  preventDismiss = false,
  size = 'md'
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: React.ReactNode
  description?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  preventDismiss?: boolean
  size?: 'sm' | 'md' | 'lg'
}) {
  const maxW = size === 'sm' ? 'max-w-md' : size === 'lg' ? 'max-w-3xl' : 'max-w-lg'

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && preventDismiss) return
        onOpenChange(next)
      }}
    >
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild>
              <m.div
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ duration: 0.15 }}
                className="fixed inset-0 z-50 bg-black/45 backdrop-blur-[2px]"
              />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              onEscapeKeyDown={(e) => {
                if (preventDismiss) e.preventDefault()
              }}
              onInteractOutside={(e) => {
                if (preventDismiss) e.preventDefault()
              }}
            >
              <m.div
                initial={{ opacity: 0, scale: 0.97, y: 8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.97, y: 8 }}
                transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
                className={cn(
                  'fixed left-1/2 top-1/2 z-50 w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 rounded-2xl border border-hairline bg-surface text-fg shadow-sf-sheet outline-none overflow-hidden',
                  maxW
                )}
              >
                <div className="flex items-start justify-between gap-3 border-b border-hairline px-6 py-5">
                  <div className="space-y-1">
                    <Dialog.Title className="text-lg font-semibold tracking-tight text-fg">
                      {title}
                    </Dialog.Title>
                    {description && (
                      <Dialog.Description className="text-sm text-fg-secondary">
                        {description}
                      </Dialog.Description>
                    )}
                  </div>
                  {!preventDismiss && (
                    <Dialog.Close asChild>
                      <button
                        type="button"
                        aria-label="Close"
                        className="rounded-full p-2 text-fg-muted hover:bg-surface-subtle hover:text-fg transition-colors cursor-pointer"
                      >
                        <X className="h-4 w-4" />
                      </button>
                    </Dialog.Close>
                  )}
                </div>
                <div className="max-h-[70vh] overflow-y-auto px-6 py-5">{children}</div>
                {footer && (
                  <div className="flex flex-wrap items-center justify-end gap-2.5 border-t border-hairline bg-surface-subtle/40 px-6 py-4">
                    {footer}
                  </div>
                )}
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}
