import { Fragment, useEffect, useMemo, useState, type CSSProperties } from 'react'
import {
  anchorComments,
  inlineDiffSpans,
  toSplitRows,
  type DiffHunk,
  type DiffLine,
  type FileStatus,
  type InlineSpan,
  type ParsedFileDiff
} from '../../shared/diff'
import type { CommentSeverity, ReviewGuideComment } from '../../shared/reviewGuide'
import {
  detectLanguage,
  ensureLanguageLoaded,
  highlightBlockSync,
  isLanguageReady,
  mergeTokensAndSpans,
  type HighlightToken
} from './highlight'
import { Markdown } from './Markdown'

export type DiffLayout = 'unified' | 'split'

export function fileCardDomId(filePath: string): string {
  return `diff-file-${filePath.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

const STATUS_META: Record<FileStatus, { label: string; title: string; cls: string }> = {
  modified: {
    label: 'M',
    title: 'Modified',
    cls: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
  },
  added: {
    label: 'A',
    title: 'Added',
    cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
  },
  deleted: {
    label: 'D',
    title: 'Deleted',
    cls: 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
  },
  renamed: {
    label: 'R',
    title: 'Renamed',
    cls: 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
  }
}

const SEVERITY_STYLE: Record<
  CommentSeverity,
  { icon: string; label: string; box: string; badge: string }
> = {
  error: {
    icon: '✕',
    label: 'Issue',
    box: 'border-rose-300 bg-rose-50/95 text-rose-950 dark:border-rose-800/80 dark:bg-rose-950/50 dark:text-rose-100',
    badge: 'bg-rose-200/80 text-rose-900 dark:bg-rose-900/80 dark:text-rose-200'
  },
  warning: {
    icon: '⚠',
    label: 'Warning',
    box: 'border-amber-300 bg-amber-50/95 text-amber-950 dark:border-amber-800/80 dark:bg-amber-950/50 dark:text-amber-100',
    badge: 'bg-amber-200/80 text-amber-900 dark:bg-amber-900/80 dark:text-amber-200'
  },
  info: {
    icon: 'ℹ',
    label: 'Note',
    box: 'border-indigo-200 bg-indigo-50/85 text-neutral-900 dark:border-indigo-800/80 dark:bg-indigo-950/45 dark:text-neutral-100',
    badge: 'bg-indigo-200/75 text-indigo-900 dark:bg-indigo-900/80 dark:text-indigo-200'
  }
}

export function CommentCallout({ comment }: { comment: ReviewGuideComment }) {
  const s = SEVERITY_STYLE[comment.severity]
  const lineRange =
    comment.endLine && comment.endLine > comment.line
      ? `Lines ${comment.line}–${comment.endLine}`
      : `Line ${comment.line}`

  return (
    <div className={`my-1.5 rounded-md border px-3 py-2 font-sans text-xs whitespace-normal shadow-2xs ${s.box}`}>
      <div className="mb-1 flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${s.badge}`}>
          <span aria-hidden="true">{s.icon}</span>
          {s.label}
        </span>
        <span className="font-mono text-[11px] opacity-75">{lineRange}</span>
        {comment.author && (
          <span className="rounded bg-black/5 px-1.5 py-0.5 text-[11px] font-medium dark:bg-white/10">
            @{comment.author}
          </span>
        )}
      </div>
      <Markdown text={comment.body} className="text-xs leading-relaxed" />
    </div>
  )
}

function splitDirAndBase(path: string): { dir: string; base: string } {
  const idx = path.lastIndexOf('/')
  if (idx < 0) return { dir: '', base: path }
  return { dir: path.slice(0, idx + 1), base: path.slice(idx + 1) }
}

function buildUnifiedInlineSpans(lines: readonly DiffLine[]): Map<DiffLine, InlineSpan[]> {
  const map = new Map<DiffLine, InlineSpan[]>()
  let i = 0
  while (i < lines.length) {
    if (lines[i].kind === 'context') {
      i++
      continue
    }
    const dels: DiffLine[] = []
    const adds: DiffLine[] = []
    while (i < lines.length && lines[i].kind === 'del') dels.push(lines[i++])
    while (i < lines.length && lines[i].kind === 'add') adds.push(lines[i++])
    const pairs = Math.min(dels.length, adds.length)
    for (let k = 0; k < pairs; k++) {
      const spans = inlineDiffSpans(dels[k].content, adds[k].content)
      map.set(dels[k], spans.left)
      map.set(adds[k], spans.right)
    }
  }
  return map
}

