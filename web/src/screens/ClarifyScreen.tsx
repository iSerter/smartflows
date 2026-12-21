import React, { useEffect, useState } from 'react'
import { fetchTaskDetail, submitClarificationsApi } from '../api'

export function ClarifyScreen({
  slug,
  projectId,
  onDone
}: {
  slug: string
  projectId: string
  onDone: () => void
}) {
  const [questions, setQuestions] = useState<any[]>([])
  const [choices, setChoices] = useState<Record<string, string>>({})
  const [customText, setCustomText] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setLoading(true)
    fetchTaskDetail(slug, projectId)
      .then((detail) => {
        const qs = detail.records.clarifications?.questions ?? []
        setQuestions(qs)
        const init: Record<string, string> = {}
        for (const q of qs) {
          init[q.id] = q.answer || q.defaultOption || q.options?.[0] || ''
        }
        setChoices(init)
      })
      .catch((err) => setError(err?.message ?? String(err)))
      .finally(() => setLoading(false))
  }, [slug, projectId])

  const handleSubmit = async (e: React.FormEvent, continuePlan: boolean) => {
    e.preventDefault()
    setSubmitting(true)
    setError(null)
    try {
      const answers: Record<string, string> = {}
      for (const q of questions) {
        const override = (customText[q.id] ?? '').trim()
        answers[q.id] = override || choices[q.id] || q.defaultOption
      }
      await submitClarificationsApi({
        slug,
        projectId,
        answers,
        continuePlan
      })
      onDone()
    } catch (err: any) {
      setError(err?.message ?? String(err))
    } finally {
      setSubmitting(false)
    }
  }

  if (loading) {
    return <div className="p-8 text-sm text-slate-400">Loading Clarify Gate...</div>
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e, true)}
      className="mx-auto max-w-3xl space-y-5"
    >
      <div className="rounded-xl border border-amber-600/50 bg-slate-900/80 p-5">
        <h2 className="text-lg font-bold text-amber-200">
          Clarify Gate — `{slug}`
        </h2>
        <p className="mt-1 text-xs text-slate-400">
          These product/UX/scope ambiguities could not be answered from repository code alone. Defaults are pre-selected; pick an option or enter a custom directive below.
        </p>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-700 bg-rose-950/60 p-3 text-xs text-rose-200">
          {error}
        </div>
      )}

      {questions.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-slate-900/50 p-8 text-center text-sm text-slate-400">
          No pending clarification questions for this task.
        </div>
      ) : (
        questions.map((q) => (
          <div
            key={q.id}
            className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="text-sm font-semibold text-slate-100">
                <code className="mr-2 text-amber-300">{q.id}</code>
                {q.question}
              </div>
            </div>
            <div className="text-xs text-slate-400">
              Why code cannot answer: {q.whyCodeCannotAnswer}
            </div>

            <div className="space-y-2">
              {(q.options ?? []).map((opt: string) => {
                const isDefault = opt === q.defaultOption
                const checked = choices[q.id] === opt && !(customText[q.id] ?? '').trim()
                return (
                  <label
                    key={opt}
                    className={`flex cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2 text-xs transition ${
                      checked
                        ? 'border-indigo-500 bg-indigo-950/60 text-indigo-100'
                        : 'border-slate-800 bg-slate-950 text-slate-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name={`clar-${q.id}`}
                      checked={checked}
                      onChange={() => {
                        setChoices((prev) => ({ ...prev, [q.id]: opt }))
                        setCustomText((prev) => ({ ...prev, [q.id]: '' }))
                      }}
                    />
                    <span>{opt}</span>
                    {isDefault && (
                      <span className="ml-auto rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-400">
                        default
                      </span>
                    )}
                  </label>
                )
              })}
            </div>

            <div>
              <input
                type="text"
                placeholder="Or enter free-text override..."
                value={customText[q.id] ?? ''}
                onChange={(e) =>
                  setCustomText((prev) => ({ ...prev, [q.id]: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-100"
              />
            </div>
          </div>
        ))
      )}

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onDone}
          className="rounded-lg border border-slate-700 px-4 py-2 text-xs text-slate-300"
        >
          Back
        </button>
        <button
          type="button"
          disabled={submitting || questions.length === 0}
          onClick={(e) => void handleSubmit(e, false)}
          className="rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-medium text-slate-200"
        >
          Save Answers Only
        </button>
        <button
          type="submit"
          disabled={submitting || questions.length === 0}
          className="rounded-lg bg-indigo-600 px-5 py-2 text-xs font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
        >
          Submit &amp; Continue Blind Planning
        </button>
      </div>
    </form>
  )
}
