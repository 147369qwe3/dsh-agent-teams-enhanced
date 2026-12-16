#!/usr/bin/env node
/**
 * The compiled briefs stay in sync with `briefs/*.md`, and a member persona
 * carries the checklist for the kind of the task it is spawned for.
 *
 * Why this needs a test: members never see the skill directory, so the old
 * "read briefs/review-checklist.md" instruction was a dead link that silently
 * degraded into "invent your own standard". The checklist now ships inside the
 * persona, and an inlined copy drifts the moment someone edits the sources
 * without re-running the compiler — that is the failure this file catches.
 *
 * Requires a prior `pnpm build`: the persona and the compiled briefs are
 * imported from `lib/`, like the other checks in `scripts/`.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { memberPersona } from '../lib/members.js'
import { selectNextReadyTask, selectTaskForMemberPersona } from '../lib/scheduler-selection.js'
import {
  ACCEPTANCE_BRIEF,
  BRIEFS_BY_KIND,
  PERSONA_BRIEFS_SOURCE_DIGEST,
  REVIEW_BRIEF,
  VERIFICATION_BRIEF,
  briefForKind,
} from '../lib/persona-briefs.js'
import { MAX_BRIEF_CHARS, buildPersonaBriefs, renderPersonaBriefsSource } from './build-persona-briefs.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const GENERATED_PATH = join(ROOT, 'src', 'persona-briefs.ts')

/**
 * A draft team carrying one pending assignment for `worker` (tasks are what
 * tells the persona which kind it is being spawned for). No task at all is the
 * "spawned before any assignment" case.
 */
function personaTeam(kind) {
  const tasks = kind === undefined
    ? []
    : kind === 'review'
      ? [
        { id: 'write', subject: 'Write', status: 'completed', assignee: 'author', attempt: 1, kind: 'implementation', dependencies: [], writeAuthorsComplete: true, writeAuthors: ['author'] },
        { id: 't1', subject: 'Task', status: 'pending', assignee: 'worker', dependencies: ['write'], reviewedTaskId: 'write', kind },
      ]
      : [{ id: 't1', subject: 'Task', status: 'pending', assignee: 'worker', dependencies: [], ...(kind === null ? {} : { kind }) }]
  return {
    name: 'Demo',
    id: 'demo',
    description: 'goal',
    captainSessionId: 'c',
    createdAt: 0,
    members: kind === 'review'
      ? [worker, { name: 'author', joinedAt: 0, status: 'idle' }]
      : [worker],
    taskSeq: tasks.length,
    tasks,
  }
}

const worker = { name: 'worker', joinedAt: 0, status: 'idle' }

/** Persona for a member whose next task has `kind` (undefined = no task yet). */
function personaFor(kind) {
  return memberPersona(personaTeam(kind), worker, '.agent-teams')
}

test('a review member is briefed with the review checklist judgment items', () => {
  const persona = personaFor('review')
  assert.ok(persona.includes(REVIEW_BRIEF), 'the compiled review brief is inlined verbatim')
  // Spot-check actual judgment items, not just the block's presence: a brief
  // compressed down to its heading would still satisfy the line above.
  assert.match(persona, /权限判断在服务端做，不是前端藏起来/u)
  assert.match(persona, /有问题的写清文件、行号、可见后果/u)
  assert.equal(persona.includes(VERIFICATION_BRIEF), false, 'a review member must not also get the verification brief')
})

test('a verification member is briefed with the command and evidence requirements', () => {
  const persona = personaFor('verification')
  assert.ok(persona.includes(VERIFICATION_BRIEF), 'the compiled verification brief is inlined verbatim')
  assert.match(persona, /必须有证据：跑过的命令 \+ 退出码/u)
  assert.match(persona, /不许为了让检查通过而改检查/u)
  assert.equal(persona.includes(REVIEW_BRIEF), false, 'a verification member must not also get the review checklist')
})

