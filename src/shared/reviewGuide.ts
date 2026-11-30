import type { ReviewComment, ReviewGuide, ReviewGuideHunkRef, ReviewGuideStep } from './types'

export interface ParsedDiffHunk {
  header: string
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: string[]
  raw: string
}

export interface ParsedDiffFile {
  file: string
  oldPath: string
  newPath: string
  headerLines: string[]
  hunks: ParsedDiffHunk[]
  raw: string
}

/**
 * Parse a `review-guide.json` artifact string (raw JSON or fenced ```json block).
 * Returns null if the input cannot be parsed into a valid ReviewGuide.
 */
export function parseReviewGuide(raw: string): ReviewGuide | null {
  const trimmed = raw.trim()
  if (!trimmed) return null

  const fenced = trimmed.match(/```(?:json)?\s*\n([\s\S]*?)```/)
  const jsonText = fenced ? fenced[1].trim() : trimmed

  let parsed: unknown
  try {
    parsed = JSON.parse(jsonText)
  } catch {
    return null
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const obj = parsed as Record<string, unknown>
  if (!Array.isArray(obj.steps)) return null

  const steps: ReviewGuideStep[] = []
  for (let i = 0; i < obj.steps.length; i++) {
    const rawStep = obj.steps[i]
    if (!rawStep || typeof rawStep !== 'object' || Array.isArray(rawStep)) continue
    const s = rawStep as Record<string, unknown>
    const title = typeof s.title === 'string' ? s.title.trim() : ''
    const description = typeof s.description === 'string' ? s.description.trim() : ''
    if (!title && !description) continue

    const id = typeof s.id === 'string' && s.id.trim() ? s.id.trim() : `step-${i + 1}`
    const files = Array.isArray(s.files)
      ? s.files.filter((f): f is string => typeof f === 'string' && f.trim().length > 0).map((f) => normalizeDiffPath(f))
      : []

    const hunks: ReviewGuideHunkRef[] | undefined = Array.isArray(s.hunks)
      ? s.hunks
          .filter((h): h is Record<string, unknown> => Boolean(h && typeof h === 'object' && !Array.isArray(h)))
          .filter((h) => typeof h.file === 'string' && h.file.trim().length > 0)
          .map((h) => ({
            file: normalizeDiffPath(h.file as string),
            startLine: typeof h.startLine === 'number' ? h.startLine : undefined,
            endLine: typeof h.endLine === 'number' ? h.endLine : undefined,
          }))
      : undefined

    const comments: ReviewComment[] = Array.isArray(s.comments)
      ? s.comments
          .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object' && !Array.isArray(c)))
          .filter((c) => typeof c.body === 'string' && c.body.trim().length > 0)
          .map((c, ci) => ({
            id: typeof c.id === 'string' && c.id.trim() ? c.id.trim() : `${id}-comment-${ci + 1}`,
            author: c.author === 'user' ? 'user' : 'agent',
            file: typeof c.file === 'string' && c.file.trim() ? normalizeDiffPath(c.file) : undefined,
            line: typeof c.line === 'number' ? c.line : undefined,
            severity: c.severity === 'issue' || c.severity === 'warning' || c.severity === 'info' ? c.severity : 'info',
            body: (c.body as string).trim(),
            createdAt: typeof c.createdAt === 'string' ? c.createdAt : undefined,
            stepId: id,
          }))
      : []

    steps.push({
      id,
      title: title || `Step ${i + 1}`,
      description,
      files,
      ...(hunks && hunks.length > 0 ? { hunks } : {}),
      comments,
    })
  }

  if (steps.length === 0) return null

  return {
    summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : undefined,
    steps,
  }
}

function normalizeDiffPath(p: string): string {
  return p.trim().replace(/^[ab]\//, '')
}

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/**
 * Split a git unified diff into per-file entries with headers and `@@ ... @@` hunks.
 */
export function parseUnifiedDiff(diff: string): ParsedDiffFile[] {
  if (!diff || !diff.trim()) return []

  const lines = diff.split('\n')
  const files: ParsedDiffFile[] = []
  let currentLines: string[] = []

  const flushFile = () => {
    if (currentLines.length === 0) return
    const raw = currentLines.join('\n')
    const firstLine = currentLines[0]
    let oldPath = ''
    let newPath = ''

    const gitMatch = firstLine.match(/^diff --git a\/(.+?) b\/(.+)$/)
    if (gitMatch) {
      oldPath = gitMatch[1]
      newPath = gitMatch[2]
    }

    const headerLines: string[] = []
    const hunks: ParsedDiffHunk[] = []
    let inHunk = false
    let hunkHeader = ''
    let oldStart = 0
    let oldCount = 0
    let newStart = 0
    let newCount = 0
    let hunkLines: string[] = []

    const flushHunk = () => {
      if (!inHunk) return
      hunks.push({
        header: hunkHeader,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: hunkLines,
        raw: [hunkHeader, ...hunkLines].join('\n'),
      })
      inHunk = false
      hunkLines = []
    }

    for (const line of currentLines) {
      if (!inHunk) {
        if (line.startsWith('--- a/')) oldPath = line.slice(6)
        else if (line.startsWith('--- /dev/null')) oldPath = '/dev/null'
        else if (line.startsWith('+++ b/')) newPath = line.slice(6)
        else if (line.startsWith('+++ /dev/null')) newPath = '/dev/null'
      }

      const hm = line.match(HUNK_HEADER_RE)
      if (hm) {
        flushHunk()
        inHunk = true
        hunkHeader = line
        oldStart = Number(hm[1])
        oldCount = hm[2] !== undefined ? Number(hm[2]) : 1
        newStart = Number(hm[3])
        newCount = hm[4] !== undefined ? Number(hm[4]) : 1
        continue
      }

      if (inHunk) hunkLines.push(line)
      else headerLines.push(line)
    }
    flushHunk()

    const file = newPath && newPath !== '/dev/null' ? newPath : oldPath
    files.push({ file, oldPath, newPath, headerLines, hunks, raw })
    currentLines = []
  }

  for (const line of lines) {
    if (line.startsWith('diff --git ') && currentLines.length > 0) {
      flushFile()
    }
    currentLines.push(line)
  }
  flushFile()

  return files
}

function hunkOverlapsRange(hunk: ParsedDiffHunk, startLine?: number, endLine?: number): boolean {
  if (startLine === undefined && endLine === undefined) return true
  const rangeStart = startLine ?? 1
  const rangeEnd = endLine ?? Number.MAX_SAFE_INTEGER

  const hunkNewEnd = hunk.newCount > 0 ? hunk.newStart + hunk.newCount - 1 : hunk.newStart
  if (hunk.newCount > 0 && hunk.newStart <= rangeEnd && hunkNewEnd >= rangeStart) {
    return true
  }

  const hunkOldEnd = hunk.oldCount > 0 ? hunk.oldStart + hunk.oldCount - 1 : hunk.oldStart
  if (hunk.newCount === 0 && hunk.oldStart <= rangeEnd && hunkOldEnd >= rangeStart) {
    return true
  }

  return false
}

/**
 * Extract only the file diffs / hunks referenced by `step.files` and `step.hunks`.
 */
export function sliceDiffForStep(
  parsedDiff: ParsedDiffFile[],
  step: Pick<ReviewGuideStep, 'files' | 'hunks'>,
): string {
  const fileSet = new Set(step.files.map(normalizeDiffPath))
  const hunksByFile = new Map<string, ReviewGuideHunkRef[]>()
  for (const h of step.hunks ?? []) {
    const f = normalizeDiffPath(h.file)
    fileSet.add(f)
    const list = hunksByFile.get(f) ?? []
    list.push(h)
    hunksByFile.set(f, list)
  }

  const chunks: string[] = []
  for (const entry of parsedDiff) {
    if (!fileSet.has(entry.file)) continue
    const refs = hunksByFile.get(entry.file)
    if (!refs || refs.length === 0 || entry.hunks.length === 0) {
      chunks.push(entry.raw)
      continue
    }

    const matchingHunks = entry.hunks.filter((hunk) =>
      refs.some((ref) => hunkOverlapsRange(hunk, ref.startLine, ref.endLine)),
    )
    if (matchingHunks.length === 0) continue

    chunks.push([...entry.headerLines, ...matchingHunks.map((h) => h.raw)].join('\n'))
  }

  return chunks.join('\n')
}

/**
 * Return any changed files in `parsedDiff` that are not covered by any step.
 */
export function unclaimedDiffFiles(parsedDiff: ParsedDiffFile[], steps: ReviewGuideStep[]): ParsedDiffFile[] {
  const claimed = new Set<string>()
  for (const step of steps) {
    for (const f of step.files) claimed.add(normalizeDiffPath(f))
    for (const h of step.hunks ?? []) claimed.add(normalizeDiffPath(h.file))
  }
  return parsedDiff.filter((entry) => !claimed.has(entry.file))
}