function CodeLine({
  line,
  tokens,
  inlineSpans
}: {
  line: DiffLine
  tokens?: readonly HighlightToken[]
  inlineSpans?: readonly InlineSpan[]
}) {
  const segments = mergeTokensAndSpans(tokens, line.content, inlineSpans)
  const changedCls =
    line.kind === 'add'
      ? 'rounded-[2px] bg-emerald-300/50 dark:bg-emerald-500/30'
      : line.kind === 'del'
        ? 'rounded-[2px] bg-rose-300/50 dark:bg-rose-500/30'
        : ''

  return (
    <>
      {segments.length === 0 ? (
        ' '
      ) : (
        segments.map((seg, i) => {
          const hasColor = Boolean(seg.light || seg.dark)
          const style = hasColor
            ? ({
                ...(seg.light ? { '--shiki-light': seg.light } : {}),
                ...(seg.dark ? { '--shiki-dark': seg.dark } : {})
              } as CSSProperties)
            : undefined
          const cls = [hasColor ? 'shiki-token' : '', seg.changed ? changedCls : ''].filter(Boolean).join(' ')
          return cls || style ? (
            <span key={i} className={cls || undefined} style={style}>
              {seg.text}
            </span>
          ) : (
            <Fragment key={i}>{seg.text}</Fragment>
          )
        })
      )}
      {line.noNewline && (
        <span className="ml-2 select-none rounded bg-neutral-200/80 px-1 py-0.5 font-sans text-[10px] text-neutral-600 dark:bg-neutral-800 dark:text-neutral-400">
          no newline at EOF
        </span>
      )}
    </>
  )
}

function tokenizeHunkLines(langPath: string, hunk: DiffHunk, readyTick: number): Map<DiffLine, HighlightToken[]> {
  void readyTick
  const map = new Map<DiffLine, HighlightToken[]>()
  const lang = detectLanguage(langPath)
  if (!lang || !isLanguageReady(lang)) return map

  // Tokenize old-side and new-side streams separately so deleted lines don't corrupt multi-line state of added lines
  const oldLines = hunk.lines.filter((l) => l.kind !== 'add')
  const newLines = hunk.lines.filter((l) => l.kind !== 'del')

  const oldTokens = highlightBlockSync(lang, oldLines.map((l) => l.content))
  if (oldTokens) {
    oldLines.forEach((line, idx) => {
      if (oldTokens[idx]) map.set(line, oldTokens[idx])
    })
  }

  const newTokens = highlightBlockSync(lang, newLines.map((l) => l.content))
  if (newTokens) {
    newLines.forEach((line, idx) => {
      if (newTokens[idx]) map.set(line, newTokens[idx])
    })
  }

  return map
}

