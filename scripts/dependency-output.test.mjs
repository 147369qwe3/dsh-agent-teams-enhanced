import test from 'node:test'
import assert from 'node:assert/strict'
import { formatDependencyOutputs, DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS } from '../lib/scheduler.js'

test('long dependency output identifies the complete task record', () => {
  const text = formatDependencyOutputs([{ id: 't1', subject: 'Evidence', output: 'x'.repeat(3000) }])
  assert.match(text, /full output: team task t1/u)
  assert.ok(text.length <= DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS)
})

test('total cap reports omitted older tasks and stays bounded', () => {
  const items = Array.from({ length: 12 }, (_, n) => ({ id: `t${n}`, subject: 'Evidence', output: 'x'.repeat(1800) }))
  const text = formatDependencyOutputs(items)
  assert.match(text, /older dependency output\(s\) omitted/u)
  assert.match(text, /Do not infer missing constraints/u)
  assert.match(text, /t11/u)
  assert.ok(text.length <= DEPENDENCY_OUTPUTS_TOTAL_MAX_CHARS)
})