test('persona brief follows the scheduler when an earlier assigned task is dependency-blocked', () => {
  const team = {
    ...personaTeam(undefined),
    taskSeq: 3,
    tasks: [
      { id: 'upstream', subject: 'Upstream', status: 'pending', assignee: 'other', dependencies: [], kind: 'implementation' },
      { id: 'blocked-verification', subject: 'Blocked verification', status: 'pending', assignee: 'worker', dependencies: ['upstream'], kind: 'verification' },
      { id: 'ready-requirements', subject: 'Ready requirements', status: 'pending', assignee: 'worker', dependencies: [], kind: 'requirements' },
    ],
  }

  const dispatched = selectNextReadyTask(team, worker.name)
  assert.equal(dispatched?.id, 'ready-requirements', 'the scheduler skips the earlier assignment whose implementation dependency is pending')
  assert.equal(dispatched?.kind, 'requirements')

  // The real scheduler opens the attempt before it spawns a fresh member; the
  // persona selector must return that exact task once it becomes open work.
  dispatched.status = 'claimed'
  dispatched.assignee = worker.name
  assert.equal(selectTaskForMemberPersona(team, worker.name)?.id, dispatched.id)
  const persona = memberPersona(team, worker, '.agent-teams')
  assert.ok(persona.includes(ACCEPTANCE_BRIEF), 'persona carries the brief for the task the scheduler selects')
  assert.equal(persona.includes(VERIFICATION_BRIEF), false, 'the blocked earlier task must not choose the persona brief')
})

test('kinds without a compiled brief get none, and say so instead of staying silent', () => {
  const briefs = [REVIEW_BRIEF, VERIFICATION_BRIEF, ACCEPTANCE_BRIEF]
  for (const kind of ['implementation', 'repair', 'integration', 'work', null]) {
    const persona = personaFor(kind)
    const label = kind ?? '(missing kind -> work)'
    for (const brief of briefs) {
      assert.equal(persona.includes(brief), false, `${label} must not carry checklist text`)
    }
    assert.match(persona, /carries no compiled checklist/u, `${label} must state why it has no brief`)
  }
  // Spawned before any assignment: there is no kind yet, so no brief section at
  // all (and no claim about one).
  assert.equal(personaFor(undefined).includes('Brief for this task kind'), false)
})

test('the checked-in compiled module matches briefs/*.md', () => {
  const built = buildPersonaBriefs()
  const checkedIn = readFileSync(GENERATED_PATH, 'utf8')
  // Editing briefs/ without re-running the compiler turns this red, which is
  // the whole point of committing a generated file.
  assert.equal(checkedIn, renderPersonaBriefsSource(built), 'src/persona-briefs.ts is stale: run node scripts/build-persona-briefs.mjs')
  assert.equal(PERSONA_BRIEFS_SOURCE_DIGEST, built.digest, 'the committed digest must be the digest of the current sources')
})

test('every brief fits the persona budget and the module is marked generated', () => {
  for (const [kind, text] of Object.entries(BRIEFS_BY_KIND)) {
    assert.ok(text.length <= MAX_BRIEF_CHARS, `${kind} brief is ${text.length} chars, over the ${MAX_BRIEF_CHARS} budget`)
  }
  const firstLine = readFileSync(GENERATED_PATH, 'utf8').split('\n')[0]
  assert.match(firstLine, /由脚本生成，勿手改/u)
})

test('only review, verification and requirements route to a compiled brief', () => {
  assert.equal(briefForKind('review'), REVIEW_BRIEF)
  assert.equal(briefForKind('verification'), VERIFICATION_BRIEF)
  assert.equal(briefForKind('requirements'), ACCEPTANCE_BRIEF)
  for (const kind of ['implementation', 'repair', 'integration', 'work', '', undefined, '__proto__', 'toString', 'constructor']) {
    assert.equal(briefForKind(kind), undefined, `${String(kind)} must not resolve an inherited object property`)
  }

  for (const kind of ['__proto__', 'toString', 'constructor']) {
    const persona = personaFor(kind)
    assert.match(persona, /carries no compiled checklist/u, `${kind} must explicitly state there is no compiled brief`)
  }
})
