import { describe, expect, it } from 'vitest'
import { createPrs, type GhRunner } from './prs'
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
