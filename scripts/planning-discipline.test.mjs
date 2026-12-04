// 阶段三④：spec-kit 拆任务纪律进协议与规划提示词。
// 纪律是提示词层的约定，这里钉住关键句不被后续改动悄悄丢掉。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { qualityPlanningPrompt } from '../lib/qg-loop.js'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

test('planning prompt carries the spec-kit decomposition discipline', () => {
  const prompt = qualityPlanningPrompt()
  assert.match(prompt, /phases: shared setup first, then blocking foundations/)
  assert.match(prompt, /parallel-safe only when their inScope files are disjoint/)
  assert.match(prompt, /exact workspace-relative file paths in inScope/)
  assert.match(prompt, /highest-priority slice first/)
  // 既有纪律不许被挤掉
  assert.match(prompt, /entire DAG while.*staged/i)
  assert.match(prompt, /automatically rewires.*downstream/i)
})

test('captain protocol rule 3 carries the same discipline', () => {
  const source = readFileSync(path.join(root, 'src', 'index.ts'), 'utf8')
  assert.match(source, /Structure the DAG in phases \(setup → blocking foundations → independently testable slices → polish\)/)
  assert.match(source, /parallel tasks must touch disjoint files/)
  assert.match(source, /verify the first slice alone before stacking more/)
})