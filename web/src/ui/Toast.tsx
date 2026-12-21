import { X } from 'lucide-react'
import { Toast as RadixToast } from 'radix-ui'
import React, { useSyncExternalStore } from 'react'
import { cn } from '../lib/cn'
import type { SemanticTone } from '../model/taskPresentation'

export interface ToastItem {
  id: string
  title: string
  description?: string
  tone?: SemanticTone
  actionLabel?: string
  onAction?: () => void
  durationMs?: number
}

let toastSeq = 0
let toasts: ToastItem[] = []
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function pushToast(item: Omit<ToastItem, 'id'>): string {
  const id = `toast-${++toastSeq}`
  toasts = [...toasts.slice(-4), { ...item, id }]
  emit()
  return id
}

export function dismissToast(id: string): void {
  toasts = toasts.filter((t) => t.id !== id)
  emit()
}

function subscribe(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function getSnapshot(): ToastItem[] {
  return toasts
}

const TONE_BORDER: Record<SemanticTone, string> = {
  neutral: 'border-hairline',
  info: 'border-info-border/50',
  attention: 'border-attention-border/50',
  danger: 'border-danger-border/60',
  success: 'border-success-border/50',
  human: 'border-human-border/50'
}

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const items = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  return (
    <RadixToast.Provider swipeDirection="right" duration={5000}>
      {children}
      {items.map((item) => (
        <RadixToast.Root
          key={item.id}
          open
          duration={item.durationMs ?? 5000}
          onOpenChange={(open) => {
            if (!open) dismissToast(item.id)
          }}
          className={cn(
            'flex items-start justify-between gap-3 rounded-xl border bg-surface px-4 py-3 text-fg shadow-sf-sheet',
            TONE_BORDER[item.tone ?? 'neutral']
          )}
        >
          <div className="min-w-0 space-y-0.5">
            <RadixToast.Title className="text-sm font-semibold text-fg">
              {item.title}
            </RadixToast.Title>
            {item.description && (
              <RadixToast.Description className="text-[13px] text-fg-secondary break-words">
                {item.description}
              </RadixToast.Description>
            )}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {item.actionLabel && item.onAction && (
              <RadixToast.Action altText={item.actionLabel} asChild>
                <button
                  type="button"
                  onClick={() => {
                    item.onAction?.()
                    dismissToast(item.id)
                  }}
                  className="rounded-full bg-accent px-3 py-1 text-xs font-medium text-accent-fg hover:bg-accent-hover cursor-pointer"
                >
                  {item.actionLabel}
                </button>
              </RadixToast.Action>
            )}
            <RadixToast.Close asChild>
              <button
                type="button"
                aria-label="Dismiss notification"
                className="rounded-md p-1 text-fg-muted hover:bg-surface-subtle hover:text-fg cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </RadixToast.Close>
          </div>
        </RadixToast.Root>
      ))}
      <RadixToast.Viewport className="fixed bottom-4 right-4 z-[60] flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-2 outline-none" />
    </RadixToast.Provider>
  )
}
