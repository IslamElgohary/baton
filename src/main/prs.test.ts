import { describe, expect, it } from 'vitest'
import { buildPrSeedPrompt, createPrs, MAX_DIFF_CHARS, type GhRunner } from './prs'
import type { Task } from '../shared/types'
import type { ExecResult } from './harnesses/types'

function fakeGh(handler: (args: string[], cwd: string) => ExecResult) {
  const calls: { args: string[]; cwd: string }[] = []
  const gh: GhRunner = async (args, cwd) => {
    calls.push({ args, cwd })
    return handler(args, cwd)
  }
  return { gh, calls }
}

const ok = (stdout: unknown): ExecResult => ({
  code: 0,
  stdout: typeof stdout === 'string' ? stdout : JSON.stringify(stdout),
  stderr: ''
})

describe('createPrs', () => {
  it('passes --state open by default and the expected --json fields with repoPath as cwd', async () => {
    const { gh, calls } = fakeGh(() => ok([]))
    const prs = createPrs({ gh })

    const res = await prs.list('/repos/my-app')
    expect(res).toEqual([])
    expect(calls).toHaveLength(1)
    expect(calls[0].cwd).toBe('/repos/my-app')
    expect(calls[0].args).toEqual([
      'pr',
      'list',
      '--state',
      'open',
      '--json',
      'number,title,author,headRefName,headRepositoryOwner,isCrossRepository,state,statusCheckRollup,reviewDecision,updatedAt,url'
    ])
  })

  it('passes --state all when includeClosed is true', async () => {
    const { gh, calls } = fakeGh(() => ok([]))
    const prs = createPrs({ gh })

    await prs.list('/repos/my-app', { includeClosed: true })
    expect(calls[0].args).toContain('--state')
    expect(calls[0].args[calls[0].args.indexOf('--state') + 1]).toBe('all')
  })

  it('parses PR JSON and normalizes author, owner, and reviewDecision', async () => {
    const { gh } = fakeGh(() =>
      ok([
        {
          number: 42,
          title: 'Add PR list',
          author: { login: 'octocat' },
          headRefName: 'feat/prs',
          headRepositoryOwner: { login: 'fork-user' },
          isCrossRepository: true,
          state: 'OPEN',
          statusCheckRollup: [],
          reviewDecision: '',
          updatedAt: '2026-11-30T10:00:00Z',
          url: 'https://github.com/org/repo/pull/42'
        },
        {
          number: 41,
          title: 'Fix bug',
          author: { login: 'alice' },
          headRefName: 'fix/bug',
          headRepositoryOwner: { login: 'org' },
          isCrossRepository: false,
          state: 'MERGED',
          statusCheckRollup: null,
          reviewDecision: 'APPROVED',
          updatedAt: '2026-11-29T09:00:00Z',
          url: 'https://github.com/org/repo/pull/41'
        }
      ])
    )
    const prs = createPrs({ gh })

    const list = await prs.list('/repos/my-app', { includeClosed: true })
    expect(list).toEqual([
      {
        number: 42,
        title: 'Add PR list',
        author: 'octocat',
        headRefName: 'feat/prs',
        headRepositoryOwner: 'fork-user',
        isCrossRepository: true,
        state: 'OPEN',
        checks: 'none',
        reviewDecision: null,
        updatedAt: '2026-11-30T10:00:00Z',
        url: 'https://github.com/org/repo/pull/42'
      },
      {
        number: 41,
        title: 'Fix bug',
        author: 'alice',
        headRefName: 'fix/bug',
        headRepositoryOwner: 'org',
        isCrossRepository: false,
        state: 'MERGED',
        checks: 'none',
        reviewDecision: 'APPROVED',
        updatedAt: '2026-11-29T09:00:00Z',
        url: 'https://github.com/org/repo/pull/41'
      }
    ])
  })

  it('collapses statusCheckRollup into none, passing, pending, or failing', async () => {
    const makePr = (number: number, statusCheckRollup: unknown) => ({
      number,
      title: `PR ${number}`,
      author: { login: 'dev' },
      headRefName: `b-${number}`,
      headRepositoryOwner: { login: 'org' },
      isCrossRepository: false,
      state: 'OPEN',
      statusCheckRollup,
      reviewDecision: null,
      updatedAt: '2026-11-30T10:00:00Z',
      url: `https://github.com/org/repo/pull/${number}`
    })

    const { gh } = fakeGh(() =>
      ok([
        makePr(1, null),
        makePr(2, []),
        makePr(3, [
          { status: 'COMPLETED', conclusion: 'SUCCESS' },
          { status: 'COMPLETED', conclusion: 'NEUTRAL' },
          { status: 'COMPLETED', conclusion: 'SKIPPED' },
          { state: 'SUCCESS' }
        ]),
        makePr(4, [
          { status: 'COMPLETED', conclusion: 'SUCCESS' },
          { status: 'IN_PROGRESS', conclusion: null }
        ]),
        makePr(5, [{ state: 'PENDING' }]),
        makePr(6, [
          { status: 'IN_PROGRESS', conclusion: null },
          { status: 'COMPLETED', conclusion: 'FAILURE' }
        ]),
        makePr(7, [{ state: 'ERROR' }])
      ])
    )
    const prs = createPrs({ gh })

    const list = await prs.list('/repos/my-app')
    expect(list.map((p) => p.checks)).toEqual([
      'none',
      'none',
      'passing',
      'pending',
      'pending',
      'failing',
      'failing'
    ])
  })

  it('maps gh not installed to a readable error', async () => {
    const { gh } = fakeGh(() => ({
      code: 127,
      stdout: '',
      stderr: 'GitHub CLI (gh) not found on PATH.'
    }))
    const prs = createPrs({ gh })
    await expect(prs.list('/repos/my-app')).rejects.toThrow(/not installed/i)
  })

  it('maps gh not authenticated to a readable error', async () => {
    const { gh } = fakeGh(() => ({
      code: 4,
      stdout: '',
      stderr: 'To get started with GitHub CLI, please run:  gh auth login'
    }))
    const prs = createPrs({ gh })
    await expect(prs.list('/repos/my-app')).rejects.toThrow(/not authenticated/i)
  })

  it('maps missing GitHub remote to a readable error', async () => {
    const { gh } = fakeGh(() => ({
      code: 1,
      stdout: '',
      stderr: 'none of the git remotes configured for this repository point to a known GitHub host'
    }))
    const prs = createPrs({ gh })
    await expect(prs.list('/repos/my-app')).rejects.toThrow(/no GitHub remote/i)
  })

  it('surfaces generic gh errors', async () => {
    const { gh } = fakeGh(() => ({
      code: 1,
      stdout: '',
      stderr: 'HTTP 502: Bad Gateway'
    }))
    const prs = createPrs({ gh })
    await expect(prs.list('/repos/my-app')).rejects.toThrow('HTTP 502: Bad Gateway')
  })
})

