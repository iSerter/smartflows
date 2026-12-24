import { MessageSquarePlus, StickyNote } from 'lucide-react'
import React, { useState } from 'react'
import { addTaskNote, type FullTaskDetail } from '../../../api'
import { formatRelativeTime } from '../../../lib/format'
import { Button, SegmentedControl, StatusPill, pushToast } from '../../../ui'

export function NotesTab({
  projectId,
  slug,
  detail,
  onNoteAdded
}: {
  projectId: string
  slug: string
  detail: FullTaskDetail
  onNoteAdded: () => Promise<void>
}) {
  const notes = detail.records.notes?.notes ?? []
  const [text, setText] = useState('')
  const [scope, setScope] = useState<'global' | 'scoped'>('global')
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!text.trim()) return
    const sent = text
    setSubmitting(true)
    try {
      const res = await addTaskNote({
        slug,
        projectId,
        text: text.trim(),
        scope
      })
      // What was typed while the note was being saved belongs to the next one.
      setText((current) => (current === sent ? '' : current))
      pushToast({
        title: `Added ${res.note.id}`,
        description: 'Note saved to 00-notes.json without launching any agent runs.',
        tone: 'success'
      })
      await onNoteAdded()
    } catch (err: any) {
      pushToast({
        title: 'Failed to add note',
        description: err?.message ?? String(err),
        tone: 'danger'
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <div className="space-y-4">
      {/* Inline Composer (never launches an agent) */}
      <form
        onSubmit={(e) => void handleSubmit(e)}
        className="rounded-2xl border border-hairline bg-canvas p-3.5 space-y-3"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-[13px] font-semibold text-fg">Add human note</span>
          <SegmentedControl<'global' | 'scoped'>
            value={scope}
            onValueChange={setScope}
            layoutId="sf-note-scope"
            size="xs"
            ariaLabel="Note scope"
            options={[
              { value: 'global', label: 'Global' },
              { value: 'scoped', label: 'Scoped' }
            ]}
          />
        </div>
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Record a directive or constraint (NOTE-NN). Adding a note never starts an agent run…"
          className="w-full rounded-xl border border-hairline bg-surface p-3 text-[13px] text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
        />
        <div className="flex justify-end">
          <Button
            variant="primary"
            size="sm"
            type="submit"
            disabled={submitting || !text.trim()}
          >
            <MessageSquarePlus className="h-4 w-4" />
            <span>{submitting ? 'Saving…' : 'Save note'}</span>
          </Button>
        </div>
      </form>

      {/* Notes List */}
      {notes.length === 0 ? (
        <div className="rounded-2xl border border-hairline bg-canvas p-6 text-center space-y-1.5">
          <StickyNote className="mx-auto h-5 w-5 text-fg-muted" />
          <div className="text-sm font-medium text-fg">No human notes yet</div>
          <p className="text-xs text-fg-muted">
            Use notes to capture architectural decisions or supersede review findings.
          </p>
        </div>
      ) : (
        <div className="space-y-2.5">
          {[...notes].reverse().map((n) => (
            <div
              key={n.id}
              className="rounded-2xl border border-hairline bg-canvas p-3.5 space-y-2 text-[13px]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <code className="font-mono text-xs font-semibold text-fg">{n.id}</code>
                  <StatusPill
                    label={n.scope}
                    tone={n.scope === 'global' ? 'human' : 'info'}
                  />
                </div>
                <span className="text-xs text-fg-muted">
                  {formatRelativeTime(n.createdAt)}
                </span>
              </div>
              <p className="text-[13px] text-fg-secondary whitespace-pre-wrap leading-relaxed">
                {n.text}
              </p>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
