// `describeQualityLoop` 的 summary 是一行字（状态栏直接展示）。一次交付里同一个
// 根因会扫出几十条几乎重复的 warning，不截断就会把状态本身埋掉；但 warnings
// 数组必须保持全量，程序化调用方拿到的仍是完整清单。
import test from 'node:test'
import assert from 'node:assert/strict'
import { describeQualityLoop } from '../lib/quality-gates.js'

const OK_CMD = 'node --test test/a.test.mjs'

function cancelledWrite(id, path) {
  return {
    id,
    subject: `cancelled write ${id}`,
    kind: 'implementation',
    status: 'cancelled',
    assignee: 'worker-a',
    objective: 'ship it',
    acceptance: ['works'],
    verify: [OK_CMD],
    inScope: [path],
    attempt: 1,
    dependencies: [],
    createdAt: 0,
    updatedAt: 0,
  }
}

function teamWith(count) {
  return {
    id: `summary-${count}`,
    name: 'Summary Demo',
    captainSessionId: 'captain',
    createdAt: 0,
    phase: 'running',
    taskSeq: count + 1,
    members: [{ id: 'member-a', name: 'worker-a', role: 'implementer', status: 'idle', joinedAt: 0 }],
    // 每个 cancelled 写记录各贡献一条 exit hint warning —— 这正是真实里
    // 「同根因刷屏」的形态：每条都要说一遍自己怎么才能被解除。
    tasks: Array.from({ length: count }, (_, index) => cancelledWrite(`t${index + 1}`, `src/file-${index}.ts`)),
  }
}

test('a long warning list is capped in the single-line summary', () => {
  const loop = describeQualityLoop(teamWith(9))
  assert.equal(loop.deliverable, false)
  assert.equal(loop.warnings.length, 9, 'the array must stay complete')
  // 摘要里只出现前 3 条，剩下的折成计数，单行不再被刷屏。
  assert.match(loop.summary, /…and 6 more warning\(s\)/u)
  assert.equal((loop.summary.match(/can still be cleared/gu) ?? []).length, 3)
})

test('a short warning list is rendered whole with no elision marker', () => {
  const loop = describeQualityLoop(teamWith(2))
  assert.equal(loop.warnings.length, 2)
  assert.equal(loop.summary.includes('more warning(s)'), false)
  assert.equal((loop.summary.match(/can still be cleared/gu) ?? []).length, 2)
})

test('duplicate warnings collapse before the cap is applied', () => {
  const state = teamWith(2)
  // 同名记录（同样的 id 与路径）：去重后只剩一条，不该触发「…more」。
  state.tasks.push({ ...state.tasks[0] })
  const loop = describeQualityLoop(state)
  assert.equal(loop.summary.includes('more warning(s)'), false)
})

// 解除提示只在「真的能被覆盖」时出现。一条永远无法被 changedPaths 证明的
// 声明（绝对路径 / 家目录 / 上跳路径）必须落到「换一个声明具体文件的任务」那句，
// 否则队长会照着一条走不通的路去补任务。
test('the exit hint never promises a release that normalizeWorkspacePath cannot prove', () => {
  for (const scope of ['C:\\a.ts', '~/x.ts', 'a/../b.ts', 'src/', '**/*.ts']) {
    const state = teamWith(1)
    state.tasks = [cancelledWrite('t1', scope)]
    const hint = describeQualityLoop(state).warnings.find((warning) => warning.includes('t1'))
    assert.ok(hint !== undefined, `expected an exit hint for ${JSON.stringify(scope)}`)
    assert.match(hint, /declared a directory, a glob, an unusable path or nothing/u, `scope ${JSON.stringify(scope)} must not promise a release`)
    assert.equal(hint.includes('can still be cleared'), false, `scope ${JSON.stringify(scope)} must not promise a release`)
  }
  // 具体文件仍然保留「可解除」的说明。
  const concrete = describeQualityLoop(teamWith(1)).warnings.find((warning) => warning.includes('t1'))
  assert.match(concrete, /can still be cleared/u)
})