function fakeDb(existingTask?: Task) {
  const tasks = new Map<number, Task>()
  if (existingTask) tasks.set(existingTask.id, existingTask)
  let nextId = 100
  return {
    getBoard: (boardId: number) => ({
      board: { id: boardId, name: 'App', repo_path: '/repos/my-app', base_branch: 'main', finish_mode: 'pr' as const },
      columns: [{ id: 1, board_id: boardId, name: 'Todo', position: 0, is_done: 0, finish_on_enter: 0, trigger: null }],
      tasks: [...tasks.values()],
      epics: []
    }),
    findTaskByPr: (boardId: number, prNumber: number) =>
      [...tasks.values()].find((t) => t.board_id === boardId && t.pr_number === prNumber),
    createTask: (boardId: number, columnId: number, title: string, description = '') => {
      const id = nextId++
      tasks.set(id, {
        id,
        board_id: boardId,
        epic_id: null,
        column_id: columnId,
        position: 0,
        title,
        description,
        branch: null,
        worktree_path: null,
        status: 'todo',
        artifacts: 0,
        blocked_by: [],
        blocked: false,
        resolved: false,
        auto_start: 0,
        merged_at: null,
        merge_base: null,
        pr_url: null,
        pr_number: null,
        published_at: null,
        finished_at: null,
        harness: null,
        model: null,
        attention: null
      })
      return id
    },
    setTaskState: (id: number, patch: { branch?: string; worktree_path?: string | null; pr_number?: number | null }) => {
      const t = tasks.get(id)!
      Object.assign(t, patch)
    },
    getTask: (id: number) => tasks.get(id)!
  }
}

function fakeGit() {
  const fetched: Array<{ repo: string; prNumber: number; branch: string }> = []
  const worktrees: Array<{ repo: string; base: string; branch: string; dir: string }> = []
  return {
    fetched,
    worktrees,
    fetchPrHead: async (repo: string, prNumber: number, branch: string) => {
      fetched.push({ repo, prNumber, branch })
    },
    ensureWorktree: async (repo: string, base: string, branch: string, dir: string) => {
      worktrees.push({ repo, base, branch, dir })
    }
  }
}

