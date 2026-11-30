import type { PrCheckStatus, PrReviewDecision, PrState, PrSummary } from '../shared/types'
import type { ExecResult } from './harnesses/types'

export type GhRunner = (args: string[], cwd: string) => Promise<ExecResult>

const PR_LIST_FIELDS = [
  'number',
  'title',
  'author',
  'headRefName',
  'headRepositoryOwner',
  'isCrossRepository',
  'state',
  'statusCheckRollup',
  'reviewDecision',
  'updatedAt',
  'url'
].join(',')

const FAILING_CONCLUSIONS = new Set([
  'FAILURE',
  'TIMED_OUT',
  'CANCELLED',
  'ACTION_REQUIRED',
  'STARTUP_FAILURE'
])
const FAILING_STATES = new Set(['FAILURE', 'ERROR'])
const PENDING_STATES = new Set(['PENDING', 'EXPECTED'])

interface RawCheckItem {
  status?: string
  conclusion?: string | null
  state?: string
}

interface RawPrItem {
  number: number
  title: string
  author?: { login?: string } | null
  headRefName: string
  headRepositoryOwner?: { login?: string } | null
  isCrossRepository: boolean
  state: PrState
  statusCheckRollup?: RawCheckItem[] | null
  reviewDecision?: PrReviewDecision | '' | null
  updatedAt: string
  url: string
}

/** Collapse GitHub `statusCheckRollup` entries into a single status. */
function summarizeChecks(rollup: RawCheckItem[] | null | undefined): PrCheckStatus {
  if (!rollup || rollup.length === 0) return 'none'
  let hasPending = false
  for (const item of rollup) {
    if (
      (item.conclusion && FAILING_CONCLUSIONS.has(item.conclusion)) ||
      (item.state && FAILING_STATES.has(item.state))
    ) {
      return 'failing'
    }
    if (
      (item.status !== undefined && item.status !== 'COMPLETED') ||
      (item.status === 'COMPLETED' && item.conclusion == null) ||
      (item.state && PENDING_STATES.has(item.state))
    ) {
      hasPending = true
    }
  }
  return hasPending ? 'pending' : 'passing'
}

function mapGhError(r: ExecResult): Error {
  const output = `${r.stderr}\n${r.stdout}`.trim()
  if (r.code === 127 || /not found|enoent/i.test(output)) {
    return new Error('GitHub CLI (gh) is not installed. Install it and run `gh auth login`.')
  }
  if (/not logged in|gh auth login|authentication|http 401/i.test(output)) {
    return new Error('GitHub CLI is not authenticated. Run `gh auth login` in your terminal.')
  }
  if (/none of the git remotes|no git remotes|not a git repository|could not resolve to a repository/i.test(output)) {
    return new Error('This repository has no GitHub remote configured.')
  }
  return new Error((r.stderr || r.stdout).trim() || 'Failed to list pull requests')
}

export function createPrs(d: { gh: GhRunner }) {
  return {
    async list(repoPath: string, opts: { includeClosed?: boolean } = {}): Promise<PrSummary[]> {
      const state = opts.includeClosed ? 'all' : 'open'
      const r = await d.gh(['pr', 'list', '--state', state, '--json', PR_LIST_FIELDS], repoPath)
      if (r.code !== 0) throw mapGhError(r)

      const raw = JSON.parse(r.stdout) as RawPrItem[]
      return raw.map((item) => ({
        number: item.number,
        title: item.title,
        author: item.author?.login ?? '',
        headRefName: item.headRefName,
        headRepositoryOwner: item.headRepositoryOwner?.login ?? '',
        isCrossRepository: Boolean(item.isCrossRepository),
        state: item.state,
        checks: summarizeChecks(item.statusCheckRollup),
        reviewDecision: item.reviewDecision || null,
        updatedAt: item.updatedAt,
        url: item.url
      }))
    }
  }
}

export type Prs = ReturnType<typeof createPrs>
