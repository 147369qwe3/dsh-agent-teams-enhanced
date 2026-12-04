#!/usr/bin/env node
/**
 * Expert briefing: search the deployment's Agency index, fold a short, verbatim
 * slice of a chosen expert into a member persona, and refuse a roster that names
 * an expert nobody can resolve.
 *
 * The index is external data owned by another plugin, so every case below is
 * built from a temp fixture instead of the real one: a missing index, a
 * malformed index, a duplicate slug, and an unreadable expert file all have to
 * degrade to an explicit, non-throwing answer — except a roster that names an
 * unknown slug, which must fail closed before any team directory exists.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  assertKnownExperts,
  expertBrief,
  loadExpertIndex,
  resolveExpert,
  searchExperts,
} from '../lib/experts.js'
import { memberPersona } from '../lib/members.js'
import { CAPTAIN_TOOL_NAMES, MEMBER_TOOL_NAMES, TEAM_TOOL_NAMES } from '../lib/tool-names.js'

const REVIEWER_FILE = `# 代码审查专家

## 身份与记忆

- 你只看证据，不看表态。
- 你区分阻断项与建议项。

## 核心使命

- 找出会让回滚失败的具体步骤。
- 指出测试没有覆盖的分支。
- 每条结论都要能落到文件与行。

## 工作流

- 这一节不应该出现在人设里。
`

function makeIndex() {
  const root = mkdtempSync(join(tmpdir(), 'at-experts-'))
  const files = join(root, 'files')
  mkdirSync(files, { recursive: true })
  writeFileSync(join(files, 'reviewer.md'), REVIEWER_FILE, 'utf8')
  const index = {
    total: 3,
    divisions: [
      {
        division: 'engineering',
        experts: [
          {
            slug: 'engineering-code-reviewer',
            name: '代码审查工程师',
            description: '审查补丁的正确性与风险。',
            file: join(files, 'reviewer.md'),
          },
          {
            slug: 'engineering-release-engineer',
            name: '发布工程师',
            description: '负责版本、打包与回滚。',
            file: join(files, 'missing.md'),
          },
          {
            slug: 'engineering-code-reviewer',
            name: '重复条目',
            description: '应该被去重。',
            file: join(files, 'reviewer.md'),
          },
        ],
      },
      {
        division: 'research',
        experts: [
          { slug: 'research-source-checker', name: '资料核对员', description: '核对一手资料与日期。', file: '' },
        ],
      },
    ],
  }
  const path = join(root, 'agency-index.json')
  writeFileSync(path, JSON.stringify(index), 'utf8')
  return { root, path }
}

function withIndex(run) {
  const previous = process.env.DSH_AGENCY_INDEX
  const { root, path } = makeIndex()
  process.env.DSH_AGENCY_INDEX = path
  try {
    return run({ root, path })
  } finally {
    if (previous === undefined) delete process.env.DSH_AGENCY_INDEX
    else process.env.DSH_AGENCY_INDEX = previous
    rmSync(root, { recursive: true, force: true })
  }
}

function personaTeam() {
  return {
    id: 'team-1',
    name: 'review-team',
    description: 'Review the release.',
    members: [],
    tasks: [],
    taskSeq: 0,
    captainSessionId: 's-1',
    createdAt: 1,
  }
}

test('a missing index degrades to a problem instead of an empty success', () => {
  const previous = process.env.DSH_AGENCY_INDEX
  process.env.DSH_AGENCY_INDEX = join(tmpdir(), 'at-experts-does-not-exist.json')
  try {
    const index = loadExpertIndex()
    assert.match(String(index.problem), /not found/)
    assert.deepEqual(index.experts, [])
    assert.deepEqual(searchExperts('代码审查', { index }), [])
  } finally {
    if (previous === undefined) delete process.env.DSH_AGENCY_INDEX
    else process.env.DSH_AGENCY_INDEX = previous
  }
})

test('the loader dedupes slugs and keeps division and file', () => withIndex(() => {
  const index = loadExpertIndex()
  assert.equal(index.problem, undefined)
  assert.deepEqual(index.experts.map(expert => expert.slug), [
    'engineering-code-reviewer',
    'engineering-release-engineer',
    'research-source-checker',
  ])
  assert.equal(index.experts[0].division, 'engineering')
  assert.match(index.experts[0].file, /reviewer\.md$/)
}))

test('CJK queries match through bigrams and rank the intended expert first', () => withIndex(() => {
  const top = searchExperts('代码审查', { limit: 3 })
  assert.equal(top[0].slug, 'engineering-code-reviewer')
  assert.ok(top[0].score > 0)
  assert.ok(top[0].matched.includes('terms') || top[0].matched.includes('name'))
}))

test('the division filter narrows the pool without hiding the rank', () => withIndex(() => {
  const research = searchExperts('核对', { division: 'research' })
  assert.deepEqual(research.map(match => match.slug), ['research-source-checker'])
  assert.deepEqual(searchExperts('核对', { division: 'engineering' }), [])
}))

test('an unknown slug fails closed with a suggestion', () => withIndex(() => {
  assert.throws(
    () => resolveExpert('engineering-code-reviwer'),
    /unknown expert "engineering-code-reviwer".*Did you mean: engineering-code-reviewer/s,
  )
  const known = resolveExpert('engineering-code-reviewer')
  assert.equal(known.name, '代码审查工程师')
}))

test('expertBrief keeps the mission bullets and drops unrelated sections', () => withIndex(() => {
  const brief = expertBrief(resolveExpert('engineering-code-reviewer'))
  assert.match(brief, /Expert identity: 代码审查工程师 \(division: engineering\)/)
  assert.match(brief, /找出会让回滚失败的具体步骤/)
  assert.match(brief, /每条结论都要能落到文件与行/)
  assert.doesNotMatch(brief, /这一节不应该出现在人设里/)
  assert.ok(brief.length <= 1200)
}))

test('expertBrief truncates instead of overflowing the persona budget', () => withIndex(() => {
  const brief = expertBrief(resolveExpert('engineering-code-reviewer'), 120)
  assert.ok(brief.length <= 120, `brief must respect the budget, got ${brief.length}`)
  assert.match(brief, /… \[truncated\]$/)
}))

test('an unreadable expert file still yields the description', () => withIndex(() => {
  const brief = expertBrief(resolveExpert('engineering-release-engineer'))
  assert.match(brief, /发布工程师/)
  assert.match(brief, /负责版本、打包与回滚/)
  assert.doesNotMatch(brief, /Operating principles/)
}))

test('an empty roster never reads the index, so hosts without one keep working', () => {
  const previous = process.env.DSH_AGENCY_INDEX
  process.env.DSH_AGENCY_INDEX = join(tmpdir(), 'at-experts-does-not-exist.json')
  try {
    assertKnownExperts([])
    assertKnownExperts([undefined, undefined])
  } finally {
    if (previous === undefined) delete process.env.DSH_AGENCY_INDEX
    else process.env.DSH_AGENCY_INDEX = previous
  }
})

test('a roster naming an unknown expert is refused', () => withIndex(() => {
  assertKnownExperts(['engineering-code-reviewer', undefined])
  assert.throws(() => assertKnownExperts(['engineering-code-reviewer', 'nobody']), /unknown expert "nobody"/)
}))

test('memberPersona folds the expert brief into the member persona', () => withIndex(() => {
  const team = personaTeam()
  const briefed = memberPersona(team, { name: 'correctness', role: 'reviewer', expert: 'engineering-code-reviewer' }, '.agent-teams')
  assert.match(briefed, /Expertise you embody:/)
  assert.match(briefed, /Expert identity: 代码审查工程师/)
  assert.match(briefed, /找出会让回滚失败的具体步骤/)
  assert.match(briefed, /The task contract, the dependency results and the rules below still decide/)

  const plain = memberPersona(team, { name: 'correctness', role: 'reviewer' }, '.agent-teams')
  assert.doesNotMatch(plain, /Expertise you embody:/)
}))

test('a member whose index vanished still spawns, just without the brief', () => {
  const previous = process.env.DSH_AGENCY_INDEX
  process.env.DSH_AGENCY_INDEX = join(tmpdir(), 'at-experts-gone.json')
  try {
    const persona = memberPersona(personaTeam(), { name: 'correctness', expert: 'engineering-code-reviewer' }, '.agent-teams')
    assert.doesNotMatch(persona, /Expertise you embody:/)
    assert.match(persona, /You are correctness, a member of the multi-agent team/)
  } finally {
    if (previous === undefined) delete process.env.DSH_AGENCY_INDEX
    else process.env.DSH_AGENCY_INDEX = previous
  }
})

test('the search tool is captain-facing and never leaks into the member set', () => {
  assert.ok(TEAM_TOOL_NAMES.includes('agent_teams_find_expert'))
  assert.ok(CAPTAIN_TOOL_NAMES.includes('agent_teams_find_expert'))
  assert.equal(MEMBER_TOOL_NAMES.includes('agent_teams_find_expert'), false)
})
