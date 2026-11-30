import { describe, expect, it } from 'vitest'
import { parseReviewGuide, parseUnifiedDiff, sliceDiffForStep, unclaimedDiffFiles } from './reviewGuide'

const SAMPLE_DIFF = [
  'diff --git a/src/a.ts b/src/a.ts',
  'index 1111111..2222222 100644',
  '--- a/src/a.ts',
  '+++ b/src/a.ts',
  '@@ -1,3 +1,4 @@',
  ' line 1',
  '+line 2 added',
  ' line 3',
  '@@ -20,3 +21,4 @@',
  ' line 20',
  '+line 21 added',
  ' line 22',
  'diff --git a/src/b.ts b/src/b.ts',
  'new file mode 100644',
  'index 0000000..3333333',
  '--- /dev/null',
  '+++ b/src/b.ts',
  '@@ -0,0 +1,2 @@',
  '+export const b = 1',
  '+export const c = 2',
].join('\n')

describe('parseReviewGuide', () => {
  it('parses valid raw JSON', () => {
    const raw = JSON.stringify({
      summary: 'Adds feature X',
      steps: [
        {
          id: 'step-1',
          title: 'Update A',
          description: 'Changes in A',
          files: ['src/a.ts'],
          comments: [{ id: 'c1', author: 'agent', file: 'src/a.ts', line: 2, severity: 'warning', body: 'Check edge case' }],
        },
      ],
    })
    const guide = parseReviewGuide(raw)
    expect(guide).not.toBeNull()
    expect(guide?.summary).toBe('Adds feature X')
    expect(guide?.steps).toHaveLength(1)
    expect(guide?.steps[0].comments[0].severity).toBe('warning')
  })

  it('parses fenced json blocks', () => {
    const raw = 'Here is the guide:\n```json\n{"steps":[{"title":"Step 1","description":"Desc","files":["src/b.ts"]}]}\n```'
    const guide = parseReviewGuide(raw)
    expect(guide?.steps).toHaveLength(1)
    expect(guide?.steps[0].id).toBe('step-1')
    expect(guide?.steps[0].files).toEqual(['src/b.ts'])
  })

  it('returns null for malformed or empty input', () => {
    expect(parseReviewGuide('')).toBeNull()
    expect(parseReviewGuide('not json')).toBeNull()
    expect(parseReviewGuide('{"steps":[]}')).toBeNull()
  })
})

describe('parseUnifiedDiff & sliceDiffForStep', () => {
  it('parses multi-file unified diffs into files and hunks', () => {
    const parsed = parseUnifiedDiff(SAMPLE_DIFF)
    expect(parsed).toHaveLength(2)
    expect(parsed[0].file).toBe('src/a.ts')
    expect(parsed[0].hunks).toHaveLength(2)
    expect(parsed[1].file).toBe('src/b.ts')
    expect(parsed[1].hunks).toHaveLength(1)
  })

  it('slices diff by file and hunk line range', () => {
    const parsed = parseUnifiedDiff(SAMPLE_DIFF)
    const sliced = sliceDiffForStep(parsed, {
      files: ['src/a.ts'],
      hunks: [{ file: 'src/a.ts', startLine: 1, endLine: 5 }],
    })
    expect(sliced).toContain('diff --git a/src/a.ts b/src/a.ts')
    expect(sliced).toContain('+line 2 added')
    expect(sliced).not.toContain('+line 21 added')
    expect(sliced).not.toContain('src/b.ts')
  })

  it('finds unclaimed diff files', () => {
    const parsed = parseUnifiedDiff(SAMPLE_DIFF)
    const unclaimed = unclaimedDiffFiles(parsed, [
      { id: 's1', title: 'Only A', description: '', files: ['src/a.ts'], comments: [] },
    ])
    expect(unclaimed.map((u) => u.file)).toEqual(['src/b.ts'])
  })
})
