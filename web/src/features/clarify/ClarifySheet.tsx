import { Sparkles } from 'lucide-react'
import React from 'react'
import { submitClarificationsApi, type FullTaskDetail } from '../../api'
import { useForm } from '../../model/formDefaults'
import { useTaskAction } from '../../state/actions'
import { Button, CollapsibleSection, RadioCards, Sheet, StatusPill, pushToast } from '../../ui'

const OTHER_SENTINEL = '__sf_other__'

interface Answer {
  choice: string
  other: string
}

function defaultAnswer(q: any): Answer {
  const existing = q.answer?.trim()
  return existing && !(q.options ?? []).includes(existing)
    ? { choice: OTHER_SENTINEL, other: existing }
    : { choice: existing || q.defaultOption || q.options?.[0] || '', other: '' }
}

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
  // By question, so that a new question adds a field and keeps the answers to the others.
  const [answers, change] = useForm<Record<string, Answer>>(
    open,
    Object.fromEntries(questions.map((q) => [q.id, defaultAnswer(q)])),
    {}
  )
  const { run, isBusy } = useTaskAction()
  const submitting = isBusy(projectId, slug)

  const handleSubmit = (continuePlan: boolean) => {
    if (!detail) return
    const texts = Object.fromEntries(
      questions.map((q) => {
        const { choice, other } = answers[q.id]!
        if (choice !== OTHER_SENTINEL) return [q.id, choice]
        return [q.id, other.trim() || q.defaultOption || q.options?.[0] || '']
      })
    )
    void run({
      projectId,
      slug,
      action: 'clarify',
      payload: { continuePlan },
      token: detail.activity.token,
      failure: 'Could not save the answers',
      send: (expectedActivity) =>
        submitClarificationsApi({ slug, projectId, answers: texts, continuePlan, expectedActivity }),
      onAccepted: () => {
        pushToast({
          title: continuePlan ? 'Answers saved — planning resumed' : 'Answers saved',
          description: continuePlan
            ? 'Blind plan proposals and cross-reviews are now streaming.'
            : 'Clarification answers saved without launching agents.',
          tone: continuePlan ? 'info' : 'success'
        })
        onOpenChange(false)
        onSubmitted(continuePlan)
      }
    })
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
            onClick={() => handleSubmit(false)}
          >
            Save only
          </Button>
          <Button
            variant="primary"
            disabled={submitting || questions.length === 0}
            onClick={() => handleSubmit(true)}
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{submitting ? 'Saving…' : 'Save & continue planning'}</span>
          </Button>
        </>
      }
    >
      <div className="space-y-5">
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
                  value={answers[q.id]!.choice}
                  onValueChange={(choice) =>
                    change({ [q.id]: { ...answers[q.id]!, choice } })
                  }
                  options={options}
                />

                <input
                  type="text"
                  placeholder="Type a custom answer (automatically selects Other)…"
                  value={answers[q.id]!.other}
                  onChange={(e) => {
                    const other = e.target.value
                    const choice = other.trim() ? OTHER_SENTINEL : answers[q.id]!.choice
                    change({ [q.id]: { choice, other } })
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
