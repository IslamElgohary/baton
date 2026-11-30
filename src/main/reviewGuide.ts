import type { PrContext } from '../shared/types'
import type { DB } from './db'
import type { Git } from './git'
import type { Harness } from './harnesses/types'
import type { Prs } from './prs'
import { startSession, type Spawn } from './session'

export const REVIEW_ARTIFACT = 'review.md'

export const REVIEW_GUIDE_SECTIONS = [
  '## Overview',
  '## Walkthrough',
  '## Risks & Questions',
  '## Other files'
] as const

export function reviewGuidePrompt(context: PrContext): string {
  const filesList = context.files.length > 0 ? context.files.map((f) => `- ${f}`).join('\n') : '(no changed files)'
  const reviewsList =
    context.reviews.length > 0
      ? context.reviews.map((r) => `- ${r.author || 'reviewer'} (${r.state}): ${r.body || '(no comment)'}`).join('\n')
      : '(none)'
  const commentsList =
    context.comments.length > 0
      ? context.comments.map((c) => `- ${c.author || 'user'}: ${c.body}`).join('\n')
      : '(none)'

  return `Write a structured pull request review guide for PR #${context.number}: ${context.title}.

Branch: ${context.headRefName} -> ${context.baseRefName}
Checks: ${context.checks}

Description:
${context.body.trim() || '(no description)'}

Changed files:
${filesList}

Reviews:
${reviewsList}

Comments:
${commentsList}

Diff:
${context.diff}

IMPORTANT — READ-ONLY MODE:
- Do NOT modify any files in the repository.
- Do NOT make any commits or pushes.
- Only inspect the checkout and produce the review guide artifact.

Save the review guide as an artifact named ${REVIEW_ARTIFACT} using the exact section headings below:
${REVIEW_GUIDE_SECTIONS.join('\n')}

Guidance for each section:
- ## Overview: Concise summary of what this PR changes and why.
- ## Walkthrough: Logical tour stops through the key changes, referencing file paths, line ranges, and what to pay attention to.
- ## Risks & Questions: Edge cases, potential regressions, test coverage gaps, and open questions for the author.
- ## Other files: Changed files not otherwise covered in the walkthrough.

Output the artifact as:
<artifact name="${REVIEW_ARTIFACT}">
…full review guide…
</artifact>

Then end with [DONE].`
}

export interface ReviewGuideDeps {
  db: DB
  git: Git
  prs: Prs
  harnesses: Harness[]
  resolveBin: (harnessId: string) => string | null
  spawn: Spawn
}

export interface ReviewGuideOptions {
  harness: string
  model: string
}

export function createReviewGuides(d: ReviewGuideDeps) {
  return {
    async start(boardId: number, prNumber: number, opts: ReviewGuideOptions) {
      const harness = d.harnesses.find((h) => h.id === opts.harness)
      if (!harness) throw new Error(`Unknown harness "${opts.harness}"`)
      const bin = d.resolveBin(harness.id)
      if (!bin) throw new Error(`${harness.name} CLI not found`)

      const prResult = await d.prs.getPrContext(boardId, prNumber)
      const { task } = prResult
      const worktreePath = task.worktree_path
      if (!worktreePath) throw new Error(`PR #${prNumber} card has no worktree`)

      const { board } = d.db.getBoard(boardId)
      if (prResult.reused && task.branch) {
        await d.git.fetchPrHead(board.repo_path, prNumber, task.branch)
        await d.git.resetHard(worktreePath, task.branch)
      }

      const context = prResult.context ?? {
        number: prNumber,
        title: task.title,
        body: '',
        headRefName: task.branch ?? '',
        baseRefName: board.base_branch,
        files: [],
        comments: [],
        reviews: [],
        checks: 'none' as const,
        diff: '',
        diffTruncated: false
      }

      const beforeHead = await d.git.headSha(worktreePath)
      let savedArtifact = false
      let failedError: string | null = null

      const session = startSession({
        harness,
        bin,
        cwd: worktreePath,
        model: opts.model,
        permission: 'read',
        firstTurn: reviewGuidePrompt(context),
        maxTurns: 1,
        spawn: d.spawn,
        onEvent: (e) => {
          if (e.kind === 'error') failedError = e.text
        },
        onArtifact: (a) => {
          if (a.name === REVIEW_ARTIFACT) {
            d.db.upsertArtifact(task.id, REVIEW_ARTIFACT, a.content)
            savedArtifact = true
          }
        }
      })

      await session.done
      const dirty = await d.git.isDirty(worktreePath)
      const afterHead = await d.git.headSha(worktreePath)

      if (dirty || afterHead !== beforeHead) {
        await d.git.resetHard(worktreePath, beforeHead)
        throw new Error(
          `Read-only violation: worktree was modified during review guide session (dirty=${dirty}, headChanged=${afterHead !== beforeHead})`
        )
      }

      if (failedError) {
        throw new Error(failedError)
      }

      if (!savedArtifact) {
        throw new Error(`Review guide session finished without producing ${REVIEW_ARTIFACT}`)
      }

      return { taskId: task.id, artifact: REVIEW_ARTIFACT }
    }
  }
}

export type ReviewGuides = ReturnType<typeof createReviewGuides>