function UnifiedHunkSection({
  filePath,
  hunk,
  highlightedLines,
  commentsByLine,
  readyTick
}: {
  filePath: string
  hunk: DiffHunk
  highlightedLines: ReadonlySet<DiffLine>
  commentsByLine: ReadonlyMap<DiffLine, ReviewGuideComment[]>
  readyTick: number
}) {
  const tokenMap = useMemo(() => tokenizeHunkLines(filePath, hunk, readyTick), [filePath, hunk, readyTick])
  const inlineSpansMap = useMemo(() => buildUnifiedInlineSpans(hunk.lines), [hunk.lines])

  return (
    <>
      <tr className="border-y border-neutral-200/80 bg-indigo-50/50 text-[11px] text-indigo-700 dark:border-neutral-800 dark:bg-indigo-950/25 dark:text-indigo-300">
        <td colSpan={3} className="w-28 select-none px-2 py-1 text-right font-mono opacity-75">
          @@
        </td>
        <td className="px-3 py-1 font-mono whitespace-pre">
          {hunk.header}
        </td>
      </tr>
      {hunk.lines.map((line, idx) => {
        const highlighted = highlightedLines.has(line)
        const lineComments = commentsByLine.get(line)
        const rowBg =
          line.kind === 'add'
            ? 'bg-emerald-50/80 dark:bg-emerald-950/30'
            : line.kind === 'del'
              ? 'bg-rose-50/80 dark:bg-rose-950/30'
              : highlighted
                ? 'bg-indigo-50/45 dark:bg-indigo-950/20'
                : 'bg-white dark:bg-neutral-900'
        const gutterBg =
          line.kind === 'add'
            ? 'bg-emerald-100/70 text-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300/70'
            : line.kind === 'del'
              ? 'bg-rose-100/70 text-rose-800/80 dark:bg-rose-950/60 dark:text-rose-300/70'
              : highlighted
                ? 'bg-indigo-100/50 text-indigo-700 dark:bg-indigo-950/45 dark:text-indigo-300'
                : 'bg-neutral-50 text-neutral-400 dark:bg-neutral-950/60 dark:text-neutral-500'
        const marker = line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '
        const markerColor =
          line.kind === 'add'
            ? 'text-emerald-700 dark:text-emerald-400'
            : line.kind === 'del'
              ? 'text-rose-700 dark:text-rose-400'
              : 'text-neutral-400'

        return (
          <Fragment key={idx}>
            <tr className={`${rowBg} leading-5`}>
              <td
                className={`w-12 select-none border-r border-neutral-200/70 px-2 text-right font-mono text-[11px] dark:border-neutral-800/80 ${gutterBg} ${highlighted ? 'border-l-[3px] border-l-indigo-500' : ''}`}
              >
                {line.oldLine ?? ''}
              </td>
              <td
                className={`w-12 select-none border-r border-neutral-200/70 px-2 text-right font-mono text-[11px] dark:border-neutral-800/80 ${gutterBg}`}
              >
                {line.newLine ?? ''}
              </td>
              <td className={`w-6 select-none text-center font-mono text-xs ${markerColor}`}>
                {marker}
              </td>
              <td className="px-2 font-mono text-xs whitespace-pre text-neutral-900 dark:text-neutral-100">
                <CodeLine line={line} tokens={tokenMap.get(line)} inlineSpans={inlineSpansMap.get(line)} />
              </td>
            </tr>
            {lineComments && lineComments.length > 0 && (
              <tr className="bg-neutral-50/70 dark:bg-neutral-950/60">
                <td colSpan={4} className="border-y border-neutral-200/70 px-4 py-1 dark:border-neutral-800">
                  {lineComments.map((c) => (
                    <CommentCallout key={c.id} comment={c} />
                  ))}
                </td>
              </tr>
            )}
          </Fragment>
        )
      })}
    </>
  )
}

