import { AlertCircle } from 'lucide-react'
import React from 'react'
import type { JsonValidationResult } from '../../model/settingsModel'
import { StatusPill } from '../../ui'

export function JsonTab({
  jsonText,
  validation,
  dirty,
  onChangeText
}: {
  jsonText: string
  validation: JsonValidationResult
  dirty: boolean
  onChangeText: (text: string) => void
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5">
          <h2 className="text-sm font-semibold text-fg">
            Raw <code>smartflows.json</code>
          </h2>
          <p className="text-xs text-fg-secondary">
            Only explicit overrides are persisted; omitted slots inherit from the chosen preset.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {dirty && <StatusPill label="Unsaved changes" tone="attention" />}
          {!validation.ok && <StatusPill label="Invalid JSON" tone="danger" />}
        </div>
      </div>

      {!validation.ok && (
        <div className="flex items-start gap-2 rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <strong>
              JSON parse error
              {validation.lineNumber ? ` (line ${validation.lineNumber})` : ''}:
            </strong>{' '}
            {validation.error}
          </div>
        </div>
      )}

      <textarea
        rows={24}
        spellCheck={false}
        aria-label="Raw smartflows.json editor"
        value={jsonText}
        onChange={(e) => onChangeText(e.target.value)}
        className="w-full rounded-2xl border border-hairline bg-code-bg p-4 font-mono text-xs leading-relaxed text-code-fg focus:border-accent focus:outline-none"
      />
    </div>
  )
}
