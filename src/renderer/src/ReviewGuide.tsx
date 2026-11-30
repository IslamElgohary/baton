import { useEffect, useMemo, useState } from 'react'
import { parseUnifiedDiff, sliceDiffForStep, unclaimedDiffFiles } from '../../shared/reviewGuide'
import type { ReviewComment, ReviewGuideData, ReviewGuideStep } from '../../shared/types'
import { call } from './api'
import { DiffView } from './DiffView'
import { Markdown } from './Markdown'

function severityBadge(severity?: ReviewComment['severity']) {
  if (severity === 'issue') return 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300'
  if (severity === 'warning') return 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
  return 'bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300'
}

export function ReviewGuide({ taskId, artifactsCount }: { taskId: number; artifactsCount: number }) {
  const [data, setData] = useState<ReviewGuideData | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const [commentBody, setCommentBody] = useState('')
  const [commentFile, setCommentFile] = useState('')
  const [commentLine, setCommentLine] = useState('')
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    call('getReviewGuide', taskId).then((res) => {
      if (!cancelled) {
        setData(res)
        setActiveIndex(0)
      }
    }).catch(() => {
      if (!cancelled) setData(null)
    })
    return () => { cancelled = true }
  }, [taskId, artifactsCount])

  const parsedDiff = useMemo(() => (data?.diff ? parseUnifiedDiff(data.diff) : []), [data?.diff])

  const steps: ReviewGuideStep[] = useMemo(() => {
    if (!data?.guide) return []
    const unclaimed = unclaimedDiffFiles(parsedDiff, data.guide.steps)
    if (unclaimed.length === 0) return data.guide.steps
    return [
      ...data.guide.steps,
      {
        id: 'other-changes',
        title: 'Other changes',
        description: 'Changed files not covered by the steps above.',
        files: unclaimed.map((u) => u.file),
        comments: [],
      },
    ]
  }, [data?.guide, parsedDiff])

  if (!data?.guide || steps.length === 0) return null

  const safeIndex = Math.min(activeIndex, steps.length - 1)
  const activeStep = steps[safeIndex]
  const stepDiff = sliceDiffForStep(parsedDiff, activeStep)
  const userComments = data.comments.filter((c) => c.stepId === activeStep.id)
  const allComments = [...activeStep.comments, ...userComments]

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!commentBody.trim() || saving) return
    setSaving(true)
    try {
      const lineNum = commentLine.trim() ? Number(commentLine.trim()) : undefined
      const created = await call(
        'addReviewComment',
        taskId,
        activeStep.id,
        commentBody.trim(),
        commentFile.trim() || undefined,
        lineNum && Number.isFinite(lineNum) ? lineNum : undefined,
      )
      setData((prev) =>
        prev
          ? {
              ...prev,
              comments: [
                ...prev.comments,
                {
                  id: created.id,
                  author: 'user',
                  stepId: created.step_id,
                  file: created.file ?? undefined,
                  line: created.line ?? undefined,
                  body: created.body,
                  createdAt: created.created_at,
                },
              ],
            }
          : prev,
      )
      setCommentBody('')
      setCommentFile('')
      setCommentLine('')
    } finally {
      setSaving(false)
    }
  }

  const handleDeleteComment = async (commentId: string) => {
    await call('deleteReviewComment', commentId)
    setData((prev) =>
      prev ? { ...prev, comments: prev.comments.filter((c) => c.id !== commentId) } : prev,
    )
  }

  return (
    <div className="mb-4 rounded border border-neutral-200 bg-white p-3 dark:border-neutral-800 dark:bg-neutral-900/60">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-200 pb-2 dark:border-neutral-800">
        <div>
          <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500">
            Review Guide · Step {safeIndex + 1} / {steps.length}
          </h3>
          {data.guide.summary && (
            <p className="mt-0.5 text-xs text-neutral-600 dark:text-neutral-400">{data.guide.summary}</p>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={safeIndex === 0}
            onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
            className="rounded border border-neutral-200 px-2 py-1 text-xs disabled:opacity-40 dark:border-neutral-700"
          >
            Previous
          </button>
          <button
            type="button"
            disabled={safeIndex >= steps.length - 1}
            onClick={() => setActiveIndex((i) => Math.min(steps.length - 1, i + 1))}
            className="rounded border border-neutral-200 px-2 py-1 text-xs disabled:opacity-40 dark:border-neutral-700"
          >
            Next
          </button>
        </div>
      </div>

      <div className="mt-2.5 flex flex-wrap gap-1.5">
        {steps.map((step, idx) => {
          const count = step.comments.length + data.comments.filter((c) => c.stepId === step.id).length
          const active = idx === safeIndex
          return (
            <button
              key={step.id}
              type="button"
              onClick={() => setActiveIndex(idx)}
              className={`flex items-center gap-1.5 rounded px-2 py-1 text-xs transition ${
                active
                  ? 'bg-neutral-900 text-white dark:bg-neutral-100 dark:text-neutral-900'
                  : 'bg-neutral-100 text-neutral-700 hover:bg-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:hover:bg-neutral-700'
              }`}
            >
              <span>
                {idx + 1}. {step.title}
              </span>
              {count > 0 && (
                <span
                  className={`rounded-full px-1.5 text-[10px] ${
                    active ? 'bg-white/20 text-white dark:bg-black/20 dark:text-black' : 'bg-neutral-200 dark:bg-neutral-700'
                  }`}
                >
                  {count}
                </span>
              )}
            </button>
          )
        })}
      </div>

      <div className="mt-3 space-y-3">
        <div>
          <h4 className="text-sm font-semibold">{activeStep.title}</h4>
          {activeStep.description && (
            <div className="mt-1 text-xs text-neutral-700 dark:text-neutral-300">
              <Markdown text={activeStep.description} />
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-medium text-neutral-500">Related Diff</div>
          {stepDiff ? (
            <DiffView diff={stepDiff} maxHeight="max-h-80" />
          ) : (
            <p className="mt-1 text-xs text-neutral-500">No diff hunks for this step.</p>
          )}
        </div>

        <div>
          <div className="text-xs font-medium text-neutral-500">Comments ({allComments.length})</div>
          {allComments.length > 0 && (
            <div className="mt-1.5 space-y-1.5">
              {allComments.map((c) => (
                <div
                  key={c.id}
                  className="rounded border border-neutral-200 bg-neutral-50 p-2 text-xs dark:border-neutral-800 dark:bg-neutral-950"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="font-medium">{c.author === 'agent' ? 'Agent' : 'You'}</span>
                      {c.author === 'agent' && c.severity && (
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${severityBadge(c.severity)}`}>
                          {c.severity}
                        </span>
                      )}
                      {c.file && (
                        <span className="font-mono text-[11px] text-neutral-500">
                          {c.file}
                          {c.line ? `:${c.line}` : ''}
                        </span>
                      )}
                    </div>
                    {c.author === 'user' && (
                      <button
                        type="button"
                        onClick={() => handleDeleteComment(c.id)}
                        className="text-[11px] text-neutral-400 hover:text-red-600"
                      >
                        Delete
                      </button>
                    )}
                  </div>
                  <p className="mt-1 whitespace-pre-wrap text-neutral-700 dark:text-neutral-300">{c.body}</p>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleAddComment} className="mt-2 space-y-1.5">
            <div className="flex gap-1.5">
              <input
                type="text"
                value={commentFile}
                onChange={(e) => setCommentFile(e.target.value)}
                placeholder="File (optional)"
                className="w-1/2 rounded border border-neutral-200 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
              />
              <input
                type="number"
                value={commentLine}
                onChange={(e) => setCommentLine(e.target.value)}
                placeholder="Line (optional)"
                className="w-1/4 rounded border border-neutral-200 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
              />
            </div>
            <div className="flex gap-1.5">
              <input
                type="text"
                value={commentBody}
                onChange={(e) => setCommentBody(e.target.value)}
                placeholder="Add a comment on this step..."
                className="flex-1 rounded border border-neutral-200 bg-white px-2 py-1 text-xs dark:border-neutral-700 dark:bg-neutral-900"
              />
              <button
                type="submit"
                disabled={!commentBody.trim() || saving}
                className="rounded bg-neutral-900 px-2.5 py-1 text-xs font-medium text-white disabled:opacity-40 dark:bg-neutral-100 dark:text-neutral-900"
              >
                Add
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  )
}