function SplitHunkSection({
  filePath,
  hunk,
  highlightedLines,
  commentsByLine,
  readyTick
}: {
  filePath: string
  hunk: DiffHunk
  highlightedLines: ReadonlySet<DiffLine>
  commentsByLine: ReadonlyMap<DiffLine, ReviewGuideComment[]>
  readyTick: number
}) {
  const tokenMap = useMemo(() => tokenizeHunkLines(filePath, hunk, readyTick), [filePath, hunk, readyTick])
  const rows = useMemo(() => toSplitRows(hunk.lines), [hunk.lines])

  return (
    <>
      <tr className="border-y border-neutral-200/80 bg-indigo-50/50 text-[11px] text-indigo-700 dark:border-neutral-800 dark:bg-indigo-950/25 dark:text-indigo-300">
        <td colSpan={6} className="px-3 py-1 font-mono whitespace-pre">
          {hunk.header}
        </td>
      </tr>
      {rows.map((row, idx) => {
        const leftHi = row.left ? highlightedLines.has(row.left) : false
        const rightHi = row.right ? highlightedLines.has(row.right) : false

        const isSharedContext = row.left !== null && row.left === row.right
        const sharedComments = isSharedContext ? commentsByLine.get(row.left!) : undefined
        const leftComments = !isSharedContext && row.left ? commentsByLine.get(row.left) : undefined
        const rightComments = !isSharedContext && row.right ? commentsByLine.get(row.right) : undefined

        const leftBg = !row.left
          ? 'bg-neutral-100/70 dark:bg-neutral-950/70'
          : row.left.kind === 'del'
            ? 'bg-rose-50/80 dark:bg-rose-950/30'
            : leftHi
              ? 'bg-indigo-50/45 dark:bg-indigo-950/20'
              : 'bg-white dark:bg-neutral-900'

        const rightBg = !row.right
          ? 'bg-neutral-100/70 dark:bg-neutral-950/70'
          : row.right.kind === 'add'
            ? 'bg-emerald-50/80 dark:bg-emerald-950/30'
            : rightHi
              ? 'bg-indigo-50/45 dark:bg-indigo-950/20'
              : 'bg-white dark:bg-neutral-900'

        const leftGutter = !row.left
          ? 'bg-neutral-100/80 dark:bg-neutral-950/80'
          : row.left.kind === 'del'
            ? 'bg-rose-100/70 text-rose-800/80 dark:bg-rose-950/60 dark:text-rose-300/70'
            : leftHi
              ? 'bg-indigo-100/50 text-indigo-700 dark:bg-indigo-950/45 dark:text-indigo-300'
              : 'bg-neutral-50 text-neutral-400 dark:bg-neutral-950/60 dark:text-neutral-500'

        const rightGutter = !row.right
          ? 'bg-neutral-100/80 dark:bg-neutral-950/80'
          : row.right.kind === 'add'
            ? 'bg-emerald-100/70 text-emerald-800/80 dark:bg-emerald-950/60 dark:text-emerald-300/70'
            : rightHi
              ? 'bg-indigo-100/50 text-indigo-700 dark:bg-indigo-950/45 dark:text-indigo-300'
              : 'bg-neutral-50 text-neutral-400 dark:bg-neutral-950/60 dark:text-neutral-500'

        return (
          <Fragment key={idx}>
            <tr className="leading-5">
              {/* Left (old) side */}
              <td
                className={`w-11 select-none border-r border-neutral-200/70 px-1.5 text-right font-mono text-[11px] dark:border-neutral-800/80 ${leftGutter} ${leftHi ? 'border-l-[3px] border-l-indigo-500' : ''}`}
              >
                {row.left?.oldLine ?? ''}
              </td>
              <td className={`w-5 select-none text-center font-mono text-xs ${leftBg} ${row.left?.kind === 'del' ? 'text-rose-700 dark:text-rose-400' : 'text-neutral-400'}`}>
                {row.left ? (row.left.kind === 'del' ? '-' : ' ') : ''}
              </td>
              <td className={`overflow-x-auto border-r border-neutral-200 px-2 font-mono text-xs whitespace-pre text-neutral-900 dark:border-neutral-800 dark:text-neutral-100 ${leftBg}`}>
                {row.left ? (
                  <CodeLine line={row.left} tokens={tokenMap.get(row.left)} inlineSpans={row.leftSpans} />
                ) : (
                  ' '
                )}
              </td>

              {/* Right (new) side */}
              <td
                className={`w-11 select-none border-r border-neutral-200/70 px-1.5 text-right font-mono text-[11px] dark:border-neutral-800/80 ${rightGutter} ${rightHi ? 'border-l-[3px] border-l-indigo-500' : ''}`}
              >
                {row.right?.newLine ?? ''}
              </td>
              <td className={`w-5 select-none text-center font-mono text-xs ${rightBg} ${row.right?.kind === 'add' ? 'text-emerald-700 dark:text-emerald-400' : 'text-neutral-400'}`}>
                {row.right ? (row.right.kind === 'add' ? '+' : ' ') : ''}
              </td>
              <td className={`overflow-x-auto px-2 font-mono text-xs whitespace-pre text-neutral-900 dark:text-neutral-100 ${rightBg}`}>
                {row.right ? (
                  <CodeLine line={row.right} tokens={tokenMap.get(row.right)} inlineSpans={row.rightSpans} />
                ) : (
                  ' '
                )}
              </td>
            </tr>

            {sharedComments && sharedComments.length > 0 && (
              <tr className="bg-neutral-50/70 dark:bg-neutral-950/60">
                <td colSpan={6} className="border-y border-neutral-200/70 px-4 py-1 dark:border-neutral-800">
                  {sharedComments.map((c) => (
                    <CommentCallout key={c.id} comment={c} />
                  ))}
                </td>
              </tr>
            )}

            {((leftComments && leftComments.length > 0) || (rightComments && rightComments.length > 0)) && (
              <tr className="bg-neutral-50/70 dark:bg-neutral-950/60">
                <td colSpan={3} className="border-y border-r border-neutral-200/70 px-3 py-1 align-top dark:border-neutral-800">
                  {leftComments?.map((c) => (
                    <CommentCallout key={c.id} comment={c} />
                  ))}
                </td>
                <td colSpan={3} className="border-y border-neutral-200/70 px-3 py-1 align-top dark:border-neutral-800">
                  {rightComments?.map((c) => (
                    <CommentCallout key={c.id} comment={c} />
                  ))}
                </td>
              </tr>
            )}
          </Fragment>
        )
      })}
    </>
  )
}

