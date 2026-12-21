import { Sparkles } from 'lucide-react'
import React, { useEffect, useState } from 'react'
import { submitClarificationsApi, type FullTaskDetail } from '../../api'
import { Button, CollapsibleSection, RadioCards, Sheet, StatusPill, pushToast } from '../../ui'

const OTHER_SENTINEL = '__sf_other__'

export function ClarifySheet({
  open,
  onOpenChange,
  slug,
  projectId,
  detail,
  onSubmitted
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  slug: string
  projectId: string
  detail: FullTaskDetail | null
  onSubmitted: (continued: boolean) => void
}) {
  const questions: any[] = detail?.records.clarifications?.questions ?? []
  const [selected, setSelected] = useState<Record<string, string>>({})
  const [otherText, setOtherText] = useState<Record<string, string>>({})
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!open) return
    const nextSel: Record<string, string> = {}
    const nextOther: Record<string, string> = {}
    for (const q of questions) {
      const existing = q.answer?.trim()
      if (existing && !(q.options ?? []).includes(existing)) {
        nextSel[q.id] = OTHER_SENTINEL
        nextOther[q.id] = existing
      } else {
        nextSel[q.id] = existing || q.defaultOption || q.options?.[0] || ''
        nextOther[q.id] = ''
      }
    }
    setSelected(nextSel)
    setOtherText(nextOther)
    setError(null)
  }, [open, slug, questions.length])

  const handleSubmit = async (continuePlan: boolean) => {
    setSubmitting(true)
    setError(null)
    try {
      const answers: Record<string, string> = {}
      for (const q of questions) {
        if (selected[q.id] === OTHER_SENTINEL && (otherText[q.id] ?? '').trim()) {
          answers[q.id] = otherText[q.id]!.trim()
        } else {
          answers[q.id] = selected[q.id] || q.defaultOption || q.options?.[0] || ''
        }
      }
      await submitClarificationsApi({
        slug,
        projectId,
        answers,
        continuePlan
      })
      pushToast({
        title: continuePlan ? 'Answers saved — planning resumed' : 'Answers saved',
        description: continuePlan
          ? 'Blind plan suggestions and cross-reviews are now streaming.'
          : 'Clarification answers saved without launching agents.',
        tone: continuePlan ? 'info' : 'success'
      })
      onOpenChange(false)
      onSubmitted(continuePlan)
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      size="xl"
      title={`Clarify Gate — ${slug}`}
      description="Answer product and scope questions that could not be inferred from the repository. Recommended defaults are pre-selected."
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={submitting}>
            Cancel
          </Button>
          <Button
            variant="secondary"
            disabled={submitting || questions.length === 0}
            onClick={() => void handleSubmit(false)}
          >
            Save only
          </Button>
          <Button
            variant="primary"
            disabled={submitting || questions.length === 0}
            onClick={() => void handleSubmit(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{submitting ? 'Saving…' : 'Save & continue planning'}</span>
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        {error && (
          <div className="rounded-xl border border-danger-border/40 bg-danger-bg px-3.5 py-2.5 text-xs text-danger-fg">
            {error}
          </div>
        )}

        {questions.length === 0 ? (
          <div className="rounded-2xl border border-hairline bg-surface-subtle/50 p-8 text-center text-xs text-fg-secondary">
            No pending clarification questions for this task.
          </div>
        ) : (
          questions.map((q, idx) => {
            const options = (q.options ?? []).map((opt: string) => ({
              value: opt,
              title: opt,
              badge:
                opt === q.defaultOption ? (
                  <StatusPill label="Recommended" tone="info" />
                ) : undefined
            }))

            options.push({
              value: OTHER_SENTINEL,
              title: 'Other (custom directive)',
              badge: undefined
            })

            return (
              <div
                key={q.id}
                className="rounded-2xl border border-hairline bg-canvas p-4 space-y-3"
              >
                <div className="flex items-start gap-2.5">
                  <span className="mt-0.5 inline-flex h-5 min-w-5 items-center justify-center rounded-md bg-attention-bg px-1.5 font-mono text-[11px] font-semibold text-attention-fg">
                    {q.id || `Q${idx + 1}`}
                  </span>
                  <div className="min-w-0 flex-1 space-y-2">
                    <h3 className="text-sm font-semibold text-fg leading-snug">{q.question}</h3>
                    {q.whyCodeCannotAnswer && (
                      <CollapsibleSection triggerLabel="Why we're asking">
                        <p className="rounded-lg border border-hairline bg-surface p-2.5 text-xs text-fg-secondary leading-relaxed">
                          {q.whyCodeCannotAnswer}
                        </p>
                      </CollapsibleSection>
                    )}
                  </div>
                </div>

                <RadioCards
                  ariaLabel={q.question}
                  value={selected[q.id] ?? q.defaultOption ?? ''}
                  onValueChange={(val) =>
                    setSelected((prev) => ({ ...prev, [q.id]: val }))
                  }
                  options={options}
                />

                <input
                  type="text"
                  placeholder="Type a custom answer (automatically selects Other)…"
                  value={otherText[q.id] ?? ''}
                  onChange={(e) => {
                    const text = e.target.value
                    setOtherText((prev) => ({ ...prev, [q.id]: text }))
                    if (text.trim()) {
                      setSelected((prev) => ({ ...prev, [q.id]: OTHER_SENTINEL }))
                    }
                  }}
                  className="h-10 w-full rounded-xl border border-hairline bg-surface px-3.5 text-sm text-fg placeholder:text-fg-muted focus:border-accent focus:outline-none"
                />
              </div>
            )
          })
        )}
      </div>
    </Sheet>
  )
}