describe('getPrContext', () => {
  it('assembles PR context, fetches head ref, creates card and worktree', async () => {
    const { gh, calls } = fakeGh((args) => {
      if (args[1] === 'view') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            title: 'Fix login bug',
            body: 'Fixes #12',
            headRefName: 'fix/login',
            baseRefName: 'main',
            files: [{ path: 'src/auth.ts' }, { path: 'src/auth.test.ts' }],
            comments: [{ author: { login: 'alice' }, body: 'Looks good!' }],
            reviews: [{ author: { login: 'bob' }, state: 'CHANGES_REQUESTED', body: 'Add a test' }],
            statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS' }],
            isCrossRepository: false
          })
        }
      }
      return { code: 0, stderr: '', stdout: 'diff --git a/src/auth.ts b/src/auth.ts\n+fixed' }
    })

    const db = fakeDb()
    const git = fakeGit()
    const prs = createPrs({ gh, db, git, worktreeRoot: '/tmp/wt' })

    const res = await prs.getPrContext(1, 42)
    expect(res.reused).toBe(false)
    expect(res.task.pr_number).toBe(42)
    expect(res.task.branch).toBe('fix/login')
    expect(res.task.worktree_path).toBe('/tmp/wt/100')
    expect(git.fetched).toEqual([{ repo: '/repos/my-app', prNumber: 42, branch: 'fix/login' }])
    expect(git.worktrees).toEqual([{ repo: '/repos/my-app', base: 'main', branch: 'fix/login', dir: '/tmp/wt/100' }])
    expect(calls.map((c) => c.args[1])).toEqual(['view', 'diff'])
    expect(res.context?.files).toEqual(['src/auth.ts', 'src/auth.test.ts'])
    expect(res.context?.checks).toBe('passing')
  })

  it('truncates large diffs with a clear truncation note', async () => {
    const longDiff = 'x'.repeat(MAX_DIFF_CHARS + 500)
    const { gh } = fakeGh((args) => {
      if (args[1] === 'view') {
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify({
            title: 'Big PR',
            body: '',
            headRefName: 'big',
            baseRefName: 'main',
            files: [],
            comments: [],
            reviews: [],
            statusCheckRollup: [],
            isCrossRepository: false
          })
        }
      }
      return { code: 0, stderr: '', stdout: longDiff }
    })

    const prs = createPrs({ gh, db: fakeDb(), git: fakeGit() })
    const res = await prs.getPrContext(1, 7)
    expect(res.context?.diffTruncated).toBe(true)
    expect(res.context?.diff).toContain(`[diff truncated: showing first ${MAX_DIFF_CHARS} of ${longDiff.length} characters]`)
  })

  it('reuses an existing card for the same PR on the board', async () => {
    const existing = fakeDb().createTask(1, 1, 'Existing PR card', 'desc')
    const db = fakeDb({
      id: existing,
      board_id: 1,
      epic_id: null,
      column_id: 1,
      position: 0,
      title: 'Existing PR card',
      description: 'desc',
      branch: 'fix/login',
      worktree_path: '/tmp/wt/99',
      status: 'todo',
      artifacts: 0,
      blocked_by: [],
      blocked: false,
      resolved: false,
      auto_start: 0,
      merged_at: null,
      merge_base: null,
      pr_url: null,
      pr_number: 42,
      published_at: null,
      finished_at: null,
      harness: null,
      model: null,
      attention: null
    })
    const { gh, calls } = fakeGh(() => ({ code: 0, stdout: '', stderr: '' }))
    const prs = createPrs({ gh, db, git: fakeGit() })

    const res = await prs.getPrContext(1, 42)
    expect(res.reused).toBe(true)
    expect(res.task.id).toBe(existing)
    expect(calls).toHaveLength(0)
  })

  it("rejects fork PRs with 'Fork PRs aren't supported yet'", async () => {
    const { gh } = fakeGh(() => ({
      code: 0,
      stderr: '',
      stdout: JSON.stringify({
        title: 'Fork PR',
        body: '',
        headRefName: 'patch-1',
        baseRefName: 'main',
        files: [],
        comments: [],
        reviews: [],
        statusCheckRollup: [],
        isCrossRepository: true
      })
    }))

    const prs = createPrs({ gh, db: fakeDb(), git: fakeGit() })
    await expect(prs.getPrContext(1, 99)).rejects.toThrow("Fork PRs aren't supported yet")
  })
})

describe('buildPrSeedPrompt', () => {
  it('renders title, description, changed files, diff, review comments, and CI status', () => {
    const prompt = buildPrSeedPrompt({
      number: 42,
      title: 'Fix login bug',
      body: 'Resolves session timeout',
      headRefName: 'fix/login',
      baseRefName: 'main',
      files: ['src/auth.ts'],
      comments: [{ author: 'alice', body: 'Nice fix' }],
      reviews: [{ author: 'bob', state: 'COMMENTED', body: 'Check edge case' }],
      checks: 'failing',
      diff: '+const ok = true',
      diffTruncated: false
    })

    expect(prompt).toContain('# PR #42: Fix login bug')
    expect(prompt).toContain('Resolves session timeout')
    expect(prompt).toContain('- src/auth.ts')
    expect(prompt).toContain('+const ok = true')
    expect(prompt).toContain('**alice**: Nice fix')
    expect(prompt).toContain('**bob** (COMMENTED): Check edge case')
    expect(prompt).toContain('## CI Status\nfailing')
  })
})