export interface FileDiffCardProps {
  file: string
  fileDiff: ParsedFileDiff | null
  visibleHunks: readonly DiffHunk[]
  hiddenHunkCount: number
  highlightedLines: ReadonlySet<DiffLine>
  comments: readonly ReviewGuideComment[]
  layout: DiffLayout
  defaultCollapsed?: boolean
  viewed: boolean
  onToggleViewed: () => void
}

export function FileDiffCard({
  file,
  fileDiff,
  visibleHunks,
  hiddenHunkCount,
  highlightedLines,
  comments,
  layout,
  defaultCollapsed = false,
  viewed,
  onToggleViewed
}: FileDiffCardProps) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed)
  const [showAllHunks, setShowAllHunks] = useState(false)
  const [readyTick, setReadyTick] = useState(0)

  useEffect(() => {
    setCollapsed(defaultCollapsed)
    setShowAllHunks(false)
  }, [file, defaultCollapsed])

  useEffect(() => {
    const lang = detectLanguage(file)
    if (!lang || isLanguageReady(lang)) return
    let cancelled = false
    ensureLanguageLoaded(lang).then(() => {
      if (!cancelled) setReadyTick((n) => n + 1)
    }).catch(() => {})
    return () => {
      cancelled = true
    }
  }, [file])

  const displayedHunks = showAllHunks && fileDiff ? fileDiff.hunks : visibleHunks
  const { byLine, unanchored } = useMemo(
    () => anchorComments(displayedHunks, comments),
    [displayedHunks, comments]
  )

  const statusMeta = fileDiff ? STATUS_META[fileDiff.status] : null
  const { dir, base } = splitDirAndBase(file)
  const warningCount = comments.filter((c) => c.severity === 'warning' || c.severity === 'error').length

  return (
    <section
      id={fileCardDomId(file)}
      className="overflow-hidden rounded-lg border border-neutral-200 bg-white shadow-2xs dark:border-neutral-800 dark:bg-neutral-900"
    >
      <header className="sticky top-0 z-10 flex flex-wrap items-center gap-2 border-b border-neutral-200 bg-neutral-100/95 px-3 py-2 backdrop-blur-xs dark:border-neutral-800 dark:bg-neutral-900/95">
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? `Expand ${file}` : `Collapse ${file}`}
          className="rounded px-1.5 py-0.5 text-xs text-neutral-500 hover:bg-neutral-200 hover:text-neutral-900 dark:hover:bg-neutral-800 dark:hover:text-neutral-100"
        >
          {collapsed ? '▸' : '▾'}
        </button>

        {statusMeta && (
          <span
            title={statusMeta.title}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${statusMeta.cls}`}
          >
            {statusMeta.label}
          </span>
        )}

        <div className="min-w-0 flex-1 truncate font-mono text-xs" title={file}>
          {dir && <span className="text-neutral-500 dark:text-neutral-400">{dir}</span>}
          <span className="font-semibold text-neutral-900 dark:text-neutral-100">{base}</span>
          {fileDiff?.status === 'renamed' && fileDiff.oldPath && fileDiff.oldPath !== fileDiff.newPath && (
            <span className="ml-2 text-[11px] text-neutral-500">← {fileDiff.oldPath}</span>
          )}
        </div>

        {fileDiff && !fileDiff.binary && (
          <span className="flex items-center gap-1.5 font-mono text-xs">
            <span className="text-emerald-600 dark:text-emerald-400">+{fileDiff.additions}</span>
            <span className="text-rose-600 dark:text-rose-400">-{fileDiff.deletions}</span>
          </span>
        )}

        {comments.length > 0 && (
          <span
            className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
              warningCount > 0
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                : 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300'
            }`}
          >
            {warningCount > 0 ? `⚠ ${warningCount}` : `💬 ${comments.length}`}
          </span>
        )}

        {hiddenHunkCount > 0 && (
          <button
            type="button"
            onClick={() => {
              setShowAllHunks((s) => !s)
              if (collapsed) setCollapsed(false)
            }}
            className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-xs font-medium text-indigo-700 hover:bg-indigo-100 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 dark:hover:bg-indigo-900/60"
          >
            {showAllHunks ? 'Focus step hunks' : `Show ${hiddenHunkCount} other hunk${hiddenHunkCount === 1 ? '' : 's'}`}
          </button>
        )}

        <label className="ml-1 flex cursor-pointer select-none items-center gap-1.5 rounded border border-neutral-300 bg-white px-2 py-0.5 text-xs text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-950 dark:text-neutral-300">
          <input
            type="checkbox"
            checked={viewed}
            onChange={() => {
              const nextViewed = !viewed
              onToggleViewed()
              if (nextViewed) setCollapsed(true)
            }}
            className="accent-indigo-600"
          />
          Viewed
        </label>
      </header>

      {!collapsed && (
        <div>
          {unanchored.length > 0 && (
            <div className="border-b border-neutral-200 bg-neutral-50/80 px-4 py-2 dark:border-neutral-800 dark:bg-neutral-950/60">
              {unanchored.map((c) => (
                <CommentCallout key={c.id} comment={c} />
              ))}
            </div>
          )}

          {!fileDiff ? (
            <div className="px-4 py-4 text-xs text-neutral-500">
              No diff changes recorded for this file against base.
            </div>
          ) : fileDiff.binary ? (
            <div className="px-4 py-4 text-xs text-neutral-500">
              Binary file changed.
            </div>
          ) : displayedHunks.length === 0 ? (
            <div className="flex items-center justify-between px-4 py-4 text-xs text-neutral-500">
              <span>No hunks match this step’s line range in the current diff view.</span>
              {hiddenHunkCount > 0 && !showAllHunks && (
                <button
                  type="button"
                  onClick={() => setShowAllHunks(true)}
                  className="text-indigo-600 underline dark:text-indigo-400"
                >
                  Show all {hiddenHunkCount} hunk{hiddenHunkCount === 1 ? '' : 's'}
                </button>
              )}
            </div>
          ) : layout === 'unified' ? (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse">
                <tbody>
                  {displayedHunks.map((hunk, i) => (
                    <UnifiedHunkSection
                      key={i}
                      filePath={file}
                      hunk={hunk}
                      highlightedLines={highlightedLines}
                      commentsByLine={byLine}
                      readyTick={readyTick}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] table-fixed border-collapse">
                <colgroup>
                  <col className="w-11" />
                  <col className="w-5" />
                  <col />
                  <col className="w-11" />
                  <col className="w-5" />
                  <col />
                </colgroup>
                <tbody>
                  {displayedHunks.map((hunk, i) => (
                    <SplitHunkSection
                      key={i}
                      filePath={file}
                      hunk={hunk}
                      highlightedLines={highlightedLines}
                      commentsByLine={byLine}
                      readyTick={readyTick}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  )
}

export interface DiffViewerEntry {
  file: string
  fileDiff: ParsedFileDiff | null
  visibleHunks: readonly DiffHunk[]
  hiddenHunkCount: number
  highlightedLines: ReadonlySet<DiffLine>
  comments: readonly ReviewGuideComment[]
  defaultCollapsed?: boolean
}

export function DiffViewer({
  entries,
  layout,
  viewedFiles,
  onToggleViewed
}: {
  entries: readonly DiffViewerEntry[]
  layout: DiffLayout
  viewedFiles: ReadonlySet<string>
  onToggleViewed: (file: string) => void
}) {
  if (entries.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-neutral-300 bg-white/60 p-6 text-center text-sm text-neutral-500 dark:border-neutral-800 dark:bg-neutral-900/40">
        No changed files to display for this view.
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-4">
      {entries.map((entry) => (
        <FileDiffCard
          key={entry.file}
          file={entry.file}
          fileDiff={entry.fileDiff}
          visibleHunks={entry.visibleHunks}
          hiddenHunkCount={entry.hiddenHunkCount}
          highlightedLines={entry.highlightedLines}
          comments={entry.comments}
          layout={layout}
          defaultCollapsed={entry.defaultCollapsed}
          viewed={viewedFiles.has(entry.file)}
          onToggleViewed={() => onToggleViewed(entry.file)}
        />
      ))}
    </div>
  )
}
